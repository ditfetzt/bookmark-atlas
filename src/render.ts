import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Rendering a page in a browser that is running but not visible.
 *
 * Some sites refuse anything that is not a real window. Measured against one:
 * every headless configuration came back with the block page — with WebGL, with
 * `navigator.webdriver` already false, with the old headless mode — while the
 * same browser with a window parked off-screen returned the article, 14,000
 * characters of it. The signal is the window, not the GPU and not the flag.
 *
 * So the window exists and is placed at -12000,-12000, which no display reaches.
 * The page cannot tell the difference between that and a window at the origin,
 * and the reader cannot tell the difference between that and no window at all.
 *
 * No dependency: Node ships a WebSocket, and the DevTools protocol is JSON over
 * it.
 */

/** Where a Chromium-family browser usually lives on macOS. */
const BROWSER_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
];

export function findBrowser(): string | null {
  const override = process.env.BOOKMARK_ATLAS_RENDER_BROWSER;
  if (override) return existsSync(override) ? override : null;
  return BROWSER_PATHS.find((path) => existsSync(path)) ?? null;
}

export type RenderedPage = { title: string; text: string };

export type Renderer = {
  /** The visible text of a page, or null if the browser could not produce one. */
  render(url: string, options?: { cookie?: string | null }): Promise<RenderedPage | null>;
  close(): void;
};

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A CDP frame. `result` is whatever the method returns, typed by the caller. */
type Frame = { id?: number; method?: string; params?: unknown; result?: unknown };

type Cdp = {
  send: <T>(method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<T>;
  on: (method: string, handler: () => void) => void;
  close: () => void;
};

function openSocket(url: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let nextId = 1;
    const pending = new Map<number, (value: unknown) => void>();
    const handlers = new Map<string, () => void>();

    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as Frame;
      if (frame.id !== undefined) {
        pending.get(frame.id)?.(frame.result);
        pending.delete(frame.id);
      } else if (frame.method) {
        handlers.get(frame.method)?.();
      }
    });
    socket.addEventListener("error", () => reject(new Error("could not talk to the browser")));
    socket.addEventListener("open", () =>
      resolve({
        send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
          return new Promise<T>((done) => {
            const id = nextId++;
            pending.set(id, (value) => done(value as T));
            socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          });
        },
        on(method, handler) {
          handlers.set(method, handler);
        },
        close() {
          socket.close();
        },
      }),
    );
  });
}

async function connect(port: number): Promise<Cdp> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        const body = (await response.json()) as { webSocketDebuggerUrl: string };
        return await openSocket(body.webSocketDebuggerUrl);
      }
    } catch {
      // The port opens a few hundred milliseconds after launch. That is the
      // expected state, so keep waiting rather than reporting a failure.
    }
    await sleep(200);
  }
  throw new Error("the browser did not open a debugging port");
}

/**
 * Start the browser once and reuse it for a batch.
 *
 * One launch for the whole run: the startup is the expensive part, and a tab
 * costs almost nothing after it.
 */
export async function openRenderer(options: { timeoutMs?: number } = {}): Promise<Renderer | null> {
  const binary = findBrowser();
  if (!binary) return null;

  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = mkdtempSync(join(tmpdir(), "atlas-render-"));
  let child: ChildProcess | null = spawn(
    binary,
    [
      // Deliberately not headless. See the note at the top: the window is the
      // difference between the article and the block page.
      "--window-position=-12000,-12000",
      "--window-size=1200,800",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  const close = (): void => {
    child?.kill("SIGKILL");
    child = null;
    rmSync(profile, { recursive: true, force: true });
  };

  let cdp: Cdp;
  try {
    cdp = await connect(port);
  } catch {
    // Without a debugging port there is no usable browser; the caller falls back
    // to a plain fetch rather than failing the page.
    close();
    return null;
  }

  const deadline = options.timeoutMs ?? 20_000;

  return {
    async render(url: string, renderOptions: { cookie?: string | null } = {}): Promise<RenderedPage | null> {
      try {
        const target = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
        const attached = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId: target.targetId,
          flatten: true,
        });

        const loaded = new Promise<void>((resolve) => cdp.on("Page.loadEventFired", resolve));
        await cdp.send("Page.enable", {}, attached.sessionId);
        if (renderOptions.cookie) {
          // The session for this host only, which the caller already scoped.
          await cdp.send("Network.enable", {}, attached.sessionId);
          await cdp.send(
            "Network.setExtraHTTPHeaders",
            { headers: { Cookie: renderOptions.cookie } },
            attached.sessionId,
          );
        }
        await cdp.send("Page.navigate", { url }, attached.sessionId);
        await Promise.race([loaded, sleep(deadline)]);

        // A page that renders its text after load is common enough to be worth
        // waiting for: poll until the length stops changing.
        let previous = -1;
        let text = "";
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const peek = await cdp.send<{ result?: { value?: string } }>(
            "Runtime.evaluate",
            {
              expression:
                'JSON.stringify({ title: document.title, text: document.body ? document.body.innerText : "" })',
              returnByValue: true,
            },
            attached.sessionId,
          );
          const page = JSON.parse(peek.result?.value ?? "{}") as { title?: string; text?: string };
          text = page.text ?? "";
          if (text.length > 0 && text.length === previous) {
            await cdp.send("Target.closeTarget", { targetId: target.targetId });
            return { title: page.title ?? "", text };
          }
          previous = text.length;
          await sleep(500);
        }

        await cdp.send("Target.closeTarget", { targetId: target.targetId });
        return text.trim() ? { title: "", text } : null;
      } catch (error) {
        // A page the browser could not load is one this cannot help with; the
        // caller records the original failure instead.
        if (process.env.BOOKMARK_ATLAS_DEBUG) console.error("render:", error);
        return null;
      }
    },
    close,
  };
}
