import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import {
  backupBrowserFile,
  classifyDeath,
  pruneBrowsers,
  readChromiumTree,
  removeChromiumBookmarks,
} from "../src/browserprune.ts";
import { openDatabase } from "../src/db.ts";

// Deleting a bookmark from someone's browser is the one irreversible thing this
// project can do, so the test owns every file it touches and replaces the helper
// with a copy this process is allowed to make.
const dir = mkdtempSync(join(tmpdir(), "atlas-browserprune-"));
process.env.BOOKMARK_ATLAS_DATA_DIR = join(dir, "data");
after(() => rmSync(dir, { recursive: true, force: true }));

const DEAD = "https://example.com/gone";
const DEAD_IN_FOLDER = "https://example.com/gone-too";
const ALIVE = "https://example.com/alive";

function browserFile(): string {
  const file = join(dir, "Bookmarks");
  writeFileSync(
    file,
    JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [
            { type: "url", name: "Gone", url: DEAD },
            { type: "url", name: "Alive", url: ALIVE },
            {
              type: "folder",
              name: "Stuff",
              children: [{ type: "url", name: "Gone too", url: DEAD_IN_FOLDER }],
            },
          ],
        },
        other: { children: [] },
        synced: { children: [] },
      },
      version: 1,
    }),
  );
  return file;
}

function database() {
  const db = openDatabase(":memory:");
  const stamp = "2026-01-01";
  db.prepare(
    "INSERT INTO integrations (id, provider, account, created_at, updated_at) VALUES (1, 'brave', 'Default', ?, ?)",
  ).run(stamp, stamp);

  const insertResource = db.prepare(
    "INSERT INTO resources (id, canonical_url, resource_type, title, created_at, updated_at) VALUES (?, ?, 'web_page', ?, ?, ?)",
  );
  insertResource.run(1, DEAD, "Gone", stamp, stamp);
  insertResource.run(2, DEAD_IN_FOLDER, "Gone too", stamp, stamp);
  insertResource.run(3, ALIVE, "Alive", stamp, stamp);

  const insertSave = db.prepare(
    "INSERT INTO saves (integration_id, provider_external_id, resource_id, saved_at, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)",
  );
  insertSave.run("a", 1, stamp, stamp, stamp);
  insertSave.run("b", 2, stamp, stamp, stamp);
  insertSave.run("c", 3, stamp, stamp, stamp);

  const insertState = db.prepare(
    "INSERT INTO resource_fetch_state (resource_id, kind, status, last_checked_at, error_message) VALUES (?, 'web_page', 'failed', ?, ?)",
  );
  insertState.run(1, stamp, "HTTP 404 Not Found");
  insertState.run(2, stamp, "HTTP 410 Gone");
  insertState.run(3, stamp, "HTTP 403 Forbidden");
  return db;
}

const ownFiles = {
  read: (file: string, local: string) => {
    writeFileSync(local, readFileSync(file));
    return true;
  },
  write: (local: string, file: string) => {
    writeFileSync(file, readFileSync(local));
    return { ok: true };
  },
};

function options(file: string) {
  return {
    sources: [{ provider: "brave", kind: "chromium" as const, profile: "Default", path: file }],
    storage: ownFiles,
    isRunning: () => false,
    resolves: async () => false,
  };
}

test("a 403 is never a reason to delete a bookmark", () => {
  assert.equal(classifyDeath("HTTP 403 Forbidden"), null);
  assert.equal(classifyDeath("HTTP 429 Too Many Requests"), null);
  assert.equal(classifyDeath("fetch failed"), null);
  assert.equal(classifyDeath("HTTP 404 Not Found"), "gone");
  assert.equal(classifyDeath("HTTP 410 Gone"), "gone");
  assert.equal(classifyDeath("getaddrinfo ENOTFOUND nope.example"), "unresolvable");
});

test("removing takes the leaves and leaves the folders standing", () => {
  const tree = readChromiumTree(browserFile());
  const removed = removeChromiumBookmarks(tree, new Set([DEAD, DEAD_IN_FOLDER]));
  assert.equal(removed.length, 2);
  const urls = JSON.stringify(tree);
  assert.equal(urls.includes(DEAD), false);
  assert.equal(urls.includes(ALIVE), true);
  // The folder that held a deleted bookmark must still exist, and be empty.
  const folder = (tree.roots?.bookmark_bar?.children ?? []).find((node) => node.name === "Stuff");
  assert.ok(folder, "the folder itself must survive its deleted child");
  assert.deepEqual(folder?.children, []);
});

test("a dry run reports and changes nothing", async () => {
  const file = browserFile();
  const before = readFileSync(file, "utf8");
  const db = database();
  const result = await pruneBrowsers(db, { ...options(file), apply: false });
  assert.equal(result.candidates, 2);
  assert.equal(result.removed, 0);
  assert.equal(readFileSync(file, "utf8"), before);
  db.close();
});

test("applying deletes the bookmarks, backs the file up and hides the saves", async () => {
  const file = browserFile();
  const db = database();
  const result = await pruneBrowsers(db, { ...options(file), apply: true });

  assert.equal(result.removed, 2);
  const remaining = readFileSync(file, "utf8");
  assert.equal(remaining.includes(DEAD), false);
  assert.equal(remaining.includes(ALIVE), true);

  const backup = result.deletions[0]?.backup ?? "";
  assert.ok(backup.length > 0 && existsSync(backup), "a backup must exist before the file is replaced");
  // The backup still holds what was deleted, which is the whole point of it.
  assert.equal(readFileSync(backup, "utf8").includes(DEAD), true);
  assert.equal(readdirSync(join(dir, "data", "backups")).length, 1);

  const active = db.prepare("SELECT COUNT(*) AS n FROM saves WHERE unsaved_at IS NULL").get() as { n: number };
  assert.equal(active.n, 1);
  db.close();
});

test("a wrong-signed JSON file is not written back", async () => {
  const file = join(dir, "Broken");
  writeFileSync(file, "{ half a file");
  const db = database();
  await assert.rejects(() => pruneBrowsers(db, { ...options(file), apply: true }));
  assert.equal(readFileSync(file, "utf8"), "{ half a file");
  db.close();
});

test("backups are bounded: the newest few are kept, the rest go", () => {
  // An archive that grows forever is its own kind of damage, and the useful copy
  // is always the last one.
  for (let index = 0; index < 14; index += 1) {
    const copy = join(dir, `Bookmarks-${index}`);
    writeFileSync(copy, `{"roots":{}}`);
    const backup = backupBrowserFile(copy);
    assert.equal(statSync(backup).mode & 0o777, 0o600, "a backup is not world-readable");
  }
  const kept = readdirSync(join(dir, "data", "backups"));
  assert.ok(kept.length <= 10, `kept ${kept.length} backups`);
});
