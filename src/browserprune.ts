import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lookup } from "node:dns/promises";
import { basename, join } from "node:path";

import { canonicalBookmarkUrl, discoverBrowserSources } from "./browsers.ts";
import { atlasDataDir, type AtlasDatabase } from "./db.ts";
import { helperCopy, helperPut } from "./helper.ts";

/**
 * Deleting a bookmark from the browser it came from.
 *
 * This is the only place in the project that writes to a browser's own files,
 * so it is deliberately narrow:
 *
 *   - one format, the Chromium JSON tree, because it is a single document that
 *     can be parsed whole and written atomically;
 *   - the browser must be closed. It holds bookmarks in memory and rewrites the
 *     file on the next change, so an edit to a running browser can vanish or
 *     leave the file half-written. There is no way to ask it nicely without an
 *     extension, and an extension is a dependency this tool does not have;
 *   - only pages a server said are gone (404, 410) or whose host no longer
 *     resolves, confirmed again at this moment. "Refused" never qualifies: a 403
 *     is a site being a site and may answer tomorrow;
 *   - the whole file is copied aside first, into the data directory, and the new
 *     file is written beside the old one and renamed into place.
 *
 * Every browser profile is unreadable from a terminal on macOS, so both the read
 * and the write go through the helper app, which is the only process here
 * holding that permission.
 */

export type BookmarkDeath = "gone" | "unresolvable";

export type BrowserDeletion = {
  provider: string;
  profile: string;
  file: string;
  /** Present when this browser cannot be pruned at all. */
  reason?: string;
  candidates: Array<{ url: string; title: string; death: BookmarkDeath }>;
  removed: Array<{ url: string; title: string; folder: string[] }>;
  backup?: string;
};

export type BrowserPruneResult = {
  deletions: BrowserDeletion[];
  candidates: number;
  removed: number;
  applied: boolean;
};

/** Reading and writing a browser file. Replaced in tests, which own their files. */
export type PruneStorage = {
  read: (file: string, local: string) => boolean;
  write: (local: string, file: string) => { ok: boolean; message?: string };
};

const helperStorage: PruneStorage = {
  read: (file, local) => helperCopy(file, local),
  write: (local, file) => helperPut(local, file),
};

/** Chromium's on-disk shape, as far as this needs to know it. */
type ChromiumNode = {
  type?: string;
  name?: string;
  url?: string;
  children?: ChromiumNode[];
};

export type ChromiumTree = { roots?: Record<string, ChromiumNode> };

/** The process name a browser shows in `pgrep`, per provider. */
const APP_NAMES: Record<string, string> = {
  brave: "Brave Browser",
  chrome: "Google Chrome",
  chromium: "Chromium",
  edge: "Microsoft Edge",
  vivaldi: "Vivaldi",
  opera: "Opera",
};

function browserIsRunning(provider: string): boolean {
  const name = APP_NAMES[provider];
  if (!name) return true;
  // Anything other than "not found" counts as running: a browser this cannot
  // check is a browser this must not write to.
  return spawnSync("pgrep", ["-x", name], { encoding: "utf8" }).status === 0;
}

export function readChromiumTree(file: string): ChromiumTree {
  return JSON.parse(readFileSync(file, "utf8")) as ChromiumTree;
}


/**
 * Take matching bookmarks out of the tree, in place.
 *
 * Children are walked backwards so removing one does not shift the next.
 */
export function removeChromiumBookmarks(
  tree: ChromiumTree,
  urls: Set<string>,
): Array<{ url: string; title: string; folder: string[] }> {
  const removed: Array<{ url: string; title: string; folder: string[] }> = [];
  const visit = (node: ChromiumNode, folder: string[]): void => {
    if (!Array.isArray(node.children)) return;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (!child) continue;
      if (child.type === "url" && typeof child.url === "string") {
        if (urls.has(canonicalBookmarkUrl(child.url))) {
          removed.push({ url: child.url, title: child.name ?? child.url, folder });
          node.children.splice(index, 1);
        }
        continue;
      }
      visit(child, child.name ? [...folder, child.name] : folder);
    }
  };
  for (const root of Object.values(tree.roots ?? {})) visit(root, []);
  return removed;
}

/** Write a tree to a path this process owns. */
function writeChromiumTree(file: string, tree: ChromiumTree): void {
  const temporary = `${file}.atlas-partial`;
  writeFileSync(temporary, `${JSON.stringify(tree, null, 3)}\n`);
  renameSync(temporary, file);
}

/** How many browser-file backups to keep. Each is one browser's whole list. */
const BACKUP_KEEP = 10;

/**
 * Keep the copy that was read, so a bad deletion is one file copy away from undone.
 *
 * Backups are pruned to the newest few: an archive that grows forever is its own
 * kind of damage, and the useful one is always the last. They are written 0600
 * because a bookmarks file is still a list of everywhere someone goes.
 */
export function backupBrowserFile(copy: string): string {
  const directory = join(atlasDataDir(), "backups");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = join(directory, `${stamp}-${basename(copy)}`);
  copyFileSync(copy, backup);
  chmodSync(backup, 0o600);

  const stampPattern = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-.*$/;
  const existing = readdirSync(directory)
    .filter((name) => stampPattern.test(name))
    .sort()
    .reverse();
  for (const stale of existing.slice(BACKUP_KEEP)) {
    rmSync(join(directory, stale), { force: true });
  }
  return backup;
}

/** Whether a host still resolves, asked now rather than trusted from the past. */
export async function hostResolves(url: string): Promise<boolean> {
  try {
    const host = new URL(url).hostname;
    // A loopback or bare address never has a record to lose, so it is not a dead
    // site — it is a page this simply cannot reach.
    if (!host.includes(".") || /^[0-9.]+$/.test(host)) return true;
    await lookup(host);
    return true;
  } catch {
    return false;
  }
}

/**
 * A page is deletable when a server said the resource is gone, or when its host
 * does not resolve today *and* the recorded failure was also about resolution —
 * two observations, so a wifi outage cannot delete anything.
 */
export function classifyDeath(error: string): BookmarkDeath | null {
  if (/\bHTTP (404|410)\b/.test(error)) return "gone";
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME|ERR_NAME_NOT_RESOLVED/.test(error)) return "unresolvable";
  return null;
}

export async function pruneBrowsers(
  db: AtlasDatabase,
  options: {
    apply?: boolean;
    sources?: ReturnType<typeof discoverBrowserSources>;
    storage?: PruneStorage;
    /** Skip the "does the host resolve" question, for a deterministic test. */
    resolves?: (url: string) => Promise<boolean>;
    /** Skip the process check, for a deterministic test. */
    isRunning?: (provider: string) => boolean;
  } = {},
): Promise<BrowserPruneResult> {
  const apply = options.apply === true;
  const storage = options.storage ?? helperStorage;
  const resolves = options.resolves ?? hostResolves;
  const isRunning = options.isRunning ?? browserIsRunning;

  const rows = db
    .prepare(`
      SELECT r.canonical_url AS url, r.title AS title, f.error_message AS error,
             i.provider AS provider, i.account AS profile
      FROM resources r
      JOIN saves s ON s.resource_id = r.id AND s.unsaved_at IS NULL
      JOIN integrations i ON i.id = s.integration_id
      JOIN resource_fetch_state f ON f.resource_id = r.id AND f.kind = 'web_page'
      WHERE f.status = 'failed'
      ORDER BY r.canonical_url
    `)
    .all() as Array<{ url: string; title: string | null; error: string; provider: string; profile: string }>;

  const sources = options.sources ?? discoverBrowserSources();
  const deletions: BrowserDeletion[] = [];
  const byFile = new Map<string, BrowserDeletion>();

  for (const row of rows) {
    const death = classifyDeath(row.error ?? "");
    if (!death) continue;
    if (death === "unresolvable" && (await resolves(row.url))) continue;

    const source = sources.find(
      (entry) => entry.provider === row.provider && entry.profile === row.profile,
    );
    if (!source) continue;

    let deletion = byFile.get(source.path);
    if (!deletion) {
      deletion = {
        provider: source.provider,
        profile: source.profile,
        file: source.path,
        candidates: [],
        removed: [],
      };
      if (source.kind !== "chromium") {
        deletion.reason = `${source.kind} bookmarks cannot be pruned yet`;
      } else if (isRunning(source.provider)) {
        deletion.reason = `${source.provider} is running`;
      } else if (!existsSync(source.path)) {
        deletion.reason = "the bookmarks file is missing";
      }
      byFile.set(source.path, deletion);
      deletions.push(deletion);
    }
    if (deletion.candidates.some((entry) => entry.url === row.url)) continue;
    deletion.candidates.push({ url: row.url, title: row.title ?? row.url, death });
  }

  const scratch = join(atlasDataDir(), "helper-copy");
  const now = new Date().toISOString();
  const markRemoved = db.prepare(`
    UPDATE saves SET unsaved_at = ?, updated_at = ?
    WHERE unsaved_at IS NULL AND resource_id = (SELECT id FROM resources WHERE canonical_url = ?)
  `);

  let removed = 0;
  for (const deletion of deletions) {
    if (deletion.reason || !apply || deletion.candidates.length === 0) continue;
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const stem = `${Date.now()}-${deletion.provider}`;
    const local = join(scratch, `${stem}.json`);
    const staged = join(scratch, `${stem}-out.json`);

    if (!storage.read(deletion.file, local)) {
      deletion.reason = "the helper could not read the bookmarks file";
      continue;
    }
    // Read it, keep it as the backup, and only then let the working copy go: a
    // copy of a whole bookmark list is not something to leave lying about, but it
    // is exactly what has to be kept until the replacement is written.
    const tree = readChromiumTree(local);
    deletion.backup = backupBrowserFile(local);
    rmSync(local, { force: true });
    const urls = new Set(deletion.candidates.map((entry) => canonicalBookmarkUrl(entry.url)));
    const gone = removeChromiumBookmarks(tree, urls);
    if (gone.length === 0) continue;

    writeChromiumTree(staged, tree);
    const put = storage.write(staged, deletion.file);
    rmSync(staged, { force: true });
    if (!put.ok) {
      deletion.reason = put.message ?? "the helper could not write the bookmarks file";
      continue;
    }

    deletion.removed = gone;
    removed += gone.length;

    // Saves are marked removed rather than deleted: `prune` is the step that
    // forgets, and it stays undoable until then.
    for (const entry of gone) markRemoved.run(now, now, canonicalBookmarkUrl(entry.url));
  }

  return {
    deletions,
    candidates: deletions.reduce((total, entry) => total + entry.candidates.length, 0),
    removed,
    applied: apply,
  };
}
