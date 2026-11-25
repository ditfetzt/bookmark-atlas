import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openDatabase, refreshResourceFts } from "../src/db.ts";
import { getResource, searchResources, toFtsQuery } from "../src/search.ts";

test("normalizes user input into a safe FTS query", () => {
  assert.equal(toFtsQuery("Next.js OAuth"), '"Next" OR "js" OR "OAuth"');
  assert.equal(toFtsQuery("search for the local knowledge base"), '"search" OR "local" OR "knowledge" OR "base"');
  assert.equal(toFtsQuery("   "), "");
});

test("finds indexed repository metadata without network or LLM", () => {
  const db = openDatabase(":memory:");
  seed(db);

  const results = searchResources(db, "local first agent", 5);

  assert.equal(results.length, 1);
  const first = results[0];
  assert.ok(first);
  assert.equal(first.title, "example/local-agent");
  assert.match(first.snippet, /local/i);
  assert.equal(first.trust, "untrusted_external_content");
  db.close();
});

test("a snippet carries the text, not the markup around it", () => {
  // A README is stored as markdown, so its HTML survives into the FTS index and
  // out through snippet(). A hit is one line, and tags there are noise.
  const db = openDatabase(":memory:");
  seed(db);
  db.exec(`
    UPDATE resources_fts
    SET content = '<p>A local first tool</p> <a href="https://example.com">Website</a>&nbsp;ok'
    WHERE resource_id = 1
  `);
  const [first] = searchResources(db, "local", 5);
  assert.ok(first);
  assert.match(first.snippet, /local/);
  assert.ok(!/<[^>]*>/.test(first.snippet), "no tags in a one-line hit");
  assert.ok(!/&nbsp;/.test(first.snippet), "entities are decoded");
  // The snippet window can end mid-tag, so a dangling opener counts as markup too.
  assert.ok(!/<[a-z!/]/i.test(first.snippet), "no half tag at the end");
  db.close();
});

test("a resource with no active save leaves search", () => {
  const db = openDatabase(":memory:");
  seed(db);
  assert.equal(searchResources(db, "local first agent", 5).length, 1);

  // Unstarring a repository, or switching off the browser that saved a page,
  // marks its save removed. recall and the palette already excluded those; this
  // is the query that did not, so a resource stayed findable after it was gone.
  db.prepare("UPDATE saves SET unsaved_at = ? WHERE resource_id = 1").run("2026-01-02T00:00:00Z");
  assert.equal(searchResources(db, "local first agent", 5).length, 0);
  db.close();
});

test("stems word variants so designing matches design", () => {
  const db = openDatabase(":memory:");
  seed(db);
  db.prepare("UPDATE resources_fts SET title = ? WHERE resource_id = 1").run("designing systems");

  for (const query of ["design", "designs", "designing"]) {
    assert.ok(
      searchResources(db, query, 5).some((hit) => hit.id === 1),
      `expected "${query}" to find the resource titled "designing systems"`,
    );
  }
  db.close();
});

test("returns a note as context and indexes it for search", () => {
  const db = openDatabase(":memory:");
  seed(db);
  db.prepare(
    "INSERT INTO resource_notes (resource_id, context, updated_at) VALUES (1, ?, ?)",
  ).run("The canonical blueprint for this project", "2026-01-01T00:00:00Z");
  refreshResourceFts(db, 1);

  const resource = getResource(db, 1);
  assert.equal(resource?.context, "The canonical blueprint for this project");
  assert.ok(searchResources(db, "canonical blueprint", 5).some((hit) => hit.id === 1));
  db.close();
});

test("returns resource metadata with an explicit trust boundary", () => {
  const db = openDatabase(":memory:");
  seed(db);

  const resource = getResource(db, 1);

  assert.equal(resource?.title, "example/local-agent");
  assert.equal(resource?.trust, "untrusted_external_content");
  assert.equal(resource?.capture, null);
  db.close();
});

test("reads the article body rather than the bare link that shares its bookmark", () => {
  const db = openDatabase(":memory:");
  seed(db);
  // An X article post carries both captures; the x_post one is just a t.co link,
  // and it is newer, so only a kind preference can pick the body.
  db.exec(`
    INSERT INTO resources (
      id, canonical_url, resource_type, title, author, description,
      language, created_at, updated_at
    ) VALUES (
      2, 'https://x.com/i/web/status/2099837130927427989', 'x_post',
      'X post: https://t.co/nF3ZDklT3R', 'someone', NULL,
      NULL, '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z'
    );
    INSERT INTO captures (resource_id, kind, source_url, fetched_at, content_hash, normalized_content)
    VALUES
      (2, 'x_post', 'https://x.com/i/web/status/2099837130927427989',
       '2026-01-02T00:00:02Z', 'hash-post', 'https://t.co/nF3ZDklT3R'),
      (2, 'x_article', 'https://x.com/i/web/status/2099837130927427989',
       '2026-01-02T00:00:01Z', 'hash-article', 'A long article body worth keeping');
  `);

  const resource = getResource(db, 2, true);
  assert.equal(resource?.capture?.content, "A long article body worth keeping");
  assert.equal(resource?.capture?.contentHash, "hash-article");
  db.close();
});

function seed(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO integrations (id, provider, account, status, created_at, updated_at)
    VALUES (1, 'github', 'test', 'active', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

    INSERT INTO resources (
      id, canonical_url, resource_type, title, author, description,
      language, created_at, updated_at
    ) VALUES (
      1, 'https://github.com/example/local-agent', 'github_repository',
      'example/local-agent', 'example',
      'A local first coding agent with searchable memory',
      'TypeScript', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
    );

    -- Every synced resource has a save, and search only returns resources that
    -- still have an active one. A fixture without this row is not a shape the
    -- rest of the system ever produces.
    INSERT INTO saves (
      integration_id, provider_external_id, resource_id, saved_at, created_at, updated_at
    ) VALUES (
      1, 'R_1', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
    );

    INSERT INTO resources_fts (resource_id, title, description, topics, language)
    VALUES (
      1, 'example/local-agent',
      'A local first coding agent with searchable memory',
      'agents knowledge-base', 'TypeScript'
    );
  `);
}
