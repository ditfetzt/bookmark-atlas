import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";

import { isBrowserInstalled } from "./browsers.ts";
import { atlasDataDir } from "./db.ts";
import { stableNodePath } from "./schedule.ts";

/**
 * Installing the half of the tool that lives in the browser.
 *
 * The extension reads bookmarks through the browser's own API and passes them to
 * a native host — a small program the browser starts — which writes them into
 * the data directory. The tool on this side then reads a file it is allowed to
 * read, and Full Disk Access stops being part of reading bookmarks at all.
 *
 * Two files have to line up for that: a manifest in each browser's
 * NativeMessagingHosts directory naming the host and the one extension allowed to
 * talk to it, and an executable that the browser can start. Both are written
 * here; neither needs a privileged step.
 */

export const HOST_NAME = "com.bookmarkatlas.export";

/**
 * The extension's identity, derived from the public key in its manifest.
 *
 * Fixed on purpose: the browser only lets the extension named in the host
 * manifest talk to the host, and an unpacked extension loaded from a different
 * path would otherwise get a different id.
 */
export const EXTENSION_ID = "kjmifjbdbpbckpppbgbfpnkpaiaipgea";

/** Where each Chromium-family browser keeps its native messaging hosts. */
const HOST_DIRECTORIES: Array<[string, string]> = [
  ["BraveSoftware/Brave-Browser", "brave"],
  ["Google/Chrome", "chrome"],
  ["Chromium", "chromium"],
  ["Microsoft Edge", "edge"],
  ["Vivaldi", "vivaldi"],
  ["com.operasoftware.Opera", "opera"],
];

function applicationSupport(): string {
  return join(homedir(), "Library", "Application Support");
}

/**
 * The executable the browser starts, one per browser.
 *
 * The provider is baked into the script rather than guessed from the user agent,
 * because Brave reports itself as Chrome: an extension that sniffs the agent
 * files Brave's bookmarks under `chrome`, and the phantom source then either goes
 * unused or imports the same bookmarks twice.
 */
export function hostScript(provider: string): string {
  const cli = process.argv[1] ?? "";
  // A global install is reached through a symlink in a bin directory, and the
  // host beside the real file is not beside the link. Resolve first.
  let dist = dirname(resolve(cli));
  try {
    dist = dirname(realpathSync(resolve(cli)));
  } catch {
    // Not a link, or not resolvable: the plain path is the best answer available.
  }
  // Not process.execPath: under Homebrew that is a versioned Cellar path, and the
  // next node upgrade would delete the binary this script names.
  const node = stableNodePath();
  return [
    "#!/bin/sh",
    "# Started by the browser, not by a person. Everything it needs is absolute,",
    "# and the browser it belongs to is named here rather than guessed later.",
    ...(provider ? [`export BOOKMARK_ATLAS_PROVIDER="${provider}"`] : []),
    `exec "${node}" "${join(dist, "nativehost.js")}"`,
    "",
  ].join("\n");
}

export function hostManifest(scriptPath: string): string {
  return `${JSON.stringify(
    {
      name: HOST_NAME,
      description: "Hands bookmarks from the browser to Bookmark Atlas",
      path: scriptPath,
      type: "stdio",
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    },
    null,
    2,
  )}\n`;
}

export type ExtensionInstall = {
  /** One per installed browser, each naming the browser it belongs to. */
  scripts: string[];
  script: string;
  manifests: string[];
  extensionPath: string;
  missing: string[];
};

/**
 * Write the host script and one manifest per browser that is installed.
 *
 * Only browsers whose directory already exists are touched: adding a manifest to
 * a browser nobody has is clutter, and a browser that is not installed cannot
 * start the host anyway.
 */
export function installExtensionHost(options: { browsersRoot?: string; dataDir?: string } = {}): ExtensionInstall {
  const browsersRoot = options.browsersRoot ?? applicationSupport();
  const dataDir = options.dataDir ?? atlasDataDir();

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // Browsers cache a host's path for the whole session, so the script the first
  // version wrote is kept working: it carries no name, and the host works one out
  // from the process that started it.
  const legacy = join(dataDir, "native-host.sh");
  writeFileSync(legacy, hostScript(""));
  chmodSync(legacy, 0o700);

  const manifests: string[] = [];
  const scripts: string[] = [];
  const missing: string[] = [];
  for (const [relative, label] of HOST_DIRECTORIES) {
    const root = join(browsersRoot, relative);
    const manifest = join(root, "NativeMessagingHosts", `${HOST_NAME}.json`);
    // A browser is not "present" because its support folder exists — a leftover
    // folder from a removed browser is common, and Brave reads Chrome's folder
    // too, so a manifest left there makes Brave launch Chrome's host and file its
    // bookmarks under the wrong name. Only a browser that is installed gets one,
    // and a stale one is removed.
    if (!isBrowserInstalled(label)) {
      rmSync(manifest, { force: true });
      missing.push(label);
      continue;
    }

    const script = join(dataDir, `native-host-${label}.sh`);
    writeFileSync(script, hostScript(label));
    chmodSync(script, 0o700);
    scripts.push(script);

    mkdirSync(dirname(manifest), { recursive: true });
    writeFileSync(manifest, hostManifest(script));
    // Chrome refuses a manifest that is readable by others.
    chmodSync(manifest, 0o644);
    manifests.push(manifest);
  }

  return {
    scripts,
    script: scripts[0] ?? "",
    manifests,
    extensionPath: join(process.cwd(), "extension"),
    missing,
  };
}
