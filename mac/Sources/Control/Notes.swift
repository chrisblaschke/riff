import AppKit

/// Which parts of a display are blank, from a picture of it.
struct Blank {
    static let cell: CGFloat = 8
    private let bounds: CGRect, cols: Int, rows: Int, busy: [Int32], light: [UInt8]

    /// `covered` is what isn't in the picture, such as Riff's own bar.
    init(pixels: Data, width: Int, height: Int, row: Int, scale: CGFloat, origin: CGPoint, covered: [CGRect]) {
        let step = Self.cell * scale
        let (cols, rows) = (Int(CGFloat(width) / step), Int(CGFloat(height) / step))
        var busy = [Int32](repeating: 0, count: (cols + 1) * (rows + 1)), light = [UInt8](repeating: 0, count: max(1, cols * rows))
        if pixels.count >= height * row { pixels.withUnsafeBytes { p in
            for r in 0..<rows {
                var line: Int32 = 0
                for c in 0..<cols {
                    var low = 255, high = 0
                    for y in stride(from: Int(CGFloat(r) * step), to: Int(CGFloat(r + 1) * step), by: max(1, Int(scale))) {
                        for x in stride(from: Int(CGFloat(c) * step), to: Int(CGFloat(c + 1) * step), by: max(1, Int(scale))) {
                            let i = y * row + x * 4, v = (Int(p[i]) + 6 * Int(p[i + 1]) + 3 * Int(p[i + 2])) / 10
                            low = min(low, v); high = max(high, v)
                        }
                    }
                    let spot = CGRect(x: origin.x + CGFloat(c) * Self.cell, y: origin.y + CGFloat(r) * Self.cell, width: Self.cell, height: Self.cell)
                    if high - low > 12 || covered.contains(where: { $0.intersects(spot) }) { line += 1 }
                    light[r * cols + c] = UInt8(high)
                    busy[(r + 1) * (cols + 1) + c + 1] = busy[r * (cols + 1) + c + 1] + line
                }
            }
        } }
        (self.cols, self.rows, self.busy, self.light) = (cols, rows, busy, light)
        bounds = CGRect(x: origin.x, y: origin.y, width: CGFloat(cols) * Self.cell, height: CGFloat(rows) * Self.cell)
    }
    /// How many of the squares under this have something in them.
    func filled(_ rect: CGRect) -> Int {
        guard bounds.contains(rect) else { return .max }
        let l = Int((rect.minX - bounds.minX) / Self.cell), t = Int((rect.minY - bounds.minY) / Self.cell)
        let r = min(cols, Int(((rect.maxX - bounds.minX) / Self.cell).rounded(.up))), b = min(rows, Int(((rect.maxY - bounds.minY) / Self.cell).rounded(.up)))
        let w = cols + 1
        return Int(busy[b * w + r] - busy[t * w + r] - busy[b * w + l] + busy[t * w + l])
    }
    func isLight(_ point: CGPoint) -> Bool {
        guard bounds.contains(point) else { return false }
        return light[min(rows - 1, Int((point.y - bounds.minY) / Self.cell)) * cols + min(cols - 1, Int((point.x - bounds.minX) / Self.cell))] > 140
    }
}

/// Short notes beside what they're about, written as with a pen: each goes in the window's empty space, with a line to its subject.
/// Several share a screen. Where they go is worked out from the picture, so the model only says what each is about.
struct Notes {
    struct Note {
        let lines: [NSAttributedString], rect: CGRect, step: CGFloat, from: CGPoint, to: CGPoint, color: NSColor
        /// Set where there was no empty space, so the words need something behind them.
        let back: NSColor?
        var letters: Int { lines.reduce(0) { $0 + $1.length } }
    }
    private(set) var placed: [Note] = []
    /// When the pen has written everything so far, and where it is.
    private(set) var written: TimeInterval = 0
    private var pen: CGPoint?

    static let font = NSFont.systemFont(ofSize: 18, weight: .medium)
    private static let onDark: [Int] = [0x4CC9FF, 0xFFFFFF, 0xFFD02E, 0xFF9340, 0x5BE39A], onLight: [Int] = [0x0062D6, 0x1C1C1E, 0x9A5B00, 0xC2380B, 0x0B7A43]
    private static func color(_ hex: Int) -> NSColor { NSColor(srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }

    /// Breaks words into lines no wider than this. `CATextLayer` breaks them differently from how it measures them, which lost the end of a long one.
    static func lines(_ text: String, _ font: NSFont, _ color: NSColor, width: CGFloat) -> [NSAttributedString] {
        // A score such as 25–20 stays on one line.
        let whole = NSAttributedString(string: text.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "–", with: "\u{2060}–\u{2060}"), attributes: [.font: font, .foregroundColor: color])
        let setter = CTTypesetterCreateWithAttributedString(whole)
        func broken(_ width: CGFloat) -> [NSAttributedString] {
            var out: [NSAttributedString] = [], at = 0
            while at < whole.length {
                let n = max(1, CTTypesetterSuggestLineBreak(setter, at, Double(width)))
                out.append(whole.attributedSubstring(from: NSRange(location: at, length: n)))
                at += n
            }
            return out
        }
        // As narrow as it goes without another line, so the last one isn't a lone word.
        let count = broken(width).count
        var best = width
        while count > 1, best > 60, broken(best - 6).count == count { best -= 6 }
        return broken(best)
    }
    static func size(_ lines: [NSAttributedString], _ step: CGFloat) -> CGSize {
        CGSize(width: ceil(lines.map { CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString($0), nil, nil, nil)) }.max() ?? 0) + 2, height: CGFloat(lines.count) * step)
    }

    /// The best place for this in the window, and remembers it. Positions are the display's, from the top.
    mutating func place(_ text: String, on target: CGRect, in window: CGRect, _ blank: Blank, color wanted: NSColor? = nil) -> Note {
        let step = ceil(Self.font.ascender - Self.font.descender + Self.font.leading) + 2, area = window.insetBy(dx: 12, dy: 8)
        var best: (cost: CGFloat, rect: CGRect, from: CGPoint, to: CGPoint, width: CGFloat)?
        var tried = Set<Int>()
        for width in [CGFloat(290), 215, 160, 112] {
            let broken = Self.lines(text, Self.font, .white, width: width), size = Self.size(broken, step)
            guard tried.insert(broken.count).inserted, size.width < area.width, size.height < area.height else { continue }
            for y in stride(from: area.minY, through: area.maxY - size.height, by: Blank.cell) {
                for x in stride(from: area.minX, through: area.maxX - size.width, by: Blank.cell) {
                    let rect = CGRect(origin: CGPoint(x: x, y: y), size: size), middle = y + step / 2
                    let aside = max(target.minX - rect.maxX, rect.minX - target.maxX), apart = max(target.minY - rect.maxY, rect.minY - target.maxY)
                    let beside = aside >= 32
                    guard beside || apart >= 30 else { continue }
                    let level = max(target.minY - middle, middle - target.maxY, 0), across = abs(middle - target.midY)
                    var cost = beside ? aside * 0.7 + level * 3 + min(across, 40) * 0.5 : 150 + apart * 1.5 + max(target.minX - rect.midX, rect.midX - target.maxX, 0) * 1.5
                    cost += CGFloat(broken.count) * 10
                    // Notes that line up read as one list.
                    if placed.contains(where: { abs($0.rect.minX - x) < 1 }) { cost -= 50 }
                    if let best, cost >= best.cost { continue }
                    let clear = rect.insetBy(dx: -8, dy: -6)
                    guard blank.filled(clear) == 0, !placed.contains(where: { $0.rect.insetBy(dx: -14, dy: -10).intersects(clear) || Self.crosses($0.from, $0.to, clear) }) else { continue }
                    let (from, to) = Self.line(rect, target, middle, beside)
                    // A line may pass over something only when there's no better way.
                    let length = max(1, hypot(to.x - from.x, to.y - from.y))
                    for d in stride(from: CGFloat(0), to: length - 6, by: Blank.cell) {
                        let p = CGPoint(x: from.x + (to.x - from.x) * d / length, y: from.y + (to.y - from.y) * d / length)
                        if !target.contains(p), blank.filled(CGRect(x: p.x - 1, y: p.y - 1, width: 2, height: 2)) != 0 { cost += 40 }
                    }
                    for other in placed where Self.crosses(from, to, other.rect.insetBy(dx: -4, dy: -2)) || Self.meet(from, to, other.from, other.to) { cost += 700 }
                    if cost < best?.cost ?? .infinity { best = (cost, rect, from, to, width) }
                }
            }
        }
        let index = placed.count, light = blank.isLight(CGPoint(x: best?.rect.midX ?? target.midX, y: best?.rect.midY ?? target.midY))
        let color = wanted ?? Self.color((light && best != nil ? Self.onLight : Self.onDark)[index % 5])
        let note: Note
        if let best {
            note = Note(lines: Self.lines(text, Self.font, color, width: best.width), rect: best.rect, step: step, from: best.from, to: best.to, color: color, back: nil)
        } else {
            // No room: on a plate, just under or over it, where it hides no other note.
            let broken = Self.lines(text, Self.font, color, width: 290), size = Self.size(broken, step)
            let spots = [target.maxY + 40, target.minY - size.height - 40, target.maxY + 100, target.minY - size.height - 100].flatMap { y in
                [target.minX, target.maxX - size.width].map { x in CGRect(x: max(area.minX, min(x, area.maxX - size.width)), y: max(area.minY, min(y, area.maxY - size.height)), width: size.width, height: size.height) }
            }
            let rect = spots.first { s in !s.insetBy(dx: -12, dy: -8).intersects(target) && !placed.contains { $0.rect.insetBy(dx: -24, dy: -18).intersects(s) } } ?? spots[0]
            let below = rect.minY > target.midY, x = max(rect.minX + 10, min(target.midX, rect.maxX - 10))
            note = Note(lines: broken, rect: rect, step: step, from: CGPoint(x: x, y: below ? rect.minY - 10 : rect.maxY + 10), to: CGPoint(x: max(target.minX, min(x, target.maxX)), y: below ? target.maxY + 4 : target.minY - 4),
                        color: color, back: NSColor.black.withAlphaComponent(0.84))
        }
        placed.append(note)
        return note
    }

    private static func line(_ rect: CGRect, _ target: CGRect, _ middle: CGFloat, _ beside: Bool) -> (CGPoint, CGPoint) {
        if beside {
            let left = rect.maxX < target.minX, inset = min(8, target.height / 2)
            return (CGPoint(x: left ? rect.maxX + 12 : rect.minX - 12, y: middle), CGPoint(x: left ? target.minX - 8 : target.maxX + 8, y: max(target.minY + inset, min(middle, target.maxY - inset))))
        }
        let below = rect.minY > target.maxY, x = max(rect.minX + 6, min(target.midX, rect.maxX - 6))
        return (CGPoint(x: x, y: below ? rect.minY - 4 : rect.maxY + 4), CGPoint(x: max(target.minX + 4, min(x, target.maxX - 4)), y: below ? target.maxY + 6 : target.minY - 6))
    }
    private static func meet(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> Bool {
        func side(_ p: CGPoint, _ q: CGPoint, _ r: CGPoint) -> CGFloat { (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) }
        return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
    }
    private static func crosses(_ a: CGPoint, _ b: CGPoint, _ r: CGRect) -> Bool {
        if r.contains(a) || r.contains(b) { return true }
        let (p, q, s, t) = (CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY), CGPoint(x: r.maxX, y: r.maxY), CGPoint(x: r.minX, y: r.maxY))
        return meet(a, b, p, s) || meet(a, b, q, t)
    }

    /// Writes it as soon as the pen is free: the line is drawn while the pen moves over, then the words appear behind it.
    mutating func write(_ note: Note, shift: CGAffineTransform, sharp: CGFloat, quick: Bool) -> CALayer {
        let begin = max(CACurrentMediaTime() + 0.02, written), move = pen == nil ? 0.05 : quick ? 0.12 : 0.2, pace = quick ? 85.0 : 60.0
        let all = CALayer(), rect = note.rect.applying(shift), from = note.from.applying(shift), to = note.to.applying(shift)
        func animate(_ layer: CALayer, _ key: String, _ values: [Any], _ times: [NSNumber]? = nil, at start: TimeInterval, for duration: TimeInterval, stay: Bool = false) {
            let a = CAKeyframeAnimation(keyPath: key)
            (a.values, a.keyTimes, a.beginTime, a.duration, a.fillMode, a.isRemovedOnCompletion) = (values, times, start, max(0.01, duration), stay ? .both : .backwards, !stay)
            layer.add(a, forKey: key)
        }
        if let back = note.back {
            let plate = CALayer()
            plate.frame = rect.insetBy(dx: -12, dy: -8); plate.cornerRadius = 9; plate.backgroundColor = back.cgColor
            animate(plate, "opacity", [0, 1], at: begin, for: 0.12)
            all.addSublayer(plate)
        }
        let line = CAShapeLayer(), path = CGMutablePath()
        path.move(to: from); path.addLine(to: to)
        (line.path, line.strokeColor, line.lineWidth, line.lineCap) = (path, note.color.cgColor, 2.5, .round)
        animate(line, "strokeEnd", [0, 1], at: begin, for: move + 0.1)
        animate(line, "opacity", [0, 1], at: begin, for: 0.04)
        all.addSublayer(line)
        // The line of words is uncovered from the left, with the pen at its edge.
        let dot = CALayer()
        (dot.bounds, dot.cornerRadius, dot.backgroundColor, dot.opacity) = (CGRect(x: 0, y: 0, width: 11, height: 11), 5.5, note.color.cgColor, 0)
        var at = begin + move, stops: [(TimeInterval, CGPoint)] = []
        if let pen { stops.append((begin, pen.applying(shift))) }
        for (i, words) in note.lines.enumerated() {
            let y = rect.minY + CGFloat(i) * note.step, wide = Notes.size([words], note.step).width, time = Double(words.length) / pace
            let text = CATextLayer(), mask = CALayer()
            text.frame = CGRect(x: rect.minX, y: y, width: wide + 4, height: note.step)
            (text.string, text.contentsScale, text.isWrapped, text.allowsFontSubpixelQuantization) = (words, sharp, false, true)
            (mask.anchorPoint, mask.position, mask.backgroundColor) = (.zero, .zero, NSColor.black.cgColor)
            mask.bounds = CGRect(x: 0, y: 0, width: wide + 4, height: note.step)
            text.mask = mask
            animate(mask, "bounds.size.width", [0, wide + 4], at: at, for: time)
            all.addSublayer(text)
            stops += [(at, CGPoint(x: rect.minX + 6, y: y + note.step / 2)), (at + time, CGPoint(x: rect.minX + wide + 9, y: y + note.step / 2))]
            at += time + (i + 1 < note.lines.count ? 0.06 : 0)
        }
        let total = at - begin
        animate(dot, "position", stops.map { NSValue(point: $0.1) }, stops.map { NSNumber(value: ($0.0 - begin) / total) }, at: begin, for: total, stay: true)
        let shown = CAKeyframeAnimation(keyPath: "opacity")
        (shown.values, shown.beginTime, shown.duration) = ([1, 1], begin, total)  // not before its turn
        dot.add(shown, forKey: "opacity")
        all.addSublayer(dot)
        written = at
        pen = CGPoint(x: note.rect.minX + (stops.last!.1.x - rect.minX), y: note.rect.maxY - note.step / 2)
        return all
    }
    var letters: Int { placed.reduce(0) { $0 + $1.letters } }
}
