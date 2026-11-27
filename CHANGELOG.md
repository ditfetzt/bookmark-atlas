# Changelog

Notable changes to this project. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`enrich web-pages --render` reads the pages that refuse everything else, without appearing on screen.** Some sites answer a block page to anything that is not a real window. Every headless configuration failed, including with WebGL available, `navigator.webdriver` already false, and the window geometry and screen properties patched — the signal is below JavaScript. A headed browser reads the page every time, but launching one steals focus and its window position is ignored and clamped back on screen.

  Two measured details make it quiet instead: the browser is started with `--no-startup-window`, which does not activate, and the window is then created with `background: true`, which places it behind the active window and never brings it forward. Focus does not move — verified with the frontmost application sampled before and after — and the page reports `visibility: visible` with `hasFocus: false`, which is ordinary for any window behind another. It runs over the DevTools protocol using the WebSocket Node already ships, so there is still no dependency, and it is opt-in: a browser costs a second and a few hundred megabytes, which is absurd for a site that answers a plain GET.
- **`prune --browsers` names the dead bookmarks, grouped by browser.** Only pages a server answered `404`/`410` for, or whose host no longer resolves — re-checked at the moment of the report, so a wifi outage condemns nothing. A `403` never qualifies. It reads and reports only: the previous version wrote into the browser's bookmarks file, which turned out to be unsafe — Chromium's file carries a top-level `checksum` over its contents, and a rewrite that removes a node leaves it stale, so Chromium may restore an older copy or discard the model. Deleting in the browser and letting the next sync reconcile is the path that survives.

- **A browser add-on that removes Full Disk Access from reading bookmarks.** `atlas extension install` writes the native-messaging host and a manifest per installed Chromium browser, naming that host and the one extension allowed to talk to it. The extension pushes the bookmark tree on install, startup, change and every six hours; the host writes it into the data directory as a `0600` file, with a size cap and a shape check because the input arrives from a browser. When an export exists for a browser, that browser is read from it instead of through the helper — the browser already had permission, so nothing privileged has to run here.
- **`config.json` `ignore` rules** — `{"ignore": {"folders": ["SERVER"], "urls": ["localhost:3017"]}}` keeps local dev links, VPN-only admin pages and whole folders out of the import, so they stop being reported as failures. An ignored bookmark is not imported, and one imported before the rule existed is hidden on the next `sync browsers`: the save is marked removed rather than deleted, so deleting the rule restores it. Folder names are compared as whole segments, so `serverless` is not `SERVER`.
- **`enrich web-pages --failed`** retries only the pages whose earlier fetch failed, instead of re-reading the whole collection to reach a handful.
- **`enrich web-pages --cookies BRAVE`** fetches a page with the browser's own session, for pages that only show their article to someone signed in. Off unless named, because it sends the session for a host to that host. Worth being precise about what it does and does not fix: measured against a real collection it recovered nothing from sites that block automated visitors (a 403 from Behance or Zeit is a judgement about the client, not the session), and everything from a login-gated page. Its decryption was verified against a site the browser is known to be signed in to.
- **`atlas unreadable`** lists the pages whose text never arrived, grouped by whose fault that is: `gone` (404/410, safe to take out), `unreachable` (could not connect), `refused` (the site said no and may answer later), `too large`. `atlas unreadable --remove gone` takes a group out of the collection without deleting anything — the saves are marked removed, so they leave search, recall and the palette at once, and `atlas prune` is still the step that deletes.
- **`enrich web-pages` says when a page failed** instead of finishing quietly, and points at the command that explains it.
- **Long commands show their work.** A step that runs for a minute now spins with its name and a clock, then leaves a tick behind with the counts and how long it took — `✓ Page text — 1 read · 0 unchanged · 0 nothing to read · 0 failed  1.0s`. `setup`, `sync all`, `sync github`, `sync browsers`, `collect x` and both `enrich` commands all report this way, and the run closes with how long the whole thing took. Progress goes to stderr, so stdout stays exactly what the command was asked for, and a pipe or a log gets no spinner at all.
- **A background sync, off unless you switch it on.** `atlas schedule on` registers a LaunchAgent that runs a full update every hour, with its output in a log you can read; `atlas schedule off` removes it and leaves nothing behind. The engine is still a database and a CLI that work with none of this — the rule was that nothing runs behind your back. It calls `atlas sync all`, the same pass `setup` makes, so the scheduler never needs to know which four commands an update is made of.
- **`bookmark-atlas setup`**, one command for a first run: stars, browser bookmarks, READMEs and page text, in the order that makes the next step possible, with one line per step. A step that fails does not stop the rest — a missing X tool should not cost you your GitHub stars.
- **`status` reads like a sentence**: what is saved by source, how much text was read and what still needs it, and when each source last changed. The old JSON is behind `--json`.
- **`--help` opens with the two commands a beginner needs** instead of a list of fifteen.
- **Known failures are explained in plain words.** A message now says what you'll notice, why in words a person can picture, and what you can do, with the technical text kept last. The palette puts the first line in the notice — leading the row, so the chips cannot truncate it — and the whole explanation under **Last problem** in `?`. A failure the recogniser does not know is passed through untouched, because a guess is worse than the truth.
- **The palette opens with nothing collected.** It used to refuse and print the path of a database file, which tells a first-time reader nothing. It now opens on an empty list that says `Nothing here yet. Press ctrl+r to bring in your GitHub stars, X bookmarks and browser bookmarks.`, and `ctrl+r` works from there.

### Changed

- **Browser bookmarks can be read without giving your terminal Full Disk Access.** macOS grants that permission per *responsible app*, and a program run from a terminal inherits the terminal's. So the browser files are read on Bookmark Atlas's behalf by a small separately signed helper (`npm run build:helper`), which is responsible for itself. Until the helper exists and is allowed, the message says which app to grant — and a browser that cannot be read stays in the list with that message instead of silently vanishing.
- **The palette speaks plainly.** Every string a person reads was rewritten for someone who does not know how the software is built. A row now starts with what kind of thing it is — `▸ 1  GitHub  ml-explore  mlx — …` — instead of a bare date; the detail pane spells out `Browser bookmark · saved 18 June 2024 · from Brave` where it used to print `2024-06-18 · web_page · 0 photos · 0 videos`; the header reads `10 of 279`; and the filter chips, sort names, notices, pickers, help screen and insert confirmation all say what they mean. The unexplained `📷2 🎬1` badges left the list for words in the detail pane, and the two marks that remain are explained under `?`.
- The bottom bar shows three hints instead of six. `?` holds the rest.

### Fixed

- **A page bigger than the size limit was refused outright**, throwing away the article on every site that wraps a 40 KB body in 3 MB of scripts. The body is now read up to the limit and the text taken from that, because the text is at the top and the rest is footer and code that was never rendered.
- **Loopback addresses are no longer imported.** A bookmark to localhost points at a server that ran once, on this machine, for a few minutes: it can never be fetched again, so it can never carry content, and its only effect is a permanent failure in every sync.


- **X sync failed whenever the terminal did not hold Full Disk Access.** TweetXVault signs in by reading the browser's own cookie store, and macOS refuses that for a program run from a terminal — so the sync could not start, and the message blamed the browser for not being logged in. Bookmark Atlas now retries once against a copy the helper was allowed to make, and X updates with no permission granted to the terminal at all.
- **A failed refresh in the palette said only "X failed"**, leaving the next question — why? — to be answered by running the command by hand. The notice now carries the first line the CLI wrote to stderr, which is the actual reason.
- **A failed `collect x` printed a whole Python traceback.** TweetXVault is a Python program, so its failures arrive as a boxed stack of frames wrapped across dozens of lines, and that text became the error message. The last exception line is now extracted and shown on its own; an ordinary one-line error still reads exactly as the tool wrote it.

## [0.2.0] - 2026-10-05

Bookmark Atlas used to know what you saved. Now it knows what is *in* it.

Your browser bookmarks join your stars and posts as ordinary resources, read from the files
Chrome, Brave, Edge, Chromium, Vivaldi, Arc, Opera, Firefox and Safari already keep on disk —
no export, no extension, no account. Each one is then fetched and its text indexed, so search
reaches what is on the page and not only what it is called. A page that turns this machine away
is read from the Wayback Machine instead, and every bookmark comes away with the one picture
that stands for it.

### Highlights

- **Three readers cover every browser here.** Every Chromium browser writes the same `Bookmarks` file, so one reader handles Chrome, Brave, Edge, Chromium, Vivaldi, Arc, Opera and the Ego Browser at once. Safari and Firefox each needed their own — and Firefox turned out to be the cheapest of the three, because it already keeps its bookmarks in SQLite, which this project already uses.
- **A browser bookmark is not a second-class row.** It lands in the same three tables as a star or a post: an integration per browser profile, a resource per page, a save per bookmark. The folder, the save date, and the browser and profile it came from ride along in metadata. No new table, no new query path, no schema change. And the same page saved twice is one bookmark, because canonicalisation strips the tracking parameters that make two links look different.
- **A bookmark is now worth searching.** `enrich web-pages` fetches each page and indexes its text, so a query matches what a page *says* rather than what it is called. Batches walk the collection once instead of retrying the same failures forever. A page that refuses a plain HTTP client — a 403, a rate limit, a Cloudflare challenge — is read from the Wayback Machine instead: on a real collection that recovered 56 of 265 pages, including one that headless Chromium could not get past.
- **Every bookmark gets the one picture that stands for it.** A repository contributes the first real image in its README, skipping the badge row; a page contributes its `og:image`; an X post keeps its photos. The palette draws it under the preview, so a bookmark is recognisable before you read a word of it.
- **Your browser stays the source of truth.** Delete a bookmark and the next sync marks it removed. `prune` is what actually deletes, and it takes `--dry-run`.

### Added

- **A preview image for every kind of bookmark, not only X posts.** A repository contributes the first real image in its README — badges, shields and logos are skipped, because a row of build pills is the last thing worth showing — and a page contributes its `og:image`. Both are downloaded once, capped at 4 MB, and stored beside the database; the palette draws whichever one the bookmark has. An SVG is refused rather than stored, because a logo is not a preview and nothing here can draw one.
- `enrich web-pages --refresh` and `enrich github-readmes --refresh` ignore the stored ETag and read the body again. They exist for exactly the case above: a page read before preview images existed has an ETag, and a 304 would never reveal the image behind it.
- `sync browsers`, reading the Chromium family, Safari and Firefox, with `--browser` and `--profile` to narrow the run.
- `browsers`, which lists every source found and reports per-source read errors — the answer to "why is Safari empty?" without a stack trace.
- A **Browsers** filter in the palette: `tab` now cycles All → GitHub → X → Browsers.
- **A `ctrl+b` picker for choosing which browsers to import from**, plus `browsers --enable NAME,NAME|all|none` for the shell. The choice is stored in `config.json` beside the database, and switching a browser off hides its bookmarks from search and recall rather than only filtering the list — `tab` narrows what you see, but search and recall rank everything. The saves are marked removed rather than deleted, so switching a browser back on restores them, and `prune` stays the step that actually deletes.
- `bookmark-atlas browsers` reports, per browser, how many distinct pages it holds and how many of those exist in no other browser.
- **`enrich web-pages` indexes the text behind browser bookmarks.** A bookmark used to be a title and a URL, so search could only match what a page was called; now it reaches what is on the page. Batches are the point — each run walks the collection once, so `--limit 25` costs 25 fetches and the next run continues where that one stopped rather than retrying its failures. Re-runs are incremental on the ETag. The HTML is reduced to text by a small dependency-free extractor that drops `script`/`style`/comments, turns block boundaries into line breaks and decodes entities; a page that yields almost nothing (a JavaScript shell, a PDF, a login wall) is reported as `empty` rather than stored, so search is never told there is content where there is none.
- `status` now breaks down every fetch by kind and outcome — how many pages are `available`, `archived`, `empty` or `failed`, how many READMEs are `unchanged` — and reports `webPagesPending`: the pages still waiting for a first fetch.
- **`enrich web-pages` falls back to the Wayback Machine.** A block is usually aimed at the visitor, not the page, so a 403, a rate limit or a Cloudflare challenge is retried against the newest archived snapshot before it is called a failure. On a real collection that recovered 4 of 5 blocked pages, including one that headless Chromium could not get past. The capture records the snapshot URL as its source, so text always says where it came from, and the fetch state distinguishes `available` from `archived`.
- `ctrl+r` in the palette now syncs browsers as well, so a bookmark you add in your browser shows up without leaving pi. It runs last, because it is the cheapest step and the only one that can fail per source: a blocked Safari plist reports itself without stopping the rest.
- Browser bookmarks are indexed as `web_page` resources, so full-text search, `recall` and `related` reach them like anything else.
- Folders are recorded per save, next to the browser and profile the bookmark came from.

### Changed

- **Every development dependency is now at its latest release.** TypeScript 5.9 → 7.0, `@types/node` 24 → 26, and the pi packages 0.87 → 1.0.4. The source itself needed no changes: the only thing TypeScript 7 broke was an implicit source root, which is now pinned explicitly, and `@types/node` 26 matches the Node 26 that actually runs this project. The palette needed no port to pi 1.0 — it already guarded on `ctx.mode`, used `ctx.hasUI`, and passed `overlay: true` with a responsive width, which is what the 1.0 extension contract asks for.
- `sync browsers` is safe to re-run: a second pass updates rather than re-imports, and reports the two counts separately.
- Only `http` and `https` bookmarks are imported. `javascript:`, `chrome://` and `file://` entries are counted and skipped rather than stored as rows nothing can search or fetch.

### Fixed

- **`shift+↑`/`shift+↓`, and plain `←`/`→`, sent the cursor back to the first result.** Every key that was not a shortcut was passed to the search box and then treated as a new query, which re-filtered the list and reset the cursor — even though `←`/`→` and the shift arrows only move the caret inside the query and leave the results identical. The list is now re-filtered only when the query actually changed.
- **The preview image was drawn over the bottom border, and vanished when you pressed `ctrl+e`.** The image was allowed 12 rows while the overlay reserved 10 for it, and the terminal paints every row an image claims regardless of how many the layout kept — so the last two spilled past the frame. The two numbers are now one constant. The reading pane also no longer drops the image: it trades the list and its separator for text, and keeps the image's rows, so the overlay stays one height in both views.
- **A failed fetch no longer blocks a batch.** `enrich github-readmes --limit N` ordered its work by whether a fetch had ever succeeded, and a failure never records a success — so the same failures sat at the front of every batch and a limited run could never reach the rows behind them. Both enrichers now order by when a row was last *checked*, so batches make progress and failures are retried only after everything else has been tried.
- **Search returned resources that were no longer saved.** `searchResources` never filtered on an active save, while `recall` and the palette both did, so a repository you had unstarred — or a page whose browser you had switched off — stayed findable by search indefinitely. Search now excludes them, like everything else.
- **`http` and `https` for the same host were two resources.** The same link saved in two browsers rarely agrees on the scheme, and the `http://` side is almost always a stale address that redirects. `golem.de` was stored twice on a real collection.
- **Bookmarks from uninstalled browsers were imported.** Uninstalling a browser leaves its profile behind, and those leftovers were read as if the browser were still there — which is how Firefox's four stock `mozilla.org` bookmarks appear on a machine that has no Firefox. A browser is now only imported by default when its application is actually present, and an unknown browser is assumed installed rather than hidden on a guess.
- **The browser picker reported bookmark counts, which made it look like it did far more than it does.** Ego read `517` while contributing four pages, because four profiles held four copies of the same import. It now reports distinct pages and how many exist in no other browser, taken from the browser files rather than the database — a switched-off browser's saves are marked removed, so a database view reports nothing for exactly the browsers someone opens that list to decide about.
- `/bookmarks` now describes itself as searching GitHub stars, X posts, and browser bookmarks. It had said only stars and posts since the browser work landed.

### Notes

- **Safari needs Full Disk Access.** macOS protects `~/Library/Safari`, so the terminal running the sync has to be granted it in System Settings → Privacy & Security. Without it the sync reports the error for that one source and leaves every existing Safari bookmark untouched, rather than reading a blocked file as "you deleted everything".
- `--limit` imports a prefix of each source and deliberately skips deletion detection, because bookmarks that were not read are not bookmarks that went away.

## [0.1.1] - 2026-09-24

Installing Bookmark Atlas no longer drags the pi coding agent's dependency tree along with
it. Nothing about how the package runs changed — this release only corrects what npm installs
next to it.

### Highlights

- **A plain `npm install bookmark-atlas` went from 147 packages to 1.** npm installs `peerDependencies` automatically, and ours pointed at the pi packages, so a bare install pulled in `openai`, `google-auth-library`, `protobufjs`, `esbuild` and the rest of pi's tree. Marking them optional stops that. pi still supplies both to the palette at runtime, which is the only place they are used.

### Fixed

- `peerDependenciesMeta` marks `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` optional. The CLI imports neither, so a consumer who only wants the command now installs one package instead of 148. This matches what the most-downloaded pi package does.

## [0.1.0] - 2026-09-23

Bookmark Atlas turns your starred GitHub repositories and saved X bookmarks into a local,
searchable knowledge base for coding agents. This first release ships three read-only
interfaces over one SQLite file: a CLI, an MCP server over stdio, and a `/bookmarks` palette
inside pi. There is no account, no hosted API, no background service, and no runtime
dependency — Node's standard library and its built-in SQLite only.

### Highlights

- **Search the text, not just the titles.** Full-text search runs across titles, descriptions, topics, and the entire captured text of every README, post, and article you saved. A query for something you only ever read once still finds it.
- **Recall ranks your library against the task in front of you.** It reads the current project's manifests for dependency and language signals, combines four independent rankings with Reciprocal Rank Fusion rather than one flat score, and reports *why* each hit matched.
- **Three interfaces, one database.** A CLI for scripts, an MCP server for other harnesses, and a palette inside pi. All three read; nothing reaches your prompt unless you ask for it.
- **Your data stays yours.** One SQLite file in your per-user data directory. Not encrypted, never uploaded, and gitignored so it cannot follow the project into a commit.

### Added

- GitHub star sync with `sync github`: incremental, ETag-aware, and safe to re-run.
- README capture with `enrich github-readmes`, so search reaches the text behind a repository rather than its description alone.
- X bookmark import from Siftly captures and exports, X API v2 pages, and TweetXVault exports. An X article post is titled with the article's own title rather than its `t.co` link, and `enrich x-posts` repairs rows written before that rule existed.
- Full-text search with `search`, task-aware ranking with `recall` (including `--stage`, which derives the current stage from git), `related`, `get`, and `note`.
- An MCP server (`mcp`) exposing `search_bookmarks`, `suggest_for_task`, `get_bookmark`, and `related_bookmarks`. All four read, and captured text is always marked `untrusted_external_content`.
- A `/bookmarks` palette for pi, with topic, archived, and recency filters, a sort cycle, a reading pane, notes, multi-insert, and a related pivot.
- An agent skill that teaches a harness to run recall and search against the same database.
- A tag-driven release workflow: pushing `vX.Y.Z` checks the tag against `package.json`, publishes with provenance over OIDC trusted publishing, and opens this release from this file.
- A `zizmor` workflow auditing the workflows themselves.

### Changed

- **The database moved out of the working directory** into your per-user data directory (`~/Library/Application Support/bookmark-atlas` on macOS, `~/.local/share/bookmark-atlas` on Linux, `%LOCALAPPDATA%\bookmark-atlas` on Windows). It previously resolved against whatever directory the CLI was started from, which let the CLI and the palette disagree about which file was the database, and wrote a database inside `node_modules` when installed as a package. `BOOKMARK_ATLAS_DB` still overrides the full path.
- The README is a front door; the long-form reasoning lives in [docs/details.md](docs/details.md).

### Removed

- **Semantic search, and the on-device embedding stack behind it.** It was off by default and measured as no better than keyword ranking on this corpus, so keeping it meant carrying a schema, a compiled Swift helper, and two environment variables for a future model that does not exist yet. Keyword ranking and RRF are what score.

### Fixed

- **The published `bin` pointed at `src/cli.ts`, which Node refuses to run from inside `node_modules`.** Every global install would have received a `bookmark-atlas` command that crashed on first use, and the palette's note and refresh actions failed the same way. The package now ships compiled JavaScript in `dist/`, and CI refuses to publish a tarball without `dist/cli.js`.
- The palette tokenized queries with 33 fewer stop words than the CLI, so the same query could rank differently in the two. The lists are identical now, and a test fails if they drift apart again.
- `--help` no longer advertises a `use` command that was removed with usage tracking.
- `--help` prints the database path it will actually use, instead of a hardcoded string that had gone stale.

[0.2.0]: https://github.com/ditfetzt/bookmark-atlas/releases/tag/v0.2.0
[0.1.1]: https://github.com/ditfetzt/bookmark-atlas/releases/tag/v0.1.1
[0.1.0]: https://github.com/ditfetzt/bookmark-atlas/releases/tag/v0.1.0
