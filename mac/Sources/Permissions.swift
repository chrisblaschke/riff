import AppKit
import AVFoundation
import ServiceManagement

enum Permission: String, CaseIterable, Identifiable {
    case microphone, control, screen
    var id: String { rawValue }

    /// The name System Settings uses on this version of macOS.
    var name: String {
        switch self {
        case .microphone: "Microphone"
        case .control: isMacOS27_3 ? "System & App Protection Override" : isMacOS27 ? "Device Control and Data Access" : "Accessibility"
        case .screen: "Screen & System Audio Recording"
        }
    }
    var reason: String {
        switch self {
        case .microphone: "Hears you talk."
        case .control: "Sees the control under the pointer. Clicks and types for you."
        case .screen: "Sees what you point at."
        }
    }
    var settings: URL {
        let page = switch self { case .microphone: "Microphone"; case .control: "Accessibility"; case .screen: "ScreenCapture" }
        return URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_\(page)")!
    }
}

let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
let isMacOS27: Bool = { if #available(macOS 27, *) { true } else { false } }()
let isMacOS27_3: Bool = { if #available(macOS 27.3, *) { true } else { false } }()

enum Status: Equatable {
    case checking, off, working
    case waiting(String)  // macOS or the user has one more step
    case broken(String)   // on in Settings, but using it failed
    var needsAttention: Bool { switch self { case .checking, .working: false; default: true } }
}

@MainActor final class Permissions: ObservableObject {
    @Published private(set) var status: [Permission: Status] = Dictionary(uniqueKeysWithValues: Permission.allCases.map { ($0, .checking) })
    @Published private(set) var login = SMAppService.Status.notRegistered
    var onChange: () -> Void = {}
    var windowOpen = false { didSet { if windowOpen { refresh(testAll: true) } } }

    private var testing: Set<Permission> = []
    private var lastTest: [Permission: Date] = [:]
    private var lastPoll = Date.distantPast
    private let testEvery: TimeInterval = 6 * 3600

    var next: Permission? { Permission.allCases.first { status[$0]!.needsAttention } }
    var broken: [Permission] { Permission.allCases.filter { status[$0]!.needsAttention } }

    func start() {
        refresh(testAll: true)
        Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { _ in
            MainActor.assumeIsolated {
                if self.windowOpen || Date().timeIntervalSince(self.lastPoll) > 60 { self.refresh() }
            }
        }
    }

    /// Reads what macOS reports, then uses anything newly on, or not tried lately, for real. Except the microphone:
    /// opening it can cut off another app's recording, so only a session or his own button press does that.
    func refresh(testAll: Bool = false) {
        lastPoll = Date()
        let service = SMAppService.agent(plistName: agentPlist).status
        if service != login { login = service }
        for permission in Permission.allCases {
            guard reportedOn(permission) else {
                if permission == .screen, windowOpen, approvedInFreshProcess() {
                    set(.screen, .waiting("Turned on. Reopen Riff to finish."))
                } else {
                    set(permission, .off)
                }
                continue
            }
            if permission == .microphone {
                if [.checking, .off].contains(status[.microphone]) { set(.microphone, .working) }
                continue
            }
            let stale = Date().timeIntervalSince(lastTest[permission] ?? .distantPast) > testEvery
            if testAll || stale || status[permission] == .off { test(permission) }
        }
    }

    /// Records for a moment. Call only when he presses a button or a session starts.
    func testMicrophone() { if reportedOn(.microphone) { test(.microphone) } }

    private func reportedOn(_ permission: Permission) -> Bool {
        switch permission {
        case .microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        case .control: AXIsProcessTrusted()
        case .screen: CGPreflightScreenCaptureAccess()
        }
    }

    private func test(_ permission: Permission) {
        guard !Check.locked, testing.insert(permission).inserted else { return }
        if status[permission] == .off { set(permission, .checking) }
        Task {
            let slow = Task {
                try await Task.sleep(for: .seconds(4))
                if permission == .screen { set(.screen, .waiting("macOS is asking once more. Click Allow.")) }
            }
            let results: [Check.Result] = switch permission {
            case .microphone: [await Check.recordMicrophone()]
            case .control: [Check.readControl(), await Check.sendInput()]
            case .screen: [await Check.captureScreen()]
            }
            slow.cancel()
            testing.remove(permission)
            lastTest[permission] = Date()
            var failure: String?
            for result in results {
                log(permission, result)
                if case .failed(let why) = result, failure == nil { failure = why }
            }
            set(permission, failure.map { .broken($0) } ?? .working)
            save()
        }
    }

    private func set(_ permission: Permission, _ new: Status) {
        guard status[permission] != new else { return }
        status[permission] = new
        save()
        onChange()
    }

    /// A running app can keep an old answer for screen recording, so ask from a new process.
    private func approvedInFreshProcess() -> Bool {
        let probe = Process()
        probe.executableURL = Bundle.main.executableURL
        probe.arguments = ["--screen-approved"]
        guard (try? probe.run()) != nil else { return false }
        probe.waitUntilExit()
        return probe.terminationStatus == 0
    }

    /// Opens the exact Settings page. Microphone and screen recording must ask macOS once first, or Riff isn't in
    /// the list. Checking AXIsProcessTrusted already lists Riff for control, so that one needs no prompt.
    func turnOn(_ permission: Permission) {
        if permission == .screen, case .waiting = status[.screen], !reportedOn(.screen) { return relaunch() }
        switch permission {
        case .microphone where AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined:
            AVCaptureDevice.requestAccess(for: .audio) { _ in Task { @MainActor in self.refresh() } }
        case .screen where !isMacOS27_3 && !UserDefaults.standard.bool(forKey: "askedForScreen"):
            UserDefaults.standard.set(true, forKey: "askedForScreen")
            CGRequestScreenCaptureAccess()
        default: NSWorkspace.shared.open(permission.settings)
        }
    }

    /// What to do next, in one line.
    func hint(_ permission: Permission) -> String? {
        switch status[permission]! {
        case .checking, .working: nil
        case .waiting(let text): text
        case .broken(let why): "On in Settings, but not working. \(why) Turn Riff off and on again there."
        case .off:
            switch permission {
            case .microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined ? "Click Allow when macOS asks." : "Turn on Riff in the list."
            case .control: isMacOS27_3 ? "Click +, add Riff, then choose Override System Protections." : "Turn on Riff in the list."
            case .screen: isMacOS27_3 ? "Click + under the first list and add Riff." : "Click Open System Settings when macOS asks, then turn on Riff."
            }
        }
    }

    private let folder: URL = {
        let folder = URL.applicationSupportDirectory.appending(path: "Riff")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }()

    /// One line per check in checks.log, so approvals can be compared across builds.
    private func log(_ permission: Permission, _ result: Check.Result) {
        let line = "\(Date().ISO8601Format()) build \(build) pid \(ProcessInfo.processInfo.processIdentifier) \(permission.rawValue) \(result)\n"
        let file = folder.appending(path: "checks.log")
        if let handle = try? FileHandle(forWritingTo: file) {
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: Data(line.utf8))
            try? handle.close()
        } else {
            try? Data(line.utf8).write(to: file)
        }
    }

    /// The latest results, for scripts.
    private func save() {
        var report: [String: Any] = [
            "build": build,
            "pid": ProcessInfo.processInfo.processIdentifier,
            "saved": Date().ISO8601Format(),
            "startsAtLogin": login == .enabled,
        ]
        for permission in Permission.allCases {
            report[permission.rawValue] = ["status": "\(status[permission]!)", "tested": lastTest[permission]?.ISO8601Format() ?? "never"]
        }
        try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: folder.appending(path: "status.json"))
    }
}
