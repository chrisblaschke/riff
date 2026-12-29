import AppKit
import ApplicationServices
import Carbon

/// Many clicks, short drags or keys as one step: drum hits on a grid, the notes of a melody, a row of boxes. Each one is looked at just before
/// it's sent, but the result is only checked once, at the end, so it goes at the app's speed.
extension Hands {
    func burst(_ step: Step, _ job: Job, _ out: inout Outcome) throws {
        let count = step.taps?.count ?? step.hits?.count ?? 0, first = max(0, step.skip ?? 0)
        guard first < count, count <= 400 else { throw Refusal("Say which hits or taps, from 1 to 400 of them.") }
        // What needs his yes is asked about one thing at a time.
        if let why = step.risky == true ? "it's marked as risky" : Safety.risk(sentence: step.what ?? "") { throw Refusal("A burst can't do anything that needs his approval, and \(why). Send that as a step of its own.") }
        if let taps = step.taps { try tap(taps, first, step, job, &out) } else { try hit(step.hits!, first, step, job, &out) }
    }
    private func plain(_ pid: pid_t) throws {
        if Safety.isSecure(pid) || Safety.isTerminal(pid) { throw Refusal("Riff doesn't work in \(Safety.name(pid)) in bursts. Send the steps one by one.") }
    }

    /// Goes through them in order. When he's in the way it waits and carries on with the next one: starting over would do some of them twice.
    private func each(_ count: Int, from first: Int, real: Bool, _ step: Step, _ job: Job, _ out: inout Outcome, resume: () throws -> Void, _ act: (Int) throws -> Void) throws {
        let gap = 60 / min(3000, max(10, step.perMinute ?? 2000))
        for n in first..<count {
            out.did = n
            let next = now() + gap
            do {
                if job.mustStop(real: real) { try job.check(real: real); try resume() }
                try act(n)
            } catch {
                let refusal = (error as? Again)?.refusal ?? error as? Refusal
                throw Refusal("\(refusal?.why ?? error.localizedDescription) \(n) of \(count) were sent\(n > 0 ? ", so go on with \"skip\":\(n)" : "").", status: refusal?.status ?? "failed")
            }
            out.did = n + 1
            if now() < next { Signals.shared.pause(next - now()) }
        }
    }

    // MARK: Clicks and drags

    /// The area a burst is laid out in, on screen, and how many of the caller's units make a point.
    private func area(_ step: Step, _ job: Job) throws -> (target: Target, frame: CGRect, unit: CGFloat) {
        guard let place = step.on else { throw Refusal("Say where: a control, or the top left of an area in a picture and its \"size\".") }
        guard case .spot(let id, let x, let y) = place else {
            let target = try target(place, step, job)
            guard let frame = target.facts?.frame, frame.width > 4, frame.height > 4 else { throw Refusal("That has no size on the screen.") }
            return (target, frame, 1)
        }
        guard let size = step.size, size.count == 2, size[0] > 4, size[1] > 4 else { throw Refusal("Add \"size\":[width,height], the size of the area in pixels of that picture.") }
        guard let picture = camera[id] else { throw Refusal("I no longer have \(id). Take a new picture.") }
        // Its middle says which window it is. The area is then compared as a whole, since single cells are meant to change.
        var middle = step
        middle.moving = true
        let (mx, my) = (x + size[0] / 2, y + size[1] / 2)
        let target = try target(.spot(picture: id, x: mx, y: my), middle, job)
        let (width, height) = (size[0] / picture.shown, size[1] / picture.shown)
        if step.moving != true, let fresh = target.picture, let seen = picture.screenPoint(mx, my),
           let difference = fresh.difference(from: picture, at: target.point, theirs: seen, radius: min(width, height) / 2), difference > 0.3 { throw Refusal("That area changed since the picture. Take a new one.") }
        return (target, CGRect(x: target.point.x - width / 2, y: target.point.y - height / 2, width: width, height: height), picture.shown)
    }

    private func hit(_ hits: [[Double]], _ first: Int, _ step: Step, _ job: Job, _ out: inout Outcome) throws {
        let (target, frame, unit) = try area(step, job)
        guard let window = target.window else { throw Refusal("That has no window.") }
        try plain(target.pid)
        if let grid = step.grid { guard grid.count == 2, grid.allSatisfy({ (1...5000).contains($0) }) else { throw Refusal("\"grid\" is [columns,rows].") } }
        let cell = step.grid.map { CGSize(width: frame.width / $0[0], height: frame.height / $0[1]) }
        func point(_ a: Double, _ b: Double) -> CGPoint {
            cell.map { CGPoint(x: frame.minX + (a + 0.5) * $0.width, y: frame.minY + (b + 0.5) * $0.height) } ?? CGPoint(x: frame.minX + a / unit, y: frame.minY + b / unit)
        }
        let strokes = try hits.map { h -> (from: CGPoint, to: CGPoint?) in
            guard [2, 4].contains(h.count), h.allSatisfy(\.isFinite) else { throw Refusal("A hit is [column,row], or [column,row,column,row] to drag.") }
            let ends = [point(h[0], h[1])] + (h.count == 4 ? [point(h[2], h[3])] : [])
            guard ends.allSatisfy({ frame.insetBy(dx: -1, dy: -1).contains($0) && window.frame.contains($0) }) else { throw Refusal("\(h) is outside \(window.frame.contains(ends[0]) ? "that area" : "the window"). Nothing was clicked.") }
            return (ends[0], ends.count > 1 ? ends[1] : nil)
        }
        let flags = try step.keys.map { try Shortcut($0 + "+a").flags } ?? []
        try authorize(step, job, "Clicking \(hits.count) spots", pid: target.pid, window: window, target: target, named: false, &out)
        Signals.shared.watch(target.pid)
        // Chromium only believes a drag from the real mouse.
        let real = target.web && strokes.contains { $0.to != nil }
        func ready() throws {
            guard let current = Window.find(window.id), current.pid == window.pid, current.frame == window.frame else { throw Refusal("The window moved.") }
            if real { try bringFront(target, step, job, why: "Dragging here needs the real pointer."); borrowPointer(job) } else { try wake(target, job) }
        }
        try ready()
        let before = try camera.window(window, keep: false), baseline = reader.read(window, milliseconds: 60), route: Input.Route = real ? .real : target.route
        let start = now(), owner = target.picture == nil ? target.element : nil
        var known = Set<Element>(), describes: Bool?

        /// What's under the spot now. A question that has come up over the grid, or a button that needs his yes, ends it here.
        func safe(_ point: CGPoint) throws {
            if real, Window.top(at: point)?.id != window.id { throw Refusal("Something covers the next spot.") }
            if Signals.shared.since(start, pid: target.pid).contains(where: { [kAXWindowCreatedNotification, kAXSheetCreatedNotification].contains($0.name) }) { throw Refusal("A window came up.") }
            guard let hit = control(at: point, in: window), let facts = Facts.read(hit)?.facts else {
                if describes == true { throw Refusal("Something else is at the next spot.") }
                describes = false
                return
            }
            describes = true
            if facts.password { throw Refusal("The next spot is a password field.") }
            let name = facts.label.isEmpty && !facts.text ? facts.value : facts.label
            // A long label is help or content, such as a grid that explains its own keys.
            if name.count <= 40, let why = Safety.risk(label: name) ?? (Safety.isVague(name) ? "it could mean anything" : nil) { throw Refusal("The next spot is \(Registry.quote(name)), and \(why). Send that as a step of its own.") }
            if let owner, known.insert(hit).inserted, !related(hit, owner) { throw Refusal("Something else covers the next spot.") }
        }

        try each(hits.count, from: first, real: real, step, job, &out, resume: ready) { n in
            let (from, to) = strokes[n]
            try safe(from)
            try job.go(real: real)
            Overlay.shared.point(at: from)
            Input.mouse(.mouseMoved, from, flags: flags, route: route)
            Input.mouse(.leftMouseDown, from, flags: flags, route: route)
            var end = from
            defer { Input.mouse(.leftMouseUp, end, flags: flags, route: route) }
            Signals.shared.pause(0.006)
            guard let to else { return }
            let points = max(4, min(12, Int(hypot(to.x - from.x, to.y - from.y) / 12)))
            for i in 1...points {
                let t = CGFloat(i) / CGFloat(points), at = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
                // Back to where it began, so half a drag leaves nothing behind.
                if job.mustStop(real: real) { end = from; Input.mouse(.leftMouseDragged, from, flags: flags, route: route); throw job.broke("He used the Mac, so that drag was put back.") }
                Input.mouse(.leftMouseDragged, at, flags: flags, route: route)
                end = at
                Signals.shared.pause(0.008)
            }
        }

        // One look for all of them: which spots look different, and which don't.
        let radius = cell.map { max(2, min(8, min($0.width, $0.height) / 2 - 1)) } ?? 5, sent = Array(first..<hits.count)
        let over = now()
        var same = sent, last = -1
        repeat {
            _ = Element.app(target.pid).hit(target.point)  // makes Chromium catch up
            Signals.shared.pause(0.06)
            if let after = try? camera.window(window, keep: false) {
                // A selection highlight at the start of a failed drag isn't evidence of its length.
                func unchanged(_ point: CGPoint) -> Bool {
                    (after.difference(from: before, at: point, theirs: point, radius: radius) ?? 0) < 0.02
                }
                same = sent.filter { unchanged(strokes[$0].from) || strokes[$0].to.map(unchanged) == true }
            }
            if same.isEmpty || (same.count == last && same.count < sent.count) { break }
            last = same.count
        } while now() < over + 0.6 && !job.stopAsked
        out.how = real ? "real pointer" : "events"
        out.actMs = ((now() - start) * 1000).tenths
        // A covered page may not be drawn at all, but still says what changed.
        let changes = same.count == sent.count ? baseline.flatMap { b in reader.read(window, milliseconds: 200)?.changes(since: b, tell: reader.registry.tell) } ?? [] : []
        out.changed = ["\(sent.count - same.count) of \(sent.count) sent strokes show pixel changes, not proof of placement"] + (same.isEmpty || same.count == sent.count ? [] : ["unconfirmed at " + same.prefix(16).map { "[\(hits[$0].map { String(format: "%g", $0) }.joined(separator: ","))]" }.joined(separator: " ") + (same.count > 16 ? " and \(same.count - 16) more" : "")]) + changes.prefix(12)
        // A few that look the same are listed for a second look. Only when most do is it in doubt whether it worked at all.
        if same.count * 2 <= sent.count || !changes.isEmpty { out.status = "done" } else { out.status = "couldn't confirm"; out.why = "Sent all inputs, but couldn't verify every spot. Check the result before continuing." }
    }

    // MARK: Keys

    private func tap(_ taps: [String], _ first: Int, _ step: Step, _ job: Job, _ out: inout Outcome) throws {
        let keys = try taps.map(Shortcut.init)
        if let n = keys.firstIndex(where: { $0.returns || $0.deletes || !$0.flags.isDisjoint(with: [.maskCommand, .maskControl]) }) { throw Refusal("\(taps[n]) can't be part of a burst. Send it as a keys step.") }
        let window = try window(step, job)
        try permit(window.pid, job)
        try plain(window.pid)
        if panel(in: window) { throw Refusal("A file panel is open there. Use its controls.") }
        var target = Target(pid: window.pid, window: window, point: CGPoint(x: window.frame.midX, y: window.frame.midY), web: reader.isWeb(window.pid))
        Signals.shared.watch(target.pid)
        try wake(target, job)
        var focus: Element?
        /// Letters are typing in a text field, and Space presses a button, so look whenever something else has the keyboard.
        func safe(_ key: Shortcut?) throws {
            if IsSecureEventInputEnabled() { throw Refusal("A password field has the keyboard.") }
            let here = Element.app(target.pid).element(kAXFocusedUIElementAttribute)
            if here == focus, focus != nil, key?.spaces != true { return }
            let (element, facts) = try keyboard(target, step, job)
            if facts.text { throw Refusal("A text field has the keyboard. Use type for text.") }
            if key?.spaces != false, let why = Safety.risk(label: facts.label) { throw Refusal("\(Registry.quote(facts.label)) has the keyboard, and \(why).") }
            (focus, target.element, target.facts) = (element, element, facts)
        }
        try safe(nil)
        try authorize(step, job, "Pressing \(keys.count) keys", pid: target.pid, window: window, target: target, named: false, &out)
        let (before, baseline) = try look(window), start = now()
        try each(keys.count, from: first, real: false, step, job, &out, resume: { try self.wake(target, job) }) { n in
            try safe(keys[n])
            try job.go()
            Input.tap(keys[n].code, flags: keys[n].flags, pid: target.pid)
        }
        confirmKeys(target, window, before, baseline, job, start, &out)
    }
}
