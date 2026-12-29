import AppKit

/// One turn of the conversation, as the server words it (server/mac/chat.ts).
struct ChatEntry: Equatable {
    struct Part: Equatable {
        enum Kind: String { case say, ask, did, news, note }
        let kind: Kind, text: String, detail: String?, options: [String], link: String?, failed: Bool, now: Bool
        init?(_ json: Any) {
            guard let p = json as? [String: Any], let kind = Kind(rawValue: p["kind"] as? String ?? ""), let text = p["text"] as? String else { return nil }
            (self.kind, self.text, detail, options, link, failed, now) = (kind, text, p["detail"] as? String, p["options"] as? [String] ?? [], p["link"] as? String, p["failed"] as? Bool ?? false, p["now"] as? Bool ?? false)
        }
    }
    let id: String, at: Double, you: String?, typed: Bool, unsure: Bool, saw: String?, parts: [Part], fresh: Bool
    init?(_ json: Any) {
        guard let e = json as? [String: Any], let id = e["id"] as? String, let at = e["at"] as? Double else { return nil }
        (self.id, self.at, you, typed, unsure, saw, fresh) = (id, at, e["you"] as? String, e["typed"] as? Bool ?? false, e["unsure"] as? Bool ?? false, e["saw"] as? String, e["fresh"] as? Bool ?? false)
        parts = (e["parts"] as? [Any] ?? []).compactMap(Part.init)
    }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

/// The conversation as one long text, so he can select across all of it. Only what changed is laid out again.
@MainActor final class ChatLog: NSScrollView, NSTextViewDelegate {
    private(set) var entries = [ChatEntry]()
    /// What Riff still has in mind starts at this time. Nil: nothing.
    private var remembers: Double?, more = false
    private(set) var now = [String: String]()
    private var chunks = [(id: String, sign: String, length: Int)](), unfolded = Set<String>(), asked = false
    /// He has scrolled up to the oldest one here.
    var older: (String) -> Void = { _ in }
    let text = LogText()

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        drawsBackground = false
        hasVerticalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        automaticallyAdjustsContentInsets = false
        text.frame = bounds
        text.autoresizingMask = [.width]
        text.delegate = self
        documentView = text
        contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: contentView, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.scrolled() } }
        NotificationCenter.default.addObserver(forName: .NSCalendarDayChanged, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }
    }
    required init?(coder: NSCoder) { nil }

    /// A `chat` message from the server.
    func take(_ m: [String: Any]) {
        let turns = (m["turns"] as? [Any] ?? []).compactMap(ChatEntry.init), gone = Set(m["gone"] as? [String] ?? [])
        if m["all"] as? Bool == true { (entries, more, asked) = ([], m["more"] as? Bool ?? false, false) }
        if m["older"] as? Bool == true { (more, asked) = (m["more"] as? Bool ?? false, false) }
        entries.removeAll { gone.contains($0.id) }
        for turn in turns {
            if let i = entries.lastIndex(where: { $0.id == turn.id }) { entries[i] = turn }
            else { entries.insert(turn, at: (entries.lastIndex { $0.at <= turn.at } ?? -1) + 1) }
        }
        remembers = m["remembers"] as? Double
        now = m["now"] as? [String: String] ?? [:]
        refresh()
    }
    /// The connection went, so nothing here is going on any more as far as he can tell.
    func lost() { now = [:]; asked = false; refresh() }

    private func scrolled() {
        guard more, !asked, contentView.bounds.minY < 400, let first = entries.first else { return }
        asked = true
        older(first.id)
    }
    func toEnd() {
        text.layoutManager?.ensureLayout(for: text.textContainer!)
        text.sizeToFit()
        contentView.scroll(to: NSPoint(x: 0, y: max(0, text.frame.height - contentView.bounds.height)))
        reflectScrolledClipView(contentView)
    }
    private var atEnd: Bool { contentView.bounds.maxY >= text.frame.height - 40 }
    override func setFrameSize(_ size: NSSize) {
        let end = atEnd
        super.setFrameSize(size)
        if end { toEnd() }
    }

    private func refresh() {
        guard let storage = text.textStorage, let layout = text.layoutManager, let container = text.textContainer else { return }
        // What he's reading stays put, wherever the change is.
        let end = atEnd, top = contentView.bounds.minY
        var mark = 0, before = CGFloat(0), shift = 0
        if !end, storage.length > 0 {
            let glyph = layout.glyphIndex(for: NSPoint(x: 10, y: max(0, top - text.textContainerOrigin.y)), in: container)
            mark = layout.characterIndexForGlyph(at: glyph)
            before = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil).minY
        }
        var new = [(id: String, sign: String, make: () -> NSAttributedString)]()
        func kept(_ e: ChatEntry) -> Bool { !e.fresh && remembers.map { e.at >= $0 } ?? false }
        for (i, entry) in entries.enumerated() {
            let last = i > 0 ? entries[i - 1] : nil, next = i + 1 < entries.count ? entries[i + 1] : nil
            let day = last.map { Calendar.current.isDate($0.date, inSameDayAs: entry.date) } ?? false ? nil : ChatStyle.day(entry.date)
            // One line says where its memory starts: where he started afresh, or else above the oldest turn it still has.
            let line = entry.fresh ? (next.map(kept) ?? (remembers == nil) ? "Started fresh. Riff remembers from here" : "Started fresh")
                : kept(entry) && !(last.map { kept($0) || $0.fresh } ?? !more) ? "Riff remembers from here" : nil
            let open = entry.parts.indices.filter { unfolded.contains("\(entry.id)/\($0)") }, old = !kept(entry)
            new.append((entry.id, "\(entry.hashed)|\(day ?? "")|\(line ?? "")|\(old)|\(open)", { ChatStyle.entry(entry, day: day, line: line, forgotten: old, open: Set(open)) }))
        }
        if !now.isEmpty { new.append(("now", "\(now.sorted { $0.key < $1.key })", { [now] in ChatStyle.now(now) })) }

        storage.beginEditing()
        var at = 0, made = [(id: String, sign: String, length: Int)](), old = chunks[...]
        let staying = Set(new.map(\.id))
        func put(_ length: Int, _ string: NSAttributedString) {
            if at + length <= mark + shift { shift += string.length - length }
            storage.replaceCharacters(in: NSRange(location: at, length: length), with: string)
        }
        for one in new {
            while let gone = old.first, !staying.contains(gone.id) { put(gone.length, NSAttributedString()); old.removeFirst() }
            if let same = old.first, same.id == one.id {
                old.removeFirst()
                if same.sign == one.sign { made.append(same); at += same.length; continue }
                let string = one.make()
                put(same.length, string); made.append((one.id, one.sign, string.length)); at += string.length
            } else {
                let string = one.make()
                put(0, string); made.append((one.id, one.sign, string.length)); at += string.length
            }
        }
        put(old.reduce(0) { $0 + $1.length }, NSAttributedString())
        storage.endEditing()
        chunks = made
        if end { return toEnd() }
        layout.ensureLayout(for: container)
        text.sizeToFit()
        guard storage.length > 0 else { return }
        let after = layout.lineFragmentRect(forGlyphAt: layout.glyphIndexForCharacter(at: min(max(0, mark + shift), storage.length - 1)), effectiveRange: nil).minY
        contentView.scroll(to: NSPoint(x: 0, y: max(0, min(top + after - before, text.frame.height - contentView.bounds.height))))
        reflectScrolledClipView(contentView)
    }

    func textView(_ view: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
        if let key = link as? String { unfold(key) } else if let url = link as? URL { NSWorkspace.shared.open(url) }
        return true
    }
    func unfold(_ key: String) { if unfolded.remove(key) == nil { unfolded.insert(key) }; refresh() }
}
private extension ChatEntry {
    var hashed: Int { var h = Hasher(); h.combine(you); h.combine(unsure); for p in parts { h.combine(p.text); h.combine(p.detail); h.combine(p.failed); h.combine(p.now); h.combine(p.link); h.combine(p.options) }; return h.finalize() }
}

/// Selectable and never editable. Only selecting takes the keyboard: opening a line or a link leaves it with the app he's in.
final class LogText: NSTextView {
    init() {
        // The older text system, for the rounded backgrounds.
        let storage = NSTextStorage(), layout = NSLayoutManager(), container = NSTextContainer(size: NSSize(width: 400, height: CGFloat.greatestFiniteMagnitude))
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        container.widthTracksTextView = true
        container.lineFragmentPadding = 0
        super.init(frame: .zero, textContainer: container)
        isEditable = false
        drawsBackground = false
        isVerticallyResizable = true
        maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textContainerInset = NSSize(width: 16, height: 10)
        linkTextAttributes = [.cursor: NSCursor.pointingHand]
        displaysLinkToolTips = false
        setAccessibilityLabel("Conversation with Riff")
    }
    required init?(coder: NSCoder) { nil }
    override var needsPanelToBecomeKey: Bool {
        guard let event = window?.currentEvent, event.type == .leftMouseDown else { return true }
        return link(at: convert(event.locationInWindow, from: nil)) == nil
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    func link(at point: NSPoint) -> Any? {
        guard let layoutManager, let textContainer, let textStorage, textStorage.length > 0 else { return nil }
        let place = NSPoint(x: point.x - textContainerOrigin.x, y: point.y - textContainerOrigin.y), glyph = layoutManager.glyphIndex(for: place, in: textContainer)
        guard layoutManager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: textContainer).insetBy(dx: -4, dy: -2).contains(place) else { return nil }
        return textStorage.attribute(.link, at: layoutManager.characterIndexForGlyph(at: glyph), effectiveRange: nil)
    }
    /// Only the words, without the little icons.
    override func copy(_ sender: Any?) {
        let parts = selectedRanges.map { (string as NSString).substring(with: $0.rangeValue) }
        let words = parts.joined(separator: "\n").replacingOccurrences(of: "\u{FFFC} ", with: "").replacingOccurrences(of: "\u{FFFC}", with: "").replacingOccurrences(of: "\u{2028}", with: "\n").trimmingCharacters(in: .newlines)
        guard !words.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(words, forType: .string)
    }
}

/// A rounded background behind his words and behind code.
fileprivate final class Box: NSTextBlock {
    private let fill: NSColor
    init(_ fill: NSColor, _ padding: CGFloat = 10, left: CGFloat = 0) {
        self.fill = fill
        super.init()
        setContentWidth(100, type: .percentageValueType)
        setWidth(padding, type: .absoluteValueType, for: .padding, edge: .minX)
        setWidth(padding, type: .absoluteValueType, for: .padding, edge: .maxX)
        setWidth(padding * 0.7, type: .absoluteValueType, for: .padding, edge: .minY)
        setWidth(padding * 0.7, type: .absoluteValueType, for: .padding, edge: .maxY)
        setWidth(left, type: .absoluteValueType, for: .margin, edge: .minX)
    }
    required init?(coder: NSCoder) { nil }
    override func drawBackground(withFrame frame: NSRect, in view: NSView?, characterRange: NSRange, layoutManager: NSLayoutManager) {
        fill.setFill()
        let left = width(for: .margin, edge: .minX)
        NSBezierPath(roundedRect: NSRect(x: frame.minX + left, y: frame.minY, width: frame.width - left, height: frame.height), xRadius: 9, yRadius: 9).fill()
    }
}
/// A thin line on both sides of a few centered words.
private final class Rule: NSTextBlock {
    private let words: CGFloat, color: NSColor
    init(_ words: CGFloat, _ color: NSColor) { self.words = words; self.color = color; super.init(); setContentWidth(100, type: .percentageValueType) }
    required init?(coder: NSCoder) { nil }
    override func drawBackground(withFrame frame: NSRect, in view: NSView?, characterRange: NSRange, layoutManager: NSLayoutManager) {
        let side = (frame.width - words) / 2 - 10
        guard side > 8 else { return }
        color.setFill()
        for x in [frame.minX, frame.maxX - side] { NSRect(x: x, y: frame.midY.rounded(), width: side, height: 1).fill() }
    }
}

/// How each kind of thing looks.
enum ChatStyle {
    static let size: CGFloat = 13, small: CGFloat = 11.5
    typealias Text = NSMutableAttributedString
    /// Black in light and white in dark. `labelColor.withAlphaComponent` would keep whichever it was when it was made.
    static func tint(_ alpha: CGFloat) -> NSColor { NSColor(name: nil) { ($0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor.white : .black).withAlphaComponent(alpha) } }
    static let faint = tint(0.45)
    static func font(_ size: CGFloat = size, _ weight: NSFont.Weight = .regular) -> NSFont { .systemFont(ofSize: size, weight: weight) }
    static func paragraph(before: CGFloat = 0, after: CGFloat = 5, indent: CGFloat = 0, first: CGFloat? = nil, _ block: NSTextBlock? = nil, _ align: NSTextAlignment = .natural) -> NSMutableParagraphStyle {
        let p = NSMutableParagraphStyle()
        (p.paragraphSpacingBefore, p.paragraphSpacing, p.headIndent, p.firstLineHeadIndent, p.lineSpacing, p.alignment) = (before, after, indent, first ?? indent, 2, align)
        if let block { p.textBlocks = [block] }
        return p
    }
    static func text(_ s: String, _ font: NSFont, _ color: NSColor, _ p: NSParagraphStyle, _ more: [NSAttributedString.Key: Any] = [:]) -> Text {
        Text(string: s, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: p].merging(more) { $1 })
    }
    private static func icon(_ name: String, _ color: NSColor, _ size: CGFloat, _ p: NSParagraphStyle) -> Text {
        let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(.init(pointSize: size, weight: .semibold).applying(.init(paletteColors: [color])))
        let one = NSTextAttachment()
        one.image = image
        let real = image?.size ?? .zero
        // All as wide as each other, so the words after them line up.
        one.bounds = NSRect(x: 0, y: -1, width: real.width, height: real.height)
        let t = Text(attachment: one)
        t.append(NSAttributedString(string: "\t"))
        t.addAttributes([.paragraphStyle: p, .font: font(small)], range: NSRange(location: 0, length: t.length))
        return t
    }
    static func day(_ date: Date) -> String {
        if Calendar.current.isDateInToday(date) { return "Today" }
        if Calendar.current.isDateInYesterday(date) { return "Yesterday" }
        return date.formatted(.dateTime.weekday(.wide).month(.wide).day())
    }
    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    static func entry(_ e: ChatEntry, day: String?, line: String?, forgotten: Bool, open: Set<Int>) -> Text {
        let out = Text(), main: NSColor = forgotten ? .secondaryLabelColor : .labelColor
        if let day { out.append(text(day + "\n", font(small, .medium), faint, paragraph(before: 14, after: 10, nil, .center))) }
        if let line {
            let f = font(small, .medium), color: NSColor = line.contains("remembers") ? .systemOrange : faint
            out.append(gap(12))
            out.append(text(line + "\n", f, color, paragraph(after: 0, Rule((line as NSString).size(withAttributes: [.font: f]).width, line.contains("remembers") ? .systemOrange.withAlphaComponent(0.4) : tint(0.12)), .center)))
            out.append(gap(4))
        }
        if e.fresh { return out }
        let news = e.parts.first?.kind == .news
        let about = [news ? "From T3" : nil, time(e.date), e.typed ? "typed" : nil, e.unsure ? "may not have been you" : nil, e.you != nil ? e.saw.map { "looked at \($0)" } : nil].compactMap { $0 }.joined(separator: " · ")
        out.append(text(about + "\n", font(small), faint, paragraph(before: 12, after: 5)))
        if let you = e.you { out.append(his(you, main)) }
        for (i, part) in e.parts.enumerated() { out.append(one(part, "\(e.id)/\(i)", open.contains(i), main)) }
        return out
    }
    private static func his(_ words: String, _ color: NSColor) -> Text {
        let out = text(words.replacingOccurrences(of: "\n", with: "\u{2028}") + "\n", font(size, .medium), color, paragraph(after: 0, Box(tint(0.07))))
        out.append(gap(7))
        return out
    }
    private static func gap(_ height: CGFloat) -> Text {
        let p = NSMutableParagraphStyle()
        (p.minimumLineHeight, p.maximumLineHeight) = (height, height)
        return text("\n", font(1), .clear, p)
    }

    private static func one(_ part: ChatEntry.Part, _ key: String, _ open: Bool, _ color: NSColor) -> Text {
        let quiet = paragraph(after: 4, indent: 17, first: 0)
        quiet.tabStops = [NSTextTab(textAlignment: .left, location: 17)]
        switch part.kind {
        case .say: return Markdown.render(part.text, color)
        case .news:
            let out = Markdown.render(part.text, color)
            for option in part.options { out.append(text("•\t\(option)\n", font(), color, listed(0))) }
            if let url = part.link.flatMap(ThreadLink.address) { out.append(text("Open in T3 ↗\n", font(12, .medium), .linkColor, paragraph(after: 6), [.link: url])) }
            return out
        case .ask:
            let out = Markdown.render(part.text, color)
            for option in part.options { out.append(text("•\t\(option)\n", font(), .secondaryLabelColor, listed(0))) }
            return out
        case .did, .note:
            let shade: NSColor = part.failed ? .systemOrange : .secondaryLabelColor
            let out = icon(part.failed ? "exclamationmark.circle" : part.detail == nil ? (part.kind == .note ? "info.circle" : "circle.fill") : open ? "chevron.down" : "chevron.right", part.failed ? .systemOrange : faint, part.detail == nil && part.kind == .did ? 4 : 9, quiet)
            out.append(text(part.text + (part.now ? "…" : ""), font(12), shade, quiet))
            if part.detail != nil { out.addAttribute(.link, value: key, range: NSRange(location: 0, length: out.length)) }
            if let url = part.link.flatMap(ThreadLink.address) { out.append(text("  Open in T3 ↗", font(12, .medium), .linkColor, quiet, [.link: url])) }
            out.append(text("\n", font(12), shade, quiet))
            if open, let detail = part.detail { out.append(Markdown.code(detail, .secondaryLabelColor, left: 17)) }
            return out
        }
    }
    /// What he's saying and what Riff is answering, before it's a turn.
    static func now(_ now: [String: String]) -> Text {
        let out = Text()
        if let you = now["you"] { out.append(gap(12)); out.append(his(you, .secondaryLabelColor)) }
        if let riff = now["riff"] { out.append(Markdown.render(riff, .labelColor)) }
        if let doing = now["doing"], now["riff"] == nil { out.append(text(doing.trimmingCharacters(in: ["…"]) + "…\n", font(12), .secondaryLabelColor, paragraph(before: 2))) }
        return out
    }
    static func listed(_ level: Int) -> NSParagraphStyle {
        let left = CGFloat(level) * 16, p = paragraph(after: 3, indent: left + 16, first: left + 2)
        p.tabStops = [NSTextTab(textAlignment: .left, location: left + 16)]
        return p
    }
}

/// The everyday parts of Markdown: headings, lists, quotes, code, tables, bold, italics and links.
enum Markdown {
    static func render(_ source: String, _ color: NSColor) -> NSMutableAttributedString {
        let out = NSMutableAttributedString(), lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var i = 0, plain = [String]()
        func flush() {
            guard !plain.isEmpty else { return }
            out.append(inline(plain.joined(separator: "\u{2028}"), ChatStyle.font(), color, ChatStyle.paragraph(after: 7)))
            plain = []
        }
        while i < lines.count {
            let line = lines[i], bare = line.trimmingCharacters(in: .whitespaces)
            i += 1
            if bare.hasPrefix("```") {
                flush()
                var code = [String]()
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") { code.append(lines[i]); i += 1 }
                i += 1
                out.append(self.code(code.joined(separator: "\n"), color))
            } else if bare.hasPrefix("|"), i < lines.count, lines[i].contains("-"), lines[i].allSatisfy({ "|-: \t".contains($0) }) {
                flush()
                var rows = [cells(bare)]
                i += 1
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") { rows.append(cells(lines[i])); i += 1 }
                out.append(table(rows, color))
            } else if let heading = bare.wholeMatch(of: #/#{1,6}\s+(.+?)[\s#]*$/#) {
                flush()
                out.append(inline(String(heading.1), ChatStyle.font(ChatStyle.size + (bare.hasPrefix("## ") || bare.hasPrefix("# ") ? 1.5 : 0), .semibold), color, ChatStyle.paragraph(before: 6, after: 5)))
            } else if let item = line.wholeMatch(of: #/(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)/#), !bare.allSatisfy({ "-* ".contains($0) }) {
                flush()
                let number = item.2.first!.isNumber, level = min(4, item.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } / 2)
                var words = String(item.3)
                if words.hasPrefix("[ ] ") { words = "☐ " + words.dropFirst(4) } else if words.lowercased().hasPrefix("[x] ") { words = "☑ " + words.dropFirst(4) }
                // A line that's indented under it belongs to it.
                while i < lines.count, lines[i].first?.isWhitespace == true, !lines[i].trimmingCharacters(in: .whitespaces).isEmpty, lines[i].firstMatch(of: #/^\s*(?:[-*+•]|\d{1,3}[.)])\s|^\s*```/#) == nil { words += " " + lines[i].trimmingCharacters(in: .whitespaces); i += 1 }
                let style = ChatStyle.listed(level).mutableCopy() as! NSMutableParagraphStyle
                if number { style.headIndent += 4; style.tabStops = [NSTextTab(textAlignment: .left, location: style.headIndent)] }
                out.append(ChatStyle.text((number ? String(item.2) : level % 2 == 0 ? "•" : "◦") + "\t", ChatStyle.font().tabular, .secondaryLabelColor, style))
                out.append(inline(words, ChatStyle.font(), color, style))
            } else if bare.hasPrefix(">") {
                flush()
                out.append(inline(String(bare.drop { $0 == ">" || $0 == " " }), ChatStyle.font(), .secondaryLabelColor, ChatStyle.paragraph(indent: 14)))
            } else if bare.isEmpty || bare.count > 2 && bare.allSatisfy({ "-*_ ".contains($0) }) { flush() } else { plain.append(bare) }
        }
        flush()
        return out
    }
    static func code(_ source: String, _ color: NSColor, left: CGFloat = 0) -> NSMutableAttributedString {
        let style = ChatStyle.paragraph(after: 0, Box(ChatStyle.tint(0.05), 10, left: left)), out = ChatStyle.text(source.replacingOccurrences(of: "\n", with: "\u{2028}") + "\n", .monospacedSystemFont(ofSize: 11.5, weight: .regular), color, style)
        out.append(ChatStyle.text("\n", ChatStyle.font(5), .clear, ChatStyle.paragraph(after: 0)))
        return out
    }
    private static func cells(_ line: String) -> [String] {
        line.trimmingCharacters(in: CharacterSet(charactersIn: "| \t")).components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }
    private static func table(_ rows: [[String]], _ color: NSColor) -> NSMutableAttributedString {
        let made = NSTextTable(), out = NSMutableAttributedString(), columns = rows.map(\.count).max() ?? 1
        made.numberOfColumns = columns
        made.layoutAlgorithm = .automaticLayoutAlgorithm
        made.collapsesBorders = true
        for (r, row) in rows.enumerated() {
            for c in 0..<columns {
                let cell = NSTextTableBlock(table: made, startingRow: r, rowSpan: 1, startingColumn: c, columnSpan: 1)
                cell.setWidth(5, type: .absoluteValueType, for: .padding)
                cell.setWidth(1, type: .absoluteValueType, for: .border, edge: .maxY)
                cell.setBorderColor(ChatStyle.tint(0.15))
                out.append(inline(c < row.count ? row[c] : "", ChatStyle.font(12, r == 0 ? .semibold : .regular), color, ChatStyle.paragraph(after: 0, cell)))
            }
        }
        out.append(ChatStyle.text("\n", ChatStyle.font(6), .clear, ChatStyle.paragraph(after: 0)))
        return out
    }
    /// One paragraph, with its line end.
    private static func inline(_ source: String, _ font: NSFont, _ color: NSColor, _ style: NSParagraphStyle) -> NSMutableAttributedString {
        let out = NSMutableAttributedString()
        let parsed = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible))) ?? AttributedString(source)
        for run in parsed.runs {
            let kind = run.inlinePresentationIntent ?? []
            var face = font, more = [NSAttributedString.Key: Any]()
            if kind.contains(.code) { face = .monospacedSystemFont(ofSize: font.pointSize - 1, weight: .regular); more[.backgroundColor] = ChatStyle.tint(0.07) }
            if kind.contains(.stronglyEmphasized) { face = NSFontManager.shared.convert(face, toHaveTrait: .boldFontMask) }
            if kind.contains(.emphasized) { face = NSFontManager.shared.convert(face, toHaveTrait: .italicFontMask) }
            if kind.contains(.strikethrough) { more[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            var shade = color
            // Only a web page or a T3 thread. Anything else could open any app.
            if let url = run.link, let safe = ["http", "https"].contains(url.scheme?.lowercased()) ? url : ThreadLink.address(url.absoluteString) { more[.link] = safe; more[.toolTip] = url.absoluteString; shade = .linkColor }
            out.append(ChatStyle.text(String(parsed[run.range].characters), face, shade, style, more))
        }
        out.append(ChatStyle.text("\n", font, color, style))
        return out
    }
}
private extension NSFont { var tabular: NSFont { .monospacedDigitSystemFont(ofSize: pointSize, weight: .regular) } }
