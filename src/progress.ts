import { bold, dim, good, isInteractive, bad } from "./output.ts";

/**
 * A live line for work that takes a while.
 *
 * Modelled on what Astro prints: the current step spins, each finished step
 * takes its place above with a tick and how long it took, and the whole run ends
 * with one line. The point is that a command that takes two minutes looks
 * different from one that has hung.
 *
 * Written to stderr, never stdout: stdout stays whatever the command was asked
 * for — JSON for a pipe, prose for a person — and progress is not either of
 * those. When nobody is watching, this is a no-op and the command prints its
 * summary once at the end.
 */

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const TICK_MS = 90;

export type Reporter = {
  /** Begin a step: it starts spinning on the live line. */
  start(label: string): void;
  /** Finish the current step. Its line is replaced by a permanent one. */
  end(ok: boolean, detail: string): void;
  /** Clear the live line. Call this even on failure, or the cursor is left mid-line. */
  finish(line?: string): void;
};

const NO_OP: Reporter = { start() {}, end() {}, finish() {} };

const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)}s`;

export function createReporter(): Reporter {
  if (!isInteractive) return NO_OP;

  let timer: ReturnType<typeof setInterval> | null = null;
  let frame = 0;
  let label = "";
  let startedAt = 0;

  const clearLine = (): void => {
    process.stderr.write("\r\u001b[2K");
  };

  const draw = (): void => {
    if (!label) return;
    const elapsed = seconds(Date.now() - startedAt);
    // The label is what the reader is waiting on, so it comes first and stays
    // put; only the spinner and the clock change.
    process.stderr.write(`\r\u001b[2K  ${dim(FRAMES[frame % FRAMES.length] ?? "-")} ${bold(label)} ${dim(elapsed)}`);
    frame += 1;
  };

  const stop = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  return {
    start(stepLabel: string) {
      stop();
      clearLine();
      label = stepLabel;
      startedAt = Date.now();
      frame = 0;
      draw();
      timer = setInterval(draw, TICK_MS);
      // A spinner must never be the reason a process stays alive.
      timer.unref?.();
    },
    end(ok: boolean, detail: string) {
      const took = seconds(Date.now() - startedAt);
      stop();
      label = "";
      clearLine();
      const mark = ok ? good("✓") : bad("!");
      process.stderr.write(`  ${mark} ${bold(detail)} ${dim(took)}\n`);
    },
    finish(line?: string) {
      stop();
      if (label) clearLine();
      label = "";
      if (line) process.stderr.write(`${line}\n`);
    },
  };
}

/** Everything that finished, in one sentence, for the closing line. */
export function summarise(parts: string[]): string {
  return parts.length === 0 ? "" : `  ${parts.join(dim("  ·  "))}`;
}
