import assert from "node:assert/strict";
import test from "node:test";
import { summariseToolError } from "../src/collector.ts";

// Shape of a TweetXVault crash: a rich box around a Python traceback, with the
// message itself wrapped across lines.
const TRACEBACK = `╭───────────────────── Traceback (most recent call last) ──────────────────────╮
│ /Users/x/.local/share/uv/tools/tweetxvault/lib/python3.14/site-packages/   │
│ lancedb/table.py:5498 in _handle_bad_vector_column                          │
│                                                                             │
│   5498 │   │   │     raise ValueError(                                      │
╰─────────────────────────────────────────────────────────────────────────────╯
ValueError: Vector column 'embedding' has variable length vectors. Set 
on_bad_vectors='drop' to remove them, set on_bad_vectors='fill' and 
fill_value=<value> to replace them, or set on_bad_vectors='null' to replace them
with null.`;

test("a traceback collapses to the exception that ended the run", () => {
  const summary = summariseToolError(TRACEBACK);
  assert.match(summary, /^ValueError: Vector column 'embedding'/);
  assert.match(summary, /variable length vectors/);
  assert.match(summary, /with null\.$/, "the wrapped message is joined back together");
  assert.ok(!summary.includes("\n"), "one line, because a notice is one row");
});

test("the last exception wins, not one echoed up a stack frame", () => {
  const nested = [
    "Traceback (most recent call last):",
    '  File "a.py", line 1, in <module>',
    "RuntimeError: wrapper failed",
    "ValueError: the real cause",
  ].join("\n");
  assert.equal(summariseToolError(nested), "ValueError: the real cause");
});

test("an ordinary one-line error is left exactly as it was", () => {
  const plain = "Error: Could not find a browser profile";
  assert.equal(summariseToolError(plain), plain);
});

test("empty output has no summary rather than an empty sentence", () => {
  assert.equal(summariseToolError(""), "");
  assert.equal(summariseToolError("   \n\n  "), "");
});
