import assert from "node:assert/strict";
import test from "node:test";
import { clip, plural, wrapText } from "../src/output.ts";

test("wrapping breaks on words and never exceeds the width", () => {
  const lines = wrapText("macOS is blocking access to this browser's bookmarks today", 30);
  for (const line of lines) assert.ok(line.length <= 30, `"${line}" is ${line.length} wide`);
  assert.equal(lines.join(" "), "macOS is blocking access to this browser's bookmarks today");
});

test("a word longer than the width is left whole rather than cut in half", () => {
  // A URL or an identifier with no spaces is not something a line break can fix.
  const lines = wrapText("see https://example.com/a/very/long/path/that/cannot/break now", 20);
  assert.ok(lines.includes("https://example.com/a/very/long/path/that/cannot/break"));
});

test("empty text produces no lines", () => {
  assert.deepEqual(wrapText("   ", 20), []);
});

test("clipping keeps the words whole and marks the cut", () => {
  assert.equal(clip("one two three four", 12), "one two…");
  assert.equal(clip("short", 12), "short");
});

test("plurals agree with their number", () => {
  assert.equal(plural(1, "page"), "1 page");
  assert.equal(plural(2, "page"), "2 pages");
  assert.equal(plural(1, "repository", "repositories"), "1 repository");
});
