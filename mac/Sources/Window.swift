import ServiceManagement
import SwiftUI

struct PermissionsView: View {
    @ObservedObject var permissions: Permissions

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(permissions.next == nil ? "Riff is ready" : "Turn these on for Riff")
                .font(.title2.bold())
            if permissions.next == nil {
                Text("Press \(Hotkeys.show(Session.shortcut)) and talk. Say stop, or press its Stop button, to stop it. Hold ⌘ while speaking to type into the focused field without sending. The same shortcut ends the session.")
                    .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).padding(.top, 4)
            }
            Spacer().frame(height: 14)
            ForEach(Array(Permission.allCases.enumerated()), id: \.element) { index, permission in
                if index > 0 { Divider().padding(.leading, 34) }
                row(permission)
            }
            Divider().padding(.vertical, 4)
            SessionSettings().padding(.vertical, 8)
            Divider()
            HStack {
                if permissions.login == .enabled {
                    Text("Starts when you log in.").foregroundStyle(.secondary)
                } else {
                    Text("Won't start when you log in.").foregroundStyle(.secondary)
                    Button("Fix") { SMAppService.openSystemSettingsLoginItems() }
                }
                Spacer()
                Button("Check Again") { permissions.refresh(testAll: true); permissions.testMicrophone() }
            }
            .font(.callout)
            .padding(.top, 12)
            Text("Version \(version), build \(build)")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .textSelection(.enabled)
        }
        .padding(20)
        .frame(width: 480)
    }

    private func row(_ permission: Permission) -> some View {
        let status = permissions.status[permission]!
        return HStack(alignment: .top, spacing: 12) {
            icon(status).font(.title2).frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(permission.name).font(.headline)
                Text(permission.reason).foregroundStyle(.secondary)
                if permission == permissions.next, let hint = permissions.hint(permission) {
                    Text(hint).padding(.top, 3)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            switch status {
            case .working: Text("Working").foregroundStyle(.secondary)
            case .checking: Text("Checking…").foregroundStyle(.secondary)
            default: button(permission, status)
            }
        }
        .padding(.vertical, 10)
    }

    @ViewBuilder private func button(_ permission: Permission, _ status: Status) -> some View {
        let title = switch status {
        case .waiting where !CGPreflightScreenCaptureAccess(): "Reopen Riff"
        case .broken, .waiting: "Open Settings"
        default: "Turn On…"
        }
        // One at a time, in order, so macOS never stacks its prompts.
        if permission == permissions.next {
            Button(title) { permissions.turnOn(permission) }.buttonStyle(.borderedProminent)
        } else {
            Button(title) {}.disabled(true)
        }
    }

    private func icon(_ status: Status) -> some View {
        let (name, color): (String, Color) = switch status {
        case .working: ("checkmark.circle.fill", .green)
        case .checking: ("circle.dotted", .secondary)
        case .off: ("circle", .secondary)
        case .waiting, .broken: ("exclamationmark.circle.fill", .orange)
        }
        return Image(systemName: name).foregroundStyle(color)
    }
}

/// The shortcut and the server.
private struct SessionSettings: View {
    @ObservedObject private var session = Session.shared
    @State private var choosing: Any?
    @State private var problem = ""
    @State private var address = Link.address
    @State private var speaking = Voice.speaking
    @State private var asks = Safety.few ? "few" : "all"
    @State private var microphones = Microphone.all()

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
            GridRow {
                Text("Shortcut")
                Button(choosing != nil ? "Press the new keys…" : Hotkeys.show(Session.shortcut)) { choosing == nil ? choose() : done() }
            }
            if !problem.isEmpty || !session.shortcutWorks {
                GridRow { Color.clear.frame(width: 0, height: 0); Text(problem.isEmpty ? "Another app uses these keys. Choose others." : problem).foregroundStyle(.orange) }
            }
            GridRow {
                Text("Microphone")
                Picker("Microphone", selection: Binding { Microphone.chosen ?? "" } set: { session.pick($0.isEmpty ? nil : $0) }) {
                    Text("Same as the Mac").tag("")
                    ForEach(microphones) { Text($0.name).tag($0.uid) }
                    if let gone = Microphone.chosen, !microphones.contains(where: { $0.uid == gone }) { Text("Unplugged, using the Mac's").tag(gone) }
                }.labelsHidden().fixedSize().onAppear { microphones = Microphone.all() }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in microphones = Microphone.all() }
            }
            GridRow {
                Text("Spoken replies")
                Picker("Spoken replies", selection: $speaking) {
                    Text("With headphones").tag(Voice.Speaking.headphones); Text("Always").tag(Voice.Speaking.always); Text("Never").tag(Voice.Speaking.never)
                }.labelsHidden().fixedSize().onChange(of: speaking) { Voice.speaking = speaking }
            }
            GridRow {
                Text("Ask me before")
                Picker("Ask me before", selection: $asks) {
                    Text("Anything risky").tag("all"); Text("Publishing, buying, deleting, new people").tag("few")
                }.labelsHidden().fixedSize().onChange(of: asks) { UserDefaults.standard.set(asks, forKey: "asks"); session.shareAsks() }
            }
            GridRow {
                Text("Server")
                TextField("", text: $address).textFieldStyle(.roundedBorder).labelsHidden().accessibilityLabel("Server").onSubmit(save)
            }
            GridRow {
                Color.clear.frame(width: 0, height: 0)
                if address != Link.address {
                    HStack { Button("Save", action: save).disabled(Link.accept(address) == nil); if Link.accept(address) == nil { Text("Use wss://, or ws:// for this Mac").foregroundStyle(.secondary) } }
                } else { Text(session.connected ? "Connected" : "Not connected").foregroundStyle(.secondary) }
            }
        }
        .onDisappear(perform: done)
    }
    private func save() { if Link.accept(address) != nil { session.useServer(address) } }
    private func done() { if let choosing { NSEvent.removeMonitor(choosing) }; choosing = nil }
    private func choose() {
        problem = ""
        choosing = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == 53 { done(); return nil }
            let old = Session.shortcut
            guard let text = Hotkeys.text(event) else { return nil }
            if text != old {
                session.useShortcut(text)
                if Session.shortcut != text { problem = "\(Hotkeys.show(text)) is taken, or needs ⌃, ⌥ or ⌘." }
            }
            done()
            return nil
        }
    }
}
