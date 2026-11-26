import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atlasDataDir } from "./db.ts";

/**
 * Bookmarks the reader said to leave alone.
 *
 * `folders` matches any segment of a bookmark's folder path, so "SERVER" covers
 * everything filed under it. `urls` is matched as a substring of the address,
 * which is crude on purpose: "the-mockups.com" is a rule a person can write
 * without learning a pattern language.
 */
export type AtlasIgnore = { folders: string[]; urls: string[] };

export type AtlasConfig = {
  /**
   * Browser providers to import from.
   *
   * `null` means every browser found, which is the default and what an absent
   * config file gives you. An empty array means none, which is a real choice
   * rather than a synonym for the default — switching every browser off in the
   * picker has to mean something.
   */
  browsers: string[] | null;
  ignore: AtlasIgnore;
};

/** Settings live beside the database, so one directory holds everything. */
export function atlasConfigPath(): string {
  return join(atlasDataDir(), "config.json");
}

/**
 * A missing, unreadable, or malformed file all mean the same thing: the default.
 * Nothing here is worth failing a sync over, and every caller wants the default
 * rather than an error.
 */
export function readConfig(): AtlasConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(atlasConfigPath(), "utf8"));
  } catch {
    return { browsers: null, ignore: { folders: [], urls: [] } };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { browsers: null, ignore: { folders: [], urls: [] } };
  }
  const browsers = (parsed as { browsers?: unknown }).browsers;
  const ignore = (parsed as { ignore?: unknown }).ignore;
  const list = (value: unknown): string[] =>
    Array.isArray(value)
      ? value
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : [];
  // Not an array means the key is absent or unusable, which is the default.
  const chosen = Array.isArray(browsers)
    ? browsers.filter((value): value is string => typeof value === "string")
    : null;
  const rules =
    typeof ignore === "object" && ignore !== null
      ? {
          folders: list((ignore as { folders?: unknown }).folders),
          urls: list((ignore as { urls?: unknown }).urls),
        }
      : { folders: [], urls: [] };
  return { browsers: chosen, ignore: rules };
}

/** True when a bookmark is one the reader said to leave alone. */
export function isIgnored(ignore: AtlasIgnore, url: string, folderPath: string[] = []): boolean {
  const address = url.toLowerCase();
  if (ignore.urls.some((entry) => address.includes(entry.toLowerCase()))) return true;
  // Any segment counts, so a rule on SERVER covers everything filed inside it.
  const segments = folderPath.map((segment) => segment.trim().toLowerCase());
  return ignore.folders.some((entry) => segments.includes(entry.trim().toLowerCase()));
}

export function writeConfig(config: AtlasConfig): void {
  const path = atlasConfigPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // "All" and "nothing ignored" are the absence of the key, so a default is
  // never written down.
  const body: Record<string, unknown> = {};
  if (config.browsers !== null) body.browsers = config.browsers;
  if (config.ignore.folders.length > 0 || config.ignore.urls.length > 0) body.ignore = config.ignore;
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
  // Folder names and addresses are still a map of someone's habits.
  chmodSync(path, 0o600);
}
