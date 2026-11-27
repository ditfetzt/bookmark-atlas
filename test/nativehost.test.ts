import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import {
  decodeFrames,
  encodeFrame,
  exportPath,
  handleMessage,
  storeExport,
} from "../src/nativehost.ts";

const dir = mkdtempSync(join(tmpdir(), "atlas-nativehost-"));
process.env.BOOKMARK_ATLAS_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

const TREE = [
  {
    id: "0",
    title: "",
    children: [
      { id: "1", title: "Bookmarks bar", children: [{ id: "2", title: "A", url: "https://example.com/a" }] },
    ],
  },
];

test("a message survives the framing the browser uses", () => {
  const frame = encodeFrame({ command: "bookmarks", browser: "brave", tree: TREE });
  const decoded = decodeFrames(frame);
  assert.equal(decoded.messages.length, 1);
  assert.deepEqual((decoded.messages[0] as { tree: unknown }).tree, TREE);
  assert.equal(decoded.rest.length, 0);
});

test("a message split across two writes is not half-read", () => {
  // The browser writes when it likes, so a frame can arrive in pieces.
  const frame = encodeFrame({ command: "bookmarks", browser: "brave", tree: TREE });
  const first = decodeFrames(frame.subarray(0, 7));
  assert.equal(first.messages.length, 0, "nothing is parsed from an incomplete frame");
  const second = decodeFrames(Buffer.concat([first.rest, frame.subarray(7)]));
  assert.equal(second.messages.length, 1);
});

test("a frame claiming a preposterous length is refused, not allocated", () => {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(64 * 1024 * 1024, 0);
  assert.throws(() => decodeFrames(header), /too large/);
});

test("an export lands privately, whole, and in one file per browser", () => {
  const saved = storeExport("brave", TREE);
  assert.equal(statSync(saved.path).mode & 0o777, 0o600, "a bookmark list is not world-readable");
  assert.equal(saved.path, exportPath("brave"));
  const written = JSON.parse(readFileSync(saved.path, "utf8")) as { tree: unknown; browser: string };
  assert.equal(written.browser, "brave");
  assert.deepEqual(written.tree, TREE);
});

test("a browser name cannot walk out of the export directory", () => {
  assert.equal(exportPath("../../etc/passwd"), join(dir, "browser-export", "chrome.json"));
  assert.equal(exportPath("brave"), join(dir, "browser-export", "brave.json"));
});

test("the browser is named by the script, not by what the page claims", () => {
  // Brave says it is Chrome in its user agent; the installed script does not lie.
  const previous = process.env.BOOKMARK_ATLAS_PROVIDER;
  process.env.BOOKMARK_ATLAS_PROVIDER = "brave";
  try {
    const result = handleMessage({ command: "bookmarks", browser: "chrome", tree: TREE });
    assert.equal(result.ok, true);
    assert.match(result.path ?? "", /brave\.json$/);
  } finally {
    if (previous === undefined) delete process.env.BOOKMARK_ATLAS_PROVIDER;
    else process.env.BOOKMARK_ATLAS_PROVIDER = previous;
  }
});

test("a message without a bookmark tree is refused", () => {
  assert.match(handleMessage({ command: "bookmarks", tree: [] }).error ?? "", /no bookmark tree/);
  assert.match(handleMessage({ command: "nonsense" }).error ?? "", /unknown command/);
  assert.equal(handleMessage({ command: "bookmarks", browser: "chrome", tree: TREE }).ok, true);
});
