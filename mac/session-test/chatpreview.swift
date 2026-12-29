// Draws the bar and the chat with an invented conversation into pictures, without showing a window or taking the keyboard:
//   swiftc -swift-version 5 -target arm64-apple-macosx26.0 Sources/{Checks,Permissions,Window}.swift Sources/*/*.swift session-test/chatpreview.swift -parse-as-library -o /tmp/chat && /tmp/chat /tmp
import AppKit
import SwiftUI

let agentLabel = "", agentPlist = ""
func relaunch() {}

@main @MainActor enum Preview {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let out = CommandLine.arguments.dropFirst().first ?? "/tmp"
        for dark in [false, true] {
            let look = NSAppearance(named: dark ? .darkAqua : .aqua)!, name = dark ? "dark" : "light"
            let bar = Bar(), chat = Chat(bar: bar), view = ChatView(state: chat.state, bar: bar.state, chat: chat)
            chat.state.connected = true
            shoot(view, 480, 560, look, "\(out)/chat-loading-\(name).png")
            chat.take(["type": "chat", "all": true, "turns": [], "more": false, "now": [:]])
            shoot(view, 480, 560, look, "\(out)/chat-empty-\(name).png")
            chat.take(["type": "chat", "all": true, "turns": turns(), "more": false, "remembers": at(-90), "now": ["you": "And put the draft in my notes", "riff": "Sure, I’m writing it"]])
            chat.log.unfold("d/0")
            shoot(view, 480, 1500, look, "\(out)/chat-\(name).png")
            shoot(view, 480, 560, look, "\(out)/chat-end-\(name).png")
            // Smaller, and with a question under it, in the same window.
            let small = Chat(bar: bar)
            small.state.connected = true
            small.take(["type": "chat", "all": true, "turns": turns(), "more": false, "remembers": at(-90), "now": [:]])
            shoot(ChatView(state: small.state, bar: bar.state, chat: small), 480, 560, look, "\(out)/chat-small-\(name).png", then: (360, 420)) {
                bar.state.question = .init(id: 1, text: "Which Harbor file do you mean?", options: ["Harbor menu, spring", "Harbor menu, final"], thread: nil)
            }
            bar.state.question = nil; bar.state.line = "The spring menu is ready, and I moved the two seasonal dishes to the top as you asked."
            shoot(BarView(state: bar.state, bar: bar), 400, 60, look, "\(out)/bar-\(name).png")
            bar.state.chat = true
            shoot(BarView(state: bar.state, bar: bar), 400, 40, look, "\(out)/bar-open-\(name).png")
        }
        long()
        panel()
    }
    /// The real panel, all but invisible for a second: where it opens, and that it leaves his keyboard and Riff's clicks alone.
    static func panel() {
        UserDefaults.standard.removeObject(forKey: "chat")
        func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what) }
        func rest(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }
        let front = frontApp()?.processIdentifier, bar = Bar(), chat = Chat(bar: bar)
        bar.prepare(); chat.prepare()
        chat.take(["type": "chat", "all": true, "turns": turns(), "more": false, "remembers": at(-90), "now": [:]])
        let window = NSApp.windows.first { $0.level == .floating }!
        window.alphaValue = 0.01
        let start = now(); chat.show(); print("opened in", Int((now() - start) * 1000), "ms")
        rest(0.3)
        check(window.isVisible && !window.isKeyWindow && !NSApp.isActive && frontApp()?.processIdentifier == front, "open, and his app still has the keyboard")
        check(abs(window.frame.maxY - (bar.spot.minY - 6)) < 1 && abs(window.frame.midX - bar.spot.midX) < 1, "right under the bar")
        let middle = CGPoint(x: window.frame.midX, y: CGDisplayBounds(CGMainDisplayID()).height - window.frame.midY)
        check(chat.covers(middle) && Window.top(at: middle)?.id != CGWindowID(window.windowNumber), "Riff sees the app under it")
        Aside.step(from: middle); check(window.ignoresMouseEvents, "steps aside for Riff's click"); rest(0.7); check(!window.ignoresMouseEvents, "and is his to click again")
        func find(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(find) }
        let views = find(window.contentView!)
        check(views.contains { ($0 as? NSTextField)?.isEditable == true && $0.needsPanelToBecomeKey }, "a click in the box takes the keyboard")
        let before = window.frame, corner = window.contentView!
        check(corner.hitTest(NSPoint(x: before.width - 3, y: 3)) === corner && corner.hitTest(NSPoint(x: 100, y: 200)) !== corner, "corner resizes, middle doesn't")
        func mouse(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) -> NSEvent { NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: y), modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)! }
        corner.mouseDown(with: mouse(.leftMouseDown, before.width - 3, 3)); corner.mouseDragged(with: mouse(.leftMouseDragged, before.width - 103, 53)); corner.mouseUp(with: mouse(.leftMouseUp, before.width - 103, 53))
        check(window.frame.width == before.width - 100 && window.frame.height == before.height - 50 && window.frame.maxY == before.maxY, "resized, top left stays")
        let kept = window.frame; chat.hide(); check(!window.isVisible && !bar.state.chat, "closed"); chat.show(); check(window.frame == kept, "comes back as he left it")
        chat.log.text.setSelectedRange(NSRange(location: 0, length: 60)); check(chat.log.text.selectedRange().length == 60, "text can be selected")
        chat.hide(); UserDefaults.standard.removeObject(forKey: "chat")
    }
    static func at(_ minutes: Double) -> Double { (Date().timeIntervalSince1970 + minutes * 60) * 1000 }
    static func turns() -> [[String: Any]] {
        func did(_ text: String, _ detail: String? = nil, failed: Bool = false) -> [String: Any] { ["kind": "did", "text": text, "failed": failed].merging(detail.map { ["detail": $0] } ?? [:]) { $1 } }
        return [
            ["id": "a", "at": at(-60 * 30), "you": "Open the harbor menu", "saw": "Finder", "parts": [did("Opened Preview, clicked Harbor menu", "1. Opened Preview (done)")]],
            ["id": "b", "at": at(-60 * 29), "parts": [["kind": "note", "text": "I can’t reach ChatGPT. Try again in a minute.", "failed": true]]],
            ["id": "c", "at": at(-88), "you": "What’s different between these two menus, and which one did we send to the printer?", "saw": "Preview", "parts": [
                ["kind": "say", "text": "The **final** one went to the printer on Tuesday. It differs in three ways:\n\n1. *Smoked trout* moved to starters\n2. The lunch set is `$24`, up from `$21`\n3. Two dishes are gone:\n   - Leek tart\n   - Pear salad, which has a much longer description than the others and so runs over the line\n\n## Next\nThe proof is at [the print shop](https://example.com/proof). To check it yourself:\n```\nopen ~/Menus/harbor-final.pdf\n```\n| Dish | Was | Now |\n|---|---|---|\n| Trout | $14 | $16 |\n| Lunch set | $21 | $24 |"]]],
            ["id": "d", "at": at(-60), "you": "Change the lunch price on the page to 24", "saw": "Google Chrome, harbor.example", "parts": [did("Changed the page: Lunch set price", "text .price $24\n\nChanged: Lunch set price"), did("Clicking Publish didn’t work", "Publish needs your click.", failed: true), ["kind": "say", "text": "The price is changed. Publishing needs your click."]]],
            ["id": "e", "at": at(-41), "typed": true, "you": "Have someone check the allergens on every dish", "saw": "Preview", "parts": [did("Gave it to T3", "Started.")]],
            ["id": "f", "at": at(-12), "parts": [["kind": "news", "text": "All 31 dishes are checked, and two need a label.\n\n- **Trout**: contains mustard\n- **Pear salad**: contains walnuts", "link": "t3-thread://v2/env/thread"]]],
            ["id": "g", "at": at(-3), "you": "Which Harbor file is the newest", "unsure": true, "saw": "Finder", "parts": [["kind": "ask", "text": "Which one do you mean?", "options": ["Harbor menu, spring", "Harbor menu, final"]]]],
        ]
    }
    /// A very long history: how long it takes to show, to add to, and that what he reads stays put.
    static func long() {
        let log = ChatLog(), window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 500), styleMask: .borderless, backing: .buffered, defer: true)
        window.contentView = log
        func page(_ from: Int, _ count: Int) -> [[String: Any]] { (from..<from + count).map { ["id": "\($0)", "at": at(Double($0 - 5000)), "you": "Request \($0)", "parts": [["kind": "say", "text": String(repeating: "A sentence with **some** words. ", count: 12)], ["kind": "did", "text": "Clicked Save", "detail": "Done"]]] } }
        func time(_ what: String, _ f: () -> Void) { let t = now(); f(); print(what, Int((now() - t) * 1000), "ms") }
        time("first 40") { log.take(["all": true, "turns": page(3000, 40), "more": true, "remembers": at(-2000)]) }
        print("at the end:", abs(log.contentView.bounds.maxY - log.text.frame.height) < 1)
        for start in stride(from: 2960, through: 0, by: -40) where start > 2960 - 40 * 49 { log.take(["older": true, "turns": page(start, 40), "more": true, "remembers": at(-2000)]) }
        print("turns:", log.entries.count)
        log.contentView.scroll(to: NSPoint(x: 0, y: 3000))
        func top() -> (Int, CGFloat) { let g = log.text.layoutManager!.glyphIndex(for: NSPoint(x: 20, y: log.contentView.bounds.minY - 10), in: log.text.textContainer!); let r = log.text.layoutManager!.lineFragmentRect(forGlyphAt: g, effectiveRange: nil); let s = log.text.string as NSString; let c = log.text.layoutManager!.characterIndexForGlyph(at: g); return (s.length - c, r.minY - log.contentView.bounds.minY) }
        let before = top()
        time("40 more above 2,000") { log.take(["older": true, "turns": page(1000, 40), "more": true, "remembers": at(-2000)]) }
        print("stayed put:", top().0 == before.0 && abs(top().1 - before.1) < 1, before, top())
        time("one more below") { log.take(["turns": page(3040, 1), "remembers": at(-2000)]) }
        print("still there:", abs(top().1 - before.1) < 1)
    }
    static func shoot(_ view: some View, _ width: CGFloat, _ height: CGFloat, _ look: NSAppearance, _ path: String, then: (CGFloat, CGFloat)? = nil, _ change: () -> Void = {}) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width + 40, height: height + 40), styleMask: .borderless, backing: .buffered, defer: true)
        window.appearance = look
        let back = NSView(frame: NSRect(x: 0, y: 0, width: width + 40, height: height + 40)), host = NSHostingView(rootView: view)
        back.wantsLayer = true
        host.sizingOptions = []
        host.frame = NSRect(x: 20, y: 20, width: width, height: height)
        back.addSubview(host)
        window.contentView = back
        for _ in 0..<4 { back.layoutSubtreeIfNeeded(); RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        if let then {
            change()
            host.frame = NSRect(x: 20, y: height + 20 - then.1, width: then.0, height: then.1)
            for _ in 0..<4 { back.layoutSubtreeIfNeeded(); RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        }
        look.performAsCurrentDrawingAppearance { back.layer!.backgroundColor = NSColor.underPageBackgroundColor.cgColor }
        guard let image = back.bitmapImageRepForCachingDisplay(in: back.bounds) else { return }
        back.cacheDisplay(in: back.bounds, to: image)
        try? image.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
