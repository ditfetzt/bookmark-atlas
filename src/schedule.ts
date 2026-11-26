import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { atlasDataDir } from "./db.ts";

/**
 * The background sync, which is off unless someone asks for it.
 *
 * The rule that shaped this: nothing runs behind the user's back. The engine is
 * a database and a CLI that work without any of this; a scheduled sync is a
 * convenience a person switches on with `atlas schedule on` and can switch off
 * again, and turning it off leaves nothing behind but a log.
 *
 * It is a LaunchAgent rather than a daemon of our own, so the operating system
 * owns the schedule, the process lifetime and the restart behaviour.
 */

export const SCHEDULE_LABEL = "com.bookmarkatlas.sync";
const DEFAULT_INTERVAL_SECONDS = 3600;

export function schedulePlistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${SCHEDULE_LABEL}.plist`);
}

export function scheduleLogPath(): string {
  return join(atlasDataDir(), "logs", "sync.log");
}

const esc = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The job runs `node <cli> sync all`, with absolute paths.
 *
 * A LaunchAgent inherits no shell environment, so `atlas` would not resolve and
 * neither would a PATH that happens to be set in a terminal. Absolute paths are
 * the only thing that works from the operating system's point of view.
 */
/**
 * The node binary to point the job at.
 *
 * `process.execPath` is the versioned Cellar path under Homebrew, and the next
 * `brew upgrade node` deletes it: the job then fails with "no such file" at 3am
 * and nothing says so. The symlink beside it survives upgrades, so prefer the
 * one that resolves to the binary running now.
 */
export function stableNodePath(): string {
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  const running = process.execPath;
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && realpathSync(candidate) === realpathSync(running)) return candidate;
    } catch {
      // A link that cannot be resolved is not the one running, so keep looking.
    }
  }
  return running;
}

export function renderPlist(options: { node: string; cli: string; intervalSeconds?: number }): string {
  const interval = options.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SCHEDULE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${esc(options.node)}</string>
    <string>${esc(options.cli)}</string>
    <string>sync</string>
    <string>all</string>
  </array>
  <!-- launchd hands a job almost no environment, and no PATH beyond the system
       directories: a Homebrew-installed gh would not be found, and the GitHub
       half of the sync would fail every hour without saying why. -->
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartInterval</key><integer>${interval}</integer>
  <!-- Off at login: the first run should be the one the user asked for. -->
  <key>RunAtLoad</key><false/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${esc(scheduleLogPath())}</string>
  <key>StandardErrorPath</key><string>${esc(scheduleLogPath())}</string>
</dict>
</plist>
`;
}

function launchctl(args: string[]): { ok: boolean; output: string } {
  const result = spawnSync("launchctl", args, { encoding: "utf8" });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

export type ScheduleState = {
  enabled: boolean;
  intervalSeconds: number | null;
  logPath: string;
};

function isScheduleEnabled(): boolean {
  if (!existsSync(schedulePlistPath())) return false;
  // bootstrap registers the job; a plist on disk that was never loaded is off.
  return launchctl(["print", `gui/${process.getuid?.() ?? 501}/${SCHEDULE_LABEL}`]).ok;
}

export function enableSchedule(options: { node: string; cli: string }): string {
  const plist = schedulePlistPath();
  mkdirSync(dirname(plist), { recursive: true });
  const log = scheduleLogPath();
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  // The log records which sources failed and with what; it belongs to the reader
  // alone, like the database it describes.
  if (existsSync(log)) chmodSync(log, 0o600);
  writeFileSync(plist, renderPlist({ ...options, intervalSeconds: DEFAULT_INTERVAL_SECONDS }));

  // `bootstrap` is the current spelling; `load` is what older systems understand.
  const bootstrapped = launchctl(["bootstrap", `gui/${process.getuid?.() ?? 501}`, plist]);
  if (!bootstrapped.ok) launchctl(["load", "-w", plist]);
  return plist;
}

export function disableSchedule(): boolean {
  const plist = schedulePlistPath();
  const domain = `gui/${process.getuid?.() ?? 501}`;
  if (!launchctl(["bootout", `${domain}/${SCHEDULE_LABEL}`]).ok) launchctl(["unload", "-w", plist]);
  const existed = existsSync(plist);
  rmSync(plist, { force: true });
  return existed;
}

export function scheduleState(): ScheduleState {
  const plist = schedulePlistPath();
  return {
    enabled: isScheduleEnabled(),
    intervalSeconds: existsSync(plist) ? DEFAULT_INTERVAL_SECONDS : null,
    logPath: scheduleLogPath(),
  };
}
