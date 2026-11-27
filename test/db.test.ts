import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { atlasDataDir, databasePath, openDatabase } from "../src/db.ts";
import { atlasDataDir as paletteDataDir } from "../extensions/bookmark-atlas/index.ts";

/** Run `body` with the named env vars set (undefined deletes), then restore. */
function withEnv(vars: Record<string, string | undefined>, body: () => void): void {
  const previous = new Map(Object.keys(vars).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    body();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// The palette extension cannot import src/db.ts (a relative import would resolve
// against the symlink in ~/.pi/agent/extensions), so the rule is written twice.
// This is what stops the two copies drifting apart.
test("the CLI and the palette resolve the same data directory", () => {
  assert.equal(paletteDataDir(), atlasDataDir());
  withEnv({ BOOKMARK_ATLAS_DATA_DIR: "/tmp/atlas-drift-check" }, () => {
    assert.equal(paletteDataDir(), atlasDataDir());
  });
});

test("the data directory is absolute, per-user, and outside the checkout", () => {
  withEnv({ BOOKMARK_ATLAS_DATA_DIR: undefined }, () => {
    const dir = atlasDataDir();
    assert.ok(isAbsolute(dir), `${dir} must be absolute`);
    assert.ok(dir.startsWith(homedir()), `${dir} must live under ${homedir()}`);
    assert.equal(basename(dir), "bookmark-atlas");
    assert.ok(!dir.includes("node_modules"), `${dir} must not be inside an install`);
  });
});

test("BOOKMARK_ATLAS_DATA_DIR overrides the directory in both copies", () => {
  withEnv({ BOOKMARK_ATLAS_DATA_DIR: "/tmp/atlas-override" }, () => {
    assert.equal(atlasDataDir(), "/tmp/atlas-override");
    assert.equal(paletteDataDir(), "/tmp/atlas-override");
  });
});

test("the database defaults inside the data directory", () => {
  withEnv({ BOOKMARK_ATLAS_DATA_DIR: undefined, BOOKMARK_ATLAS_DB: undefined }, () => {
    assert.equal(databasePath(), join(atlasDataDir(), "bookmarks.db"));
    assert.ok(!databasePath().includes("node_modules"));
  });
});

test("BOOKMARK_ATLAS_DB still wins over the data directory", () => {
  withEnv({ BOOKMARK_ATLAS_DATA_DIR: "/tmp/atlas-ignored", BOOKMARK_ATLAS_DB: "/tmp/custom.db" }, () => {
    assert.equal(databasePath(), "/tmp/custom.db");
  });
});

// The semantic-search feature was removed, and its two tables with it. An
// existing database still carries them, so opening one has to drop them without
// disturbing anything else.
test("opening a database from before the embedding removal drops its tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-legacy-"));
  const path = join(dir, "bookmarks.db");
  const legacyTables = (handle: DatabaseSync) =>
    handle
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'" +
          " AND name IN ('chunk_embeddings', 'embedding_cache')",
      )
      .all()
      .map((row) => (row as { name: string }).name);
  const integrity = (handle: DatabaseSync) =>
    (handle.prepare("PRAGMA integrity_check").get() as { integrity_check: string } | undefined)
      ?.integrity_check;

  try {
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE chunk_embeddings (chunk_id INTEGER PRIMARY KEY, dim INTEGER NOT NULL, vector BLOB NOT NULL);
      CREATE TABLE embedding_cache (hash TEXT PRIMARY KEY, dim INTEGER NOT NULL, vector BLOB NOT NULL);
      INSERT INTO chunk_embeddings VALUES (1, 4, x'00');
      INSERT INTO embedding_cache VALUES ('h', 4, x'00');
    `);
    legacy.close();

    const db = openDatabase(path);
    assert.deepEqual(legacyTables(db), [], "both embedding tables should be gone");
    assert.equal(integrity(db), "ok");
    db.close();

    // Re-opening must not trip over the now-missing tables.
    const reopened = openDatabase(path);
    assert.deepEqual(legacyTables(reopened), []);
    assert.equal(integrity(reopened), "ok");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the database and its directory are readable only by their user", () => {
  // Everything the reader ever visited ends up in this one file, so the default
  // umask is the wrong answer. A shared machine would otherwise expose it all.
  const dir = join(mkdtempSync(join(tmpdir(), "atlas-modes-")), "nested", "data");
  const db = openDatabase(join(dir, "bookmarks.db"));
  db.close();
  const dirMode = statSync(dir).mode & 0o777;
  const fileMode = statSync(join(dir, "bookmarks.db")).mode & 0o777;
  assert.equal(dirMode, 0o700, `directory mode ${dirMode.toString(8)}`);
  assert.equal(fileMode, 0o600, `database mode ${fileMode.toString(8)}`);
  rmSync(dirname(dirname(dir)), { recursive: true, force: true });
});

test("the schema records its version, so opening a read stops migrating", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-schema-"));
  const file = join(dir, "bookmarks.db");
  const first = openDatabase(file);
  const row = first.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as
    | { value?: string }
    | undefined;
  assert.equal(row?.value, "1", "the version is stamped once the probe block has run");
  first.close();

  // Reopening must not throw and must keep the stamp: that is the fast path every
  // command now takes.
  const second = openDatabase(file);
  const again = second.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as
    | { value?: string }
    | undefined;
  assert.equal(again?.value, "1");
  second.close();
  rmSync(dir, { recursive: true, force: true });
});
