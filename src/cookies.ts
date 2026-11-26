import { spawnSync } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { discoverBrowserSources } from "./browsers.ts";
import { atlasDataDir } from "./db.ts";
import { helperCopy } from "./helper.ts";

/**
 * Fetching a page as the person who bookmarked it.
 *
 * A 403 is usually not about the page, it is about the visitor: Behance, Codepen
 * and a paywalled Zeit all answer a stranger with a wall and answer a logged-in
 * browser with the article. The bookmark exists because the reader already saw
 * that article, so asking for it with their own cookies is asking again for
 * something they were already shown.
 *
 * This is deliberately not the default. It sends the session for that host to
 * that host, which is a different thing from an anonymous fetch, so the caller
 * has to name the browser it should borrow from.
 */

/** The Keychain service and account each Chromium browser stores its key under. */
const SAFE_STORAGE: Record<string, { service: string; account: string }> = {
  brave: { service: "Brave Safe Storage", account: "Brave" },
  chrome: { service: "Chrome Safe Storage", account: "Chrome" },
  chromium: { service: "Chromium Safe Storage", account: "Chromium" },
  edge: { service: "Microsoft Edge Safe Storage", account: "Microsoft Edge" },
  vivaldi: { service: "Vivaldi Safe Storage", account: "Vivaldi" },
  arc: { service: "Arc Safe Storage", account: "Arc" },
  opera: { service: "Opera Safe Storage", account: "Opera" },
};

/**
 * Chromium on macOS encrypts each cookie with AES-128-CBC, keyed by a password
 * from the login Keychain and a fixed salt, under a `v10` prefix. This is the
 * published, stable part of the format; a value that will not decrypt is treated
 * as absent rather than as an error, because one unreadable cookie should not
 * cost the fetch.
 */
export function decryptCookie(encrypted: Buffer, password: string, hostKey: string): string | null {
  if (encrypted.length <= 3) return null;
  const prefix = encrypted.subarray(0, 3).toString("latin1");
  if (prefix !== "v10" && prefix !== "v11") return null;
  let plain: Buffer;
  try {
    const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
    plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
  } catch {
    return null;
  }

  // Current Chromium prepends a SHA-256 of the cookie's host to the value, which
  // ties it to the site it came from. Ours to strip, not to send.
  const digest = createHash("sha256").update(hostKey).digest();
  if (plain.length > 32 && plain.subarray(0, 32).equals(digest)) plain = plain.subarray(32);

  const value = plain.toString("utf8");
  // A cookie header may only carry printable ASCII. Anything else is a value we
  // failed to read properly, and one bad cookie would break the whole request.
  return /^[\x20-\x7e]*$/.test(value) ? value : null;
}

function keychainPassword(browser: string): string | null {
  const entry = SAFE_STORAGE[browser];
  if (!entry) return null;
  const result = spawnSync("security", ["find-generic-password", "-s", entry.service, "-a", entry.account, "-w"], {
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

/** The profile whose Cookies database belongs to this browser, if it has one. */
function cookieStorePath(browser: string): string | null {
  const source = discoverBrowserSources().find(
    (entry) => entry.provider === browser && entry.kind === "chromium",
  );
  if (!source) return null;
  const file = join(dirname(source.path), "Cookies");
  return existsSync(file) ? file : null;
}

export type CookieLookup = (url: string) => string | null;

/** Every suffix of a host, bare and dotted, most specific first. */
function hostCandidates(host: string): string[] {
  const labels = host.split(".");
  const out: string[] = [];
  for (let index = 0; index <= labels.length - 2; index += 1) {
    const suffix = labels.slice(index).join(".");
    out.push(suffix, `.${suffix}`);
  }
  return out;
}

/**
 * Read the browser's whole cookie store once, and answer per URL from memory.
 *
 * Once, because the store is copied through the helper, which costs a process
 * launch: doing that per page would add a second to every fetch to save nothing.
 */
export function loadCookieJar(browser: string): CookieLookup | null {
  const store = cookieStorePath(browser);
  const password = keychainPassword(browser);
  if (!store || !password) return null;

  const staged = join(atlasDataDir(), "helper-copy", "Cookies");
  mkdirSync(dirname(staged), { recursive: true, mode: 0o700 });
  rmSync(staged, { force: true });
  if (!helperCopy(store, staged)) return null;

  // The copy holds live session cookies — it is the whole of the reader's logged-in
  // life — so it exists for the length of this function and not a moment longer.
  // Whatever happens below, including a parse that throws, the copy goes.
  try {
    return readCookieJar(staged, password);
  } finally {
    rmSync(staged, { force: true });
  }
}

function readCookieJar(staged: string, password: string): CookieLookup | null {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(staged, { readOnly: true });
  } catch {
    return null;
  }

  const byHost = new Map<string, string[]>();
  try {
    const rows = db
      .prepare("SELECT host_key, name, value, encrypted_value FROM cookies")
      .all() as Array<{
      host_key: string;
      name: string;
      value: string;
      encrypted_value: Uint8Array | null;
    }>;
    for (const row of rows) {
      const plain =
        row.value ||
        (row.encrypted_value ? decryptCookie(Buffer.from(row.encrypted_value), password, row.host_key) : null);
      if (!plain) continue;
      const key = row.host_key.toLowerCase();
      const bucket = byHost.get(key) ?? [];
      bucket.push(`${row.name}=${plain}`);
      byHost.set(key, bucket);
    }
  } catch {
    return null;
  } finally {
    db.close();
  }

  return (url: string): string | null => {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    const pairs: string[] = [];
    for (const candidate of hostCandidates(host)) {
      const bucket = byHost.get(candidate);
      if (bucket) pairs.push(...bucket);
    }
    return pairs.length === 0 ? null : pairs.join("; ");
  };
}
