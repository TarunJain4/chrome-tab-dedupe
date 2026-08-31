# Memory Index

- [No screenshot live-testing](feedback_no_screenshot_live_test.md) — screencapture leaks unrelated windows on this shared desktop; use AX/System Events queries instead
- [No coordinate clicks](feedback_no_coordinate_clicks.md) — `click at {x,y}` can hit the wrong app entirely; always click via AX action scoped to a named process
- [chrome-tab-dedupe repo notes](project_chrome_tab_dedupe.md) — gh identity must be TarunJain4 to push; app scans/auto-closes across ALL Chrome windows during live tests; known non-regression Select-All AX-click quirk
