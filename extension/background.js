/**
 * Bookmark Atlas — the browser half.
 *
 * The only thing this does is hand the bookmark tree to a native host, which is
 * a small program the browser starts and talks to over stdin. That is the whole
 * trick: the browser already has permission to read its own bookmarks, so the
 * tool on the other side of that pipe never needs Full Disk Access at all.
 *
 * It sends on install, on startup, on every bookmark change (debounced, because
 * a folder move fires dozens of events), and every six hours as a backstop.
 */

const HOST = "com.bookmarkatlas.export";
const ALARM = "bookmark-atlas-push";

/** Which browser this is, as far as the tool on the other side cares. */
function browserName() {
  const agent = navigator.userAgent;
  if (/Brave/i.test(agent)) return "brave";
  if (/Edg\//i.test(agent)) return "edge";
  if (/Vivaldi/i.test(agent)) return "vivaldi";
  if (/OPR\//i.test(agent)) return "opera";
  if (/Chromium/i.test(agent)) return "chromium";
  return "chrome";
}

function readTree() {
  return new Promise((resolve) => chrome.bookmarks.getTree((tree) => resolve(tree)));
}

let pending = null;
async function push() {
  const tree = await readTree();
  const message = { command: "bookmarks", browser: browserName(), tree };
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(HOST, message, (response) => {
      const error = chrome.runtime.lastError?.message ?? null;
      resolve(error ? { ok: false, error } : response ?? { ok: false, error: "no answer" });
    });
  });
}

/** One push at a time, and never a burst: bookmark edits arrive in waves. */
function schedule(delay) {
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    void push();
  }, delay);
}

// Any wake of this worker is a chance to send: it runs on install, on browser
// startup, on a bookmark change, on the alarm and on a click — and a reload of an
// unpacked extension fires none of those reliably, which is why the top level
// below also schedules one.
schedule(1000);

chrome.runtime.onInstalled.addListener(() => schedule(500));
chrome.runtime.onStartup.addListener(() => schedule(500));
chrome.bookmarks.onCreated.addListener(() => schedule(2000));
chrome.bookmarks.onRemoved.addListener(() => schedule(2000));
chrome.bookmarks.onChanged.addListener(() => schedule(2000));
chrome.bookmarks.onMoved.addListener(() => schedule(2000));

chrome.alarms.create(ALARM, { periodInMinutes: 360 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) schedule(0);
});

// One click sends, and the badge says whether it landed: a silent failure is how
// this went unnoticed for three rounds.
chrome.action.onClicked.addListener(async () => {
  const result = await push();
  await chrome.action.setBadgeText({ text: result?.ok ? "OK" : "!" });
  await chrome.action.setBadgeBackgroundColor({ color: result?.ok ? "#2e7d32" : "#c62828" });
  if (!result?.ok) console.error("Bookmark Atlas: push failed —", result?.error);
});

// A manual push, for the popup or a bookmarklet.
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.command !== "push") return false;
  void push().then(respond);
  return true;
});

// Say something when the host is missing, so the failure is not silent.
chrome.runtime.onInstalled.addListener(async () => {
  const result = await push();
  if (!result?.ok) {
    console.error("Bookmark Atlas: native host not reachable —", result?.error);
  }
});
