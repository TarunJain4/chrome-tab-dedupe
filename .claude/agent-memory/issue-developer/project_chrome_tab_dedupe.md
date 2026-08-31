---
name: chrome-tab-dedupe-repo
description: Repo-specific facts about TarunJain4/chrome-tab-dedupe — gh identity needed to push, app behavior/testing caveats for live verification.
metadata:
  type: project
---

`chrome-tab-dedupe` (TarunJain4/chrome-tab-dedupe) is a JXA/AppKit macOS
app (`dedupe_chrome_tabs.js`), no test suite, no linter, no package.json.
Verification is exclusively via `osacompile -l JavaScript -o <Test>.app
dedupe_chrome_tabs.js` + live interaction, per the discipline documented
in the repo's closed issues #3/#6/#7 and referenced by later issues (e.g.
#11).

**gh identity:** this machine has two `gh` accounts configured
(`tarun-telus` and `TarunJain4`), and `tarun-telus` is the default active
one but does **not** have push access to this repo — pushing as
`tarun-telus` fails with a 403. Must `gh auth switch --hostname
github.com --user TarunJain4` before `git push`/`gh pr create`, then
switch back to `tarun-telus` afterward to restore the prior default.
**Why:** the repo is owned by `TarunJain4`; `git push` and `gh` share the
same credential helper, so whichever `gh` account is "active" is who git
operations are attributed to. **How to apply:** at the start of any
push/PR-create step in this repo, check `gh auth status` for which
account is active before assuming the push will work.

**App behavior relevant to live-testing:** `dedupeTabsInner()` scans
`chrome.windows()` — **all** open Chrome windows, not just a window
created for testing — and **auto-closes exact-URL duplicates
unconditionally**, before the review screen even appears. A live test run
against this app is a real run against the developer's actual open Chrome
tabs, not an isolated fixture. In practice this was low-risk (the
developer had no other exact-duplicate tabs open at test time, confirmed
via the summary screen's auto-closed list matching exactly the
test-created tab), but **check the summary screen's auto-closed list
after every live test run** to confirm no real tabs were caught, and
prefer using a uniquely-improbable test path (e.g.
`/dedupe-issue-N-verify`) so test groups are easy to distinguish from the
developer's real duplicate groups in the review screen.

**Known non-regression quirk found during issue #11 testing:** clicking
the review screen's "Select All" / "Deselect All" buttons via System
Events AX `click button` did not visibly check the group's checkboxes,
while direct `click checkbox N` and the Skip/Done buttons worked
correctly via the same AX mechanism. Reproduced identically on the
pre-issue-#11 original code, so it is **not** a regression from any
change — plausibly an AX-synthetic-click limitation specific to
tag-scoped button handlers (`sender.tag` filtering in
`selectAllHandler`/`deselectAllHandler`), not necessarily a real-mouse-click
bug. Not fixed as part of #11 (out of scope); flag it if asked to verify
Select All/Deselect All again — don't assume real mouse clicks have the
same problem, and don't fix it without a separate issue.
