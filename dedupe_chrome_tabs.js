ObjC.import('Cocoa')

// Module-level state read/written by click handlers, the window delegate,
// and the step timer. A single mutable object rather than scattered
// globals, since ObjC.registerSubclass implementations are defined once at
// load time and closures over it need one stable reference.
//
// Nothing here may block the main thread while it waits for the user: a
// run/reopen handler that sits in a modal loop cannot service the Dock's
// next reopen, so a window minimized or hidden during that loop could never
// be brought back and the app had to be force-quit. Every screen is
// instead shown and left, and the click handlers drive the next one.
var appState = {
    win: null,
    phase: 'idle',      // 'idle' | 'scanning' | 'review' | 'summary' — reopen() only starts a run from 'idle'
    run: null,          // the run in flight: Chrome handle, candidate lists, closed labels, failure counts
    ui: null,           // {label, bar} of the scanning screen currently shown
    timer: null,        // NSTimer driving the current phase's steps
    stepper: null,      // step function the timer calls until it returns false
    onStepsDone: null,  // called once when stepper finishes
    reviewRows: []      // flat list of {checkbox, winId, tabId, url, label, groupIndex} for the active review screen
}

// Shared factory for the small stateless click handlers below — each one
// just mutates appState and/or advances to the next screen.
function registerClickHandler(className, impl) {
    ObjC.registerSubclass({
        name: className,
        methods: { 'clicked:': { types: ['void', ['id']], implementation: impl } }
    })
    return $[className].alloc.init
}

// NSButton.tag reads back from JXA as a string, so it needs the same Number()
// coercion as NSButton.state; a strict === against the numeric group index
// never matches.
var selectAllHandler = registerClickHandler('DedupeSelectAllHandler', function (sender) {
    var rows = appState.reviewRows.filter(function (r) { return r.groupIndex === Number(sender.tag) })
    for (var i = 0; i < rows.length; i++) rows[i].checkbox.state = 1
})

var deselectAllHandler = registerClickHandler('DedupeDeselectAllHandler', function (sender) {
    var rows = appState.reviewRows.filter(function (r) { return r.groupIndex === Number(sender.tag) })
    for (var i = 0; i < rows.length; i++) rows[i].checkbox.state = 0
})

var closeSelectedHandler = registerClickHandler('DedupeCloseSelectedHandler', function () {
    closeSelectedTabs()
})

var skipHandler = registerClickHandler('DedupeSkipHandler', function () {
    showSummary()
})

var doneHandler = registerClickHandler('DedupeDoneHandler', function () {
    endRun()
    appState.win.orderOut(appState.win)
})

// The window is created with releasedWhenClosed = false, so closing it
// (titlebar button, Cmd-W) only hides it and the next run reuses the same
// window object. Closing also ends whatever the window was doing: the step
// timer stops so a scan can't keep running with nothing on screen, and the
// phase returns to idle so the next reopen() starts a fresh run.
ObjC.registerSubclass({
    name: 'DedupeWindowDelegate',
    methods: {
        'windowShouldClose:': {
            types: ['BOOL', ['id']],
            implementation: function () {
                endRun()
                return true
            }
        }
    }
})
var windowDelegate = $.DedupeWindowDelegate.alloc.init

ObjC.registerSubclass({
    name: 'DedupeTickTarget',
    methods: { 'tick:': { types: ['void', ['id']], implementation: function () { onTick() } } }
})
var tickTarget = $.DedupeTickTarget.alloc.init

function stripQueryAndFragment(url) {
    var idx = url.search(/[?#]/)
    return idx === -1 ? url : url.substring(0, idx)
}

// Lowercased host of a URL, or "" for a URL with no authority such as about:blank.
function hostOf(url) {
    var m = url.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#]*)/i)
    return m ? m[1].toLowerCase() : ""
}

// ---------- Stepped work ----------
// Chrome AppleEvents are synchronous, so a scan over hundreds of tabs would
// freeze the window — no repaint, no close, no quit — for its whole length.
// Each phase is instead a step function that a run-loop timer calls in
// slices of a few milliseconds, returning to the event loop in between.

var STEP_SLICE_MS = 40

function stopSteps() {
    if (appState.timer) appState.timer.invalidate
    appState.timer = null
    appState.stepper = null
    appState.onStepsDone = null
}

// Calls step() until it returns false, then onDone() once. Replaces any
// phase already running. Added in the common run-loop modes so the scan
// keeps going while the user drags or resizes the window.
function beginSteps(step, onDone) {
    stopSteps()
    appState.stepper = step
    appState.onStepsDone = onDone
    var timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.005, tickTarget, 'tick:', null, true)
    $.NSRunLoop.mainRunLoop.addTimerForMode(timer, $.NSRunLoopCommonModes)
    appState.timer = timer
}

function onTick() {
    var step = appState.stepper
    if (!step) return
    try {
        var deadline = Date.now() + STEP_SLICE_MS
        var more = true
        while (more && Date.now() < deadline) more = step()
        if (more) return
        var onDone = appState.onStepsDone
        stopSteps() // before onDone, which usually starts the next phase
        onDone()
    } catch (err) {
        failRun(err)
    }
}

// Walks items one per step, calling work(item) on each and refreshing the
// scanning screen every 15 items.
function runPhase(items, labelFor, work, onDone) {
    var i = 0
    beginSteps(function () {
        if (i >= items.length) return false
        work(items[i++])
        if (i % 15 === 0 || i === items.length) updateScanning(appState.ui, labelFor(i, items.length), i / items.length)
        return i < items.length
    }, onDone)
}

// Ends whatever the window was doing and returns to idle.
function endRun() {
    stopSteps()
    appState.phase = 'idle'
}

// Anything thrown from a timer tick is swallowed by the JS bridge, so the
// error is shown in the window instead of leaving it stuck on a progress bar.
function failRun(err) {
    stopSteps()
    showSummaryState(appState.win, ["Chrome Tab Dedupe hit an error:", "", String(err)])
}

// Builds a "…and N more" capped list of label lines, shared by every
// summary section so the truncation behavior can't drift between them.
function formatLabelList(labels, maxLines) {
    var lines = []
    var shown = Math.min(labels.length, maxLines)
    for (var i = 0; i < shown; i++) lines.push("• " + labels[i])
    if (labels.length > maxLines) lines.push("…and " + (labels.length - maxLines) + " more")
    return lines
}

// Shared builder for the plain (non-editable, non-bezeled, transparent)
// static-text labels used across all three states.
function makeLabel(frame, text, opts) {
    opts = opts || {}
    var label = $.NSTextField.alloc.initWithFrame(frame)
    label.stringValue = text
    label.editable = false
    label.bezeled = false
    label.drawsBackground = false
    label.font = opts.bold ? $.NSFont.boldSystemFontOfSize(opts.size || 13) : $.NSFont.systemFontOfSize(opts.size || 13)
    if (opts.alignment) label.alignment = opts.alignment
    if (opts.truncatesMiddle) label.lineBreakMode = $.NSLineBreakByTruncatingMiddle
    if (opts.autoresizingMask) label.autoresizingMask = opts.autoresizingMask
    return label
}

function makeButton(frame, title, target, action, tag) {
    var btn = $.NSButton.alloc.initWithFrame(frame)
    btn.title = title
    btn.bezelStyle = $.NSBezelStyleRounded
    btn.target = target
    btn.action = action
    if (tag !== undefined) btn.tag = tag
    return btn
}

function getOrCreateWindow() {
    if (appState.win) return appState.win
    var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
        $.NSMakeRect(200, 200, 620, 480),
        $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskResizable | $.NSWindowStyleMaskMiniaturizable,
        $.NSBackingStoreBuffered,
        false
    )
    win.releasedWhenClosed = false
    win.title = "Chrome Tab Dedupe"
    win.minSize = $.NSMakeSize(460, 320)
    win.center
    win.delegate = windowDelegate
    appState.win = win
    return win
}

// makeKeyAndOrderFront alone leaves a minimized window in the Dock, so a
// Dock click on a minimized app would appear to do nothing.
function bringToFront(win) {
    if (win.miniaturized) win.deminiaturize(win)
    win.makeKeyAndOrderFront(win)
    $.NSApp.activateIgnoringOtherApps(true)
}

function clearContentView(win) {
    var subviews = win.contentView.subviews
    var toRemove = []
    for (var i = 0; i < subviews.count; i++) toRemove.push(subviews.objectAtIndex(i))
    for (var i = 0; i < toRemove.length; i++) toRemove[i].removeFromSuperview
}

// Anchors a bottom-right control (e.g. a footer button) so it tracks the
// window's right and bottom edges instead of staying fixed to the corner
// where it was originally created.
var ANCHOR_BOTTOM_RIGHT = $.NSViewMinXMargin | $.NSViewMaxYMargin

// ---------- Scanning state ----------

function showScanningState(win, initialText) {
    appState.phase = 'scanning'
    clearContentView(win)
    var cv = win.contentView
    var bw = cv.frame.size.width
    var bh = cv.frame.size.height
    var vCenterMask = $.NSViewMinYMargin | $.NSViewMaxYMargin

    var label = makeLabel($.NSMakeRect(20, bh / 2 + 6, bw - 40, 24), initialText, {
        alignment: $.NSTextAlignmentCenter,
        autoresizingMask: $.NSViewWidthSizable | vCenterMask
    })
    cv.addSubview(label)

    var bar = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(60, bh / 2 - 24, bw - 120, 20))
    bar.style = $.NSProgressIndicatorStyleBar
    bar.indeterminate = false
    bar.minValue = 0
    bar.maxValue = 1
    bar.doubleValue = 0
    bar.autoresizingMask = $.NSViewWidthSizable | vCenterMask
    cv.addSubview(bar)

    appState.ui = { label: label, bar: bar }
}

function updateScanning(ui, text, fraction) {
    ui.label.stringValue = text
    ui.bar.doubleValue = fraction
}

// ---------- Review state ----------
// groups: array of { key: string, rows: [{winId, tabId, url, label}] }
// Returns once the screen is up; Close Selected / Skip drive what happens next.
//
// The rows live in a flipped container (top-left origin), so the list opens
// at the top and stays there as the window is resized, and every row
// stretches or anchors to the right edge so the list fills the window. The
// container is an NSTableRowView because it is flipped natively and draws
// nothing. A subclass overriding isFlipped in JS does the same job, but
// AppKit calls it throughout every layout and scroll pass, which roughly
// doubled CPU while scrolling a long list.

function showReviewState(win, groups) {
    appState.phase = 'review'
    clearContentView(win)
    appState.reviewRows = []
    var cv = win.contentView
    var contentWidth = cv.frame.size.width
    var contentHeight = cv.frame.size.height

    var scrollView = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 50, contentWidth, contentHeight - 50))
    scrollView.hasVerticalScroller = true
    scrollView.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable

    var width = scrollView.contentSize.width

    var container = $.NSTableRowView.alloc.initWithFrame($.NSMakeRect(0, 0, width, 100))
    container.autoresizingMask = $.NSViewWidthSizable

    var y = 12
    var rowH = 22
    var indent = 26

    for (var g = 0; g < groups.length; g++) {
        var group = groups[g]

        var header = makeLabel($.NSMakeRect(12, y, width - 260, rowH), group.key, {
            bold: true,
            size: 12,
            truncatesMiddle: true,
            autoresizingMask: $.NSViewWidthSizable
        })
        container.addSubview(header)

        var selAllBtn = makeButton($.NSMakeRect(width - 240, y - 3, 95, 24), "Select All", selectAllHandler, 'clicked:', g)
        selAllBtn.autoresizingMask = $.NSViewMinXMargin
        container.addSubview(selAllBtn)

        var deselAllBtn = makeButton($.NSMakeRect(width - 140, y - 3, 105, 24), "Deselect All", deselectAllHandler, 'clicked:', g)
        deselAllBtn.autoresizingMask = $.NSViewMinXMargin
        container.addSubview(deselAllBtn)

        y += rowH + 6

        for (var r = 0; r < group.rows.length; r++) {
            var row = group.rows[r]
            var cb = $.NSButton.alloc.initWithFrame($.NSMakeRect(indent, y, width - indent - 20, rowH))
            cb.setButtonType($.NSButtonTypeSwitch)
            cb.title = row.label
            cb.lineBreakMode = $.NSLineBreakByTruncatingMiddle
            cb.autoresizingMask = $.NSViewWidthSizable
            cb.state = 0
            container.addSubview(cb)
            appState.reviewRows.push({ checkbox: cb, winId: row.winId, tabId: row.tabId, url: row.url, label: row.label, groupIndex: g })
            y += rowH
        }
        y += 14
    }

    container.setFrameSize($.NSMakeSize(width, y))
    scrollView.documentView = container
    cv.addSubview(scrollView)

    var summaryText = groups.length + " group(s), " + appState.reviewRows.length + " tab(s) look alike: same page with a different link, or same title on one site — nothing is pre-selected."
    var summaryLabel = makeLabel($.NSMakeRect(12, 12, contentWidth - 220, 30), summaryText, {
        size: 10,
        autoresizingMask: $.NSViewWidthSizable | $.NSViewMaxYMargin
    })
    cv.addSubview(summaryLabel)

    var closeBtn = makeButton($.NSMakeRect(contentWidth - 200, 10, 120, 30), "Close Selected", closeSelectedHandler, 'clicked:')
    closeBtn.keyEquivalent = "\r"
    closeBtn.autoresizingMask = ANCHOR_BOTTOM_RIGHT
    cv.addSubview(closeBtn)

    var skipBtn = makeButton($.NSMakeRect(contentWidth - 80, 10, 70, 30), "Skip", skipHandler, 'clicked:')
    skipBtn.autoresizingMask = ANCHOR_BOTTOM_RIGHT
    cv.addSubview(skipBtn)

    bringToFront(win)
}

// ---------- Summary state ----------

function summaryLines(run) {
    var maxLines = 20
    var totalClosed = run.autoClosedLabels.length + run.userClosedLabels.length
    var lines = [totalClosed + " duplicate tab(s) closed", ""]
    if (run.autoClosedLabels.length > 0) {
        lines.push("Exact duplicates (auto-closed):")
        lines = lines.concat(formatLabelList(run.autoClosedLabels, maxLines))
        lines.push("")
    }
    if (run.userClosedLabels.length > 0) {
        lines.push("You selected:")
        lines = lines.concat(formatLabelList(run.userClosedLabels, maxLines))
        lines.push("")
    }
    var totalFailed = run.failedAutoCloseCount + run.failedCloseCount
    if (totalFailed > 0) {
        lines.push(totalFailed + " tab(s) could not be closed — they were closed, moved, or navigated elsewhere mid-run, so they were left alone.")
    }
    if (run.unreadableCount > 0) {
        lines.push(run.unreadableCount + " tab(s) or window(s) could not be read during indexing and were skipped.")
    }
    return lines
}

function showSummary() {
    showSummaryState(appState.win, summaryLines(appState.run))
}

function showSummaryState(win, lines) {
    appState.phase = 'summary'
    clearContentView(win)
    var cv = win.contentView
    var bw = cv.frame.size.width
    var bh = cv.frame.size.height

    var scrollView = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(12, 50, bw - 24, bh - 62))
    scrollView.hasVerticalScroller = true
    scrollView.borderType = $.NSBezelBorder
    scrollView.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable

    var textView = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, bw - 24, bh - 62))
    textView.editable = false
    textView.autoresizingMask = $.NSViewWidthSizable
    textView.string = lines.join("\n")
    scrollView.documentView = textView
    cv.addSubview(scrollView)

    var doneBtn = makeButton($.NSMakeRect(bw - 90, 10, 78, 30), "Done", doneHandler, 'clicked:')
    doneBtn.keyEquivalent = "\r"
    doneBtn.autoresizingMask = ANCHOR_BOTTOM_RIGHT
    cv.addSubview(doneBtn)

    bringToFront(win)
}

// ---------- Core dedupe logic ----------

// Throws if the tab is gone or no longer shows the URL it was indexed with.
// A scan takes tens of seconds and the review screen stays open as long as
// the user likes, so a tab can be navigated elsewhere in between; closing
// it by ID alone would close a page that is no longer a duplicate.
function closeTab(chrome, rec) {
    var tab = chrome.windows.byId(rec.winId).tabs.byId(rec.tabId)
    if (tab.url() !== rec.url) throw new Error("tab changed since it was indexed")
    tab.close()
}

function startRun() {
    var chrome = Application('Google Chrome')
    if (!chrome.running()) {
        var app = Application.currentApplication()
        app.includeStandardAdditions = true
        app.displayNotification("Google Chrome is not running", { withTitle: "Chrome Tab Dedupe" })
        return
    }

    try {
        var win = getOrCreateWindow()
        appState.run = {
            chrome: chrome,
            seenExact: new Set(),
            seenTabIds: new Set(),
            unreadableCount: 0,
            autoCloseList: [],
            candidates: [],
            dupGroups: [],
            autoClosedLabels: [],
            userClosedLabels: [],
            failedAutoCloseCount: 0,
            failedCloseCount: 0
        }
        showScanningState(win, "Indexing…")
        bringToFront(win)
        beginSteps(indexStep(appState.run), groupCandidates)
    } catch (err) {
        failRun(err)
    }
}

// Returns the indexing step function: one tab per call, reading
// {url, title, id} from a single tab.properties() AppleEvent. That is 3x
// fewer round-trips than fetching each property separately per tab, and —
// unlike fetching url()/name()/id() as three separate batched calls per
// window — can't misalign if a tab changes mid-scan, since each tab's
// fields all come from the same snapshot.
//
// Windows and tabs are listed once as IDs and then read by ID, never by
// list position. A scan takes tens of seconds, and a position taken from an
// earlier listing points at a different tab once one is closed: the scan
// would skip tabs or read the same tab twice, and the second read of a tab
// looks like an exact duplicate of itself. seenTabIds also catches a tab
// dragged between windows mid-scan. A window or tab that vanishes mid-scan
// is skipped, and counted so the summary can say so.
function indexStep(run) {
    var windowIds = null
    var wi = 0
    var win = null
    var winId = null
    var tabIds = null
    var ti = 0
    return function () {
        if (windowIds === null) {
            windowIds = run.chrome.windows.id()
            updateScanning(appState.ui, "Indexing… window 0 of " + windowIds.length, 0)
        }
        if (wi >= windowIds.length) return false
        try {
            if (tabIds === null) {
                winId = windowIds[wi]
                win = run.chrome.windows.byId(winId)
                tabIds = win.tabs.id()
                ti = 0
            }
            if (ti < tabIds.length) {
                var tabId = tabIds[ti++]
                try {
                    var p = win.tabs.byId(tabId).properties()
                    if (!run.seenTabIds.has(p.id)) {
                        run.seenTabIds.add(p.id)
                        var url = p.url
                        var label = p.title + "  —  " + url
                        if (run.seenExact.has(url)) {
                            run.autoCloseList.push({ winId: winId, tabId: p.id, url: url, label: label })
                        } else {
                            run.seenExact.add(url)
                            run.candidates.push({
                                winId: winId,
                                tabId: p.id,
                                url: url,
                                label: label,
                                key: stripQueryAndFragment(url),
                                host: hostOf(url),
                                title: String(p.title).trim()
                            })
                        }
                    }
                } catch (tabErr) {
                    run.unreadableCount++ // tab closed mid-scan
                }
                if (ti < tabIds.length) return true
            }
        } catch (winErr) {
            run.unreadableCount++ // window closed mid-scan
        }
        tabIds = null
        wi++
        updateScanning(appState.ui, "Indexing… window " + wi + " of " + windowIds.length, wi / windowIds.length)
        return true
    }
}

// In-memory grouping, no AppleEvents. Tabs are grouped by URL minus query
// and fragment; tabs that leave no group that way are then offered by site
// and title (see sameTitleGroups). A tab is never in more than one group.
function groupCandidates() {
    var run = appState.run
    var groupsMap = new Map()
    runPhase(run.candidates, function (i, n) {
        return "Comparing " + i + " of " + n + " tab(s) for duplicates…"
    }, function (c) {
        if (!groupsMap.has(c.key)) groupsMap.set(c.key, [])
        groupsMap.get(c.key).push(c)
    }, function () {
        var ungrouped = []
        groupsMap.forEach(function (rows, key) {
            if (rows.length > 1) run.dupGroups.push({ key: key, rows: rows })
            else ungrouped.push(rows[0])
        })
        run.dupGroups = run.dupGroups.concat(sameTitleGroups(ungrouped))
        autoCloseExactDuplicates()
    })
}

// Groups tabs that show an identical title on the same host but have
// different URLs: pages that look the same in the tab strip yet never merge
// on URL, such as the iOS and Android releases pages of one console project.
// A shared title is a much weaker signal than a shared URL, so these groups
// are only ever listed for review and never closed automatically.
function sameTitleGroups(tabs) {
    var byTitle = new Map()
    tabs.forEach(function (c) {
        if (!c.host || !c.title) return
        var key = c.host + "\n" + c.title
        if (!byTitle.has(key)) byTitle.set(key, [])
        byTitle.get(key).push(c)
    })
    var groups = []
    byTitle.forEach(function (rows) {
        if (rows.length > 1) groups.push({ key: "Same title on " + rows[0].host + ": " + rows[0].title, rows: rows })
    })
    return groups
}

// Auto-close unambiguous exact duplicates.
function autoCloseExactDuplicates() {
    var run = appState.run
    runPhase(run.autoCloseList, function (i, n) {
        return "Closing " + i + " of " + n + " exact duplicate(s)…"
    }, function (rec) {
        try {
            closeTab(run.chrome, rec)
            run.autoClosedLabels.push(rec.label)
        } catch (e) {
            run.failedAutoCloseCount++
        }
    }, function () {
        if (run.dupGroups.length > 0) showReviewState(appState.win, run.dupGroups)
        else showSummary()
    })
}

// Closes what the user checked on the review screen, then shows the summary.
function closeSelectedTabs() {
    var run = appState.run
    var selected = appState.reviewRows
        .filter(function (r) { return Number(r.checkbox.state) === 1 })
        .map(function (r) { return { winId: r.winId, tabId: r.tabId, url: r.url, label: r.label } })
    if (selected.length === 0) {
        showSummary()
        return
    }
    showScanningState(appState.win, "Closing 0 of " + selected.length + " selected tab(s)…")
    runPhase(selected, function (i, n) {
        return "Closing " + i + " of " + n + " selected tab(s)…"
    }, function (rec) {
        try {
            closeTab(run.chrome, rec)
            run.userClosedLabels.push(rec.label)
        } catch (e) {
            run.failedCloseCount++
        }
    }, showSummary)
}

// "Stay open" applet (compiled with `osacompile -s`): the app doesn't quit
// after a run, so it can be pinned to the Dock. Clicking its icon again
// while already running sends `reopen`, not another `run`. A reopen while a
// run is on screen only brings its window forward — rescanning would throw
// away the user's checkbox selections.
function run() {
    startRun()
}

function reopen() {
    if (appState.phase === 'idle') startRun()
    else bringToFront(appState.win)
}
