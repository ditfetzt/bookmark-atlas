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

## Left

### Errors — the headline of 0.3.0

The shape, every time: what you'll notice, why in words a person can picture, what
you can do, and the raw text one level down (behind `?`).

| Cause | Message |
| --- | --- |
| TweetXVault's database is damaged | `X bookmarks couldn't be updated. The X archiver (TweetXVault) has a damaged database, so it stops before handing anything over. Bookmark Atlas can't repair it from here. Nothing is lost — your GitHub, README and browser updates worked.` |
| TweetXVault not installed | `X bookmarks need a separate tool called TweetXVault, and it isn't installed. Everything else updated.` |
| No GitHub sign-in | `GitHub needs you to sign in once. Run "gh auth login" in a terminal, then try again.` |
| No internet | `No internet connection, so nothing was fetched. Nothing was lost — try again when you're online.` |
| macOS blocking Safari | `macOS is blocking access to Safari's bookmarks. Open System Settings → Privacy & Security → Full Disk Access and switch on the app you run pi in.` |
| Anything unrecognised | `<Step> didn't work, and Bookmark Atlas doesn't recognise the reason. Press ? to see the details.` |

Plus: the help screen gains a **Last problem** section holding the full explanation,
with the technical text under it in dim small print.

### CLI

- `--help` gets a first-run section: one command to start, in sentences.
- Error messages use the same four-part shape, on one or two lines.
- `status` prints a readable summary by default; the JSON moves behind `--json`.
- `bookmark-atlas setup` (new): finds the browsers, imports everything, reads the
  pages, fetches the pictures, one plain line per step with a count.
