import AppKit
import Carbon

/// Command alone turns the microphone into a text input, never a request to the assistant.
/// The tap, microphone and connection have different queues. Only this short-lived take crosses them.
final class Dictation: @unchecked Sendable {
    private final class Take: @unchecked Sendable {
        let id = UUID().uuidString, started = now()
        var sound = Data(), released = false, overflow = false, sent = false
        var field: Field?   // only on the typing queue
    }
    private let current = Locked<Take?>(nil)
    private let queue = DispatchQueue(label: "riff.dictation", qos: .userInitiated)
    var enabled: () -> Bool = { false }
    var submit: (String, Data) -> Void = { _, _ in }
    var show: (String?) -> Void = { _ in }

    /// On the event tap. We observe shortcuts but never consume the events.
    func command(_ down: Bool?) {
        guard let down else { return cancel() }
        if down {
            guard enabled() else { return }
            cancel()
            let take = Take()
            current.value = take
            // Don't read the focus or flash the bar for ordinary shortcuts. Capture audio from key-down.
            queue.asyncAfter(deadline: .now() + 0.18) { [self] in
                guard active(take) else { return }
                take.field = Field.focused()
                if active(take) { show(take.field == nil ? "Focus a text field first" : "Dictating · release ⌘ to type") }
            }
            // If macOS ever drops key-up, discard the recording. Never pass an overlong hold to the assistant.
            queue.asyncAfter(deadline: .now() + 76) { [weak self, weak take] in
                guard let self, let take, active(take), !take.released else { return }
                current.change { held in
                    if held === take { take.sound = Data(); take.overflow = true }
                }
                show("Too long · release ⌘ and try again")
                if !CGEventSource.flagsState(.hidSystemState).contains(.maskCommand) { finish(take, nil) }
            }
        } else {
            guard let take = current.value, now() - take.started >= 0.18 else { return cancel() }
            // Allow for the last microphone buffer still in transit at key-up.
            queue.asyncAfter(deadline: .now() + 0.1) { [self, take] in
                guard active(take) else { return }
                var clip: Data?
                current.change { held in
                    guard held === take, !take.released else { return }
                    take.released = true
                    clip = take.sound
                    take.sound = Data()
                }
                guard let clip else { return }
                guard let field = take.field, field == Field.focused() else { return finish(take, "Focus a text field and try again") }
                guard !take.overflow else { return finish(take, "Dictate up to 75 seconds at a time") }
                guard clip.count >= 6400, active(take) else { return finish(take, nil) }
                take.sent = true
                show("Transcribing…")
                submit(take.id, clip)
                queue.asyncAfter(deadline: .now() + 23) { [weak self, weak take] in
                    if let take { self?.finish(take, "Dictation timed out") }
                }
            }
        }
    }

    /// The ordinary listener gets silence even if there's no valid field or the take is too long.
    func capture(_ piece: Data) -> Bool {
        var took = false
        current.change { held in
            guard let held, !held.released else { return }
            took = true
            if !held.overflow, held.sound.count + piece.count <= 75 * 32000 { held.sound.append(piece) }
            else { held.overflow = true }
        }
        return took
    }
    private func active(_ take: Take) -> Bool { current.value === take && enabled() }
    private func finish(_ take: Take, _ message: String?) {
        var ended = false
        current.change { held in if held === take { held = nil; ended = true } }
        if ended {
            show(message)
            if message != nil { queue.asyncAfter(deadline: .now() + 2) { [self] in if current.value == nil { show(nil) } } }
        }
    }
    func cancel() { if let take = current.value { finish(take, nil) } }

    func receive(_ id: String, _ words: String) {
        queue.async { [self] in
            guard let take = current.value, take.sent, take.id == id, active(take), let field = take.field else { return }
            let text = words.components(separatedBy: CharacterSet.controlCharacters.union(.newlines)).joined(separator: " ").trimmingCharacters(in: .whitespaces)
            guard !text.isEmpty, text.utf16.count <= 8000 else { return finish(take, "No clear dictation") }
            guard field == Field.focused(), active(take) else { return finish(take, "Focus changed · nothing typed") }
            let ok = field.insert(text) { self.active(take) }
            finish(take, ok ? "Dictated" : "Typing stopped · check the field")
        }
    }

    /// Never focus, click or submit. Pin the actual AX element and its selection, not a window title.
    private struct Field: Equatable {
        let pid: pid_t, element: Element, selection: NSRange?
        static func focused() -> Field? {
            guard !IsSecureEventInputEnabled(), let pid = frontApp()?.processIdentifier, Safety.refusal(pid: pid) == nil,
                  let element = Element.app(pid).element(kAXFocusedUIElementAttribute), let facts = Facts.read(element)?.facts,
                  facts.text, facts.enabled, !facts.password else { return nil }
            var range = CFRange(), selection: NSRange?
            if let v = element.value(kAXSelectedTextRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID(),
               AXValueGetValue(v as! AXValue, .cfRange, &range) { selection = NSRange(location: range.location, length: range.length) }
            return Field(pid: pid, element: element, selection: selection)
        }
        func insert(_ text: String, whileActive: () -> Bool) -> Bool {
            let app = Element.app(pid)
            func safe() -> Bool {
                frontApp()?.processIdentifier == pid && app.element(kAXFocusedUIElementAttribute) == element &&
                element.string(kAXSubroleAttribute) != kAXSecureTextFieldSubrole && !IsSecureEventInputEnabled() &&
                CGEventSource.flagsState(.hidSystemState).isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate, .maskShift]) && whileActive()
            }
            let web = Reader().isWeb(pid)
            if !web, element.settable(kAXSelectedTextAttribute) {
                return safe() && element.set(kAXSelectedTextAttribute, text as NSString) == .success
            }
            // Chromium editors need real input events. Never retry a partial write.
            guard web || element.settable(kAXValueAttribute) else { return false }
            do {
                try Input.type(text, pid: pid, soft: false) {
                    guard safe() else { throw Refusal("The field changed.") }
                }
                return true
            } catch { return false }
        }
    }
}
