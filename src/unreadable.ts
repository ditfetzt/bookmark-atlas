import type { AtlasDatabase } from "./db.ts";

/**
 * Pages whose text never arrived, grouped by whose fault that is.
 *
 * The distinction matters because only one group is safe to act on. A 404 is a
 * page that is gone; it will never come back and keeping it only makes the
 * collection look bigger than it is. A 403 or a 429 is a site being a site — it
 * may well answer tomorrow, and deleting the bookmark over it would lose the
 * only copy of where you wanted to go.
 */

export type UnreadableGroup = "gone" | "unreachable" | "refused" | "too-large" | "other";

export type Unreadable = {
  id: number;
  url: string;
  title: string;
  group: UnreadableGroup;
  why: string;
};

/** Which group an error message belongs to. */
export function classify(error: string): UnreadableGroup {
  if (/\bHTTP (404|410)\b/.test(error)) return "gone";
  if (/\bHTTP (401|403|429|503|530)\b/.test(error)) return "refused";
  if (/exceeds .* byte limit/i.test(error)) return "too-large";
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|aborted|timeout/i.test(error)) {
    return "unreachable";
  }
  return "other";
}

export function listUnreadable(db: AtlasDatabase): Unreadable[] {
  const rows = db.prepare(`
    SELECT r.id, r.canonical_url AS url, r.title, f.error_message AS why
    FROM resource_fetch_state f
    JOIN resources r ON r.id = f.resource_id
    JOIN saves s ON s.resource_id = r.id AND s.unsaved_at IS NULL
    WHERE f.kind = 'web_page' AND f.status = 'failed'
    GROUP BY r.id
    ORDER BY r.canonical_url
  `).all() as Array<{ id: number; url: string; title: string; why: string | null }>;

  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    title: row.title,
    why: row.why ?? "",
    group: classify(row.why ?? ""),
  }));
}

/**
 * Take pages out of the collection without deleting anything.
 *
 * Their saves are marked removed, which hides them from search, recall and the
 * palette at once — the same mechanism as switching a browser off. `atlas prune`
 * is still the step that actually deletes, so this can be undone by clearing
 * `unsaved_at`.
 */
export function hideUnreadable(db: AtlasDatabase, ids: number[]): number {
  if (ids.length === 0) return 0;
  const now = new Date().toISOString();
  const statement = db.prepare(
    "UPDATE saves SET unsaved_at = ?, updated_at = ? WHERE resource_id = ? AND unsaved_at IS NULL",
  );
  let hidden = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const id of ids) hidden += statement.run(now, now, id).changes as number;
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return hidden;
}
