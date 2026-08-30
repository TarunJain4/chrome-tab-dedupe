if application "Google Chrome" is not running then
    display notification "Google Chrome is not running" with title "Chrome Tab Dedupe"
    return
end if

tell application "Google Chrome"
    set seenURLs to {}
    set toClose to {}

    repeat with w in (every window)
        set winId to id of w
        repeat with t in (every tab of w)
            set tURL to URL of t
            set tName to name of t
            if seenURLs contains tURL then
                set end of toClose to {winId, id of t, tName, tURL}
            else
                set end of seenURLs to tURL
            end if
        end repeat
    end repeat

    set closedCount to 0
    set closedList to {}
    repeat with rec in toClose
        try
            close (tab id (item 2 of rec) of window id (item 1 of rec))
            set closedCount to closedCount + 1
            set end of closedList to ((item 3 of rec) & " — " & (item 4 of rec))
        end try
    end repeat
end tell

set maxLines to 15
set summary to (closedCount as string) & " duplicate tab(s) closed"
if closedCount > 0 then
    set summary to summary & ":" & linefeed
    set shownCount to closedCount
    if shownCount > maxLines then set shownCount to maxLines
    repeat with i from 1 to shownCount
        set summary to summary & "• " & (item i of closedList) & linefeed
    end repeat
    if closedCount > maxLines then
        set summary to summary & "…and " & (closedCount - maxLines) & " more"
    end if
end if

display dialog summary with title "Chrome Tab Dedupe" buttons {"OK"} default button "OK"
