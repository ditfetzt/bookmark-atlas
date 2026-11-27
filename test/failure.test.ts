import assert from "node:assert/strict";
import test from "node:test";

import {
  classify,
  classifyDeath,
  hostResolves,
  httpFailure,
  tooLargeFailure,
} from "../src/failure.ts";

// One vocabulary for failures, written and read in one place. The browser pruner
// decides whether a bookmark may be called dead from these answers, so what counts
// as "gone" is a safety property, not a nicety.

test("a page a server says does not exist is gone", () => {
  assert.equal(classify("HTTP 404 Not Found"), "gone");
  assert.equal(classify("HTTP 410 Gone"), "gone");
  assert.equal(classifyDeath("HTTP 404 Not Found"), "gone");
  assert.equal(classifyDeath("HTTP 410 Gone"), "gone");
});

test("a refusal is a refusal, never a death", () => {
  for (const error of ["HTTP 403 Forbidden", "HTTP 429 Too Many Requests", "HTTP 503 Service Unavailable"]) {
    assert.equal(classify(error), "refused");
    assert.equal(classifyDeath(error), null, `${error} must not justify deleting a bookmark`);
  }
});

test("resolution failures are recognised in the shapes old versions wrote", () => {
  // Stored error messages are history; a database written by an older release
  // still has to be understood.
  for (const error of [
    "getaddrinfo ENOTFOUND nope.example",
    "getaddrinfo EAI_AGAIN nope.example",
    "net::ERR_NAME_NOT_RESOLVED",
  ]) {
    assert.equal(classifyDeath(error), "unresolvable", error);
  }
  assert.equal(classifyDeath("HTTP 403 Forbidden"), null);
  assert.equal(classifyDeath("fetch failed"), null, "without a reason there is nothing to act on");
});

test("the net catches timeouts as unreachable and the unknown as other", () => {
  assert.equal(classify("fetch failed: ETIMEDOUT"), "unreachable");
  assert.equal(classify("the operation was aborted"), "unreachable");
  assert.equal(classify("something nobody predicted"), "other");
});

test("the strings are built where they are parsed", () => {
  assert.equal(httpFailure(404, "Not Found"), "HTTP 404 Not Found");
  assert.equal(httpFailure(500), "HTTP 500");
  assert.equal(tooLargeFailure(9_000_000, 2_000_000), "9000000 exceeds 2000000 byte limit");
  // The formatter and the parser must agree, or the database fills with strings
  // nobody can classify.
  assert.equal(classify(httpFailure(410, "Gone")), "gone");
  assert.equal(classify(tooLargeFailure(3, 2)), "too-large");
});

test("a page this simply cannot reach is not a dead site", async () => {
  // Loopback and bare addresses have no record to lose.
  assert.equal(await hostResolves("http://localhost:3017/kalender/"), true);
  assert.equal(await hostResolves("http://127.0.0.1:8080/x"), true);
});
