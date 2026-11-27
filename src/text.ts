import type { BrowserPruneResult } from "./browserprune.ts";
import type { UnreadableGroup } from "./unreadable.ts";
import { explanationTitle } from "./explain.ts";
import type { SetupStep } from "./setup.ts";
import {
  accent,
  ago,
  bad,
  bar,
  bold,
  clip,
  dim,
  fields,
  good,
  heading,
  hyperlink,
  hyperlinksEnabled,
  linkLabel,
  plural,
  rule,
  warn,
  wrapText,
} from "./output.ts";
import type { SearchResult } from "./search.ts";
import type { listUnreadable } from "./unreadable.ts";

/**
 * Everything this project says to a person, in one file.
 *
 * These are strings, not commands: they take finished data and turn it into
 * something readable, which is why they can be read and changed without knowing
 * how the data got here. The command layer below in cli.ts decides *what* to
 * print; this decides *how*.
 */

const STATUS_TYPE_LABELS: Record<string, [string, string]> = {
  github_repository: ["GitHub repository", "GitHub repositories"],
  x_post: ["X post", "X posts"],
  web_page: ["browser bookmark", "browser bookmarks"],
};

/** `status` as a person reads it. `--json` is for whatever script wants the numbers. */
export function renderStatusText(data: {
  database: string;
  counts: { webPagesPending: number };
  byType: Array<{ type: string; count: number }>;
  fetchState: Array<{ kind: string; status: string; count: number }>;
  sync: Array<{
    provider: string;
    account: string;
    lastSuccessAt: string | null;
    lastSavedAt: string | null;
  }>;
}): string {
  const out: string[] = [heading("Bookmark Atlas"), rule(), ""];

  if (data.byType.length === 0) {
    out.push("  Nothing saved yet.", "");
    out.push("  Run  bookmark-atlas setup  to bring your bookmarks in.");
    return out.join("\n");
  }

  out.push(
    `  ${data.byType
      .map((row) => {
        const [one, many] = STATUS_TYPE_LABELS[row.type] ?? [row.type, `${row.type}s`];
        return bold(plural(row.count, one, many));
      })
      .join(dim("  ·  "))}`,
  );
  out.push("");

  const of = (statuses: string[]): number =>
    data.fetchState
      .filter((row) => statuses.includes(row.status))
      .reduce((total, row) => total + row.count, 0);
  // "rendered" is a page read through a browser; read all the same.
  const read = of(["available", "archived", "unchanged", "rendered"]);
  const failed = of(["failed"]);
  const nothing = of(["empty"]);
  const waiting = data.counts.webPagesPending;
  const total = read + failed + nothing + waiting;
  if (total > 0) {
    const share = read / total;
    out.push(`  ${bar(share)}  ${bold(`${Math.round(share * 100)}%`)} of saved pages read`);
    const parts = [`${good(String(read))} read`, `${bad(String(failed))} failed`];
    if (nothing > 0) parts.push(`${dim(String(nothing))} had nothing to read`);
    if (waiting > 0) parts.push(`${warn(String(waiting))} still waiting`);
    out.push(`  ${parts.join(dim("  ·  "))}`);
    out.push("");
  }

  // A browser writes no sync checkpoint, so the save rows are the only honest
  // answer to "when was this last brought in" for half the sources.
  const latest = new Map<string, string | null>();
  for (const row of data.sync) {
    const when = row.lastSuccessAt ?? row.lastSavedAt;
    const current = latest.get(row.provider);
    if (when && (!current || when > current)) latest.set(row.provider, when);
  }
  const sources = [...latest.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (sources.length > 0) {
    out.push(dim("  updated"));
    out.push(...fields(sources.map(([provider, when]): [string, string] => [provider, ago(when)]), 4));
    out.push("");
  }

  out.push(dim(`  ${data.database}`));
  return out.join("\n");
}


/** `search` as a person reads it: one hit, then where it came from and why. */
export function renderSearchText(query: string, hits: SearchResult[]): string {
  if (hits.length === 0) {
    return [`  No matches for “${query}”.`, "", dim("  Fewer words usually finds more.")].join("\n");
  }
  const out = [
    heading("Search", `${plural(hits.length, "match", "matches")} for “${query}”`),
    rule(),
  ];
  for (const [index, hit] of hits.entries()) {
    out.push("");
    out.push(`  ${dim(String(index + 1).padStart(2))}  ${bold(clip(hit.title, Math.max(40, (process.stdout.columns ?? 100) - 12)))}`);
    const meta = [
      // The site and path, clickable where the terminal supports it. A URL shown
      // in full would dominate the line; this is enough to recognise and to click.
      // Clickable where the terminal can, and the whole address where it cannot:
      // if you cannot click it, you at least need to be able to see and copy it.
      hyperlinksEnabled ? hyperlink(linkLabel(hit.url), hit.url) : clip(hit.url, 58),
      hit.savedAt ? `saved ${ago(hit.savedAt)}` : "",
      (hit.stars ?? 0) > 0 ? `${hit.stars} stars` : "",
      hit.context ? "has a note" : "",
    ].filter(Boolean);
    out.push(`      ${dim(meta.join("  ·  "))}`);
    if (hit.snippet) out.push(`      ${clip(hit.snippet, Math.max(40, (process.stdout.columns ?? 100) - 10))}`);
    out.push(`      ${dim(`atlas get ${hit.id}`)}`);
  }
  return out.join("\n");
}

/** `browsers`: what was found, what each one is worth, and what could not be read. */
export function renderBrowsersText(data: {
  config: string;
  enabled: string[] | "all";
  sources: Array<{
    provider: string;
    profile: string;
    installed: boolean;
    enabled: boolean;
    /** "export" when the add-on supplied this browser, "chromium" when read from disk. */
    kind?: string;
    error?: string;
  }>;
  contributions: Array<{ provider: string; pages: number; unique: number }>;
}): string {
  const worth = new Map(data.contributions.map((row) => [row.provider, row]));
  const providers = [...new Set(data.sources.map((source) => source.provider))].sort();
  const rows: Array<[string, string]> = [];
  const problems: Array<{ provider: string; message: string }> = [];

  for (const provider of providers) {
    const sources = data.sources.filter((source) => source.provider === provider);
    const first = sources[0];
    if (!first) continue;
    const on = sources.some((source) => source.enabled) ? "[x]" : "[ ]";
    const value = worth.get(provider);
    const pages = value ? `${value.pages} pages` : "";
    const unique = value && value.unique > 0 ? `+${value.unique} only here` : "";
    const problem = sources.find((source) => source.error)?.error;
    if (problem) problems.push({ provider, message: problem });
    // The reason goes below the table, wrapped to fit. A row is the wrong place
    // for an explanation, and cutting one off is worse than not showing it.
    // How it is read matters to anyone who has been asked to grant a permission:
    // through the add-on needs none, from disk needs Full Disk Access.
    const how = sources.some((source) => source.kind === "export") ? dim("via add-on") : "";
    const detail = problem
      ? bad("could not be read")
      : [pages, unique, how].filter(Boolean).join(dim("  ·  "));
    rows.push([`${on} ${provider}`, detail]);
  }

  const out = [heading("Browsers", data.enabled === "all" ? "all installed" : data.enabled.join(", ")), rule()];
  out.push(...fields(rows, 2));
  for (const problem of problems) {
    out.push("");
    out.push(`  ${bad("!")} ${bold(problem.provider)}`);
    for (const line of wrapText(problem.message, Math.max(40, (process.stdout.columns ?? 100) - 6))) {
      out.push(`    ${line}`);
    }
  }
  out.push("");
  out.push(dim("  switch with   atlas browsers --enable brave,safari   (all, none, or a list)"));
  out.push(dim(`  ${data.config}`));
  return out.join("\n");
}

/** `recall`: the same shape as a search hit, plus why it was ranked here. */
export function renderRecallText(focus: string, hits: Array<SearchResult & { whyMatched: string[]; passage: string | null }>): string {
  if (hits.length === 0) {
    return [`  Nothing in your collection fits that.`, "", dim("  Try fewer words, or save something first.")].join("\n");
  }
  const out = [heading("Suggestions", `${plural(hits.length, "match", "matches")} for “${clip(focus, 40)}”`), rule()];
  for (const [index, hit] of hits.entries()) {
    out.push("");
    out.push(`  ${dim(String(index + 1).padStart(2))}  ${bold(clip(hit.title, Math.max(40, (process.stdout.columns ?? 100) - 12)))}`);
    const meta = [
      hyperlinksEnabled ? hyperlink(linkLabel(hit.url), hit.url) : clip(hit.url, 58),
      (hit.stars ?? 0) > 0 ? `${hit.stars} stars` : "",
    ].filter(Boolean);
    out.push(`      ${dim(meta.join("  ·  "))}`);
    if (hit.whyMatched.length > 0) out.push(`      ${accent(clip(hit.whyMatched.join(" · "), 72))}`);
    if (hit.passage) out.push(`      ${clip(hit.passage, Math.max(40, (process.stdout.columns ?? 100) - 10))}`);
    out.push(`      ${dim(`atlas get ${hit.id}`)}`);
  }
  return out.join("\n");
}

/** `get`: one bookmark, as a card rather than a JSON object. */
export function renderResourceText(resource: Record<string, unknown>, withContent: boolean): string {
  const out = [heading(String(resource.title ?? "Bookmark")), rule()];
  const rows: Array<[string, string]> = [];
  const url = String(resource.url ?? "");
  rows.push(["link", hyperlinksEnabled ? hyperlink(linkLabel(url, 70), url) : url]);
  if (resource.author) rows.push(["by", String(resource.author)]);
  if (resource.savedAt) rows.push(["saved", ago(String(resource.savedAt))]);
  if (resource.resourceType) rows.push(["kind", String(resource.resourceType)]);
  if ((resource.stars as number | null) ?? 0) rows.push(["stars", String(resource.stars)]);
  if (resource.language) rows.push(["language", String(resource.language)]);
  if (resource.context) rows.push(["note", String(resource.context)]);
  out.push(...fields(rows, 2));
  const content = withContent ? String(resource.content ?? "").trim() : "";
  if (content) {
    out.push("");
    out.push(...content.split("\n").map((line) => `  ${line}`));
  } else if (!withContent) {
    out.push("");
    out.push(dim("  add --content to read what was saved"));
  }
  return out.join("\n");
}

/** `prune`: say what happened, and in a dry run say what would. */
export function renderPruneText(result: { pruned: number }, dryRun: boolean): string {
  if (result.pruned === 0) return `  Nothing to prune — every bookmark still has a save.`;
  return dryRun
    ? `  Would delete ${plural(result.pruned, "bookmark")} that nothing saves any more.\n${dim("  Run again without --dry-run to delete them.")}`
    : `  Deleted ${plural(result.pruned, "bookmark")} that nothing saved any more.`;
}

/** Which dead links sit in which browser, so they can be deleted there. */
export function renderBrowserPruneText(result: BrowserPruneResult): string {
  const lines = [heading("Dead bookmarks in your browsers"), rule(), ""];
  if (result.candidates === 0) {
    lines.push("  Nothing to find — no saved page is gone or unresolvable.");
    return lines.join("\n");
  }
  for (const deletion of result.deletions) {
    lines.push(
      `  ${warn("!")} ${bold(deletion.provider)} ${dim(deletion.profile)}  ${plural(deletion.candidates.length, "dead link")}`,
    );
    for (const entry of deletion.candidates) {
      const why = entry.death === "gone" ? "gone" : "no host";
      lines.push(`      ${dim(why.padEnd(8))} ${clip(entry.title || entry.url, 50)}`);
      lines.push(`               ${dim(clip(entry.url, 66))}`);
    }
    lines.push("");
  }
  lines.push(
    `  Delete them in the browser — ${bold("alt+cmd+B")} opens the bookmark list in Brave.`,
  );
  lines.push(
    dim("  Then atlas sync browsers, then atlas prune. Nothing here was changed: this only reads."),
  );
  return lines.join("\n");
}

/** One line for a command whose whole result is a handful of numbers. */
export function renderCountsText(label: string, entries: Array<[number, string]>): string {
  const parts = entries.map(([count, name]) =>
    count === 0 ? dim(`${count} ${name}`) : `${bold(String(count))} ${name}`,
  );
  return [heading(label), rule(), "", `  ${parts.join(dim("  ·  "))}`].join("\n");
}


export const UNREADABLE_LABELS: Record<UnreadableGroup, [string, string]> = {
  gone: ["gone", "the page no longer exists — safe to take out"],
  unreachable: ["unreachable", "could not connect; probably dead, worth a second look"],
  refused: ["refused", "the site said no; it may answer another day"],
  "too-large": ["too large", "read again since the size limit stopped refusing pages"],
  other: ["other", "no useful reason recorded"],
};

/** `unreadable`: which pages never arrived, grouped by whose fault that is. */
export function renderUnreadableText(rows: ReturnType<typeof listUnreadable>): string {
  const out = [heading("Unreadable pages", plural(rows.length, "page")), rule()];
  if (rows.length === 0) {
    out.push("", "  Every saved page has been read.");
    return out.join("\n");
  }
  for (const group of Object.keys(UNREADABLE_LABELS) as UnreadableGroup[]) {
    const members = rows.filter((row) => row.group === group);
    if (members.length === 0) continue;
    const [label, note] = UNREADABLE_LABELS[group] ?? [group, ""];
    out.push("");
    out.push(`  ${bold(label)} ${dim(`(${members.length})`)}  ${dim(note)}`);
    for (const member of members) {
      out.push(`    ${dim(clip(member.url, Math.max(30, (process.stdout.columns ?? 100) - 6)))}`);
    }
  }
  out.push("");
  out.push(dim("  take a group out of the collection with  atlas unreadable --remove gone"));
  out.push(dim("  that hides them everywhere and can be undone; atlas prune is what deletes"));
  return out.join("\n");
}

/** The shape `setup` and `sync all` share: one line per step, then what to do next. */
export function renderStepsText(title: string, steps: SetupStep[], right?: string): string {
  const width = Math.max(...steps.map((step) => step.label.length));
  const failed = steps.filter((step) => !step.ok).length;
  const out = [heading(title, right), rule()];
  for (const step of steps) {
    const mark = step.ok ? good("✓") : bad("!");
    out.push(`  ${mark} ${bold(step.label.padEnd(width))}   ${step.ok ? step.detail : bad(step.detail)}`);
  }
  out.push("");
  out.push(
    dim(
      failed === 0
        ? "  Done. Run  atlas status  to see what is saved."
        : `  ${plural(failed, "step")} could not finish. Run  atlas status  to see what did.`,
    ),
  );
  return out.join("\n");
}

