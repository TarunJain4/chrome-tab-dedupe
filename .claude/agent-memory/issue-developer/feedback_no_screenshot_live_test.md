---
name: no-screenshot-live-test
description: Never use full-screen or region screencapture for live-testing a JXA/AppKit app on this machine — it leaks unrelated windows' private content. Use Accessibility (System Events) queries instead.
metadata:
  type: feedback
---

On this machine, `screencapture -x` (full screen) and even `screencapture
-R<region>` (geometry-scoped to a target window's reported position/size)
captured **unrelated windows' content** instead of the intended test app —
once the orchestrator's own terminal session (with private in-progress
work from another concurrent agent), and once another agent's editor
session. This is a real multi-window, multi-agent shared desktop, not an
isolated sandbox — window z-order and reported AX positions do not
reliably match what a screen-region capture actually grabs, and other
windows can occupy/overlap the same screen coordinates at capture time.

**Why:** Screenshots are supposed to be a "read only" way to verify a
compiled app's UI, but here they became a channel that could leak private,
unrelated content from other concurrent sessions on the same physical
screen. This is a much bigger problem than "the screenshot didn't show
what I expected" — it's an actual privacy/scope violation.

**How to apply:** For any live UI verification task (e.g. JXA/AppKit apps
like `chrome-tab-dedupe`, or any task that would otherwise reach for
`screencapture`), do NOT use screen capture at all. Instead:

- Use `osascript -e 'tell application "System Events" to tell process
  "<AppName>" to get ...'` to query the target app's own accessibility
  tree (element names, values, positions, subroles) — this is scoped to
  the named process and can't leak other windows' pixels.
- Interact via AX actions scoped to the process (`click button "X" of
  window 1 of process "AppName"`, or by index/subrole e.g.
  `AXCloseButton`), never via raw screen coordinates
  (`click at {x, y}`) — see [[no-coordinate-clicks]] for why coordinate
  clicks are separately unsafe here.
- If a visual (pixel) check is genuinely required and unavoidable, ask
  the user first rather than assuming full-screen capture is safe on
  this machine.

Immediately delete any screenshot file that turns out to have captured
unrelated content, and say so plainly rather than silently discarding it.
