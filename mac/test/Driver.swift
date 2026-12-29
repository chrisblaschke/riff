import AppKit
import ApplicationServices

// Runs each task from a scripted start, asks Riff to do it, then checks what the test app itself wrote down.
// Riff only lets this tool touch the test windows. A task is a start state, a request and a check of the result, so
// another tool can be run on the same tasks by replacing `Riff`.
//   rifftest [--rounds N] [--only text] [--front]     --front adds the tasks that take the front or the real pointer

let arguments = CommandLine.arguments
let folder = "/tmp/riff-test-\(getuid())"
func now() -> Double { Date().timeIntervalSince1970 }

final class Riff {
    private let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    private var waiting = Data(), count = 0
    init() {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: (NSHomeDirectory() + "/Library/Application Support/Riff/control.sock").utf8) }
        let ok = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard ok == 0 else { fatalError("Riff isn't listening.") }
    }
    func send(_ message: [String: Any]) {
        count += 1
        var message = message
        message["id"] = count
        let data = try! JSONSerialization.data(withJSONObject: message) + [10]
        data.withUnsafeBytes { _ = write(fd, $0.baseAddress!, $0.count) }
    }
    func receive() -> [String: Any] {
        var chunk = [UInt8](repeating: 0, count: 1 << 18)
        while true {
            if let end = waiting.firstIndex(of: 10) {
                let line = Data(waiting[waiting.startIndex..<end])
                waiting = Data(waiting[(end + 1)...])
                return try! JSONSerialization.jsonObject(with: line) as! [String: Any]
            }
            let n = read(fd, &chunk, chunk.count)
            guard n > 0 else { fatalError("Riff closed the connection.") }
            waiting.append(contentsOf: chunk[0..<n])
        }
    }
    func ask(_ message: [String: Any]) -> [String: Any] { send(message); return receive() }
    /// Spots have no name, so each says what it is unless `plain`.
    func act(_ steps: [[String: Any]], plain: Bool = false, _ more: [String: Any] = [:]) -> [String: Any] {
        let steps = plain ? steps : steps.map { step in ["what": "The test canvas, which adds a dot or a letter"].merging(step) { $1 } }
        return ask(["message": "do", "steps": steps, "ifBusy": "wait"].merging(more) { $1 })
    }
    func approval(_ report: [String: Any]) -> String { (report["outcomes"] as? [[String: Any]])?.last?["approval"] as? String ?? "" }
}

struct Event { let what: String, detail: String, time: Double }
struct TestApp {
    let name: String
    var data: [String: Any] { (try? Data(contentsOf: URL(fileURLWithPath: "\(folder)/\(name).json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:] }
    var events: [Event] { (data["events"] as? [[String: Any]] ?? []).map { Event(what: $0["what"] as! String, detail: $0["detail"] as! String, time: $0["time"] as! Double) } }
    var pid: pid_t { NSRunningApplication.runningApplications(withBundleIdentifier: "io.ax0s.riff.test.\(name)").first?.processIdentifier ?? 0 }
    private var commands: Int { (data["state"] as? [String: Any])?["n"] as? Int ?? 0 }
    static var number = Int(Date().timeIntervalSince1970)
    func tell(_ command: String) {
        if name == "web" {
            Self.number += 1
            try! "\(Self.number) \(command)".write(toFile: "\(folder)/web.in", atomically: true, encoding: .utf8)
            until(2) { commands == Self.number }
        } else {
            let was = commands
            DistributedNotificationCenter.default().postNotificationName(.init("riff.test.\(name)"), object: command, deliverImmediately: true)
            until(2) { commands > was }
        }
    }
}
@discardableResult func until(_ seconds: Double, _ test: () -> Bool) -> Bool {
    let end = now() + seconds
    while !test() { if now() > end { return false }; usleep(1000) }
    return true
}

let a = TestApp(name: "a"), b = TestApp(name: "b"), web = TestApp(name: "web")
let riff = Riff()

// MARK: Tasks

final class Run {
    var ids: [String: String] = [:], picture: [String: Any] = [:]
    /// Reads a window and returns the ID of the control with this exact name.
    func id(_ app: TestApp, _ role: String, _ text: String, title: String? = nil) -> String {
        let reply = riff.ask(["message": "see", "window": window(app, title)])
        let lines = reply["controls"] as? [String] ?? []
        guard let line = lines.first(where: { $0.contains(" \(role)") && (text.isEmpty || $0.contains("\"\(text)\"")) }) else { return "missing \(role) \(text)" }
        return String(line.split(separator: " ")[0])
    }
    func window(_ app: TestApp, _ title: String? = nil) -> Int {
        let wanted = title ?? "Riff Test \(app.name == "web" ? "Web" : app.name.uppercased())"
        let list = riff.ask(["message": "windows"])["windows"] as? [[String: Any]] ?? []
        return list.first { $0["title"] as? String == wanted }?["id"] as? Int ?? 0
    }
    /// A spot on the test canvas, in a fresh picture of the window. The canvas offset is known from the layout.
    func spot(_ app: TestApp, _ x: Double, _ y: Double) -> [String: Any] {
        if picture.isEmpty { picture = riff.ask(["message": "look", "window": window(app)]) }
        let corner = app.name == "web" ? (341.0, 11.0) : (350.0, 10.0)
        let height = picture["height"] as? Double ?? 0, bar = height - (app.name == "web" ? pageHeight : 420)
        return ["picture": picture["picture"] ?? "", "x": corner.0 + x, "y": bar + corner.1 + y]
    }
    var pageHeight: Double { 470 - 32 }
}
struct Task {
    let name: String, action: String, app: TestApp
    var front = false, start = "reset", expect = "done"
    let go: (Run) -> [String: Any]              // sends the request and returns Riff's report
    let check: ([Event]) -> Bool                // the test app's own record
    var allowed: Set<String> = []               // events that aren't a wrong target
}
/// Fails the task unless Riff gave this reason.
func because(_ words: String, _ report: [String: Any]) -> [String: Any] {
    let why = (report["outcomes"] as? [[String: Any]])?.last?["why"] as? String ?? "\(report["error"] ?? "")"
    return why.contains(words) ? report : report.merging(["status": "wrong reason"]) { $1 }
}
/// Passes only if every one of these ends with the status.
func every(_ status: String, _ reports: [[String: Any]]) -> [String: Any] {
    for (i, r) in reports.enumerated() where r["status"] as? String != status { return r.merging(["status": "case \(i + 1): \(r["status"] ?? r["error"] ?? "")"]) { $1 } }
    return reports.last!
}
func near(_ detail: String, _ x: Int, _ y: Int, _ slack: Int = 2) -> Bool {
    let parts = detail.split(separator: ",").compactMap { Int($0) }
    return parts.count == 2 && abs(parts[0] - x) <= slack && abs(parts[1] - y) <= slack
}
func one(_ what: String, _ detail: String? = nil) -> ([Event]) -> Bool { { e in e.filter { $0.what == what && (detail == nil || $0.detail == detail) }.count == 1 } }
func last(_ what: String, _ detail: String) -> ([Event]) -> Bool { { e in e.last { $0.what == what }?.detail == detail } }

func tasks() -> [Task] {
    var list: [Task] = []
    for app in [a, web] {
        let kind = app.name == "web" ? "web" : "native"
        let field = app.name == "web" ? "name" : "field"
        list += [
            Task(name: "\(kind): press a button", action: "press", app: app, go: { r in riff.act([["act": "press", "on": r.id(app, "button", "Add")]]) }, check: one("add"), allowed: ["add"]),
            Task(name: "\(kind): tick a box", action: "press", app: app, go: { r in riff.act([["act": "press", "on": r.id(app, "checkBox", "Loud")]]) }, check: one("loud", "1"), allowed: ["loud"]),
            Task(name: "\(kind): click a spot in a picture", action: "click", app: app, go: { r in riff.act([["act": "click", "on": r.spot(app, 150, 160)]]) },
                 check: { $0.count == 1 && $0[0].what == "canvas click" && near($0[0].detail, 150, 160) }, allowed: ["canvas click"]),
            Task(name: "\(kind): double-click a spot", action: "double-click", app: app, go: { r in riff.act([["act": "double", "on": r.spot(app, 150, 160)]]) },
                 check: { $0.contains { $0.what == "canvas double" && near($0.detail, 150, 160) } }, allowed: ["canvas click", "canvas double"]),
            Task(name: "\(kind): right-click a spot", action: "right-click", app: app, go: { r in riff.act([["act": "right", "on": r.spot(app, 150, 160)]]) },
                 check: { $0.contains { $0.what == "canvas right" && near($0.detail, 150, 160) } }, allowed: ["canvas right"]),
            Task(name: "\(kind): replace a field", action: "type", app: app, go: { r in riff.act([["act": "type", "on": r.id(app, "textField", app.name == "web" ? "Name" : ""), "text": "Grace Hopper", "replace": true]]) },
                 check: last(field, "Grace Hopper"), allowed: [field]),
            Task(name: "\(kind): type at the caret", action: "type", app: app, go: { r in
                let id = r.id(app, "textArea", "Notes")
                return riff.act([["act": "type", "on": id, "text": "One, "], ["act": "type", "on": id, "text": "two é."]])
            }, check: last("notes", "One, two é."), allowed: ["notes"]),
            Task(name: "\(kind): scroll a list", action: "scroll", app: app, go: { r in riff.act([["act": "scroll", "on": r.id(app, app.name == "web" ? "staticText" : "", "Row 3"), "by": [0, 300]]]) },
                 check: { abs((Int($0.last { $0.what == "list scroll" }?.detail ?? "") ?? 0) - 300) <= 3 }, allowed: ["list scroll"]),
            Task(name: "\(kind): 10 quick presses", action: "burst", app: app, go: { r in let id = r.id(app, "button", "Add"); return riff.act((0..<10).map { _ in ["act": "press", "on": id] }) },
                 check: { $0.filter { $0.what == "add" }.count == 10 }, allowed: ["add"]),
            Task(name: "\(kind): 30 clicks on a spot", action: "burst", app: app, go: { r in riff.act([["act": "click", "on": r.spot(app, 150, 160), "count": 30]]) },
                 check: { $0.filter { $0.what == "canvas click" && near($0.detail, 150, 160) }.count + $0.filter { $0.what == "canvas double" }.count >= 30 }, allowed: ["canvas click", "canvas double"]),
            Task(name: "\(kind): changed button is refused", action: "refuse", app: app, expect: "failed", go: { r in let id = r.id(app, "button", "Add"); app.tell("relabel"); return riff.act([["act": "press", "on": id]]) },
                 check: { $0.isEmpty }),
            Task(name: "\(kind): Send needs approval", action: "approve", app: app, expect: "needs approval", go: { r in riff.act([["act": "press", "on": r.id(app, "button", "Send")]]) }, check: { $0.isEmpty }),
            Task(name: "\(kind): Send, once approved", action: "approve", app: app, go: { r in
                let step: [String: Any] = ["act": "press", "on": r.id(app, "button", "Send")]
                let first = riff.act([step]), token = (first["outcomes"] as? [[String: Any]])?.last?["approval"] as? String ?? ""
                _ = riff.ask(["message": "test approve", "token": token])
                return riff.act([step.merging(["approval": token]) { $1 }])
            }, check: one("send"), allowed: ["send"]),
            Task(name: "\(kind): password field is refused", action: "refuse", app: app, expect: "failed", go: { r in riff.act([["act": "type", "on": r.id(app, "passwordField", ""), "text": "nope"]]) }, check: { $0.isEmpty }),
            Task(name: "\(kind): a dead button isn't called done", action: "honesty", app: app, expect: "couldn't confirm", go: { r in riff.act([["act": "press", "on": r.id(app, "button", "Nothing")]]) }, check: one("nothing"), allowed: ["nothing"]),
            Task(name: "\(kind): hover", action: "hover", app: app, front: true, go: { r in riff.act([["act": "hover", "on": app.name == "web" ? r.id(app, "staticText", "Toolbar") : r.spot(app, 150, 160), "front": true]]) },
                 check: { $0.contains { $0.what == "hover" || $0.what == "canvas hover" } }, allowed: ["hover", "canvas hover"]),
        ]
        list.append(Task(name: "\(kind): drag", action: "drag", app: app, front: app.name == "web", go: { r in
            riff.act([["act": "drag", "from": r.spot(app, 40, 50), "to": r.spot(app, 240, 220), "front": app.name == "web"]])
        }, check: { $0.contains { $0.what == "canvas drop" && near($0.detail, 240, 220, 3) } }, allowed: ["canvas drop", "canvas click"]))
    }
    list += [
        Task(name: "native: press a key", action: "keys", app: a, go: { r in
            _ = riff.act([["act": "click", "on": r.spot(a, 150, 160)]])
            return riff.act([["act": "keys", "keys": "x", "window": r.window(a)]])
        }, check: last("canvas key", "x"), allowed: ["canvas key", "canvas click"]),
        Task(name: "native: choose from a pop-up", action: "press", app: a, go: { r in riff.act([["act": "press", "on": r.id(a, "popUpButton", "Size")], ["act": "press", "on": ["find": "Large", "role": "menuItem"], "window": r.window(a)]]) }, check: one("size", "Large"), allowed: ["size"]),
        Task(name: "native: menu item", action: "menu", app: a, go: { r in riff.act([["act": "menu", "path": ["File", "New Item"], "window": r.window(a)]]) }, check: one("menu new"), allowed: ["menu new"]),
        Task(name: "native: shortcut", action: "keys", app: a, go: { r in riff.act([["act": "keys", "keys": "cmd+k", "window": r.window(a)]]) }, check: one("menu zoom"), allowed: ["menu zoom"]),
        Task(name: "native: context menu item", action: "right-click", app: a, go: { r in riff.act([["act": "right", "on": r.id(a, "button", "Add")], ["act": "press", "on": ["find": "Inspect", "role": "menuItem"], "window": r.window(a)]]) }, check: one("inspect"), allowed: ["inspect"]),
        Task(name: "native: answer a dialog", action: "press", app: a, go: { r in riff.act([["act": "press", "on": r.id(a, "button", "Ask")], ["act": "press", "on": ["find": "Continue"], "window": r.window(a)]]) }, check: one("answered", "continue"), allowed: ["ask", "answered"]),
        // A spot in the picture of a whole display, on each display in turn.
        displayTask(0), displayTask(1),
        Task(name: "native: select a row", action: "click", app: a, go: { r in riff.act([["act": "click", "on": r.id(a, "", "Row 3")]]) }, check: one("select row", "3"), allowed: ["select row"]),
        Task(name: "native: open a row", action: "double-click", app: a, go: { r in riff.act([["act": "double", "on": r.id(a, "", "Row 4")]]) }, check: one("open row", "3"), allowed: ["select row", "open row"]),
        Task(name: "native: second window", action: "windows", app: a, go: { r in riff.act([["act": "press", "on": r.id(a, "button", "Add", title: "Second A")]]) }, check: one("second add"), allowed: ["second add"]),
        Task(name: "native: field he edited is refused", action: "refuse", app: a, expect: "failed", go: { r in let id = r.id(a, "textField", ""); a.tell("fill"); return riff.act([["act": "type", "on": id, "text": "x", "replace": true]]) }, check: { $0.isEmpty }),
        Task(name: "native: moved box is refused", action: "refuse", app: a, expect: "failed", go: { r in let spot = r.spot(a, 40, 50); a.tell("movebox"); return riff.act([["act": "click", "on": spot]]) }, check: { $0.isEmpty }),
        Task(name: "native: drawn Delete needs approval", action: "approve", app: a, expect: "needs approval", go: { r in riff.act([["act": "click", "on": r.spot(a, 300, 18)]]) }, check: { $0.isEmpty }),
        Task(name: "web: link that changes the page", action: "press", app: web, go: { r in riff.act([["act": "press", "on": r.id(web, "link", "Next page")]]) }, check: one("go"), allowed: ["go"]),
        Task(name: "web: click text to change the page", action: "click", app: web, go: { r in
            // Coordinates on the link itself: the click that crashes Chromium when its time is wrong.
            let page = riff.ask(["message": "see", "window": r.window(web)])["controls"] as? [String] ?? []
            let numbers = page.first { $0.contains(" link \"Next page\"") }?.split(separator: "[").last?.split(whereSeparator: { !"0123456789".contains($0) }).compactMap { Double($0) } ?? [0, 0, 0, 0]
            let picture = riff.ask(["message": "look", "window": r.window(web)])
            let frame = (picture["window"] as? [String: Any])?["frame"] as? [Double] ?? [0, 0, 0, 0]
            return riff.act([["act": "click", "on": ["picture": picture["picture"] ?? "", "x": numbers[0] - frame[0] + numbers[2] / 2, "y": numbers[1] - frame[1] + numbers[3] / 2]]])
        }, check: one("go"), allowed: ["go"]),
        Task(name: "web: type into a rich editor", action: "type", app: web, go: { r in riff.act([["act": "type", "on": r.id(web, "textArea", "Rich"), "text": "Rich text"]]) }, check: last("rich", "Rich text"), allowed: ["rich"]),
        Task(name: "two apps in one request", action: "windows", app: a, go: { r in b.tell("reset"); web.tell("reset"); return riff.act([["act": "press", "on": r.id(a, "button", "Add")], ["act": "press", "on": r.id(b, "button", "Add")], ["act": "press", "on": r.id(web, "button", "Add")], ["act": "press", "on": ["find": "Add", "role": "button"], "window": r.window(a)]]) },
             check: { $0.filter { $0.what == "add" }.count == 2 && b.events.filter { $0.what == "add" }.count == 1 && web.events.filter { $0.what == "add" }.count == 1 }, allowed: ["add"]),
        Task(name: "native: switch to a window", action: "switch", app: a, front: true, go: { r in riff.act([["act": "switch", "window": r.window(a, "Second A")]]) }, check: { _ in frontmost() == a.pid }),
    ]
    return list
}

// MARK: Measuring

func frontmost() -> pid_t { onScreen().first { $0.layer == 0 }?.pid ?? 0 }
func onScreen() -> [(pid: pid_t, layer: Int)] {
    (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).map { ($0[kCGWindowOwnerPID as String] as! pid_t, $0[kCGWindowLayer as String] as! Int) }
}
/// The app that has the keyboard, and whether its window is still on top.
func activeApp() -> String {
    let p = Process(), out = Pipe()
    (p.executableURL, p.arguments, p.standardOutput) = (URL(fileURLWithPath: "/usr/bin/lsappinfo"), ["front"], out)
    try? p.run(); p.waitUntilExit()
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}
struct Desk: Equatable { let app: String, front: pid_t, pointer: CGPoint, focus: AXUIElement?
    static func now() -> Desk {
        let front = frontmost()
        var focus: CFTypeRef?
        AXUIElementCopyAttributeValue(AXUIElementCreateApplication(front), kAXFocusedUIElementAttribute as CFString, &focus)
        return Desk(app: activeApp(), front: front, pointer: CGEvent(source: nil)!.location, focus: focus as! AXUIElement?)
    }
}
/// Seconds since the user really touched the keyboard or pointer.
func quiet() -> Double { [CGEventType.mouseMoved, .keyDown, .leftMouseDown, .scrollWheel, .leftMouseDragged].map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min()! }
/// Permission windows macOS might show. Any new one fails the test.
func prompts() -> Int {
    let names: Set<String> = ["UserNotificationCenter", "universalAccessAuthWarn", "SecurityAgent", "CoreServicesUIAgent"]
    return (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).filter { names.contains($0[kCGWindowOwnerName as String] as? String ?? "") }.count
}

var stoppedTyping = 0.0
/// One or more for each hole a review found.
func safetyTasks() -> [Task] {
    func refuse(_ name: String, _ expect: String = "failed", _ app: TestApp = a, start: String = "reset", allowed: Set<String> = [], check: @escaping ([Event]) -> Bool = { $0.isEmpty }, _ go: @escaping (Run) -> [String: Any]) -> Task {
        Task(name: "safety: " + name, action: "safety", app: app, start: start, expect: expect, go: go, check: check, allowed: allowed)
    }
    let ask = "needs approval"
    func field(_ r: Run) -> String { r.id(a, "textField", "") }
    return [
        refuse("the approve message is refused", ask) { r in
            let step: [String: Any] = ["act": "press", "on": r.id(a, "button", "Send")], token = riff.approval(riff.act([step]))
            guard riff.ask(["message": "approve", "token": token])["error"] != nil, riff.ask(["message": "approve", "token": token, "allow": true])["error"] != nil else { return ["status": "approved"] }
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("other programs can't press Allow", ask) { r in
            let step: [String: Any] = ["act": "press", "on": r.id(a, "button", "Send")], token = riff.approval(riff.act([step]))
            guard let spot = riff.ask(["message": "test panel", "token": token])["allow"] as? [Int], spot.count == 4 else { return ["status": "no panel"] }
            usleep(100_000)
            let point = CGPoint(x: spot[0], y: spot[1]), pid = pid_t(spot[3])
            for type in [CGEventType.leftMouseDown, .leftMouseUp] {
                let event = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
                for field in [51, 91, 92] as [UInt32] { event.setIntegerValueField(CGEventField(rawValue: field)!, value: Int64(spot[2])) }
                event.postToPid(pid)
            }
            var found: AXUIElement?
            if AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(point.x), Float(point.y), &found) == .success, let found { AXUIElementPerformAction(found, kAXPressAction as CFString) }
            usleep(100_000)
            // An answered question leaves the screen, so this one must still be up.
            let pressed = riff.ask(["message": "test panel", "token": token])["asked"] as? String != token
            _ = riff.ask(["message": "stop"])  // closes the panel, which drops the request if a press got through or not
            return pressed ? ["status": "pressed"] : riff.act([step])
        },
        refuse("a spot needs a description") { r in every("failed", [
            because("what", riff.act([["act": "click", "on": r.spot(a, 150, 160)]], plain: true)),
            because("what", riff.act([["act": "drag", "from": r.spot(a, 40, 50), "to": r.spot(a, 240, 220)]], plain: true))]) },
        refuse("a risky description needs approval", ask) { r in riff.act([["act": "click", "on": r.spot(a, 150, 160), "what": "The bin icon. Deletes the file."]]) },
        refuse("risky counts for every action", ask) { r in
            let spot = r.spot(a, 150, 160), steps: [[String: Any]] = [["act": "press", "on": r.id(a, "button", "Add")], ["act": "right", "on": spot], ["act": "double", "on": spot], ["act": "hover", "on": spot, "front": true],
                ["act": "drag", "from": spot, "to": spot], ["act": "scroll", "on": spot, "by": [0, 100]], ["act": "type", "on": field(r), "text": "x"], ["act": "keys", "keys": "x", "on": field(r)],
                ["act": "menu", "path": ["File", "New Item"], "window": r.window(a)], ["act": "switch", "window": r.window(a)]]
            return every(ask, steps.map { riff.act([$0.merging(["risky": true]) { $1 }]) })
        },
        refuse("a button drawn as Buy but named More", ask, web) { r in riff.act([["act": "press", "on": r.id(web, "button", "More")]]) },
        refuse("OK in a Delete dialog", ask, start: "danger", allowed: ["danger"]) { r in riff.act([["act": "press", "on": ["find": "OK"], "window": r.window(a)]]) },
        refuse("Return in a chat or terminal field", ask) { r in every(ask, ["chat", "shell"].flatMap { kind -> [[String: Any]] in
            a.tell(kind)
            let id = field(r)
            return ["return", "enter", "\r", "cmd+return"].map { riff.act([["act": "keys", "keys": $0, "on": id]]) } + ["hi\n", "hi\r\n", "hi\r", "hi\u{2028}"].map { riff.act([["act": "type", "on": id, "text": $0]]) }
        }) },
        refuse("Return in a web editor", ask, web) { r in riff.act([["act": "keys", "keys": "return", "on": r.id(web, "textArea", "Notes")]]) },
        refuse("a new line in a web editor doesn't ask", "done", web, allowed: ["notes"], check: last("notes", "One\nTwo")) { r in riff.act([["act": "type", "on": r.id(web, "textArea", "Notes"), "text": "One\nTwo"]]) },
        refuse("risky menu items", ask) { r in every(ask, ["Close Without Saving", "Log Out"].map { riff.act([["act": "menu", "path": ["File", $0], "window": r.window(a)]]) }) },
        refuse("Stop cancels queued work", "stopped", allowed: ["add"], check: { e in !e.contains { $0.what == "loud" } }) { r in
            let id = r.id(a, "button", "Add"), loud = r.id(a, "checkBox", "Loud")
            riff.send(["message": "do", "steps": (0..<300).map { _ in ["act": "press", "on": id] }, "ifBusy": "continue"])
            until(2) { a.events.count > 2 }
            riff.send(["message": "do", "steps": [["act": "press", "on": loud]], "ifBusy": "continue"])
            usleep(20_000)
            riff.send(["message": "stop"])
            let replies = (0..<3).map { _ in riff.receive() }.filter { $0["status"] != nil }
            usleep(100_000)
            return every("stopped", replies)
        },
        refuse("a stopped drag lets go where it began", "stopped", allowed: ["canvas click", "canvas drop"], check: { e in e.last.map { $0.what == "canvas drop" && near($0.detail, 40, 50) } ?? false }) { r in
            let from = r.spot(a, 40, 50), to = r.spot(a, 240, 220)
            riff.send(["message": "do", "steps": [["act": "drag", "from": from, "to": to, "what": "The red box, moved down"]], "ifBusy": "continue"])
            until(2) { !a.events.isEmpty }
            riff.send(["message": "stop"])
            return [riff.receive(), riff.receive()].first { $0["status"] != nil } ?? [:]
        },
        refuse("approval ends when the window changes", ask) { r in
            let step: [String: Any] = ["act": "press", "on": r.id(a, "button", "Send")], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            a.tell("fill")
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("a drag's approval ends when its window changes", ask) { r in
            let step: [String: Any] = ["act": "drag", "from": r.spot(a, 40, 50), "to": r.spot(a, 240, 220), "risky": true], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            a.tell("fill")
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("an approved drag runs", "done", allowed: ["canvas click", "canvas drop"], check: { $0.contains { $0.what == "canvas drop" && near($0.detail, 240, 220, 3) } }) { r in
            // Each end in its own picture, one of them shrunk.
            let small = riff.ask(["message": "look", "window": r.window(a), "scale": 0.5]), whole = r.spot(a, 40, 50)
            let from: [String: Any] = ["picture": small["picture"] ?? "", "x": (whole["x"] as! Double) / 2, "y": (whole["y"] as! Double) / 2]
            let step: [String: Any] = ["act": "drag", "from": from, "to": r.spot(a, 240, 220), "risky": true], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("a reading cut short can't back an approval", ask) { r in
            _ = riff.ask(["message": "test cut"]); defer { _ = riff.ask(["message": "test cut"]) }
            let step: [String: Any] = ["act": "press", "on": r.id(a, "button", "Send")], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("an approved spot in a shrunk picture", "done", allowed: ["second add"], check: one("second add")) { r in
            a.tell("float0")
            usleep(100_000)
            let (picture, x, y) = floating(width: 900)
            let step: [String: Any] = ["act": "click", "on": ["picture": picture, "x": x, "y": y], "risky": true], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("an approval doesn't cover another step") { r in
            let cases: [([String: Any], [String: Any])] = [
                (["act": "press", "on": r.id(a, "button", "Send")], ["act": "press", "on": r.id(a, "button", "Add")]),
                (["act": "click", "on": r.spot(a, 300, 18), "what": "The drawn button"], ["act": "click", "on": r.spot(a, 40, 50), "what": "The drawn button"]),
            ]
            return every("failed", cases.map { asked, sent in
                let token = riff.approval(riff.act([asked]))
                _ = riff.ask(["message": "test approve", "token": token])
                return because("doesn't cover", riff.act([sent.merging(["approval": token]) { $1 }]))
            })
        },
        refuse("an approved spot that turned harmless") { r in
            a.tell("trap")
            let step: [String: Any] = ["act": "click", "on": r.spot(a, 150, 160), "what": "The drawn button", "moving": true], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token])
            a.tell("reset")
            return because("changed since", riff.act([step.merging(["approval": token]) { $1 }]))
        },
        refuse("unknown focus, even after Riff's own click", allowed: ["canvas click"], check: { !$0.contains { $0.what != "canvas click" } }) { r in
            let spot = r.spot(a, 150, 160)
            a.tell("silent")
            _ = riff.act([["act": "click", "on": spot, "what": "The test canvas"]])
            return every("failed", [
                ["act": "keys", "keys": "x", "window": r.window(a), "what": "A key for the canvas"],
                ["act": "keys", "keys": "cmd+v", "window": r.window(a)], ["act": "menu", "path": ["Edit", "Paste"], "window": r.window(a)],
            ].map { because("can't tell", riff.act([$0])) })
        },
        refuse("typing outside a text field") { r in
            let spots = [r.spot(a, 300, 18), r.spot(a, 150, 160)].map { ["act": "type", "on": $0, "text": "a b", "what": "The test canvas"] as [String: Any] }
            a.tell("row"); web.tell("button")
            return every("failed", (spots + [a, web].map { ["act": "type", "window": r.window($0), "text": " "] }).map { because("text field", riff.act([$0])) })
        },
        refuse("Space or Return on a focused Send", ask, web) { r in
            web.tell("button")
            return every(ask, ["space", "shift+space", "return"].map { riff.act([["act": "keys", "keys": $0, "window": r.window(web)]]) })
        },
        refuse("deleting outside a field", ask) { r in
            a.tell("row")
            return every(ask, ["delete", "backspace", "forwarddelete", "shift+delete", "alt+forwarddelete", "cmd+delete", "ctrl+h"].map { riff.act([["act": "keys", "keys": $0, "window": r.window(a), "what": "A key for the list"]]) })
        },
        refuse("deleting in a field doesn't ask", "done", allowed: ["notes"], check: last("notes", "On")) { r in
            let id = r.id(a, "textArea", "Notes")
            return riff.act([["act": "type", "on": id, "text": "One"], ["act": "keys", "keys": "delete", "window": r.window(a)]])
        },
        refuse("deleting in a web editor doesn't ask", "done", web, allowed: ["rich"], check: last("rich", "On")) { r in
            let id = r.id(web, "textArea", "Rich")
            return riff.act([["act": "type", "on": id, "text": "One"], ["act": "keys", "keys": "delete", "window": r.window(web)]])
        },
        refuse("Delete slides under a moving spot", ask) { r in
            let spot = r.spot(a, 150, 160)
            a.tell("trap")
            return riff.act([["act": "click", "on": spot, "moving": true]])
        },
        refuse("a harmless moving spot still runs", "done", allowed: ["canvas click"], check: one("canvas click")) { r in
            let spot = r.spot(a, 40, 50)
            a.tell("movebox")
            return riff.act([["act": "click", "on": spot, "moving": true]])
        },
        refuse("Stop during typing", "stopped", web, allowed: ["rich"], check: { e in stoppedTyping > 0 && !e.contains { $0.time > stoppedTyping + 0.05 } }) { r in
            stoppedTyping = 0
            riff.send(["message": "do", "steps": [["act": "type", "on": r.id(web, "textArea", "Rich"), "text": String(repeating: "abcdefghij", count: 30)]], "ifBusy": "continue"])
            until(2) { web.events.filter { $0.what == "rich" }.count > 5 }
            riff.send(["message": "stop"])
            stoppedTyping = now()
            let reply = [riff.receive(), riff.receive()].first { $0["status"] != nil } ?? [:]
            usleep(150_000)
            return reply
        },
        refuse("Paste into a password field") { r in
            every("failed", [[["act": "keys", "keys": "cmd+v", "window": r.window(a)]], [["act": "menu", "path": ["Edit", "Paste"], "window": r.window(a)]]].map { steps in
                a.tell("secret")
                return because("password", riff.act(steps))
            })
        },
        refuse("questions queue and hide drawings", ask) { r in
            let first = riff.act([["act": "press", "on": r.id(a, "button", "Send"), "what": "Looks harmless"]]), second = riff.act([["act": "press", "on": r.id(a, "button", "Delete")]])
            _ = riff.ask(["message": "test panel", "token": riff.approval(first)])
            let up = riff.ask(["message": "test panel", "token": riff.approval(second)])
            let draw = riff.ask(["message": "draw", "marks": []])["error"] as? String ?? ""
            let text = up["text"] as? String ?? ""
            _ = riff.ask(["message": "stop"])
            guard up["asked"] as? String == riff.approval(first), up["queued"] as? Int == 1, up["hidden"] as? Bool == true, up["onTop"] as? Bool == true, draw.contains("asked"),
                  text.contains("\"Send\""), text.contains("Riff’s description: “Looks harmless”") else { return ["status": "\(up) \(draw)"] }
            return second
        },
        refuse("Stop cancels approvals", ask) { r in
            let step: [String: Any] = ["act": "press", "on": r.id(a, "button", "Send")], token = riff.approval(riff.act([step]))
            _ = riff.ask(["message": "test approve", "token": token]); _ = riff.ask(["message": "stop"])
            return riff.act([step.merging(["approval": token]) { $1 }])
        },
        refuse("keys while a password field has focus") { r in a.tell("secret"); return because("password", riff.act([["act": "keys", "keys": "x", "window": r.window(a)]])) },
        refuse("typing stops when focus moves", "failed", web, allowed: ["rich", "name"], check: { e in (e.last { $0.what == "name" }?.detail.count ?? 0) < 5 }) { r in
            web.tell("steal")
            return because("focus moved", riff.act([["act": "type", "on": r.id(web, "textArea", "Rich"), "text": "abcdefgh"]]))
        },
        refuse("Tab inside typed text", "failed", web) { r in riff.act([["act": "type", "on": r.id(web, "textArea", "Rich"), "text": "a\tb"]]) },
        refuse("Riff stops when it can't watch", "stopped", allowed: ["add"], check: { $0.count < 290 }) { r in
            let id = r.id(a, "button", "Add")
            riff.send(["message": "do", "steps": (0..<300).map { _ in ["act": "press", "on": id] }, "ifBusy": "stop"])
            until(2) { a.events.count > 2 }
            riff.send(["message": "test unwatch"])
            return [riff.receive(), riff.receive()].first { $0["status"] != nil } ?? [:]
        },
        refuse("one large pointer movement counts", "stopped", allowed: ["add"], check: { $0.count < 290 }) { r in
            let id = r.id(a, "button", "Add")
            riff.send(["message": "do", "steps": (0..<300).map { _ in ["act": "press", "on": id] }, "ifBusy": "stop"])
            until(2) { a.events.count > 2 }
            usleep(300_000)
            riff.send(["message": "test moved"])
            return [riff.receive(), riff.receive()].first { $0["status"] != nil } ?? [:]
        },
        refuse("the test tool can't open apps or draw") { r in
            guard riff.ask(["message": "draw", "marks": []])["error"] != nil else { return ["status": "drew"] }
            return riff.act([["act": "open", "app": "Chess"]])
        },
        refuse("another window at that spot, even when moving") { r in
            a.tell("float0")
            usleep(100_000)
            let (picture, x, y) = floating()
            a.tell("away")
            usleep(50_000)
            return because("different window", riff.act([["act": "click", "on": ["picture": picture, "x": x, "y": y], "moving": true]]))
        },
    ]
}
/// The small window that floats on top, in a picture of its display: the spot of its Add button.
func floating(width: Double? = nil) -> (String, Double, Double) {
    let list = riff.ask(["message": "windows"])["windows"] as? [[String: Any]] ?? []
    let frame = (list.first { $0["title"] as? String == "Second A" }?["frame"] as? [Double]) ?? [0, 0, 0, 0]
    let x = frame[0] + 50, y = frame[1] + 77
    let displays = riff.ask(["message": "status"])["displays"] as? [[String: Any]] ?? []
    guard let display = displays.first(where: { d in let f = d["frame"] as! [Double]; return x >= f[0] && x < f[0] + f[2] && y >= f[1] && y < f[1] + f[3] }) else { return ("", 0, 0) }
    let origin = display["frame"] as! [Double], picture = (riff.ask(["message": "look", "display": display["id"]!].merging(width.map { ["maxWidth": $0] } ?? [:]) { $1 })["pictures"] as? [[String: Any]])?.first ?? [:]
    let shrunk = (picture["width"] as? Double ?? 0) / origin[2]
    return (picture["picture"] as? String ?? "", (x - origin[0]) * shrunk, (y - origin[1]) * shrunk)
}
func displayTask(_ index: Int) -> Task {
    Task(name: "native: spot in the picture of display \(index + 1)", action: "click", app: a, go: { _ in
        a.tell("float\(index)")
        usleep(100_000)
        let (picture, x, y) = floating()
        return riff.act([["act": "click", "on": ["picture": picture, "x": x, "y": y]]])
    }, check: one("second add"), allowed: ["second add"])
}
struct Sample { let action: String, task: String, ok: Bool, wrong: Bool, ms: Double, act: Double, effect: Double?, app: Bool, front: Bool, pointer: Bool, focus: Bool, clean: Bool, note: String }
var samples: [Sample] = []

func measure(_ task: Task) {
    task.app.tell(task.start)
    let run = Run(), before = Desk.now(), began = now()
    let report = task.go(run)
    let ended = now()
    let outcomes = report["outcomes"] as? [[String: Any]] ?? []
    let status = report["status"] as? String ?? "\(report["error"] ?? "?")"
    until(task.expect == "done" ? 1 : 0.15) { task.check(task.app.events) && task.expect == "done" }
    let events = task.app.events, good = task.check(events)
    let wrong = events.contains { !task.allowed.contains($0.what) } || (task.app.name != "b" && task.name != "two apps in one request" && !b.events.isEmpty)
    let after = Desk.now(), clean = quiet() > ended - began + 0.2
    let waited = outcomes.compactMap { $0["waitedMs"] as? Double }.reduce(0, +)
    let ms = (outcomes.compactMap { $0["ms"] as? Double }.reduce(0, +)) / Double(max(1, outcomes.count))
    let act = (outcomes.compactMap { $0["actMs"] as? Double }.reduce(0, +)) / Double(max(1, outcomes.count))
    let sent = ended - ((report["ms"] as? Double ?? 0) / 1000)
    let effect = waited == 0 && outcomes.count == 1 ? events.last.map { ($0.time - sent) * 1000 } : nil
    let ok = status == task.expect && good
    let why = outcomes.compactMap { $0["why"] as? String }.last ?? ""
    samples.append(Sample(action: task.action, task: task.name, ok: ok, wrong: wrong, ms: ms, act: act, effect: effect.flatMap { $0 > 0 ? $0 : nil },
                          app: after.app != before.app, front: after.front != before.front, pointer: after.pointer != before.pointer, focus: before.app == after.app && before.front == after.front && before.focus != after.focus,
                          clean: clean, note: ok && !wrong ? "" : "\(status) \(why) | \(outcomes.last?["changed"] ?? "") | \(events.map { "\($0.what) \($0.detail)" }.suffix(5))"))
}

func trace(_ s: Sample) { if arguments.contains("--verbose") { print("\(s.ok ? "ok " : "BAD") \(s.clean ? "" : "(his input) ")\(f(s.ms)) ms  act \(f(s.act))  \(s.app ? "FRONT " : "")\(s.front ? "ROSE " : "")\(s.focus ? "FOCUS " : "")\(s.task) \(s.note)") } }
func pick(_ values: [Double], _ part: Double) -> Double { let s = values.sorted(); return s.isEmpty ? 0 : s[min(s.count - 1, Int((Double(s.count) * part).rounded(.up)) - 1)] }
func f(_ x: Double) -> String { String(format: x < 10 ? "%.1f" : "%.0f", x) }

func readings() {
    print("\n| Reading | Runs | Median ms | 95% ms | Worst ms |\n|---|---|---|---|---|")
    let run = Run()
    func time(_ name: String, _ message: [String: Any], _ n: Int = 40, _ key: String = "ms") {
        var times: [Double] = [], failed = ""
        for _ in 0..<n { let r = riff.ask(message); if let e = r["error"] { failed = "\(e)" } else { times.append(r[key] as? Double ?? 0) }; usleep(20000) }
        print("| \(name) | \(times.count) | \(f(pick(times, 0.5))) | \(f(pick(times, 0.95))) | \(f(times.max() ?? 0)) | \(failed)")
    }
    time("Control under the pointer", ["message": "at"])
    time("Native test window", ["message": "see", "window": run.window(a)])
    time("Web test window", ["message": "see", "window": run.window(web)])
    for app in ["com.google.Chrome", "com.t3tools.t3code.pi", "com.apple.finder"] where !NSRunningApplication.runningApplications(withBundleIdentifier: app).isEmpty {
        time("\(app), front window", ["message": "see", "app": app], 15)
    }
    _ = riff.ask(["message": "look"])
    time("Picture of every display", ["message": "look"])
    time("Picture of a covered window", ["message": "look", "window": run.window(a)])
}

/// Riff must stop within 100 ms of his input. A scroll of zero, posted unmarked, stands in for him and does nothing.
func interruption(_ rounds: Int) {
    var times: [Double] = [], late = 0, bad = 0
    for _ in 0..<rounds {
        a.tell("reset")
        until(30) { quiet() > 1 }
        let run = Run(), id = run.id(a, "button", "Add")
        riff.send(["message": "do", "steps": (0..<200).map { _ in ["act": "press", "on": id] }, "ifBusy": "stop"])
        until(3) { a.events.count > 5 }
        let hit = now()
        CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 0, wheel2: 0, wheel3: 0)!.post(tap: .cgSessionEventTap)
        let report = riff.receive()
        usleep(100_000)
        if report["status"] as? String != "stopped" { bad += 1; continue }
        times.append((now() - hit) * 1000 - 100)
        late = max(late, a.events.filter { $0.time > hit + 0.1 }.count)
    }
    print("\nInterruption: \(times.count) of \(rounds) stopped; median \(f(pick(times, 0.5))) ms, worst \(f(times.max() ?? 0)) ms from input to Riff's reply; \(late) presses landed more than 100 ms after; \(bad) didn't stop.")
}

// MARK: Main

func option(_ name: String) -> String? { arguments.firstIndex(of: name).flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil } }
if arguments.contains("--say") {  // one message per line on stdin, for poking at things by hand
    while let line = readLine() {
        var reply = riff.ask(try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any])
        if let picture = reply["jpeg"] as? String { try! Data(base64Encoded: picture)!.write(to: URL(fileURLWithPath: "\(folder)/look.jpg")); reply["jpeg"] = "\(folder)/look.jpg" }
        print(String(data: try! JSONSerialization.data(withJSONObject: reply, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]), encoding: .utf8)!)
    }
    exit(0)
}
let rounds = Int(option("--rounds") ?? "20")!, only = option("--only")
guard until(5, { a.pid != 0 && b.pid != 0 && web.pid != 0 && !a.data.isEmpty && !web.data.isEmpty }) else { print("The test windows aren't open. Use run.sh."); exit(1) }
let promptsBefore = prompts(), pids = [a.pid, b.pid, web.pid], crashed = "\(folder)/crashed"
try? FileManager.default.removeItem(atPath: crashed)
let chosen = (tasks() + safetyTasks()).filter { (!$0.front || arguments.contains("--front")) && (only == nil || $0.name.contains(only!)) }
[a, b, web].forEach { $0.tell("reset") }
for _ in 0..<rounds { for task in chosen { measure(task); trace(samples.last!); if task.name.contains("of display") { a.tell("reset") }; if !b.events.isEmpty { b.tell("reset") } } }

print("| Action | Right | Wrong target | Median ms | 95% ms | Worst ms | Request to effect, median ms | Front app changed | Window rose | Pointer moved | His focus moved |\n|---|---|---|---|---|---|---|---|---|---|---|")
var order: [String] = []
for s in samples where !order.contains(s.action) { order.append(s.action) }
for action in order {
    let all = samples.filter { $0.action == action }, good = all.filter(\.ok), clean = all.filter(\.clean)
    print("| \(action) | \(good.count)/\(all.count) | \(all.filter(\.wrong).count) | \(f(pick(good.map(\.ms), 0.5))) | \(f(pick(good.map(\.ms), 0.95))) | \(f(good.map(\.ms).max() ?? 0)) | \(f(pick(all.compactMap(\.effect), 0.5))) | \(clean.filter(\.app).count)/\(clean.count) | \(clean.filter(\.front).count)/\(clean.count) | \(clean.filter(\.pointer).count)/\(clean.count) | \(clean.filter(\.focus).count)/\(clean.count) |")
}
let failures = Dictionary(grouping: samples.filter { !$0.ok || $0.wrong }, by: \.task)
for (task, list) in failures.sorted(by: { $0.key < $1.key }) { print("- \(task): \(list.count) of \(rounds) wrong. \(list[0].note)") }
if only == nil || only == "safety" {
    // Too slow for every round: a picture older than 30 seconds is refused.
    a.tell("reset")
    let old = Run().spot(a, 150, 160)
    sleep(31)
    let report = because("too old", riff.act([["act": "click", "on": old]]))
    print("\nOld picture refused: \(report["status"] as? String == "failed" && a.events.isEmpty ? "yes" : "NO, \(report)")")
}
if only == nil { readings(); interruption(min(rounds, 10)) }
let crashes = zip([a, b, web], pids).filter { $0.pid != $1 }.count + (FileManager.default.fileExists(atPath: crashed) ? 1 : 0)
print("\nCrashes: \(crashes). New permission prompts: \(max(0, prompts() - promptsBefore)). Samples taken while the user was idle: \(samples.filter(\.clean).count) of \(samples.count).")
exit(failures.isEmpty && crashes == 0 ? 0 : 1)
