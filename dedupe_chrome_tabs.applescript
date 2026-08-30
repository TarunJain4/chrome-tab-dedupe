on stripQueryAndFragment(u)
    set qPos to offset of "?" in u
    set hPos to offset of "#" in u
    set cutPos to 0
    if qPos > 0 then set cutPos to qPos
    if hPos > 0 and (cutPos = 0 or hPos < cutPos) then set cutPos to hPos
    if cutPos > 0 then
        return text 1 thru (cutPos - 1) of u
    else
        return u
    end if
end stripQueryAndFragment

on dedupeTabs()
if application "Google Chrome" is not running then
    display notification "Google Chrome is not running" with title "Chrome Tab Dedupe"
    return
end if

set seenExact to {}
set autoClose to {}
set candidates to {}

-- Visible progress: this can take a while on a large tab count, and with
-- no feedback the app looks hung/broken. Shows a native progress window.
-- Tracked per-window (one cheap "count of every window" call) rather than
-- per-tab, to avoid a second full tab-by-tab traversal just to size the bar.
tell application "Google Chrome"
    set winCount to count of (every window)
end tell
set progress total steps to winCount
set progress completed steps to 0
set progress description to "Chrome Tab Dedupe"
set progress additional description to "Scanning " & winCount & " window(s)…"

considering case
    tell application "Google Chrome"
        repeat with w in (every window)
            set winId to id of w
            repeat with t in (every tab of w)
                set tURL to URL of t
                set tName to name of t
                if seenExact contains tURL then
                    set end of autoClose to {winId, id of t, tName, tURL}
                else
                    set end of seenExact to tURL
                    set normKey to my stripQueryAndFragment(tURL)
                    set end of candidates to {winId, id of t, tName, tURL, normKey}
                end if
            end repeat
            tell me to set progress completed steps to (progress completed steps) + 1
        end repeat
    end tell
end considering

-- Pass 1: auto-close exact URL duplicates (unambiguous, no review needed).
set progress additional description to "Closing " & (count of autoClose) & " exact duplicate(s)…"
set autoClosedList to {}
tell application "Google Chrome"
    repeat with rec in autoClose
        try
            close (tab id (item 2 of rec) of window id (item 1 of rec))
            set end of autoClosedList to ((item 3 of rec) & " — " & (item 4 of rec))
        end try
    end repeat
end tell

-- Done with the scan/close phase — clear progress before any modal dialogs.
set progress total steps to 0

-- Pass 2: group survivors by URL with query/fragment stripped. Groups of 2+
-- share a page but differ by tracking params, comment anchors, etc. — these
-- are ambiguous (could be genuine duplicates, or e.g. distinct Google
-- searches sharing a path), so they go to the user for review instead of
-- being closed automatically.
set groupKeys to {}
set groupCounts to {}
considering case
    repeat with c in candidates
        set k to item 5 of c
        set foundIdx to 0
        repeat with i from 1 to count of groupKeys
            if item i of groupKeys is k then
                set foundIdx to i
                exit repeat
            end if
        end repeat
        if foundIdx > 0 then
            set item foundIdx of groupCounts to (item foundIdx of groupCounts) + 1
        else
            set end of groupKeys to k
            set end of groupCounts to 1
        end if
    end repeat
end considering

set dupKeys to {}
repeat with i from 1 to count of groupKeys
    if (item i of groupCounts) > 1 then set end of dupKeys to (item i of groupKeys)
end repeat

set userClosedList to {}
set failedCloseCount to 0
if (count of dupKeys) > 0 then
    set reviewRows to {}
    set reviewLookup to {}
    considering case
        repeat with kRaw in dupKeys
            set k to contents of kRaw
            set end of reviewRows to ("── " & k & " ──  (section label — selecting this does nothing)")
            set end of reviewLookup to {0, 0}
            repeat with cRaw in candidates
                set c to contents of cRaw
                if (item 5 of c) is k then
                    set end of reviewRows to ((item 3 of c) & "  —  " & (item 4 of c))
                    set end of reviewLookup to {item 1 of c, item 2 of c}
                end if
            end repeat
        end repeat
    end considering

    set userChoice to choose from list reviewRows with title "Chrome Tab Dedupe" with prompt "These tabs share a page but have different links (tracking params, comment anchors, etc). Select any you'd like to close — nothing is pre-selected. (Lines starting with ── are section labels, not tabs.)" with multiple selections allowed and empty selection allowed

    if userChoice is not false then
        considering case
            repeat with chosenRaw in userChoice
                set chosenRow to contents of chosenRaw
                repeat with i from 1 to count of reviewRows
                    if (item i of reviewRows) is chosenRow then
                        set lk to item i of reviewLookup
                        if (item 1 of lk) is not 0 then
                            try
                                tell application "Google Chrome" to close (tab id (item 2 of lk) of window id (item 1 of lk))
                                set end of userClosedList to chosenRow
                            on error
                                set failedCloseCount to failedCloseCount + 1
                            end try
                        end if
                        exit repeat
                    end if
                end repeat
            end repeat
        end considering
    end if
end if

-- Summary
set maxLines to 15
set totalClosed to (count of autoClosedList) + (count of userClosedList)
set summary to (totalClosed as string) & " duplicate tab(s) closed"
if (count of autoClosedList) > 0 then
    set summary to summary & linefeed & linefeed & "Exact duplicates (auto-closed):" & linefeed
    set shownCount to count of autoClosedList
    if shownCount > maxLines then set shownCount to maxLines
    repeat with i from 1 to shownCount
        set summary to summary & "• " & (item i of autoClosedList) & linefeed
    end repeat
    if (count of autoClosedList) > maxLines then
        set summary to summary & "…and " & ((count of autoClosedList) - maxLines) & " more" & linefeed
    end if
end if
if (count of userClosedList) > 0 then
    set summary to summary & linefeed & "You selected:" & linefeed
    repeat with row in userClosedList
        set summary to summary & "• " & row & linefeed
    end repeat
end if
if failedCloseCount > 0 then
    set summary to summary & linefeed & (failedCloseCount as string) & " selected tab(s) could not be closed — they were likely already closed or moved while the picker was open."
end if

display dialog summary with title "Chrome Tab Dedupe" buttons {"OK"} default button "OK"
end dedupeTabs

-- "Stay open" applet (compiled with `osacompile -s`): the app doesn't quit
-- after a run, so it can be pinned to the Dock and re-triggered by clicking
-- its icon again (macOS sends `reopen`, not another `run`, to an
-- already-running app with no windows).
on run
    dedupeTabs()
end run

on reopen
    dedupeTabs()
end reopen
