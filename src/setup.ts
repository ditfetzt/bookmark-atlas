import { syncBrowserBookmarks } from "./browsers.ts";
import type { AtlasDatabase } from "./db.ts";
import { enrichGitHubReadmes, enrichWebPages } from "./enrich.ts";
import { explanationTitle } from "./explain.ts";
import { syncGitHubStars } from "./github.ts";

/**
 * One command for a first run.
 *
 * The CLI has fifteen commands and a reader who has never used it cannot tell
 * which four to start with. This runs those four in the order that makes the
 * next one possible — stars, then browsers, then the text behind each — and
 * reports one line per step.
 *
 * A step that fails does not stop the rest: a missing X tool or a blocked
 * browser should not cost you your GitHub stars.
 */

export type SetupStep = { label: string; ok: boolean; detail: string };

export type SetupOptions = {
  /** How many pages and READMEs to read. The default keeps a first run short. */
  limit?: number;
  concurrency?: number;
  timeoutMs?: number;
  /** Called as a step begins, and again when it ends, so a caller can show it live. */
  onStart?: (label: string) => void;
  onStep?: (step: SetupStep) => void;
};

const singular = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/**
 * Run one step and turn it into a line, whether it worked or not. Exported so
 * the "a failure does not stop the rest" rule has a test of its own.
 */
export async function runStep(label: string, work: () => Promise<string>): Promise<SetupStep> {
  try {
    return { label, ok: true, detail: await work() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { label, ok: false, detail: explanationTitle(message) };
  }
}

export async function runSetup(db: AtlasDatabase, options: SetupOptions = {}): Promise<SetupStep[]> {
  const limit = options.limit ?? 50;
  const concurrency = options.concurrency ?? 4;
  const steps: SetupStep[] = [];

  const attempt = async (label: string, work: () => Promise<string>): Promise<void> => {
    options.onStart?.(label);
    const step = await runStep(label, work);
    steps.push(step);
    options.onStep?.(step);
  };

  await attempt("GitHub stars", async () => {
    const result = await syncGitHubStars(db, {});
    if (result.imported === 0 && result.updated === 0) return "already up to date";
    return `${result.imported} new, ${result.updated} updated`;
  });

  await attempt("Browser bookmarks", async () => {
    const result = syncBrowserBookmarks(db, {});
    const failed = result.sources.filter((source) => source.error);
    const read = singular(result.imported + result.updated, "bookmark", "bookmarks");
    if (failed.length === 0) return read;
    // Say which one could not be read, because "some failed" is not actionable.
    return `${read}; could not read ${failed.map((source) => source.provider).join(", ")}`;
  });

  await attempt("READMEs", async () => {
    const result = await enrichGitHubReadmes(db, { limit, concurrency });
    return result.enriched === 0 ? "nothing new to read" : `read ${result.enriched}`;
  });

  await attempt("Page text", async () => {
    const result = await enrichWebPages(db, {
      limit,
      concurrency,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    return result.enriched === 0 ? "nothing new to read" : `read ${result.enriched}`;
  });

  return steps;
}
