import AppKit
import ApplicationServices

/// A window as macOS lists it, front to back.
struct Window: Equatable {
    let id: CGWindowID, pid: pid_t, app: String, title: String, frame: CGRect, layer: Int, onScreen: Bool

    /// `all` includes windows on other Spaces and hidden ones.
    static func list(all: Bool = false) -> [Window] {
        let options: CGWindowListOption = all ? [.optionAll, .excludeDesktopElements] : [.optionOnScreenOnly, .excludeDesktopElements]
        return (CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []).compactMap { info in
            guard let id = info[kCGWindowNumber as String] as? CGWindowID, let pid = info[kCGWindowOwnerPID as String] as? pid_t,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds),
                  (info[kCGWindowAlpha as String] as? Double ?? 1) > 0 else { return nil }
            return Window(id: id, pid: pid, app: info[kCGWindowOwnerName as String] as? String ?? "", title: info[kCGWindowName as String] as? String ?? "",
                          frame: frame, layer: info[kCGWindowLayer as String] as? Int ?? 0, onScreen: info[kCGWindowIsOnscreen as String] as? Bool ?? false)
        }
    }
    static func find(_ id: CGWindowID) -> Window? { list(all: true).first { $0.id == id } }

    /// The window a real click at this point would reach. Skips click-through windows, Riff's own drawings and the
    /// invisible full-screen window that macOS 27's MenuBarAgent keeps above everything.
    static func top(at point: CGPoint) -> Window? {
        let windows = list()
        let height = CGDisplayBounds(CGMainDisplayID()).height
        var below = 0
        for _ in 0..<20 {
            let number = onMain { NSWindow.windowNumber(at: NSPoint(x: point.x, y: height - point.y), belowWindowWithWindowNumber: below) }
            guard number > 0 else { return nil }
            if let window = windows.first(where: { Int($0.id) == number }), window.app != "MenuBarAgent" || window.frame.height < 60,
               !Overlay.isDrawing(window.id), !Aside.isOne(window.id) { return window }
            below = number
        }
        return nil
    }
}

func onMain<T>(_ body: () -> T) -> T { Thread.isMainThread ? body() : DispatchQueue.main.sync(execute: body) }

func frontApp() -> NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

/// Remembers every control Riff has reported, so a short ID like "k12" keeps meaning the same control, and an action
/// can tell when that control is no longer what was reported.
final class Registry: @unchecked Sendable {
    struct Record { let id: String, element: Element, pid: pid_t, window: CGWindowID; var facts: Facts, text: String, line: String, time: TimeInterval
        /// The named thing it sits in, such as a toolbar or a dialog.
        var place = ""
        /// Astra has seen it, so this is what it's checked against until Astra sees it again.
        var told = false }
    private let lock = NSLock()
    private var ids: [Element: String] = [:]
    private var records: [String: Record] = [:]
    private var screens: [CGWindowID: Reading] = [:]                  // the latest reading, and the latest Astra saw
    private var told: [CGWindowID: Reading] = [:]
    private var looks: [CGWindowID: Picture] = [:]
    private var count = 0
    private var single: [String: String] = [:]                        // the name of a control that was the only one with it when Astra saw it

    /// `told` means Astra is about to see this. Riff's own readings must not change what an ID is checked against.
    func record(_ element: Element, facts: Facts, text: String, pid: pid_t, window: CGWindowID, told: Bool = true) -> Record {
        lock.lock()
        defer { lock.unlock() }
        let id = ids[element] ?? { count += 1; return "k\(count)" }()
        let record = Record(id: id, element: element, pid: pid, window: window, facts: facts, text: text, line: Self.line(id, facts, text), time: now(), told: told)
        if !told, records[id] != nil { return record }
        ids[element] = id
        records[id] = record
        if records.count > 8000 {
            for old in records.values.sorted(by: { $0.time < $1.time }).prefix(4000) { records[old.id] = nil; ids[old.element] = nil; single[old.id] = nil }
        }
        return record
    }
    subscript(id: String) -> Record? { lock.lock(); defer { lock.unlock() }; return records[id] }
    func last(_ window: CGWindowID) -> Reading? { lock.lock(); defer { lock.unlock() }; return screens[window] }
    /// How a web window looked when Astra read it. Pages can change up to 0.2 s before they say so.
    func look(_ window: CGWindowID) -> Picture? { lock.lock(); defer { lock.unlock() }; return looks[window] }
    func setLook(_ window: CGWindowID, _ picture: Picture?) { lock.lock(); looks[window] = picture; lock.unlock() }
    func tell(_ new: [Record]) { lock.lock(); for var record in new { record.told = true; records[record.id] = record; ids[record.element] = record.id }; lock.unlock() }
    /// The live list's own reading. Something Astra has seen keeps what it was then.
    func offer(_ new: [Record]) { lock.withLock { for record in new where records[record.id]?.told == false { records[record.id] = record } } }
    /// The session is over. IDs are never used twice, so an old one is only unknown from here on.
    func rest() { lock.withLock { (ids, records, screens, told, looks, single) = ([:], [:], [:], [:], [:], [:]) } }
    func seen(_ window: CGWindowID) -> Reading? { lock.lock(); defer { lock.unlock() }; return told[window] }
    private static func name(_ r: Record) -> String { "\(r.window)|\(r.facts.role)|\(r.text)" }
    func alone(_ record: Record) -> Bool { lock.lock(); defer { lock.unlock() }; return single[record.id] == Self.name(record) }
    func remember(_ reading: Reading, told now: Bool) {
        lock.lock()
        screens[reading.window] = reading
        if now {
            told[reading.window] = reading
            for (name, alike) in Dictionary(grouping: reading.records, by: Self.name) {
                for record in alike { single[record.id] = reading.complete && alike.count == 1 ? name : nil }
            }
        }
        // The live list keeps a reading of each open window here too.
        if screens.count > 40 {
            for old in screens.values.sorted(by: { $0.time < $1.time }).prefix(screens.count - 40) { screens[old.window] = nil; told[old.window] = nil; looks[old.window] = nil }
        }
        lock.unlock()
    }

    /// One short line per control: k12 button "Save" ="value" [x,y wxh] off focused
    private static func line(_ id: String, _ facts: Facts, _ text: String) -> String {
        var role = facts.role.hasPrefix("AX") ? String(facts.role.dropFirst(2)) : facts.role
        if facts.password { role = "PasswordField" }
        var line = "\(id) \(role.prefix(1).lowercased() + role.dropFirst())"
        if !text.isEmpty { line += " \(quote(text))" }
        if !facts.value.isEmpty, facts.value != text { line += " =\(quote(facts.value))" }
        let f = facts.frame
        line += " [\(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))]"
        if !facts.enabled { line += " off" }
        if facts.focused { line += " focused" }
        if facts.selected { line += " selected" }
        if facts.expanded == true { line += " open" } else if facts.expanded == false, facts.role == kAXDisclosureTriangleRole || facts.role == kAXRowRole { line += " closed" }
        return line
    }
    static func quote(_ text: String) -> String {
        let flat = text.replacingOccurrences(of: "\n", with: "⏎")
        return "\"\(flat.count > 120 ? flat.prefix(120) + "…" : flat)\""
    }
}

func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

/// One reading of a window.
struct Reading {
    let window: CGWindowID, records: [Registry.Record], complete: Bool, time: TimeInterval, ms: Double
    /// Where each part of the window is in `records`, and what a reading of only that part needs to know about the rest.
    struct Part { var range: Range<Int>; let clip: CGRect, place: String }
    var parts: [Element: Part] = [:]
    /// When all of it was last read. The rest may only have had parts read again.
    var whole = 0.0

    /// What differs from an earlier reading, leaving out plain movement and focus.
    func changes(since old: Reading, tell: ([Registry.Record]) -> Void = { _ in }) -> [String] {
        let before = Dictionary(old.records.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let after = Set(records.map(\.id))
        func key(_ r: Registry.Record) -> String { "\(r.facts.role)|\(r.text)|\(r.facts.value)|\(r.facts.enabled)|\(r.facts.selected)|\(String(describing: r.facts.expanded))" }
        var out: [String] = [], new: [Registry.Record] = []
        for record in records {
            if let was = before[record.id] {
                if key(was) != key(record) { out.append("changed \(record.line)"); new.append(record) }
            } else if old.complete { out.append("new \(record.line)"); new.append(record) }
        }
        tell(Array(new.prefix(12)))
        if complete { out += old.records.filter { !after.contains($0.id) }.map { "gone \($0.id) \(Registry.quote($0.text))" } }
        return out
    }
}

final class Reader: @unchecked Sendable {
    let registry = Registry()
    private let lock = NSLock()
    private var enabled: Set<pid_t> = []
    private let interactive: Set<String> = [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXTextFieldRole,
                                            kAXTextAreaRole, kAXComboBoxRole, kAXSliderRole, kAXIncrementorRole, kAXDisclosureTriangleRole, "AXLink",
                                            kAXMenuItemRole, kAXMenuBarItemRole, kAXRowRole, kAXCellRole, kAXColorWellRole, "AXSwitch", "AXSearchField",
                                            "AXToggleButton", "AXTab", "AXDateTimeArea", kAXImageRole]
    private let words: Set<String> = [kAXStaticTextRole, "AXHeading"]
    private static let holders: Set<String> = [kAXGroupRole, kAXToolbarRole, kAXSheetRole, kAXTabGroupRole, kAXRadioGroupRole, kAXOutlineRole, kAXListRole, kAXTableRole, kAXPopoverRole, kAXMenuRole, kAXRowRole, "AXWebArea", kAXWindowRole]

    /// Chromium and Electron only describe their pages after being asked, and take about two seconds to start.
    @discardableResult func enableWeb(_ pid: pid_t) -> Bool {
        lock.lock()
        let first = enabled.insert(pid).inserted
        lock.unlock()
        guard first else { return false }
        let app = Element.app(pid)
        if app.set("AXManualAccessibility", kCFBooleanTrue) == .success { return true }
        if isWeb(pid), app.bool("AXEnhancedUserInterface") != true { return app.set("AXEnhancedUserInterface", kCFBooleanTrue) == .success }
        return false
    }

    private static let kinds = Locked<[pid_t: Bool]>([:])
    /// Whether an app is built on Chromium.
    func isWeb(_ pid: pid_t) -> Bool {
        if let known = Self.kinds.value[pid] { return known }
        guard let url = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return false }
        let frameworks = (try? FileManager.default.contentsOfDirectory(atPath: url.appending(path: "Contents/Frameworks").path)) ?? []
        let web = frameworks.contains { name in ["Electron Framework", "Chrome Framework", "Chromium", "Edge Framework", "Brave Browser Framework"].contains(where: name.contains) }
        Self.kinds.value[pid] = web
        return web
    }
    /// Chromium holds back page changes while its window is covered. Asking what's at a point makes it send them.
    func freshen(_ pid: pid_t, _ point: CGPoint) { if isWeb(pid) { _ = Element.app(pid).hit(point) } }

    /// Whether a page inside this window has any content yet.
    private func hasPage(_ element: Element, _ depth: Int = 0) -> Bool {
        if element.string(kAXRoleAttribute) == "AXWebArea" { return !element.children.isEmpty }
        return depth < 14 && element.children.prefix(8).contains { hasPage($0, depth + 1) }
    }

    /// The accessibility window for a window number.
    func element(for window: Window) -> Element? {
        let app = Element.app(window.pid)
        let windows = app.elements(kAXWindowsAttribute) + [kAXFocusedWindowAttribute, kAXMainWindowAttribute].compactMap(app.element)
        return windows.first { Private.windowID($0.ax) == window.id } ?? windows.first {
            // Without the private call, fall back to matching the frame.
            axPoint($0.value(kAXPositionAttribute)) == window.frame.origin && axSize($0.value(kAXSizeAttribute)) == window.frame.size
        }
    }

    /// `keep` false is for the live list, which reads many windows and mustn't push out the ones Astra saw.
    /// Reads a window's visible controls, breadth first, so a cut-off reading still covers the whole window.
    func read(_ window: Window, limit: Int = 400, milliseconds: Double = 120, everything: Bool = false, told: Bool = false, keep: Bool = true, from root: Element? = nil, part: Reading.Part? = nil) -> Reading? {
        let asked = enableWeb(window.pid)
        guard let top = root ?? element(for: window) else { return nil }
        if asked { let end = now() + 3; while !hasPage(top), now() < end { Signals.shared.wait(0.05) } }
        freshen(window.pid, CGPoint(x: window.frame.midX, y: window.frame.midY))
        struct Node { let element: Element; var facts = Facts(); var children: [Int] = []; let clip: CGRect }
        let start = now()
        var nodes = [Node(element: top, clip: part?.clip ?? window.frame)], next = 0, complete = true
        var ready: [(facts: Facts, children: [Element])?] = []  // read a few at a time, so the app always has one waiting
        var base = 0
        while next < nodes.count {
            if (now() - start) * 1000 > milliseconds || next >= limit * 4 { complete = false; break }
            if next == base + ready.count {
                base = next
                let batch = nodes[next..<min(nodes.count, next + 32)].map(\.element)
                let results = Locked([(facts: Facts, children: [Element])?](repeating: nil, count: batch.count))
                DispatchQueue.concurrentPerform(iterations: min(4, batch.count)) { lane in
                    for i in stride(from: lane, to: batch.count, by: 4) { let one = Facts.read(batch[i]); results.change { $0[i] = one } }
                }
                ready = results.value
            }
            let index = next
            next += 1
            guard let (facts, children) = ready[index - base] else { complete = false; continue }
            nodes[index].facts = facts
            let clip = nodes[index].clip, sized = facts.frame.width > 0 && facts.frame.height > 0
            if !everything, sized, !facts.frame.intersects(clip) { nodes[index].facts.role = ""; continue }
            // Rows scrolled out of a web list are still listed, with no height.
            if !everything, facts.frame.width > 0 || facts.frame.height > 0, !sized, words.contains(facts.role) || interactive.contains(facts.role) { nodes[index].facts.role = ""; continue }
            if facts.password || facts.role == kAXMenuBarRole { continue }
            let scrolls = [kAXScrollAreaRole, "AXWebArea"].contains(facts.role) && sized
            if children.count > 1000 { complete = false }
            for child in children.prefix(1000) {
                nodes[index].children.append(nodes.count)
                nodes.append(Node(element: child, clip: scrolls ? clip.intersection(facts.frame) : clip))
            }
        }
        // Report in reading order. Text inside a button or link names it instead of being listed again.
        var records: [Registry.Record] = [], parts: [Element: Reading.Part] = [:]
        func text(_ index: Int, _ depth: Int = 0) -> String {
            let node = nodes[index]
            // A web heading's value is its level, not its words.
            if node.facts.role == "AXHeading" { if !node.facts.label.isEmpty { return node.facts.label } }
            else if words.contains(node.facts.role) { return node.facts.value.isEmpty ? node.facts.label : node.facts.value }
            if depth > 0, !node.facts.label.isEmpty { return node.facts.label }
            return depth > 5 ? "" : node.children.lazy.map { text($0, depth + 1) }.filter { !$0.isEmpty }.prefix(6).joined(separator: " ")
        }
        func add(_ element: Element, _ facts: Facts, _ label: String, _ place: String) {
            var record = registry.record(element, facts: facts, text: label, pid: window.pid, window: window.id, told: told)
            record.place = place
            records.append(record)
        }
        func visit(_ index: Int, _ inside: Bool, _ place: String) {
            if records.count >= limit { complete = false; return }
            let node = nodes[index], facts = node.facts
            if facts.role.isEmpty { return }
            var named = inside
            if interactive.contains(facts.role) {
                var label = facts.label.isEmpty ? text(index) : facts.label
                if label.isEmpty { label = facts.code }
                let container = facts.role == kAXRowRole || facts.role == kAXCellRole
                if !(facts.role == kAXImageRole && (label.isEmpty || inside)), !(container && label.isEmpty && facts.value.isEmpty) {
                    add(node.element, facts, label, place)
                    named = true
                }
            } else if words.contains(facts.role), !inside {
                let label = text(index)
                if !label.isEmpty { add(node.element, facts, label, place) }
                named = true
            }
            let here = index == 0 || facts.label.isEmpty || !Self.holders.contains(facts.role) ? place : String(facts.label.prefix(60))
            let from = records.count
            for child in node.children { visit(child, named, here) }
            if !named, !node.children.isEmpty { parts[node.element] = Reading.Part(range: from..<records.count, clip: node.clip, place: place) }
        }
        visit(0, false, part?.place ?? "")
        let reading = Reading(window: window.id, records: records, complete: complete, time: now(), ms: (now() - start) * 1000, parts: parts, whole: now())
        if root == nil, keep { registry.remember(reading, told: told) }
        return reading
    }

    /// The last reading with only one part of it read again. Nil when that can't be trusted to be the whole change, so read it all.
    func read(_ window: Window, part element: Element) -> Reading? {
        guard let last = registry.last(window.id), last.complete, now() - last.whole < 20, let part = last.parts[element], !part.range.isEmpty, part.range.count * 2 < last.records.count,
              Facts.read(element)?.children.isEmpty == false, let new = read(window, limit: 400, milliseconds: 150, keep: false, from: element, part: part), new.complete, !new.records.isEmpty, let own = new.parts[element] else { return nil }
        // A part that names itself or is listed itself would move everything around it.
        guard own.range == 0..<new.records.count else { return nil }
        let gone = part.range, more = new.records.count - gone.count
        var parts = last.parts.compactMapValues { p -> Reading.Part? in
            var p = p
            if p.range.upperBound <= gone.lowerBound { return p }
            if p.range.lowerBound >= gone.upperBound { p.range = (p.range.lowerBound + more)..<(p.range.upperBound + more); return p }
            if p.range.lowerBound <= gone.lowerBound, p.range.upperBound >= gone.upperBound { p.range = p.range.lowerBound..<(p.range.upperBound + more); return p }
            return nil
        }
        for (key, p) in new.parts { parts[key] = Reading.Part(range: (p.range.lowerBound + gone.lowerBound)..<(p.range.upperBound + gone.lowerBound), clip: p.clip, place: p.place) }
        let reading = Reading(window: window.id, records: Array(last.records[..<gone.lowerBound]) + new.records + last.records[gone.upperBound...], complete: true, time: now(), ms: new.ms, parts: parts, whole: last.whole)
        registry.remember(reading, told: false)
        return reading
    }

    func name(_ facts: Facts, _ children: [Element]) -> String {
        let text = facts.label.isEmpty ? (words.contains(facts.role) ? facts.value : "") : facts.label
        let inside = !text.isEmpty ? text : children.prefix(4).compactMap { Facts.read($0)?.facts }.map { $0.label.isEmpty ? $0.value : $0.label }.filter { !$0.isEmpty }.joined(separator: " ")
        return inside.isEmpty ? facts.code : inside
    }
    /// What a control is called right now, in each way `see` and `at` could have put it.
    func names(of element: Element, id: String, in window: Window?) -> [String] {
        guard let (facts, children) = Facts.read(element) else { return [] }
        return [name(facts, children)] + (window.flatMap { read($0, limit: 40, everything: true, from: element) }?.records.first { $0.id == id }.map { [$0.text] } ?? [])
    }

    /// The control at a screen point, and what it sits in.
    func control(at point: CGPoint) -> (record: Registry.Record, path: [String], window: Window?)? {
        let system = AXUIElementCreateSystemWide()
        var found: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success, let found else { return nil }
        let element = Element(found), pid = element.pid
        enableWeb(pid)
        guard let (facts, children) = Facts.read(element) else { return nil }
        let text = name(facts, children)
        let id = element.window.flatMap { Private.windowID($0.ax) }
        var path: [String] = [], parent = element.element(kAXParentAttribute)
        while let step = parent, path.count < 4 {
            let names = step.values([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXParentAttribute])
            let role = names?[0] as? String ?? "", name = [names?[1], names?[2]].lazy.compactMap { $0 as? String }.first { !$0.isEmpty }
            if role == kAXApplicationRole { break }
            if let name { path.append("\(role.dropFirst(2)) \(Registry.quote(name))") }
            parent = names?[3].flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? Element($0 as! AXUIElement) : nil }
        }
        return (registry.record(element, facts: facts, text: text, pid: pid, window: id ?? 0), path, id.flatMap { id in Window.list().first { $0.id == id } })
    }
}
