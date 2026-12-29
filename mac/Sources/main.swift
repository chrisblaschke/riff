import AppKit
import Combine
import ServiceManagement
import SwiftUI

if CommandLine.arguments.dropFirst().first == "--check-page-mic" { PageMicrophone.checkConnection() }

// A Chrome native messaging process is not the menu bar agent.
if CommandLine.arguments.dropFirst().first?.hasPrefix("chrome-extension://") == true {
    PageMicrophone.run()
}

let agentLabel = "io.ax0s.riff.agent"
let agentPlist = "\(agentLabel).plist"

if CommandLine.arguments.contains("--screen-approved") { exit(CGPreflightScreenCaptureAccess() ? 0 : 1) }

@discardableResult func launchctl(_ arguments: String...) -> Bool {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    process.arguments = arguments
    guard (try? process.run()) != nil else { return false }
    process.waitUntilExit()
    return process.terminationStatus == 0
}

/// launchd runs Riff, so it starts at login and restarts after a crash. A copy opened by hand hands over to that one.
func handOverToLaunchd() -> Bool {
    if ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == agentLabel { return false }
    UserDefaults.standard.set(true, forKey: "showWindow")
    UserDefaults.standard.synchronize()
    let service = SMAppService.agent(plistName: agentPlist)
    do { try service.register() } catch { NSLog("Riff: could not register to start at login: \(error)") }
    return service.status == .enabled && launchctl("kickstart", "gui/\(getuid())/\(agentLabel)")
}

func relaunch() {
    UserDefaults.standard.set(true, forKey: "showWindow")
    UserDefaults.standard.synchronize()
    exit(1)  // launchd starts it again
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    let permissions = Permissions()
    var item: NSStatusItem!
    var window: NSWindow?
    private var watching: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.menu = NSMenu()
        item.menu?.delegate = self
        permissions.onChange = { [unowned self] in updateIcon() }
        updateIcon()
        permissions.start()
        Control.shared.start()
        Session.shared.start()
        PageMicrophone.listenForPages()
        watching = Session.shared.$on.combineLatest(Session.shared.$quiet).dropFirst().sink { [unowned self] _ in DispatchQueue.main.async { self.updateIcon() } }
        if UserDefaults.standard.bool(forKey: "showWindow") { showWindow() }
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showWindow()
        return false
    }

    func updateIcon() {
        let ok = permissions.broken.isEmpty
        item.button?.image = NSImage(systemSymbolName: ok ? (Session.shared.on ? (Session.shared.quiet ? "mic.slash.fill" : "waveform.circle.fill") : "waveform") : "waveform.badge.exclamationmark",
                                     accessibilityDescription: ok ? "Riff" : "Riff needs a permission")
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let session = Session.shared
        menu.addItem(withTitle: (session.on ? "End Session" : "Talk to Riff") + (session.shortcutWorks ? "  \(Hotkeys.show(Session.shortcut))" : ""), action: #selector(toggleSession), keyEquivalent: "")
        if session.on {
            menu.addItem(withTitle: (session.quiet ? "Unmute" : "Mute") + "  \(Hotkeys.show(Session.muteShortcut))", action: #selector(toggleMute), keyEquivalent: "")
        }
        menu.addItem(withTitle: (session.chat.visible ? "Close Chat" : "Show Chat") + (session.chatWorks ? "  \(Hotkeys.show(Chat.shortcut))" : ""), action: #selector(showChat), keyEquivalent: "")
        for permission in permissions.broken {
            menu.addItem(withTitle: "Fix \(permission.name)…", action: #selector(showWindow), keyEquivalent: "")
        }
        if permissions.broken.isEmpty { menu.addItem(withTitle: "Settings…", action: #selector(showWindow), keyEquivalent: "") }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Riff", action: #selector(quit), keyEquivalent: "q")
    }

    @objc func toggleMute() { Session.shared.mute() }
    @objc func showWindow() {
        UserDefaults.standard.set(false, forKey: "showWindow")
        if window == nil {
            let new = NSWindow(contentViewController: NSHostingController(rootView: PermissionsView(permissions: permissions)))
            new.title = "Riff"
            new.styleMask = [.titled, .closable, .miniaturizable]
            new.isReleasedWhenClosed = false
            new.delegate = self
            new.center()
            window = new
        }
        permissions.windowOpen = true
        NSApp.activate()
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) { permissions.windowOpen = false }
    @objc func toggleSession() { Session.shared.toggle() }
    @objc func showChat() { Session.shared.chat.toggle() }
    @objc func quit() { exit(0) }
}

if handOverToLaunchd() { exit(0) }

// The install script stops Riff with SIGTERM. Exit cleanly so launchd doesn't restart the old copy.
signal(SIGTERM, SIG_IGN)
let stop = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
stop.setEventHandler { exit(0) }
stop.resume()

let delegate = MainActor.assumeIsolated { AppDelegate() }
NSApplication.shared.delegate = delegate
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
