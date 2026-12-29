import AppKit

/// The apps on this Mac, so a spoken name can find the one he means. Kept in memory and read again when a folder changes.
final class Apps: @unchecked Sendable {
    static let shared = Apps()
    struct App: Equatable {
        /// `folder` is where it was found, as he'd see it, such as "Applications/Tools".
        let name: String, file: String, id: String, path: String, folder: String
        /// Apple's own, where only macOS or an administrator can put it.
        var apple: Bool { id.hasPrefix("com.apple.") && (path.hasPrefix("/System/") || folder == "Applications") }
        /// For telling two with the same name apart. `open` takes this too.
        var label: String { "\(name) (\(apple ? "Apple" : folder))" }
    }
    enum Match { case one(App), several([String]), none }

    /// Called when the list, or which of them are running, changes.
    var changed: () -> Void = {}
    private let list = Locked<[App]?>(nil), queue = DispatchQueue(label: "riff.apps", qos: .utility)
    private var stream: FSEventStreamRef?, watching: [NSObjectProtocol] = []
    static let folders = ["/Applications", NSHomeDirectory() + "/Applications", "/System/Applications", "/System/Applications/Utilities"]

    func start() {
        queue.async { [self] in list.value = Self.read(); changed() }
        // Reports at most every 3 seconds, however much an installer writes.
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        stream = FSEventStreamCreate(nil, { _, me, _, _, _, _ in Unmanaged<Apps>.fromOpaque(me!).takeUnretainedValue().refresh() }, &context,
                                     Array(Self.folders.prefix(2)) as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 3, FSEventStreamCreateFlags(kFSEventStreamCreateFlagNone))
        if let stream { FSEventStreamSetDispatchQueue(stream, queue); FSEventStreamStart(stream) }
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            watching.append(NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.queue.async { self?.changed() } })
        }
    }
    private func refresh() {
        let new = Self.read()
        if new != list.value { list.value = new; changed() }
    }

    private static func make(_ path: String, _ real: String) -> App {
        func plain(_ name: String) -> String { name.hasSuffix(".app") ? String(name.dropLast(4)) : name }
        var folder = (path as NSString).deletingLastPathComponent.replacingOccurrences(of: ".localized", with: "")
        if folder.hasPrefix(NSHomeDirectory()) { folder = "~" + folder.dropFirst(NSHomeDirectory().count) } else if folder.hasPrefix("/") { folder.removeFirst() }
        return App(name: plain(FileManager.default.displayName(atPath: path)), file: plain((path as NSString).lastPathComponent), id: Bundle(path: real)?.bundleIdentifier ?? "", path: real, folder: folder)
    }
    /// Those folders and one level inside them, following links. Links to one app count once.
    static func read() -> [App] {
        let files = FileManager.default
        func inside(_ folder: String) -> [String] { ((try? files.contentsOfDirectory(atPath: folder)) ?? []).filter { !$0.hasPrefix(".") }.sorted().map { folder + "/" + $0 } }
        func folder(_ path: String) -> Bool { var yes: ObjCBool = false; return files.fileExists(atPath: path, isDirectory: &yes) && yes.boolValue }
        var found: [App] = [], paths = Set<String>()
        func add(_ path: String) {
            let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().path
            if folder(real), paths.insert(real).inserted { found.append(make(path, real)) }
        }
        for item in folders.flatMap(inside) {
            if item.hasSuffix(".app") { add(item) } else if folder(item) { inside(item).filter { $0.hasSuffix(".app") }.forEach(add) }
        }
        return found
    }

    /// The running copy of this very app. macOS runs some of its own from another path, so the ID settles it if only one has it.
    static func process(_ app: App, _ list: [App]) -> NSRunningApplication? {
        let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
        return apps.first { $0.bundleURL?.resolvingSymlinksInPath().path == app.path }
            ?? (!app.id.isEmpty && list.filter { $0.id == app.id }.count == 1 ? apps.first { $0.bundleIdentifier == app.id && ($0.bundleURL.map { !FileManager.default.fileExists(atPath: $0.path) || $0.path.hasPrefix("/System/") } ?? true) } : nil)
    }
    /// For the server: names only, at most 300, and whether each is running.
    func names() -> [[String: Any]] {
        let list = list.value ?? []
        var seen = Set<String>()
        // Of two with the same name, a running one counts.
        let open = Set(list.filter { Self.process($0, list) != nil }.map(\.name))
        return list.filter { seen.insert($0.name).inserted }.prefix(300).map { ["name": $0.name, "running": open.contains($0.name)] }
    }

    /// The app a spoken name means, and its running copy.
    func find(_ spoken: String) -> (match: Match, process: NSRunningApplication?) {
        var list = list.value ?? Self.read(), processes: [String: NSRunningApplication] = [:]
        for app in list { processes[app.path] = Self.process(app, list) }
        // Apps running from somewhere else count too.
        let known = Set(processes.values.map(\.processIdentifier))
        for one in NSWorkspace.shared.runningApplications where one.activationPolicy == .regular && !one.isTerminated && !known.contains(one.processIdentifier) {
            guard let path = one.bundleURL?.path else { continue }
            let app = Self.make(path, one.bundleURL!.resolvingSymlinksInPath().path)
            if processes[app.path] == nil { list.append(app); processes[app.path] = one }
        }
        let match = Self.match(spoken, list, running: { processes[$0.path] != nil }, shown: { processes[$0.path]?.activationPolicy == .regular })
        if case .one(let app) = match { return (match, processes[app.path]) }
        return (match, nil)
    }
    /// Exact, then ignoring case, spaces and punctuation, then every spoken word somewhere in the name. The best level that
    /// matches anything decides. `shown`: running as an ordinary app with a Dock icon; he rarely means a background helper.
    static func match(_ spoken: String, _ list: [App], running: (App) -> Bool, shown: (App) -> Bool) -> Match {
        func flat(_ text: String) -> String { String(text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil).unicodeScalars.filter(CharacterSet.alphanumerics.contains)) }
        /// "LinearMouse" is also "linear" and "mouse".
        func words(_ text: String) -> Set<String> {
            let apart = text.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression)
            return Set((text + " " + apart).components(separatedBy: CharacterSet.alphanumerics.inverted).map(flat).filter { !$0.isEmpty })
        }
        let said = flat(spoken), spokenWords = Set(spoken.components(separatedBy: CharacterSet.alphanumerics.inverted).map(flat).filter { !$0.isEmpty })
        guard !said.isEmpty else { return .none }
        let levels: [(App) -> Bool] = [
            { $0.label == spoken },
            { [$0.name, $0.file, $0.id].contains(spoken) },
            { app in [app.name, app.file, app.id].contains { flat($0) == said } },
            { app in spokenWords.isSubset(of: words(app.name)) || spokenWords.isSubset(of: words(app.file)) },
        ]
        for (level, fits) in levels.enumerated() {
            let found = list.filter(fits)
            if found.isEmpty { continue }
            if found.count == 1 { return .one(found[0]) }
            func twins(_ app: App) -> Bool { found.contains { $0.path != app.path && flat($0.name) == flat(app.name) } }
            // His exact words name Apple's app, and the others are tucked away and not running.
            if level == 1, let apple = found.first(where: \.apple), found.allSatisfy({ $0 == apple || !$0.path.hasPrefix("/System/") && $0.folder != "Applications" && !running($0) }) { return .one(apple) }
            let live = found.filter(shown)
            if live.count == 1, !twins(live[0]) { return .one(live[0]) }
            return .several((live + found.filter { !live.contains($0) }).prefix(6).map { twins($0) ? $0.label : $0.name })
        }
        return .none
    }
}
