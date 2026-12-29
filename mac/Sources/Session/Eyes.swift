import AppKit

/// Keeps the server up to date about the screen during a session, so it never has to ask first.
final class Eyes: @unchecked Sendable {
    var send: (_ message: [String: Any], _ done: @escaping () -> Void) -> Void = { _, done in done() }
    /// Whether this spot is Riff's own bar, which is nobody's business.
    var skip: (CGPoint) -> Bool = { _ in false }

    /// He's talking or Riff is working, so the screen matters. Otherwise a small picture now and then is enough.
    func busy(_ seconds: TimeInterval) { lock.lock(); until = max(until, now() + seconds); lock.unlock() }
    /// The answer is done. Look a little longer, in case he goes on.
    func rest() { lock.lock(); until = min(until, now() + 3); lock.unlock() }
    private var until = 0.0

    private let lock = NSCondition()
    private var run = 0, going = false, wanted: String?, sending = false, count = 0

    func begin() {
        lock.lock()
        run += 1
        (going, wanted, sending) = (true, nil, false)
        let mine = run
        lock.unlock()
        for (name, body) in [("riff.views", views), ("riff.point", points)] {
            let thread = Thread { body(mine) }
            thread.name = name
            thread.qualityOfService = .userInitiated
            thread.start()
        }
    }
    func end() { lock.lock(); going = false; wanted = nil; lock.broadcast(); lock.unlock() }
    /// Asks for a fresh look now. If one is still on its way, the next one covers this.
    func look(_ why: String) { lock.lock(); if going { wanted = why }; lock.broadcast(); lock.unlock() }
    private func alive(_ mine: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return going && run == mine }

    private func views(_ mine: Int) {
        var last = 0.0, shown: [CGDirectDisplayID: TimeInterval] = [:]
        while true {
            lock.lock()
            // At most 4 a second, and never a queue of old ones.
            if wanted == nil || sending || now() - last < 0.25 { lock.wait(until: Date(timeIntervalSinceNow: wanted == nil ? 0.05 : 0.01)) }
            guard going, run == mine else { lock.unlock(); return }
            var why = sending || now() - last < 0.25 ? nil : wanted
            if why != nil { wanted = nil }
            let busy = sending, active = now() < until
            lock.unlock()

            let camera = Control.shared.camera, changes = camera.changes
            if why == nil, !busy, now() - last >= 0.25 {
                // Something moved and then stopped, or has been moving for a while.
                let fresh = changes.values.filter { $0.area > 600 }
                if let latest = fresh.map(\.time).max(), active ? now() - latest > 0.2 || now() - last > 1.5 : now() - last > 10 { why = "settled"; if active { Control.shared.live.settled() } }
            }
            guard let why else { continue }
            last = now()
            guard let view = Control.shared.view(changedSince: shown, small: why == "settled" && !active) else {
                if !alive(mine) { return Control.shared.live.tidy() }
                continue
            }
            for id in view.displays { shown[id] = view.started }
            camera.seen(view.displays, at: view.started)
            guard alive(mine) else { return Control.shared.live.tidy() }
            lock.lock()
            sending = true
            count += 1
            let n = count
            lock.unlock()
            let made = now()
            Stats.shared.note("view made", (made - view.started) * 1000)
            send(["type": "view", "n": n, "ago": Int((made - view.started) * 1000), "why": why, "pictures": view.pictures, "front": view.front]) { [self] in
                lock.lock(); sending = false; lock.broadcast(); lock.unlock()
            }
        }
    }

    private func points(_ mine: Int) {
        var spot = CGPoint(x: -1e6, y: 0), read = 0.0, sent = "", sentSpot = spot, moved = 0.0
        while alive(mine) {
            let began = now()
            defer { Thread.sleep(forTimeInterval: max(0.004, 1.0 / 30 - (now() - began))) }
            let here = CGEvent(source: nil)?.location ?? .zero
            if here != spot { moved = began }
            // The page can change under a still pointer, so look again now and then.
            guard here != spot || began - read > 0.5 || (sentSpot != here && began - moved > 0.1) else { continue }
            spot = here
            read = began
            guard !skip(here) else { continue }
            var at = Control.shared.reply(to: Data("{\"message\":\"at\",\"x\":\(here.x),\"y\":\(here.y)}".utf8), from: .riff)
            if at["error"] != nil { at["point"] = [Int(here.x), Int(here.y)] }
            guard alive(mine) else { return Control.shared.live.tidy() }
            let what = "\(at["control"] ?? at["error"] ?? "") \((at["window"] as? [String: Any])?["id"] ?? "")"
            // A new control, or the pointer came to rest somewhere else in a big one, such as a canvas.
            guard what != sent || (began - moved > 0.1 && hypot(here.x - sentSpot.x, here.y - sentSpot.y) > 12) else { if began - moved > 0.1 { sentSpot = here }; continue }
            sent = what
            sentSpot = here
            send(["type": "point", "ago": Int((now() - began) * 1000), "at": at]) {}
        }
    }
}
