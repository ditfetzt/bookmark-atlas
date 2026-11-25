import assert from "node:assert/strict";
import test from "node:test";
import { runStep } from "../src/setup.ts";

test("a step that works reports what it did", async () => {
  const step = await runStep("GitHub stars", async () => "3 new, 120 updated");
  assert.deepEqual(step, { label: "GitHub stars", ok: true, detail: "3 new, 120 updated" });
});

test("a step that fails is reported in plain words, and does not throw", async () => {
  // The rule of the command: a missing tool or a blocked browser must not cost
  // the reader the steps that did work.
  const step = await runStep("Browser bookmarks", async () => {
    throw new Error("macOS is blocking access to this browser's bookmarks.");
  });
  assert.equal(step.ok, false);
  assert.equal(step.detail, "macOS is blocking access to a browser's bookmarks");
  assert.equal(step.label, "Browser bookmarks");
});

test("an unrecognised failure keeps the words it arrived with", async () => {
  const step = await runStep("Page text", async () => {
    throw new Error("Something odd happened");
  });
  assert.equal(step.detail, "Something odd happened");
});
