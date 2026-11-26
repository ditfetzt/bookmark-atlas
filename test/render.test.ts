import { test } from "node:test";
import assert from "node:assert/strict";

import { findBrowser, openRenderer } from "../src/render.ts";

// The rendering itself needs a real browser and a network, which a unit test
// must not depend on. What is worth pinning down is the failure mode: no
// browser means no renderer, never a crash and never a stray process.

test("a browser that does not exist is not reported as a browser", () => {
  const previous = process.env.BOOKMARK_ATLAS_RENDER_BROWSER;
  process.env.BOOKMARK_ATLAS_RENDER_BROWSER = "/nonexistent/Browser";
  try {
    assert.equal(findBrowser(), null);
  } finally {
    if (previous === undefined) delete process.env.BOOKMARK_ATLAS_RENDER_BROWSER;
    else process.env.BOOKMARK_ATLAS_RENDER_BROWSER = previous;
  }
});

test("without a browser the renderer is absent rather than broken", async () => {
  const previous = process.env.BOOKMARK_ATLAS_RENDER_BROWSER;
  process.env.BOOKMARK_ATLAS_RENDER_BROWSER = "/nonexistent/Browser";
  try {
    assert.equal(await openRenderer({ timeoutMs: 1_000 }), null);
  } finally {
    if (previous === undefined) delete process.env.BOOKMARK_ATLAS_RENDER_BROWSER;
    else process.env.BOOKMARK_ATLAS_RENDER_BROWSER = previous;
  }
});
