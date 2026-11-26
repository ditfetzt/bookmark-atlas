import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Read a page in a browser that never comes to the front.
 *
 * Some sites refuse anything that is not a real window: every headless
 * configuration we tried got the block page, with WebGL, with
 * `navigator.webdriver` false, and with the geometry and screen properties
 * patched too, so the signal is below JavaScript. A headed browser gets the
 * article every time — but launching one normally steals focus, and the window
 * position is ignored and clamped back on screen, which is the opposite of
 * helpful while someone is working.
 *
 * Two things make it quiet, measured on macOS 27:
 *
 *   --no-startup-window        the app launches without a window and does not
 *                              activate: focus does not move.
 *   background: true           the window is created behind the active one and
 *                              is never brought forward: focus still does not
 *                              move.
 *
 * The page reports `visibility: visible` and `hasFocus: false`, which is
 * ordinary for any window behind another, and it returns the full article.
 * The site is satisfied, and nothing appears in front of the reader.
 *
 * No dependency: Node ships a WebSocket, and the DevTools protocol is JSON over
 * it.
 */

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

/** Below this, the document is still a shell rather than a page. */
const STABLE_MIN_CHARS = 200;

export type Renderer = {
  /** The readable text of a page, or null if the browser could not produce one. */
  render(url: string, options?: { cookie?: string | null }): Promise<RenderedPage | null>;
  /** Where the window sits, for the record: "was the reader disturbed?" */
  windowBounds(): Promise<{ left: number; top: number; state: string } | null>;
  close(): void;
};

/** Diagnostics go to stderr, never to the output the caller parses. */
function debug(message: string): void {
  if (process.env.BOOKMARK_ATLAS_DEBUG) process.stderr.write(`render: ${message}\n`);
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

type Frame = { id?: number; method?: string; result?: unknown; error?: { message?: string } };

type Cdp = {
  /** Resolves with the result, or with the protocol's error as a thrown Error. */
  send: <T>(method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<T>;
  on: (method: string, handler: () => void) => void;
  close: () => void;
};

function openSocket(url: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let nextId = 1;
    const pending = new Map<number, (frame: Frame) => void>();
    const handlers = new Map<string, () => void>();

    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as Frame;
      if (frame.id !== undefined) {
        pending.get(frame.id)?.(frame);
        pending.delete(frame.id);
      } else if (frame.method) {
        handlers.get(frame.method)?.();
      }
    });
    socket.addEventListener("error", () => reject(new Error("could not talk to the browser")));
    socket.addEventListener("open", () =>
      resolve({
        send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
          return new Promise<T>((done, fail) => {
            const id = nextId++;
            pending.set(id, (frame) => {
              if (frame.error) fail(new Error(frame.error.message ?? method));
              else done(frame.result as T);
            });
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
      // The port opens a few hundred milliseconds after launch; keep waiting.
    }
    await sleep(200);
  }
  throw new Error("the browser did not open a debugging port");
}

/**
 * Start the browser once and reuse it for a batch.
 *
 * One launch for the whole run, and one window for the whole run: a tab costs
 * almost nothing after that.
 */
export async function openRenderer(options: { timeoutMs?: number } = {}): Promise<Renderer | null> {
  const binary = findBrowser();
  if (!binary) return null;

  const port = 9200 + Math.floor(Math.random() * 400);
  const profile = mkdtempSync(join(tmpdir(), "atlas-render-"));
  let child: ChildProcess | null = spawn(
    binary,
    [
      // No window yet, and no activation: this is what keeps focus where it is.
      "--no-startup-window",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      // A desktop-sized window, so pages see an ordinary viewport. It opens
      // behind whatever is in front and is never brought forward.
      "--window-size=1200,800",
      // Bound to loopback explicitly rather than by relying on a default: this is
      // the one door the renderer opens, and it must not be reachable from another
      // machine if a default ever changes.
      //
      // A pipe would be better — no door at all — but Chromium's pipe mode is
      // itself detectable: measured back to back on the same page, the port gives
      // the 14,000-character article and the pipe gives the block page. Since a
      // port is the price of the feature working, it stays bound to 127.0.0.1,
      // lives only for one batch, and carries session cookies only when the
      // reader asked for --cookies.
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
    ],
    { stdio: "ignore" },
  );

  const close = (): void => {
    child?.kill("SIGKILL");
    child = null;
    // The browser is still writing its profile when the signal lands, so the
    // first unlink can find the folder non-empty; retrying is cheaper than
    // leaving a hundred megabytes in the temporary directory.
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  let cdp: Cdp;
  try {
    cdp = await connect(port);
  } catch {
    close();
    return null;
  }

  const deadline = options.timeoutMs ?? 20_000;
  let windowId: number | null = null;

  return {
    async render(url: string, renderOptions: { cookie?: string | null } = {}): Promise<RenderedPage | null> {
      let targetId: string | null = null;
      try {
        // The first tab needs a window, so it asks for one — in the background,
        // which is the part that keeps it from taking focus. Later tabs join the
        // window that already exists.
        const target = await cdp.send<{ targetId: string }>("Target.createTarget", {
          url: "about:blank",
          background: true,
          newWindow: windowId === null,
        });
        targetId = target.targetId;
        debug(`target ${target.targetId}`);

        const attached = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        const session = attached.sessionId;
        debug(`attached ${session}`);

        if (windowId === null) {
          const window = await cdp
            .send<{ windowId: number }>("Browser.getWindowForTarget", { targetId })
            .catch(() => {
              // Knowing where the window sits is a nicety; rendering must not
              // fail because the browser declined to say.
              return { windowId: -1 };
            });
          windowId = window.windowId > 0 ? window.windowId : null;
        }

        const loaded = new Promise<void>((resolve) => cdp.on("Page.loadEventFired", resolve));
        await cdp.send("Page.enable", {}, session);
        if (renderOptions.cookie) {
          await cdp.send("Network.enable", {}, session);
          // Not setExtraHTTPHeaders: that applies to every request the tab makes,
          // so a session for the bookmarked host would ride along to every CDN,
          // analytics pixel and iframe on the page. Cookies are set for that host
          // only, which is what a browser does.
          const host = new URL(url).hostname;
          for (const pair of renderOptions.cookie.split(";")) {
            const [name, ...value] = pair.split("=");
            if (!name) continue;
            await cdp.send(
              "Network.setCookie",
              {
                name: name.trim(),
                value: value.join("=").trim(),
                domain: host,
                path: "/",
                secure: url.startsWith("https:"),
              },
              session,
            ).catch(() => {
              // A cookie the browser will not accept is not a reason to stop: the
              // page still loads, only without that one session.
            });
          }
        }
        await cdp.send("Page.navigate", { url }, session);
        await Promise.race([loaded, sleep(deadline)]);
        debug("navigated, load settled");

        // Text on a page that builds itself after load arrives late. A body with
        // two characters in it is an empty document, not a finished one, so a
        // short body never counts as settled; and the longest text seen wins,
        // because a page can also shrink itself while it replaces a shell.
        let previous = -1;
        let settled = 0;
        let best = "";
        let title = "";
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const peek = await cdp.send<{ result?: { value?: string } }>(
            "Runtime.evaluate",
            {
              // innerText needs layout; textContent does not, so a throttled tab
              // still yields its words.
              expression: `JSON.stringify({
                title: document.title,
                text: document.body ? (document.body.innerText || document.body.textContent || "") : "",
              })`,
              returnByValue: true,
            },
            session,
          );
          const page = JSON.parse(peek.result?.value ?? "{}") as { title?: string; text?: string };
          const text = page.text ?? "";
          if (text.length > best.length) best = text;
          if (page.title) title = page.title;
          settled = text.length > STABLE_MIN_CHARS && text.length === previous ? settled + 1 : 0;
          if (settled >= 2) break;
          previous = text.length;
          await sleep(500);
        }

        return best.trim() ? { title, text: best } : null;
      } catch (error) {
        // The caller records the original fetch failure; a rendering problem is
        // not a reason to lose that.
        debug(`render failed: ${String(error)}`);
        return null;
      } finally {
        if (targetId) {
          // Each page closes its own tab, so a long batch does not accumulate
          // hundreds of them.
          await cdp.send("Target.closeTarget", { targetId }).catch(() => {
            // The tab is closed by the browser anyway when the batch ends; a
            // failure here loses nothing but an early free.
          });
        }
      }
    },
    async windowBounds() {
      if (windowId === null) return null;
      try {
        const bounds = await cdp.send<{ bounds: { left: number; top: number; windowState: string } }>(
          "Browser.getWindowBounds",
          { windowId },
        );
        return { left: bounds.bounds.left, top: bounds.bounds.top, state: bounds.bounds.windowState };
      } catch {
        // No bounds means no measurement to report, which the caller treats as
        // "unknown" rather than as a failure of the render itself.
        return null;
      }
    },
    close,
  };
}
