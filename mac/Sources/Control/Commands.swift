import AppKit

/// What an app can be told to do that isn't a button: the app's own list if it offers one, or the slash commands in its installed files.
///
/// An app offers its list on a Unix socket in a private folder named "<anything>-<user ID>" in his temporary folder. One JSON line
/// in, one out: {"version":1,"requestId":"…","type":"commands"}, and "run-command" with an `id`, and maybe `text` and `thread`.
final class Commands: @unchecked Sendable {
    private let app: NSRunningApplication
    /// Read from the front app's queue, the others' and his requests. Held while looking for the socket or the files, never while the app answers.
    private let lock = NSLock()
    private var socket: String?, looked = 0.0, files: [[String: Any]]?
    init(_ app: NSRunningApplication) { self.app = app }

    func read() -> [String: Any]? {
        let socket = lock.withLock { () -> String? in
            if self.socket == nil, now() - looked > 60 { looked = now(); self.socket = Self.sockets().first { Self.owner($0) == app.processIdentifier } }
            return self.socket
        }
        if let socket, let reply = Self.ask(socket, ["type": "commands"]), reply["ok"] as? Bool == true, let items = reply["commands"] as? [[String: Any]] {
            var out: [String: Any] = ["source": "app", "items": Array(items.prefix(1000))]
            if let thread = reply["thread"] as? [String: Any], let place = thread["environmentId"] as? String, let id = thread["threadId"] as? String { out["thread"] = ["environmentId": place, "threadId": id] }
            return out
        }
        let files = lock.withLock { () -> [[String: Any]] in
            let found = self.files ?? app.bundleURL.map(Self.written) ?? []
            self.files = found
            return found
        }
        return files.isEmpty ? nil : ["source": "files", "items": files]
    }
    /// Nil when no answer came, so it may or may not have run.
    func run(_ id: String, _ text: String?, _ thread: Step.Thread?) -> [String: Any]? {
        guard let socket = lock.withLock({ self.socket }) else { return ["ok": false, "message": "The app doesn't take commands. Type it in the app instead."] }
        var body: [String: Any] = ["type": "run-command", "id": id]
        if let text { body["text"] = text }
        if let thread { body["thread"] = ["environmentId": thread.environmentId, "threadId": thread.threadId] }
        return Self.ask(socket, body, seconds: 10)
    }

    private static func sockets() -> [String] {
        let files = FileManager.default, temporary = NSTemporaryDirectory(), uid = getuid()
        return ((try? files.contentsOfDirectory(atPath: temporary)) ?? []).filter { $0.hasSuffix("-\(uid)") }.map { temporary + $0 }.filter { folder in
            var info = stat()
            return lstat(folder, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == uid && info.st_mode & 0o077 == 0
        }.flatMap { folder in ((try? files.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasSuffix(".sock") }.map { folder + "/" + $0 } }
    }
    private static func connect(_ path: String, seconds: Int) -> Int32? {
        let handle = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        var address = sockaddr_un(), on: Int32 = 1, limit = timeval(tv_sec: seconds, tv_usec: 0)
        address.sun_family = sa_family_t(AF_UNIX)
        guard handle >= 0, path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
        setsockopt(handle, SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
        setsockopt(handle, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        let done = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(handle, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard done == 0 else { close(handle); return nil }
        return handle
    }
    private static func owner(_ path: String) -> pid_t? {
        guard let handle = connect(path, seconds: 1) else { return nil }
        defer { close(handle) }
        var pid: pid_t = 0, size = socklen_t(MemoryLayout<pid_t>.size)
        return getsockopt(handle, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 ? pid : nil
    }
    private static func ask(_ path: String, _ body: [String: Any], seconds: Int = 2) -> [String: Any]? {
        guard let handle = connect(path, seconds: seconds) else { return nil }
        defer { close(handle) }
        let full = body.merging(["version": 1, "requestId": UUID().uuidString]) { a, _ in a }
        guard let line = try? JSONSerialization.data(withJSONObject: full) + [10], line.withUnsafeBytes({ write(handle, $0.baseAddress!, line.count) }) == line.count else { return nil }
        var data = Data(), chunk = [UInt8](repeating: 0, count: 65536)
        while data.count < 2_000_000, data.last != 10 {
            let count = Darwin.read(handle, &chunk, chunk.count)
            if count <= 0 { break }
            data.append(contentsOf: chunk[0..<count])
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    // MARK: From the installed files

    private static let cache = Locked<[String: [[String: Any]]]>([:])
    /// Slash commands written in an app's own code, such as {label:"/fork",description:"…"}. Read again when the file changes.
    static func written(_ bundle: URL) -> [[String: Any]] {
        let file = bundle.appending(path: "Contents/Resources/app.asar"), info = try? FileManager.default.attributesOfItem(atPath: file.path)
        guard let info, let changed = info[.modificationDate] as? Date else { return [] }
        let key = "\(file.path) \(changed.timeIntervalSince1970) \(info[.size] ?? 0)"
        if let known = cache.value[key] { return known }
        let found = (try? Data(contentsOf: file, options: .alwaysMapped)).map(slashes) ?? []
        cache.value[key] = found
        return found
    }
    static func slashes(_ data: Data) -> [[String: Any]] {
        var names: [String] = [], details: [String: String] = [:]
        data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let bytes = raw.bindMemory(to: UInt8.self), quotes: Set<UInt8> = [34, 39, 96]
            func text(_ range: Range<Int>) -> String { String(decoding: bytes[range.clamped(to: 0..<bytes.count)], as: UTF8.self) }
            func match(_ pattern: String, _ text: String, last: Bool = false) -> String? {
                guard let regex = try? NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators]) else { return nil }
                let all = regex.matches(in: text, range: NSRange(text.startIndex..., in: text))
                return (last ? all.last : all.first).flatMap { Range($0.range(at: 1), in: text) }.map { String(text[$0]) }
            }
            var at = 1
            while at < bytes.count, let hit = memchr(bytes.baseAddress! + at, 47, bytes.count - at) {
                let i = bytes.baseAddress!.distance(to: hit.assumingMemoryBound(to: UInt8.self))
                at = i + 1
                let quote = bytes[i - 1]
                guard quotes.contains(quote) else { continue }
                var end = i + 1
                while end < bytes.count, end - i < 32, bytes[end] == 45 || (97...122).contains(bytes[end]) { end += 1 }
                guard end - i > 2, end < bytes.count, bytes[end] == quote else { continue }
                // It has to be the name in an object that also describes it. A path or a route isn't.
                guard ["label:", "name:", "title:", "command:", "trigger:"].contains(where: text(max(0, i - 12)..<(i - 1)).hasSuffix) else { continue }
                let rest = text((end + 1)..<(end + 400))
                guard let told = match("^[^{}]{0,120}?(?:description|detail|hint|subtitle):([^{}]{1,300})", rest) else { continue }
                let name = text(i..<end)
                if !names.contains(name) { names.append(name) }
                var detail = match("^[\"'`]([^\"'`$]{3,200})[\"'`]", told)
                if detail == nil, let variable = match("^[^,]*?([A-Za-z_$][\\w$]*)\\)*(?:,|$)", told) {
                    // A bundler moved the words into a variable nearby.
                    let near = text(max(0, i - 60_000)..<i)
                    detail = match("[,; ]" + NSRegularExpression.escapedPattern(for: variable) + "=(?:[\\w$.]+\\()?[\"'`]([^\"'`$]{3,200})[\"'`]", near, last: true)
                }
                if let detail { details[name] = detail }
            }
        }
        guard names.count > 1 else { return [] }
        return names.map { name in
            var item: [String: Any] = ["id": "slash:" + name.dropFirst(), "source": "slash", "label": name, "enabled": true, "effect": "send", "takesText": "optional"]
            // "Same as /side"
            let detail = details[name].map { d in names.first { $0 != name && d.hasSuffix(" " + $0) }.flatMap { details[$0] } ?? d }
            if let detail { item["detail"] = detail }
            return item
        }
    }
}
