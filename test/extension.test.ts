import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { EXTENSION_ID, HOST_NAME, hostManifest, hostScript, installExtensionHost } from "../src/extension.ts";

const dir = mkdtempSync(join(tmpdir(), "atlas-extension-"));
process.env.BOOKMARK_ATLAS_DATA_DIR = join(dir, "data");
after(() => rmSync(dir, { recursive: true, force: true }));

test("the host manifest names exactly one extension", () => {
  const manifest = JSON.parse(hostManifest("/tmp/host.sh")) as {
    name: string;
    path: string;
    type: string;
    allowed_origins: string[];
  };
  assert.equal(manifest.name, HOST_NAME);
  assert.equal(manifest.path, "/tmp/host.sh");
  assert.equal(manifest.type, "stdio");
  // The browser only lets the named extension talk to the host: one entry, not a
  // wildcard, or every extension could ask for the bookmark list.
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
});

test("the executable the browser starts uses absolute paths", () => {
  // A browser starts the host with almost no environment, so a relative path or a
  // PATH lookup would work in a terminal and fail here.
  const script = hostScript("brave");
  assert.match(script, /^#!\/bin\/sh/);
  assert.match(script, /exec "\//, "node is named by absolute path");
  assert.match(script, /nativehost\.js"/, "and so is the host");
  // Brave reports itself as Chrome, so the browser is named here rather than
  // guessed from a user agent that lies.
  assert.match(script, /BOOKMARK_ATLAS_PROVIDER="brave"/);
});

test("only browsers that exist get a manifest", () => {
  const browsersRoot = join(dir, "Library", "Application Support");
  mkdirSync(join(browsersRoot, "BraveSoftware", "Brave-Browser"), { recursive: true });
  const installed = installExtensionHost({ browsersRoot, dataDir: join(dir, "data") });

  assert.equal(installed.manifests.length, 1, "one manifest for the one browser present");
  assert.equal(installed.scripts.length, 1);
  assert.match(installed.scripts[0] ?? "", /native-host-brave\.sh$/);
  assert.ok(installed.manifests[0]?.endsWith(`Brave-Browser/NativeMessagingHosts/${HOST_NAME}.json`));
  assert.ok(installed.missing.includes("chrome"));
  assert.equal(statSync(installed.script).mode & 0o777, 0o700, "only its user may run it");
  assert.ok(existsSync(installed.script));

  const written = JSON.parse(readFileSync(installed.manifests[0] ?? "", "utf8")) as { allowed_origins: string[] };
  assert.deepEqual(written.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
});
