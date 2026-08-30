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
            if seenURLs contains tURL then
                set end of toClose to {winId, id of t}
            else
                set end of seenURLs to tURL
            end if
        end repeat
    end repeat

    set closedCount to 0
    repeat with rec in toClose
        try
            close (tab id (item 2 of rec) of window id (item 1 of rec))
            set closedCount to closedCount + 1
        end try
    end repeat
end tell

display dialog ((closedCount as string) & " duplicate tab(s) closed") with title "Chrome Tab Dedupe" buttons {"OK"} default button "OK"
