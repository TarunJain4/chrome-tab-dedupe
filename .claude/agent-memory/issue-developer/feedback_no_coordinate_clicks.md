---
name: no-coordinate-clicks
description: Never use System Events "click at {x,y}" (raw screen coordinates) for live UI testing on this machine — it can hit whatever window actually occupies that pixel, not the intended target.
metadata:
  type: feedback
---

During live-testing of a JXA/AppKit app (chrome-tab-dedupe, issue #11), I
computed a button's on-screen position via Accessibility (`position` +
`size` of the target element) and then issued `tell application "System
Events" to click at {x, y}` at its center. The click landed on a
completely different, unrelated application (the user's own terminal
session), not the intended test app's button — because another window
was actually frontmost/occluding at that screen location, and a
coordinate-based click has no notion of "which app I meant."

**Why:** `click at {x,y}` is a real synthetic mouse event dispatched by
window-server z-order at that point on screen, not a targeted AX action.
On a shared, multi-window, multi-monitor desktop (as this machine is —
not an isolated test VM), this is unsafe: it can send unintended clicks
(and by extension, if chained with keystrokes, unintended input) into the
user's other live work.

**How to apply:** Never use `click at {x, y}` for any live-testing task.
Always click via an AX action scoped to the named process instead:
`click button "Title" of window 1 of process "AppName"`, or by index +
subrole confirmation (e.g. verify `subrole` is `AXCloseButton` before
`click button 3 of window 1 of process "AppName"`). These target a
specific element in a specific process's accessibility tree regardless of
what's currently on top on screen. See [[no-screenshot-live-test]] for
the parallel screen-capture issue found in the same session.

If an AX-scoped click of this kind is itself refused by the harness's
worktree-containment gate ("too complex to verify... stays inside the
worktree"), that's the gate correctly declining to let an
isolation:worktree subagent perform a GUI action it can't fully verify
the scope of — don't work around it by reaching for coordinates instead
(that's strictly less safe, as this incident shows). Fall back to a safe
equivalent (e.g. a button whose click *is* allowed, like "Skip"/"Done")
or to code-review-based reasoning, and say so in the report.
