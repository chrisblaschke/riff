import AppKit
import Carbon
import Vision

/// Decides which steps need the user's approval, and which Riff never does. `Hands.authorize` applies it to every step.
enum Safety {
    private static let verbs = """
    send|submit|post|publish|tweet|buy|purchase|pay|check\\ ?out|subscribe|donate|transfer|withdraw|deploy|push|
    delete|erase|remove|destroy|wipe|reset|revert|discard|uninstall|unsubscribe|deactivate|revoke|allow|grant|authorize|trust|install|approve
    """
    private static let phrases = #"""
    reply\ all|place\ (an\ )?order|order\ now|book\ now|don['’]t\ save|(close|quit)\ without\ saving|empty\ (the\ )?(trash|bin)|(move|send)\ to\ (the\ )?(trash|bin)|
    clear\ (all|history|data|browsing)|close\ account|cancel\ (order|subscription|plan|membership)|(change|update|set|new)\ (password|passcode)|two\ factor|
    (log|sign)\ out|shut\ down|restart|make\ public|(merge|squash\ and\ merge|confirm\ merge)(\ pull\ request|\ branch)?$|run\ workflow
    """#
    private static func make(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .allowCommentsAndWhitespace]) }
    private static let label = make("\\b(\(verbs)|\(phrases))\\b|^\\s*(replace|replace\\ all|overwrite|call|leave|block|merge|eject)\\s*$")
    /// Astra writes sentences, so count "sends" and "deleted" too.
    private static let sentence = make("\\b((\(verbs))(s|es|d|ed|ing|ting|ment)?|sent|paid|bought|\(phrases)|overwrit\\w*|password|passcode|permanently|payment|order(s|ing)?)\\b")
    private static let vague = make("^\\W*(ok|okay|yes|continue|confirm|proceed|done|go|go\\ ahead|i\\ understand|i\\ agree|agree|accept|apply|save|finish|next)\\W*$")

    private static let secureApps: Set<String> = ["com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.Passwords", "com.1password.1password",
                                                  "com.bitwarden.desktop", "com.agilebits.onepassword7", "com.apple.DiskUtility"]
    private static let terminals = ["com.apple.terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "org.alacritty", "com.github.wez.wezterm", "dev.warp", "co.zeit.hyper", "com.apple.scripteditor2"]
    private static let chats = ["com.apple.mobilesms", "com.tinyspeck.slackmacgap", "com.hnc.discord", "net.whatsapp", "desktop.whatsapp", "org.telegram", "ru.keepcoder.telegram",
                                "com.microsoft.teams", "org.whispersystems.signal", "com.facebook.archon", "com.openai.chat", "com.anthropic.claude", "com.t3tools", "us.zoom"]
    private static let mails = ["com.apple.mail", "com.microsoft.outlook", "com.readdle.smartemail", "com.superhuman", "it.bloop.airmail", "com.mimestream"]
    private static let sites = make("\\b(gmail|outlook|proton\\ mail|slack|discord|messenger|whatsapp|telegram|teams|google\\ chat|chatgpt|claude|gemini|t3\\ code|messages|inbox)\\b")
    private static let chatField = make("\\b(message|reply|comment|chat|ask|prompt|tweet|post|thread)\\b|^to:?$")
    private static let commandField = make("\\b(terminal|shell|console|command\\ line)\\b")
    private static let searchField = make("\\b(search|address|url|find|filter|go\\ to|look\\ up)\\b")
    /// macOS's own permission and password windows. Only the user answers these.
    private static let prompts: Set<String> = ["SecurityAgent", "coreautha", "universalAccessAuthWarn", "UserNotificationCenter", "loginwindow", "CoreServicesUIAgent", "LocalAuthenticationRemoteService"]

    static func refusal(pid: pid_t) -> String? {
        if pid == getpid() { return "Riff doesn't operate its own window." }
        let app = NSRunningApplication(processIdentifier: pid)
        let name = app?.executableURL?.lastPathComponent ?? app?.localizedName ?? ""
        return prompts.contains(name) ? "This is a macOS security prompt. Only you can answer it." : nil
    }

    /// Undoes tricks and code spellings: "deleteAll", "delete_all" and letters from other alphabets that look the same.
    private static func plain(_ text: String) -> String {
        text.precomposedStringWithCompatibilityMapping
            .replacingOccurrences(of: "\\p{Cf}", with: "", options: .regularExpression)
            .replacingOccurrences(of: "(\\p{Ll})(\\p{Lu})", with: "$1 $2", options: .regularExpression)
            .replacingOccurrences(of: "[_\\-./\\s]+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }
    /// For showing him text from an app or from Astra: one line, with nothing invisible that could reorder it.
    static func clean(_ text: String) -> String {
        text.replacingOccurrences(of: "[\\p{C}\\p{Zl}\\p{Zp}]+", with: " ", options: .regularExpression)
    }
    private static func find(_ pattern: NSRegularExpression, _ text: String) -> String? {
        let text = plain(text)
        return pattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)).flatMap { Range($0.range, in: text) }.map { String(text[$0]).trimmingCharacters(in: .whitespaces) }
    }

    /// Why a control with this name needs approval, or nil.
    static func risk(label text: String) -> String? { find(label, text).map { "it says \"\($0)\"" } }
    // ---- Asking less
    /// He can choose to be asked only before what nobody can take back: publishing, buying, deleting for good, and a message to someone he doesn't often write to.
    static var few: Bool { UserDefaults.standard.string(forKey: "asks") == "few" }
    /// Who he often writes to, as Messages names them. Only on this Mac, and only he fills it in.
    private static var regulars: Set<String> { Set((UserDefaults.standard.stringArray(forKey: "regulars") ?? []).map { $0.lowercased() }) }
    private static let final = make(#"""
        \b(delet(e|es|ed|ing)|eras(e|es|ed|ing)|destroy(s|ed|ing)?|wip(e|es|ed|ing)|discard(s|ed|ing)?|permanently|overwrit\w*|don['’]t\ save|without\ saving|(empty|empties|emptying)\ (the\ )?(trash|bin)|
        clear\ (all|history|data|browsing)|close\ (your\ |the\ |my\ )?account|
        buy(s|ing)?|bought|purchas(e|es|ed|ing)|pay(s|ing)?|payment|check\ ?out|subscrib(e|es|ing)|donat(e|es|ing)|withdraw|transfer\ (money|funds)|place\ (an\ |the\ |your\ )?order|order\ now|book\ now|
        publish(es|ed|ing)?|tweet(s|ed|ing)?|post(s|ed|ing)?|deploy(s|ed|ing)?|make\ public|go(es)?\ live|push\ (it\ )?(live|to\ prod\w*))\b
        """#)
    private static let sending = make("\\b(send(s|ing)?|submit(s|ting)?|repl(y|ies)|invit(e|es|ing))\\b")
    private static let destructive = make(#"\b(rm|rmdir|unlink|shred|truncate|mkfs\w*|dd|srm)\ |\ delete\b|git\ clean|reset\ +hard|(force|\ f)\b.*\bpush|push\b.*\ (force|f)\b|drop\ (table|database|schema)|delete\ from|erase|publish|deploy|\bprod\b"#)
    private static let agents = ["com.openai.chat", "com.anthropic.claude", "com.t3tools"], agentSites: Set<String> = ["chatgpt.com", "claude.ai", "gemini.google.com"]
    /// What the button Return presses is about to do for good.
    static func finalDefault(names: [String], dialog: String?) -> String? {
        (names + [dialog].compactMap { $0 }).lazy.compactMap { find(final, $0) ?? find(sending, $0) }.first.map { "the button Return presses is about \"\($0)\"" }
    }

    /// The same question when he wants to be asked less. `names` are on the thing itself, `what` is Riff's description, `reason` is about the action, and `command` is what a terminal would run.
    static func finalRisk(pid: pid_t, host: String?, title: String, names: [String], named: Bool, button: Bool, dialog: String?, what: String, reason: String?, marked: Bool, command: String?) -> String? {
        // A long name is a row or a title, unless it's a button.
        if let word = (names.filter { button || $0.count <= 40 } + [dialog].compactMap { $0 }).lazy.compactMap({ find(final, $0) }).first { return "it says \"\(word)\"" }
        if let reason, reason.hasPrefix("the button Return") { return reason }
        // His own agents: a message there reaches nobody else, whatever it's about. Only an icon goes by Riff's description.
        let shell = isTerminal(pid) || reason == "it runs a command" // or one inside a page or his agents' app
        if !shell, listed(pid, agents) || host.map(agentSites.contains) == true { return !named && reason == nil ? find(final, what).map { "Riff's description says \"\($0)\"" } : nil }
        if let word = find(final, what) { return "Riff's description says \"\(word)\"" }
        if shell {
            guard let command else { return nil }
            return command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Riff can't read the command it runs" : find(destructive, " " + command).map { "the command has \"\($0)\"" }
        }
        if bundle(pid) == "com.apple.MobileSMS", isRegular(title) { return nil }
        if marked { return "Riff marked it as risky" }
        if let reason, reason.contains("send") || reason.contains("undo") { return reason }
        if let word = (names + [dialog].compactMap { $0 }).lazy.compactMap({ find(sending, $0) }).first { return "it says \"\(word)\"" }
        return !named && clickRisk(what) != nil ? find(sending, what).map { "Riff's description says \"\($0)\"" } : nil
    }
    /// Everyone in the conversation, so a group with a stranger in it still asks.
    private static func isRegular(_ title: String) -> Bool {
        let people = clean(title).components(separatedBy: CharacterSet(charactersIn: ",&")).map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
        return !people.isEmpty && people.allSatisfy(regulars.contains)
    }

    // Only in a click description, not a control label, dialog, or key action. Ignore
    // a read-only disclaimer, not the rest of the sentence ("delete … without sending anything").
    static func clickRisk(_ text: String) -> String? {
        risk(sentence: text.replacingOccurrences(of: #"(?i)\bwithout\s+sending\s+(?:anything|a\s+message)\b"#, with: " ", options: .regularExpression))
    }
    /// The same for a description Astra wrote.
    static func risk(sentence text: String) -> String? { find(sentence, text).map { "Riff's description says \"\($0)\"" } }
    /// A name such as "OK", which means whatever the dialog around it says.
    static func isVague(_ text: String) -> Bool { find(vague, text) != nil }
    /// Finding the way around System Settings, and its pages that have nothing to do with security, privacy, accounts or sharing.
    static func isOrdinary(_ pid: pid_t, _ page: String, _ facts: Facts?) -> Bool {
        guard bundle(pid) == "com.apple.systempreferences" else { return false }
        if let facts, [kAXRowRole, kAXCellRole, kAXStaticTextRole, "AXSearchField"].contains(facts.role) || facts.subrole == kAXSearchFieldSubrole { return true }
        return pages.contains(page.lowercased())
    }
    private static let pages: Set<String> = ["appearance", "battery", "control center", "desktop & dock", "displays", "focus", "keyboard", "menu bar", "mouse", "notifications", "screen saver", "sound", "trackpad", "wallpaper"]
    static func isSecure(_ pid: pid_t) -> Bool { bundle(pid).map(secureApps.contains) ?? false }

    private static func listed(_ pid: pid_t, _ list: [String]) -> Bool { let id = bundle(pid)?.lowercased() ?? ""; return list.contains(where: id.hasPrefix) }
    static func isTerminal(_ pid: pid_t, field: String = "") -> Bool { listed(pid, terminals) || find(commandField, field) != nil }

    /// Why Return here may run or send something, or nil. `sure` is false when it's only possible, as in any web editor.
    static func submits(pid: pid_t, web: Bool, title: String, field: String, facts: Facts?, held: CGEventFlags = []) -> (why: String, sure: Bool)? {
        if isTerminal(pid, field: field) { return ("it runs a command", true) }
        if !held.isDisjoint(with: [.maskCommand, .maskControl]) { return ("it can send something", true) }
        if facts?.role == "AXSearchField" || facts?.subrole == kAXSearchFieldSubrole || find(searchField, field) != nil { return nil }
        let area = facts?.role == kAXTextAreaRole
        if listed(pid, chats) || (web && find(sites, title) != nil) || find(chatField, field) != nil { return ("it can send the message", true) }
        if listed(pid, mails) { return area && !web ? nil : ("it can send the message", true) }
        guard web, facts?.text == true else { return nil }
        return area ? ("it may send what's typed", false) : ("it can submit the form", true)
    }

    /// The first reading loads a model, so do one early.
    static func warmUp(_ picture: Picture) { _ = words(in: picture, around: picture.origin) }

    static func bundle(_ pid: pid_t) -> String? { NSRunningApplication(processIdentifier: pid)?.bundleIdentifier }
    static func name(_ pid: pid_t) -> String { NSRunningApplication(processIdentifier: pid)?.localizedName ?? "the app" }

    /// Reads the words in a picture around a spot, or inside a control's frame.
    static func words(in picture: Picture, around point: CGPoint, inside frame: CGRect? = nil) -> String {
        let s = picture.scale, near = CGRect(x: point.x - 60, y: point.y - 16, width: 120, height: 32)
        let wanted = frame.map { $0.width < 400 && $0.height < 80 ? $0 : near } ?? near
        let area = CGRect(x: (wanted.minX - picture.origin.x) * s, y: (wanted.minY - picture.origin.y) * s, width: wanted.width * s, height: wanted.height * s)
            .integral.intersection(CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
        guard area.width > 8, area.height > 8, let image = picture.image?.cropping(to: area) else { return "" }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    }
}

/// What the user was looking at when he was asked: the window, its document, everything in it that says something, and
/// what's selected. An approval only holds while all of it stays the same.
struct Scene {
    let window: CGWindowID, title: String, lines: [String], picture: Picture?
    let complete: Bool        // false when the reading was cut short, which can't back an approval

    #if RIFF_TEST
    static var cutShort = false
    #else
    static let cutShort = false
    #endif

    static func line(_ facts: Facts, _ text: String) -> String? {
        // Clocks and "2 min ago" change by themselves.
        if facts.role == kAXStaticTextRole, text.range(of: #"^(\d{1,2}:\d{2}(:\d{2})?( ?[AaPp][Mm])?|just now|now|\d+ ?(s|sec|m|min|h|hr|hours?|minutes?|seconds?)( ago)?)$"#, options: .regularExpression) != nil { return nil }
        return "\(facts.role)|\(text)|\(facts.value)|\(facts.selected)"
    }
    static func same(_ a: [Scene], _ b: [Scene]) -> Bool { a.count == b.count && zip(a, b).allSatisfy { $0.matches($1) } }
    func matches(_ other: Scene) -> Bool {
        guard complete, other.complete, window == other.window, title == other.title, lines == other.lines, (picture == nil) == (other.picture == nil) else { return false }
        guard let picture, let old = other.picture else { return true }
        func middle(_ p: Picture) -> CGPoint { CGPoint(x: p.origin.x + CGFloat(p.width) / p.scale / 2, y: p.origin.y + CGFloat(p.height) / p.scale / 2) }
        let reach = CGFloat(max(old.width, old.height)) / old.scale / 2
        return picture.width == old.width && picture.height == old.height && (picture.difference(from: old, at: middle(picture), theirs: middle(old), radius: reach) ?? 1) < 0.01
    }
}

/// Steps waiting for the user. An approval covers one exact step in one exact scene, once, for two minutes. Only his own
/// click in Riff's panel grants one.
final class Approvals: @unchecked Sendable {
    static let shared = Approvals()
    /// Where a picture position was on screen when he was asked, and how it looked. The picture Astra pointed into may
    /// have been shrunk, so its positions are never worked out again in another picture.
    struct Spot { let look: Picture, at: CGPoint }
    struct Request { let token: String
        let what: String     // what Riff read, for the panel
        let note: String     // what Astra said about it, shown apart
        let step: String, pid: pid_t, scenes: [Scene], spots: [String: Spot]
        var expires: TimeInterval, granted = false
    }
    private let lock = NSLock()
    private var requests: [String: Request] = [:]

    func ask(_ what: String, note: String, step: String, pid: pid_t, scenes: [Scene], spots: [String: Spot]) -> String {
        lock.lock()
        defer { lock.unlock() }
        requests = requests.filter { $0.value.expires > now() }
        if let old = requests.values.first(where: { $0.step == step && !$0.granted && $0.note == note && Scene.same($0.scenes, scenes) }) { return old.token }
        let token = "ok-" + UUID().uuidString.prefix(8).lowercased()
        requests[token] = Request(token: token, what: what, note: note, step: step, pid: pid, scenes: scenes, spots: spots, expires: now() + 120)
        return token
    }
    func find(_ token: String) -> Request? { lock.lock(); defer { lock.unlock() }; return requests[token].flatMap { $0.expires > now() ? $0 : nil } }
    var waiting: [Request] { lock.lock(); defer { lock.unlock() }; return requests.values.filter { $0.expires > now() } }
    /// He's looking at it now, so the two minutes start here. False if it has ended.
    func shown(_ token: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let request = requests[token], !request.granted, request.expires > now() else { return false }
        requests[token]!.expires = now() + 120
        return true
    }
    fileprivate func grant(_ token: String) {
        lock.lock()
        defer { lock.unlock() }
        if let request = requests[token], request.expires > now() { requests[token]!.granted = true }
    }
    func deny(_ token: String) { lock.lock(); requests[token] = nil; lock.unlock() }
    /// Stop drops every request, answered or not.
    func cancel() {
        lock.lock(); requests = [:]; lock.unlock()
        Overlay.shared.dropQuestions()
    }
    /// Uses up an approval. `changed` means he approved something that no longer looks the same.
    enum Use { case yes, no, changed }
    func use(_ token: String, step: String, scenes: [Scene]) -> Use {
        lock.lock()
        defer { lock.unlock() }
        guard let request = requests[token], request.granted, request.expires > now() else { return .no }
        requests[token] = nil
        return request.step == step && Scene.same(request.scenes, scenes) ? .yes : .changed
    }

    /// The only way in: a press of his own mouse or keyboard on Riff's panel. Events made by Riff or any other program
    /// carry that program's process, and an accessibility press carries no event at all.
    func grant(_ token: String, by event: NSEvent?) -> Bool {
        guard event?.type != .leftMouseDown, Self.physical(event) else { return false }
        grant(token)
        return true
    }
    static func physical(_ event: NSEvent?) -> Bool {
        guard let event, [.leftMouseDown, .leftMouseUp, .keyDown].contains(event.type), abs(now() - event.timestamp) < 1, let raw = event.cgEvent else { return false }
        return raw.getIntegerValueField(.eventSourceUnixProcessID) == 0 && raw.getIntegerValueField(.eventSourceUserData) == 0
            && raw.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue)
    }
    #if RIFF_TEST
    /// Stands in for his click, for the test windows only.
    func grantForTest(_ token: String) -> Bool { guard let request = find(token), Signature.isTest(request.pid) else { return false }; grant(token); return true }
    #endif
}
