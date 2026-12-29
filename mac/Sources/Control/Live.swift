import AppKit
import Vision

/// What can be done right now in every open app: its menus, the controls in its windows, and the commands it offers. Read from the
/// running app when something in it changes, and kept only in memory. During a session the server gets it, then only what differs.
final class Live: @unchecked Sendable {
    /// Called with how long the front app's list took to be ready after he switched to it.
    let took = Locked<@Sendable (Double) -> Void>({ _ in })
    private struct Part { let json: [String: Any], data: Data, time: TimeInterval }
    private let reader: Reader, camera: Camera, lock = NSLock()
    private var parts: [String: Part] = [:], say: (([String: Any]) -> Void)?
    /// Goes up with every `begin` and `end`. What was read during one session is never kept or sent in another, or outside one.
    private var run = 0
    /// Messages leave in the order the parts changed, so an older copy never replaces a newer one.
    private let out = DispatchQueue(label: "riff.live.out", qos: .userInitiated)
    /// Which parts of a window changed since it was read. Nil means anything may have.
    private var changed: [pid_t: Set<Element>?] = [:]
    /// The latest wish for the words in each window's picture. None once it closed or describes itself, so words still being read then are dropped.
    private var spelling: [String: Int] = [:], spells = 0
    private var waiting: Set<String> = [], ended: [String: (at: TimeInterval, cost: TimeInterval)] = [:]
    private var front: pid_t = 0, arrived = 0.0, commands: [pid_t: Commands] = [:], watching: [NSObjectProtocol] = []
    /// The app in front has its own queue, so a slow app behind it never holds it up.
    private let fast = DispatchQueue(label: "riff.live", qos: .userInitiated), slow = DispatchQueue(label: "riff.live.others", qos: .utility)
    /// Reading words off a picture is slow, so it holds up nothing else.
    private let sight = DispatchQueue(label: "riff.live.sight", qos: .utility)
    init(reader: Reader, camera: Camera) { self.reader = reader; self.camera = camera }

    /// The session under way, or nil outside one.
    private var session: Int? { lock.withLock { say == nil ? nil : run } }
    private var on: Bool { session != nil }
    /// Password managers, security prompts and the like are only ever looked at when he asks, never ahead of time.
    private static func mayRead(_ pid: pid_t) -> Bool { pid > 0 && pid != getpid() && !Safety.isSecure(pid) && Safety.refusal(pid: pid) == nil }
    /// Called with `lock` held.
    private func tell(_ message: [String: Any]) {
        guard let say else { return }
        let mine = run
        out.async { [self] in if session == mine { say(message) } }
    }

    func start() {
        let center = NSWorkspace.shared.notificationCenter
        func hear(_ name: Notification.Name, _ body: @escaping (NSRunningApplication) -> Void) {
            watching.append(center.addObserver(forName: name, object: nil, queue: nil) { note in
                if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication, app.processIdentifier != getpid() { body(app) }
            })
        }
        hear(NSWorkspace.didActivateApplicationNotification) { [unowned self] in arrive($0.processIdentifier) }
        // Most apps have no menus for the first moment.
        hear(NSWorkspace.didLaunchApplicationNotification) { [unowned self] app in if app.activationPolicy == .regular { menus(app.processIdentifier, after: 1.5) } }
        hear(NSWorkspace.didTerminateApplicationNotification) { [unowned self] in drop($0.processIdentifier) }
        Signals.shared.heard = { [unowned self] in note($0) }
        for app in Self.open() { menus(app.processIdentifier); offered(app.processIdentifier) }
        if let app = frontApp() { arrive(app.processIdentifier) }
    }
    private static func open() -> [NSRunningApplication] { NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated && $0.processIdentifier != getpid() } }

    /// Sends everything, then each change, until `end`. `still` says whether the session it's for is on: it may have ended while this waited.
    func begin(if still: () -> Bool = { true }, _ say: @escaping ([String: Any]) -> Void) {
        lock.lock()
        // `end` comes after the session is off, so if it's on here, `end` is still to come and will undo this.
        guard still() else { return lock.unlock() }
        run += 1
        self.say = say
        let front = front
        tell(["type": "list", "all": true, "front": front, "parts": parts.mapValues(\.json)])
        lock.unlock()
        if Self.mayRead(front) { Signals.shared.watch(front) }
        windows(front)
        for app in Self.open() where app.processIdentifier != front { windows(app.processIdentifier); offered(app.processIdentifier) }
        Self.warm()
    }
    func end() {
        lock.lock()
        run += 1
        say = nil
        // What's in his windows is only needed while he's talking to Riff.
        parts = parts.filter { !Self.windowed($0.key) }
        (dropdowns, closed, changed, spelling) = ([:], [:], [:], [:])
        lock.unlock()
        Signals.shared.rest()
        tidy()
    }
    /// Forgets every reading and picture of a window, unless a session is on. Also for whatever was still reading or looking when it ended.
    func tidy() { lock.withLock { if say == nil { reader.registry.rest(); camera.forget() } } }
    private static func windowed(_ key: String) -> Bool { key.hasPrefix("window ") || key.hasPrefix("text ") }
    /// He started talking. Whatever could have changed without a sound is read again.
    func speech() {
        guard on else { return }
        let pid = lock.withLock { front }
        menus(pid, older: 2)
        windows(pid, older: 0.5)
        offered(pid)
    }
    /// The picture changed and came to rest, which a canvas never announces.
    func settled() { if on { windows(lock.withLock { front }, older: 0.5) } }

    // MARK: When to read

    private func arrive(_ pid: pid_t) {
        lock.lock()
        (front, arrived) = (pid, now())
        let on = say != nil
        tell(["type": "list", "front": pid, "parts": [:]])
        lock.unlock()
        if on, Self.mayRead(pid) { Signals.shared.watch(pid) }
        menus(pid, older: on ? 5 : 60)
        windows(pid)
        offered(pid)
        fast.async { [self] in
            guard lock.withLock({ front == pid }) else { return }
            took.value((now() - lock.withLock { arrived }) * 1000)
        }
    }
    private func note(_ signal: Signals.Signal) {
        guard on, Self.mayRead(signal.element.pid) else { return }
        let soon = [kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification, kAXWindowCreatedNotification, kAXSheetCreatedNotification, kAXMenuClosedNotification, "AXLoadComplete"].contains(signal.name)
        if signal.name == kAXMenuOpenedNotification { return fast.async { [self] in opened(signal.element) } }
        guard soon || [kAXLayoutChangedNotification, kAXRowCountChangedNotification, kAXCreatedNotification, kAXTitleChangedNotification, kAXRowExpandedNotification, kAXRowCollapsedNotification,
                       kAXSelectedChildrenChangedNotification, kAXFocusedUIElementChangedNotification].contains(signal.name) else { return }
        let pid = signal.element.pid
        // Only these say which part changed. Everything else could mean the whole window.
        if [kAXRowCountChangedNotification, kAXRowExpandedNotification, kAXRowCollapsedNotification, kAXSelectedChildrenChangedNotification, kAXLayoutChangedNotification].contains(signal.name) {
            lock.withLock { if let known = changed[pid] { if known != nil { changed[pid]!!.insert(signal.element) } } else { changed[pid] = .some([signal.element]) } }
        } else if signal.name != kAXFocusedUIElementChangedNotification { lock.withLock { changed[pid] = .some(nil) } }
        windows(pid, after: soon ? 0.05 : 0.3, because: true)
    }
    /// At most one of each waits its turn, and an app never spends more than a tenth of its time being read.
    private func later(_ key: String, _ pid: pid_t, after: TimeInterval, _ body: @escaping () -> Void) {
        lock.lock()
        defer { lock.unlock() }
        guard waiting.insert(key).inserted else { return }
        let last = ended[key], delay = max(after, last.map { $0.at + max(0.3, $0.cost * 10) - now() } ?? 0)
        (pid == front ? fast : slow).asyncAfter(deadline: .now() + max(0, delay)) { [self] in
            lock.withLock { _ = waiting.remove(key) }
            let began = now()
            body()
            lock.withLock { ended[key] = (now(), now() - began) }
        }
    }
    private func age(_ key: String) -> TimeInterval { lock.withLock { parts[key].map { now() - $0.time } ?? .infinity } }

    /// `read` is the session something in a window was read in.
    private func put(_ key: String, _ json: [String: Any]?, read: Int? = nil) {
        let data = json.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .sortedKeys) }
        lock.lock()
        defer { lock.unlock() }
        if json != nil, Self.windowed(key), say == nil || read != run { return }
        if key.hasPrefix("text ") { if json == nil { spelling[key] = nil } else if spelling[key] == nil { return } }
        let same = parts[key]?.data == data
        parts[key] = json.map { Part(json: $0, data: data ?? Data(), time: now()) }
        if !same { tell(["type": "list", "parts": [key: json ?? NSNull()] as [String: Any]]) }
    }
    private func drop(_ pid: pid_t) {
        let gone = lock.withLock { () -> [String] in commands[pid] = nil; dropdowns = dropdowns.filter { !$0.key.hasPrefix("\(pid)|") }; return parts.filter { $0.value.json["pid"] as? pid_t == pid }.map(\.key) }
        gone.forEach(remove)
    }
    /// A window takes its words along, even ones still being read.
    private func remove(_ key: String) {
        put(key, nil)
        if key.hasPrefix("window ") { put("text \(key.dropFirst(7))", nil) }
    }

    // MARK: Menus

    private func menus(_ pid: pid_t, after: TimeInterval = 0, older: TimeInterval = 0) {
        let key = "menu \(pid)"
        guard Self.mayRead(pid), age(key) > older else { return }
        later(key, pid, after: after) { [self] in if let items = Self.menus(pid) { put(key, ["app": Safety.name(pid), "pid": pid, "items": items]) } }
    }
    /// Every item in an app's menu bar, whether or not a menu has ever been opened.
    static func menus(_ pid: pid_t) -> [[String: Any]]? {
        guard let bar = Element.app(pid).element(kAXMenuBarAttribute) else { return nil }
        var items: [[String: Any]] = [], queue = bar.children.dropFirst().map { ($0, [String]()) }, next = 0  // the Apple menu isn't the app's
        let deadline = now() + 2
        while next < queue.count, items.count < 1500, now() < deadline {
            let (here, path) = queue[next]
            next += 1
            guard let v = here.values([kAXRoleAttribute, kAXTitleAttribute, kAXEnabledAttribute, kAXMenuItemCmdCharAttribute, kAXMenuItemCmdModifiersAttribute, kAXMenuItemMarkCharAttribute, kAXChildrenAttribute]) else { continue }
            let title = v[1] as? String ?? "", inside = (v[6] as? [AXUIElement])?.map(Element.init) ?? []
            if v[0] as? String == kAXMenuRole { queue += inside.map { ($0, path) }; continue }
            if title.isEmpty { continue }
            if !inside.isEmpty { if path.count < 5 { queue += inside.map { ($0, path + [title]) } }; continue }
            if path.isEmpty { continue }
            var item: [String: Any] = ["p": path + [title]]
            if v[2] as? Bool == false { item["off"] = true }
            if let mark = v[5] as? String, !mark.isEmpty { item["on"] = true }
            if let key = v[3] as? String, let c = key.lowercased().unicodeScalars.first, c.value > 32, c.value < 127 {
                let m = v[4] as? Int ?? 0
                item["k"] = (m & 8 == 0 ? "cmd+" : "") + (m & 4 != 0 ? "ctrl+" : "") + (m & 2 != 0 ? "option+" : "") + (m & 1 != 0 ? "shift+" : "") + String(c)
            }
            items.append(item)
        }
        return items
    }

    // MARK: Windows

    private func windows(_ pid: pid_t, after: TimeInterval = 0, older: TimeInterval = 0, because event: Bool = false) {
        guard on, Self.mayRead(pid) else { return }
        if !event { lock.withLock { changed[pid] = .some(nil) } }
        guard lock.withLock({ parts.filter { $0.key.hasPrefix("window ") && $0.value.json["pid"] as? pid_t == pid }.map { now() - $0.value.time }.min() ?? .infinity }) > older else { return }
        later("window \(pid)", pid, after: after) { [self] in
            guard let session else { return }
            let isFront = lock.withLock { front == pid }, all = Window.list(all: true).filter { $0.pid == pid && $0.layer == 0 && $0.frame.height > 60 && $0.frame.width > 60 }
            let focused = isFront ? Element.app(pid).element(kAXFocusedWindowAttribute).flatMap { Private.windowID($0.ax) } : nil
            let first = (all.filter { $0.id == focused } + all.filter { $0.id != focused && $0.onScreen } + all.filter { $0.id != focused && !$0.onScreen }).prefix(isFront ? 3 : 2)
            let moved = lock.withLock { () -> Set<Element>? in defer { changed[pid] = nil }; return changed[pid] ?? nil }
            for (i, window) in first.enumerated() {
                guard self.session == session else { return }
                // Others of the app in front are read when they're new, not each time something moves.
                if i > 0, isFront, age("window \(window.id)") < 5 { continue }
                read(window, front: isFront && i == 0, moved, session)
            }
            let kept = Set(all.map { "\($0.id)" })
            let gone = lock.withLock { parts.filter { Self.windowed($0.key) && $0.value.json["pid"] as? pid_t == pid && !kept.contains($0.key.split(separator: " ")[1].description) }.map(\.key) }
            gone.forEach(remove)
        }
    }
    private func read(_ window: Window, front: Bool, _ parts: Set<Element>?, _ session: Int) {
        var reading: Reading?
        // The view for the server reads the front window too. One made a moment ago will do for both.
        if let last = reader.registry.last(window.id), last.complete, now() - last.whole < 0.15 { reading = last }
        else if let parts, (1...3).contains(parts.count) {
            for part in parts { reading = reader.read(window, part: part); if reading == nil { break } }
        }
        if reading == nil { reading = reader.read(window, limit: 600, milliseconds: front ? 300 : 500) }
        guard self.session == session else { return tidy() }
        guard let reading else { return }
        reader.registry.offer(reading.records)
        learn(reading, window.pid, session)
        put("window \(window.id)", describe(reading, window), read: session)
        let own = reading.records.filter { !$0.facts.subrole.hasSuffix("Button") && $0.facts.role != "AXStaticText" }
        // Words in the accessibility tree are better than words read off a picture, and cost nothing more.
        if front, on, own.count < 12, reading.records.count - own.count < 20, window.frame.width > 200, window.frame.height > 200 {
            let mine = lock.withLock { () -> Int in spells += 1; spelling["text \(window.id)"] = spells; return spells }
            sight.async { [self] in spell(window, session, mine) }
        } else { put("text \(window.id)", nil) }
    }
    /// The controls in a window as the server gets them. What he typed stays here.
    func describe(_ reading: Reading, _ window: Window) -> [String: Any] {
        let known = lock.withLock { dropdowns }
        let controls = reading.records.compactMap { r -> [String: Any]? in
            let f = r.facts
            // The words inside something he types in are what he typed. Only what names it goes.
            let field = f.text || f.password, name = field ? f.label.isEmpty ? f.code : f.label : r.text
            guard f.role != kAXStaticTextRole, f.role != "AXHeading", !name.isEmpty || !field && !f.value.isEmpty, !(f.role == kAXImageRole) else { return nil }
            var out: [String: Any] = ["id": r.id, "r": String(f.role.dropFirst(2)), "n": name.count > 100 ? name.prefix(100) + "…" : name]
            if !f.value.isEmpty, f.value != r.text, !field, f.role != kAXCellRole { out["v"] = String(f.value.prefix(60)) }
            if !r.place.isEmpty { out["in"] = r.place }
            if f.source != "title", f.source != "description" { out["from"] = f.source.isEmpty ? f.code.isEmpty ? "text inside" : "name in its code" : f.source }
            if !f.enabled { out["off"] = true }
            if f.selected { out["sel"] = true }
            if let open = f.expanded { out["open"] = open }
            if !name.isEmpty, let has = known["\(window.pid)|\(name)"] { out["has"] = has }
            return out
        }
        var json: [String: Any] = ["app": window.app, "pid": window.pid, "window": window.id, "title": window.title, "controls": controls]
        if !reading.complete { json["more"] = true }
        if !window.onScreen { json["hidden"] = true }
        return json
    }

    // MARK: Dropdowns seen open

    /// What was in a dropdown the last time it was open, by app and the name of what opens it. Only words: the real thing is found again when it's used.
    private var dropdowns: [String: [String]] = [:], closed: [CGWindowID: Set<String>] = [:]
    static let openers: Set<String> = [kAXPopUpButtonRole, kAXMenuButtonRole, kAXButtonRole, kAXComboBoxRole, "AXToggleButton"]
    func remember(_ opener: String, _ pid: pid_t, _ items: [String], in session: Int? = nil) {
        let list = items.filter { !$0.isEmpty }.prefix(80).map { String($0.prefix(80)) }
        if !opener.isEmpty, !list.isEmpty { lock.withLock { if say != nil, session == nil || session == run { dropdowns["\(pid)|\(opener)"] = list } } }
    }
    private func opened(_ menu: Element) {
        guard let session, let parent = menu.element(kAXParentAttribute), let (facts, children) = Facts.read(parent), Self.openers.contains(facts.role) else { return }
        let id = reader.name(facts, children)
        remember(id, parent.pid, menu.children.prefix(80).compactMap { $0.string(kAXTitleAttribute) }, in: session)
    }
    /// A web dropdown doesn't announce itself, but its choices weren't there before it opened.
    private func learn(_ reading: Reading, _ pid: pid_t, _ session: Int) {
        let open = reading.records.filter { $0.facts.expanded == true && Self.openers.contains($0.facts.role) }
        let before = lock.withLock { () -> Set<String>? in
            guard say != nil, run == session else { return nil }
            if open.isEmpty { if closed.count > 40 { closed = [:] }; closed[reading.window] = Set(reading.records.map(\.id)) }
            return closed[reading.window]
        }
        guard open.count == 1, !open[0].facts.text, let before else { return }
        let new = reading.records.filter { !before.contains($0.id) && $0.id != open[0].id && !$0.facts.text }
        if new.count < 80 { remember(open[0].text, pid, new.map(\.text), in: session) }
    }

    // MARK: Text in a canvas

    private static let ready = Locked(false), warming = Locked(false)
    /// The better model takes up to half a minute to load the first time on a Mac, so the quick one stands in until then.
    private static func warm() {
        guard !ready.value, !warming.value, let blank = CGContext(data: nil, width: 64, height: 32, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)?.makeImage() else { return }
        warming.value = true
        DispatchQueue.global(qos: .utility).async { _ = text(blank, .accurate); ready.value = true }
    }
    private static func text(_ image: CGImage, _ level: VNRequestTextRecognitionLevel) -> [(String, CGRect)] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = level
        request.usesLanguageCorrection = false
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { r in r.topCandidates(1).first.map { ($0.string, r.boundingBox) } }
    }
    /// A window that hardly describes itself: read the words off its picture, with where they are.
    /// They're read one at a time, so a newer wish always comes after this one, and this can be skipped if there already is one.
    private func spell(_ window: Window, _ session: Int, _ mine: Int) {
        guard self.session == session, lock.withLock({ spelling["text \(window.id)"] == mine }) else { return }
        let picture = try? camera.window(window)
        guard self.session == session else { if let picture { camera.forget(picture.id) }; return tidy() }
        guard let picture, let image = picture.image else { return }
        let (width, height) = picture.shownSize
        let items = Self.text(image, Self.ready.value ? .accurate : .fast).prefix(250).map { [$0.0, Int($0.1.midX * CGFloat(width)), Int((1 - $0.1.midY) * CGFloat(height))] as [Any] }
        put("text \(window.id)", ["app": window.app, "pid": window.pid, "window": window.id, "picture": picture.id, "items": items], read: session)
    }

    // MARK: Commands

    private func offered(_ pid: pid_t) {
        guard Self.mayRead(pid) else { return }
        later("commands \(pid)", pid, after: 0) { [self] in
            guard let app = NSRunningApplication(processIdentifier: pid) else { return }
            let mine = lock.withLock { () -> Commands in let c = commands[pid] ?? Commands(app); commands[pid] = c; return c }
            put("commands \(pid)", mine.read().map { $0.merging(["app": Safety.name(pid), "pid": pid]) { a, _ in a } })
        }
    }
    func command(_ id: String, _ pid: pid_t) -> (Commands, [String: Any])? {
        lock.withLock {
            guard let mine = commands[pid], let item = (parts["commands \(pid)"]?.json["items"] as? [[String: Any]])?.first(where: { $0["id"] as? String == id }) else { return nil }
            return (mine, item)
        }
    }
}
