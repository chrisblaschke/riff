import AppKit
import ApplicationServices
import Carbon

/// Runs one list of steps at a time.
final class Hands: @unchecked Sendable {
    let reader: Reader, camera: Camera, live: Live
    private let turn = NSLock()
    init(reader: Reader, camera: Camera, live: Live) { self.reader = reader; self.camera = camera; self.live = live }

    /// What a step points at, checked against what Astra saw.
    struct Target {
        let pid: pid_t, window: Window?
        var point: CGPoint
        var element: Element?, facts: Facts?, text = "", id: String?
        var picture: Picture?                            // the one Astra pointed into, as it looks now
        var place: String?                               // that spot, as the step gave it
        var sight: Picture?                              // the window by itself, when its words were read
        var route: Input.Route { window.map { .window(pid, $0.id, $0.frame.origin) } ?? .real }
        var web = false, seenWords = ""

        var isText: Bool { facts?.text == true }
        /// Something with a name Riff can read, or a text field, which only takes the caret.
        /// A name only in the app's code, such as "paper Plane", isn't one he or Riff can go by.
        var named: Bool { isText || !text.isEmpty && !(facts?.label.isEmpty == true && text == facts?.code) }
        var names: [String] { ([text, seenWords] + (element?.names ?? [])).filter { !$0.isEmpty } }
        /// For the panel: only what Riff read, never what Astra said.
        var described: String {
            if isText { return text.isEmpty ? "a text field" : "the field \(Registry.quote(text))" }
            if text.isEmpty { return seenWords.isEmpty ? "a spot with no readable name" : "a spot that shows \(Registry.quote(seenWords))" }
            let differs = !seenWords.isEmpty && !seenWords.lowercased().contains(text.lowercased()) && !text.lowercased().contains(seenWords.lowercased())
            return Registry.quote(text) + (differs ? " (it shows \(Registry.quote(seenWords)))" : "")
        }
    }
    /// Something changed before this step acted, so start it over with a fresh target.
    struct Again: Error { let refusal: Refusal }

    /// The state of one request: whose turn it is, and what to put back afterwards.
    final class Job {
        let allows: (pid_t) -> Bool, ifBusy: String, stops: Int
        var since: TimeInterval                          // his input after this counts
        var authorized = false                           // set by `authorize`, for one step
        var focus: (pid: pid_t?, window: CGWindowID?)    // what has to stay in front for this step
        var cleared: (step: String, scenes: [Scene], spots: [String: Approvals.Spot])?      // an approval already used by the step being retried
        var copied: Int?  // clipboard generation confirmed by Copy in this batch
        var awake: [pid_t: CGWindowID] = [:]             // apps told they are active
        var pointerHome: CGPoint?, frontHome: pid_t?, frontTaken: pid_t?
        var tookFront = false, movedPointer = false, waited = 0.0
        var patience = 15.0                              // seconds of waiting for him left in this request; the server gives up at 25
        var window: Window?                              // where the last control was, for steps that don't say
        var busy: pid_t?                                 // the app this step works in, once that's known
        var home = frontApp()?.processIdentifier         // the app he left in front
        init(ifBusy: String, arrived: TimeInterval, stops: Int, allows: @escaping (pid_t) -> Bool) { (self.ifBusy, since, self.stops, self.allows) = (ifBusy, arrived, stops, allows) }

        var userActed: Bool { Watch.shared.lastInput > since }
        var stopAsked: Bool { Watch.shared.stops != stops || !Watch.shared.working }
        /// Whether what he's doing gets in the way of this step. With "wait", moving the mouse only matters to a step that needs the
        /// real pointer or the front, and his keys and clicks only matter in the app Riff is working in.
        func inTheWay(real: Bool = false) -> Bool {
            switch ifBusy {
            case "wait": real ? userActed : Watch.shared.lastPress > since && busy != nil && frontApp()?.processIdentifier == busy
            case "continue": real && userActed
            default: userActed
            }
        }
        /// True when Riff can't go on right now, in the middle of a step.
        func mustStop(real: Bool = false) -> Bool { stopAsked || inTheWay(real: real) }
        /// Only Stop ends a request. Anything else he does fails the step, and Riff looks again and carries on.
        var over: Bool { stopAsked || (ifBusy == "stop" && userActed) }
        func broke(_ why: String) -> Refusal { over ? Refusal("Stopped.", status: "stopped") : Refusal(why) }

        /// Called before a step starts. Waits for him when asked to.
        func check(real: Bool = false) throws {
            if !Watch.shared.working { throw Refusal("Riff can't see whether the user is using the Mac, so it stopped.", status: "stopped") }
            if stopAsked { throw Refusal("Stopped.", status: "stopped") }
            guard inTheWay(real: real) else { return }
            guard ifBusy == "wait" else { throw Refusal("The user is using the Mac.", status: "stopped") }
            let began = now(), deadline = began + patience
            defer { patience -= now() - began }
            while now() - (real ? Watch.shared.lastInput : Watch.shared.lastPress) < 0.7 {
                if stopAsked { throw Refusal("Stopped.", status: "stopped") }
                if now() > deadline { throw broke("He has been busy there for a while, so this step hasn't been done yet.") }
                Signals.shared.wait(0.1)
            }
            // The pointer and the front are where he left them now, so there's nothing of his to put back.
            (pointerHome, frontHome, frontTaken, home) = (nil, nil, nil, frontApp()?.processIdentifier)
            since = now()
            waited += since - began
        }

        /// The last thing before every action. Nothing is sent unless the step passed `authorize` and nobody has said stop.
        func go(real: Bool = false) throws {
            guard authorized else { throw Refusal("This step wasn't checked, so Riff didn't do it.") }
            try hold(real: real)
            try still()
        }
        /// A step chosen without a model was right for one window. In front of anything else it's over, not done again.
        func still() throws {
            guard focus.pid != nil || focus.window != nil else { return }
            let front = frontApp()?.processIdentifier
            guard let front, focus.pid == nil || focus.pid == front,
                  focus.window == nil || Element.app(front).element(kAXFocusedWindowAttribute).flatMap({ Private.windowID($0.ax) }) == focus.window else { throw Refusal("Something else is in front now.", status: "stopped") }
        }
        /// The same for getting ready to act. If he's been busy, the target may have changed, so the step starts over.
        func hold(real: Bool = false) throws {
            guard mustStop(real: real) else { return }
            try check(real: real)
            throw Again(refusal: broke("He keeps using that app, so this step hasn't been done yet."))
        }
    }

    func run(_ work: Work, arrived: TimeInterval, stops: Int, allows: @escaping (pid_t) -> Bool) -> Report {
        // Watch from the moment it arrives, so Stop or his input also cancels work still waiting its turn.
        Watch.shared.begin()
        defer { Watch.shared.end() }
        turn.lock()
        defer { turn.unlock() }
        guard Watch.shared.working else {
            return Report(status: "failed", outcomes: [Outcome(step: 0, act: "", status: "failed", why: "Riff can't watch for the user's input, so it won't act.", ms: 0)], left: work.steps.count)
        }
        let job = Job(ifBusy: work.ifBusy ?? "stop", arrived: arrived, stops: stops, allows: allows)
        Overlay.shared.working(true)
        defer { putBack(job); Overlay.shared.working(false) }
        var outcomes: [Outcome] = []
        func top() -> Window? { Window.list().first { $0.layer == 0 } }
        var above = top()
        for (index, step) in work.steps.enumerated() {
            let start = now()
            var outcome = Outcome(step: index, act: step.act, status: "failed", ms: 0)
            (job.tookFront, job.movedPointer, job.waited) = (false, false, 0)
            do {
                job.cleared = nil
                job.focus = (step.focusPid, step.focusWindow)
                for attempt in 1... {
                    (job.authorized, job.window, job.busy) = (false, attempt == 1 ? job.window : nil, nil)
                    try job.check()
                    do { try perform(step, job, &outcome); break } catch let again as Again {
                        if attempt == 5 { throw again.refusal }
                    }
                }
            } catch let refusal as Refusal {
                (outcome.status, outcome.why) = (refusal.status, refusal.why)
                if refusal.status == "needs front" { (outcome.status, outcome.needsFront) = ("failed", true) }
            } catch { outcome.why = error.localizedDescription }
            if let window = job.window { reader.registry.setLook(window.id, nil) }  // Riff's own change isn't a surprise
            if job.tookFront { outcome.tookFront = true }
            if !job.tookFront, let front = frontApp()?.processIdentifier, front != job.home, job.frontTaken == nil, front == job.window?.pid {
                // The app came forward by itself, which some do after opening a dialog.
                (outcome.tookFront, job.frontHome, job.frontTaken) = (true, job.home, front)
            }
            if job.movedPointer { outcome.movedPointer = true }
            outcome.ms = ((now() - start - job.waited) * 1000).tenths
            let highest = top()
            if let highest, highest.id != above?.id, highest.pid == job.window?.pid, !job.tookFront { outcome.windowRose = true }
            above = highest
            if job.waited > 0 { outcome.waitedMs = (job.waited * 1000).tenths }
            outcomes.append(outcome)
            if outcome.status == "stopped" || (outcome.status != "done" && work.keepGoing != true) { break }
            if let rate = work.perMinute, rate > 0, index < work.steps.count - 1 {
                let next = start + 60 / rate
                while now() < next, !job.mustStop() { Signals.shared.wait(next - now()) }
            }
        }
        let last = outcomes.last?.status ?? "done"
        var report = Report(status: outcomes.first { $0.status != "done" }?.status ?? "done", outcomes: outcomes, left: work.steps.count - outcomes.count)
        if last == "stopped" {
            report.status = "stopped"
            report.stoppedAfterMs = ((now() - max(Watch.shared.lastInput, Watch.shared.lastStop)) * 1000).tenths
        }
        return report
    }

    /// Hands back whatever was borrowed, unless the user has moved on.
    private func putBack(_ job: Job) {
        for (pid, window) in job.awake { _ = Private.setActive(false, pid: pid, window: window) }
        if let home = job.pointerHome, !job.userActed {
            CGWarpMouseCursorPosition(home)
            CGAssociateMouseAndMouseCursorPosition(1)
            Watch.shared.pointerPutBack()
        }
        if let home = job.frontHome, let taken = job.frontTaken, !job.userActed, frontApp()?.processIdentifier == taken {
            _ = Element.app(home).set(kAXFrontmostAttribute, kCFBooleanTrue)
        }
    }

    // MARK: Finding the target

    func permit(_ pid: pid_t, _ job: Job) throws {
        if let why = Safety.refusal(pid: pid) { throw Refusal(why) }
        if !job.allows(pid) { throw Refusal("This caller may not use \(Safety.name(pid)).") }
    }

    /// The window a step means: the one it names, the app's front window, or the one in front.
    func window(_ step: Step, _ job: Job?) throws -> Window {
        let window = try find(step, job)
        job?.busy = window.pid
        return window
    }
    private func find(_ step: Step, _ job: Job?) throws -> Window {
        if let id = step.window {
            guard let window = Window.find(id) else { throw Refusal("Window \(id) is gone.") }
            return window
        }
        let pid: pid_t
        if let name = step.app { pid = try running(name).processIdentifier }
        else if let window = job?.window, let fresh = Window.find(window.id) { return fresh }
        else if let front = frontApp()?.processIdentifier { pid = front }
        else { throw Refusal("No app is in front.") }
        do { return try main(pid) } catch {
            if let window = Self.standIn(pid) { return window }
            throw error
        }
    }
    /// Some apps are only a launcher, and their window belongs to a copy of Chrome that they started themselves.
    private static func standIn(_ pid: pid_t) -> Window? {
        Window.list().first { $0.layer == 0 && $0.pid != pid && $0.frame.height > 60 && parent($0.pid) == pid }
    }
    private static func parent(_ pid: pid_t) -> pid_t? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? pid_t(info.pbi_ppid) : nil
    }
    func main(_ pid: pid_t) throws -> Window {
        let app = Element.app(pid)
        if let element = app.element(kAXFocusedWindowAttribute) ?? app.element(kAXMainWindowAttribute), let id = Private.windowID(element.ax), let window = Window.find(id) { return window }
        guard let window = Window.list().first(where: { $0.pid == pid && $0.layer == 0 }) ?? Window.list(all: true).first(where: { $0.pid == pid && $0.layer == 0 && $0.frame.height > 60 })
        else { throw Refusal("\(Safety.name(pid)) has no open window.") }
        return window
    }
    func running(_ name: String) throws -> NSRunningApplication {
        let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
        let wanted = name.lowercased()
        // With two copies open, he means the one in front.
        if let front = frontApp(), front.localizedName?.lowercased() == wanted { return front }
        guard let app = apps.first(where: { $0.bundleIdentifier?.lowercased() == wanted || "\($0.processIdentifier)" == name })
            ?? apps.first(where: { $0.localizedName?.lowercased() == wanted && $0.activationPolicy != .prohibited })
        else { throw Refusal("\(name) isn't running.") }
        return app
    }

    func target(_ place: Place, _ step: Step, _ job: Job) throws -> Target {
        switch place {
        case .id(let id):
            let target = try known(id, job)
            // For a drag, it's about what gets picked up.
            if let expect = step.expect, case .id(id)? = step.on ?? step.from { try same(target, target.id ?? id, expect) }
            return target
        case .menu: throw Refusal("Use a menu step for that.")
        case .find(let text, let role):
            let deadline = now() + 1.5
            while true {
                let window = try window(step, job)
                try permit(window.pid, job)
                Signals.shared.watch(window.pid)
                let wanted = text.lowercased()
                let all = reader.read(window)?.records.filter { role == nil || $0.facts.role.lowercased() == "ax" + role!.lowercased() } ?? []
                var found = all.filter { $0.text.lowercased() == wanted }
                if found.isEmpty, !(step.act == "drag" && Safety.bundle(window.pid) == "com.apple.finder") { found = all.filter { $0.text.lowercased().hasPrefix(wanted) || $0.text.lowercased().trimmingCharacters(in: ["…", "."]) == wanted } }
                if found.count == 1 { reader.registry.tell(found); return try known(found[0].id, job) }
                if found.count > 1 { throw Refusal("\(found.count) controls match \"\(text)\": \(found.prefix(5).map(\.line).joined(separator: "; ")).") }
                if now() > deadline { throw Refusal("I can't find \"\(text)\".") }
                if job.mustStop() { try job.check() }
                Signals.shared.wait(0.05)
            }
        case .spot(let id, let x, let y): return try spot(id, x, y, step, job)
        }
    }

    /// Whether a control still has the label the server decided on. Riff may have read it again since.
    private func same(_ target: Target, _ id: String, _ expect: String) throws {
        guard let element = target.element else { return }
        func flat(_ text: String) -> String { text.lowercased().filter { !$0.isWhitespace && $0 != "⏎" } }
        let then = flat(expect), names = reader.names(of: element, id: id, in: target.window)
        // Long labels were cut off when they were listed.
        let kept = names.map(flat).contains { then.hasSuffix("…") ? $0 == then || $0.hasPrefix(then.dropLast()) : $0 == then }
        guard kept else { throw Refusal("\(id) changed since you read it. It now says \(Registry.quote(names.first ?? "")).") }
    }
    /// Some pages draw everything again after each change. A control whose name was the only one of its kind, and still is, in the same place
    /// and with the same value, is the one he meant. A list's repeated buttons never are.
    private func redrawn(_ gone: Registry.Record) -> Registry.Record? {
        guard !gone.text.isEmpty, let window = Window.find(gone.window), window.pid == gone.pid, reader.registry.alone(gone) else { return nil }
        let reading = reader.read(window), same = (reading?.records ?? []).filter { $0.text == gone.text && $0.facts.role == gone.facts.role }
        guard reading?.complete == true, same.count == 1, same[0].facts.label == gone.facts.label, same[0].facts.value == gone.facts.value,
              hypot(same[0].facts.center.x - gone.facts.center.x, same[0].facts.center.y - gone.facts.center.y) < 3 else { return nil }
        reader.registry.tell(same)
        return same[0]
    }
    /// Rejects a control that is gone or no longer reads the way Astra saw it.
    private func known(_ given: String, _ job: Job) throws -> Target {
        guard var record = reader.registry[given] else { throw Refusal("I don't know \(given). Read the window again.") }
        try permit(record.pid, job)
        reader.freshen(record.pid, record.facts.center)
        if Facts.read(record.element) == nil { wait(0.4, job) { redrawn(record).map { record = $0 } != nil } }
        let id = record.id
        guard var facts = Facts.read(record.element)?.facts else { throw Refusal("\(id) \(Registry.quote(record.text)) is gone.") }
        let was = record.facts
        let window = Window.list().first { $0.id == record.window } ?? Window.find(record.window)
        guard window == nil || window!.pid == record.pid else { throw Refusal("\(id) is gone.") }
        var sight: Picture?
        if reader.isWeb(record.pid), let window, let look = reader.registry.look(window.id), let old = look.window, look.time >= record.time - 0.5, let fresh = try? camera.window(window, keep: false) {
            sight = fresh
            // The page looks different here but still says the same. Give it a moment to catch up.
            let then = CGPoint(x: was.center.x, y: was.center.y), here = CGPoint(x: then.x + window.frame.minX - old.frame.minX, y: then.y + window.frame.minY - old.frame.minY)
            if let difference = fresh.difference(from: look, at: here, theirs: then, radius: min(30, max(8, was.frame.height / 2))), difference > 0.03, facts == was {
                wait(0.25, job) { reader.freshen(record.pid, record.facts.center); return Facts.read(record.element).map { $0.facts != was } ?? true }
                guard let late = Facts.read(record.element)?.facts else { throw Refusal("\(id) \(Registry.quote(record.text)) is gone.") }
                facts = late
            }
        }
        if facts.role != was.role || facts.label != was.label { throw Refusal("\(id) changed since you read it. It was \(record.line).") }
        if facts.value != was.value, !facts.password { throw Refusal("\(id) changed since you read it. It now reads \(Registry.quote(facts.value)).") }
        if !facts.enabled { throw Refusal("\(id) \(Registry.quote(record.text)) is turned off.") }
        (job.window, job.busy) = (window, record.pid)
        var target = Target(pid: record.pid, window: window, point: facts.center, element: record.element, facts: facts, text: record.text, id: id, web: reader.isWeb(record.pid))
        // A page can name a button one thing and draw another, so read what it shows as well.
        if target.web, Self.controls.contains(facts.role), let sight = sight ?? window.flatMap({ try? camera.window($0, keep: false) }) {
            target.sight = sight
            target.seenWords = Safety.words(in: sight, around: target.point, inside: facts.frame)
        }
        return target
    }

    /// These don't say what is inside them.
    private static let containers: Set<String> = [kAXWindowRole, kAXGroupRole, "AXWebArea", kAXScrollAreaRole, kAXUnknownRole, kAXImageRole, kAXSplitGroupRole]
    private static let controls: Set<String> = [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXMenuItemRole, kAXDisclosureTriangleRole, "AXLink", "AXSwitch", "AXTab", "AXToggleButton"]

    private static func read(_ sight: Picture, _ target: Target) -> String {
        Safety.words(in: sight, around: target.point, inside: controls.contains(target.facts?.role ?? "") ? target.facts?.frame : nil)
    }

    /// The last look at what a step is about to touch. If it isn't what `authorize` checked, the step starts over.
    private func lastLook(_ target: Target, _ step: Step, _ job: Job) throws {
        func changed() -> Again { Again(refusal: Refusal("That keeps changing, so Riff left it alone.")) }
        guard let window = target.window else { return }
        guard let current = Window.find(window.id), current.pid == window.pid, current.frame == window.frame else { throw changed() }
        if let element = target.element, let was = target.facts {
            guard let facts = Facts.read(element)?.facts, facts.role == was.role, facts.label == was.label, facts.enabled == was.enabled, facts.password == was.password else { throw changed() }
        }
        // A spot has no identity, so look at it. This also catches something risky moving under a "moving" spot.
        guard target.picture != nil || job.cleared != nil, let old = target.sight else { return }
        if target.picture != nil, let element = target.element, control(at: target.point, in: window) != element { throw changed() }
        let sight = try camera.window(window, keep: false)
        guard sight.difference(from: old, at: target.point, theirs: target.point, radius: 60) != 0 else { return }
        if step.moving != true, sight.difference(from: old, at: target.point, theirs: target.point, radius: 14) ?? 1 > 0.25 { throw changed() }
        let words = Self.read(sight, target), risk = Safety.risk(label: words)
        if risk != Safety.risk(label: target.seenWords) || (risk != nil && words != target.seenWords) { throw changed() }
    }

    private func spot(_ id: String, _ x: Double, _ y: Double, _ step: Step, _ job: Job) throws -> Target {
        // Once he approves, compare with what he was shown when he was asked.
        let place = "\(id) \(x) \(y)", approved = (job.cleared?.spots ?? step.approval.flatMap { Approvals.shared.find($0)?.spots })?[place]
        let picture: Picture, seen: CGPoint
        if let approved { (picture, seen) = (approved.look, approved.at) } else {
            guard let given = camera[id] else { throw Refusal("I no longer have \(id). Take a new picture.") }
            guard now() - given.time < 60 else { throw Refusal("\(id) is too old. Take a new picture.") }
            guard let at = given.screenPoint(x, y) else { throw Refusal("\(Int(x)),\(Int(y)) is outside \(id).") }
            (picture, seen) = (given, at)
        }
        var point = seen, window: Window
        let fresh: Picture
        var words = ""
        let reading = DispatchGroup()
        func read(_ window: Window) {
            DispatchQueue.global(qos: .userInteractive).async(group: reading) { [self] in _ = baseline(window) }
        }
        defer { reading.wait() }
        if let was = picture.window {
            guard let current = Window.find(was.id), current.pid == was.pid else { throw Refusal("That window is gone.") }
            guard current.frame.size == was.frame.size else { throw Refusal("The window changed size since the picture. Take a new one.") }
            point.x += current.frame.minX - was.frame.minX
            point.y += current.frame.minY - was.frame.minY
            window = current
            read(window)
            fresh = try camera.again(picture)
        } else {
            guard let current = Window.top(at: point) else { throw Refusal("Nothing is at that spot.") }
            // Even when the picture is expected to change, the same window must still be there.
            guard let then = Picture.above(current, at: point, in: picture.windows), then == Picture.above(current, at: point, in: Window.list()) else {
                throw Refusal("A different window is at that spot now. Take a new picture.")
            }
            window = current
            read(window)
            fresh = try camera.again(picture)
        }
        try permit(window.pid, job)
        guard let difference = fresh.difference(from: picture, at: point, theirs: seen, radius: 14) else { throw Refusal("I can't compare that spot with the picture. Take a new one.") }
        // What he approved must still be there, even if the picture was expected to move.
        if step.moving != true || approved != nil, difference > 0.25 {
            if step.act == "drag" { throw Refusal("The spot in \(window.app) changed. Use control IDs instead: for a Finder file use app Finder, from {find: exact filename, role: textField}, to the destination field ID, front true.") }
            throw Refusal("That spot changed since the picture. Take a new one.")
        }
        (job.window, job.busy) = (window, window.pid)
        // A control may still describe itself here, which gives a surer way to act and a name for the safety check.
        reader.enableWeb(window.pid)
        var target = Target(pid: window.pid, window: window, point: point, picture: fresh, place: place, web: reader.isWeb(window.pid))
        if let element = control(at: point, in: window), let (facts, _) = Facts.read(element), facts.frame.contains(point) {
            target.element = element
            target.facts = facts
            // A window or a page around the spot doesn't say what the spot is.
            if !Self.containers.contains(facts.role) {
                target.text = facts.label.isEmpty ? (facts.text ? "" : facts.value) : facts.label
            }
        }
        let sight = fresh.window == nil ? try camera.window(window, keep: false) : fresh
        target.sight = sight
        words = Self.read(sight, target)
        reading.wait()
        target.seenWords = words
        return target
    }

    /// The control at a spot in a window. macOS runs Open and Save panels in another process, and there the app only finds the
    /// panel itself, so look inside it.
    func control(at point: CGPoint, in window: Window) -> Element? {
        guard let hit = Element.app(window.pid).hit(point) else { return nil }
        guard Private.windowID(hit.ax) == window.id || hit.window.map({ Private.windowID($0.ax).map { $0 == window.id } ?? true }) == true else { return nil }
        guard let (facts, children) = Facts.read(hit), [kAXSheetRole, kAXWindowRole].contains(facts.role), children.contains(where: { remote($0, window.pid) }) else { return hit }
        var left = 300
        func inside(_ element: Element) -> Element? {
            guard left > 0, let (facts, children) = Facts.read(element) else { return nil }
            left -= 1
            guard facts.frame.contains(point) else { return nil }
            return children.reversed().lazy.compactMap(inside).first ?? (Self.containers.contains(facts.role) ? nil : element)
        }
        return children.reversed().lazy.compactMap(inside).first ?? hit
    }
    /// Whether another process draws this, so that mouse and key events sent to the app never reach it. Accessibility does.
    private func remote(_ element: Element, _ pid: pid_t) -> Bool { Private.windowID(element.ax).map { Window.find($0)?.pid != pid } ?? false }
    /// An Open or Save panel that is up in this window.
    func panel(in window: Window) -> Bool {
        guard let top = reader.element(for: window) else { return false }
        return ([top] + top.children.filter { $0.string(kAXRoleAttribute) == kAXSheetRole }).contains { $0.children.contains { remote($0, window.pid) } }
    }

    // MARK: Doing a step

    private func perform(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        switch step.act {
        case "press", "click", "double", "right": try click(step, job, &out)
        case "hover": try hover(step, job, &out)
        case "drag": try drag(step, job, &out)
        case "burst": try burst(step, job, &out)
        case "scroll": try scroll(step, job, &out)
        case "type": try type(step, job, &out)
        case "keys": try keys(step, job, &out)
        case "menu": try menu(step, job, &out)
        case "peek": try peek(step, job, &out)
        case "command": try command(step, job, &out)
        case "open": try open(step, job, &out)
        case "switch": try switchTo(step, job, &out)
        default: throw Refusal("I don't know how to \"\(step.act)\".")
        }
    }

    /// The one check in front of every action. Nothing in this file can act until it has passed for the step.
    /// - `names`: everything the thing is called. `named` is false for an icon, a canvas or a bare spot.
    /// - `reason`: something about the action itself, such as Return in a chat.
    func authorize(_ step: Step, _ job: Job, _ doing: String, pid: pid_t, window: Window?, target: Target? = nil, from: Target? = nil, names: [String] = [], named: Bool = true, reason: String? = nil, _ out: inout Outcome) throws {
        try job.still()
        let what = (step.what ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !named, what.count < 6 { throw Refusal("Riff can't read a name for that. Add \"what\": say what it is and what will happen.") }
        let harmless = ["hover", "scroll", "open", "switch"].contains(step.act)
        var why = step.risky == true ? "Riff marked it as risky" : nil
        if why == nil, !harmless, Safety.isSecure(pid), !Safety.isOrdinary(pid, window?.title ?? "", target?.facts) { why = "it changes something in \(Safety.name(pid))" }
        why = why ?? reason ?? names.lazy.compactMap(Safety.risk(label:)).first
            ?? (step.act == "click" || step.act == "press" ? Safety.clickRisk(what) : Safety.risk(sentence: what))
        if why == nil, let element = target?.element, names.contains(where: Safety.isVague) {
            why = dialog(around: element).flatMap(Safety.risk(sentence:)).map { _ in "of what the dialog says" }
        }
        if why != nil, Safety.few {
            let words = names.contains(where: Safety.isVague) ? target?.element.flatMap(dialog(around:)) : nil
            let page = target?.web == true ? window.flatMap(reader.element(for:)).flatMap { Address.of($0, pid: pid) } : nil
            why = Safety.finalRisk(pid: pid, host: page.flatMap { URLComponents(string: $0)?.host }, title: window?.title ?? "", names: names, named: named, button: target?.facts?.role == kAXButtonRole, dialog: words, what: what, reason: reason, marked: step.risky == true, command: runs(step, target, reason))
        }
        // A step with an approval must be the one he approved, even if it looks harmless now.
        if why == nil, step.approval == nil { job.authorized = true; return }

        var plain = step
        plain.approval = nil
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        // The very controls at both ends, and what they said.
        let ends = [target, from].map { end -> String in
            guard let end else { return "" }
            let id = end.element.map { reader.registry.record($0, facts: end.facts ?? Facts(), text: end.text, pid: end.pid, window: end.window?.id ?? 0, told: false).id }
            return "\(id ?? "") \(end.text) \(end.seenWords)"
        }
        let exact = "\(String(data: try encoder.encode(plain), encoding: .utf8)!)|\(pid)|\(window?.id ?? 0)|\(ends.joined(separator: "|"))"
        var scenes = window.map { [self.scene($0, target)] } ?? []
        if let from, let other = from.window { scenes.append(self.scene(other, from)) }
        if let cleared = job.cleared, cleared.step == exact, Scene.same(cleared.scenes, scenes) { job.authorized = true; return }
        var spots: [String: Approvals.Spot] = [:]
        for end in [target, from] { if let end, let place = end.place, let picture = end.picture { spots[place] = Approvals.Spot(look: picture, at: end.point) } }
        var changed = ""
        if let token = step.approval {
            switch Approvals.shared.use(token, step: exact, scenes: scenes) {
            case .yes: (job.authorized, job.cleared) = (true, (exact, scenes, spots)); return
            case .changed: changed = " Something changed since he was last asked, or couldn't be read completely."
            case .no: break
            }
        }
        guard let why else { throw Refusal("That approval doesn't cover this. Either the step is different or something changed.") }
        let shown = "\(doing) in \(Safety.name(pid)), because \(why)"
        out.approval = Approvals.shared.ask(shown, note: what, step: exact, pid: pid, scenes: scenes, spots: spots)
        throw Refusal("\(shown), needs the user's approval.\(changed)", status: "needs approval")
    }

    /// What a terminal would run: the typed lines, the clipboard, or the line the cursor is on. Nil when the step runs nothing.
    private func runs(_ step: Step, _ target: Target?, _ reason: String?) -> String? {
        if reason == Self.pasting { return NSPasteboard.general.string(forType: .string) ?? "" }
        switch step.act {
        case "type": return step.text.flatMap { $0.contains(where: \.isNewline) ? $0 : nil }
        case "keys": return target?.element?.string(kAXValueAttribute).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).split(whereSeparator: \.isNewline).last ?? "") } ?? ""
        case "drag": return ""
        default: return nil
        }
    }
    /// The words in the dialog that holds a button, since "OK" says nothing by itself.
    private func dialog(around element: Element) -> String? {
        var step: Element? = element
        for _ in 0..<14 {
            guard let here = step, let v = here.values([kAXRoleAttribute, kAXSubroleAttribute]) else { return nil }
            let role = v[0] as? String ?? "", subrole = v[1] as? String ?? ""
            if role == kAXSheetRole || subrole.contains("Dialog") || role == "AXPopover" {
                var words: [String] = [here.string(kAXTitleAttribute) ?? ""], queue = here.children, seen = 0
                while !queue.isEmpty, seen < 80 {
                    let next = queue.removeFirst()
                    seen += 1
                    guard let (facts, children) = Facts.read(next) else { continue }
                    if !facts.text { words += [facts.label, facts.value] }
                    queue += children
                }
                return words.joined(separator: " ")
            }
            if role == kAXWindowRole { return nil }
            step = here.element(kAXParentAttribute)
        }
        return nil
    }

    /// Everything that says who and what an approval is about.
    private func scene(_ window: Window, _ target: Target?) -> Scene {
        let top = reader.element(for: window)
        let reading = top.flatMap { reader.read(window, limit: 3000, milliseconds: 2000, from: $0) }
        let records = reading?.records ?? []
        var lines = records.compactMap { Scene.line($0.facts, $0.text) }
        lines.append("document \(top?.string(kAXDocumentAttribute) ?? "")")
        if let focus = Element.app(window.pid).element(kAXFocusedUIElementAttribute), let facts = Facts.read(focus)?.facts, !facts.password {
            lines.append("selected \(focus.string(kAXSelectedTextAttribute) ?? "")")
        }
        // With nothing to read, or a spot that has no name, the picture is the only record.
        let bare = records.count < 5 || target.map { $0.picture != nil && $0.text.isEmpty } ?? false
        let picture = bare ? try? camera.window(window, keep: false) : nil
        return Scene(window: window.id, title: window.title, lines: lines.sorted(), picture: picture, complete: reading?.complete ?? true && (!bare || picture != nil) && !Scene.cutShort)
    }

    /// Where keys sent to this app would go. Refuses password fields, other windows and anything it can't tell.
    /// Given a field, waits a moment for it, since Chromium reports a move of the caret late.
    func keyboard(_ target: Target, _ step: Step, _ job: Job, expect field: Element? = nil) throws -> (element: Element, facts: Facts) {
        guard let window = target.window else { throw Refusal("There's no window for those keys.") }
        let app = Element.app(target.pid)
        try takeKeyboard(window, step, job)
        guard !IsSecureEventInputEnabled() else { throw Refusal("A password field somewhere has the keyboard. Riff doesn't type while one does.") }
        if let field {
            guard wait(0.4, job, { app.element(kAXFocusedUIElementAttribute).map { related($0, field) } ?? false }) else { throw Refusal("Another field has the keyboard, so nothing was typed.") }
        }
        guard let focus = focused(target.pid, job) else { throw Refusal("I can't tell what has the keyboard, so nothing was typed.") }
        guard let facts = Facts.read(focus)?.facts else { throw Refusal("I can't read what has the keyboard, so nothing was typed.") }
        if let holder = focus.window, let id = Private.windowID(holder.ax), id != window.id, holder.element(kAXParentAttribute).flatMap({ Private.windowID($0.ax) }) != window.id {
            throw Refusal("Another window has the keyboard, so nothing was typed.")
        }
        if facts.password { throw Refusal("A password field has the keyboard. Riff never types in those.") }
        return (focus, facts)
    }
    /// What has the keyboard. Chromium takes up to 0.3 s to say so after its window is woken.
    private func focused(_ pid: pid_t, _ job: Job) -> Element? {
        var found: Element?
        _ = wait(0.4, job) { found = Element.app(pid).element(kAXFocusedUIElementAttribute); return found != nil }
        return found
    }
    /// Makes this the window its app sends keys to, without bringing the app forward.
    private func takeKeyboard(_ window: Window, _ step: Step, _ job: Job) throws {
        let app = Element.app(window.pid)
        func holds() -> Bool {
            guard let holder = app.element(kAXFocusedWindowAttribute) else { return false }
            return [holder, holder.element(kAXParentAttribute)].compactMap { $0 }.contains { Private.windowID($0.ax) == window.id || (Private.windowID($0.ax) == nil && $0 == reader.element(for: window)) }
        }
        if !holds() {
            if frontApp()?.processIdentifier == window.pid {
                // He's using another window of this app.
                guard step.front == true else { throw Refusal("Another window of \(Safety.name(window.pid)) has the keyboard. Allow \"front\" to switch to this one.", status: "needs front") }
                if !job.authorized, step.risky == true || step.approval != nil { throw Refusal("Another window of \(Safety.name(window.pid)) has the keyboard. Switch to this one first.") }
                try job.hold(real: true)
                try raise(window, job)
            } else {
                let element = reader.element(for: window)
                try job.hold()
                _ = element?.set(kAXMainAttribute, kCFBooleanTrue)
            }
            guard wait(0.4, job, holds) else { throw Refusal("I can't tell that this window has the keyboard, so nothing was typed.") }
        }
    }
    /// The quick version, before each character: same focus, no password field, nobody said stop.
    private func still(_ focus: Element, _ target: Target, _ job: Job) throws {
        func stop() throws { if job.mustStop() { throw job.broke("He started using this app, so typing paused.") } }
        try stop()
        // Gives the app time to handle the last key, which may have moved the focus. A slow app can still take a few
        // more characters before this notices.
        Signals.shared.pause(0.005)
        let secret = focus.string(kAXSubroleAttribute) == kAXSecureTextFieldSubrole
        if secret || Element.app(target.pid).element(kAXFocusedUIElementAttribute) != focus { throw Refusal("The keyboard focus moved, so typing stopped.") }
        if IsSecureEventInputEnabled() { throw Refusal("A password field took the keyboard, so typing stopped.") }
        try stop()  // again, last, because all of that takes time
    }

    private func click(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let place = step.on else { throw Refusal("Say what to click.") }
        let target = try target(place, step, job)
        let role = target.facts?.role ?? ""
        // Picking a row, or putting the caret in a field, isn't what its words say. Long text isn't a button.
        let content = target.isText || step.act == "right" || ([kAXRowRole, kAXCellRole, kAXStaticTextRole].contains(role) && target.text.count > 40 && target.picture == nil)
        try authorize(step, job, "Clicking \(target.described)", pid: target.pid, window: target.window, target: target, names: content ? [] : target.names, named: target.named, &out)
        try press(target, step, job, &out)
    }

    /// Clicks something `authorize` has passed, by its names, for this step.
    private func press(_ target: Target, _ step: Step, _ job: Job, _ out: inout Outcome) throws {
        let role = target.facts?.role ?? ""
        Overlay.shared.point(at: target.point)
        // In a picture, only a real control stands for the whole of itself. On a canvas or a page, the exact spot matters.
        let elsewhere = target.element.map { remote($0, target.pid) || (role == kAXSheetRole && $0.children.contains { remote($0, target.pid) }) } ?? false
        let whole = target.picture == nil || Self.controls.contains(role) || elsewhere
        let count = step.act == "double" ? 2 : max(1, min(step.count ?? 1, 300))
        let flags = try step.keys.map { try Shortcut($0 + "+a").flags } ?? []
        Signals.shared.watch(target.pid)

        if whole, let element = target.element, flags.isEmpty, step.act != "double", count == 1 {
            let actions = element.actions
            let text = target.facts?.text == true
            if step.act == "right", actions.contains(kAXShowMenuAction) {
                return try act(kAXShowMenuAction, on: element, target, step, job, &out)
            }
            if step.act != "right" {
                if text, target.picture == nil {
                    // Clicking a text field by name means putting the caret in it.
                    if target.facts!.focused { out.status = "done"; out.how = "accessibility"; return }
                    let start = now()
                    try job.go()
                    _ = element.set(kAXFocusedAttribute, kCFBooleanTrue)
                    if wait(0.3, job, { Facts.read(element)?.facts.focused == true }) { return finish(&out, "accessibility", ["\(target.id ?? "it") has the caret"], start) }
                } else if actions.contains(kAXPressAction), !text {
                    return try act(kAXPressAction, on: element, target, step, job, &out)
                } else if role == kAXRowRole, element.settable(kAXSelectedAttribute) {
                    let start = now()
                    try job.go()
                    _ = element.set(kAXSelectedAttribute, kCFBooleanTrue)
                    if wait(0.3, job, { element.bool(kAXSelectedAttribute) == true }) { return finish(&out, "accessibility", ["\(target.id ?? "it") is selected"], start) }
                }
            }
        }
        if whole, step.act == "double", let element = target.element, element.actions.contains("AXOpen") { return try act("AXOpen", on: element, target, step, job, &out) }

        if elsewhere {
            // Picking a file or a folder. Its name sits inside the row that can be selected.
            var row = target.element
            for _ in 0..<6 where row != nil {
                if let here = row, step.act == "click", here.settable(kAXSelectedAttribute), here.string(kAXRoleAttribute) != kAXStaticTextRole {
                    let start = now()
                    try lastLook(target, step, job)
                    try job.go()
                    _ = here.set(kAXSelectedAttribute, kCFBooleanTrue)
                    if wait(0.4, job, { here.bool(kAXSelectedAttribute) == true }) { return finish(&out, "accessibility", ["\(Registry.quote(target.text)) is selected"], start) }
                    break
                }
                row = row?.element(kAXParentAttribute)
            }
            throw Refusal("macOS draws this Open or Save panel itself, and a click at that spot wouldn't reach it. Name one of its controls, such as {\"find\":\"Cancel\",\"role\":\"button\"}, with the app.")
        }
        // No accessibility action, so send a click to the window itself.
        guard let window = target.window else { throw Refusal("That control has no window to click in.") }
        guard window.frame.contains(target.point) else { throw Refusal("\(target.id ?? "It") is scrolled out of view.") }
        if target.picture == nil, let element = target.element, let hit = Element.app(target.pid).hit(target.point), !related(hit, element) {
            throw Refusal("Something else covers \(target.id ?? "it") in that window.")
        }
        let (before, baseline) = try look(window, target.picture)
        let button: Input.Button = step.act == "right" ? .right : .left
        try wake(target, job)
        try lastLook(target, step, job)
        try job.go()
        let start = now()
        let (down, up): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
        let gesture = DispatchTime.now().uptimeNanoseconds
        Input.mouse(.mouseMoved, target.point, button, flags: flags, time: gesture, route: target.route)
        for n in 1...count {
            if n > 1, job.mustStop() { throw job.broke("Paused after \(n - 1) of \(count) clicks, because he started using this app.") }
            Input.mouse(down, target.point, button, clicks: step.act == "double" ? n : 1, flags: flags, time: gesture, route: target.route)
            Input.mouse(up, target.point, button, clicks: step.act == "double" ? n : 1, flags: flags, time: gesture, route: target.route)
        }
        confirm(target, job, start, before: before, baseline: baseline, how: "events", focusCounts: target.facts?.text == true, &out)
    }

    func related(_ a: Element, _ b: Element) -> Bool {
        func climbs(_ from: Element, to: Element) -> Bool {
            var step: Element? = from
            for _ in 0..<12 { guard let here = step else { return false }; if here == to { return true }; step = here.element(kAXParentAttribute) }
            return false
        }
        return climbs(a, to: b) || climbs(b, to: a)
    }

    /// Lets a background app accept first clicks and keys. Skipped for the app already in front.
    func wake(_ target: Target, _ job: Job) throws {
        guard let window = target.window, frontApp()?.processIdentifier != target.pid, job.awake[target.pid] != window.id else { return }
        try job.hold()
        guard Private.setActive(true, pid: target.pid, window: window.id) else { _ = reader.element(for: window)?.set(kAXMainAttribute, kCFBooleanTrue); return }
        job.awake[target.pid] = window.id
        // The app answers accessibility on the same thread that handles the wake-up, in order.
        _ = wait(0.15, job) { Element.app(target.pid).element(kAXFocusedWindowAttribute).flatMap { Private.windowID($0.ax) } == window.id }
    }

    /// Runs an accessibility action. A button that opens a dialog can hold the call open, so it runs to one side.
    private func act(_ action: String, on element: Element, _ target: Target, _ step: Step, _ job: Job, focus: Element? = nil, _ out: inout Outcome) throws {
        let baseline = target.window.flatMap { self.baseline($0) }
        let answer = Answer()
        if element == target.element { try lastLook(target, step, job) }
        try job.go()
        let start = now()
        DispatchQueue.global(qos: .userInteractive).async {
            // An Edit command goes to whatever has the keyboard, so look once more in case that just changed.
            if let focus, Element.app(target.pid).element(kAXFocusedUIElementAttribute) != focus || IsSecureEventInputEnabled() { return answer.set(.actionUnsupported) }
            answer.set(job.mustStop() ? .actionUnsupported : element.perform(action))
        }
        confirm(target, job, start, before: nil, baseline: baseline, how: "accessibility", answer: answer, &out)
    }
    final class Answer: @unchecked Sendable {
        private let lock = NSLock()
        private var error: AXError?
        func set(_ value: AXError) { lock.lock(); error = value; lock.unlock(); Signals.shared.wake() }
        /// An error that means the app definitely didn't act.
        var refused: AXError? { lock.lock(); defer { lock.unlock() }; return error.flatMap { [.actionUnsupported, .invalidUIElement, .notImplemented, .illegalArgument, .apiDisabled].contains($0) ? $0 : nil } }
    }

    /// The window as it was just before acting, for comparing afterwards.
    private func baseline(_ window: Window) -> Reading? {
        if let last = reader.registry.last(window.id), now() - last.time < 1.5 { return last }
        return reader.read(window, milliseconds: 40)
    }

    /// The window's picture and controls together, before acting.
    func look(_ window: Window, _ picture: Picture? = nil) throws -> (Picture, Reading?) {
        var reading: Reading?
        let done = DispatchGroup()
        DispatchQueue.global(qos: .userInteractive).async(group: done) { reading = self.baseline(window) }
        let result = Result { try picture ?? camera.window(window) }
        done.wait()
        return (try result.get(), reading)
    }

    private func finish(_ out: inout Outcome, _ how: String, _ changed: [String], _ start: TimeInterval) {
        out.status = "done"; out.how = how; out.changed = changed
        out.actMs = ((now() - start) * 1000).tenths
    }

    /// Waits for something true, waking at each signal from the app.
    @discardableResult private func wait(_ seconds: TimeInterval, _ job: Job, _ test: () -> Bool) -> Bool {
        let deadline = now() + seconds
        while !test() {
            if now() > deadline || job.stopAsked { return false }
            Signals.shared.wait(0.004)
        }
        return true
    }

    /// Looks for what the action changed: the control itself, an announcement from the app, another control in the
    /// window, or the picture. If nothing shows, says so.
    private func confirm(_ target: Target, _ job: Job, _ start: TimeInterval, before: Picture?, baseline: Reading?, how: String, answer: Answer? = nil,
                         focusCounts: Bool = false, seconds: Double = 0.6, radius: CGFloat = 30, _ out: inout Outcome) {
        out.how = how
        let was = target.element == nil ? nil : target.facts, web = reader.isWeb(target.pid)
        let windows = Set(Window.list().filter { $0.pid == target.pid }.map(\.id))
        var nextLook = start + 0.012, stopped = false
        while true {
            if let error = answer?.refused {
                (out.status, out.why) = job.over ? ("stopped", "Stopped.") : ("failed", job.mustStop() ? "He was using that app just then, so this wasn't done." : "The app refused (\(error.rawValue)).")
                return
            }
            var changes: [String] = []
            if web { _ = Element.app(target.pid).hit(target.point) }
            if let element = target.element, let was {
                if let (facts, _) = Facts.read(element) {
                    if facts.value != was.value || facts.label != was.label || facts.selected != was.selected || facts.enabled != was.enabled || facts.expanded != was.expanded || (focusCounts && facts.focused && !was.focused) {
                        changes.append("changed " + reader.registry.record(element, facts: facts, text: facts.label.isEmpty ? target.text : facts.label, pid: target.pid, window: target.window?.id ?? 0).line)
                    }
                } else { changes.append("gone \(target.id ?? "") \(Registry.quote(target.text))") }
            }
            for signal in Signals.shared.since(start, pid: target.pid) {
                switch signal.name {
                case kAXWindowCreatedNotification, kAXSheetCreatedNotification: changes.append("new window \(Registry.quote(signal.element.string(kAXTitleAttribute) ?? ""))")
                case kAXMenuOpenedNotification: changes.append("a menu opened")
                case kAXValueChangedNotification where signal.element != target.element, kAXSelectedRowsChangedNotification, kAXSelectedChildrenChangedNotification, kAXRowCountChangedNotification:
                    if let (facts, _) = Facts.read(signal.element), facts.role != kAXScrollBarRole, facts.role != kAXBusyIndicatorRole {
                        changes.append("changed " + reader.registry.record(signal.element, facts: facts, text: facts.label, pid: target.pid, window: target.window?.id ?? 0).line)
                    }
                default: break
                }
            }
            if changes.isEmpty, now() >= nextLook {
                let after = Window.list().filter { $0.pid == target.pid }
                changes += after.filter { !windows.contains($0.id) }.map { "new window \(Registry.quote($0.title)) \($0.id)" }
                if let window = target.window, windows.contains(window.id), !after.contains(where: { $0.id == window.id }) { changes.append("window \(window.id) closed") }
                if changes.isEmpty, let before, let picture = try? camera.again(before, after: start),
                   let difference = picture.difference(from: before, at: target.point, theirs: target.point, radius: radius), difference > (radius > 100 ? 0.0001 : 0.01) {
                    changes.append("the picture changed\(radius > 100 ? "" : " at that spot")")
                }
                if changes.isEmpty, before == nil || now() > start + 0.08, let baseline, let window = target.window, let reading = reader.read(window, milliseconds: 60) { changes += reading.changes(since: baseline, tell: reader.registry.tell) }
                nextLook = now() + 0.005
            }
            if !changes.isEmpty {
                if stopped { out.why = "He said stop right after this step." }
                var seen = Set<String>()
                return finish(&out, how, Array(changes.filter { seen.insert($0).inserted }.prefix(12)), start)
            }
            if job.over { if stopped { break }; stopped = true; nextLook = 0; continue }
            if now() > start + seconds { break }
            Signals.shared.wait(max(0.001, min(0.01, nextLook - now())))
        }
        out.actMs = ((now() - start) * 1000).tenths
        out.status = "couldn't confirm"
        out.why = stopped ? "He said stop before the result showed." : "The app took it, but nothing visibly changed."
    }

    // MARK: Pointer work

    /// Brings a window to the front when the step allows it.
    func bringFront(_ target: Target, _ step: Step, _ job: Job, why: String) throws {
        guard let window = target.window else { throw Refusal("That has no window.") }
        if frontApp()?.processIdentifier == target.pid, Window.top(at: target.point)?.id == window.id { return }
        guard step.front == true else { throw Refusal("\(why) Allow \"front\" to bring it forward.", status: "needs front") }
        try job.go(real: true)
        if job.frontHome == nil { job.frontHome = frontApp()?.processIdentifier }
        try raise(window, job)
        guard wait(0.6, job, { Window.top(at: target.point)?.id == window.id }) else { throw Refusal("The window wouldn't come to the front.") }
    }
    private func raise(_ window: Window, _ job: Job) throws {
        job.frontTaken = window.pid
        job.tookFront = true
        if let element = reader.element(for: window) {
            try job.hold(real: true)
            _ = element.perform(kAXRaiseAction)
            try job.hold(real: true)
            _ = element.set(kAXMainAttribute, kCFBooleanTrue)
        }
        try job.hold(real: true)
        _ = Element.app(window.pid).set(kAXFrontmostAttribute, kCFBooleanTrue)
        guard wait(1, job, { frontApp()?.processIdentifier == window.pid }) else { throw Refusal("\(window.app) wouldn't come to the front.") }
    }
    func borrowPointer(_ job: Job) {
        if job.pointerHome == nil { job.pointerHome = CGEvent(source: nil)?.location }
        job.movedPointer = true
    }

    private func hover(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let place = step.on else { throw Refusal("Say what to hover over.") }
        let target = try target(place, step, job)
        guard let window = target.window else { throw Refusal("That control has no window.") }
        try authorize(step, job, "Hovering over \(target.described)", pid: target.pid, window: window, target: target, &out)
        Overlay.shared.point(at: target.point)
        Signals.shared.watch(target.pid)
        // Some Mac controls can show their hover buttons on request.
        var element = target.element
        for _ in 0..<5 {
            guard let here = element else { break }
            if here.actions.contains("AXShowAlternateUI") {
                try act("AXShowAlternateUI", on: here, target, step, job, &out)
                if out.status == "done" { return }
                break
            }
            element = here.element(kAXParentAttribute)
        }
        guard step.front == true else { throw Refusal("Hovering here needs the real pointer. Allow \"front\" to borrow it.", status: "needs front") }
        try bringFront(target, step, job, why: "Hovering needs the window in view.")
        let (before, baseline) = try look(window)
        guard Window.top(at: target.point)?.id == window.id else { throw Refusal("Something else covers that spot now.") }
        try job.go(real: true)
        borrowPointer(job)
        let start = now()
        Input.mouse(.mouseMoved, CGPoint(x: target.point.x - 3, y: target.point.y - 2), route: .real)
        Input.mouse(.mouseMoved, target.point, route: .real)
        confirm(target, job, start, before: before, baseline: baseline, how: "real pointer", seconds: 1.2, &out)
        if out.status == "couldn't confirm" { out.why = "The pointer is there, but nothing visibly changed." }
    }

    static func dropPoints(_ field: CGRect, outside source: CGRect) -> [CGPoint] {
        let r = field.insetBy(dx: 4, dy: 4)
        guard !r.isEmpty else { return [] }
        let center = CGPoint(x: r.midX, y: r.midY), covered = r.intersection(source)
        guard !covered.isNull else { return [center] }
        return [center, CGPoint(x: (covered.maxX + r.maxX) / 2, y: r.midY), CGPoint(x: (covered.minX + r.minX) / 2, y: r.midY),
                CGPoint(x: r.midX, y: (covered.maxY + r.maxY) / 2), CGPoint(x: r.midX, y: (covered.minY + r.minY) / 2)]
            .filter { !source.contains($0) && r.contains($0) }
    }

    private func drag(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let a = step.from ?? step.on, let b = step.to else { throw Refusal("Say where to drag from and to.") }
        let from = try target(a, step, job)
        var to = try target(b, step, job)
        guard let window = from.window, let end = to.window else { throw Refusal("That has no window.") }
        // Raising Finder can cover the middle of a partially visible compose field.
        // Only reposition within the very same named field, never a requested pixel.
        let fileDrop = window.id != end.id && Safety.bundle(from.pid) == "com.apple.finder" && to.id != nil && to.isText
        if fileDrop, let field = to.element, let bounds = to.facts?.frame {
            guard let p = Self.dropPoints(bounds, outside: window.frame).first(where: { p in
                Window.top(at: p)?.id == end.id && control(at: p, in: end).map { related($0, field) } == true
            }) else { throw Refusal("Expose part of the destination field outside the Finder window first.") }
            to.point = p
        }
        let bin = to.names.contains { $0.range(of: #"\b(trash|bin)\b"#, options: [.regularExpression, .caseInsensitive]) != nil }
        try authorize(step, job, "Dragging \(from.described) to \(to.described)", pid: to.pid, window: end, target: to, from: from, names: from.isText ? to.names : from.names + to.names, named: from.named && to.named,
                      reason: bin ? "it moves something to the Trash" : Safety.isTerminal(to.pid) ? "it can put a command in the terminal" : Safety.isSecure(from.pid) ? "it changes something in \(Safety.name(from.pid))" : nil, &out)
        Overlay.shared.point(at: from.point)
        Signals.shared.watch(from.pid); Signals.shared.watch(to.pid)
        // Chromium reads the real mouse button while dragging, and a drop in another app needs the real pointer.
        let real = from.web || to.web || window.id != end.id
        if real {
            try bringFront(from, step, job, why: "Dragging here needs the real pointer.")
            guard Window.top(at: to.point)?.id == end.id else { throw Refusal("The drop spot is covered.") }
        }
        let (before, baseline) = try look(end), start0 = window.id == end.id ? before : try camera.window(window)
        if !real { try wake(from, job) }
        try lastLook(from, step, job)
        try lastLook(to, step, job)
        if fileDrop {
            for t in [from, to] where t.id != nil {
                guard let w = t.window, let element = t.element, let hit = control(at: t.point, in: w), related(hit, element),
                      let f = Facts.read(element)?.facts, f.frame.contains(t.point), f.value == t.facts?.value, !f.password else {
                    throw Refusal("The file or destination field changed. Read both windows again.")
                }
            }
        }
        if real, Window.top(at: from.point)?.id != window.id || Window.top(at: to.point)?.id != end.id { throw Refusal("Something else covers that drag now.") }
        try job.go(real: real)
        if real { borrowPointer(job) }
        let route: Input.Route = real ? .real : from.route
        let start = now(), distance = hypot(to.point.x - from.point.x, to.point.y - from.point.y)
        let points = max(8, min(24, Int(distance / 16)))
        Input.mouse(.mouseMoved, from.point, route: route)
        Input.mouse(.leftMouseDown, from.point, route: route)
        /// Lets go where it started, so nothing lands by accident and no button stays down.
        func giveUp() -> Error {
            Input.mouse(.leftMouseDragged, from.point, route: route)
            Input.mouse(.leftMouseUp, from.point, route: route)
            let refusal = job.broke("He used the mouse, so the drag was put back.")
            return job.over ? refusal : Again(refusal: refusal)
        }
        for i in 1...points {
            // One move per screen refresh, or apps merge them and miss the drag.
            Signals.shared.pause(0.008)
            if job.mustStop(real: real) { throw giveUp() }
            let t = CGFloat(i) / CGFloat(points)
            let point = CGPoint(x: from.point.x + (to.point.x - from.point.x) * t, y: from.point.y + (to.point.y - from.point.y) * t)
            Input.mouse(.leftMouseDragged, point, route: route)
            Overlay.shared.point(at: point)
        }
        Signals.shared.pause(0.016)
        if job.mustStop(real: real) { throw giveUp() }
        Input.mouse(.leftMouseUp, to.point, route: route)
        confirm(to, job, start, before: before, baseline: baseline, how: real ? "real pointer" : "events", &out)
        if fileDrop, Safety.bundle(to.pid) == "com.apple.MobileSMS", let field = to.element, let was = to.facts {
            let count = was.value.filter { $0 == "\u{fffc}" }.count
            if wait(0.65, job, { (Facts.read(field)?.facts.value.filter { $0 == "\u{fffc}" }.count ?? 0) > count }) {
                finish(&out, "real pointer", ["An attachment appeared in the Messages draft."], start)
                out.why = nil
            } else {
                out.status = "couldn't confirm"; out.changed = nil
                out.why = "Check the draft for a preview before doing anything else. Don't attach it twice."
            }
        }
        if window.id == end.id, out.status != "done", let after = try? camera.window(window), let difference = after.difference(from: start0, at: from.point, theirs: from.point, radius: 20), difference > 0.02 {
            finish(&out, real ? "real pointer" : "events", ["the picture changed where the drag began"], start)
            out.why = nil
        }
    }

    private func scroll(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let by = step.by, by.count == 2, by[0] != 0 || by[1] != 0 else { throw Refusal("Say how far to scroll, as [right, down].") }
        let target: Target
        if let place = step.on { target = try self.target(place, step, job) } else {
            let window = try window(step, job)
            try permit(window.pid, job)
            let point = CGPoint(x: window.frame.midX, y: window.frame.midY)
            target = Target(pid: window.pid, window: window, point: point, element: Element.app(window.pid).hit(point), web: reader.isWeb(window.pid))
        }
        guard let window = target.window else { throw Refusal("That has no window to scroll.") }
        try authorize(step, job, "Scrolling", pid: target.pid, window: window, target: target, &out)
        Overlay.shared.point(at: target.point)
        // Mac scroll views can be moved exactly through their scroll bar.
        var element = target.element
        for _ in 0..<14 where !target.web {
            guard let here = element else { break }
            if here.string(kAXRoleAttribute) == kAXScrollAreaRole {
                let vertical = by[1] != 0, amount = vertical ? by[1] : by[0]
                if let bar = here.element(vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute), let old = bar.value(kAXValueAttribute) as? Double,
                   let view = axSize(here.value(kAXSizeAttribute)), let inside = here.elements(kAXContentsAttribute).first ?? here.children.first, let full = axSize(inside.value(kAXSizeAttribute)) {
                    let room = vertical ? full.height - view.height : full.width - view.width
                    if room > 1 {
                        if (amount > 0 && old >= 0.9999) || (amount < 0 && old <= 0.0001) { throw Refusal("It's already scrolled as far as it goes.") }
                        func place() -> Double { let p = axPoint(inside.value(kAXPositionAttribute)) ?? .zero; return vertical ? p.y : p.x }
                        let start = now(), from = place()
                        try job.go()
                        _ = bar.set(kAXValueAttribute, NSNumber(value: min(1, max(0, old + amount / room))))
                        if wait(0.3, job, { abs(place() - from) >= 1 }) {
                            // Headers make the size a little off. Measure the move and correct it once.
                            let moved = from - place(), new = bar.value(kAXValueAttribute) as? Double ?? old
                            if abs(moved - amount) > 1.5, new > 0.0001, new < 0.9999, new != old, !job.mustStop() {
                                _ = bar.set(kAXValueAttribute, NSNumber(value: min(1, max(0, old + (new - old) * amount / moved))))
                                wait(0.1, job) { abs(from - place() - amount) <= 1.5 }
                            }
                            return finish(&out, "accessibility", ["content moved \(Int((from - place()).rounded())) points"], start)
                        }
                    }
                }
                break
            }
            element = here.element(kAXParentAttribute)
        }
        // Otherwise send wheel events, and watch what was under the spot move.
        let app = Element.app(target.pid)
        let marker = app.hit(target.point), was = marker.flatMap { Facts.read($0)?.facts.frame }
        let before = try camera.window(window)
        try wake(target, job)
        try job.go()
        let start = now()
        Input.mouse(.mouseMoved, target.point, route: target.route)
        var (x, y) = (by[0], by[1])
        while abs(x) >= 1 || abs(y) >= 1 {
            if job.mustStop() { throw job.broke("He started using this app, so scrolling paused.") }
            let (dx, dy) = (max(-400, min(400, x)), max(-400, min(400, y)))
            Input.wheel(Int32(dx), Int32(dy), at: target.point, route: target.route)
            x -= dx; y -= dy
        }
        var moved = ""
        let ok = wait(0.6, job) {
            if let was, let marker, let frame = Facts.read(marker)?.facts.frame, abs(frame.minY - was.minY) + abs(frame.minX - was.minX) >= 1 {
                moved = "content moved \(Int(was.minX - frame.minX)),\(Int(was.minY - frame.minY))"
                return true
            }
            if now() - start > 0.02, let picture = try? camera.window(window), let difference = picture.difference(from: before, at: target.point, theirs: target.point, radius: 60), difference > 0.02 {
                moved = "the picture moved"
                return true
            }
            return false
        }
        if ok { return finish(&out, "events", [moved], start) }
        out.how = "events"; out.status = "couldn't confirm"; out.why = "Nothing moved. It may already be at the end."
    }

    // MARK: Keyboard work

    /// Puts the caret in a field, and proves it before anything is typed.
    private func focus(_ target: Target, _ step: Step, _ job: Job) throws {
        guard let element = target.element else { return }
        func has() -> Bool { element.bool(kAXFocusedAttribute) == true || Element.app(target.pid).element(kAXFocusedUIElementAttribute) == element }
        if has() { return }
        // A Mac app only moves the caret in its main window, and one that hasn't been in front since it opened has none.
        try wake(target, job)
        if let window = target.window { try takeKeyboard(window, step, job) }
        try job.go()
        _ = element.set(kAXFocusedAttribute, kCFBooleanTrue)
        if !wait(0.4, job, has) { throw Refusal("The field didn't take the caret, so nothing was typed.") }
    }

    /// A text field that takes changes. Terminals don't say so, but take keys.
    private func editable(_ target: Target) -> Bool {
        guard target.isText, let element = target.element else { return false }
        return Safety.isTerminal(target.pid) || element.settable(kAXValueAttribute) || element.settable(kAXSelectedTextAttribute)
    }

    private func type(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let given = step.text else { throw Refusal("Say what to type.") }
        var target: Target
        if let place = step.on { target = try self.target(place, step, job) } else {
            let window = try window(step, job)
            try permit(window.pid, job)
            try wake(Target(pid: window.pid, window: window, point: .zero), job)
            let element = focused(window.pid, job)
            let facts = element.flatMap { Facts.read($0)?.facts }
            target = Target(pid: window.pid, window: window, point: facts?.center ?? CGPoint(x: window.frame.midX, y: window.frame.midY), element: element, facts: facts, text: facts?.label ?? "", web: reader.isWeb(window.pid))
        }
        if target.facts?.password == true { throw Refusal("That's a password field. Riff never types in those.") }
        // Anywhere else, letters and spaces are commands: Space presses a focused button.
        guard target.isText, let element = target.element else {
            throw Refusal(step.on == nil ? "No text field has the keyboard, so nothing was typed. Click one first." : "That isn't a text field. Click where the text goes, then type without \"on\". For a game, use \"keys\".")
        }
        // A page may not say, and then only the field's own kind counts.
        if !target.web, !editable(target) { throw Refusal("That text can't be edited, so nothing was typed.") }
        // One kind of line break, and no other control characters: in a terminal they are commands.
        let text = given.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "[\r\u{0B}\u{0C}\u{85}\u{2028}\u{2029}]", with: "\n", options: .regularExpression)
        guard !text.unicodeScalars.contains(where: { ($0.value < 32 && $0 != "\n" && $0 != "\t") || (127..<160).contains($0.value) }) else { throw Refusal("That text has control characters in it. Use \"keys\" for keys.") }
        guard let window = target.window else { throw Refusal("There's nowhere to type.") }
        let sends = text.contains("\n") ? Safety.submits(pid: target.pid, web: target.web, title: window.title, field: target.names.joined(separator: " "), facts: target.facts) : nil
        // Where Return might send, Shift+Return starts a new line without sending.
        let soft = sends?.sure == false
        let submit = text.contains("\n") && target.facts?.role != kAXTextAreaRole
        try authorize(step, job, "Typing \(Registry.quote(text))\(text.count > 120 ? " (\(text.count) characters)" : "")\(sends?.sure == true ? " and pressing Return" : "") in \(target.described)", pid: target.pid, window: window, target: target,
                      reason: Safety.few && submit ? defaultRisk(window) ?? (sends?.sure == true ? sends!.why : nil) : sends?.sure == true ? sends!.why : submit ? defaultRisk(window) : nil, &out)
        Overlay.shared.point(at: target.point)
        Signals.shared.watch(target.pid)
        let start = now()
        let old = Facts.describe(element.value(kAXValueAttribute))
        try focus(target, step, job)
        let length = (old as NSString).length
        var range = CFRange(location: 0, length: length)
        if step.replace != true {
            // Where the caret already is, or the end of a field he wasn't in.
            range = CFRange(location: length, length: 0)
            var told = CFRange()
            if target.facts!.focused, let value = element.value(kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetValue(value as! AXValue, .cfRange, &told), told.location >= 0, told.length >= 0 {
                let at = min(told.location, length); range = CFRange(location: at, length: min(told.length, length - at))
            }
        }
        let want = (old as NSString).replacingCharacters(in: NSRange(location: range.location, length: range.length), with: text)
        func reads() -> String { Facts.describe(element.value(kAXValueAttribute)) }
        func landed() -> Bool { let value = reads(); return value == want || (target.web && value.trimmingCharacters(in: .newlines) == want.trimmingCharacters(in: .newlines)) }
        /// Right before each write: still his field, still in this window, still not a password.
        func ready() throws {
            guard let now = Facts.read(element)?.facts, now.text, !now.password else { throw Refusal("That field isn't there any more, so nothing was typed.") }
            if let holder = element.window, let id = Private.windowID(holder.ax), id != window.id, holder.element(kAXParentAttribute).flatMap({ Private.windowID($0.ax) }) != window.id { throw Refusal("That field is in another window now.") }
            if IsSecureEventInputEnabled() { throw Refusal("A password field somewhere has the keyboard. Riff doesn't type while one does.") }
            try job.go()
        }
        if !target.web || step.replace == true {
            try ready()
            if let value = AXValueCreate(.cfRange, &range) { _ = element.set(kAXSelectedTextRangeAttribute, value) }
            try job.go()
            if !target.web, element.set(kAXSelectedTextAttribute, text as NSString) == .success, wait(0.15, job, landed) {
                return finish(&out, "accessibility", ["now reads \(Registry.quote(reads()))"] + note(target), start)
            }
            if reads() == old, element.settable(kAXValueAttribute) {
                try ready()
                if element.set(kAXValueAttribute, want as NSString) == .success, wait(0.3, job, landed) {
                    return finish(&out, "accessibility", ["now reads \(Registry.quote(reads()))"] + note(target), start)
                }
            }
        }
        guard reads() == old else { out.status = "couldn't confirm"; out.how = "accessibility"; out.why = "The field now reads \(Registry.quote(reads()))."; return }
        // Keys, for editors that don't accept text any other way.
        if text.contains("\t") { throw Refusal("Tab would move to another field here. Type each field on its own.") }
        try wake(target, job)
        try focus(target, step, job)
        let has = try keyboard(target, step, job, expect: element).element
        try ready()
        if let value = AXValueCreate(.cfRange, &range) { _ = element.set(kAXSelectedTextRangeAttribute, value) }
        // From here on nothing starts over, because some of it may be typed.
        do { try Input.type(text, pid: target.pid, soft: soft) { try still(has, target, job) } }
        catch let stop as Refusal { throw Refusal("\(stop.why) The field reads \(Registry.quote(reads())).", status: stop.status) }
        if wait(1, job, landed) { return finish(&out, "keys", ["now reads \(Registry.quote(reads()))"] + note(target), start) }
        out.how = "keys"; out.status = reads() == old ? "failed" : "couldn't confirm"
        out.why = "The field now reads \(Registry.quote(reads()))."
    }

    /// Return in a dialog presses its default button.
    private func defaultRisk(_ window: Window) -> String? {
        guard let top = Element.app(window.pid).element(kAXFocusedWindowAttribute) ?? reader.element(for: window) else { return nil }
        let holders = [top] + top.children.filter { $0.string(kAXRoleAttribute) == kAXSheetRole }
        for button in holders.compactMap({ $0.element(kAXDefaultButtonAttribute) }) {
            if Safety.few {
                if let why = Safety.finalDefault(names: button.names, dialog: button.names.contains(where: Safety.isVague) ? dialog(around: button) : nil) { return why }
                continue
            }
            if let why = button.names.lazy.compactMap(Safety.risk(label:)).first { return why }
            if button.names.contains(where: Safety.isVague), dialog(around: button).flatMap(Safety.risk(sentence:)) != nil { return "of what the dialog says" }
        }
        return nil
    }

    /// Updates what Riff remembers about a field after typing in it.
    private func note(_ target: Target) -> [String] {
        guard let element = target.element, let facts = Facts.read(element)?.facts else { return [] }
        _ = reader.registry.record(element, facts: facts, text: target.text, pid: target.pid, window: target.window?.id ?? 0)
        return []
    }

    /// For keys: any change in the window's controls or picture.
    func confirmKeys(_ target: Target, _ window: Window, _ before: Picture, _ baseline: Reading?, _ job: Job, _ start: TimeInterval, _ out: inout Outcome) {
        let wide = Target(pid: target.pid, window: window, point: CGPoint(x: window.frame.midX, y: window.frame.midY), element: target.element, facts: target.facts, text: target.text, id: target.id)
        confirm(wide, job, start, before: before, baseline: baseline, how: "keys", radius: max(window.frame.width, window.frame.height) / 2, &out)
    }

    private func keys(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let text = step.keys else { throw Refusal("Say which keys.") }
        let shortcut = try Shortcut(text)
        var target: Target
        if let place = step.on { target = try self.target(place, step, job) } else {
            let window = try window(step, job)
            try permit(window.pid, job)
            target = Target(pid: window.pid, window: window, point: CGPoint(x: window.frame.midX, y: window.frame.midY), web: reader.isWeb(window.pid))
        }
        guard let window = target.window else { throw Refusal("There's no window for those keys.") }
        Signals.shared.watch(target.pid)
        let copy = shortcut.flags == .maskCommand && shortcut.key == "c"
        let paste = shortcut.flags == .maskCommand && shortcut.key == "v"
        if (copy || paste), step.on != nil, target.element == nil { throw Refusal("Name the control for Copy or Paste, not a picture spot.") }
        // Most shortcuts are menu items, which work without the app in front.
        if !shortcut.flags.isDisjoint(with: [.maskCommand, .maskControl]), let item = menuItem(for: shortcut, target.pid) {
            let has = try editing([item.menu, item.title], target, step, job, clipboard: copy || paste)
            guard (copy || paste) ? clipboardReady(item.element, job) : item.enabled else {
                throw Refusal("\(Registry.quote(item.title)) is turned off in the menu." + (paste ? " Focus the destination field and check the copy result, or drag by name." : ""))
            }
            (target.element, target.facts) = (has?.element, has?.facts)
            try authorize(step, job, "Choosing \(Registry.quote(item.title)) (\(text))", pid: target.pid, window: window, target: target, names: [item.title] + item.element.names,
                          reason: menuReason(item.title, target.pid) ?? (shortcut.returns ? "it can send something" : nil), &out)
            let before = copy ? NSPasteboard.general.changeCount : nil
            if paste { try checkPaste(job) }
            try choose(item.element, target, step, job, &out)
            if let before { confirmCopy(before, target.pid, job, &out) }
            return
        }
        if panel(in: window) {
            guard Int(shortcut.code) == kVK_Escape, shortcut.flags.isEmpty else { throw Refusal("macOS draws this Open or Save panel itself, and keys wouldn't reach it. Click its controls instead.") }
            var cancel = step
            (cancel.act, cancel.on, cancel.window, cancel.app, cancel.keys) = ("click", .find("Cancel", role: "button"), window.id, nil, nil)
            return try click(cancel, job, &out)
        }
        // Tells a background app its window is active, which changes nothing in it, so that it says where keys would go.
        try wake(target, job)
        // A field that was named is checked as it is, and gets the caret only after that.
        let wanted = target.element
        if wanted == nil {
            let (focus, facts) = try keyboard(target, step, job)
            (target.element, target.facts) = (focus, facts)
            target.text = Self.containers.contains(facts.role) ? "" : facts.label
        }
        // Space and Return press whatever has the keyboard, so its name counts. A window or a page around it isn't pressed.
        let names = target.names, around = Self.containers.contains(target.facts?.role ?? "") && target.text.isEmpty
        var reason: String?
        if shortcut.returns {
            reason = (Safety.few ? defaultRisk(window) : nil) ?? Safety.submits(pid: target.pid, web: target.web, title: window.title, field: names.joined(separator: " "), facts: target.facts, held: shortcut.flags)?.why ?? defaultRisk(window)
        } else if shortcut.deletes, !editable(target) {
            // Outside a field that can be edited, this deletes the selected message or file.
            reason = "it can delete something"
        }
        let loose = !shortcut.flags.isDisjoint(with: [.maskCommand, .maskControl])  // a shortcut no menu explains
        try authorize(step, job, "Pressing \(text)", pid: target.pid, window: window, target: target, names: !target.isText && !around && (shortcut.returns || shortcut.spaces) ? names : [],
                      named: shortcut.moves || (target.web && shortcut.jumps) || (target.named && !loose), reason: reason, &out)
        var has = target.element
        if wanted != nil {
            try focus(target, step, job)
            has = try keyboard(target, step, job, expect: wanted).element
        }
        let (before, baseline) = try look(window)
        guard Element.app(target.pid).element(kAXFocusedUIElementAttribute) == has, !IsSecureEventInputEnabled() else {
            throw Again(refusal: Refusal("The keyboard focus keeps moving, so nothing was pressed."))
        }
        try job.go()
        let start = now()
        let generation = copy ? NSPasteboard.general.changeCount : nil
        if paste { try checkPaste(job) }
        Input.tap(shortcut.code, flags: shortcut.flags, pid: target.pid)
        confirmKeys(target, window, before, baseline, job, start, &out)
        if let generation { confirmCopy(generation, target.pid, job, &out) }
    }

    private func checkPaste(_ job: Job) throws {
        if let copied = job.copied, copied != NSPasteboard.general.changeCount {
            throw Refusal("The clipboard changed after Copy. Nothing pasted.")
        }
    }

    // Finder's free-space label changes constantly. It says nothing about Copy.
    private func confirmCopy(_ before: Int, _ pid: pid_t, _ job: Job, _ out: inout Outcome) {
        guard out.status == "done" || out.status == "couldn't confirm", !job.stopAsked else { return }
        let board = NSPasteboard.general, finder = Safety.bundle(pid) == "com.apple.finder"
        let changed = wait(0.5, job) { board.changeCount != before }
        let count = board.changeCount
        let items = finder && changed ? board.pasteboardItems ?? [] : []
        let files = items.compactMap { item -> String? in
            guard let raw = item.string(forType: .fileURL), let url = NSURL(string: raw), url.isFileURL,
                  let path = url.filePathURL, !path.lastPathComponent.isEmpty else { return nil }
            return Registry.quote(path.lastPathComponent)
        }
        out.changed = nil
        guard changed, !job.userActed, count == board.changeCount, !finder || (!files.isEmpty && files.count == items.count) else {
            out.status = "failed"
            out.why = "Couldn't verify \(finder ? "a file on" : "a change to") the clipboard. Don't paste; check the selection."
            return
        }
        job.copied = count
        out.status = "done"; out.why = nil
        out.changed = [finder ? "Clipboard: \(files.count) file(s): \(files.prefix(5).joined(separator: ", "))" : "The clipboard changed."]
    }
    private static let pasting = "it runs the commands on the clipboard"
    /// Pasting several lines into a terminal runs them.
    private func menuReason(_ title: String, _ pid: pid_t) -> String? {
        guard Safety.isTerminal(pid), title.lowercased().hasPrefix("paste"), NSPasteboard.general.string(forType: .string)?.contains(where: \.isNewline) == true else { return nil }
        return Self.pasting
    }

    // Menu state can lag the keyboard focus established by editing().
    private func clipboardReady(_ item: Element, _ job: Job) -> Bool {
        wait(0.35, job) { item.bool(kAXEnabledAttribute) == true }
    }
    static func copyTitle(_ title: String) -> Bool {
        title == "copy" || title.hasPrefix("copy “") || title.range(of: #"^copy [0-9,]+ items?$"#, options: .regularExpression) != nil
    }
    /// Edit commands act on whatever has the keyboard, so they get the same checks as typing. Others don't need them.
    private func editing(_ path: [String], _ target: Target, _ step: Step, _ job: Job, clipboard: Bool = false) throws -> (element: Element, facts: Facts)? {
        guard clipboard || path.first?.lowercased() == "edit" || path.last?.range(of: #"^(paste|cut|delete|insert|undo|redo|autofill|start dictation)\b"#, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        try wake(target, job)
        let expected = clipboard ? target.element : nil
        let focus = try keyboard(target, step, job, expect: expected)
        if let expected, focus.element != expected {
            throw Refusal("Focus the named control before copying or pasting. Nothing was chosen.")
        }
        return focus
    }
    /// Presses a menu item for the target's window. If the command edits, the focus must still be where it was checked.
    private func choose(_ item: Element, _ target: Target, _ step: Step, _ job: Job, _ out: inout Outcome) throws {
        if let window = target.window {
            let top = reader.element(for: window)
            try job.go()
            _ = top?.set(kAXMainAttribute, kCFBooleanTrue)
        }
        if let has = target.element, Element.app(target.pid).element(kAXFocusedUIElementAttribute) != has || IsSecureEventInputEnabled() {
            throw Again(refusal: Refusal("The keyboard focus keeps moving, so nothing was chosen."))
        }
        try act(kAXPressAction, on: item, target, step, job, focus: target.element, &out)
    }
    private struct MenuItem { let element: Element, menu: String, title: String, enabled: Bool }
    private static func menuTitle(_ text: String) -> String { text.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces) }

    private func menuItem(for shortcut: Shortcut, _ pid: pid_t) -> MenuItem? {
        guard shortcut.key.count == 1, let bar = Element.app(pid).element(kAXMenuBarAttribute) else { return nil }
        var queue = bar.children.dropFirst().map { ($0, $0.string(kAXTitleAttribute) ?? "") }  // the Apple menu isn't the app's
        let deadline = now() + 0.25
        while !queue.isEmpty, now() < deadline {
            let (here, menu) = queue.removeFirst()
            guard let v = here.values([kAXRoleAttribute, kAXTitleAttribute, kAXEnabledAttribute, kAXMenuItemCmdCharAttribute, kAXMenuItemCmdModifiersAttribute, kAXChildrenAttribute]) else { continue }
            if let key = v[3] as? String, key.lowercased() == shortcut.key, v[4] as? Int == shortcut.menuModifiers {
                return MenuItem(element: here, menu: menu, title: v[1] as? String ?? "", enabled: v[2] as? Bool ?? true)
            }
            queue += (v[5] as? [AXUIElement])?.map { (Element($0), menu) } ?? []
        }
        return nil
    }

    private func menu(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let path = step.path, !path.isEmpty else { throw Refusal("Say which menu item, as [\"File\", \"Save\"].") }
        let window = try? window(step, job)
        guard let pid = try step.app.map({ try running($0).processIdentifier }) ?? window?.pid else { throw Refusal("No app is in front.") }
        job.busy = pid
        try permit(pid, job)
        Signals.shared.watch(pid)
        guard var here = Element.app(pid).element(kAXMenuBarAttribute) else { throw Refusal("\(Safety.name(pid)) has no menu bar.") }
        var chosen: [String] = []
        for (index, name) in path.enumerated() {
            var children = here.children
            if children.count == 1, children[0].string(kAXRoleAttribute) == kAXMenuRole { children = children[0].children }
            let listed = children.map { $0.string(kAXTitleAttribute) ?? "" }
            guard let match = listed.firstIndex(where: { Self.menuTitle($0) == Self.menuTitle(name) }) else {
                throw Refusal("There's no \(Registry.quote(name)) in \(index == 0 ? "the menu bar" : path[index - 1]). It has \(listed.filter { !$0.isEmpty }.prefix(20).joined(separator: ", ")).")
            }
            here = children[match]
            chosen.append(listed[match])
        }
        // The menu's own words, which can differ a little from the path that was asked for.
        let home = window?.pid == pid ? window : try? main(pid)
        var target = Target(pid: pid, window: home, point: home.map { CGPoint(x: $0.frame.midX, y: $0.frame.midY) } ?? .zero, web: reader.isWeb(pid))
        let edit = chosen.first?.lowercased() == "edit" ? Self.menuTitle(chosen.last!) : ""
        let copy = Self.copyTitle(edit), clipboard = copy || edit == "paste"
        if clipboard, let place = step.on {
            let named = try self.target(place, step, job)
            guard named.pid == pid, named.window?.id == home?.id, named.element != nil else { throw Refusal("Name a control in the target window for Copy or Paste.") }
            target = named
        }
        let has = try editing(chosen, target, step, job, clipboard: clipboard)
        guard clipboard ? clipboardReady(here, job) : here.bool(kAXEnabledAttribute) != false else { throw Refusal("\(Registry.quote(chosen.last!)) is turned off.") }
        (target.element, target.facts) = (has?.element, has?.facts)
        try authorize(step, job, "Choosing \(chosen.joined(separator: " > "))", pid: pid, window: home, target: target, names: Array(chosen.dropFirst(chosen.count > 1 ? 1 : 0)) + here.names, reason: menuReason(chosen.last!, pid), &out)
        target.text = chosen.last!
        let before = copy ? NSPasteboard.general.changeCount : nil
        if edit == "paste" { try checkPaste(job) }
        try choose(here, target, step, job, &out)
        if let before { confirmCopy(before, pid, job, &out) }
    }

    /// Opens a dropdown, reads what's in it and closes it again. Nothing in it is chosen.
    private func peek(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let place = step.on else { throw Refusal("Say which dropdown.") }
        let target = try self.target(place, step, job)
        guard let element = target.element, let facts = target.facts, [kAXPopUpButtonRole, kAXMenuButtonRole].contains(facts.role) || facts.role == kAXComboBoxRole && facts.expanded != nil else { throw Refusal("That doesn't only open a list, so Riff won't try it.") }
        if facts.expanded == true { throw Refusal("It's open already. Read the window.") }
        try authorize(step, job, "Opening \(target.described)", pid: target.pid, window: target.window, target: target, names: target.names, named: target.named, &out)
        Signals.shared.watch(target.pid)
        let before = Set(target.window.flatMap { reader.read($0, keep: false) }?.records.map(\.id) ?? [])
        try job.go()
        let start = now()
        DispatchQueue.global(qos: .userInteractive).async { _ = element.perform(kAXPressAction) }  // a native menu holds this call until it closes
        var items: [String] = [], menu: Element?
        wait(0.8, job) {
            menu = Signals.shared.since(start, pid: target.pid).last { $0.name == kAXMenuOpenedNotification }?.element ?? element.children.first { $0.string(kAXRoleAttribute) == kAXMenuRole }
            items = menu?.children.prefix(80).compactMap { $0.string(kAXTitleAttribute) }.filter { !$0.isEmpty } ?? []
            if items.isEmpty, element.bool(kAXExpandedAttribute) == true, let window = target.window {
                items = reader.read(window, keep: false)?.records.filter { !before.contains($0.id) }.map(\.text).filter { !$0.isEmpty } ?? []
            }
            return !items.isEmpty
        }
        if menu?.perform(kAXCancelAction) != .success, element.bool(kAXExpandedAttribute) == true { _ = element.perform(kAXPressAction) }
        guard !items.isEmpty else { throw Refusal("It opened nothing Riff can read.") }
        live.remember(target.text, target.pid, items)
        finish(&out, "accessibility", items.prefix(80).map { "choice \(Registry.quote($0))" }, start)
    }

    /// A command from the app's own list, run by the app.
    private func command(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let id = step.command, let name = step.app else { throw Refusal("Say which command, and which app.") }
        let pid = try running(name).processIdentifier
        try permit(pid, job)
        guard let (app, item) = live.command(id, pid) else { throw Refusal("\(Safety.name(pid)) doesn't offer \(id) now.") }
        guard item["enabled"] as? Bool != false else { throw Refusal("\(item["label"] ?? id) is off right now. \(item["detail"] ?? "")") }
        let label = item["label"] as? String ?? id, detail = item["detail"] as? String ?? ""
        let reason = ["send": "it sends a message", "destructive": "\(Safety.name(pid)) marks it as one you can't undo"][item["effect"] as? String ?? ""]
        try authorize(step, job, "Running \(Registry.quote(label))\(detail.isEmpty ? "" : " (\(detail.prefix(160)))")", pid: pid, window: try? main(pid), names: [label, detail].filter { !$0.isEmpty }, reason: reason, &out)
        try job.go()
        let start = now()
        guard let reply = app.run(id, step.text, step.thread) else { out.how = "the app"; out.status = "couldn't confirm"; out.why = "The app didn't answer, so it may have run. Don't repeat it."; return }
        guard reply["ok"] as? Bool == true else { throw Refusal(reply["message"] as? String ?? "The app refused: \(reply["code"] ?? "")") }
        finish(&out, "the app", ["ran \(item["label"] ?? id)"], start)
    }

    // MARK: Apps and windows

    private func open(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        guard let name = step.app else { throw Refusal("Say which app.") }
        let start = now()
        if name.hasPrefix("x-apple.systempreferences:"), let url = URL(string: name) {
            guard job.allows(0) else { throw Refusal("This caller may not open apps.") }
            try authorize(step, job, "Opening System Settings", pid: 0, window: nil, &out)
            try job.go(real: true)
            job.tookFront = true
            guard NSWorkspace.shared.open(url) else { throw Refusal("That page of System Settings didn't open.") }
            guard wait(6, job, { frontApp()?.bundleIdentifier == "com.apple.systempreferences" }) else {
                out.how = "macOS"; out.status = "couldn't confirm"; out.why = "System Settings didn't come to the front."
                return
            }
            return finish(&out, "macOS", ["opened that page of System Settings"], start)
        }
        var known: Apps.App?, live: NSRunningApplication?
        let found = Apps.shared.find(name)
        switch found.match {
        case .one(let app): (known, live) = (app, found.process)
        case .several(let names):
            guard job.allows(0) else { throw Refusal("This caller may not open apps.") }
            out.choices = names
            throw Refusal("Several apps match")
        case .none: live = try? running(name)
        }
        if let app = live {
            try permit(app.processIdentifier, job)
            if step.front == true {
                var step = step
                step.app = "\(app.processIdentifier)"
                return try switchTo(step, job, &out)
            }
            if Self.standIn(app.processIdentifier) != nil || Window.list(all: true).contains(where: { $0.pid == app.processIdentifier && $0.layer == 0 && $0.frame.height > 60 }) { return finish(&out, "macOS", ["\(app.localizedName ?? name) is already open"], start) }
        }
        guard let url = known.map({ URL(fileURLWithPath: $0.path) }) ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: name)
        else { throw Refusal("I can't find an app called \(name).") }
        guard job.allows(0) else { throw Refusal("This caller may not open apps.") }
        try authorize(step, job, "Opening \(FileManager.default.displayName(atPath: url.path))", pid: 0, window: nil, &out)
        let config = NSWorkspace.OpenConfiguration()
        config.activates = step.front == true
        try job.go(real: step.front == true)
        if step.front == true { job.tookFront = true }
        let done = DispatchSemaphore(value: 0)
        var app: NSRunningApplication?, failure: Error?
        NSWorkspace.shared.openApplication(at: url, configuration: config) { app = $0; failure = $1; done.signal() }
        guard done.wait(timeout: .now() + 15) == .success, let app else { throw Refusal("\(name) didn't open. \(failure?.localizedDescription ?? "")") }
        let pid = app.processIdentifier
        guard wait(6, job, { Window.list(all: true).contains { $0.pid == pid && $0.layer == 0 && $0.frame.height > 60 } || Self.standIn(pid) != nil }) else {
            out.how = "macOS"; out.status = "couldn't confirm"; out.why = "\(app.localizedName ?? name) is running but shows no window."
            return
        }
        finish(&out, "macOS", ["opened \(app.localizedName ?? name)"], start)
    }

    /// Switching is asked for by name, so it always brings the window forward, and Riff leaves it there.
    private func switchTo(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        let window = try window(step, step.app == nil && step.window == nil ? nil : job)
        try permit(window.pid, job)
        try authorize(step, job, "Switching to \(window.app)", pid: window.pid, window: window, &out)
        try job.go(real: true)
        let start = now()
        try raise(window, job)
        job.frontHome = nil
        let raised = wait(0.6, job) { Window.list().first { $0.layer == 0 && $0.pid != getpid() }?.id == window.id }
        if raised { return finish(&out, "accessibility", ["\(window.app) \(Registry.quote(window.title)) is in front"], start) }
        out.status = "couldn't confirm"; out.how = "accessibility"; out.why = "\(window.app) is in front, but maybe not that window."
    }
}

extension Double { var tenths: Double { (self * 10).rounded() / 10 } }
