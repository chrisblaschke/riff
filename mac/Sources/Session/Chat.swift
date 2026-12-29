import AppKit
import SwiftUI

/// Everything he and Riff said and did, under the bar. The history is the server's; this keeps none of it on the Mac. See docs/mac-link.md.
@MainActor final class ChatState: ObservableObject {
    @Published var connected = false
    /// The server has answered, so an empty chat really is empty.
    @Published var loaded = false
    @Published var empty = true
    /// Something is being said that isn't in the history yet.
    @Published var going = false
}

@MainActor final class Chat {
    let state = ChatState(), log = ChatLog(), bar: Bar
    var send: ([String: Any]) -> Void = { _ in }, typed: (String) -> Void = { _ in }
    static let shortcut = "ctrl+alt+h"

    private final class Panel: NSPanel {
        override var canBecomeKey: Bool { true }            // to type and to copy; the app in front stays in front
        override func cancelOperation(_ sender: Any?) { close() }
        /// Riff has no Edit menu to give these their meaning.
        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            let held = event.modifierFlags.intersection([.command, .shift, .option, .control]), key = event.charactersIgnoringModifiers?.lowercased()
            if held == .command, key == "w" { close(); return true }
            let edits: [String: Selector] = ["c": #selector(NSText.copy(_:)), "x": #selector(NSText.cut(_:)), "v": #selector(NSTextView.pasteAsPlainText(_:)), "a": #selector(NSText.selectAll(_:)), "z": Selector(("undo:"))]
            let does = held == .command ? key.flatMap { edits[$0] } : held == [.command, .shift] && key == "z" ? Selector(("redo:")) : nil
            if let does, NSApp.sendAction(does, to: nil, from: self) { return true }
            return super.performKeyEquivalent(with: event)
        }
    }
    private lazy var panel: NSPanel = {
        let panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 560), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .floating                     // over his apps, under the bar and its questions
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.canHide = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovableByWindowBackground = true
        panel.animationBehavior = .none
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let host = NSHostingView(rootView: ChatView(state: state, bar: bar.state, chat: self))
        host.sizingOptions = []
        let edges = Edges(frame: NSRect(x: 0, y: 0, width: 480, height: 560))
        host.frame = edges.bounds
        host.autoresizingMask = [.width, .height]
        edges.addSubview(host)
        edges.resized = { [weak self] in self?.keep() }
        panel.contentView = edges
        return panel
    }()
    private var watching: Timer?

    init(bar: Bar) {
        self.bar = bar
        log.older = { [weak self] in self?.send(["type": "chat", "before": $0]) }
        bar.moved = { [weak self] in if let self, self.visible, !self.pinned { self.place() } }
    }
    /// Built at launch, so opening it only has to show it.
    func prepare() {
        panel.contentView?.layoutSubtreeIfNeeded()
        Aside.add(panel)
        NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: panel, queue: nil) { [weak self] _ in
            // Only a drag is his choice. macOS moves windows too, when a display goes away.
            MainActor.assumeIsolated { if let self, !self.placing, NSEvent.pressedMouseButtons & 1 == 1 { self.keep() } }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if let self, self.visible { self.place() } }
        }
        NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: panel, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.closed() } }
    }

    var visible: Bool { panel.isVisible }
    func toggle() { visible ? hide() : show() }
    func show() {
        guard !visible else { return }
        bar.state.chat = true
        place()
        log.toEnd()
        keepPrivate(true)               // until it's known that nobody else can see his screen
        look()
        panel.orderFrontRegardless()
        CATransaction.flush()
        send(["type": "chat", "open": true])
        watching = Timer(timeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.look() } }
        RunLoop.main.add(watching!, forMode: .common)
    }
    func hide() { if visible { panel.close() } }
    private func closed() {
        watching?.invalidate()
        bar.state.chat = false
        send(["type": "chat", "open": false])
    }
    /// Others may be looking at his screen during a call, with a session or without one.
    private func look() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let here = Company.here
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.keepPrivate(here) } }
        }
    }
    func keepPrivate(_ on: Bool) { let type: NSWindow.SharingType = on ? .none : .readOnly; if panel.sharingType != type { panel.sharingType = type } }

    func opened() { state.connected = true; if visible { send(["type": "chat", "open": true]) } }
    func closedLink() { state.connected = false; state.going = false; log.lost() }
    func take(_ message: [String: Any]) {
        if message["show"] as? Bool == true { return show() }
        log.take(message)
        state.loaded = true
        if state.empty != log.entries.isEmpty { state.empty = log.entries.isEmpty }
        if state.going == log.now.isEmpty { state.going = !log.now.isEmpty }
    }
    func say(_ words: String) {
        typed(words)
        // Riff may be about to type in his app, so that gets the keyboard back.
        panel.resignKey()
        panel.orderFrontRegardless()
        log.toEnd()
    }

    /// In the coordinates Riff's messages use, from the top left of the main display.
    func covers(_ point: CGPoint) -> Bool { visible && panel.frame.contains(NSPoint(x: point.x, y: CGDisplayBounds(CGMainDisplayID()).height - point.y)) }

    // MARK: where it is

    private var placing = false, kept = UserDefaults.standard.string(forKey: "chat").map(NSRectFromString)
    private var pinned: Bool { kept.map(Self.reachable) ?? false }
    /// Enough of its top is on a screen to drag it.
    private static func reachable(_ frame: NSRect) -> Bool {
        NSScreen.screens.contains { let part = $0.visibleFrame.intersection(NSRect(x: frame.minX, y: frame.maxY - 36, width: frame.width, height: 36)); return part.width > 80 && part.height > 20 }
    }
    private func keep() { kept = panel.frame; UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: "chat") }
    /// Where he left it, or right under the bar.
    private func place() {
        placing = true
        defer { placing = false }
        if let kept, pinned { return panel.setFrame(kept, display: true) }
        let from = bar.spot, area = (NSScreen.screens.first { $0.frame.intersects(from) } ?? NSScreen.main)?.visibleFrame ?? .zero
        let size = NSSize(width: min(480, area.width), height: min(560, area.height - 80)), under = from.minY - 6
        // A bar he keeps near the bottom has it above.
        let y = under - size.height >= area.minY ? under - size.height : from.maxY + 6 + size.height <= area.maxY ? from.maxY + 6 : max(area.minY, under - size.height)
        panel.setFrame(Bar.inside(NSRect(x: (from.midX - size.width / 2).rounded(), y: y, width: size.width, height: size.height), area), display: true)
    }
}

/// Its edges and corners resize it, as a window without a frame has none.
private final class Edges: NSView {
    var resized: () -> Void = {}
    private var from: (frame: NSRect, at: NSPoint, x: Int, y: Int)?
    private func side(_ p: NSPoint) -> (x: Int, y: Int)? {
        let near: CGFloat = 5, corner: CGFloat = 14
        guard bounds.contains(p), !bounds.insetBy(dx: near, dy: near).contains(p) || (p.x < corner || p.x > bounds.maxX - corner) && (p.y < corner || p.y > bounds.maxY - corner) else { return nil }
        return (p.x < corner ? -1 : p.x > bounds.maxX - corner ? 1 : 0, p.y < corner ? -1 : p.y > bounds.maxY - corner ? 1 : 0)
    }
    override func hitTest(_ point: NSPoint) -> NSView? { side(convert(point, from: superview)) != nil ? self : super.hitTest(point) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func mouseDown(with event: NSEvent) {
        guard let window, let side = side(convert(event.locationInWindow, from: nil)) else { return }
        from = (window.frame, window.convertPoint(toScreen: event.locationInWindow), side.x, side.y)
    }
    override func mouseDragged(with event: NSEvent) {
        guard let window, let from else { return }
        let at = window.convertPoint(toScreen: event.locationInWindow), dx = at.x - from.at.x, dy = at.y - from.at.y
        var frame = from.frame
        if from.x != 0 { frame.size.width = max(340, from.frame.width + dx * CGFloat(from.x)); if from.x < 0 { frame.origin.x = from.frame.maxX - frame.width } }
        if from.y != 0 { frame.size.height = max(260, from.frame.height + dy * CGFloat(from.y)); if from.y < 0 { frame.origin.y = from.frame.maxY - frame.height } }
        window.setFrame(frame, display: true)
    }
    override func mouseUp(with event: NSEvent) { if from != nil { from = nil; resized() } }
    override func updateTrackingAreas() {
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .activeAlways], owner: self))
        super.updateTrackingAreas()
    }
    override func cursorUpdate(with event: NSEvent) { point(event) }
    override func mouseMoved(with event: NSEvent) { point(event) }
    override func mouseExited(with event: NSEvent) { if resizing { resizing = false; NSCursor.arrow.set() } }
    private var resizing = false
    private func point(_ event: NSEvent) {
        guard let side = side(convert(event.locationInWindow, from: nil)) else { return mouseExited(with: event) }
        resizing = true
        let place: NSCursor.FrameResizePosition = switch (side.x, side.y) { case (-1, 1): .topLeft; case (1, 1): .topRight; case (-1, -1): .bottomLeft; case (1, -1): .bottomRight; case (-1, _): .left; case (1, _): .right; case (_, 1): .top; default: .bottom }
        NSCursor.frameResize(position: place, directions: .all).set()
    }
}

/// Riff's bar and chat float over his apps, but a click Riff makes with the real pointer is for the app underneath. They let it through.
enum Aside {
    @MainActor private static var panels = [NSPanel]()
    private static let ids = Locked<Set<CGWindowID>>([]), last = Locked(0.0)
    @MainActor static func add(_ panel: NSPanel) { panels.append(panel); ids.change { $0.insert(CGWindowID(panel.windowNumber)) } }
    static func isOne(_ id: CGWindowID) -> Bool { ids.value.contains(id) }
    /// Called before each event Riff sends through the real pointer. They're his to click again half a second after the last.
    static func step(from point: CGPoint) {
        let before = last.value
        last.value = now()
        guard now() - before > 0.4 else { return }
        let moved = onMain { MainActor.assumeIsolated {
            let there = NSPoint(x: point.x, y: CGDisplayBounds(CGMainDisplayID()).height - point.y), over = panels.filter { $0.isVisible && $0.frame.contains(there) }
            for panel in panels where panel.isVisible { panel.ignoresMouseEvents = true }
            CATransaction.flush()
            return !over.isEmpty
        } }
        if moved { usleep(20_000) }             // until the window server knows
        back()
    }
    private static func back() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            guard now() - last.value > 0.45 else { return back() }
            MainActor.assumeIsolated { for panel in panels { panel.ignoresMouseEvents = false } }
        }
    }
}

private struct LogView: NSViewRepresentable {
    let log: ChatLog
    func makeNSView(context: Context) -> ChatLog { log }
    func updateNSView(_ view: ChatLog, context: Context) {}
}

struct ChatView: View {
    @ObservedObject var state: ChatState
    @ObservedObject var bar: BarState
    let chat: Chat
    @State private var text = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Chat").font(.system(size: 13, weight: .semibold))
                if !state.connected { Text("Not connected").font(.system(size: 12)).foregroundStyle(.orange) }
                Spacer()
                Button { chat.send(["type": "chat", "fresh": true]) } label: { Label("Start fresh", systemImage: "arrow.counterclockwise").font(.system(size: 12)).foregroundStyle(.secondary).contentShape(.rect) }
                    .disabled(!state.connected || state.empty)
                    .help("Riff forgets the conversation so far. You can still read it here.")
                Button { chat.hide() } label: { Image(systemName: "chevron.up").foregroundStyle(.secondary).frame(width: 20, height: 20).contentShape(.rect) }
                    .help("Close (\(Hotkeys.show(Chat.shortcut)))").accessibilityLabel("Close chat")
            }
            .padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 8)
            Divider().opacity(0.6)
            LogView(log: chat.log).overlay {
                if state.empty, !state.going {
                    VStack(spacing: 4) {
                        if state.loaded { Text("Nothing here yet").font(.system(size: 13, weight: .medium)); Text("Press \(Hotkeys.show(Session.shortcut)) and talk, or type below.").font(.system(size: 12)) }
                        else { Text(state.connected ? "Getting your chat…" : "Connecting to Riff…").font(.system(size: 12)) }
                    }.foregroundStyle(.secondary).allowsHitTesting(false)
                }
            }
            Divider().opacity(0.6)
            VStack(alignment: .leading, spacing: 6) {
                if let question = bar.question {
                    Text(question.text).font(.system(size: 13, weight: .medium)).fixedSize(horizontal: false, vertical: true)
                    ForEach(Array(question.options.enumerated()), id: \.offset) { n, option in
                        Button { chat.bar.chose(question.id, n) } label: {
                            Text(option).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 10).padding(.vertical, 5)
                                .background(.primary.opacity(0.08), in: .rect(cornerRadius: 7)).contentShape(.rect)
                        }
                    }
                }
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Tell Riff what to do", text: $text, axis: .vertical).textFieldStyle(.plain).lineLimit(1...6).onSubmit(go)
                    Button(action: go) { Image(systemName: "arrow.up.circle.fill").font(.system(size: 18)).foregroundStyle(ready ? AnyShapeStyle(.orange) : AnyShapeStyle(.tertiary)) }.disabled(!ready).accessibilityLabel("Send")
                }
            }
            .padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 9)
        }
        .font(.system(size: 13))
        .buttonStyle(.plain)
        .background(Color(nsColor: .windowBackgroundColor).opacity(0.55), in: .rect(cornerRadius: 14))
        .background(.regularMaterial, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.primary.opacity(0.1)))
        .clipShape(.rect(cornerRadius: 14))
        .ignoresSafeArea()
    }
    private var ready: Bool { state.connected && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// Keeps his words in the box until they can go.
    private func go() { guard ready else { return }; let said = text.trimmingCharacters(in: .whitespacesAndNewlines); text = ""; chat.say(said) }
}
