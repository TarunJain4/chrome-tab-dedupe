ObjC.import('Cocoa')
ObjC.import('QuartzCore')

// Flipped container view so (0,0) is top-left and Y increases downward —
// makes top-down row layout arithmetic straightforward.
ObjC.registerSubclass({
    name: 'DedupeFlippedView',
    superclass: 'NSView',
    methods: {
        'isFlipped': { types: ['BOOL', []], implementation: function () { return true } }
    }
})

// Module-level state read/written by button click handlers. A single
// mutable object rather than scattered globals, since ObjC.registerSubclass
// implementations are defined once at load time and closures over it need
// one stable reference.
var appState = {
    win: null,
    busy: false,       // reentrancy guard — reopen() while a run is already in flight is a no-op
    reviewRows: [],     // flat list of {checkbox, winId, tabId, label, groupIndex} for the active review screen
    reviewAction: null, // 'close' | 'skip', set by the review buttons
    contentContainer: null, // view below the header that each state's clearContentView()/rebuild targets
    stepLabels: []      // the 3 breadcrumb NSTextFields built once in getOrCreateWindow(), restyled by setActiveStep()
}

// Height of the persistent header (breadcrumb + divider) that survives every
// clearContentView() call, so all three states share the same top strip
// instead of each one completely swapping the window's content (issue #11).
var HEADER_HEIGHT = 44
var STEP_NAMES = ["Scan", "Review", "Summary"]

// Shared factory for the small stateless click handlers below — each one
// just mutates appState and/or stops the current modal loop.
function registerClickHandler(className, impl) {
    ObjC.registerSubclass({
        name: className,
        methods: { 'clicked:': { types: ['void', ['id']], implementation: impl } }
    })
    return $[className].alloc.init
}

var selectAllHandler = registerClickHandler('DedupeSelectAllHandler', function (sender) {
    var rows = appState.reviewRows.filter(function (r) { return r.groupIndex === sender.tag })
    for (var i = 0; i < rows.length; i++) rows[i].checkbox.state = 1
})

var deselectAllHandler = registerClickHandler('DedupeDeselectAllHandler', function (sender) {
    var rows = appState.reviewRows.filter(function (r) { return r.groupIndex === sender.tag })
    for (var i = 0; i < rows.length; i++) rows[i].checkbox.state = 0
})

var closeSelectedHandler = registerClickHandler('DedupeCloseSelectedHandler', function () {
    appState.reviewAction = 'close'
    $.NSApp.stopModal
})

var skipHandler = registerClickHandler('DedupeSkipHandler', function () {
    appState.reviewAction = 'skip'
    $.NSApp.stopModal
})

var doneHandler = registerClickHandler('DedupeDoneHandler', function () {
    $.NSApp.stopModal
})

// Without this, clicking the native titlebar close button while a review
// or summary modal is up never calls stopModal — per NSApplication's
// documented runModalForWindow contract, the modal session then never
// ends and the app hangs, requiring a force-quit. Vetoing the actual
// close (returning false) and stopping the modal ourselves treats it the
// same as clicking Skip/Done: the window stays alive (it's reused across
// reopen() calls) and the normal post-modal flow continues.
ObjC.registerSubclass({
    name: 'DedupeWindowDelegate',
    methods: {
        'windowShouldClose:': {
            types: ['BOOL', ['id']],
            implementation: function () {
                appState.reviewAction = 'skip'
                $.NSApp.stopModal
                return false
            }
        }
    }
})
var windowDelegate = $.DedupeWindowDelegate.alloc.init

function stripQueryAndFragment(url) {
    var idx = url.search(/[?#]/)
    return idx === -1 ? url : url.substring(0, idx)
}

// Pumps the run loop briefly so the window actually repaints between
// synchronous Chrome AppleEvent calls — without this, the progress bar/label
// would only visibly update at the very start and end of each phase.
function pumpRunLoop() {
    $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.001))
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

// ---------- Persistent header / step breadcrumb ----------
// Built once by getOrCreateWindow() and never rebuilt afterwards — this is
// what makes the three states read as one app progressing through steps
// ("1 Scan → 2 Review → 3 Summary") instead of three unrelated screens that
// happen to share a window (issue #11).

function buildStepBreadcrumb(headerView, width) {
    var stepWidth = 90
    var arrowWidth = 26
    var totalWidth = stepWidth * STEP_NAMES.length + arrowWidth * (STEP_NAMES.length - 1)
    var x = (width - totalWidth) / 2
    var y = (HEADER_HEIGHT - 20) / 2
    var labels = []

    for (var i = 0; i < STEP_NAMES.length; i++) {
        var stepLabel = makeLabel($.NSMakeRect(x, y, stepWidth, 20), (i + 1) + "  " + STEP_NAMES[i], {
            alignment: $.NSTextAlignmentCenter,
            size: 12
        })
        headerView.addSubview(stepLabel)
        labels.push(stepLabel)
        x += stepWidth

        if (i < STEP_NAMES.length - 1) {
            var arrow = makeLabel($.NSMakeRect(x, y, arrowWidth, 20), "→", {
                alignment: $.NSTextAlignmentCenter,
                size: 12
            })
            headerView.addSubview(arrow)
            x += arrowWidth
        }
    }
    return labels
}

// Restyles the breadcrumb built above so the current step reads as bold and
// the others as dimmed — same three NSTextFields persist across states,
// only their styling changes.
function setActiveStep(stepIndex) {
    var labels = appState.stepLabels
    for (var i = 0; i < labels.length; i++) {
        var active = i === stepIndex
        labels[i].font = active ? $.NSFont.boldSystemFontOfSize(12) : $.NSFont.systemFontOfSize(12)
        labels[i].textColor = active ? $.NSColor.labelColor : $.NSColor.secondaryLabelColor
    }
}

// Cross-fades the content container between states instead of an instant
// swap (issue #11, part 2). Standard CATransition-on-layer recipe: attach
// the transition as an animation on the container's backing layer, then
// perform the ordinary subview add/remove synchronously right after —
// AppKit/QuartzCore interpolate that swap instead of showing a hard cut.
function beginContentFade() {
    var container = appState.contentContainer
    var transition = $.CATransition.animation
    transition.duration = 0.25
    transition.type = $.kCATransitionFade
    container.layer.addAnimationForKey(transition, "dedupeContentFade")
}

function getOrCreateWindow() {
    if (appState.win) return appState.win
    var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
        $.NSMakeRect(200, 200, 620, 480),
        $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskResizable | $.NSWindowStyleMaskMiniaturizable,
        $.NSBackingStoreBuffered,
        false
    )
    win.title = "Chrome Tab Dedupe"
    win.minSize = $.NSMakeSize(460, 320)
    win.center
    win.delegate = windowDelegate

    var cv = win.contentView
    var bw = cv.frame.size.width
    var bh = cv.frame.size.height

    // Header: fixed height, pinned to the top edge (bottom margin flexible),
    // same anchoring idiom as ANCHOR_BOTTOM_RIGHT below but for the top.
    var headerView = $.NSView.alloc.initWithFrame($.NSMakeRect(0, bh - HEADER_HEIGHT, bw, HEADER_HEIGHT))
    headerView.autoresizingMask = $.NSViewWidthSizable | $.NSViewMinYMargin
    cv.addSubview(headerView)
    appState.stepLabels = buildStepBreadcrumb(headerView, bw)

    var divider = $.NSBox.alloc.initWithFrame($.NSMakeRect(0, 0, bw, 1))
    divider.boxType = $.NSBoxSeparator
    divider.autoresizingMask = $.NSViewWidthSizable
    headerView.addSubview(divider)

    // Content container: everything below the header. Each state's
    // clearContentView()/rebuild targets this view, not win.contentView, so
    // the header above it is never touched by a state swap.
    var contentContainer = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, bw, bh - HEADER_HEIGHT))
    contentContainer.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable
    contentContainer.wantsLayer = true
    cv.addSubview(contentContainer)
    appState.contentContainer = contentContainer

    appState.win = win
    return win
}

function clearContentView(view) {
    var subviews = view.subviews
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
    beginContentFade()
    var cv = appState.contentContainer
    clearContentView(cv)
    setActiveStep(0)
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

    return { label: label, bar: bar }
}

function updateScanning(ui, text, fraction) {
    ui.label.stringValue = text
    ui.bar.doubleValue = fraction
    pumpRunLoop()
}

// ---------- Review state ----------
// groups: array of { key: string, rows: [{winId, tabId, label}] }
// Returns { action: 'close'|'skip', rows: [{winId, tabId, label}] } — rows
// is the subset the user checked (only meaningful when action === 'close').

function showReviewState(win, groups) {
    beginContentFade()
    var cv = appState.contentContainer
    clearContentView(cv)
    setActiveStep(1)
    appState.reviewRows = []
    appState.reviewAction = null
    var contentWidth = cv.frame.size.width
    var contentHeight = cv.frame.size.height

    var scrollView = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 50, contentWidth, contentHeight - 50))
    scrollView.hasVerticalScroller = true
    scrollView.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable

    var container = $.DedupeFlippedView.alloc.initWithFrame($.NSMakeRect(0, 0, contentWidth - 20, 100))

    var y = 12
    var rowH = 22
    var indent = 26

    for (var g = 0; g < groups.length; g++) {
        var group = groups[g]

        var header = makeLabel($.NSMakeRect(12, y, contentWidth - 260, rowH), group.key, { bold: true, size: 12, truncatesMiddle: true })
        container.addSubview(header)

        var selAllBtn = makeButton($.NSMakeRect(contentWidth - 240, y - 3, 95, 24), "Select All", selectAllHandler, 'clicked:', g)
        container.addSubview(selAllBtn)

        var deselAllBtn = makeButton($.NSMakeRect(contentWidth - 140, y - 3, 105, 24), "Deselect All", deselectAllHandler, 'clicked:', g)
        container.addSubview(deselAllBtn)

        y += rowH + 6

        for (var r = 0; r < group.rows.length; r++) {
            var row = group.rows[r]
            var cb = $.NSButton.alloc.initWithFrame($.NSMakeRect(indent, y, contentWidth - indent - 20, rowH))
            cb.setButtonType($.NSButtonTypeSwitch)
            cb.title = row.label
            cb.lineBreakMode = $.NSLineBreakByTruncatingMiddle
            cb.state = 0
            container.addSubview(cb)
            appState.reviewRows.push({ checkbox: cb, winId: row.winId, tabId: row.tabId, label: row.label, groupIndex: g })
            y += rowH
        }
        y += 14
    }

    container.setFrameSize($.NSMakeSize(contentWidth - 20, Math.max(y, contentHeight - 50)))
    scrollView.documentView = container
    cv.addSubview(scrollView)

    var summaryText = groups.length + " group(s), " + appState.reviewRows.length + " tab(s) share a page with a different link (tracking params, comment anchors, etc.) — nothing is pre-selected."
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

    win.makeKeyAndOrderFront(win)
    $.NSApp.activateIgnoringOtherApps(true)
    $.NSApp.runModalForWindow(win)

    var selected = appState.reviewRows
        .filter(function (r) { return Number(r.checkbox.state) === 1 })
        .map(function (r) { return { winId: r.winId, tabId: r.tabId, label: r.label } })
    return { action: appState.reviewAction, rows: selected }
}

// ---------- Summary state ----------

function showSummaryState(win, autoClosedLabels, userClosedLabels, failedAutoCloseCount, failedCloseCount) {
    beginContentFade()
    var cv = appState.contentContainer
    clearContentView(cv)
    setActiveStep(2)
    var bw = cv.frame.size.width
    var bh = cv.frame.size.height
    var maxLines = 20

    var totalClosed = autoClosedLabels.length + userClosedLabels.length
    var lines = [totalClosed + " duplicate tab(s) closed", ""]
    if (autoClosedLabels.length > 0) {
        lines.push("Exact duplicates (auto-closed):")
        lines = lines.concat(formatLabelList(autoClosedLabels, maxLines))
        lines.push("")
    }
    if (userClosedLabels.length > 0) {
        lines.push("You selected:")
        lines = lines.concat(formatLabelList(userClosedLabels, maxLines))
        lines.push("")
    }
    var totalFailed = failedAutoCloseCount + failedCloseCount
    if (totalFailed > 0) {
        lines.push(totalFailed + " tab(s) could not be closed — they were likely already closed or moved mid-run.")
    }

    var scrollView = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(12, 50, bw - 24, bh - 62))
    scrollView.hasVerticalScroller = true
    scrollView.borderType = $.NSBezelBorder
    scrollView.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable

    var textView = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, bw - 24, bh - 62))
    textView.editable = false
    textView.string = lines.join("\n")
    scrollView.documentView = textView
    cv.addSubview(scrollView)

    var doneBtn = makeButton($.NSMakeRect(bw - 90, 10, 78, 30), "Done", doneHandler, 'clicked:')
    doneBtn.keyEquivalent = "\r"
    doneBtn.autoresizingMask = ANCHOR_BOTTOM_RIGHT
    cv.addSubview(doneBtn)

    win.makeKeyAndOrderFront(win)
    $.NSApp.activateIgnoringOtherApps(true)
    $.NSApp.runModalForWindow(win)
    win.orderOut(win)
}

// ---------- Core dedupe logic ----------

function dedupeTabs() {
    if (appState.busy) return // reentrancy guard: ignore a Dock re-click while a run is already in flight
    appState.busy = true
    try {
        dedupeTabsInner()
    } finally {
        appState.busy = false
    }
}

function dedupeTabsInner() {
    var chrome = Application('Google Chrome')
    if (!chrome.running()) {
        var app = Application.currentApplication()
        app.includeStandardAdditions = true
        app.displayNotification("Google Chrome is not running", { withTitle: "Chrome Tab Dedupe" })
        return
    }

    var win = getOrCreateWindow()
    win.makeKeyAndOrderFront(win)
    $.NSApp.activateIgnoringOtherApps(true)

    var windows = chrome.windows()
    var winCount = windows.length
    var ui = showScanningState(win, "Indexing… window 0 of " + winCount)

    // ---- Indexing phase: one properties() call per tab, which returns
    // {url, title, id} atomically from a single AppleEvent. This is 3x
    // fewer round-trips than fetching each property separately per tab,
    // and — unlike fetching url()/name()/id() as three separate batched
    // calls per window — can't misalign if a tab changes mid-scan, since
    // each tab's fields all come from the same snapshot. A window or tab
    // that vanishes mid-scan (user closed it while we were still indexing
    // an earlier one) is skipped rather than aborting the whole run.
    var seenExact = new Set()
    var autoCloseList = []
    var candidates = []

    for (var wi = 0; wi < winCount; wi++) {
        try {
            var w = windows[wi]
            var winId = w.id()
            var tabs = w.tabs()
            for (var ti = 0; ti < tabs.length; ti++) {
                try {
                    var p = tabs[ti].properties()
                    var url = p.url
                    var label = p.title + "  —  " + url
                    if (seenExact.has(url)) {
                        autoCloseList.push({ winId: winId, tabId: p.id, label: label })
                    } else {
                        seenExact.add(url)
                        candidates.push({ winId: winId, tabId: p.id, label: label, key: stripQueryAndFragment(url) })
                    }
                } catch (tabErr) { } // tab closed mid-scan — skip it
            }
        } catch (winErr) { } // window closed mid-scan — skip it
        updateScanning(ui, "Indexing… window " + (wi + 1) + " of " + winCount, winCount ? (wi + 1) / winCount : 1)
    }

    // ---- Comparing phase: in-memory grouping, no further AppleEvents ----
    var groupsMap = new Map()
    var candCount = candidates.length
    for (var ci = 0; ci < candCount; ci++) {
        var c = candidates[ci]
        if (!groupsMap.has(c.key)) groupsMap.set(c.key, [])
        groupsMap.get(c.key).push(c)
        if (ci % 15 === 0 || ci === candCount - 1) {
            updateScanning(ui, "Comparing " + (ci + 1) + " of " + candCount + " tab(s) for duplicates…", candCount ? (ci + 1) / candCount : 1)
        }
    }
    var dupGroups = []
    groupsMap.forEach(function (rows, key) {
        if (rows.length > 1) dupGroups.push({ key: key, rows: rows })
    })

    // ---- Closing phase: auto-close unambiguous exact duplicates ----
    var autoClosedLabels = []
    var failedAutoCloseCount = 0
    var acCount = autoCloseList.length
    for (var ai = 0; ai < acCount; ai++) {
        var rec = autoCloseList[ai]
        try {
            chrome.windows.byId(rec.winId).tabs.byId(rec.tabId).close()
            autoClosedLabels.push(rec.label)
        } catch (e) {
            failedAutoCloseCount++
        }
        if (ai % 15 === 0 || ai === acCount - 1) {
            updateScanning(ui, "Closing " + (ai + 1) + " of " + acCount + " exact duplicate(s)…", acCount ? (ai + 1) / acCount : 1)
        }
    }

    // ---- Review near-duplicates, then close what the user selected ----
    var userClosedLabels = []
    var failedCloseCount = 0
    if (dupGroups.length > 0) {
        var result = showReviewState(win, dupGroups)
        if (result.action === 'close') {
            for (var si = 0; si < result.rows.length; si++) {
                var r = result.rows[si]
                try {
                    chrome.windows.byId(r.winId).tabs.byId(r.tabId).close()
                    userClosedLabels.push(r.label)
                } catch (e) {
                    failedCloseCount++
                }
            }
        }
    }

    showSummaryState(win, autoClosedLabels, userClosedLabels, failedAutoCloseCount, failedCloseCount)
}

// "Stay open" applet (compiled with `osacompile -s`): the app doesn't quit
// after a run, so it can be pinned to the Dock. Clicking its icon again
// while already running sends `reopen`, not another `run`.
function run() {
    dedupeTabs()
}

function reopen() {
    dedupeTabs()
}
