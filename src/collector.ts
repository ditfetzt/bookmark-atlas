import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { discoverBrowserSources } from "./browsers.ts";
import { atlasDataDir, type AtlasDatabase } from "./db.ts";
import { helperCopyResult } from "./helper.ts";
import { importXJsonFile, type XImportResult } from "./x.ts";

/** The browsers TweetXVault knows how to take cookies from. `ego` is ours only. */
const TWEETXVAULT_BROWSERS = new Set(["chrome", "chromium", "brave", "edge", "vivaldi", "arc", "opera"]);

export type CollectXOptions = {
  account?: string;
  full?: boolean;
  keepExport?: boolean;
  fast?: boolean;
};

/**
 * One line that says what actually failed.
 *
 * TweetXVault is a Python program, so a crash arrives as a rich traceback: a
 * boxed stack of frames ending in `ValueError: ...`, wrapped across dozens of
 * lines. Passing that through turns a one-line failure into a wall of text in
 * the CLI, and in a palette notice that has room for a single row.
 */
export function summariseToolError(output: string): string {
  const flat = output.replace(/[\u2500-\u257f]/g, " ").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  // The last exception in the text is the one that ended the run; earlier ones
  // are usually the same failure echoed up a stack frame. The message runs from
  // the name to the end of the last one, so it cannot swallow a later exception.
  const names = [...flat.matchAll(/([A-Za-z_][\w.]*(?:Error|Exception)): /g)];
  const last = names.at(-1);
  if (!last || last.index === undefined) return output.trim();
  const start = last.index + last[0].length;
  return `${last[1] ?? "Error"}: ${flat.slice(start, start + 240).trim()}`;
}

/** Does this cookie store hold an X login? Read from our own copy, not the browser's. */
function hasXCookies(file: string): boolean {
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM cookies WHERE host_key LIKE '%x.com'")
        .get() as { n: number };
      return row.n > 0;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/**
 * A readable copy of the browser profile that holds the X login.
 *
 * TweetXVault reads the cookie store itself, and when macOS blocks that it
 * cannot sign in at all. The helper can copy the two files Chromium needs — the
 * cookie store and its Local State — into a directory of ours, where nothing
 * guards them, and TweetXVault is pointed at the copy.
 */
function stageXProfile(directory: string): { browser: string; profilePath: string } | { reason: string } {
  const reasons: string[] = [];
  for (const source of discoverBrowserSources()) {
    if (source.kind !== "chromium") continue;
    if (!TWEETXVAULT_BROWSERS.has(source.provider)) continue;
    const profileDir = dirname(source.path);
    const stagedRoot = join(directory, "profile", source.provider);
    const staged = join(stagedRoot, source.profile);
    mkdirSync(staged, { recursive: true });
    const copies = [
      helperCopyResult(join(dirname(profileDir), "Local State"), join(stagedRoot, "Local State")),
      helperCopyResult(join(profileDir, "Cookies"), join(staged, "Cookies")),
    ];
    const refused = copies.find((copy) => !copy.ok);
    if (refused && !refused.ok) {
      reasons.push(`helper could not copy ${source.provider} cookies: ${refused.message}`);
      continue;
    }
    if (!hasXCookies(join(staged, "Cookies"))) {
      reasons.push(`no X login found in ${source.provider} (${source.profile})`);
      continue;
    }
    return { browser: source.provider, profilePath: staged };
  }
  return { reason: reasons.join("; ") || "no supported Chromium browser found" };
}

function run(executable: string, args: string[]): void {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error) throw new Error(`Unable to run ${executable}: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = summariseToolError(result.stderr || result.stdout || "");
    // The reason leads and the tool name follows. The arguments are what a reader
    // least needs, and what a single-row notice cuts off first.
    throw new Error(
      detail ? `${executable}: ${detail}` : `${executable} ${args.join(" ")} failed to run`,
    );
  }
}

// Keep updating the X integration that already holds the most saves, so a
// collection import does not duplicate saves under a second account.
function resolveXAccount(db: AtlasDatabase, explicit?: string): string {
  if (explicit) return explicit;
  const row = db.prepare(`
    SELECT account FROM integrations
    WHERE provider = 'x'
    ORDER BY (SELECT COUNT(*) FROM saves WHERE saves.integration_id = integrations.id) DESC, id
    LIMIT 1
  `).get() as { account: string } | undefined;
  return row?.account ?? "tweetxvault";
}

export function collectXBookmarks(db: AtlasDatabase, options: CollectXOptions = {}): XImportResult & { exportPath?: string } {
  const executable = process.env.BOOKMARK_ATLAS_TWEETXVAULT_BIN ?? "tweetxvault";
  // Inside our own data folder: the helper refuses to copy a profile anywhere else.
  mkdirSync(atlasDataDir(), { recursive: true });
  const directory = mkdtempSync(join(atlasDataDir(), "x-sync-"));
  const exportPath = join(directory, "bookmarks.json");
  try {
    const syncArgs = ["sync", "bookmarks"];
    if (options.full) syncArgs.push("--full");
    // --fast keeps every text source (posts, articles, link unfurls) but skips
    // the multi-gigabyte media download. The full pass stays the default.
    if (options.fast) syncArgs.push("--skip-media");
    try {
      run(executable, syncArgs);
    } catch (error) {
      // TweetXVault signs in by reading the browser's cookie store, and macOS
      // refuses that when the terminal does not hold Full Disk Access. Retry
      // once against a copy the helper was allowed to make.
      const message = error instanceof Error ? error.message : String(error);
      if (!/cookie|Unable to read database|Operation not permitted/i.test(message)) throw error;
      const staged = stageXProfile(directory);
      if ("reason" in staged) throw new Error(`${message} [${staged.reason}]`);
      run(executable, [...syncArgs, "--browser", staged.browser, "--profile-path", staged.profilePath]);
    }
    run(executable, ["export", "json", "--collection", "bookmarks", "--out", exportPath]);
    const result = importXJsonFile(db, exportPath, {
      account: resolveXAccount(db, options.account),
      reconcile: true,
    });
    return options.keepExport ? { ...result, exportPath } : result;
  } finally {
    if (!options.keepExport) rmSync(directory, { recursive: true, force: true });
  }
}
