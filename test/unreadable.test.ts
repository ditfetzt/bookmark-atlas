import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../src/db.ts";
import { classify, hideUnreadable, listUnreadable } from "../src/unreadable.ts";

test("a failure is grouped by whose fault it is", () => {
  // Only "gone" is safe to act on. A 403 may answer tomorrow, and deleting the
  // bookmark over it would lose the only record of where you wanted to go.
  assert.equal(classify("HTTP 404 Not Found"), "gone");
  assert.equal(classify("HTTP 410 "), "gone");
  assert.equal(classify("HTTP 403 "), "refused");
  assert.equal(classify("HTTP 429 "), "refused");
  assert.equal(classify("HTTP 530 "), "refused");
  assert.equal(classify("page exceeds 2097152 byte limit"), "too-large");
  assert.equal(classify("fetch failed"), "unreachable");
  assert.equal(classify("ENOTFOUND example.com"), "unreachable");
  assert.equal(classify("something else entirely"), "other");
});

function seed(): ReturnType<typeof openDatabase> {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO integrations (id, provider, account, created_at, updated_at)
    VALUES (1, 'brave', 'Default', '2026-01-01', '2026-01-01');
    INSERT INTO resources (id, canonical_url, resource_type, title, created_at, updated_at)
    VALUES (1, 'https://example.com/gone', 'web_page', 'Gone', '2026-01-01', '2026-01-01');
    INSERT INTO saves (integration_id, provider_external_id, resource_id, saved_at, created_at, updated_at)
    VALUES (1, 'page-1', 1, '2026-01-01', '2026-01-01', '2026-01-01');
    INSERT INTO resource_fetch_state (resource_id, kind, status, last_checked_at, error_message)
    VALUES (1, 'web_page', 'failed', '2026-01-01', 'HTTP 404 Not Found');
  `);
  return db;
}

test("a failed page is listed with its reason and group", () => {
  const db = seed();
  const rows = listUnreadable(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.group, "gone");
  assert.equal(rows[0]?.url, "https://example.com/gone");
  db.close();
});

test("hiding a page takes it out without deleting anything", () => {
  const db = seed();
  const hidden = hideUnreadable(db, [1]);
  assert.equal(hidden, 1);
  const save = db.prepare("SELECT unsaved_at FROM saves WHERE resource_id = 1").get() as {
    unsaved_at: string | null;
  };
  assert.ok(save.unsaved_at, "the save is marked removed, which hides it everywhere");
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM resources WHERE id = 1").get() as { n: number }).n,
    1,
    "the resource is still there: atlas prune is what deletes",
  );
  assert.equal(listUnreadable(db).length, 0, "and it leaves the unreadable list");
  db.close();
});
