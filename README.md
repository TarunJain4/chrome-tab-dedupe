# Chrome Tab Dedupe

A native macOS app that finds and closes duplicate Chrome tabs — no browser
extension required. Built because a corporate Chrome policy blocked all
tab-management extensions, but the underlying problem (hundreds of duplicate
tabs, high RAM usage) still needed solving.

It's a real double-clickable, pinnable `.app`, not a script you have to run
from a terminal.

![platform](https://img.shields.io/badge/platform-macOS-lightgrey)
![license](https://img.shields.io/badge/license-MIT-green)

## Why this exists

Chrome exposes a scriptable AppleScript/JavaScript-for-Automation dictionary
on macOS. That's OS-level automation, not a browser extension — so an admin
policy that blocks extensions has no effect on it. This app uses that
dictionary directly to enumerate windows/tabs, detect duplicates, and close
them, entirely through Apple's own scripting bridge. No extension, no
third-party dependency, nothing to install beyond the app itself.

## What it does

1. **Indexes** every open tab across every Chrome window.
2. **Auto-closes exact duplicates** — tabs with the byte-identical URL. Safe,
   unambiguous, no confirmation needed.
3. **Reviews near-duplicates** — tabs on the same page but with a different
   link (tracking params, comment anchors, `?issueKey=` noise, etc.). These
   are shown in a checklist, grouped by page, so you decide what to close
   instead of risking a false merge (e.g. two different Google searches that
   happen to share a path). Tabs on the same site with an identical title
   but different pages — they look the same in the tab strip, like the iOS
   and Android releases pages of one Firebase project — are listed in their
   own groups. A shared title is a weaker signal than a shared URL, so
   these are only ever offered for review.
4. **Summarizes** what got closed, and how many tabs it could not read or
   left alone because they changed mid-run.

The whole flow lives in one window with a visible progress bar — not a
sequence of disconnected system dialogs.

## Install

Requires macOS. No dependencies, no package manager, no build step beyond
`osacompile` (ships with macOS).

```bash
git clone https://github.com/TarunJain4/chrome-tab-dedupe.git
cd chrome-tab-dedupe
mkdir -p ~/Applications
osacompile -l JavaScript -s -o ~/Applications/"Chrome Tab Dedupe.app" dedupe_chrome_tabs.js
```

The `-s` flag compiles it as a **stay-open** applet — it doesn't quit after
each run, so you can pin it to the Dock and click it whenever you want a
fresh scan.

The first launch will prompt for **Automation** permission to control Google
Chrome (System Settings → Privacy & Security → Automation). This is a
standard, per-app, user-granted macOS permission — the app can't do anything
outside of what that dialog explicitly allows.

### Updating

A stay-open app keeps running the code it was launched with, and clicking
its Dock icon only reopens that old process. To pick up a new build, quit the
app (app menu → Quit), delete the old bundle, and run the `osacompile`
command again. Compiling over an existing bundle ignores `-s`.

```bash
rm -rf ~/Applications/"Chrome Tab Dedupe.app"
osacompile -l JavaScript -s -o ~/Applications/"Chrome Tab Dedupe.app" dedupe_chrome_tabs.js
```

The Automation prompt appears again, because the rebuilt app is a new
ad-hoc-signed binary.

## Usage

- Double-click the app, drag it to the Dock, or launch it via Spotlight.
- Watch the progress bar (Indexing → Comparing → Closing).
- If any near-duplicates are found, review the checklist — use **Select
  All** / **Deselect All** per group, or check individual tabs — then click
  **Close Selected** (or **Skip** to close nothing).
- The review list fills the window, so widen it to read long URLs.
- Close the window (red button) or click **Done** to stop; the app stays
  running, idle. Closing mid-scan stops the scan.
- Click the Dock icon again anytime for another pass. While a pass is on
  screen — scanning, reviewing, or minimized — it only brings that window
  forward, so your checkbox selections are never thrown away.

## How it works

Written in JavaScript for Automation (JXA), scripting Cocoa/AppKit directly
via `ObjC.import('Cocoa')` — real native UI (`NSWindow`, `NSScrollView`,
checkboxes, a progress bar), not AppleScript's plain `display dialog`/
`choose from list`, which can't do sections, checkboxes, or per-section
bulk actions.

- Tabs are read via one atomic `tab.properties()` AppleEvent per tab
  (url + title + id together), not three separate property reads — fewer
  round-trips, and immune to a tab changing mid-scan between reads.
- Exact-duplicate detection uses a `Set`; near-duplicate grouping uses a
  `Map` keyed by the URL with its query string and fragment stripped.
- Windows and tabs are listed once as stable Chrome-assigned IDs and read
  and closed by ID, never by list index. A scan of a thousand tabs takes tens
  of seconds, and a list position taken early points at a different tab once
  one is closed — the scan would skip tabs or read one twice, and a tab read
  twice looks like an exact duplicate of itself.
- Just before closing a tab, its current URL is compared with the URL it was
  indexed with. A tab you navigated elsewhere during the scan, or while the
  review list was open, is left alone and counted in the summary.
- The window is a "stay-open" applet (`osacompile -s`) with `run`/`reopen`
  handlers, so it behaves like a normal pinned Dock app instead of quitting
  after each use.
- Nothing blocks waiting for you. Scanning and closing run in short slices on
  a run-loop timer, and the review and summary screens are shown and left,
  with the buttons driving the next step. A handler parked in a modal loop
  can't service the Dock's next `reopen`, so a window minimized during that
  loop could never be brought back.

## Development journey

This started as a same-day proof of concept and went through several real
hardening passes — see the [commit history](../../commits/main) for the
full story, and [closed issues](../../issues?q=is%3Aissue+is%3Aclosed) for
the specific bugs found and fixed along the way:

1. **POC** — exact-URL-match duplicate detection, compiled AppleScript app.
2. **Real usage gap found** — exact matching caught almost nothing on a real
   406-tab session (0 exact duplicates, but 28 near-duplicate groups). Added
   a review step for tabs that share a page but differ by tracking params.
3. **AppleScript-specific bugs found via live testing** — case-insensitive
   string comparison by default, `repeat...in` loop variables being live
   references that silently fail identity comparisons, and `progress`
   properties getting misdirected to Chrome when set inside the wrong
   `tell` block.
4. **UX rewrite** — AppleScript's `choose from list` can't do checkboxes,
   sections, or per-section bulk actions, so the whole UI layer was rewritten
   in JXA driving real AppKit controls.
5. **Hardening pass** — a staff-engineer-style review for correctness,
   clean/DRY, security, and performance, plus more live-testing catches: a
   native-close-button modal hang, a `NSButton.state` type-coercion bug that
   silently broke tab selection, and a batched-fetch approach that traded a
   real correctness risk for speed before landing on an atomic per-tab fetch
   instead.
6. **Event-driven rewrite** — the modal loops themselves were the flakiness:
   a minimized window during a modal session left a pinned app that ignored
   Dock clicks until force-quit. Replaced with a timer-stepped, non-blocking
   flow. Also fixed `NSButton.tag` reading back as a string, which had kept
   **Select All** / **Deselect All** from ever matching a row, and made the
   scan immune to tabs opening, closing, moving, or navigating mid-run. The
   review list now resizes with the window, and scrolls at about half the
   CPU after dropping a JS `isFlipped` override for a natively flipped
   container.

## License

MIT — see [LICENSE](LICENSE).
