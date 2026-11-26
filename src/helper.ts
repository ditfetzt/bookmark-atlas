import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { atlasDataDir } from "./db.ts";

/**
 * Talking to the helper app.
 *
 * macOS asks the *responsible* app for permission to read another app's files.
 * A program run from a terminal is not responsible for itself, so it inherits
 * the terminal's permissions; a separately signed bundle is, and holds Full Disk
 * Access on its own. See native/helper.c and docs/app-plan.md.
 *
 * `open` gives no exit status, and `open -W` cannot always find the process it
 * is meant to wait for, so the helper writes its result to a file and that file
 * is polled for.
 */

export type HelperResult =
  | { ok: true; bytes: number; entries: string[] }
  | { ok: false; message: string };

function helperAppPath(): string {
  return process.env.BOOKMARK_ATLAS_HELPER ?? join(homedir(), "Applications", "BookmarkAtlasHelper.app");
}

/** A blocking pause, without spawning anything to get one. */
function sleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function helperRun(command: "copy" | "list" | "put", args: string[]): HelperResult {
  const app = helperAppPath();
  if (!existsSync(app)) return { ok: false, message: "helper not installed" };

  const report = join(atlasDataDir(), "helper", "report.txt");
  try {
    mkdirSync(dirname(report), { recursive: true });
    rmSync(report, { force: true });
    spawnSync("open", ["-W", "-n", "-a", app, "--args", report, command, ...args], {
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (existsSync(report)) {
        const text = readFileSync(report, "utf8");
        if (!text.includes("status ok")) {
          const message = /^message (.+)$/m.exec(text)?.[1] ?? "the helper failed";
          return { ok: false, message };
        }
        const bytes = Number(/^bytes (\d+)$/m.exec(text)?.[1] ?? "0");
        const entries = [...text.matchAll(/^entry (.+)$/gm)].map((match) => match[1] ?? "");
        return { ok: true, bytes, entries };
      }
      sleep(50);
    }
    return { ok: false, message: "the helper did not answer" };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Copy one file through the helper. Returns false when it could not be read. */
export function helperCopy(source: string, destination: string): boolean {
  const ok = helperRun("copy", [source, destination]).ok;
  if (ok) {
    // What comes out of a browser profile is a cookies store or a bookmark list;
    // neither belongs to anyone but the person it was copied for.
    try {
      chmodSync(destination, 0o600);
    } catch {
      // A copy this cannot tighten is a copy the caller still needs; the data
      // directory itself is 0700, so it is not reachable by others anyway.
    }
  }
  return ok;
}

/**
 * Copy one file into a browser profile through the helper, which is the only
 * process here holding the permission to do it.
 *
 * The helper refuses anything that is not a Chromium bookmarks file, so a bug in
 * the caller cannot turn it into a way to overwrite arbitrary files.
 */
export function helperPut(source: string, destination: string): { ok: boolean; message?: string } {
  const result = helperRun("put", [source, destination]);
  if (result.ok) return { ok: true };
  if (/unknown command/i.test(result.message ?? "")) {
    // An older helper answers this way: it can copy files out but not back in.
    return {
      ok: false,
      message: "the helper is older than this version — run npm run build:helper, then grant it Full Disk Access again",
    };
  }
  return { ok: false, message: result.message };
}
