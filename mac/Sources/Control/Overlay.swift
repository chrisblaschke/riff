import AppKit

/// Something to draw over the screen.
struct Mark: Codable {
    var shape: String            // point, circle, box, underline, arrow, path, text
    var on: Place?, from: Place?
    var then: String?            // what to point at next, once he has opened `on`
    var points: [[Double]]?      // for path: spots in `picture`, or screen points without one
    var picture: String?
    var text: String?
    var color: String?           // a name such as "red", or #RRGGBB
    var width: Double?
}

/// Riff's own cursor and drawings, over every app and every display. Clicks go straight through, and none of it is in
/// the pictures Astra gets unless asked for. Everything here runs on the main thread.
final class Overlay: @unchecked Sendable {
    static let shared = Overlay()
    struct Shape { let kind: String, rect: CGRect, from: CGPoint?, points: [CGPoint], text: String, color: NSColor, width: CGFloat }

    /// Measures from the top, like the screen positions in messages. AppKit resets a layer's own flip setting.
    private final class Flipped: NSView { override var isFlipped: Bool { true } }
    private final class Sheet: NSPanel {
        let display: CGDirectDisplayID
        let drawings = CALayer()
        init(_ screen: NSScreen, _ id: CGDirectDisplayID) {
            display = id
            super.init(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            level = .screenSaver
            backgroundColor = .clear
            isOpaque = false
            hasShadow = false
            ignoresMouseEvents = true
            hidesOnDeactivate = false
            isReleasedWhenClosed = false
            animationBehavior = .none
            collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            setAccessibilityElement(false)
            let view = Flipped(frame: NSRect(origin: .zero, size: screen.frame.size))
            view.wantsLayer = true
            drawings.frame = view.bounds
            view.layer!.addSublayer(drawings)
            contentView = view
            setFrame(screen.frame, display: false)
        }
        override var canBecomeKey: Bool { false }
        override var canBecomeMain: Bool { false }
    }

    private var sheets: [Sheet] = []
    private static let ids = Locked<Set<CGWindowID>>([])
    static func isDrawing(_ id: CGWindowID) -> Bool { ids.value.contains(id) }
    private let cursor = CAShapeLayer()
    private var fade: DispatchWorkItem?, expire: DispatchWorkItem?, show: DispatchWorkItem?
    private var pill: NSPanel?
    private var marks = 0
    private var notes = Notes()
    private let about = CALayer(), aboutText = CATextLayer()
    private var session = false

    private init() {
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { _ in
            Overlay.shared.close()
        }
        let path = CGMutablePath()
        path.addLines(between: [CGPoint(x: 0, y: 0), CGPoint(x: 0, y: 19), CGPoint(x: 5, y: 14.5), CGPoint(x: 8.5, y: 22), CGPoint(x: 11.5, y: 20.6), CGPoint(x: 8.2, y: 13.4), CGPoint(x: 14, y: 13)])
        path.closeSubpath()
        cursor.path = path
        cursor.fillColor = NSColor.systemOrange.cgColor
        cursor.strokeColor = NSColor.white.cgColor
        cursor.lineWidth = 1.5
        cursor.lineJoin = .round
        cursor.shadowOpacity = 0.35
        cursor.shadowRadius = 2
        cursor.shadowOffset = CGSize(width: 0, height: 1)
        cursor.opacity = 0
        about.backgroundColor = NSColor.black.withAlphaComponent(0.78).cgColor
        about.cornerRadius = 7
        about.isHidden = true
        aboutText.isWrapped = false
        aboutText.truncationMode = .end
        about.addSublayer(aboutText)
        cursor.addSublayer(about)
    }

    /// During a session Riff's cursor is always on screen, starting under the bar.
    func session(_ on: Bool, near point: CGPoint) {
        onMain {
            session = on
            about("")
            if on { self.point(at: point) } else { fade?.cancel(); cursor.opacity = 0 }
        }
    }
    /// A few words beside Riff's cursor: what it's about to do.
    func about(_ text: String) {
        onMain {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            about.isHidden = text.isEmpty
            let words = NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: NSColor.white])
            let size = CGSize(width: min(280, ceil(words.size().width)), height: ceil(words.size().height))
            aboutText.string = words
            aboutText.contentsScale = NSScreen.screens.map(\.backingScaleFactor).max() ?? 2
            aboutText.frame = CGRect(origin: CGPoint(x: 8, y: 4), size: size)
            // Keep it on the display when the cursor is near the right edge.
            let room = (cursor.superlayer?.bounds.width ?? .infinity) - cursor.position.x
            about.frame = CGRect(x: room < size.width + 40 ? -size.width - 20 : 16, y: 16, width: size.width + 16, height: size.height + 8)
            CATransaction.commit()
        }
    }

    /// Puts an invisible sheet over each display. Call on the main thread.
    func prepare() {
        guard sheets.isEmpty else { return }
        for screen in NSScreen.screens {
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { continue }
            let sheet = Sheet(screen, id)
            sheet.alphaValue = asking.value ? 0 : 1
            sheet.orderFrontRegardless()
            sheets.append(sheet)
        }
        Self.ids.value = Set(sheets.map { CGWindowID($0.windowNumber) })
    }
    private func close() {
        clear()
        cursor.removeFromSuperlayer()
        sheets.forEach { $0.orderOut(nil) }
        sheets = []
        Self.ids.value = []
    }
    private func sheet(at point: CGPoint) -> (Sheet, CGPoint)? {
        for sheet in sheets {
            let bounds = CGDisplayBounds(sheet.display)
            if bounds.contains(point) { return (sheet, CGPoint(x: point.x - bounds.minX, y: point.y - bounds.minY)) }
        }
        return nil
    }

    /// Moves Riff's cursor. Actions never wait for it.
    func point(at point: CGPoint, pulse: Bool = false, stay: Bool = false) {
        DispatchQueue.main.async { [self] in
            prepare()
            guard let (sheet, local) = sheet(at: point) else { return }
            let hop = cursor.superlayer === sheet.contentView!.layer && cursor.opacity > 0
            if cursor.superlayer !== sheet.contentView!.layer { sheet.contentView!.layer!.addSublayer(cursor) }
            CATransaction.begin()
            CATransaction.setAnimationDuration(hop ? 0.18 : 0)
            cursor.position = local
            cursor.opacity = 1
            CATransaction.commit()
            if pulse {
                let ring = CAShapeLayer()
                ring.path = CGPath(ellipseIn: CGRect(x: -22, y: -22, width: 44, height: 44), transform: nil)
                ring.position = local
                ring.fillColor = nil
                ring.strokeColor = NSColor.systemOrange.cgColor
                ring.lineWidth = 3
                let grow = CABasicAnimation(keyPath: "transform.scale"), out = CABasicAnimation(keyPath: "opacity"), group = CAAnimationGroup()
                (grow.fromValue, grow.toValue, out.fromValue, out.toValue) = (0.3, 1.2, 1, 0)
                group.animations = [grow, out]
                group.duration = 0.9
                group.repeatCount = 3
                ring.opacity = 0
                ring.add(group, forKey: nil)
                sheet.drawings.addSublayer(ring)
            }
            fade?.cancel()
            guard !stay, !session else { return }
            let work = DispatchWorkItem { [self] in cursor.opacity = 0 }
            fade = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5, execute: work)
        }
    }

    func draw(_ shapes: [Shape], seconds: Double?) {
        onMain {
            prepare()
            if marks == 0 { Watch.shared.begin() }  // so Esc clears them
            marks += shapes.count
            for shape in shapes {
                if shape.kind == "point" { point(at: CGPoint(x: shape.rect.midX, y: shape.rect.midY), pulse: true, stay: true); continue }
                let anchor = shape.points.first ?? CGPoint(x: shape.rect.midX, y: shape.rect.midY)
                guard let (sheet, _) = sheet(at: anchor) else { continue }
                let bounds = CGDisplayBounds(sheet.display)
                let shift = CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY)
                sheet.drawings.addSublayer(shape.kind == "text" ? label(shape, shape.rect.applying(shift), sheet) : line(shape, shift))
            }
            expire?.cancel()
            if let seconds {
                let work = DispatchWorkItem { [self] in clear() }
                expire = work
                DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
            }
        }
    }

    /// Writes a note in the empty space near its subject, after the ones already there.
    func note(_ text: String, on target: CGRect, in window: CGRect, _ blank: Blank, color: NSColor?, quick: Bool) {
        onMain {
            prepare()
            guard let (sheet, _) = sheet(at: CGPoint(x: target.midX, y: target.midY)) else { return }
            if marks == 0 { Watch.shared.begin() }
            marks += 1
            let bounds = CGDisplayBounds(sheet.display)
            let note = notes.place(text, on: target, in: window.intersection(bounds), blank, color: color)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            sheet.drawings.addSublayer(notes.write(note, shift: CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY), sharp: sheet.backingScaleFactor, quick: quick))
            CATransaction.commit()
            expire?.cancel()
            let work = DispatchWorkItem { [self] in clear() }
            expire = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 90, execute: work)
        }
    }
    var noted: Bool { onMain { !notes.placed.isEmpty } }
    /// When he has had time to read the notes on screen. They're written first, and reading starts meanwhile.
    func read(quick: Bool) -> TimeInterval {
        onMain { notes.placed.isEmpty ? 0 : notes.written + (quick ? 0.9 : min(4, 1 + Double(notes.letters) * 0.02)) }
    }
    /// Where Riff's own bar and panels are. They aren't in the pictures it works from.
    var covered: [CGRect] {
        onMain {
            let height = CGDisplayBounds(CGMainDisplayID()).height
            return NSApp.windows.filter { $0.isVisible && $0.alphaValue > 0 && !($0 is Sheet) }.map { CGRect(x: $0.frame.minX, y: height - $0.frame.maxY, width: $0.frame.width, height: $0.frame.height) }
        }
    }

    private func line(_ shape: Shape, _ shift: CGAffineTransform) -> CALayer {
        let path = CGMutablePath(), rect = shape.rect
        switch shape.kind {
        case "circle": path.addEllipse(in: rect.insetBy(dx: -max(10, rect.width * 0.12), dy: -max(8, rect.height * 0.25)))
        case "box": path.addRoundedRect(in: rect.insetBy(dx: -5, dy: -5), cornerWidth: 6, cornerHeight: 6)
        case "underline": path.move(to: CGPoint(x: rect.minX, y: rect.maxY + 3)); path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY + 3))
        case "arrow":
            let start = shape.from ?? CGPoint(x: rect.midX - 110, y: rect.midY - 80)
            // Stop at the edge of what it points to.
            let dx = rect.midX - start.x, dy = rect.midY - start.y, length = max(1, hypot(dx, dy))
            let reach = min(dx == 0 ? .infinity : rect.width / 2 / abs(dx / length), dy == 0 ? .infinity : rect.height / 2 / abs(dy / length)) + 4
            let end = CGPoint(x: rect.midX - dx / length * min(reach, length * 0.8), y: rect.midY - dy / length * min(reach, length * 0.8))
            let angle = atan2(dy, dx), head = 8 + shape.width * 2.5
            path.move(to: start); path.addLine(to: end)
            path.move(to: CGPoint(x: end.x - head * cos(angle - 0.5), y: end.y - head * sin(angle - 0.5)))
            path.addLine(to: end)
            path.addLine(to: CGPoint(x: end.x - head * cos(angle + 0.5), y: end.y - head * sin(angle + 0.5)))
        default: path.addLines(between: shape.points)
        }
        let layer = CAShapeLayer()
        var move = shift
        layer.path = path.copy(using: &move)
        layer.fillColor = nil
        layer.strokeColor = shape.color.cgColor
        layer.lineWidth = shape.width
        layer.lineCap = .round
        layer.lineJoin = .round
        layer.shadowOpacity = 0.3
        layer.shadowRadius = 1.5
        layer.shadowOffset = .zero
        let draw = CABasicAnimation(keyPath: "strokeEnd")
        (draw.fromValue, draw.toValue, draw.duration) = (0, 1, 0.3)
        layer.add(draw, forKey: nil)
        return layer
    }

    private func label(_ shape: Shape, _ rect: CGRect, _ sheet: Sheet) -> CALayer {
        let font = NSFont.systemFont(ofSize: 11 + shape.width * 1.5, weight: .semibold)
        let lines = Notes.lines(shape.text, font, shape.color, width: 380), step = ceil(font.ascender - font.descender + font.leading) + 1, size = Notes.size(lines, step)
        let back = CALayer()
        // Above the thing it's about, or below when there's no room.
        var origin = CGPoint(x: rect.minX, y: rect.minY - size.height - 22)
        if origin.y < 30 { origin.y = rect.maxY + 12 }
        origin.x = max(8, min(origin.x, sheet.frame.width - size.width - 28))
        back.frame = CGRect(origin: origin, size: CGSize(width: ceil(size.width) + 20, height: ceil(size.height) + 12))
        back.backgroundColor = NSColor.black.withAlphaComponent(0.78).cgColor
        back.cornerRadius = 8
        for (i, line) in lines.enumerated() {
            let words = CATextLayer()
            words.frame = CGRect(x: 10, y: 6 + CGFloat(i) * step, width: size.width + 4, height: step)
            (words.string, words.contentsScale) = (line, sheet.backingScaleFactor)
            back.addSublayer(words)
        }
        return back
    }

    func clear() {
        onMain {
            if marks > 0 { Watch.shared.end() }
            marks = 0
            notes = Notes()
            expire?.cancel()
            for sheet in sheets { sheet.drawings.sublayers?.forEach { $0.removeFromSuperlayer() } }
            if !session { cursor.opacity = 0 }
        }
    }

    /// Shows a Stop button while Riff works on something that takes more than a moment.
    func working(_ on: Bool) {
        DispatchQueue.main.async { [self] in
            show?.cancel()
            guard on, !session else { pill?.orderOut(nil); return }  // the bar has its own Stop
            let work = DispatchWorkItem { [self] in
                if pill == nil { pill = Self.bar("Riff is working", [("Stop", { Watch.shared.stop() })]) }
                pill?.orderFrontRegardless()
            }
            show = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
        }
    }

    /// Asks the user about one step, after any he hasn't answered yet. Nothing runs until he answers.
    private(set) var question: NSPanel?
    /// Leaves the question out of screen shares and recordings.
    var keepPrivate = false { didSet { question?.sharingType = keepPrivate ? .none : .readOnly } }
    private var queue: [Approvals.Request] = [], asked: String?, askedAt = 0.0
    /// What he chose, for the server.
    var answered: (_ token: String, _ allowed: Bool) -> Void = { _, _ in }
    let keys = ApprovalKeys()
    private let asking = Locked(false)
    /// True while he's being asked. Nothing may be drawn then, or a drawing could disguise the question.
    var isAsking: Bool { asking.value }

    func ask(_ request: Approvals.Request) {
        asking.value = true
        DispatchQueue.main.async { [self] in
            if asked != request.token, !queue.contains(where: { $0.token == request.token }) { queue.append(request) }
            if question == nil { nextQuestion() }
        }
    }
    /// Stop drops the open question and the ones behind it.
    func dropQuestions() { DispatchQueue.main.async { [self] in queue = []; nextQuestion() } }

    private func nextQuestion() {
        question?.orderOut(nil)
        (question, asked) = (nil, nil)
        while !queue.isEmpty {
            let request = queue.removeFirst()
            guard Approvals.shared.shown(request.token) else { continue }
            hideDrawings(true)
            let panel = Self.bar(Safety.clean(request.what) + "?", note: request.note.isEmpty ? nil : "Riff’s description: “\(Safety.clean(request.note))”", [
                ("Don't  \(Hotkeys.show(ApprovalKeys.refuse))", { Overlay.shared.choose(false, request.token, by: NSApp.currentEvent) }),
                ("Allow  \(Hotkeys.show(ApprovalKeys.allow))", { Overlay.shared.choose(true, request.token, by: NSApp.currentEvent) }),
            ])
            panel.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()))
            panel.sharingType = keepPrivate ? .none : .readOnly
            (question, asked, askedAt) = (panel, request.token, now())
            keys.listen(for: request.token)
            panel.orderFrontRegardless()
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [self] in if asked == request.token { nextQuestion() } }
            return
        }
        keys.listen(for: nil)
        hideDrawings(false)
    }
    /// Not in the first half second: he may already have been clicking or typing when it appeared.
    /// `token` is the question the button or key was made for, never just the one that's up now.
    func choose(_ allow: Bool, _ token: String, by event: NSEvent?) {
        guard token == asked, now() - askedAt > 0.5, Approvals.physical(event), event?.type == .keyDown || event?.windowNumber == question?.windowNumber else { return }
        if allow { guard Approvals.shared.grant(token, by: event) else { return } } else { Approvals.shared.deny(token) }
        answered(token, allow)
        nextQuestion()
    }
    /// Takes every drawing and Riff's cursor off the screen while a question is up, and puts them back after.
    func hideDrawings(_ on: Bool) {
        asking.value = on
        if on { show?.cancel(); pill?.orderOut(nil) }
        for sheet in sheets { sheet.alphaValue = on ? 0 : 1 }
    }

    private final class Press: NSButton {
        var run: () -> Void = {}
        /// The click has to begin here by his hand too, as well as end here, and only after the panel has been up a moment.
        private var began = false
        override func mouseDown(with event: NSEvent) {
            began = Approvals.physical(event) && event.windowNumber == window?.windowNumber
            super.mouseDown(with: event)      // follows the mouse until it's let go, and presses only if that's still on the button
            began = false
        }
        @objc func pressed() { if began { run() } }
        // Other programs can press buttons through accessibility. Not these.
        override func accessibilityPerformPress() -> Bool { false }
    }
    #if RIFF_TEST
    var stateForTest: [String: Any] {
        ["asked": asked ?? "", "queued": queue.count, "hidden": sheets.allSatisfy { $0.alphaValue == 0 }, "onTop": sheets.allSatisfy { $0.level.rawValue < question?.level.rawValue ?? 0 },
         "text": question.map { Self.textForTest($0.contentView!) } ?? ""]
    }
    private static func textForTest(_ view: NSView) -> String { ((view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.map(textForTest)).filter { !$0.isEmpty }.joined(separator: " ") }
    static func allowForTest(_ panel: NSPanel) -> [Int] {
        func find(_ view: NSView) -> NSButton? { (view as? Press).flatMap { $0.title.hasPrefix("Allow") ? $0 : nil } ?? view.subviews.lazy.compactMap(find).first }
        guard let button = panel.contentView.flatMap(find) else { return [] }
        let frame = panel.convertToScreen(button.convert(button.bounds, to: nil))
        return [Int(frame.midX), Int(CGDisplayBounds(CGMainDisplayID()).height - frame.midY), Int(panel.windowNumber), Int(getpid())]
    }
    #endif
    static func bar(_ text: String, note: String? = nil, _ buttons: [(String, () -> Void)]) -> NSPanel {
        let label = NSTextField(wrappingLabelWithString: text)
        let words = NSMutableAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.labelColor])
        if let note { words.append(NSAttributedString(string: "\n" + note, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.secondaryLabelColor])) }
        label.attributedStringValue = words
        label.preferredMaxLayoutWidth = 420
        label.isSelectable = false
        let row = NSStackView(views: [label] + buttons.map { title, run in
            let button = Press(title: title, target: nil, action: #selector(Press.pressed))
            button.target = button
            button.run = run
            button.bezelStyle = .rounded
            return button
        })
        row.spacing = 12
        row.edgeInsets = NSEdgeInsets(top: 10, left: 16, bottom: 10, right: 12)
        let back = NSVisualEffectView()
        back.material = .hudWindow
        back.state = .active
        back.wantsLayer = true
        back.layer!.cornerRadius = 12
        back.addSubview(row)
        row.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([row.leadingAnchor.constraint(equalTo: back.leadingAnchor), row.trailingAnchor.constraint(equalTo: back.trailingAnchor),
                                     row.topAnchor.constraint(equalTo: back.topAnchor), row.bottomAnchor.constraint(equalTo: back.bottomAnchor)])
        let panel = Floating(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.allowed = { Approvals.physical($0) }          // so no program can slide Allow under his click
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = back
        panel.setContentSize(back.fittingSize)
        if let area = NSScreen.main?.visibleFrame { panel.setFrameOrigin(NSPoint(x: area.midX - panel.frame.width / 2, y: area.minY + 40)) }
        return panel
    }

    static func color(_ name: String?) -> NSColor {
        let names: [String: NSColor] = ["red": .systemRed, "orange": .systemOrange, "yellow": .systemYellow, "green": .systemGreen, "blue": .systemBlue,
                                        "purple": .systemPurple, "pink": .systemPink, "teal": .systemTeal, "white": .white, "black": .black, "gray": .systemGray]
        guard let name = name?.lowercased() else { return .systemOrange }
        if name.hasPrefix("#"), name.count == 7, let hex = Int(name.dropFirst(), radix: 16) {
            return NSColor(srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
        }
        return names[name] ?? .systemOrange
    }
}

final class Locked<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: T
    init(_ value: T) { stored = value }
    var value: T { get { lock.lock(); defer { lock.unlock() }; return stored } set { lock.lock(); stored = newValue; lock.unlock() } }
    func change(_ make: (inout T) -> Void) { lock.lock(); make(&stored); lock.unlock() }
    func changed(_ make: (inout T) -> Void) -> T { lock.lock(); defer { lock.unlock() }; make(&stored); return stored }
}
