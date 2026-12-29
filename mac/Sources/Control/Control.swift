import AppKit
import Security

/// Riff's Mac control. Riff calls `handle` directly. Only test builds also listen on a socket. See MESSAGES.md.
final class Control: @unchecked Sendable {
    static let shared = Control()
    /// Riff itself, or the signed test tool, which may only touch the test windows.
    enum Caller { case riff, test }

    private let reader = Reader()
    let camera = Camera()
    private lazy var hands = Hands(reader: reader, camera: camera, live: live)
    private(set) lazy var live = Live(reader: reader, camera: camera)

    func start() {
        _ = Watch.shared
        Apps.shared.start()
        live.start()
        Watch.shared.onEscape = { [self] in guiding.change { $0 += 1 }; DispatchQueue.main.async { Overlay.shared.clear() } }
        #if RIFF_TEST
        server = Server { [self] in handle($0, from: $1) }
        #endif
    }
    #if RIFF_TEST
    private var server: Server?
    #endif

    private struct Message: Codable {
        var id: Int?, message: String
        var app: String?, window: UInt32?, limit: Int?, ms: Double?, everything: Bool?, changes: Bool?, address: Bool? // see
        var x: Double?, y: Double?                                                                         // at
        var display: UInt32?, scale: Double?, maxWidth: Double?, drawings: Bool?, quality: Double?                            // look
        var steps: [Step]?, ifBusy: String?, perMinute: Double?, keepGoing: Bool?                          // do
        var token: String?                                                                   // test builds
        var marks: [Mark]?, seconds: Double?                                                               // draw
        var quick: Bool?, fresh: Bool?, read: Bool?                                                        // note, clear
    }

    func handle(_ data: Data, from caller: Caller) -> Data {
        (try? JSONSerialization.data(withJSONObject: reply(to: data, from: caller), options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{\"error\":\"no reply\"}".utf8)
    }

    /// `stops` is the Stop count from when the request arrived, for a caller that did something else first.
    func reply(to data: Data, from caller: Caller, stops: Int? = nil) -> [String: Any] {
        let start = now(), stops = stops ?? Watch.shared.stops  // before anything can wait, so a Stop from now on counts
        var reply: [String: Any]
        var id: Int?
        do {
            let message = try JSONDecoder().decode(Message.self, from: data)
            id = message.id
            reply = try answer(message, caller, start, stops)
        } catch let refusal as Refusal { reply = ["error": refusal.why] }
        catch let error as DecodingError { reply = ["error": "I can't read that message: \(error)"] }
        catch { reply = ["error": error.localizedDescription] }
        if let id { reply["id"] = id }
        reply["ms"] = ((now() - start) * 1000).tenths
        return reply
    }

    private func allows(_ caller: Caller, _ pid: pid_t) -> Bool {
        #if RIFF_TEST
        if caller == .test { return Signature.isTest(pid) }
        #endif
        return caller == .riff
    }

    private func answer(_ m: Message, _ caller: Caller, _ arrived: TimeInterval, _ stops: Int) throws -> [String: Any] {
        switch m.message {
        case "status":
            return ["version": version, "build": build, "private": Private.available, "watching": Watch.shared.working, "liveDisplays": camera.live,
                    "displays": Camera.displays().map { id in ["id": id, "frame": Self.box(CGDisplayBounds(id))] },
                    "pointer": Self.pair(CGEvent(source: nil)?.location ?? .zero),
                    "waiting": caller == .riff ? Approvals.shared.waiting.map { ["token": $0.token, "step": $0.what, "what": $0.note, "approved": $0.granted] } : []]
        case "windows":
            return ["windows": Window.list().filter { [0, 3, 8, 101].contains($0.layer) && $0.frame.height > 30 && $0.pid != getpid() && allows(caller, $0.pid) }.map(Self.describe)]
        case "see":
            var step = Step(act: "see")
            (step.app, step.window) = (m.app, m.window)
            let window = try hands.window(step, nil)
            if let why = Safety.refusal(pid: window.pid) { throw Refusal(why) }
            // A still screen may not have sent a view since speech began.
            // Check the actual front window without replacing the reader's
            // control registry, taking a picture or sending any page text.
            if m.address == true && caller == .riff && m.app == nil && m.window == nil {
                var front: [String: Any] = ["id": window.id, "app": window.app]
                if let element = reader.element(for: window), let address = Address.of(element, pid: window.pid) {
                    front["url"] = address
                }
                return ["window": front, "address": true]
            }
            let done = DispatchGroup()
            if reader.isWeb(window.pid) {
                DispatchQueue.global(qos: .userInteractive).async(group: done) { [self] in reader.registry.setLook(window.id, try? camera.window(window, keep: false)) }
            }
            defer { done.wait() }
            let old = m.changes == true ? reader.registry.seen(window.id) : nil
            guard let reading = reader.read(window, limit: m.limit ?? 400, milliseconds: m.ms ?? 120, everything: m.everything == true, told: true) else { throw Refusal("\(window.app) doesn't describe this window. Use a picture.") }
            var reply: [String: Any] = ["complete": reading.complete, "count": reading.records.count, "readMs": reading.ms.tenths]
            // The test tool gets timings for his apps, never their contents.
            guard allows(caller, window.pid) else { return reply }
            reply["window"] = Self.describe(window)
            if let old { reply["changes"] = reading.changes(since: old) } else { reply["controls"] = reading.records.map(\.line) }
            return reply
        case "list":
            // The rest of a window: rows scrolled out of view, and more of a long one.
            var step = Step(act: "see")
            (step.app, step.window) = (m.app, m.window)
            let window = try hands.window(step, nil)
            if let why = Safety.refusal(pid: window.pid) { throw Refusal(why) }
            guard !Safety.isSecure(window.pid) else { throw Refusal("Riff doesn't list what's in \(window.app).") }
            guard allows(caller, window.pid) else { throw Refusal("The test tool may not read that.") }
            guard let reading = reader.read(window, limit: 3000, milliseconds: 1500, everything: true, keep: false) else { throw Refusal("\(window.app) doesn't describe this window. Use a picture.") }
            // In reading order with its headings and rows, to explain a whole page without scrolling through it first.
            var described = live.describe(reading, window)
            described["outline"] = reading.records.filter { $0.facts.role != kAXCellRole && ($0.facts.role != kAXStaticTextRole || $0.text.count > 24) }.prefix(500).map { "\($0.id) \($0.facts.role.dropFirst(2).lowercased()) \(Registry.quote($0.text))" }
            return described
        case "at":
            let point = m.x.flatMap { x in m.y.map { CGPoint(x: x, y: $0) } } ?? CGEvent(source: nil)?.location ?? .zero
            guard let found = reader.control(at: point) else { throw Refusal("Nothing there describes itself. Use a picture.") }
            guard allows(caller, found.record.pid) else { return ["found": true] }
            var reply: [String: Any] = ["control": found.record.line, "inside": found.path, "point": Self.pair(point), "app": Safety.name(found.record.pid)]
            if let window = found.window { reply["window"] = Self.describe(window) }
            return reply
        case "look":
            if m.window != nil || m.app != nil {
                var step = Step(act: "look")
                (step.app, step.window) = (m.app, m.window)
                let window = try hands.window(step, nil)
                return try Self.describe(camera.window(window, scale: m.scale ?? 1), quality: m.quality, withhold: !allows(caller, window.pid))
            }
            let ids = m.display.map { [$0] } ?? Camera.displays()
            return ["pictures": try ids.map { id in
                try Self.describe(m.drawings == true ? camera.withDrawings(id) : camera.display(id, after: lastAct, maxWidth: m.maxWidth), quality: m.quality, withhold: caller == .test)
            }]
        case "do":
            guard let steps = m.steps, !steps.isEmpty else { throw Refusal("There are no steps.") }
            let work = Work(steps: steps, ifBusy: m.ifBusy, perMinute: m.perMinute, keepGoing: m.keepGoing)
            var report = hands.run(work, arrived: arrived, stops: stops) { self.allows(caller, $0) }
            lastAct = now()
            if caller == .riff, let last = report.outcomes.last, let token = last.approval, let request = Approvals.shared.find(token) {
                // The server waits for exactly one answer. A changed scene on retry must not
                // show a second Allow button that nobody is listening to.
                if steps.indices.contains(last.step), steps[last.step].approval != nil {
                    Approvals.shared.deny(token)
                    let index = report.outcomes.count - 1
                    report.status = "couldn't confirm"
                    report.outcomes[index].status = report.status
                    report.outcomes[index].approval = nil
                    report.outcomes[index].why = "The approved step wasn't retried because the target changed or couldn't be verified. Check the current result."
                } else { Overlay.shared.ask(request) }
            }
            return try JSONSerialization.jsonObject(with: JSONEncoder().encode(report)) as! [String: Any]
        case "approve":
            throw Refusal("Only the user can approve, by clicking in Riff's panel.")
        #if RIFF_TEST
        case "test approve": return ["approved": Approvals.shared.grantForTest(m.token ?? "")]
        case "test unwatch": Watch.shared.breakForTest(); return [:]
        case "test moved": Watch.shared.moveForTest(); return [:]
        case "test panel":
            // Shows the real panel and says where Allow is, so the test can try to press it.
            guard let token = m.token, let request = Approvals.shared.find(token), allows(caller, request.pid) else { throw Refusal("No such request.") }
            Overlay.shared.ask(request)
            return onMain { Overlay.shared.stateForTest.merging(["allow": Overlay.shared.question.map { Overlay.allowForTest($0) } ?? []]) { $1 } }
        case "test cut": Scene.cutShort.toggle(); return ["on": Scene.cutShort]
        #endif
        case "ready":
            // Sent when he starts talking, so the slow first steps are over before Astra needs them.
            guard caller == .riff else { return [:] }
            try camera.start()
            Set(Window.list().filter { $0.layer == 0 }.map(\.pid)).filter(reader.isWeb).forEach { reader.enableWeb($0) }
            if let display = Camera.displays().first { Safety.warmUp(try camera.display(display)) }
            return ["liveDisplays": camera.live]
        case "stop":
            Watch.shared.stop()
            dropNotes()
            return ["stopped": true]
        case "draw":
            if Overlay.shared.isAsking { throw Refusal("The user is being asked to approve something. Nothing can be drawn until he answers.") }
            guard caller == .riff else { throw Refusal("The test tool can't draw.") }
            let mine = guiding.changed { $0 += 1 }
            if let marks = m.marks, marks.count == 1, let on = marks[0].on, marks[0].then != nil || on.isMenu { return try guide(marks[0], on, m.seconds ?? 20, mine) }
            let shapes = try (m.marks ?? []).map(shape)
            Overlay.shared.draw(shapes, seconds: m.seconds)
            return ["drawn": shapes.count]
        case "note":
            if Overlay.shared.isAsking { throw Refusal("The user is being asked to approve something. Nothing can be drawn until he answers.") }
            guard caller == .riff else { throw Refusal("The test tool can't draw.") }
            if m.fresh == true { tour.value = (guiding.changed { $0 += 1 }, 0); Overlay.shared.clear() }
            return try note(m.marks ?? [], quick: m.quick == true, stops)
        case "clear":
            if m.read == true, !finishReading(quick: m.quick == true, guiding.value, stops) { return ["cleared": true] }
            guiding.change { $0 += 1 }
            Overlay.shared.clear()
            return ["cleared": true]
        default: throw Refusal("I don't know the message \"\(m.message)\".")
        }
    }
    private var lastAct = 0.0

    struct View { let started: TimeInterval, displays: [CGDirectDisplayID], pictures: [[String: Any]], front: [String: Any] }
    /// A fresh look for the server: the display with the pointer, any other that changed since it was last sent, and the front window.
    func view(changedSince shown: [CGDirectDisplayID: TimeInterval], small: Bool = false) -> View? {
        guard (try? camera.start()) != nil else { return nil }
        let started = now(), pointer = CGEvent(source: nil)?.location ?? .zero, changes = camera.changes
        let all = Camera.displays(), here = all.first { CGDisplayBounds($0).contains(pointer) } ?? CGMainDisplayID()
        let ids = [here] + all.filter { id in id != here && (shown[id] == nil || changes[id].map { $0.time > shown[id]! && $0.area > 600 } ?? false) }
        let results = Locked([Int: [String: Any]]())
        DispatchQueue.concurrentPerform(iterations: ids.count + 1) { i in
            let reply = i == ids.count ? front()
                : (try? Self.describe(camera.display(ids[i], after: lastAct, maxWidth: small ? 1280 : 1600), quality: small ? 0.4 : 0.6, withhold: false)) ?? [:]
            results.change { $0[i] = reply }
        }
        let done = results.value, pictures = ids.indices.compactMap { done[$0]?.isEmpty == false ? done[$0] : nil }
        return pictures.isEmpty ? nil : View(started: started, displays: ids, pictures: pictures, front: done[ids.count] ?? [:])
    }
    /// What `see` says about the front window, with the page's address when it's a browser.
    private func front() -> [String: Any] {
        var reply = reply(to: Data(#"{"message":"see"}"#.utf8), from: .riff)
        guard var described = reply["window"] as? [String: Any], let id = described["id"] as? CGWindowID, let window = Window.find(id),
              let element = reader.element(for: window), let address = Address.of(element, pid: window.pid) else { return reply }
        described["url"] = address
        reply["window"] = described
        return reply
    }
    /// The session is over: no live pictures, and none kept.
    func rest() { guiding.change { $0 += 1 }; camera.forget() }

    /// Where a control is, once what's on screen there has been checked to be that control. For `reading`, a clear layer over the whole page doesn't matter,
    /// such as an ad's or Riff's own page ink. He sees through it.
    private func spot(_ id: String, tries: Int = 3, reading: Bool = false) throws -> CGRect {
        guard let record = reader.registry[id] else { throw Refusal("\(id) is gone.") }
        var wrong = "\(id) is gone."
        for attempt in 0..<tries {
            if attempt > 0 { Signals.shared.wait(0.12) }
            reader.freshen(record.pid, record.facts.center)
            guard let (facts, children) = Facts.read(record.element) else { continue }
            guard facts.role == record.facts.role, facts.label == record.facts.label else { wrong = "\(id) is now something else: \(Registry.quote(reader.name(facts, children)))."; continue }
            // Chrome gives what's scrolled away a sliver at the window's edge.
            guard facts.frame.width > 0, facts.frame.height > (reading ? 7 : 0), let window = Window.find(record.window) else { wrong = "\(id) isn't on the screen."; continue }
            let seen = facts.frame.intersection(window.frame), middle = CGPoint(x: seen.midX, y: seen.midY)
            guard !seen.isNull, window.onScreen, let top = Window.top(at: middle), top.pid == record.pid else { wrong = "\(id) \(Registry.quote(record.text)) is covered or off the screen. Show him how to get to it instead."; continue }
            if let hit = hands.control(at: middle, in: window), !hands.related(hit, record.element), !(reading && clear(hit, over: window)) { wrong = "Something else is on top of \(id) \(Registry.quote(record.text))."; continue }
            return seen
        }
        throw Refusal(wrong)
    }

    private func clear(_ element: Element, over window: Window) -> Bool {
        guard let (facts, children) = Facts.read(element) else { return false }
        return [kAXGroupRole, kAXImageRole].contains(facts.role) && facts.label.isEmpty && children.isEmpty && facts.frame.width > window.frame.width * 0.8 && facts.frame.height > window.frame.height * 0.6
    }

    // MARK: Notes on the screen

    /// Notes stop being written, and come down, as soon as he stops it. Other drawings stay.
    func dropNotes() {
        guard Overlay.shared.noted else { return }
        guiding.change { $0 += 1 }
        Overlay.shared.clear()
    }
    /// Until he has read what's there. False when he stopped it or something else took its place.
    private func finishReading(quick: Bool, _ mine: Int, _ stops: Int) -> Bool {
        while guiding.value == mine, Watch.shared.stops == stops {
            let left = Overlay.shared.read(quick: quick) - now()
            if left <= 0 { return true }
            Signals.shared.wait(min(0.1, left))
        }
        return false
    }
    /// Notes come over several calls. This is what `guiding` was after the last one, and how many in a row were behind another window.
    /// If `guiding` has moved on since, he scrolled away or took them down, and going on would pull the page back from him.
    private let tour = Locked((mine: 0, hidden: 0))
    /// Writes each note beside its subject. One about something scrolled out of view waits until he has read the others, then goes there.
    private func note(_ marks: [Mark], quick: Bool, _ stops: Int) throws -> [String: Any] {
        guard !marks.isEmpty else { throw Refusal("Say what the notes are about.") }
        var wrong: [String] = [], picture: Picture?, blank: Blank?, drawn = 0, moved = false, (mine, hidden) = tour.value
        guard guiding.value == mine else { return ["drawn": 0, "error": "The page moved, so the notes came down."] }
        defer { tour.value = (mine, hidden) }
        for mark in marks {
            guard case .id(let id)? = mark.on, let text = mark.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { wrong.append("A note needs a control id and its words."); continue }
            guard let record = reader.registry[id] else { wrong.append("\(id) is gone."); continue }
            var at = CGRect.null
            do { at = try spot(id, tries: 1, reading: true) } catch let refusal as Refusal {
                // Only what's scrolled away, or under a bar of its own page, is worth scrolling for.
                guard let now = Facts.read(record.element)?.facts, now.role == record.facts.role, now.label == record.facts.label else { wrong.append(refusal.why); continue }
                do {
                    guard finishReading(quick: quick, mine, stops) else { break }
                    mine = guiding.changed { $0 += 1 }  // so nothing still watching the last notes takes down the next
                    Overlay.shared.clear()
                    try bring(record)
                    (picture, moved) = (nil, true)
                    at = try spot(id, reading: true)
                } catch let refusal as Refusal {
                    wrong.append(refusal.why)
                    hidden += refusal.why.contains("is covered") ? 1 : 0
                    if hidden > 1 { wrong.append("Another window is in front."); break }
                    continue
                }
            }
            guard let window = Window.find(record.window), let display = Camera.displays().first(where: { CGDisplayBounds($0).contains(CGPoint(x: at.midX, y: at.midY)) }) else { wrong.append("\(id) isn't on a screen."); continue }
            if picture?.display != display {
                let p = try camera.display(display, after: moved ? now() - 0.02 : 0)
                (picture, blank) = (p, Blank(pixels: p.pixels, width: p.width, height: p.height, row: p.row, scale: p.scale, origin: p.origin, covered: Overlay.shared.covered))
            }
            // A long row or block: point at where it starts, not its middle.
            if at.height > 90 { at.size.height = 60 }
            guard guiding.value == mine, Watch.shared.stops == stops else { break }
            let first = !Overlay.shared.noted
            Overlay.shared.note(text, on: at, in: window.frame, blank!, color: mark.color.map { Overlay.color($0) }, quick: quick)
            (drawn, hidden) = (drawn + 1, 0)
            if first { follow(record, at, window, mine) }
        }
        if Watch.shared.stops != stops { wrong = ["Stopped."] } else if guiding.value != mine { wrong = ["The page moved, so the notes came down."] }
        var reply: [String: Any] = ["drawn": drawn]
        if !wrong.isEmpty { reply["error"] = wrong.joined(separator: " ") }
        return reply
    }
    /// Scrolls it into view, near the top, so what comes after it is on the same screen.
    private func bring(_ record: Registry.Record) throws {
        guard let window = Window.find(record.window), window.onScreen else { throw Refusal("\(record.id) isn't on the screen.") }
        func still() -> CGRect? {
            var last = CGRect.null
            let end = now() + 1.2
            while now() < end {
                Signals.shared.wait(0.06)
                reader.freshen(record.pid, CGPoint(x: window.frame.midX, y: window.frame.midY))
                guard let frame = Facts.read(record.element)?.facts.frame else { return nil }
                if frame == last, frame.height > 2 { return frame }
                last = frame
            }
            return last.isNull ? nil : last
        }
        guard record.element.perform("AXScrollToVisible") == .success, let frame = still() else { throw Refusal("\(record.id) \(Registry.quote(record.text)) can't be scrolled to. Scroll there first.") }
        let away = frame.minY - (window.frame.minY + window.frame.height * 0.24)
        guard abs(away) > 60, reader.isWeb(record.pid) else { return }
        let middle = CGPoint(x: window.frame.midX, y: window.frame.midY)
        Input.wheel(0, Int32(max(-4000, min(4000, away))), at: middle, route: .window(record.pid, window.id, window.frame.origin))
        _ = still()
    }
    /// Notes about something that has moved or gone are wrong, so they go too.
    private func follow(_ record: Registry.Record, _ frame: CGRect, _ window: Window, _ mine: Int) {
        DispatchQueue.global(qos: .utility).async { [self] in
            var misses = 0
            while guiding.value == mine, Overlay.shared.noted {
                Thread.sleep(forTimeInterval: 0.15)
                guard let now = Facts.read(record.element)?.facts.frame.intersection(window.frame), !now.isNull, abs(now.minY - frame.minY) < 8, abs(now.minX - frame.minX) < 8,
                      let top = Window.top(at: CGPoint(x: now.midX, y: now.midY)), top.id == window.id else { misses += 1; if misses > 1 { break }; continue }
                misses = 0
            }
            if misses > 1, guiding.value == mine { guiding.change { $0 += 1 }; Overlay.shared.clear() }
        }
    }

    // MARK: Showing him the way

    /// Goes up with each drawing, so an older guide knows it's over.
    private let guiding = Locked(0)
    /// Circles the first thing to press, then the next one as soon as he has pressed it.
    private func guide(_ mark: Mark, _ on: Place, _ seconds: Double, _ mine: Int) throws -> [String: Any] {
        var pid: pid_t = 0, path: [String] = [], steps = 2
        if case .menu(let items, let app) = on {
            guard !items.isEmpty else { throw Refusal("Say which menu item.") }
            pid = try app.map { try hands.running($0).processIdentifier } ?? frontApp()?.processIdentifier ?? 0
            guard frontApp()?.processIdentifier == pid else { throw Refusal("\(Safety.name(pid)) isn't in front, so its menus aren't showing.") }
            (path, steps) = (items, items.count)
        }
        func flat(_ text: String) -> String { text.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces) }
        func item(_ name: String, in parent: Element?) throws -> Element {
            var children = parent?.children ?? []
            if children.count == 1, children[0].string(kAXRoleAttribute) == kAXMenuRole { children = children[0].children }
            guard let next = children.first(where: { flat($0.string(kAXTitleAttribute) ?? "") == flat(name) }) else { throw Refusal("There's no \(path.joined(separator: " > ")) menu item.") }
            return next
        }
        // All of the way there has to exist before he's sent along it.
        if !path.isEmpty { _ = try path.reduce(Element.app(pid).element(kAXMenuBarAttribute)) { try item($1, in: $0) } }
        var before: Set<String>?
        if case .id(let id) = on {
            guard let record = reader.registry[id] else { throw Refusal("\(id) is gone.") }
            pid = record.pid
            guard frontApp()?.processIdentifier == pid else { throw Refusal("\(Safety.name(pid)) isn't in front.") }
            if record.element.bool(kAXExpandedAttribute) != true { before = Window.find(record.window).flatMap { reader.read($0, milliseconds: 200, keep: false) }.map { Set($0.records.map(\.id)) } }
        }
        /// How far he has got, and where the next thing is.
        func place() throws -> (Int, CGRect) {
            if path.isEmpty {
                guard case .id(let id) = on, let record = reader.registry[id] else { throw Refusal("Draw on an ID or a menu.") }
                Signals.shared.watch(record.pid)
                if let menu = record.element.children.first(where: { $0.string(kAXRoleAttribute) == kAXMenuRole }), let item = menu.children.first(where: { flat($0.string(kAXTitleAttribute) ?? "") == flat(mark.then!) }), let frame = Facts.read(item)?.facts.frame, frame.width > 0, frame.height > 0 { return (1, frame) }
                // Only once it's open, and only something that wasn't there before: the same words elsewhere in the window aren't its choice.
                if record.element.bool(kAXExpandedAttribute) == true, let window = Window.find(record.window) {
                    let found = reader.read(window, milliseconds: 200, keep: false)?.records.filter { $0.id != id && before?.contains($0.id) != true && !$0.facts.text && flat($0.text) == flat(mark.then!) } ?? []
                    // A choice and the words inside it are one thing.
                    if let outer = found.first(where: { outer in found.allSatisfy { outer.facts.frame.insetBy(dx: -2, dy: -2).contains($0.facts.center) } }) { return (1, outer.facts.frame) }
                }
                return (0, try spot(id))
            }
            Signals.shared.watch(pid)
            var here = Element.app(pid).element(kAXMenuBarAttribute), found: (Int, CGRect)?
            for (i, name) in path.enumerated() {
                let next = try item(name, in: here)
                guard let facts = Facts.read(next)?.facts else { throw Refusal("There's no \(path.joined(separator: " > ")) menu item.") }
                found = (i, facts.frame)
                if !facts.selected { break }  // its menu is shut
                here = next
            }
            return found!
        }
        @Sendable func draw(_ rect: CGRect) {
            let last = Overlay.Shape(kind: mark.shape, rect: rect, from: nil, points: [], text: mark.text ?? "", color: Overlay.color(mark.color), width: max(1, min(20, mark.width ?? 4)))
            Overlay.shared.clear()
            Overlay.shared.draw([last], seconds: seconds)
        }
        var (step, rect) = try place()
        draw(rect)
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let end = now() + seconds
            while now() < end {
                Signals.shared.wait(0.2)
                guard guiding.value == mine else { return }
                guard frontApp()?.processIdentifier == pid else { return Overlay.shared.clear() }  // he went elsewhere
                let next = try? place()
                guard guiding.value == mine else { return live.tidy() }  // the session may have ended while this read
                if let next, next.0 == step, next.1 == rect { continue }
                // He got as far as the last one, and it has gone away: he's done.
                guard let next, !(step == steps - 1 && next.0 < step) else { if step == steps - 1 || next == nil { Overlay.shared.clear() }; return }
                (step, rect) = next
                onMain { if guiding.value == mine { draw(rect) } }
            }
        }
        return ["drawn": 1, "steps": steps]
    }

    private func shape(_ mark: Mark) throws -> Overlay.Shape {
        func rect(_ place: Place) throws -> CGRect {
            switch place {
            case .id(let id): return try spot(id)
            case .find, .menu: throw Refusal("Draw on an ID or a spot in a picture.")
            case .spot(let picture, let x, let y):
                guard let point = camera[picture]?.screenPoint(x, y) else { throw Refusal("\(Int(x)),\(Int(y)) isn't in \(picture).") }
                return CGRect(x: point.x - 12, y: point.y - 12, width: 24, height: 24)
            }
        }
        let points = try (mark.points ?? []).map { pair -> CGPoint in
            guard pair.count == 2 else { throw Refusal("A point needs two numbers.") }
            guard let id = mark.picture else { return CGPoint(x: pair[0], y: pair[1]) }
            guard let point = camera[id]?.screenPoint(pair[0], pair[1]) else { throw Refusal("A point is outside \(id).") }
            return point
        }
        guard mark.on != nil || !points.isEmpty else { throw Refusal("Say where to draw the \(mark.shape).") }
        let area = try mark.on.map(rect) ?? CGRect(origin: points[0], size: .zero)
        let from = try mark.from.map(rect).map { CGPoint(x: $0.midX, y: $0.midY) }
        return Overlay.Shape(kind: mark.shape, rect: area, from: from, points: points, text: mark.text ?? "", color: Overlay.color(mark.color), width: max(1, min(20, mark.width ?? 4)))
    }

    private static func pair(_ point: CGPoint) -> [Int] { [Int(point.x), Int(point.y)] }
    private static func box(_ r: CGRect) -> [Int] { [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)] }
    private static func describe(_ w: Window) -> [String: Any] { ["id": w.id, "app": w.app, "pid": w.pid, "title": w.title, "frame": box(w.frame), "onScreen": w.onScreen] }
    private static func describe(_ p: Picture, quality: Double?, withhold: Bool) throws -> [String: Any] {
        guard let jpeg = p.jpeg(quality: quality ?? 0.7) else { throw Refusal("The picture couldn't be made.") }
        var reply: [String: Any] = ["picture": p.id, "width": p.shownSize.0, "height": p.shownSize.1, "pointer": pair(p.pointer), "bytes": jpeg.count, "captured": p.capturedAt.timeIntervalSince1970,
                                    "pointerInPicture": pair(CGPoint(x: (p.pointer.x - p.origin.x) * p.shown, y: (p.pointer.y - p.origin.y) * p.shown))]
        if let display = p.display { reply["display"] = display }
        if !withhold {
            reply["jpeg"] = jpeg.base64EncodedString()
            if let window = p.window { reply["window"] = describe(window) }
        }
        return reply
    }
}

#if RIFF_TEST
/// Test builds only. Checks who is asking, and which windows belong to the test.
enum Signature {
    private static func check(_ code: SecCode, _ id: String) -> Bool {
        var requirement: SecRequirement?
        let text = "identifier \(id) and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"8XN2782H4M\""
        return SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess && SecCodeCheckValidity(code, [], requirement) == errSecSuccess
    }
    private static func code(_ attributes: [CFString: Any]) -> SecCode? {
        var code: SecCode?
        return SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &code) == errSecSuccess ? code : nil
    }

    static func caller(_ socket: Int32) -> Control.Caller? {
        var token = audit_token_t(), size = socklen_t(MemoryLayout<audit_token_t>.size), uid = uid_t(), gid = gid_t()
        guard getpeereid(socket, &uid, &gid) == 0, uid == getuid(), getsockopt(socket, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              let code = code([kSecGuestAttributeAudit: Data(bytes: &token, count: Int(size))]) else { return nil }
        if check(code, "\"io.ax0s.riff\"") { return .riff }
        return check(code, "\"io.ax0s.riff.test\"") ? .test : nil
    }

    private static let known = Locked<[pid_t: (launched: Date, test: Bool)]>([:])
    static func isTest(_ pid: pid_t) -> Bool {
        guard let launched = NSRunningApplication(processIdentifier: pid)?.launchDate else { return false }
        if let seen = known.value[pid], seen.launched == launched { return seen.test }
        let test = code([kSecGuestAttributePid: pid]).map { code in ["a", "b", "web"].contains { check(code, "\"io.ax0s.riff.test.\($0)\"") } } ?? false
        known.value[pid] = (launched, test)
        return test
    }
}

/// A socket in Riff's own folder, open only to this user and only to programs signed as Riff. One JSON message per line.
final class Server: @unchecked Sendable {
    private let answer: (Data, Control.Caller) -> Data
    private let queue = DispatchQueue(label: "riff.server", qos: .userInteractive, attributes: .concurrent)
    static let path = URL.applicationSupportDirectory.appending(path: "Riff/control.sock").path

    init?(_ answer: @escaping (Data, Control.Caller) -> Data) {
        self.answer = answer
        let folder = (Self.path as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        chmod(folder, 0o700)
        unlink(Self.path)
        let listener = socket(AF_UNIX, SOCK_STREAM, 0)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        guard listener >= 0, Self.path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Self.path.utf8) }
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard bound == 0, chmod(Self.path, 0o600) == 0, listen(listener, 4) == 0 else { close(listener); return nil }
        let thread = Thread { [self] in
            while true {
                let client = accept(listener, nil, nil)
                if client < 0 { if errno == EINTR || errno == ECONNABORTED { continue }; return }
                var on: Int32 = 1
                setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
                guard let caller = Signature.caller(client) else { close(client); continue }
                Thread { self.serve(client, caller) }.start()
            }
        }
        thread.name = "riff.server"
        thread.start()
    }

    private func serve(_ client: Int32, _ caller: Control.Caller) {
        let write = NSLock(), open = DispatchGroup()
        var waiting = Data(), chunk = [UInt8](repeating: 0, count: 65536)
        while waiting.count < 4_000_000 {
            let count = read(client, &chunk, chunk.count)
            if count <= 0 { break }
            waiting.append(contentsOf: chunk[0..<count])
            while let end = waiting.firstIndex(of: 10) {
                let line = Data(waiting[waiting.startIndex..<end])
                waiting = Data(waiting[(end + 1)...])
                // Each message runs on its own, so "stop" gets through while steps are running.
                queue.async(group: open) { [self] in
                    let reply = answer(line, caller) + [10]
                    write.lock()
                    reply.withUnsafeBytes { bytes in
                        var sent = 0
                        while sent < bytes.count { let n = Darwin.write(client, bytes.baseAddress! + sent, bytes.count - sent); if n <= 0 { break }; sent += n }
                    }
                    write.unlock()
                }
            }
        }
        // A caller that goes away mid-job isn't there to see the result.
        if open.wait(timeout: .now() + 0.05) == .timedOut { Watch.shared.stop(); open.wait() }
        close(client)
    }
}
#endif
