# Wording

The plain-language pass for 0.3.0: what landed, and what is left.

The rule: if a sentence only makes sense to someone who knows how the software is
built, it is wrong. Technical detail is allowed one level down — behind `?`, or in
`--verbose` — never in the thing a beginner reads first.

## Landed in the palette

Your five decisions, applied:

1. **No more unexplained emoji in the list.** `📷2 🎬1` are gone; the detail pane
   spells them out (`2 photos`). Only `📝` (a note) and `●` (picked) remain, and both
   are explained under `?`.
2. **The date column became the source.** A row reads
   `▸ 1  GitHub  ml-explore  mlx — local-first ML on Apple silicon` instead of
   starting with a bare date. The date moved to the detail pane.
3. **The detail pane names the browser:** `Browser bookmark · saved 18 June 2024 ·
   from Brave`. It only says this for browser bookmarks — `from GitHub` next to
   `GitHub repo` was noise.
4. **The header reads `10 of 279`.**
5. **The bottom bar shows three hints**, and `?` holds the rest.

Also done: the search placeholder, the filter chips (`Everything`, `Hide archived`,
`This week`), the sort names (`Best match`, `Newest first`, `A to Z`), every notice
(`Note saved.`, `Done — 3 new stars, 2 new posts…`), both pickers, the help screen,
and the insert confirmation (`Added "…" to your message`).

**The palette now opens with nothing collected.** It used to refuse and print a file
path. It now says `Nothing here yet. Press ctrl+r to bring in your GitHub stars, X
bookmarks and browser bookmarks.` — and ctrl+r works from there.

**Known failures are explained in plain words.** `src/explain.ts` maps the ones it
recognises to what you'll notice, why, and what you can do, with the raw text last;
an unrecognised failure is passed through untouched rather than guessed at. The palette
shows the first line in the notice, leading the row so the chips cannot truncate it, and
the whole explanation under **Last problem** in `?`.

| Cause | What it says now |
| --- | --- |
| TweetXVault's database is damaged | `X bookmarks couldn't be updated` / “The X archiver has a damaged database…” / “Nothing is lost — your GitHub, README and browser updates worked.” |
| X login not readable | `X bookmarks couldn't be updated` / “signs in to X by reading the login your browser already has…” / “check Bookmark Atlas Helper in Full Disk Access” |
| TweetXVault not installed | `X bookmarks need a separate tool` / “install it with uv tool install tweetxvault” |
| No GitHub sign-in | `GitHub needs you to sign in` / “run gh auth login” |
| No internet | `Nothing could be fetched` / “nothing was lost — try again when you're online” |
| macOS blocking a browser | `macOS is blocking access to a browser's bookmarks` / “allow Bookmark Atlas Helper in Full Disk Access” |

**The CLI says the same things.** `--help` opens with the two commands a beginner
needs. `bookmark-atlas setup` runs the four that make a first run work, one line per
step, and a step that fails does not stop the rest. `status` reads like a sentence —
counts by source, how much text was read, and when each source last changed — with the
old JSON behind `--json` for anything scripted.

## Left

**Background sync exists and is off by default.** `atlas schedule on` installs a
LaunchAgent that runs `sync all` every hour; `off` removes it, `status` says which.
The job carries its own `PATH`, because launchd hands a job almost no environment and
a Homebrew `gh` would otherwise be missing — which is exactly how the first scheduled
run failed, with a TypeError instead of a sentence.

Whatever runs on its own stays something a user switches on: an hourly sync, a menu-bar
window. The engine stays local and open.

**Remaining:**

- the palette reaches `sync` and `enrich`, but not `unreadable`, `schedule` or
  `prune --browsers` — the gap between what the engine can do and what can be done
  without a terminal;
- `prune --browsers` reports dead links and leaves the browser alone: rewriting a
  Chromium bookmarks file leaves its top-level `checksum` stale;
- the standalone app in `docs/app-plan.md`, which needs nothing from the two above.
