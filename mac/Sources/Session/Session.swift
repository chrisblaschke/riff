import AppKit
import Combine
import SwiftUI

/// One conversation: from the shortcut to the shortcut. Outside it the microphone is off and nothing is sent.
/// The messages are in docs/mac-link.md.
final class Session: ObservableObject, @unchecked Sendable {
    static let shared = Session()
    @MainActor @Published private(set) var on = false
    @MainActor @Published private(set) var shortcutWorks = true
    @MainActor @Published private(set) var connected = false
    @MainActor private static let made = Bar()
    private let bar: Bar = MainActor.assumeIsolated { made }
    @MainActor private(set) lazy var chat = Chat(bar: bar)
    private let link = Link(), voice = Voice(), eyes = Eyes()

    // Read from the sound, connection and call threads.
    private struct Live {
        var on = false, muted = false, ready = false
        /// Goes up with every session, stop and lost connection, and never repeats. Everything sent carries it, and
        /// the server returns it on every message. Anything with an older number was decided before that and is refused.
        var number = Int(Date().timeIntervalSince1970 * 1000)
        var confirmed = 0                    // the number the server last used
        var working = false
        /// The server has answered in this session, so it knows he started it.
        var answered = false
        /// He's talking to someone else as well. Riff then only writes, and the server is more careful about whose words it hears.
        var company = false
        /// A call began during this session, so it hears nothing more and ends once Riff has finished what it's doing.
        var deaf = false
        mutating func bump() { number += 1; working = false }
    }
    private let live = Locked(Live())
    private let keys = Locked<Shortcut?>(nil)        // Riff's own shortcut
    private let calls = DispatchQueue(label: "riff.calls", qos: .userInteractive, attributes: .concurrent)
    private static let allowed: Set<String> = ["ready", "status", "windows", "see", "at", "look", "list", "do", "stop", "draw", "note", "clear", "bar"]
    private let dictation = Dictation()
    private var diverting = false   // sound queue only
    private var ear = Ear(), pieces = 0        // the sound queue only
    private let health = Locked(Health(at: 0)), sending = NSLock()
    @MainActor private var sound = Health.State.starting, microphone = "", clock: Timer?, reported = 0.0, looked = 0.0, worked = 0.0, joined = false, settled = false, redialed = 0.0, redials = 0, answered = 0.0
    @MainActor private var result: (kind: BarState.Kind, until: TimeInterval)?
    @MainActor private var hotkey: UInt32?, muteKey: UInt32?, chatKey: UInt32?, startedAt = 0.0, state = "idle", doing = "", caption = "", trouble = "", replies = [String](), thread: URL?, until = 0.0, activity: NSObjectProtocol?

    @MainActor static var shortcut: String { UserDefaults.standard.string(forKey: "shortcut") ?? "ctrl+alt+space" }

    /// Another app may have its keys. The bar and the menu still open it.
    @MainActor var chatWorks: Bool { chatKey != nil }
    /// Works in every app while a session is on. Outside one the keys are left alone.
    static let muteShortcut = "ctrl+alt+m"
    /// Muted, for the menu bar.
    @MainActor @Published private(set) var quiet = false

    @MainActor func start() {
        bar.mute = { [unowned self] in mute() }
        bar.fix = { [unowned self] in if trouble.isEmpty { bar.chooseMicrophone() } else { retry() } }
        bar.retry = { [unowned self] in retry() }
        bar.pick = { [unowned self] in pick($0) }
        bar.stop = { [unowned self] in interrupt("stop") }
        bar.close = { [unowned self] in end() }
        bar.typed = { [unowned self] text in guard connected else { return }; result = nil; (caption, replies) = ("“\(text)”", []); refresh(); eyes.look("typed"); send(["type": "typed", "text": text]) }
        bar.chose = { [unowned self] id, n in result = nil; bar.state.question = nil; refresh(); send(["type": "choice", "id": id, "n": n]) }
        bar.chat = { [unowned self] in chat.toggle() }
        bar.prepare()
        chat.send = { [unowned self] in send($0) }
        chat.typed = { [unowned self] words in
            // Typing outside a session starts one, muted, as he chose not to talk.
            if !on { begin(now(), muted: true) }
            if on { bar.typed(words) }
        }
        chat.prepare()
        chatKey = Hotkeys.shared.add(Chat.shortcut) { [unowned self] _ in MainActor.assumeIsolated { chat.toggle() } }
        Overlay.shared.answered = { [unowned self] token, allowed in if live.value.on { send(["type": "user", "did": allowed ? "approved" : "refused", "token": token]) } }
        dictation.enabled = { [unowned self] in
            let s = live.value
            return s.on && s.ready && !s.muted && !s.deaf
        }
        dictation.submit = { [unowned self] id, sound in
            let pcm = sound.base64EncodedString()
            if dictation.enabled() { send(["type": "dictate", "id": id, "pcm": pcm]) }
        }
        Watch.shared.onCommand = { [unowned self] in dictation.command($0) }
        voice.heard = { [unowned self] in heard($0, $1) }
        voice.measured = { [unowned self] level, riffSpeaks in
            let live = live.value
            health.change { $0.hear(level, his: !live.muted && !live.deaf && !live.working && !riffSpeaks, at: now()) }
            DispatchQueue.main.async { [self] in if on { bar.meter.level(live.muted ? 0 : level) } }
        }
        voice.opened = { [unowned self] device in
            health.value = Health(at: now())
            DispatchQueue.main.async { [self] in microphone = device.name; check() }
        }
        voice.failed = { [unowned self] why in DispatchQueue.main.async { self.trouble = why; self.refresh() } }
        voice.switching = { [unowned self] in DispatchQueue.main.async { self.trouble = "Switching microphones…"; self.refresh() } }
        link.opened = { [unowned self] in opened() }
        link.closed = { [unowned self] in closed() }
        link.text = { [unowned self] in receive($0) }
        link.sound = { [unowned self] in let now = live.value; if now.on, now.confirmed == now.number { voice.play($0) } }
        eyes.send = { [unowned self] message, done in guard live.value.on, live.value.ready else { return done() }; send(message, done: done) }
        eyes.skip = { [unowned self] point in onMain { MainActor.assumeIsolated { bar.frame.contains(point) || chat.covers(point) } } }
        Control.shared.live.took.value = { Stats.shared.note("list ready", $0) }
        Apps.shared.changed = { [unowned self] in sayApps() }
        useShortcut(Self.shortcut)
        // Nobody should be listening to a locked or sleeping Mac.
        DistributedNotificationCenter.default().addObserver(forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main) { [unowned self] _ in MainActor.assumeIsolated { PageMicrophone.stop(); end() } }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [unowned self] _ in MainActor.assumeIsolated { PageMicrophone.stop(); end() } }
        link.start()
        #if RIFF_TEST
        startTests()
        #endif
    }

    /// Changes the shortcut. Keeps the old one if another program has these keys.
    @MainActor func useShortcut(_ text: String) {
        guard let new = Hotkeys.shared.add(text, { [unowned self] pressed in toggle(pressed) }) else { shortcutWorks = hotkey != nil; return }
        shortcutWorks = true
        keys.value = try? Shortcut(text)
        if let hotkey { Hotkeys.shared.remove(hotkey) }
        hotkey = new
        if text != Self.shortcut { UserDefaults.standard.set(text, forKey: "shortcut") }
        objectWillChange.send()
    }
    @MainActor func useServer(_ address: String) {
        UserDefaults.standard.set(address == Link.usual || address.isEmpty ? nil : address, forKey: "server")
        link.start()
    }

    // MARK: starting and stopping

    @MainActor func toggle(_ pressed: TimeInterval = now()) { if on { end() } else { begin(pressed) } }

    @MainActor private func begin(_ pressed: TimeInterval, muted: Bool = false) {
        guard !on, !Check.locked else { return }
        PageMicrophone.stop()
        on = true
        result = nil
        startedAt = pressed
        (state, doing, caption, trouble, replies) = ("idle", "", "", "", [])
        // Exactly one side says `listen`: this, or `opened` if the connection isn't ready yet.
        var ready = false
        live.change { $0.bump(); $0.on = true; $0.muted = muted; $0.working = false; $0.answered = false; $0.company = false; $0.deaf = false; ready = $0.ready }
        health.value = Health(at: now())
        (sound, microphone, reported, redialed, redials) = (.starting, Microphone.current?.name ?? "the microphone", now(), 0, 0)
        answered = 0
        clock = Timer(timeInterval: 0.2, repeats: true) { [unowned self] _ in MainActor.assumeIsolated { check() } }
        RunLoop.main.add(clock!, forMode: .common)          // also while a menu is open
        bar.state.ended = false
        (bar.state.muted, quiet) = (muted, muted)
        muteKey = muteKey ?? Hotkeys.shared.add(Self.muteShortcut) { [unowned self] _ in MainActor.assumeIsolated { mute() } }
        bar.state.question = nil
        refresh()
        bar.show()
        Stats.shared.note("bar shown", (now() - pressed) * 1000)
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Listening")
        link.eager = true
        if ready { send(["type": "listen", "on": true]); if muted { send(["type": "muted", "on": true]) } }
        sayApps()
        voice.start(muted: muted)
        voice.silence(false)
        bar.keepPrivate(false)
        Overlay.shared.keepPrivate = false
        (joined, settled, worked) = (false, false, 0)
        lookAround(first: true)
        #if RIFF_TEST
        if !voice.real { voice.pretend(testClip) }
        #endif
        Watch.shared.begin()
        let frame = bar.frame
        Overlay.shared.session(true, near: CGPoint(x: frame.midX, y: frame.maxY + 24))
        eyes.begin()
        if ready { share() }
        calls.async { [self] in
            _ = Control.shared.reply(to: Data(#"{"message":"ready"}"#.utf8), from: .riff)
            if !live.value.on { Control.shared.live.tidy() }  // it starts the live pictures, and the session may already be over
        }
        eyes.look("listen")
    }

    /// What can be done in his apps, now and as it changes.
    private func share() {
        func ready() -> Bool { let now = live.value; return now.on && now.ready }
        calls.async { [self] in
            Control.shared.live.begin(if: ready) { [unowned self] message in
                // A stop in between changes the number, and `send` then drops it. The server would go without that change for good.
                while ready(), !send(message) {}
            }
        }
    }

    /// No voice, and his words and Riff's stay out of what others are shown. See docs/calls.md.
    @MainActor private func keepQuiet(_ on: Bool) {
        guard on != live.value.company else { return }
        live.change { $0.company = on }
        send(["type": "company", "on": on])
        voice.silence(on)
        bar.keepPrivate(on)
        Overlay.shared.keepPrivate = on
        Overlay.shared.about("")
        refresh()
    }

    /// Once a second, until he's known to be on a call or talking to another assistant. A session he starts during one is his choice and stays, but
    /// only writes. When one begins during a session, the session ends, as the words are no longer for Riff. Something Riff is in the middle of,
    /// such as joining that call, finishes first, without hearing any more.
    @MainActor private func lookAround(first: Bool = false) {
        looked = now()
        let session = clock.map(ObjectIdentifier.init)
        calls.async { [self] in
            let began = now(), found = Company.here
            Stats.shared.note("others listening", (now() - began) * 1000)
            DispatchQueue.main.async { [self] in
                guard on, !live.value.deaf, clock.map(ObjectIdentifier.init) == session else { return }
                keepQuiet(found)
                // Seen twice: a session here ends one in Riff Live, whose microphone in Chrome closes a moment later.
                if !found { joined = false } else if first { joined = true } else if joined { settled = true }
                else { live.change { $0.deaf = true }; dictation.cancel(); check() }
            }
        }
    }

    /// The shortcut, End, locking the screen. Everything here stops first; the server hears about it last.
    @MainActor func end() {
        guard on else { return }
        live.change { $0.bump(); $0.on = false }
        dictation.cancel()
        Watch.shared.stop()
        voice.stop()
        eyes.end()
        on = false
        if let muteKey { Hotkeys.shared.remove(muteKey) }
        (muteKey, quiet) = (nil, false)
        bar.state.question = nil
        clock?.invalidate()
        clock = nil
        report()
        #if RIFF_TEST
        voice.pretendNoMore()
        #endif
        bar.hide()
        Overlay.shared.session(false, near: .zero)
        Overlay.shared.clear()
        Watch.shared.end()
        Control.shared.rest()
        Control.shared.live.end()
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
        activity = nil
        link.eager = false
        send(["type": "user", "did": "stop"])
        send(["type": "listen", "on": false])
    }

    /// The Stop button. Riff keeps listening. The new number comes first, so nothing sent under
    /// the old one can start while the rest is being stopped.
    private func interrupt(_ did: String) {
        live.change { $0.bump() }
        dictation.cancel()
        Watch.shared.stop()
        Control.shared.dropNotes()
        voice.hush()
        send(["type": "user", "did": did])
        DispatchQueue.main.async { [self] in
            guard on else { return }
            result = nil
            (doing, state, caption, replies) = ("", "idle", "Stopped", [])
            bar.state.question = nil
            Overlay.shared.about("")
            refresh()
        }
    }
    /// False when a stop came in between, and nothing was sent.
    @discardableResult private func send(_ message: [String: Any], done: @escaping () -> Void = {}) -> Bool {
        var message = message
        let number = live.value.number
        message["gen"] = number
        guard let data = try? JSONSerialization.data(withJSONObject: message, options: .withoutEscapingSlashes) else { done(); return true }
        // The server ties sound to the message before it. An old number arriving after a new one would make it drop the sound.
        sending.lock()
        defer { sending.unlock() }
        guard live.value.number == number else { done(); return false }
        link.send(json: data, done: done)
        return true
    }

    /// His choice for Riff only. Nil follows the Mac.
    @MainActor func pick(_ uid: String?) {
        Microphone.chosen = uid
        objectWillChange.send()
        guard on else { return }
        trouble = ""
        (sound, microphone) = (.starting, Microphone.current?.name ?? "the microphone")
        health.value = Health(at: now())
        refresh()
        voice.retry()
    }
    /// What's installed and what's open, by name, so a spoken name can be understood.
    private func sayApps() {
        calls.async { [self] in
            guard live.value.on, live.value.ready else { return }
            send(["type": "apps", "apps": Apps.shared.names()])
        }
    }
    /// Five times a second: is sound coming in, and is the server getting it?
    @MainActor private func check() {
        guard on else { return }
        let live = live.value, time = now()
        // At once if he was only talking. After work, a few seconds later, as a page he changed may still be being saved.
        if state == "working" { worked = time }
        if live.deaf, state == "hearing" || time - worked > 10 { end(); return bar.farewell("You're talking to someone else now, so I stopped listening. Start me again if you need me.") }
        // Each stop needs a new answer, which takes a moment.
        if live.ready, live.confirmed == live.number { answered = time }
        let state = health.value.state(at: time, acknowledged: time - answered < 3)
        bar.meter.tick()
        bar.settle()
        sound = state
        refresh()
        if time - reported > 3 { report() }
        if !settled, !live.deaf, time - looked > 1 { lookAround() }
        if self.state == "hearing" { health.change { $0.confirm() } }
        // The server isn't answering, or he has been talking and it hasn't noticed. A new connection starts it afresh.
        guard live.ready, !live.muted, !live.deaf, self.state == "idle", redials < 3, time - redialed > 20 else { return }
        let ignored = health.value.ignored
        guard ignored || state == .unsent else { return }
        (redials, redialed) = (redials + 1, time)
        NSLog("Riff: connecting again, %@", ignored ? "speech went unnoticed" : "no answer")
        link.start()
    }
    @MainActor private func report() {
        reported = now()
        var numbers: [String: Any] = [:]
        health.change { numbers = $0.report(at: now()) }
        numbers["microphone"] = microphone
        send(["type": "stats", "sound": numbers])
    }

    /// Try the microphone again after a problem. Not while muted: unmuting does that.
    @MainActor private func retry() {
        guard on, !bar.state.muted else { return }
        (trouble, startedAt) = ("", now())
        refresh()
        voice.retry()
    }
    /// The mic button and ⌃⌥M.
    @MainActor func mute() {
        guard on else { return }
        result = nil
        bar.state.muted.toggle()
        let muted = bar.state.muted
        quiet = muted
        if muted { caption = "" }           // so the bar says it's muted
        send(["type": "muted", "on": muted])
        live.change { $0.muted = muted }
        if muted { dictation.cancel() }
        if !muted {
            trouble = ""
            if sound != .good { health.value = Health(at: now()); sound = .starting }    // it may only be opening now
        }
        voice.mute(muted)
        refresh()
    }

    // MARK: sound

    private func heard(_ sound: Data, _ level: Float) {
        let live = live.value
        guard live.on else { return }
        let down = CGEventSource.flagsState(.hidSystemState).contains(.maskCommand)
        let held = !live.muted && !live.deaf && dictation.capture(sound, commandDown: down)
        if held && !diverting && live.ready { send(["type": "dictating"]) }
        diverting = held && live.ready
        if held { health.change { $0.excuse() } }
        else if !live.muted, !live.deaf, ear.hear(level) { eyes.busy(3); eyes.look("speech"); Control.shared.live.speech() }
        let piece = held || live.muted || live.deaf ? Voice.quietChunk : sound
        // Never kept for later: words said while offline must not act when the connection returns.
        if live.ready { link.send(sound: piece) { [self] ok, took in health.change { $0.sent(ok, took: took, at: now()) } } }
        pieces += 1
        guard pieces % 3 == 0 else { return }
        DispatchQueue.main.async { [self] in
            if startedAt > 0 { Stats.shared.note("first sound", (now() - startedAt) * 1000); startedAt = 0; refresh() }
            if !trouble.isEmpty { trouble = ""; refresh() }
        }
    }

    // MARK: the server

    func shareAsks() { send(["type": "asks", "asks": Safety.few ? "few" : "all"]) }
    private func opened() {
        var hello = Control.shared.reply(to: Data(#"{"message":"status"}"#.utf8), from: .riff)
        hello = ["type": "hello", "build": build, "can": ["bar", "end", "burst", "chat", "list"], "displays": hello["displays"] ?? [], "apps": Apps.shared.names(), "asks": Safety.few ? "few" : "all"]
        send(hello)
        var on = false, known = false, company = false, muted = false
        live.change { $0.ready = true; muted = $0.muted; $0.working = false; on = $0.on; known = $0.answered; company = $0.company }
        if on {
            // He may be in the middle of a sentence whose start was lost: "Don't… open Mail". The server waits for quiet first.
            health.change { $0.excuse() }
            // Without `resume` it's him starting a session, which ends one in Riff Live. The server may not have heard that yet.
            if !known { send(["type": "listen", "on": true]) }
            send(["type": "listen", "on": true, "resume": true])
            if company { send(["type": "company", "on": true]) }
            if muted { send(["type": "muted", "on": true]) }
            eyes.look("listen")
            share()
        }
        DispatchQueue.main.async { [self] in connected = true; chat.opened(); refresh() }
    }
    private func closed() {
        live.change { $0.ready = false; $0.bump() }
        dictation.cancel()
        // Nobody is there to see the result of what's running.
        if live.value.on { Watch.shared.stop(); voice.hush() }
        DispatchQueue.main.async { [self] in connected = false; result = nil; bar.state.question = nil; chat.closedLink(); (state, doing) = ("idle", ""); Overlay.shared.about(""); refresh() }
    }

    private func receive(_ data: Data) {
        guard let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let type = message["type"] as? String else { return }
        let stops = Watch.shared.stops          // before looking at the number, so a stop in between is caught below
        var current = false
        live.change { current = message["gen"] as? Int == $0.number; if current { $0.confirmed = $0.number; if $0.on { $0.answered = true } } }
        switch type {
        case "call": call(message, current, stops)
        case "dictated":
            if current, let id = message["id"] as? String, let words = message["text"] as? String { dictation.receive(id, words, error: message["error"] as? String) }
        case "mute": voice.hush()
        case "muted":                       // he said to stop listening
            guard current else { return }
            DispatchQueue.main.async { [self] in if on, !bar.state.muted { mute() } }
        case "end":
            guard current, let number = message["gen"] as? Int else { return }
            let reason = String(Safety.clean(message["reason"] as? String ?? "").prefix(200))
            DispatchQueue.main.async { [self] in
                guard on, live.value.number == number else { return }
                end()
                if !reason.isEmpty { bar.farewell(live.value.company ? "Stopped" : reason) }
            }
        case "chat":                        // he can read it without a session, and after one
            DispatchQueue.main.async { [self] in chat.take(message) }
        case "state", "caption", "question":
            guard current || message["gen"] == nil else { return }
            if type == "state" {
                let state = message["state"] as? String
                live.change { $0.working = state == "working" }
            }
            DispatchQueue.main.async { [self] in if on { show(type, message) } }
        #if RIFF_TEST
        case "test": DispatchQueue.main.async { [self] in test(message) }
        #endif
        default: break
        }
    }

    private func call(_ message: [String: Any], _ current: Bool, _ stops: Int) {
        guard let id = message["id"], let call = message["call"] as? [String: Any], let name = call["message"] as? String,
              let data = try? JSONSerialization.data(withJSONObject: call) else { return }
        func answer(_ reply: [String: Any]) { send(["type": "reply", "id": id, "reply": reply]) }
        let stopped: [String: Any] = ["status": "stopped", "outcomes": [], "left": (call["steps"] as? [Any])?.count ?? 0]
        guard Self.allowed.contains(name) else { return answer(["error": name == "approve" ? "Only the user can approve, in Riff's panel." : "I don't know the message \"\(name)\"."]) }
        let now = live.value
        guard now.on else { return answer(["error": "The user hasn't started a session."]) }
        guard current else { return answer(name == "do" ? stopped : ["error": "That was asked before the user stopped."]) }
        if name == "bar" {
            DispatchQueue.main.async { [self] in
                guard on, live.value.number == now.number else { return answer(["error": "The user stopped."]) }
                let wanted = call["display"] as? UInt32
                guard call["show"] as? Bool ?? true else { return answer(["error": "Riff's bar stays visible during a session."]) }
                guard call["display"] == nil || wanted != nil, bar.bring(to: wanted) else { return answer(["error": "There is no such display."]) }
                let frame = bar.frame
                answer(["status": "done", "display": bar.display, "frame": [frame.minX, frame.minY, frame.width, frame.height].map { Int($0) }])
            }
            return
        }
        calls.async { [self] in
            let reply = Control.shared.reply(to: data, from: .riff, stops: stops)
            // He may have ended the session meanwhile, and then nothing more about his screen leaves the Mac.
            guard live.value.on else { Control.shared.live.tidy(); return answer(["error": "The session ended."]) }
            guard live.value.number == now.number else { return answer(name == "do" ? stopped : ["error": "The user stopped."]) }
            answer(reply)
            if name == "do" { eyes.look("do") }
        }
    }

    // MARK: what he sees

    @MainActor private func show(_ type: String, _ message: [String: Any]) {
        switch type {
        case "state":
            state = message["state"] as? String ?? "idle"
            doing = message["doing"] as? String ?? ""
            switch message["outcome"] as? String {
            case "done": result = (.done, now() + 5)
            case "failed": result = (.failed, now() + 8)
            default: result = nil
            }
            Overlay.shared.about(state == "working" && !live.value.company ? doing : "")
            if state == "hearing" { health.change { $0.confirm() } }
            if state != "idle" { eyes.busy(20) } else { eyes.rest() }
        case "caption":
            let text = message["text"] as? String ?? "", his = message["from"] as? String == "you"
            if his { (caption, replies) = (text.isEmpty ? "" : "“\(text)”", []) } else if !text.isEmpty {
                // A growing reply replaces itself. A new one joins one he may still be reading.
                let growing = replies.last.map(text.hasPrefix) ?? false
                // The button is for the newest reply.
                thread = ThreadLink.read(message["link"]) ?? (growing ? thread : nil)
                if growing { replies.removeLast() } else if now() >= until { replies = [] }
                replies = replies.suffix(3) + [text]
                until = now() + max(8, Double(replies.reduce(0) { $0 + $1.count }) / 14)     // slow reading speed
            }
            if his, message["final"] as? Bool == true { bar.state.question = nil }
        default:
            let options = message["options"] as? [String] ?? [], text = message["question"] as? String ?? ""
            bar.state.question = text.isEmpty ? nil : .init(id: message["id"] as? Int ?? 0, text: text, options: Array(options.prefix(6)), thread: ThreadLink.read(message["link"]))
        }
        refresh()
    }
    @MainActor private var warning: String? {
        guard !live.value.muted else { return nil }
        return switch sound {
        case .silent: "No sound from \(microphone). Click to switch."
        case .quiet: "Can't hear you on \(microphone). Speak up, or click to switch."
        case .stopped: "\(microphone) stopped sending sound. Click to switch."
        case .unsent: "Riff's server isn't getting your sound."
        case .starting, .good: nil
        }
    }
    @MainActor private func refresh() {
        guard on else { return }
        let bar = bar.state, muted = muteKey == nil ? "Muted. You can type." : "Muted. \(Hotkeys.show(Self.muteShortcut)) to unmute."
        // Gone while he speaks and for good once he has. Kept long enough to read, and then until something else is news.
        let reading = !replies.isEmpty && state != "hearing" && (now() < until || state != "working" && warning == nil)
        let (line, base): (String, BarState.Kind) =
            !trouble.isEmpty && !bar.muted ? (trouble, .problem)
            : !connected ? ("Connecting to Riff… It can't hear you yet.", .problem)
            : bar.question.map { ($0.text, .listening) }
            ?? (reading
                ? (replies.joined(separator: "\n\n"), state == "working" ? .working : .listening) : nil)
            ?? (state == "hearing" || state == "working" ? nil : warning.map { ($0, .problem) })
            ?? (state == "working" ? (doing.isEmpty ? caption : doing, .working)
            : state == "hearing" ? (caption.isEmpty ? "Hearing you" : caption, .hearing)
            : !caption.isEmpty ? (caption, .listening)
            : bar.muted ? (muted, .listening)
            : sound == .good ? ("Listening", .listening) : ("Starting…", .listening))
        let kind = base == .listening && state == "idle" && bar.question == nil && now() < (result?.until ?? 0) ? result?.kind ?? base : base
        // Others may be looking at his screen, so on a call there's only a status: never his words, Riff's or an option. Those are in the chat.
        let call = live.value.company, shown = !call ? line
            : kind == .problem ? (connected ? "Can't hear you" : "Connecting to Riff…")
            : bar.question != nil ? "Needs an answer" : kind == .working || kind == .done || kind == .failed ? "" : reading ? "Answered" : kind == .hearing ? "Hearing you"
            : bar.muted ? muted : "You're on a call, so I'll only write"
        if bar.call != call { bar.call = call }
        if let dictating = dictation.status, !bar.muted, connected {
            let mode: BarState.Kind = dictating == "Transcribing…" ? .working : .hearing
            if bar.line != dictating { bar.line = dictating }
            if bar.kind != mode { bar.kind = mode }
            if bar.thread != nil { bar.thread = nil }
            return
        }
        if bar.line != shown { bar.line = shown }
        if bar.kind != kind { bar.kind = kind }
        // Only beside the words it belongs to.
        let about = !trouble.isEmpty && !bar.muted || !connected ? nil : call ? (bar.question != nil || reading ? Link.chat : nil) : bar.question.map(\.thread) ?? (reading ? thread : nil)
        if bar.thread != about { bar.thread = about }
    }

    #if RIFF_TEST
    @MainActor private var testClip: [Int16] = []
    @MainActor private func startTests() { NSLog("Riff: this is a test build") }
    /// Only in test builds, which only talk to 127.0.0.1. See session-test/fake.ts.
    @MainActor private func test(_ m: [String: Any]) {
        switch m["do"] as? String {
        case "clip": testClip = Data(base64Encoded: m["pcm"] as? String ?? "")?.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) } ?? []
        case "say": voice.pretend(Data(base64Encoded: m["pcm"] as? String ?? "")?.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) } ?? [])
        case "microphone": voice.real = m["on"] as? Bool ?? false
        case "press":
            // The real shortcut, sent as keys. Skipped if it isn't registered, since the keys would reach the app in front.
            guard hotkey != nil, let keys = try? Shortcut(Self.shortcut) else { return }
            for down in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: keys.code, keyDown: down); e?.flags = keys.flags; e?.post(tap: .cghidEventTap) }
        case "typed": bar.typed(m["text"] as? String ?? "")
        case "stop":
            interrupt("stop")
            // A call that was on its way when he pressed it.
            if let late = m["then"], let data = try? JSONSerialization.data(withJSONObject: late) { receive(data) }
        case "later": DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(m["ms"] as? Int ?? 0)) { [self] in test(m["then"] as? [String: Any] ?? [:]) }
        case "move": Watch.shared.moveForTest()
        case "key", "click":
            let bar = bar.frame
            Watch.shared.pressForTest(key: m["do"] as? String == "key", at: m["bar"] as? Bool == true ? CGPoint(x: bar.minX + 60, y: bar.midY) : CGPoint(x: bar.midX, y: bar.maxY + 300))
        case "box": self.bar.pretendTyping(m["on"] as? Bool ?? false)
        case "look": eyes.look("speech")
        case "mute": mute()
        case "forge": Task { @MainActor in var result = await Overlay.shared.keys.forge(); result["type"] = "forged"; send(result) }
        case "stats":
            var usage = rusage()
            getrusage(RUSAGE_SELF, &usage)
            func seconds(_ t: timeval) -> Double { Double(t.tv_sec) + Double(t.tv_usec) / 1e6 }
            send(["type": "numbers", "notes": Stats.shared.notes.value, "cpu": seconds(usage.ru_utime) + seconds(usage.ru_stime), "up": now(),
                       "bar": [bar.frame.minX, bar.frame.minY, bar.frame.width, bar.frame.height], "visible": bar.visible, "window": bar.number, "line": bar.state.line, "front": NSWorkspace.shared.frontmostApplication?.localizedName ?? ""])
        default: break
        }
    }
    #endif
}

/// Times only, never contents.
final class Stats: @unchecked Sendable {
    static let shared = Stats()
    let notes = Locked<[String: [Double]]>([:])
    func note(_ name: String, _ ms: Double) { notes.change { $0[name, default: []].append(ms.rounded()); if $0[name]!.count > 500 { $0[name]!.removeFirst() } } }
}
