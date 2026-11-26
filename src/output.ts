/**
 * How the CLI talks to a person.
 *
 * Two rules keep this from becoming a second user interface:
 *
 * 1. Colour only when stdout is a terminal, nothing is piped into a file, and
 *    NO_COLOR is unset. Anything reading this output — the pi palette, a script,
 *    MCP — gets the plain text and never an escape code or a box character.
 * 2. The layout is text, not art. Box drawing survives a copy-paste, a pipe and
 *    a screen reader; a fake TUI does not.
 */

const NO_COLOR = Boolean(process.env.NO_COLOR);
const FORCED = process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0";

/** True when a person is watching. Commands use it to choose prose over JSON. */
export const isInteractive = FORCED || (Boolean(process.stdout.isTTY) && process.env.TERM !== "dumb");

/**
 * Clickable links (OSC 8).
 *
 * Deliberately not an allowlist. Every terminal that introduced such a list has
 * had to keep adding to it — Ghostty, then Warp, then Rex — and each time links
 * silently stopped working for whoever was on the newest one. The escape is
 * designed to be ignored by terminals that do not know it, which leaves the
 * visible text exactly as it would have been, so being wrong here costs nothing
 * and being cautious is what actually breaks it.
 *
 * Piped output never carries the escape, for the same reason as colour.
 */
export const hyperlinksEnabled = (() => {
  const forced = process.env.FORCE_HYPERLINK;
  if (forced === "1") return true;
  if (forced === "0" || NO_COLOR) return false;
  return isInteractive;
})();

const coloured = isInteractive && !NO_COLOR;
const paint = (code: string | null, text: string): string =>
  coloured && code !== null ? `\u001b[${code}m${text}\u001b[0m` : text;

export const bold = (text: string): string => paint("1", text);
export const dim = (text: string): string => paint("2", text);
export const accent = (text: string): string => paint("36", text);
export const good = (text: string): string => paint("32", text);
export const warn = (text: string): string => paint("33", text);
export const bad = (text: string): string => paint("31", text);

/** The widest line, for rules and right-aligned counts. Bounded so a pipe stays sane. */
export function width(): number {
  return Math.max(40, Math.min(process.stdout.columns ?? 100, 100));
}

export function heading(title: string, right?: string): string {
  const gap = Math.max(1, width() - visibleLength(title) - 2 - visibleLength(right ?? ""));
  return `  ${bold(accent(title))}${right ? " ".repeat(gap) + dim(right) : ""}`;
}

export function rule(): string {
  return dim(`  ${"─".repeat(Math.max(10, width() - 4))}`);
}

/** `label   value`, with the labels aligned to the widest. Numbers right-aligned. */
export function fields(rows: Array<[string, string]>, indent = 2): string[] {
  const labels = Math.max(...rows.map(([label]) => visibleLength(label)));
  return rows.map(
    ([label, value]) => `${" ".repeat(indent)}${dim(label.padEnd(labels))}   ${value}`,
  );
}

/** A bar that is honest about being approximate. Empty when the share is unknown. */
export function bar(share: number, cells = 24): string {
  const filled = Math.max(0, Math.min(cells, Math.round(share * cells)));
  return `${good("█".repeat(filled))}${dim("░".repeat(cells - filled))}`;
}

/** Counts read better with their noun than as a bare number. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * How long ago, in words. Exact timestamps are for logs; a reader wants to know
 * whether this is stale or fresh.
 */
export function ago(iso: string | null): string {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${plural(hours, "hour")} ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${plural(days, "day")} ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 9) return `${plural(weeks, "week")} ago`;
  const months = Math.round(days / 30);
  if (months < 18) return `${plural(months, "month")} ago`;
  return `${plural(Math.round(days / 365), "year")} ago`;
}

/** Collapse whitespace and cut to fit, on a word where possible. */
export function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  // Break on the last word boundary unless there is none: half a word reads
  // worse than a few lost characters.
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Break text onto lines that fit, on word boundaries. For reasons, never for layout. */
export function wrapText(text: string, limit: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current === "") {
      current = word;
    } else if (visibleLength(current) + 1 + visibleLength(word) <= limit) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

/** Length without colour codes, so alignment survives the paint. */
export function visibleLength(text: string): number {
  return text.replace(/\u001b\[[0-9;]*m/g, "").length;
}

/** Make `text` open `url` when the terminal can, and read as plain text when it cannot. */
export function hyperlink(text: string, url: string): string {
  if (!hyperlinksEnabled) return text;
  return `\u001b]8;;${url}\u001b\\${text}\u001b]8;;\u001b\\`;
}

/** A URL worth showing: no scheme, no trailing slash, cut to fit. */
export function linkLabel(url: string, limit = 52): string {
  return clip(url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, ""), limit);
}
