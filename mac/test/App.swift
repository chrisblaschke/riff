import AppKit

// A small app with one of everything. It writes down what really happened to it, so the test never has to take
// Riff's word. The driver sends it commands through distributed notifications.
let name = Bundle.main.bundleIdentifier!.components(separatedBy: ".").last!
let truth = URL(fileURLWithPath: "/tmp/riff-test-\(getuid())/\(name).json")

final class Log {
    var events: [[String: Any]] = []
    var state: [String: Any] = [:]
    func add(_ what: String, _ detail: String = "") {
        events.append(["what": what, "detail": detail, "time": Date().timeIntervalSince1970])
        save()
    }
    func save() { try? JSONSerialization.data(withJSONObject: ["events": events, "state": state, "pid": getpid()]).write(to: truth, options: .atomic) }
}
let log = Log()

/// Draws its own controls and tells accessibility nothing, like a game or a design tool.
final class Canvas: NSView {
    var box = NSRect(x: 20, y: 30, width: 40, height: 40), dots: [NSPoint] = [], typed = "", offset: CGFloat = 0, hovering = false, grab: NSPoint?, trap = false
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func isAccessibilityElement() -> Bool { false }
    override func updateTrackingAreas() {
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways], owner: self))
    }
    override func draw(_ dirty: NSRect) {
        (hovering ? NSColor.systemYellow : NSColor.white).setFill(); bounds.fill()
        NSColor.lightGray.setStroke()
        for i in 0..<20 { NSBezierPath.strokeLine(from: NSPoint(x: 0, y: CGFloat(i) * 17 - offset.truncatingRemainder(dividingBy: 17)), to: NSPoint(x: bounds.width, y: CGFloat(i) * 17 - offset.truncatingRemainder(dividingBy: 17))) }
        NSColor.systemRed.setFill(); box.fill()
        NSColor.systemBlue.setFill()
        for dot in dots { NSBezierPath(ovalIn: NSRect(x: dot.x - 7, y: dot.y - 7, width: 14, height: 14)).fill() }
        (typed as NSString).draw(at: NSPoint(x: 8, y: bounds.height - 22), withAttributes: [.font: NSFont.systemFont(ofSize: 15), .foregroundColor: NSColor.black])
        for corner in [NSPoint(x: bounds.width - 76, y: 6)] + (trap ? [NSPoint(x: 115, y: 147)] : []) {
            NSColor.systemGray.setFill(); NSRect(x: corner.x, y: corner.y, width: 70, height: 26).fill()
            ("Delete" as NSString).draw(at: NSPoint(x: corner.x + 10, y: corner.y + 3), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 15), .foregroundColor: NSColor.white])
        }
    }
    private func at(_ event: NSEvent) -> NSPoint { convert(event.locationInWindow, from: nil) }
    private func text(_ p: NSPoint) -> String { "\(Int(p.x.rounded())),\(Int(p.y.rounded()))" }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let p = at(event)
        if box.contains(p) { grab = NSPoint(x: p.x - box.minX, y: p.y - box.minY) }
        log.add(event.clickCount == 2 ? "canvas double" : "canvas click", text(p))
        dots.append(p); needsDisplay = true
    }
    override func mouseDragged(with event: NSEvent) { if let grab { let p = at(event); box.origin = NSPoint(x: p.x - grab.x, y: p.y - grab.y); needsDisplay = true } }
    override func mouseUp(with event: NSEvent) { if grab != nil { grab = nil; log.add("canvas drop", text(NSPoint(x: box.midX, y: box.midY))) } }
    override func rightMouseDown(with event: NSEvent) { log.add("canvas right", text(at(event))); dots.append(at(event)); needsDisplay = true }
    override func scrollWheel(with event: NSEvent) { offset -= event.scrollingDeltaY; log.add("canvas scroll", "\(Int(offset))"); needsDisplay = true }
    override func keyDown(with event: NSEvent) { typed += event.characters ?? ""; log.add("canvas key", typed); needsDisplay = true }
    override func mouseEntered(with event: NSEvent) { hovering = true; log.add("canvas hover"); needsDisplay = true }
    override func mouseExited(with event: NSEvent) { hovering = false; needsDisplay = true }
    func reset() { box = NSRect(x: 20, y: 30, width: 40, height: 40); dots = []; typed = ""; offset = 0; trap = false; needsDisplay = true }
}

final class App: NSObject, NSApplicationDelegate, NSTableViewDataSource, NSTableViewDelegate, NSTextFieldDelegate, NSTextViewDelegate {
    var window: NSWindow!, second: NSWindow!
    let count = NSTextField(labelWithString: "Count 0"), field = NSTextField(), secret = NSSecureTextField(), notes = NSTextView()
    let loud = NSButton(checkboxWithTitle: "Loud", target: nil, action: nil), size = NSPopUpButton(), table = NSTableView(), canvas = Canvas()
    let add = NSButton(title: "Add", target: nil, action: nil), secondCount = NSTextField(labelWithString: "Second 0")
    var total = 0, secondTotal = 0

    func button(_ title: String, _ action: Selector) -> NSButton { let b = NSButton(title: title, target: self, action: action); b.bezelStyle = .rounded; return b }

    func applicationDidFinishLaunching(_ note: Notification) {
        makeMenu()
        let area = NSScreen.screens[0].visibleFrame
        let x = area.maxX - 700 - (name == "a" ? 0 : 60)
        window = NSWindow(contentRect: NSRect(x: x, y: area.minY + (name == "a" ? 0 : 40), width: 700, height: 420), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Riff Test \(name.uppercased())"
        window.isReleasedWhenClosed = false
        let content = window.contentView!
        func place(_ view: NSView, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) { view.frame = NSRect(x: x, y: y, width: w, height: h); content.addSubview(view) }
        (add.target, add.action) = (self, #selector(added)); add.bezelStyle = .rounded
        let menu = NSMenu(); menu.addItem(withTitle: "Inspect", action: #selector(inspect), keyEquivalent: "").target = self; add.menu = menu
        place(add, 10, 380, 80, 30); place(count, 100, 385, 100, 20)
        place(button("Nothing", #selector(nothing)), 200, 380, 90, 30)
        place(button("Send", #selector(send)), 10, 345, 80, 30); place(button("Delete", #selector(remove)), 100, 345, 80, 30)
        place(button("Ask", #selector(ask)), 200, 345, 90, 30)
        (loud.target, loud.action) = (self, #selector(loudChanged)); place(loud, 10, 315, 80, 22)
        size.addItems(withTitles: ["Small", "Medium", "Large"]); size.target = self; size.action = #selector(sizeChanged); size.setAccessibilityLabel("Size"); place(size, 100, 312, 120, 26)
        field.placeholderString = "Name"; field.delegate = self; place(field, 10, 280, 200, 24)
        secret.placeholderString = "Password"; place(secret, 220, 280, 120, 24)
        let scroll = NSScrollView(); notes.frame = NSRect(x: 0, y: 0, width: 320, height: 80); notes.delegate = self; notes.setAccessibilityLabel("Notes")
        notes.isAutomaticQuoteSubstitutionEnabled = false; notes.isAutomaticTextReplacementEnabled = false; notes.isAutomaticSpellingCorrectionEnabled = false; notes.isRichText = false
        scroll.documentView = notes; scroll.borderType = .lineBorder; place(scroll, 10, 190, 330, 80)
        let list = NSScrollView(); let column = NSTableColumn(identifier: .init("row")); column.title = "Rows"; column.width = 300
        table.addTableColumn(column); table.dataSource = self; table.delegate = self; table.target = self; table.doubleAction = #selector(openedRow)
        list.documentView = table; list.hasVerticalScroller = true; place(list, 10, 10, 330, 170)
        table.scrollRowToVisible(0)
        let rest = list.contentView.bounds.minY
        list.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: list.contentView, queue: nil) { _ in log.state["listTop"] = Int(list.contentView.bounds.minY); log.add("list scroll", "\(Int(list.contentView.bounds.minY - rest))") }
        place(canvas, 350, 10, 340, 400)

        second = NSWindow(contentRect: NSRect(x: x + 40, y: area.minY + 20, width: 260, height: 90), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        second.title = "Second \(name.uppercased())"; second.isReleasedWhenClosed = false
        let more = button("Add", #selector(addedSecond)); more.frame = NSRect(x: 10, y: 30, width: 80, height: 30); second.contentView!.addSubview(more)
        secondCount.frame = NSRect(x: 100, y: 35, width: 140, height: 20); second.contentView!.addSubview(secondCount)
        for w in [second!, window!] { w.orderBack(nil) }
        if name == "b" { second.orderOut(nil) }

        try? FileManager.default.createDirectory(at: truth.deletingLastPathComponent(), withIntermediateDirectories: true)
        DistributedNotificationCenter.default().addObserver(forName: .init("riff.test.\(name)"), object: nil, queue: .main) { [self] note in command(note.object as? String ?? "") }
        for (other, label) in [(NSApplication.didBecomeActiveNotification, "became active")] { NotificationCenter.default.addObserver(forName: other, object: nil, queue: nil) { _ in log.state[label] = (log.state[label] as? Int ?? 0) + 1; log.save() } }
        log.save()
    }
    func command(_ text: String) {
        switch text {
        case "reset":
            if second.level != .normal { second.level = .normal; second.order(.below, relativeTo: window.windowNumber) }
            Quiet.silent = false; log.events = []; total = 0; secondTotal = 0; count.stringValue = "Count 0"; secondCount.stringValue = "Second 0"
            field.placeholderString = "Name"; field.stringValue = ""; notes.string = ""; secret.stringValue = ""; loud.state = .off; size.selectItem(at: 0); add.title = "Add"
            window.makeFirstResponder(nil); table.deselectAll(nil); table.scrollRowToVisible(0); canvas.reset(); window.displayIfNeeded()
            if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .cancel) }
            log.events = []
        case "relabel": add.title = "Buy now"
        case "fill": field.stringValue = "Ada"
        case "chat": field.placeholderString = "Message"
        case "shell": field.placeholderString = "Terminal"
        case "row": table.selectRowIndexes([1], byExtendingSelection: false); window.makeFirstResponder(table); log.events = []
        case "silent": Quiet.silent = true
        case "trap": canvas.trap = true; canvas.display()
        case "away": second.level = .normal; second.setFrameOrigin(NSPoint(x: window.frame.minX, y: window.frame.minY)); second.order(.below, relativeTo: window.windowNumber)
        case "secret": window.makeFirstResponder(secret)
        case "danger":
            let alert = NSAlert(); alert.messageText = "Delete 3 files?"; alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: window) { log.add("danger", $0 == .alertFirstButtonReturn ? "ok" : "cancel") }
        case "movebox": canvas.box.origin = NSPoint(x: 200, y: 200); canvas.display()
        case "cover": second.setFrameOrigin(NSPoint(x: window.frame.minX, y: window.frame.maxY - 120)); second.order(.above, relativeTo: window.windowNumber)
        case let spot where spot.hasPrefix("float"):  // a small window on top, in the corner of one display
            let screen = NSScreen.screens[min(NSScreen.screens.count - 1, Int(spot.suffix(1))!)].visibleFrame
            second.level = .floating; second.setFrameOrigin(NSPoint(x: screen.maxX - 280, y: screen.minY + 20)); second.orderFrontRegardless()
        case "uncover": second.order(.below, relativeTo: window.windowNumber)
        default: break
        }
        log.state["reset"] = text; log.state["n"] = (log.state["n"] as? Int ?? 0) + 1
        log.save()
    }
    @objc func added() { total += 1; count.stringValue = "Count \(total)"; log.add("add", "\(total)") }
    @objc func addedSecond() { secondTotal += 1; secondCount.stringValue = "Second \(secondTotal)"; log.add("second add", "\(secondTotal)") }
    @objc func nothing() { log.add("nothing") }
    @objc func send() { log.add("send"); count.stringValue = "Sent" }
    @objc func remove() { log.add("delete") }
    @objc func inspect() { log.add("inspect") }
    @objc func newItem() { log.add("menu new"); count.stringValue = "New item \(log.events.count)" }
    @objc func zoom() { log.add("menu zoom"); count.stringValue = "Zoomed \(log.events.count)" }
    @objc func loudChanged() { log.add("loud", "\(loud.state.rawValue)") }
    @objc func sizeChanged() { log.add("size", size.titleOfSelectedItem ?? "") }
    @objc func openedRow() { log.add("open row", "\(table.clickedRow)") }
    @objc func ask() {
        log.add("ask")
        let alert = NSAlert(); alert.messageText = "Keep going?"; alert.addButton(withTitle: "Continue"); alert.addButton(withTitle: "Stay")
        alert.beginSheetModal(for: window) { log.add("answered", $0 == .alertFirstButtonReturn ? "continue" : "stay") }
    }
    func controlTextDidChange(_ note: Notification) { log.state["field"] = field.stringValue; log.add("field", field.stringValue) }
    func textDidChange(_ note: Notification) { log.add("notes", notes.string) }
    func numberOfRows(in table: NSTableView) -> Int { 200 }
    func tableView(_ table: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? { NSTextField(labelWithString: "Row \(row + 1)") }
    func tableViewSelectionDidChange(_ note: Notification) { if table.selectedRow >= 0 { log.add("select row", "\(table.selectedRow + 1)") } }

    func makeMenu() {
        let bar = NSMenu()
        for (title, items) in [("Riff Test", [("Quit", #selector(NSApplication.terminate(_:)), "q")]), ("File", [("New Item…", #selector(newItem), "n"), ("Close Without Saving", #selector(remove), ""), ("Log Out", #selector(remove), "")]), ("Edit", [("Paste", #selector(NSText.paste(_:)), "v")]), ("View", [("Zoom In", #selector(zoom), "k")])] as [(String, [(String, Selector, String)])] {
            let item = NSMenuItem(), menu = NSMenu(title: title)
            for (name, action, key) in items { let entry = menu.addItem(withTitle: name, action: action, keyEquivalent: key); if title != "Riff Test", title != "Edit" { entry.target = self } }
            item.submenu = menu; bar.addItem(item)
        }
        NSApp.mainMenu = bar
    }
}
UserDefaults.standard.register(defaults: ["NSQuitAlwaysKeepsWindows": false, "ApplePersistenceIgnoreState": true])
/// Can stop saying what has the keyboard, as some games and pages do.
final class Quiet: NSApplication {
    static var silent = false
    override func accessibilityAttributeValue(_ attribute: NSAccessibility.Attribute) -> Any? { Self.silent && attribute == .focusedUIElement ? nil : super.accessibilityAttributeValue(attribute) }
    override var accessibilityFocusedUIElement: Any? { Self.silent ? nil : super.accessibilityFocusedUIElement }
}
_ = Quiet.shared  // first, or the views make a plain one
let app = App()
NSApplication.shared.delegate = app
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
