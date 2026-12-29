import AppKit
import ApplicationServices

/// A small, quick wrapper over the accessibility API.
struct Element: Hashable {
    let ax: AXUIElement
    init(_ ax: AXUIElement) { self.ax = ax }
    static func app(_ pid: pid_t) -> Element {
        let element = Element(AXUIElementCreateApplication(pid))
        AXUIElementSetMessagingTimeout(element.ax, 1)
        return element
    }
    static func == (a: Element, b: Element) -> Bool { CFEqual(a.ax, b.ax) }
    func hash(into hasher: inout Hasher) { hasher.combine(CFHash(ax)) }

    func value(_ name: String) -> AnyObject? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(ax, name as CFString, &value) == .success ? value : nil
    }
    func string(_ name: String) -> String? { value(name) as? String }
    func bool(_ name: String) -> Bool? { value(name) as? Bool }
    func element(_ name: String) -> Element? {
        guard let value = value(name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return Element(value as! AXUIElement)
    }
    func elements(_ name: String) -> [Element] { (value(name) as? [AXUIElement])?.map(Element.init) ?? [] }
    var children: [Element] { elements(kAXChildrenAttribute) }

    /// Several attributes in one round trip. Missing ones are nil.
    func values(_ names: [String]) -> [AnyObject?]? {
        var values: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(ax, names as CFArray, [], &values) == .success, let list = values as? [AnyObject] else { return nil }
        return list.map { item in
            if CFGetTypeID(item) == AXValueGetTypeID(), AXValueGetType(item as! AXValue) == .axError { return nil }
            return item is NSNull ? nil : item
        }
    }

    /// Every name an app gives this, for the safety check. A label and its help or identifier can disagree.
    var names: [String] {
        (values([kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute, "AXDOMIdentifier"]) ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }
    }
    var actions: [String] {
        var names: CFArray?
        return AXUIElementCopyActionNames(ax, &names) == .success ? (names as? [String]) ?? [] : []
    }
    func settable(_ name: String) -> Bool {
        var result = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(ax, name as CFString, &result) == .success && result.boolValue
    }
    @discardableResult func set(_ name: String, _ value: AnyObject) -> AXError { AXUIElementSetAttributeValue(ax, name as CFString, value) }
    func perform(_ action: String) -> AXError { AXUIElementPerformAction(ax, action as CFString) }

    var pid: pid_t {
        var pid: pid_t = 0
        AXUIElementGetPid(ax, &pid)
        return pid
    }
    /// The window that holds this element.
    var window: Element? { string(kAXRoleAttribute) == kAXWindowRole ? self : element(kAXWindowAttribute) ?? element(kAXTopLevelUIElementAttribute) }

    /// The deepest element at a screen point within this app, even when another app covers it.
    func hit(_ point: CGPoint) -> Element? {
        var found: AXUIElement?
        return AXUIElementCopyElementAtPosition(ax, Float(point.x), Float(point.y), &found) == .success ? found.map(Element.init) : nil
    }
}

func axPoint(_ value: AnyObject?) -> CGPoint? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
}
func axSize(_ value: AnyObject?) -> CGSize? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    return AXValueGetValue(value as! AXValue, .cgSize, &size) ? size : nil
}

/// What a control looked like when it was read. Password fields never carry a value.
struct Facts: Equatable {
    var role = "", subrole = "", label = "", value = "", frame = CGRect.zero
    var enabled = true, focused = false, selected = false, expanded: Bool?
    /// Where the label came from, and what the app calls it in its code, for when nothing else names it.
    var source = "", code = ""

    static let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPositionAttribute, kAXSizeAttribute,
                        kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, kAXExpandedAttribute, kAXPlaceholderValueAttribute,
                        kAXHelpAttribute, kAXChildrenAttribute, kAXVisibleChildrenAttribute, kAXVisibleRowsAttribute, kAXIdentifierAttribute, kAXTitleUIElementAttribute]
    var password: Bool { subrole == kAXSecureTextFieldSubrole }
    var text: Bool { [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, "AXSearchField"].contains(role) }
    var center: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }

    /// Reads one element, and its children when asked. Nil when it no longer exists.
    static func read(_ element: Element) -> (facts: Facts, children: [Element])? {
        guard let v = element.values(names), let role = v[0] as? String else { return nil }
        var facts = Facts()
        facts.role = role
        facts.subrole = v[1] as? String ?? ""
        facts.frame = CGRect(origin: axPoint(v[4]) ?? .zero, size: axSize(v[5]) ?? .zero)
        facts.enabled = v[6] as? Bool ?? true
        facts.focused = v[7] as? Bool ?? false
        facts.selected = v[8] as? Bool ?? false
        facts.expanded = v[9] as? Bool
        for (i, source) in [(2, "title"), (3, "description"), (10, "placeholder"), (11, "help")] {
            if let text = v[i] as? String, !text.isEmpty { (facts.label, facts.source) = (text, source); break }
        }
        if facts.label.isEmpty, let named = v[16], CFGetTypeID(named) == AXUIElementGetTypeID(), let other = Element(named as! AXUIElement).values([kAXValueAttribute, kAXTitleAttribute]) {
            facts.label = other.lazy.compactMap { $0 as? String }.first { !$0.isEmpty } ?? ""
            facts.source = "label beside it"
        }
        if let name = [kAXCloseButtonSubrole: "Close window", kAXMinimizeButtonSubrole: "Minimize window", kAXZoomButtonSubrole: "Zoom window", kAXFullScreenButtonSubrole: "Full screen"][facts.subrole] { facts.label = name }
        if facts.label.isEmpty, coded.contains(role) { facts.code = words(v[15] as? String ?? "") }
        if !facts.password, valued.contains(role) { facts.value = describe(element.value(kAXValueAttribute)) }
        // Long lists in Finder and Mail only report what's on screen here.
        let children = [v[14], v[13], v[12]].lazy.compactMap { $0 as? [AXUIElement] }.first { !$0.isEmpty } ?? []
        return (facts, children.map(Element.init))
    }
    private static let coded: Set<String> = [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXTextFieldRole, "AXSwitch", "AXToggleButton"]
    /// "newFolderButton" is "new Folder". Generated ones say nothing.
    static func words(_ id: String) -> String {
        guard id.count < 50, !id.hasPrefix("_NS:"), id.range(of: "[0-9]{3}|[0-9a-f]{8}", options: .regularExpression) == nil else { return "" }
        let last = id.split(whereSeparator: { ".:#/".contains($0) }).last.map(String.init) ?? ""
        let apart = last.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).replacingOccurrences(of: "[-_ ]+", with: " ", options: .regularExpression)
        let name = apart.replacingOccurrences(of: "(?i) ?(button|btn|control|field)$", with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return name.filter(\.isLetter).count > 2 ? name : ""
    }
    /// Roles whose value is worth a second round trip.
    private static let valued: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXStaticTextRole, kAXComboBoxRole, kAXCheckBoxRole, kAXRadioButtonRole,
                                              kAXPopUpButtonRole, kAXSliderRole, kAXIncrementorRole, kAXProgressIndicatorRole, kAXValueIndicatorRole,
                                              kAXDisclosureTriangleRole, kAXScrollBarRole, "AXSwitch", "AXHeading", "AXSearchField", "AXToggleButton", kAXCellRole]
    static func describe(_ value: AnyObject?) -> String {
        switch value {
        case let text as String: text
        case let text as NSAttributedString: text.string
        case let number as NSNumber: number.doubleValue == number.doubleValue.rounded() ? "\(number.intValue)" : String(format: "%.3f", number.doubleValue)
        default: ""
        }
    }
}

/// Notices changes the moment an app announces them, so nothing has to wait a fixed time.
final class Signals: @unchecked Sendable {
    static let shared = Signals()
    struct Signal { let name: String, element: Element, time: TimeInterval }
    private let condition = NSCondition()
    private var recent: [Signal] = []
    private var observers: [pid_t: AXObserver] = [:]
    private var loop: CFRunLoop?
    /// Told of each one as it arrives, for the live list. Must return at once.
    var heard: ((Signal) -> Void)?
    private static let names = [kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification, kAXWindowCreatedNotification,
                                kAXMenuOpenedNotification, kAXMenuClosedNotification, kAXValueChangedNotification, kAXTitleChangedNotification,
                                kAXSelectedChildrenChangedNotification, kAXSelectedRowsChangedNotification, kAXSelectedTextChangedNotification,
                                kAXRowCountChangedNotification, kAXLayoutChangedNotification, kAXCreatedNotification, kAXSheetCreatedNotification,
                                kAXRowExpandedNotification, kAXRowCollapsedNotification, kAXMainWindowChangedNotification, "AXLoadComplete", "AXLiveRegionChanged"]

    private init() {
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread { [self] in
            loop = CFRunLoopGetCurrent()
            CFRunLoopAddSource(loop, CFRunLoopSourceCreate(nil, 0, &Self.idle), .defaultMode)
            ready.signal()
            CFRunLoopRun()
        }
        thread.name = "riff.signals"
        thread.start()
        ready.wait()
    }
    private static var idle = CFRunLoopSourceContext()

    func watch(_ pid: pid_t) {
        condition.lock()
        defer { condition.unlock() }
        guard observers[pid] == nil else { return }
        observers = observers.filter { kill($0.key, 0) == 0 }
        var observer: AXObserver?
        let callback: AXObserverCallback = { _, element, name, _ in Signals.shared.add(name as String, Element(element)) }
        guard AXObserverCreate(pid, callback, &observer) == .success, let observer else { return }
        let app = Element.app(pid)
        for name in Self.names { AXObserverAddNotification(observer, app.ax, name as CFString, nil) }
        CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
        observers[pid] = observer
    }

    /// Stops listening to every app. Acting on one listens again.
    func rest() {
        condition.lock()
        for observer in observers.values { CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode) }
        observers = [:]
        condition.unlock()
    }

    private func add(_ name: String, _ element: Element) {
        let signal = Signal(name: name, element: element, time: ProcessInfo.processInfo.systemUptime)
        heard?(signal)
        condition.lock()
        recent.append(signal)
        if recent.count > 400 { recent.removeFirst(200) }
        condition.broadcast()
        condition.unlock()
    }

    /// Signals from an app since a moment, leaving out ones that were already repeating before it, such as a clock.
    func since(_ time: TimeInterval, pid: pid_t) -> [Signal] {
        condition.lock()
        let all = recent
        condition.unlock()
        let before = all.filter { $0.time < time && $0.time > time - 1.5 }
        return all.filter { signal in
            signal.time >= time && signal.element.pid == pid && !before.contains { $0.name == signal.name && $0.element == signal.element }
        }
    }

    /// Paces moves in a drag to the screen's refresh. Nothing announces that.
    func pause(_ seconds: TimeInterval) { usleep(UInt32(seconds * 1_000_000)) }
    func wake() { condition.lock(); condition.broadcast(); condition.unlock() }

    /// Returns at the next signal, or after `seconds`.
    func wait(_ seconds: TimeInterval) {
        condition.lock()
        condition.wait(until: Date(timeIntervalSinceNow: seconds))
        condition.unlock()
    }
}
