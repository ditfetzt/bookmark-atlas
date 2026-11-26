import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { atlasConfigPath, isIgnored, readConfig, writeConfig } from "../src/config.ts";

// The data directory is resolved when it is asked for, not when this module is
// imported, so pointing it here keeps every test in this file away from the real
// config. Each test file runs in its own process, so it cannot leak either.
const dir = mkdtempSync(join(tmpdir(), "atlas-config-"));
process.env.BOOKMARK_ATLAS_DATA_DIR = dir;

after(() => rmSync(dir, { recursive: true, force: true }));

test("a missing config means every browser", () => {
  rmSync(atlasConfigPath(), { force: true });
  assert.deepEqual(readConfig(), { browsers: null, ignore: { folders: [], urls: [] } });
});

test("a chosen list round-trips", () => {
  writeConfig({ browsers: ["brave", "safari"], ignore: { folders: [], urls: [] } });
  assert.deepEqual(readConfig(), { browsers: ["brave", "safari"], ignore: { folders: [], urls: [] } });
  assert.deepEqual(JSON.parse(readFileSync(atlasConfigPath(), "utf8")), {
    browsers: ["brave", "safari"],
  });
});

test("an empty list means none, which is not the same as the default", () => {
  // Switching every browser off in the picker has to mean something, so `[]`
  // cannot be a synonym for "all".
  writeConfig({ browsers: [], ignore: { folders: [], urls: [] } });
  assert.deepEqual(readConfig(), { browsers: [], ignore: { folders: [], urls: [] } });
});

test("the default is stored as the absence of the key, not as a list", () => {
  // Writing every browser down would go stale the moment another is installed.
  writeConfig({ browsers: null, ignore: { folders: [], urls: [] } });
  assert.deepEqual(JSON.parse(readFileSync(atlasConfigPath(), "utf8")), {});
  assert.deepEqual(readConfig(), { browsers: null, ignore: { folders: [], urls: [] } });
});

test("a malformed config falls back to the default rather than failing", () => {
  writeFileSync(atlasConfigPath(), "{ not json");
  assert.deepEqual(readConfig(), { browsers: null, ignore: { folders: [], urls: [] } });

  writeFileSync(atlasConfigPath(), JSON.stringify(["brave"]));
  assert.deepEqual(readConfig(), { browsers: null, ignore: { folders: [], urls: [] } });

  writeFileSync(atlasConfigPath(), JSON.stringify({ browsers: "brave" }));
  assert.deepEqual(readConfig(), { browsers: null, ignore: { folders: [], urls: [] } });
});

test("values that are not strings are dropped", () => {
  writeFileSync(atlasConfigPath(), JSON.stringify({ browsers: ["brave", 7, null, "safari"] }));
  assert.deepEqual(readConfig(), { browsers: ["brave", "safari"], ignore: { folders: [], urls: [] } });
});

test("ignore rules survive a round trip", () => {
  writeConfig({
    browsers: null,
    ignore: { folders: ["SERVER"], urls: ["the-mockups.com"] },
  });
  assert.deepEqual(readConfig().ignore, { folders: ["SERVER"], urls: ["the-mockups.com"] });
});

test("nothing ignored is stored as the absence of the key", () => {
  writeConfig({ browsers: null, ignore: { folders: [], urls: [] } });
  assert.deepEqual(JSON.parse(readFileSync(atlasConfigPath(), "utf8")), {});
});

test("a folder rule covers what is filed inside it", () => {
  const rules = { folders: ["SERVER"], urls: [] };
  assert.equal(isIgnored(rules, "https://example.com/a", ["Bookmarks bar", "SERVER"]), true);
  assert.equal(isIgnored(rules, "https://example.com/a", ["SERVER", "Kubernetes"]), true);
  // Not a prefix match on the name itself: "serverless" is a different folder.
  assert.equal(isIgnored(rules, "https://example.com/a", ["serverless"]), false);
  assert.equal(isIgnored(rules, "https://example.com/a", []), false);
});

test("a url rule matches anywhere in the address, case aside", () => {
  const rules = { folders: [], urls: ["the-mockups.com"] };
  assert.equal(isIgnored(rules, "https://www.the-mockups.com/x", []), true);
  assert.equal(isIgnored(rules, "https://THE-MOCKUPS.com/", []), true);
  assert.equal(isIgnored(rules, "https://example.com/", []), false);
});
