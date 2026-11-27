import { lookup } from "node:dns/promises";

/**
 * Everything that knows what a failed fetch *means*, in one place.
 *
 * The strings are written in four modules and were re-parsed in three, with
 * three different network token lists and one group whose producing string no
 * longer existed. The dangerous edge was the browser pruner deciding that a
 * bookmark may be deleted based on a string another module happened to write, so
 * writing and reading the same vocabulary from one file is a safety property, not
 * tidiness.
 *
 * Stored text is history: an `error_message` written by an older version stays in
 * the database, so the parsing here must keep recognising the old shapes even
 * when nothing produces them any more.
 */

export type FailureKind = "gone" | "refused" | "unreachable" | "too-large" | "other";

export type BookmarkDeath = "gone" | "unresolvable";

/** How a failed fetch is described when it is recorded. */
export function httpFailure(status: number, statusText = ""): string {
  return `HTTP ${status}${statusText ? ` ${statusText}` : ""}`.trim();
}

export function tooLargeFailure(bytes: number, limit: number): string {
  return `${bytes} exceeds ${limit} byte limit`;
}

/** Which kind of failure this is, from its recorded message. */
export function classify(error: string): FailureKind {
  if (/\bHTTP (404|410)\b/.test(error)) return "gone";
  if (/\bHTTP (401|403|429|503|530)\b/.test(error)) return "refused";
  if (/exceeds .* byte limit/i.test(error)) return "too-large";
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|aborted|timeout/i.test(error)) {
    return "unreachable";
  }
  return "other";
}

/**
 * Whether a saved bookmark may be called dead.
 *
 * Two kinds only, and both have to be observed rather than assumed:
 *
 *   gone          a server said the page does not exist. A 403, a 429 or a 503 is
 *                 a site being a site and may answer tomorrow, so it never counts.
 *   unresolvable  the recorded failure was about resolution, and the host is asked
 *                 again at the moment of use — a wifi outage must not condemn a page.
 */
export function classifyDeath(error: string): BookmarkDeath | null {
  if (/\bHTTP (404|410)\b/.test(error)) return "gone";
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME|ERR_NAME_NOT_RESOLVED/.test(error)) return "unresolvable";
  return null;
}

/** Whether a host still resolves, asked now rather than trusted from the past. */
export async function hostResolves(url: string): Promise<boolean> {
  try {
    const host = new URL(url).hostname;
    // A loopback or bare address never has a record to lose, so it is not a dead
    // site — it is a page this simply cannot reach.
    if (!host.includes(".") || /^[0-9.]+$/.test(host)) return true;
    await lookup(host);
    return true;
  } catch {
    return false;
  }
}
