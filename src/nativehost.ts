import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { atlasDataDir } from "./db.ts";

/**
 * The program the browser starts when the extension asks it to save bookmarks.
 *
 * This exists so the tool never needs Full Disk Access for bookmarks: the
 * browser already has permission to read its own bookmarks, so the extension
 * hands them over the browser's native-messaging pipe and this writes them where
 * the importer looks. Nothing privileged happens on this side — a plain file in
 * the user's own data directory.
 *
 * The protocol is four bytes of length in little-endian order, then that many
 * bytes of UTF-8 JSON. It comes from the browser, so it is treated as untrusted:
 * a size cap, a shape check, and a refusal rather than a crash.
 */

/** A bookmark tree bigger than this is not a bookmark tree. */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export type ExportMessage = { command?: string; browser?: string; tree?: unknown };

/** Where the importer looks for what the extension sent. */
export function exportDirectory(): string {
  return join(atlasDataDir(), "browser-export");
}

export function exportPath(browser: string): string {
  const safe = /^[a-z]+$/.test(browser) ? browser : "chrome";
  return join(exportDirectory(), `${safe}.json`);
}

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/**
 * Take whole messages off the front of a buffer, leaving the rest.
 *
 * The browser writes whenever it likes, so a message can arrive in two halves.
 */
export function decodeFrames(buffer: Buffer): { messages: unknown[]; rest: Buffer } {
  const messages: unknown[] = [];
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32LE(offset);
    if (length > MAX_FRAME_BYTES) throw new Error(`message of ${length} bytes is too large`);
    if (buffer.length - offset - 4 < length) break;
    const body = buffer.subarray(offset + 4, offset + 4 + length);
    messages.push(JSON.parse(body.toString("utf8")));
    offset += 4 + length;
  }
  return { messages, rest: buffer.subarray(offset) };
}

/** Enough of a shape check to know the extension sent a bookmark tree. */
function isTree(value: unknown): value is unknown[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const first = value[0] as { children?: unknown };
  return typeof first === "object" && first !== null && Array.isArray(first.children);
}

/**
 * Save one export, atomically and privately.
 *
 * Written beside the target and renamed, so a reader never sees half a tree, and
 * 0600 because a bookmark list is a map of where someone goes.
 */
export function storeExport(browser: string, tree: unknown): { path: string; bytes: number } {
  if (!isTree(tree)) throw new Error("no bookmark tree in the message");
  const directory = exportDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = exportPath(browser);
  const temporary = `${path}.partial`;
  const body = JSON.stringify({ browser, receivedAt: new Date().toISOString(), tree });
  writeFileSync(temporary, body);
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
  return { path, bytes: Buffer.byteLength(body) };
}

/** The browser's own name for itself, from the process that started this one. */
const APP_PROVIDERS: Record<string, string> = {
  "Brave Browser": "brave",
  "Google Chrome": "chrome",
  "Chromium": "chromium",
  "Microsoft Edge": "edge",
  "Vivaldi": "vivaldi",
  "Opera": "opera",
};

/**
 * Which browser launched this host, asked of the process rather than of anything
 * the browser says about itself.
 *
 * It matters because Brave reports itself as Chrome to a page. A browser also
 * caches the path of a native host for its whole session, so this is what keeps
 * working when a manifest has been rewritten underneath it.
 */
export function providerFromParent(): string | null {
  try {
    const name = execFileSync("/bin/ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8" }).trim();
    const executable = name.split("/").pop() ?? name;
    const exact = APP_PROVIDERS[executable];
    if (exact) return exact;
    // A browser is not always the direct parent: it may be one of its own helper
    // processes, whose name starts with the browser's.
    const known = Object.keys(APP_PROVIDERS).find((app) => executable.startsWith(app));
    return known ? (APP_PROVIDERS[known] ?? null) : null;
  } catch {
    // Without a parent to ask, the caller falls back to what the message says.
    return null;
  }
}

/**
 * The browser's name, in decreasing order of trustworthiness: the script says it,
 * the launching process says it, a page says it — and a page has been known to lie.
 */
function namedProvider(): string | null {
  const fromScript = process.env.BOOKMARK_ATLAS_PROVIDER;
  if (fromScript) return fromScript;
  return providerFromParent();
}

/**
 * One line per launch, so "which browser do you think you are?" has an answer
 * instead of a guess. Bounded, private, and only written when a host runs.
 */
function trace(resolved: string | null, chosen: string): void {
  try {
    const path = join(exportDirectory(), "..", "native-host.log");
    mkdirSync(exportDirectory(), { recursive: true, mode: 0o700 });
    // No file yet is the normal first case, and asking its size used to throw
    // straight into the catch below — which is why the first three attempts left
    // no trace at all.
    if (existsSync(path) && statSync(path).size > 64 * 1024) writeFileSync(path, "");
    const parent = (() => {
      try {
        return execFileSync("/bin/ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8" }).trim();
      } catch {
        return "?";
      }
    })();
    appendFileSync(
      path,
      `${new Date().toISOString()} ppid=${process.ppid} parent="${parent}" env="${process.env.BOOKMARK_ATLAS_PROVIDER ?? ""}" resolved=${resolved ?? "-"} chose=${chosen}\n`,
      { mode: 0o600 },
    );
  } catch {
    // Diagnostics must never be the reason a bookmark sync fails.
  }
}

/** One message in, one answer out. Exported so a test can drive it directly. */
export function handleMessage(message: ExportMessage): { ok: boolean; bytes?: number; path?: string; error?: string } {
  try {
    if (message?.command !== "bookmarks") return { ok: false, error: "unknown command" };
    // The script the browser started names the browser, because a user agent
    // cannot be trusted to: Brave reports itself as Chrome.
    const resolved = namedProvider();
    const browser = resolved ?? (typeof message.browser === "string" ? message.browser : "chrome");
    trace(resolved, browser);
    const saved = storeExport(browser, message.tree);
    return { ok: true, bytes: saved.bytes, path: saved.path };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Read frames from stdin for as long as the browser keeps the pipe open. */
async function main(): Promise<void> {
  // Annotated, not inferred: the rest of a frame is a view, and a view is not
  // the same generic Buffer type as a fresh allocation.
  let buffer: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    buffer = Buffer.concat([buffer, chunk as Buffer]);
    let decoded;
    try {
      decoded = decodeFrames(buffer);
    } catch (error) {
      // A frame this cannot believe ends the conversation: the browser will start
      // a new host next time, and answering a broken stream only hides the fault.
      process.stderr.write(`bookmark-atlas host: ${String(error)}\n`);
      process.exit(1);
    }
    buffer = decoded.rest;
    for (const message of decoded.messages) {
      process.stdout.write(encodeFrame(handleMessage(message as ExportMessage)));
    }
  }
}

if (process.argv[1]?.endsWith("nativehost.js")) void main();
