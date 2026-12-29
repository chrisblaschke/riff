import AppKit
import Carbon

/// Marks events Riff sends, so it can tell its own input from the user's.
let riffMark: Int64 = 0x52494646

/// Watches for his mouse, clicks and keys while Riff is acting or drawing. It only listens, and it keeps nothing but the time.
final class Watch: @unchecked Sendable {
    static let shared = Watch()
    private let lock = NSLock()
    private var tap: CFMachPort?
    private var users = 0
    private var input = 0.0, press = 0.0, stopped = 0.0, count = 0
    private var place = CGPoint.zero                                  // where the pointer was last seen
    private var moved: (from: CGPoint, time: TimeInterval) = (.zero, 0)
    var onEscape: () -> Void = {}
    /// True on a lone Command press, false on release, nil cancels (a shortcut or click).
    var onCommand: (Bool?) -> Void = { _ in }

    private init() {
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread { [self] in
            let kinds: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .scrollWheel, .keyDown, .flagsChanged]
            tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                    eventsOfInterest: kinds.reduce(0) { $0 | 1 << $1.rawValue }, callback: { _, type, event, _ in
                Watch.shared.saw(type, event)
                return Unmanaged.passUnretained(event)
            }, userInfo: nil)
            if let tap {
                CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
                CGEvent.tapEnable(tap: tap, enable: false)
            }
            ready.signal()
            CFRunLoopRun()
        }
        thread.qualityOfService = .userInteractive
        thread.name = "riff.watch"
        thread.start()
        ready.wait()
    }

    /// Whether Riff can see his input. macOS can turn the watch off, and Riff must not act until it's back.
    var working: Bool {
        guard let tap else { return false }
        lock.lock(); defer { lock.unlock() }
        return users == 0 || CGEvent.tapIsEnabled(tap: tap)
    }
    func begin() {
        lock.lock()
        users += 1
        if users == 1 { rest() }
        lock.unlock()
        if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
    }
    /// The pointer's place now, so the next movement is measured from here.
    private func rest() { place = CGEvent(source: nil)?.location ?? place; moved = (place, 0) }
    func pointerPutBack() { lock.lock(); rest(); lock.unlock() }
    func end() {
        lock.lock()
        users -= 1
        let idle = users == 0
        lock.unlock()
        if idle, let tap { CGEvent.tapEnable(tap: tap, enable: false) }
    }

    #if RIFF_TEST
    /// One jump of the pointer, as the watch would see it, without moving his.
    func moveForTest() {
        lock.lock(); let last = place; lock.unlock()
        guard let here = CGEvent(source: nil)?.location, let event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: here.x + (last.x > here.x + 20 ? 0 : 40), y: here.y), mouseButton: .left) else { return }
        saw(.mouseMoved, event)
    }
    /// A key or a click, as the watch would see it. Nothing is sent to any app.
    func pressForTest(key: Bool, at point: CGPoint) {
        guard let event = key ? CGEvent(keyboardEventSource: nil, virtualKey: 105, keyDown: true) : CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left) else { return }
        event.location = point
        saw(event.type, event)
    }
    func breakForTest() { if let tap { CGEvent.tapEnable(tap: tap, enable: false) } }
    #endif

    /// When he last did something, and when he last asked Riff to stop.
    var lastInput: TimeInterval { lock.lock(); defer { lock.unlock() }; return input }
    /// The same for keys and clicks alone.
    var lastPress: TimeInterval { lock.lock(); defer { lock.unlock() }; return press }
    var lastStop: TimeInterval { lock.lock(); defer { lock.unlock() }; return stopped }
    /// Goes up with every Stop. A request that arrived under an older number never acts.
    var stops: Int { lock.lock(); defer { lock.unlock() }; return count }
    func stop() { lock.lock(); stopped = now(); count += 1; lock.unlock(); halted() }
    private func halted() { Approvals.shared.cancel(); Signals.shared.wake() }

    private func saw(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            onCommand(nil)
            // Something was missed. Treat it as him.
            lock.lock(); input = now(); press = input; let wanted = users > 0; lock.unlock()
            if wanted, let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return Signals.shared.wake()
        }
        if event.getIntegerValueField(.eventSourceUserData) == riffMark {
            if type == .mouseMoved || type == .leftMouseDragged { lock.lock(); place = event.location; moved = (place, now()); lock.unlock() }
            return
        }
        if type == .flagsChanged {
            let key = Int(event.getIntegerValueField(.keyboardEventKeycode))
            if (key == kVK_Command || key == kVK_RightCommand), event.flags.isDisjoint(with: [.maskShift, .maskAlternate, .maskControl, .maskSecondaryFn]),
               event.getIntegerValueField(.eventSourceUnixProcessID) == 0 {
                onCommand(event.flags.contains(.maskCommand))
            } else { onCommand(nil) }
            return
        }
        if [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel].contains(type) { onCommand(nil) }
        let time = now()
        let escaped = type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == kVK_Escape
        lock.lock()
        if type == .mouseMoved {
            // A resting hand jitters by a point or two.
            if time - moved.time > 0.25 { moved = (place, time) }
            place = event.location
            guard hypot(event.location.x - moved.from.x, event.location.y - moved.from.y) >= 3 else { lock.unlock(); return }
        }
        input = time
        if [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type) { press = time }
        lock.unlock()
        Signals.shared.wake()
        if escaped { onEscape() }
    }
}

/// Makes and sends mouse and key events.
enum Input {
    enum Button: String { case left, right, middle }
    /// Where events go: to one window in the background, or through the real pointer.
    enum Route { case window(pid_t, CGWindowID, CGPoint), real }

    private static let source = CGEventSource(stateID: .privateState)

    static func mouse(_ type: CGEventType, _ point: CGPoint, _ button: Button = .left, clicks: Int = 1, flags: CGEventFlags = [], time: UInt64? = nil, route: Route) {
        let cg: CGMouseButton = switch button { case .left: .left; case .right: .right; case .middle: .center }
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: cg) else { return }
        event.setIntegerValueField(.mouseEventClickState, value: type == .mouseMoved ? 0 : Int64(clicks))
        event.flags = flags
        send(event, point, time, route)
    }

    static func wheel(_ dx: Int32, _ dy: Int32, at point: CGPoint, route: Route) {
        guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0) else { return }
        event.location = point
        send(event, point, nil, route)
    }

    private static func send(_ event: CGEvent, _ point: CGPoint, _ time: UInt64?, _ route: Route) {
        event.setIntegerValueField(.eventSourceUserData, value: riffMark)
        // The true time. Chromium crashes on a click that claims to be older than its page.
        event.timestamp = time ?? DispatchTime.now().uptimeNanoseconds
        switch route {
        case .real: Aside.step(from: point); event.post(tap: .cghidEventTap)
        case .window(let pid, let window, let origin):
            Private.route(event, pid: pid, window: window, local: CGPoint(x: point.x - origin.x, y: point.y - origin.y))
            Private.post(event, to: pid)
        }
    }

    static func key(_ code: CGKeyCode, down: Bool, flags: CGEventFlags = [], text: String? = nil, pid: pid_t) {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { return }
        event.flags = flags
        if let text { let units = Array(text.utf16); event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        event.setIntegerValueField(.eventSourceUserData, value: riffMark)
        event.timestamp = DispatchTime.now().uptimeNanoseconds
        Private.post(event, to: pid, key: true)
    }

    /// Types text one character at a time, so pages that listen for keys see each one. `before` throws to stop.
    /// A soft newline is Shift+Return, which starts a line where a plain Return might send.
    static func type(_ text: String, pid: pid_t, soft: Bool, before: () throws -> Void) throws {
        for character in text {
            try before()
            switch character {
            case "\n": tap(CGKeyCode(kVK_Return), flags: soft ? .maskShift : [], pid: pid)
            default:
                let known = Layout.code(for: character)
                let flags: CGEventFlags = known?.shift == true ? .maskShift : []
                key(known?.code ?? 0, down: true, flags: flags, text: String(character), pid: pid)
                key(known?.code ?? 0, down: false, flags: flags, text: String(character), pid: pid)
            }
        }
    }
    static func tap(_ code: CGKeyCode, flags: CGEventFlags = [], pid: pid_t) {
        key(code, down: true, flags: flags, pid: pid)
        key(code, down: false, flags: flags, pid: pid)
    }
}

/// A shortcut such as "cmd+shift+s" or "return".
struct Shortcut {
    let key: String, code: CGKeyCode, flags: CGEventFlags

    init(_ text: String) throws {
        var flags: CGEventFlags = [], key = ""
        for part in text.lowercased().split(separator: "+", omittingEmptySubsequences: false).map({ $0.trimmingCharacters(in: .whitespaces) }) {
            switch part {
            case "cmd", "command", "⌘": flags.insert(.maskCommand)
            case "shift", "⇧": flags.insert(.maskShift)
            case "alt", "option", "opt", "⌥": flags.insert(.maskAlternate)
            case "ctrl", "control", "⌃": flags.insert(.maskControl)
            case "fn": flags.insert(.maskSecondaryFn)
            default: key = part.isEmpty ? "+" : part
            }
        }
        if let named = Self.named[key] { code = CGKeyCode(named) }
        else if key.count == 1, let known = Layout.code(for: Character(key)) { code = known.code; if known.shift { flags.insert(.maskShift) } }
        else { throw Refusal("I don't know the key \"\(text)\".") }
        self.key = key
        self.flags = flags
    }

    /// By key, not by name, so no spelling of Return gets past the safety check.
    var returns: Bool { [kVK_Return, kVK_ANSI_KeypadEnter].contains(Int(code)) || (flags.contains(.maskControl) && ["j", "m", "o"].contains(key)) }
    var deletes: Bool { [kVK_Delete, kVK_ForwardDelete].contains(Int(code)) || (flags.contains(.maskControl) && ["h", "d"].contains(key)) }
    var spaces: Bool { Int(code) == kVK_Space }
    /// Keys that only move around.
    var moves: Bool {
        [kVK_LeftArrow, kVK_RightArrow, kVK_UpArrow, kVK_DownArrow, kVK_Home, kVK_End, kVK_PageUp, kVK_PageDown, kVK_Tab, kVK_Escape].contains(Int(code))
            && flags.isDisjoint(with: [.maskCommand, .maskControl])
    }
    /// To the top or the bottom of a web page. In Finder, cmd+down opens things.
    var jumps: Bool { [kVK_UpArrow, kVK_DownArrow].contains(Int(code)) && flags.intersection([.maskCommand, .maskControl, .maskAlternate, .maskShift]) == .maskCommand }

    private static let named: [String: Int] = [
        "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "escape": kVK_Escape, "esc": kVK_Escape,
        "delete": kVK_Delete, "backspace": kVK_Delete, "forwarddelete": kVK_ForwardDelete, "left": kVK_LeftArrow, "right": kVK_RightArrow,
        "up": kVK_UpArrow, "down": kVK_DownArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9,
        "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12]
    /// How menus store this key, for finding the matching menu item.
    var menuModifiers: Int {
        (flags.contains(.maskShift) ? 1 : 0) | (flags.contains(.maskAlternate) ? 2 : 0) | (flags.contains(.maskControl) ? 4 : 0) | (flags.contains(.maskCommand) ? 0 : 8)
    }
}

/// Which key types which character on his keyboard layout.
enum Layout {
    static func code(for character: Character) -> (code: CGKeyCode, shift: Bool)? { table[character] }
    private static let table: [Character: (code: CGKeyCode, shift: Bool)] = onMain {
        var table: [Character: (code: CGKeyCode, shift: Bool)] = [:]
        guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return table }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        data.withUnsafeBytes { bytes in
            let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress!
            for shift in [false, true] {
                for code in 0..<UInt16(50) {
                    var dead: UInt32 = 0, length = 0, units = [UniChar](repeating: 0, count: 4)
                    guard UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), shift ? UInt32(shiftKey >> 8) : 0, UInt32(LMGetKbdType()),
                                         OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &length, &units) == noErr, length == 1,
                          let character = String(utf16CodeUnits: units, count: 1).first, table[character] == nil else { continue }
                    table[character] = (CGKeyCode(code), shift)
                }
            }
        }
        table[" "] = (CGKeyCode(kVK_Space), false)
        return table
    }
}
