/**
 * What to say when something fails.
 *
 * The rule from docs/wording.md: what you'll notice, why in words a person can
 * picture, what you can do — and the raw text last, because it is the only part
 * a maintainer needs and the only part nobody else can read.
 *
 * A failure this does not recognise is returned untouched. Guessing at an
 * explanation is worse than showing the truth, and it would hide the one case
 * worth reporting upstream.
 */

type Explanation = {
  /** What the reader will notice. Never the name of a variable. */
  title: string;
  why: string;
  action?: string;
  /** Matched against the raw message, case-insensitively. */
  matches: RegExp;
};

const EXPLANATIONS: Explanation[] = [
  {
    matches: /session cookies|Missing X session cookies/i,
    title: "X bookmarks couldn't be updated",
    why:
      "TweetXVault signs in to X by reading the login your browser already has, and it was not " +
      "allowed to read that file.",
    action:
      "Check that Bookmark Atlas Helper is switched on in System Settings > Privacy & Security > " +
      "Full Disk Access, then try again.",
  },
  {
    matches: /variable length vectors|embedding.*(vector|length)/i,
    title: "X bookmarks couldn't be updated",
    why:
      "The X archiver (TweetXVault) has a damaged database, so it stops before handing anything " +
      "over. Bookmark Atlas can't repair that from here.",
    action: "Nothing is lost — your GitHub, README and browser updates worked.",
  },
  {
    matches: /(tweetxvault|executable).*(not found|ENOENT)|Unable to run tweetxvault|spawn tweetxvault ENOENT/i,
    title: "X bookmarks need a separate tool",
    why: "TweetXVault isn't installed, so there is nothing here that can fetch X bookmarks.",
    action: "Install it with  uv tool install tweetxvault  and try again.",
  },
  {
    matches: /gh auth|Bad credentials|HTTP 401|GitHub token|GITHUB_TOKEN/i,
    title: "GitHub needs you to sign in",
    why: "GitHub won't hand over your stars without an account it recognises.",
    action: "Run  gh auth login  in a terminal, then try again.",
  },
  {
    matches: /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i,
    title: "Nothing could be fetched",
    why: "The internet could not be reached, so nothing came back.",
    action: "Nothing was lost — try again when you're online.",
  },
  {
    matches: /macOS is blocking access/i,
    title: "macOS is blocking access to a browser's bookmarks",
    why:
      "The Mac only lets one app read another app's files when you have said so. The browser's " +
      "bookmarks sit behind that rule.",
    action:
      "Allow Bookmark Atlas Helper in System Settings > Privacy & Security > Full Disk Access, " +
      "then try again. If it is already listed and switched on, delete the entry and add the app " +
      "again — a helper without a Developer ID signature is trusted per build, so a rebuilt one " +
      "can keep its row and lose its permission.",
  },
  {
    matches: /CLI not found|dist\/cli\.js|src\/cli\.ts/i,
    title: "Bookmark Atlas is only half installed",
    why: "The part that fetches bookmarks is missing, so there is nothing to run.",
    action: "Reinstall the package, or run  npm run build  in a checkout.",
  },
];

export function explainFailure(message: string): string {
  const trimmed = message.trim();
  for (const explanation of EXPLANATIONS) {
    if (!explanation.matches.test(trimmed)) continue;
    return [explanation.title, explanation.why, explanation.action, "", `— ${trimmed}`]
      .filter((line) => line !== undefined)
      .join("\n")
      .trim();
  }
  return trimmed;
}

/** The first line of an explanation: what fits in a single-row notice. */
export function explanationTitle(message: string): string {
  return explainFailure(message).split("\n")[0] ?? message;
}
