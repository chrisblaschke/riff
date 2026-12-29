import AppKit
import Carbon

/// Shortcuts that work in every app. macOS keeps each press from reaching the app in front, and no approval is needed.
@MainActor final class Hotkeys {
    static let shared = Hotkeys()
    private var keys: [UInt32: (ref: EventHotKeyRef, run: (TimeInterval) -> Void)] = [:]
    private var count: UInt32 = 0

    private init() {
        var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            let time = GetEventTime(event)
            MainActor.assumeIsolated { Hotkeys.shared.keys[id.id]?.run(time) }
            return noErr
        }, 1, &kind, nil, nil)
    }

    /// Nil when the keys can't be used. `run` gets the time of the press.
    func add(_ text: String, _ run: @escaping (TimeInterval) -> Void) -> UInt32? {
        guard let keys = try? Shortcut(text) else { return nil }
        let pairs: [(CGEventFlags, Int)] = [(.maskCommand, cmdKey), (.maskShift, shiftKey), (.maskAlternate, optionKey), (.maskControl, controlKey)]
        let modifiers = pairs.reduce(0) { keys.flags.contains($1.0) ? $0 | $1.1 : $0 }
        guard modifiers & ~shiftKey != 0, !Self.usedByMacOS(Int(keys.code), modifiers) else { return nil }
        count += 1
        var ref: EventHotKeyRef?
        guard RegisterEventHotKey(UInt32(keys.code), UInt32(modifiers), EventHotKeyID(signature: 0x52494646, id: count), GetApplicationEventTarget(),
                                  OptionBits(kEventHotKeyExclusive), &ref) == noErr, let ref else { return nil }
        self.keys[count] = (ref, run)
        return count
    }
    func remove(_ id: UInt32) { if let old = keys.removeValue(forKey: id) { UnregisterEventHotKey(old.ref) } }

    private static func usedByMacOS(_ code: Int, _ modifiers: Int) -> Bool {
        var list: Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&list) == noErr, let all = list?.takeRetainedValue() as? [[String: Any]] else { return false }
        return all.contains { $0[kHISymbolicHotKeyEnabled] as? Bool == true && $0[kHISymbolicHotKeyCode] as? Int == code && $0[kHISymbolicHotKeyModifiers] as? Int == modifiers }
    }

    /// "ctrl+alt+space" as ⌃⌥Space.
    nonisolated static func show(_ text: String) -> String {
        let marks = ["ctrl": "⌃", "alt": "⌥", "shift": "⇧", "cmd": "⌘", "return": "↩", "delete": "⌫"]
        return text.split(separator: "+").map { marks[String($0)] ?? $0.capitalized }.joined()
    }
    /// The text for keys he presses while choosing a shortcut.
    static func text(_ event: NSEvent) -> String? {
        let pairs: [(NSEvent.ModifierFlags, String)] = [(.control, "ctrl"), (.option, "alt"), (.shift, "shift"), (.command, "cmd")]
        let held = pairs.filter { event.modifierFlags.contains($0.0) }.map(\.1)
        let named = [kVK_Space: "space", kVK_Return: "return", kVK_Tab: "tab", kVK_Delete: "delete", kVK_LeftArrow: "left", kVK_RightArrow: "right", kVK_UpArrow: "up", kVK_DownArrow: "down"]
        guard let key = named[Int(event.keyCode)] ?? event.characters(byApplyingModifiers: [])?.lowercased(), key.count > 1 || key.first?.isLetter == true || key.first?.isNumber == true else { return nil }
        return (held + [key]).joined(separator: "+")
    }
}
