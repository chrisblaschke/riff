import AppKit
import ApplicationServices

/// Every private macOS call Riff makes, looked up at run time. If one is gone, `available` says so and callers use
/// public APIs instead. The window-routing fields and the two event records follow Cua Driver (MIT, see
/// THIRD_PARTY.md), which credits yabai for the records.
enum Private {
    private typealias PostToPid = @convention(c) (pid_t, CGEvent) -> Void
    private typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
    private typealias GetWindow = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
    private typealias GetProcess = @convention(c) (pid_t, UnsafeMutableRawPointer) -> OSStatus
    private typealias PostRecord = @convention(c) (UnsafeRawPointer, UnsafeRawPointer) -> CGError
    private typealias AuthMessage = @convention(c) (AnyClass, Selector, UnsafeMutableRawPointer, Int32, UInt32) -> Unmanaged<AnyObject>?
    private typealias SetAuth = @convention(c) (CGEvent, AnyObject) -> Void

    private typealias Connection = @convention(c) () -> Int32
    private typealias Capture = @convention(c) (Int32, UnsafeMutablePointer<CGWindowID>, Int32, UInt32) -> Unmanaged<CFArray>?

    private static let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
    private static func find<T>(_ name: String, _ type: T.Type) -> T? {
        guard let symbol = dlsym(skyLight, name) ?? dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
        return unsafeBitCast(symbol, to: type)
    }

    private static let postToPid = find("SLEventPostToPid", PostToPid.self)
    private static let setLocation = find("CGEventSetWindowLocation", SetWindowLocation.self)
    private static let getWindow = find("_AXUIElementGetWindow", GetWindow.self)
    private static let getProcess = find("GetProcessForPID", GetProcess.self)
    private static let postRecord = find("SLPSPostEventRecordTo", PostRecord.self)
    private static let setAuth = find("SLEventSetAuthenticationMessage", SetAuth.self)

    private static let connection = find("SLSMainConnectionID", Connection.self)
    private static let capture = find("SLSHWCaptureWindowList", Capture.self)

    static var available: [String: Bool] {
        ["SLEventPostToPid": postToPid != nil, "CGEventSetWindowLocation": setLocation != nil, "_AXUIElementGetWindow": getWindow != nil,
         "GetProcessForPID": getProcess != nil, "SLPSPostEventRecordTo": postRecord != nil, "SLEventSetAuthenticationMessage": setAuth != nil,
         "SLSHWCaptureWindowList": capture != nil && connection != nil]
    }

    /// The window number of an accessibility window, or nil.
    static func windowID(_ element: AXUIElement) -> CGWindowID? {
        var id: CGWindowID = 0
        guard let getWindow, getWindow(element, &id) == .success, id != 0 else { return nil }
        return id
    }

    /// A window's own picture, even when it's covered or on another Space. About three times faster than ScreenCaptureKit.
    static func picture(of window: CGWindowID) -> CGImage? {
        guard let capture, let connection else { return nil }
        var id = window
        let images = capture(connection(), &id, 1, 1 << 11 | 1 << 8)?.takeRetainedValue() as? [CGImage]
        return images?.first
    }

    /// Sends an event to one app without moving the pointer or changing the front app.
    static func post(_ event: CGEvent, to pid: pid_t, key: Bool = false) {
        guard let postToPid else { return event.postToPid(pid) }
        if key { authenticate(event, pid) }
        postToPid(pid, event)
    }

    /// Addresses a mouse event to one window, even when other windows cover it.
    static func route(_ event: CGEvent, pid: pid_t, window: CGWindowID, local: CGPoint) {
        for (field, value) in [(40, Int64(pid)), (51, Int64(window)), (91, Int64(window)), (92, Int64(window))] as [(UInt32, Int64)] {
            CGEventField(rawValue: field).map { event.setIntegerValueField($0, value: value) }
        }
        setLocation?(event, local)
    }

    /// Chromium ignores background keys that lack this message.
    private static func authenticate(_ event: CGEvent, _ pid: pid_t) {
        let selector = NSSelectorFromString("messageWithEventRecord:pid:version:")
        guard let setAuth, let type = NSClassFromString("SLSEventAuthenticationMessage"),
              let method = class_getClassMethod(type, selector) else { return }
        // __CGEvent holds its record pointer after the CF header and a 32-bit field. Checked on 27.0 only; elsewhere this
        // is skipped, and typing into background Chromium apps may do nothing.
        let system = ProcessInfo.processInfo.operatingSystemVersion
        guard system.majorVersion == 27, system.minorVersion == 0 else { return }
        let raw = Unmanaged.passUnretained(event).toOpaque()
        guard let record = raw.load(fromByteOffset: 24, as: UnsafeMutableRawPointer?.self) else { return }
        let make = unsafeBitCast(method_getImplementation(method), to: AuthMessage.self)
        if let message = make(type, selector, record, pid, 0)?.takeUnretainedValue() { setAuth(event, message) }
    }

    /// Tells one background app that it is active with `window` focused, so it accepts keys and first clicks.
    /// macOS keeps the user's app in front and his keyboard goes where it did before.
    static func setActive(_ active: Bool, pid: pid_t, window: CGWindowID) -> Bool {
        guard let postRecord, let getProcess else { return false }
        var process = [UInt32](repeating: 0, count: 2)
        guard getProcess(pid, &process) == noErr else { return false }
        func send(kind: UInt8, _ fill: (inout [UInt8]) -> Void) -> Bool {
            var record = [UInt8](repeating: 0, count: 0xF8)
            record[0x04] = 0xF8
            record[0x08] = kind
            withUnsafeBytes(of: window.littleEndian) { record.replaceSubrange(0x3C..<0x40, with: $0) }
            fill(&record)
            return postRecord(process, record) == .success
        }
        guard send(kind: 0x0D, { $0[0x8A] = active ? 1 : 2 }) else { return false }
        guard active else { return true }
        return [1, 2].allSatisfy { kind in
            send(kind: kind) { record in
                record[0x3A] = 0x10
                for i in 0x20..<0x30 { record[i] = 0xFF }
            }
        }
    }
}
