import { canonicalBookmarkUrl } from "./browsers.ts";
import type { AtlasDatabase } from "./db.ts";
import { classifyDeath, hostResolves, type BookmarkDeath } from "./failure.ts";

/**
 * Which saved pages are dead, and where they came from — a report, not a change.
 *
 * This used to rewrite the browser's bookmarks file. It no longer does, and the
 * reason is measurable: Chromium's `Bookmarks` document carries a top-level
 * `checksum` over its contents, and the file we wrote re-serialised the tree
 * after deleting a node, leaving a checksum that no longer matched. Chromium may
 * then restore an older copy or discard the model — over deleting a 404.
 *
 * The safer route already exists and needs no permission at all: delete the
 * bookmark in the browser, and the next `sync browsers` notices the gap, hides
 * the save, and `prune` forgets it. What this command adds is the one thing that
 * route cannot: telling you *which* links are dead, before you go looking.
 */

export type BrowserDeletion = {
  provider: string;
  profile: string;
  candidates: Array<{ url: string; title: string; death: BookmarkDeath }>;
};

export type BrowserPruneResult = {
  deletions: BrowserDeletion[];
  candidates: number;
};

export async function pruneBrowsers(
  db: AtlasDatabase,
  options: {
    /** Skip the "does the host resolve" question, for a deterministic test. */
    resolves?: (url: string) => Promise<boolean>;
  } = {},
): Promise<BrowserPruneResult> {
  const resolves = options.resolves ?? hostResolves;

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

  const deletions: BrowserDeletion[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const death = classifyDeath(row.error ?? "");
    if (!death) continue;
    // A host that cannot resolve is only dead if it does not resolve *now* either:
    // two observations, so a wifi outage cannot condemn a bookmark.
    if (death === "unresolvable" && (await resolves(row.url))) continue;

    const key = canonicalBookmarkUrl(row.url);
    if (seen.has(key)) continue;
    seen.add(key);

    let deletion = deletions.find(
      (entry) => entry.provider === row.provider && entry.profile === row.profile,
    );
    if (!deletion) {
      deletion = { provider: row.provider, profile: row.profile, candidates: [] };
      deletions.push(deletion);
    }
    deletion.candidates.push({ url: row.url, title: row.title ?? row.url, death });
  }

  return { deletions, candidates: deletions.reduce((total, entry) => total + entry.candidates.length, 0) };
}
