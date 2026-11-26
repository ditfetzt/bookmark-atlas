import assert from "node:assert/strict";
import test from "node:test";
import { renderPlist, SCHEDULE_LABEL, scheduleLogPath } from "../src/schedule.ts";

const plist = renderPlist({ node: "/usr/local/bin/node", cli: "/Users/maxim/atlas/dist/cli.js" });

test("the job runs the CLI with absolute paths", () => {
  // A LaunchAgent inherits no shell environment: `atlas` would not resolve, and
  // neither would any PATH set in a terminal.
  assert.match(plist, new RegExp(`<string>${SCHEDULE_LABEL}</string>`));
  assert.match(plist, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plist, /<string>\/Users\/maxim\/atlas\/dist\/cli\.js<\/string>/);
  assert.match(plist, /<string>sync<\/string>\s*<string>all<\/string>/);
});

test("it syncs hourly, and only after the user asked", () => {
  assert.match(plist, /<key>StartInterval<\/key><integer>3600<\/integer>/);
  assert.match(plist, /<key>RunAtLoad<\/key><false\/>/, "logging in must not start work nobody asked for");
});

test("its output goes to a log the status command can point at", () => {
  const log = scheduleLogPath();
  assert.ok(plist.includes(log), "both the stdout and stderr paths name the same log");
});

test("a path with a special character cannot break the XML", () => {
  const awkward = renderPlist({ node: "/n", cli: "/Users/a&b/atlas/cli.js" });
  assert.match(awkward, /\/Users\/a&amp;b\/atlas\/cli\.js/);
  assert.ok(!/a&b/.test(awkward), "a bare ampersand makes the plist unreadable");
});
