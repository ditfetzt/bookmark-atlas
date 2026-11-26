# From a pi extension to an app

Findings and a phased plan. Nothing here is built yet; this is the proposal to
decide on.

## 1. Can it stop depending on Ghostty?

Yes, and it is smaller than it sounds.

**Why it happens.** macOS decides who is *responsible* for a file access and checks
its permission list (TCC) against that responsible process. When the CLI runs inside
a terminal, the terminal is the responsible process, so the permission has to be
granted to Ghostty. That is the whole bug: not Bookmark Atlas, not the CLI.

**What is actually protected.** Only *other apps'* data. Our own database in
`~/Library/Application Support/bookmark-atlas/` reads fine — we have been reading it
all session. Brave's profile does not, and neither does Safari's. So the permission
problem is confined to exactly one job: **reading browser files**.

**Three ways out, cheapest first:**

| Approach | What it costs | What it fixes |
| --- | --- | --- |
| A signed helper `.app` that does only the browser reading, launched as its own process (`open -a`, or a LaunchAgent) | ~1 day; needs an Apple Developer ID to be worth anything | macOS treats the helper as its own responsible process, so the user grants *it* Full Disk Access once and Ghostty is never involved again |
| A browser extension that asks the browser for bookmarks/cookies through the browser's own permissions | ~2–3 days, and it is the route Raindrop and Karakeep took | No Full Disk Access at all — the browser does the reading and hands over data |
| Ask the user to export their bookmarks | minutes | Nothing worth doing; it is the thing this project exists to avoid |

**Recommendation: a spike before a rewrite.** One hour: build a two-file signed helper
`.app` that reads Brave's `Bookmarks` and prints a count, grant it Full Disk Access,
invoke it with `open -a` from inside Ghostty, and see whether it works. If it does, the
whole permission problem is a packaging change. If it does not, we learn that before
touching the architecture.

### Result: proven, on macOS 27.2.1

A throwaway ad-hoc-signed bundle (`com.bookmarkatlas.helper`) probing three files, run
two ways in the same second:

| Launched as | our database | Brave bookmarks | Brave cookies |
| --- | --- | --- | --- |
| its own app, granted Full Disk Access | readable | **readable** (115 KB) | **readable** (2 MB, SQLite) |
| the same binary from inside the terminal | readable | blocked | blocked |

Same binary, same user, same moment. The only difference is who is responsible for the
process, which settles it: the helper route works, and macOS 27's protection against
other apps' data is exactly what Full Disk Access lifts.

Note the control column too. Our own database is never protected — so the permission is
needed for one job only, and the rest of the app never asks for it.

## 2. What the competition looks like

The field splits into two camps, and neither occupies ours.

- **Self-hosted silos** — Karakeep (formerly Hoarder, ~30k stars, Docker, AI tagging,
  browser extension), Linkwarden, linkding. You import your bookmarks *into them*, run
  a container, and browse a web UI.
- **Cloud silos** — Raindrop.io (explicitly "100% cloud-based", freemium from $0),
  Readwise Reader, Supermemory. Same shape, someone else's server.

**What none of them do: read what is already on the machine.** All of them ask you to
save again into their store. Bookmark Atlas reads the browser files, the GitHub stars
and the X bookmarks that already exist, and never asks you to change where you save.
That is the wedge, and it is worth protecting in the design.

A note on "reverse engineer": most of the interesting competition is open source already
(Karakeep, linkding, Linkwarden), and the cloud ones document their APIs. Studying
published behaviour and open code gets nearly everything; pulling apart a signed binary
to copy it would add legal risk for very little.

## 3. What is actually wrong with the current architecture

Less than it feels like. The structure is sound:

- one SQLite file is the contract;
- many read-only clients (palette, MCP, CLI);
- one writer, reached by shelling out to the CLI.

The real problems are specific:

1. **Writes happen from inside a UI.** Pressing `ctrl+r` in the palette spawns
   `sync browsers`, which reads browser files — so a TUI action inherits the terminal's
   permissions. This is the Ghostty bug, and it is a placement problem, not a design one.
2. **Two copies of the query rules.** The palette cannot import `src/` (the symlink
   problem), so stop words and BM25 weights are written twice and held together by
   `test/parity.test.ts`. That test is a good guard around a design that needs one.
3. **Nothing runs unless pi is open.** No scheduled sync, no background enrichment. The
   user is the scheduler.
4. **The extension is 1,650 lines in one file** — a client that also owns state,
   rendering, CLI plumbing and SQL.

None of that calls for a rewrite. It calls for **one change of ownership**: the process
that touches browser files should be a signed background process, not the terminal.

## 4. The shape I would build towards

```text
                ┌──────────────────────────────┐
                │  bookmarks.db (SQLite, WAL)  │   the contract
                └──────────────────────────────┘
                   ▲            ▲           ▲
      read-only    │            │           │  read-only
        ┌──────────┘            │           └───────────┐
        │                       │                       │
  pi palette              MCP server                CLI (read)
  (/bookmarks)            (agents)                  (search, status)
                                │
                                ├───────────────────────────────┐
                                │  bookmark-atlas helper .app   │  ← owns Full Disk Access
                                │  (LaunchAgent, every hour)    │  ← reads browser files
                                └───────────────────────────────┘
                                    writes: sync, enrich, images
```

- The **helper** is the only thing that reads browser files and the only thing that
  writes. It runs on a schedule, so the database is fresh without pi being open.
- The **palette** becomes a pure client: it reads SQLite and asks the helper to run a
  step. `ctrl+r` becomes "nudge the helper", and the TUI never touches a browser file.
- The **CLI** keeps its commands and stays the debugging surface.
- A **menu-bar app** later is just another view of the same database, plus a Settings
  window. It does not need the engine rewritten.

### Phases, each shippable on its own

| Phase | Work | Ships as |
| --- | --- | --- |
| 0 | The spike: prove a signed helper can read browser files without Ghostty's permission | **done — proven** (see above) |
| 1 | Discovery stops going blind, and reading a blocked file asks the helper to copy it | 0.3.x bug fix that removes the Full Disk Access requirement |
| 2 | LaunchAgent: hourly sync and enrichment in the background; `ctrl+r` only nudges it | 0.4 |
| 3 | Collapse the duplicated query rules: the palette calls the CLI for reads too, or a shared module the symlink problem cannot break | 0.4 |
| 4 | Optional: SwiftUI menu-bar app, Settings, onboarding | the paid product |

## 5. The commercial part, honestly

- **The engine is MIT and already on npm.** That is a promise to every user and it is
  fine — Obsidian, Bear and Raycast all sell an app around code that is free to read.
  But it means the paid thing has to be the *app*: the menu-bar window, onboarding,
  scheduled sync, a friendly update story. Not the ability to search your bookmarks.
- **Direct sale outside the App Store is normal for this category.** One-time prices
  around $20–40 are typical; that route needs a Developer ID ($99/yr), notarisation,
  Sparkle for updates, and a licence system with a merchant of record for VAT.
- **The App Store would fight this design.** Sandboxing plus Full Disk Access plus a
  background agent is a bad fit; direct distribution is the honest route.
- **None of this needs deciding now.** Phase 0–2 are worth doing whether or not it is
  ever sold, because they fix a real failure.

## 6. Decisions I need

1. **Spike first (recommended), or go straight to a rewrite?** The spike is one hour and
   could turn the whole permission problem into packaging.
2. **Is a background process acceptable?** It means a LaunchAgent that syncs hourly.
   Without it, the app only works while pi is open.
3. **Does the paid app constrain the design now?** My recommendation: keep the engine
   and the CLI free forever, and make the app the paid convenience — that is the promise
   the MIT licence already makes.

## Reading refused pages without interrupting anyone

Some sites answer only a real window, and the first attempt at that was wrong in
a way worth recording: a headed browser does read the page, but every way of
hiding its window failed. Measured on macOS 27:

| Attempt | Result |
| --- | --- |
| `--headless=new`, with WebGL, with `navigator.webdriver` false | block page |
| the same, plus geometry, screen, plugins and WebGL patched | block page — the signal is below JavaScript |
| `--window-position=-12000,-12000` | ignored; the window opens at 0,33 |
| `Browser.setWindowBounds` to -12000 | clamped to -1160, and rendering stopped |
| `open -gj`, `--start-minimized` | the app still becomes frontmost |

What works is not hiding the window but never showing it:

| Step | Effect |
| --- | --- |
| start the browser with `--no-startup-window` | no window, no activation, focus unmoved |
| create the tab with `Target.createTarget({ background: true, newWindow: true })` | a real window, created behind, never brought forward |
| read `innerText`, falling back to `textContent` | a body of two characters is a shell, so a short body never counts as settled |

Result: the full article, `visibility: "visible"`, `hasFocus: false`, and the
frontmost application unchanged before and after. That last row is the whole
requirement: the site needs a window, the reader must not be given one.
