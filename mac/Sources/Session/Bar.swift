import AppKit
import SwiftUI

/// What the bar shows. Changed on the main thread only.
@MainActor final class BarState: ObservableObject {
    enum Kind { case listening, hearing, working, done, failed, problem }
    struct Question { let id: Int, text: String, options: [String], thread: URL? }
    @Published var line = ""
    @Published var kind = Kind.listening
    @Published var muted = false
    @Published var typing = false
    /// The session is over, and only the reason is left, for a few seconds.
    @Published var ended = false
    @Published var question: Question?
    /// Others may be looking, so there's only a status.
    @Published var call = false
    /// The T3 thread that what's shown is about. On a call, the chat.
    @Published var thread: URL?
    /// The whole conversation is open, so the bar keeps to one line and stays where it is.
    @Published var chat = false
}

/// A panel he can drag by anything but a text box, a scroller or a resizing edge. `isMovableByWindowBackground` can't do it: the window
/// server only drags the areas AppKit reports to it, and for a SwiftUI view that's none.
class Floating: NSPanel {
    /// It followed his pointer, and whether he let go.
    var dragged: (_ done: Bool) -> Void = { _ in }
    /// Whether this press may move it.
    var allowed: (NSEvent) -> Bool = { _ in true }
    private(set) var dragging = false
    /// Where he pressed, and the top left then: a caption can make the bar taller under his hand, and it grows down.
    private var press: (at: NSPoint, corner: NSPoint)?
    static var pointer: () -> NSPoint = { NSEvent.mouseLocation }

    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .leftMouseDown:
            letGo()
            if contentView?.hitTest(event.locationInWindow)?.mouseDownCanMoveWindow == true, allowed(event) { press = (convertPoint(toScreen: event.locationInWindow), NSPoint(x: frame.minX, y: frame.maxY)) }
        case .leftMouseDragged:
            guard let press else { break }
            let to = Self.pointer(), x = to.x - press.at.x, y = to.y - press.at.y
            if !dragging {
                guard hypot(x, y) > 5 else { break }        // still a click
                dragging = true
                // A button under it sees him let go far away, so it isn't pressed.
                if let up = NSEvent.mouseEvent(with: .leftMouseUp, location: NSPoint(x: -9999, y: -9999), modifierFlags: [], timestamp: event.timestamp, windowNumber: windowNumber, context: nil, eventNumber: event.eventNumber, clickCount: 1, pressure: 0) { super.sendEvent(up) }
            }
            setFrameTopLeftPoint(NSPoint(x: (press.corner.x + x).rounded(), y: (press.corner.y + y).rounded()))
            return dragged(false)
        case .leftMouseUp:
            if dragging { return letGo() }
            press = nil
        default: break
        }
        super.sendEvent(event)
    }
    /// All of it stays on the screen he let go on, so its buttons can be reached.
    private func letGo() {
        press = nil
        guard dragging else { return }
        dragging = false
        if let area = Bar.pointed?.visibleFrame { setFrameOrigin(Bar.inside(frame, area).origin) }
        dragged(true)
    }
    override func orderOut(_ sender: Any?) { letGo(); super.orderOut(sender) }
}

/// A small control at the top center, over every app. It never takes the front, and it isn't in the pictures.
@MainActor final class Bar {
    let state = BarState()
    let meter = Meter()
    var mute: () -> Void = {}, retry: () -> Void = {}, fix: () -> Void = {}, stop: () -> Void = {}, close: () -> Void = {}, chat: () -> Void = {}
    /// It moved, or grew.
    var moved: () -> Void = {}
    var pick: (String?) -> Void = { _ in }
    var typed: (String) -> Void = { _ in }, chose: (Int, Int) -> Void = { _, _ in }

    private final class Panel: Floating { override var canBecomeKey: Bool { true } }   // for the text box; the app in front stays in front
    private lazy var panel: Panel = {
        let panel = Panel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.canHide = false                       // "Hide Others" in another app would take it away
        panel.becomesKeyOnlyIfNeeded = true
        panel.animationBehavior = .none
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let host = NSHostingController(rootView: BarView(state: state, bar: self))
        host.sizingOptions = .preferredContentSize
        panel.contentViewController = host
        return panel
    }()
    private var resized: NSObjectProtocol?, top = NSPoint.zero
    /// Where he dragged it or asked for it, kept for next time. Without one it's at the top of the screen with his pointer.
    struct Pin: Codable, Equatable { let screen: String, x: CGFloat, y: CGFloat }     // x and y: the top middle, as parts of the visible area
    private(set) var pin = UserDefaults.standard.data(forKey: "bar").flatMap { try? JSONDecoder().decode(Pin.self, from: $0) }
    private(set) var display = CGDirectDisplayID(0)
    private var away = 0.0, placed = NSRect.zero

    /// Build it at launch, so the shortcut only has to show it.
    func prepare() {
        panel.contentView?.layoutSubtreeIfNeeded()
        Aside.add(panel)
        // Text changes its size. Keep the top edge and center where they are.
        resized = NotificationCenter.default.addObserver(forName: NSWindow.didResizeNotification, object: panel, queue: nil) { [weak self] _ in
            MainActor.assumeIsolated { self?.place() }
        }
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            NotificationCenter.default.addObserver(forName: name, object: panel, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.note() } }
        }
        panel.dragged = { [weak self] in self?.dragged($0) }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if let self, self.visible { self.arrange() } }
        }
    }
    /// The microphones to choose from, under the meter.
    func chooseMicrophone() {
        let menu = NSMenu(), chosen = Microphone.chosen, all = Microphone.all()
        func add(_ title: String, _ on: Bool, _ action: @escaping () -> Void) {
            let item = NSMenuItem(title: title, action: #selector(Choice.run), keyEquivalent: ""), choice = Choice(action)
            (item.target, item.representedObject, item.state) = (choice, choice, on ? .on : .off)
            menu.addItem(item)
        }
        add(state.muted ? "Unmute" : "Mute", false, mute)
        if state.kind == .problem, !state.muted { add("Try Again", false, retry) }
        menu.addItem(.separator())
        add("Same as the Mac" + (Microphone.usual.map { " (\($0.name))" } ?? ""), !all.contains { $0.uid == chosen }) { [pick] in pick(nil) }
        for one in all {
            if one.virtual, all.first(where: \.virtual) == one { menu.addItem(.separator()) }
            add(one.name, one.uid == chosen) { [pick] in pick(one.uid) }
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 10, y: panel.contentView?.isFlipped == true ? panel.frame.height : 0), in: panel.contentView)
    }
    private final class Choice: NSObject {
        let action: () -> Void
        init(_ action: @escaping () -> Void) { self.action = action }
        @objc func run() { action() }
    }

    private func place() {
        var frame = NSRect(origin: NSPoint(x: (top.x - panel.frame.width / 2).rounded(), y: top.y - panel.frame.height), size: panel.frame.size)
        if NSEvent.pressedMouseButtons == 0, !panel.dragging, let area = Self.screen(display)?.visibleFrame { frame = Self.inside(frame, area) }
        let news = placed != frame
        placed = frame
        if frame.origin != panel.frame.origin { panel.setFrameOrigin(frame.origin) }
        if news { moved() }
    }
    static func inside(_ frame: NSRect, _ area: NSRect) -> NSRect {
        frame.offsetBy(dx: max(area.minX, min(frame.minX, area.maxX - frame.width)) - frame.minX, dy: min(area.maxY, max(frame.maxY, area.minY + frame.height)) - frame.maxY)
    }
    private static func id(_ screen: NSScreen) -> CGDirectDisplayID { (screen.deviceDescription[.init("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0 }
    private static func screen(_ id: CGDirectDisplayID) -> NSScreen? { NSScreen.screens.first { Self.id($0) == id } }
    /// Stays the same when he unplugs a display and plugs it back in, unlike its number.
    private static func name(_ id: CGDirectDisplayID) -> String { CGDisplayCreateUUIDFromDisplayID(id).map { CFUUIDCreateString(nil, $0.takeRetainedValue()) as String } ?? "\(id)" }
    static var pointed: NSScreen? { let pointer = Floating.pointer(); return NSScreen.screens.first { NSMouseInRect(pointer, $0.frame, false) } ?? NSScreen.main }

    /// Puts it where he wants it, or on the screen with his pointer if that place isn't there now.
    private func arrange() {
        let pinned = pin.flatMap { pin in NSScreen.screens.first { Self.name(Self.id($0)) == pin.screen } }
        guard !panel.dragging, let screen = pinned ?? Self.pointed else { return }
        let area = screen.visibleFrame
        display = Self.id(screen)
        top = pinned != nil ? NSPoint(x: area.minX + pin!.x * area.width, y: area.maxY - pin!.y * area.height) : NSPoint(x: area.midX, y: area.maxY - 6)
        place()
    }
    private func keep(_ new: Pin?) { pin = new; UserDefaults.standard.set(new.flatMap { try? JSONEncoder().encode($0) }, forKey: "bar") }
    /// It goes where he drags it, and stays where he lets go.
    private func dragged(_ done: Bool) {
        guard let screen = Self.pointed else { return }
        let area = screen.visibleFrame, frame = panel.frame
        (display, top) = (Self.id(screen), NSPoint(x: frame.midX, y: frame.maxY))
        if done { keep(Pin(screen: Self.name(display), x: (top.x - area.minX) / area.width, y: (area.maxY - top.y) / area.height)) }
        place()
    }
    /// Five times a second during a session. Keeps all of it on a screen, and on the one with his pointer unless he chose a place.
    func settle() {
        guard NSEvent.pressedMouseButtons == 0, !panel.dragging else { return }
        if !panel.isVisible { panel.orderFrontRegardless() }
        let pinned = pin.map { $0.screen == Self.name(display) } ?? false
        // Not while it works, when the pointer may be Riff's, nor while he types here.
        if !pinned, state.kind != .working, !state.typing, !state.chat, let screen = Self.pointed, Self.id(screen) != display {
            if away == 0 { away = now() } else if now() - away > 1 { away = 0; arrange() }
        } else { away = 0; place() }
    }
    /// He asked for it. On `display` it stays there; without one it comes to his pointer and follows it again. Never takes the front.
    func bring(to display: CGDirectDisplayID?) -> Bool {
        if let display {
            guard let area = Self.screen(display)?.visibleFrame else { return false }
            keep(Pin(screen: Self.name(display), x: 0.5, y: 6 / area.height))
        } else { keep(nil) }
        show()
        return true
    }

    func show() {
        away = 0
        arrange()
        panel.orderFrontRegardless()
        CATransaction.flush()
    }
    /// Why the session ended. Nothing is running any more.
    func farewell(_ reason: String) {
        (state.ended, state.muted, state.question, state.thread) = (true, false, nil, nil)
        (state.line, state.kind) = (reason, .listening)
        show()
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [self] in if state.ended { hide() } }
    }
    func keepPrivate(_ on: Bool) { panel.sharingType = on ? .none : .readOnly }
    func hide() { state.typing = false; panel.orderOut(nil); note() }
    var visible: Bool { panel.isVisible }
    var number: Int { panel.windowNumber }
    /// Where it is, or would be, in the Mac's own coordinates.
    var spot: NSRect { if !visible { arrange() }; return panel.frame }
    /// In the coordinates Riff's messages use, from the top left of the main display.
    var frame: CGRect {
        let f = panel.frame
        return CGRect(x: f.minX, y: CGDisplayBounds(CGMainDisplayID()).height - f.maxY, width: f.width, height: f.height)
    }
    /// Whether his keys go to Riff's text box right now. Safe from any thread.
    nonisolated var typing: Bool { focused.value }
    private nonisolated let focused = Locked(false)
    private func note() { focused.value = state.typing && panel.isKeyWindow && panel.isVisible }
    #if RIFF_TEST
    /// Without opening the box, which would catch what he's really typing.
    func pretendTyping(_ on: Bool) { focused.value = on }
    #endif

    func type(_ on: Bool) {
        defer { note() }
        state.typing = on
        if on { panel.makeKey() } else { panel.resignKey(); panel.orderFrontRegardless() }
    }
}

/// Five bars that follow his voice. Plain layers, so they cost almost nothing. They move a little whenever real sound
/// arrives, even in a quiet room, and go flat and grey when none does.
final class Meter: NSView {
    private var bars: [CALayer] = []
    private var shown: Float = 0, heard = -1.0
    private let shape: [Float] = [0.6, 0.85, 1, 0.8, 0.55]

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        for _ in shape { let bar = CALayer(); bar.cornerRadius = 1.5; layer!.addSublayer(bar); bars.append(bar) }
        setAccessibilityLabel("Microphone level")
        draw()
    }
    required init?(coder: NSCoder) { nil }
    override var intrinsicContentSize: NSSize { NSSize(width: 27, height: 20) }

    /// In decibels, from just above the room's own noise up to -28 dB (0.04), which is a normal voice at a MacBook. Most
    /// speech lands between the middle and the top.
    static func height(_ level: Float, room: Float) -> Float {
        guard level > 0 else { return 0 }
        let bottom = min(-42, max(-62, 20 * log10(max(room, 1e-6)) + 3))
        return pow(min(1, max(0, (20 * log10(level) - bottom) / (-28 - bottom))), 0.7)      // lifts quiet speech
    }
    private var room: Float?

    /// Every 20 ms while the microphone is on.
    func level(_ level: Float) {
        if level > 0 { heard = now() }
        if level > 0 { let low = room ?? min(level, 0.003); room = low + (level - low) * (level < low ? 0.2 : 0.0005) }
        shown = max(Self.height(level, room: room ?? 0.001), shown * 0.88)
        count += 1
        if count % 2 == 0 { draw() }
    }
    private var count = 0
    /// Now and then, so it also goes flat when nothing arrives at all.
    func tick() { if now() - heard > 0.3 { shown = 0; draw() } }

    private func draw() {
        let alive = now() - heard <= 0.3, color = (alive ? NSColor.systemOrange : .systemGray).cgColor
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.05)
        for (i, bar) in bars.enumerated() {
            let idle = alive ? 0.9 + 0.9 * sin(Float(now().truncatingRemainder(dividingBy: 1000)) * 7 + Float(i) * 1.3) : 0
            let height = CGFloat(3 + max(idle, 16 * shown * shape[i]))
            bar.backgroundColor = color
            bar.frame = CGRect(x: CGFloat(i) * 6, y: 10 - height / 2, width: 3, height: height)
        }
        CATransaction.commit()
    }
}
private struct MeterView: NSViewRepresentable {
    let meter: Meter
    func makeNSView(context: Context) -> Meter { meter }
    func updateNSView(_ view: Meter, context: Context) {}
}

struct BarView: View {
    @ObservedObject var state: BarState
    let bar: Bar
    @State private var text = ""
    @State private var tall = CGFloat(16)
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                if !state.ended {
                    HStack(spacing: 0) {
                        Button { bar.mute() } label: {
                            ZStack {
                                MeterView(meter: bar.meter).frame(width: 27, height: 20).opacity(state.muted ? 0 : 1)
                                if state.muted { Image(systemName: "mic.slash.fill").foregroundStyle(.red) }
                            }.contentShape(.rect)
                        }
                        .help((state.muted ? "Unmute" : "Mute") + " (\(Hotkeys.show(Session.muteShortcut)))")
                        .accessibilityLabel(state.muted ? "Unmute" : "Mute")
                        Button { bar.chooseMicrophone() } label: {
                            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary).frame(width: 14, height: 20).contentShape(.rect)
                        }
                        .help("Choose a microphone")
                        .accessibilityLabel("Microphone")
                    }
                }
                if state.kind == .working {
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.small)
                        Text("Working")
                    }.foregroundStyle(Color.accentColor)
                } else if state.kind == .done {
                    Label("Done", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                } else if state.kind == .failed {
                    Label("Failed", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                if state.typing {
                    TextField("Tell Riff what to do", text: $text)
                        .textFieldStyle(.plain)
                        .focused($focused)
                        .onAppear { focused = true }
                        .onSubmit {
                            guard Session.shared.connected else { return }      // keeps his words in the box until they can go
                            let said = text.trimmingCharacters(in: .whitespacesAndNewlines); text = ""; bar.type(false); if !said.isEmpty { bar.typed(said) }
                        }
                        .onExitCommand { text = ""; bar.type(false) }
                } else {
                    // Up to 8 lines, and then it scrolls. All of it is in the chat, which a click opens.
                    ScrollView {
                        Text(state.chat ? state.line.components(separatedBy: "\n\n").last! : state.line)
                            .lineLimit(state.chat ? 1 : nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(state.kind == .problem ? Color.orange : .primary)
                            .onTapGesture { if state.kind == .problem { bar.fix() } else { bar.chat() } }
                            .help(state.kind == .problem ? "" : state.line)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall = $0 }
                    }
                    .defaultScrollAnchor(state.line.contains("\n\n") ? .bottom : .top)
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: min(max(tall, 16), 8 * 16))
                }
                button("text.bubble" + (state.chat ? ".fill" : ""), "\(state.chat ? "Close" : "Show") the whole chat (\(Hotkeys.show(Chat.shortcut)))") { bar.chat() }
                if !state.ended { button(state.typing ? "text.cursor" : "keyboard", "Type instead") { bar.type(!state.typing) } }
                if state.kind == .working { button("stop.fill", "Stop", .red, action: bar.stop) }
                if !state.ended { button("xmark", "End", action: bar.close) }
            }
            if state.typing, state.kind == .problem { Text(state.line).foregroundStyle(.orange) }
            if let thread = state.thread, !state.typing {
                Button { if state.call { bar.chat() } else { NSWorkspace.shared.open(thread) } } label: {
                    Label(state.call ? "Show Chat" : "Open in T3", systemImage: "arrow.up.forward.app").font(.system(size: 12, weight: .medium)).padding(.horizontal, 10).padding(.vertical, 4)
                        .background(.primary.opacity(0.08), in: .rect(cornerRadius: 7)).contentShape(.rect)
                }
            }
            if let question = state.question, !state.call, !state.chat {
                ForEach(Array(question.options.enumerated()), id: \.offset) { n, option in
                    Button { bar.chose(question.id, n) } label: {
                        Text(option).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 10).padding(.vertical, 5)
                            .background(.primary.opacity(0.08), in: .rect(cornerRadius: 7)).contentShape(.rect)
                    }
                }
            }
        }
        .font(.system(size: 13, weight: .medium))
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(width: 400)
        .background(.regularMaterial, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.primary.opacity(0.1)))
    }

    private func button(_ icon: String, _ name: String, _ color: Color = .secondary, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: icon).foregroundStyle(color).frame(width: 18, height: 20).contentShape(.rect) }.help(name).accessibilityLabel(name)
    }
}
