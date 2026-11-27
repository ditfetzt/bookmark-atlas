import assert from "node:assert/strict";
import test from "node:test";

import { pruneBrowsers } from "../src/browserprune.ts";
import { openDatabase } from "../src/db.ts";

// The command is a report now: it never opens a browser file, so the test owns no
// files either. What it must get right is which links it is willing to call dead.

const GONE = "https://example.com/gone";
const NO_HOST = "https://dead.example.com/page";
const ALIVE = "https://example.com/alive";
const REFUSED = "https://example.com/refused";

function database() {
  const db = openDatabase(":memory:");
  const stamp = "2026-01-01";
  db.prepare(
    "INSERT INTO integrations (id, provider, account, created_at, updated_at) VALUES (1, 'brave', 'Default', ?, ?)",
  ).run(stamp, stamp);

  const insertResource = db.prepare(
    "INSERT INTO resources (id, canonical_url, resource_type, title, created_at, updated_at) VALUES (?, ?, 'web_page', ?, ?, ?)",
  );
  insertResource.run(1, GONE, "Gone", stamp, stamp);
  insertResource.run(2, NO_HOST, "No host", stamp, stamp);
  insertResource.run(3, ALIVE, "Alive", stamp, stamp);
  insertResource.run(4, REFUSED, "Refused", stamp, stamp);

  const insertSave = db.prepare(
    "INSERT INTO saves (integration_id, provider_external_id, resource_id, saved_at, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)",
  );
  insertSave.run("a", 1, stamp, stamp, stamp);
  insertSave.run("b", 2, stamp, stamp, stamp);
  insertSave.run("c", 3, stamp, stamp, stamp);
  insertSave.run("d", 4, stamp, stamp, stamp);

  const insertState = db.prepare(
    "INSERT INTO resource_fetch_state (resource_id, kind, status, last_checked_at, error_message) VALUES (?, 'web_page', 'failed', ?, ?)",
  );
  insertState.run(1, stamp, "HTTP 404 Not Found");
  insertState.run(2, stamp, "fetch failed: getaddrinfo ENOTFOUND dead.example.com");
  // A page that was read fine: it must never appear, whatever its neighbours say.
  db.prepare(
    "INSERT INTO resource_fetch_state (resource_id, kind, status, last_checked_at, error_message) VALUES (3, 'web_page', 'available', ?, NULL)",
  ).run(stamp);
  insertState.run(4, stamp, "HTTP 403 Forbidden");
  return db;
}

test("a page is listed when a server said it is gone", async () => {
  const db = database();
  const result = await pruneBrowsers(db, { resolves: async () => false });
  const urls = result.deletions.flatMap((entry) => entry.candidates.map((row) => row.url));
  assert.deepEqual(urls.sort(), [GONE, NO_HOST].sort());
  db.close();
});

test("a refusal is never listed, and neither is a hosted page", async () => {
  const db = database();
  const result = await pruneBrowsers(db, { resolves: async () => false });
  const urls = result.deletions.flatMap((entry) => entry.candidates.map((row) => row.url));
  assert.equal(urls.includes(REFUSED), false, "a 403 may answer tomorrow");
  assert.equal(urls.includes(ALIVE), false, "a 404 on one run does not condemn a page that answers now");
  db.close();
});

test("a host that resolves after all is not called dead", async () => {
  const db = database();
  // Same row, but the second observation says the host is alive: a wifi outage
  // must not turn into a deletion.
  const result = await pruneBrowsers(db, { resolves: async () => true });
  const urls = result.deletions.flatMap((entry) => entry.candidates.map((row) => row.url));
  assert.deepEqual(urls, [GONE]);
  db.close();
});

test("the report says which browser, so the reader knows where to look", async () => {
  const db = database();
  const result = await pruneBrowsers(db, { resolves: async () => false });
  assert.equal(result.deletions.length, 1);
  assert.equal(result.deletions[0]?.provider, "brave");
  assert.equal(result.deletions[0]?.profile, "Default");
  assert.equal(result.candidates, 2);
  db.close();
});
