import AppKit

/// The two keys that answer Riff's approval question, only while it's up. This is a tap instead of a hotkey, because only
/// a tap shows where a key came from: keys sent by Riff or another program never approve. See `Approvals.physical`.
@MainActor final class ApprovalKeys {
    nonisolated static let allow = "ctrl+alt+y", refuse = "ctrl+alt+n"
    private var tap: CFMachPort?, source: CFRunLoopSource?
    nonisolated init() {}

    private var token: String?
    /// The keys answer this one question. Nil when none is up.
    nonisolated func listen(for token: String?) { MainActor.assumeIsolated { self.token = token; set(token != nil) } }
    private func set(_ on: Bool) {
        guard on != (tap != nil) else { return }
        if !on {
            if let tap { CFMachPortInvalidate(tap) }
            if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
            (tap, source) = (nil, nil)
            return
        }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: 1 << CGEventType.keyDown.rawValue,
                                          callback: { _, type, event, me in
            let keys = Unmanaged<ApprovalKeys>.fromOpaque(me!).takeUnretainedValue()
            return MainActor.assumeIsolated { keys.took(type, event) } ? nil : Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return }
        self.tap = tap
        source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    }
    /// True when the key was an answer.
    private func took(_ type: CGEventType, _ event: CGEvent) -> Bool {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { if let tap { CGEvent.tapEnable(tap: tap, enable: true) }; return false }
        guard type == .keyDown, event.getIntegerValueField(.keyboardEventAutorepeat) == 0 else { return false }
        let held = event.flags.intersection([.maskCommand, .maskShift, .maskAlternate, .maskControl]), code = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
        for (text, allow) in [(Self.allow, true), (Self.refuse, false)] {
            guard let token, let keys = try? Shortcut(text), keys.code == code, keys.flags == held else { continue }
            #if RIFF_TEST
            seen.append([.eventSourceUnixProcessID, .eventSourceStateID, .eventSourceUserData].map { event.getIntegerValueField($0) })
            Overlay.shared.choose(allow, token, by: NSEvent(cgEvent: event))
            return true       // so a test's keys never reach the app in front
            #else
            guard let pressed = NSEvent(cgEvent: event), Approvals.physical(pressed) else { return false }
            Overlay.shared.choose(allow, token, by: pressed)
            return true
            #endif
        }
        return false
    }

    #if RIFF_TEST
    private var seen: [[Int64]] = []
    /// Tries to approve the way another program could. Every try must fail.
    func forge() async -> [String: Any] {
        seen = []
        let overlay = Overlay.shared
        guard let panel = overlay.question, let token = overlay.stateForTest["asked"] as? String, let keys = try? Shortcut(Self.allow) else { return ["asked": false] }
        try? await Task.sleep(for: .milliseconds(700))
        for state: CGEventSourceStateID in [.hidSystemState, .combinedSessionState, .privateState] {
            for lie in [false, true] {
                for place: CGEventTapLocation in [.cghidEventTap, .cgSessionEventTap] {
                    let key = CGEvent(keyboardEventSource: CGEventSource(stateID: state), virtualKey: keys.code, keyDown: true)!
                    key.flags = keys.flags
                    if lie { for (field, value) in [(CGEventField.eventSourceUnixProcessID, Int64(0)), (.eventSourceStateID, 1), (.eventSourceUserData, 0)] { key.setIntegerValueField(field, value: value) } }
                    key.post(tap: place)
                    try? await Task.sleep(for: .milliseconds(60))
                }
            }
        }
        // Clicks sent straight to Riff, so his pointer stays where it is.
        let at = Overlay.allowForTest(panel), spot = CGPoint(x: at.first ?? 0, y: at.dropFirst().first ?? 0)
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            let click = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: type, mouseCursorPosition: spot, mouseButton: .left)!
            click.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
            click.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(panel.windowNumber))
            click.postToPid(getpid())
        }
        try? await Task.sleep(for: .milliseconds(200))
        func buttons(_ view: NSView) -> [NSButton] { (view as? NSButton).map { [$0] } ?? view.subviews.flatMap(buttons) }
        _ = buttons(panel.contentView!).last?.accessibilityPerformPress()
        try? await Task.sleep(for: .milliseconds(200))
        return ["asked": true, "keysSeen": seen, "stillAsking": overlay.stateForTest["asked"] as? String == token, "granted": Approvals.shared.find(token)?.granted ?? true]
    }
    #endif
}
