import assert from "node:assert/strict";
import test from "node:test";
import { explainFailure, explanationTitle } from "../src/explain.ts";

test("a failure it recognises is explained, with the raw text kept last", () => {
  const raw = "tweetxvault: Missing X session cookies: auth_token, ct0.";
  const explained = explainFailure(raw);
  const lines = explained.split("\n");
  assert.equal(lines[0], "X bookmarks couldn't be updated");
  assert.match(explained, /signs in to X with the login your browser already has/);
  assert.match(explained, /signed in to x\.com/);
  assert.ok(lines.at(-1)?.startsWith(`— ${raw}`), "the technical line is kept, and last");
});

test("a missing X login and a refused copy are told apart", () => {
  const base = "tweetxvault: Missing X session cookies: auth_token, ct0.";
  assert.match(explainFailure(`${base} [no X login found in brave (Default)]`), /Sign in to x\.com/);
  assert.match(
    explainFailure(`${base} [helper could not copy brave cookies: refusing to copy outside the app's own folders]`),
    /could not copy that login/,
  );
});

test("a damaged archiver database says so in words a person can picture", () => {
  const explained = explainFailure(
    "tweetxvault: ValueError: Vector column 'embedding' has variable length vectors. Set on_bad_vectors='drop'…",
  );
  assert.match(explained, /^X bookmarks couldn't be updated/);
  assert.match(explained, /damaged database/);
  assert.match(explained, /Nothing is lost/);
});

test("an unknown failure is passed through untouched", () => {
  // Guessing at an explanation is worse than the truth: it hides the one case
  // that is worth reporting to whoever maintains the tool involved.
  const raw = "Unknown command: frobnicate";
  assert.equal(explainFailure(raw), raw);
});

test("the title is the first line, for a one-row notice", () => {
  assert.equal(
    explanationTitle("tweetxvault: Missing X session cookies: auth_token, ct0."),
    "X bookmarks couldn't be updated",
  );
  assert.equal(explanationTitle("Unknown command: frobnicate"), "Unknown command: frobnicate");
});

test("a network failure and a missing tool are told apart", () => {
  assert.match(explainFailure("fetch failed"), /^Nothing could be fetched/);
  assert.match(explainFailure("spawn tweetxvault ENOENT"), /^X bookmarks need a separate tool/);
  assert.match(explainFailure("HTTP 401 Bad credentials"), /^GitHub needs you to sign in/);
});
