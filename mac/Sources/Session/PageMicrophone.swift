import AppKit
import AVFoundation
import Security

/// Chrome starts a pipe relay, never an audio device. Only the login agent opens
/// the microphone, so even an overlapping Chrome call remains a separate input.
enum PageMicrophone {
    static let origin = "chrome-extension://pimjicpaaapdlodpbopbimafdfgljfhe/"
    private static let path = URL.applicationSupportDirectory.appending(path: "Riff/page-mic.sock").path
    @MainActor private static var active: FileHandle?
    @MainActor static func stop() {
        if let active { shutdown(active.fileDescriptor, SHUT_RDWR) }
        active = nil
    }

    private static func signed(_ attributes: [CFString: Any], id: String, team: String) -> Bool {
        let rule = "anchor apple generic and identifier \"\(id)\" and certificate leaf[subject.OU] = \"\(team)\""
        var code: SecCode?, requirement: SecRequirement?
        guard SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement else { return false }
        return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
    }

    // Check both ends of the private pipe, including the server before forwarding
    // any Chrome messages. File ownership alone doesn't identify an application.
    private static func riff(_ fd: Int32) -> Bool {
        var token = audit_token_t(), size = socklen_t(MemoryLayout<audit_token_t>.size), uid = uid_t(), gid = gid_t()
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0 else { return false }
        return signed([kSecGuestAttributeAudit: Data(bytes: &token, count: Int(size))], id: "io.ax0s.riff", team: "8XN2782H4M")
    }

    private static func channel(server: Bool) -> FileHandle? {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        if server {
            let folder = (path as NSString).deletingLastPathComponent
            try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
            guard chmod(folder, 0o700) == 0 else { return nil }
            unlink(path)
        }
        let result = withUnsafePointer(to: &address) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                let size = socklen_t(MemoryLayout<sockaddr_un>.size)
                return server ? bind(fd, $0, size) : connect(fd, $0, size)
            }
        }
        guard result == 0, server ? (chmod(path, 0o600) == 0 && listen(fd, 2) == 0) : riff(fd) else { return nil }
        return handle
    }

    // Chrome native messaging: a native-endian 32-bit byte count and UTF-8 JSON.
    private static func send(_ message: [String: Any], to pipe: FileHandle) {
        guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
        var count = UInt32(data.count)
        var frame = Data(bytes: &count, count: 4)
        frame.append(data)
        do { try pipe.write(contentsOf: frame) } catch { shutdown(pipe.fileDescriptor, SHUT_RDWR) }
    }

    /// Verify both signatures and the running agent, without requesting any audio.
    static func checkConnection() -> Never {
        alarm(4)
        guard let pipe = channel(server: false), receive(pipe.fileDescriptor)?["ready"] as? Bool == true else { exit(1) }
        print("Page microphone relay ready")
        exit(0)
    }

    /// This mode is dispatched before Riff's normal app startup. EOF on either
    /// pipe tears down the other one even while the mic is still warming up.
    static func run() -> Never {
        guard CommandLine.arguments[1] == origin else { exit(1) }
        #if RIFF_TEST
        var pair = [Int32](repeating: 0, count: 2)
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0 else { exit(1) }
        let client = pair[0], pipe = FileHandle(fileDescriptor: pair[1], closeOnDealloc: true)
        Thread.detachNewThread { serve(client) }
        #else
        let parent = getppid()
        guard parent > 1, signed([kSecGuestAttributePid: parent], id: "com.google.Chrome", team: "EQHXZ8M8AV"), getppid() == parent else {
            send(["why": "Couldn't verify Chrome. Relaunch Chrome after updating."], to: .standardOutput); exit(1)
        }
        guard let pipe = channel(server: false) else {
            send(["why": "Open or update Riff.app to use the page microphone."], to: .standardOutput); exit(1)
        }
        #endif
        func copy(_ source: FileHandle, _ destination: FileHandle) -> Never {
            // A read must return the first available bytes, not wait to fill the buffer.
            var buffer = [UInt8](repeating: 0, count: 16384)
            while true {
                let count = Darwin.read(source.fileDescriptor, &buffer, buffer.count)
                if count <= 0 { break }
                do { try destination.write(contentsOf: Data(buffer.prefix(count))) } catch { break }
            }
            exit(0)
        }
        Thread.detachNewThread { copy(.standardInput, pipe) }
        copy(pipe, .standardOutput)
    }

    static func listenForPages() {
        #if !RIFF_TEST
        guard let listener = channel(server: true) else { return }
        Thread.detachNewThread {
            while true {
                let fd = accept(listener.fileDescriptor, nil, nil)
                if fd < 0 { if errno == EINTR || errno == ECONNABORTED { continue }; return }
                guard riff(fd) else { close(fd); continue }
                // One page microphone at a time. Each offscreen document owns one pipe.
                autoreleasepool { serve(fd) }
            }
        }
        #endif
    }

    private static func serve(_ fd: Int32) {
        let pipe = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var on: Int32 = 1, readTimeout = timeval(tv_sec: 15, tv_usec: 0), writeTimeout = timeval(tv_sec: 1, tv_usec: 0)
        let size = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, 4) == 0,
              setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &readTimeout, size) == 0,
              setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &writeTimeout, size) == 0 else { return }
        send(["ready": true], to: pipe)
        guard receive(fd)?["start"] as? Bool == true else { return }
        handle(pipe)
    }

    private static func receive(_ fd: Int32) -> [String: Any]? {
        func readExactly(_ count: Int) -> Data? {
            var data = Data(count: count)
            let ok = data.withUnsafeMutableBytes { bytes in
                var n = 0
                while n < count {
                    let got = Darwin.read(fd, bytes.baseAddress! + n, count - n)
                    if got <= 0 { return false }
                    n += got
                }
                return true
            }
            return ok ? data : nil
        }
        guard let count = readExactly(4)?.withUnsafeBytes({ $0.loadUnaligned(as: UInt32.self) }),
              count > 0, count <= 1_048_576, let data = readExactly(Int(count)) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    // The single accept loop owns one audio engine for the life of the login
    // agent. Like Session's engine, it registers device listeners only once.
    private static let voice = Voice()

    private static func handle(_ pipe: FileHandle) {
        let fd = pipe.fileDescriptor
        // Unblock any pending write before waiting for the audio queue. This
        // also releases the callbacks if start is refused (e.g. a locked Mac).
        defer { shutdown(fd, SHUT_RDWR); voice.finishPage() }
        voice.failed = { _ in shutdown(fd, SHUT_RDWR) }
        voice.heard = { data, level in send(["pcm": data.base64EncodedString(), "level": level], to: pipe) }
        #if RIFF_TEST
        voice.start(); voice.pretend([]) // no hardware in test builds
        #else
        guard DispatchQueue.main.sync(execute: {
            guard !Session.shared.on, !Check.locked, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { return false }
            active = pipe
            voice.start()
            return true
        }) else { return }
        defer { DispatchQueue.main.sync { if active === pipe { active = nil } } }
        #endif
        while let message = autoreleasepool(invoking: { receive(fd) }) {
            if message["alive"] as? Bool == true {
                if Check.locked { break }
            } else if let pcm = message["play"] as? String, let data = Data(base64Encoded: pcm), data.count.isMultiple(of: 2) { voice.play(data, page: true) }
            else if let hold = message["hold"] as? Bool { voice.holdPage(hold) }
            else if message["quiet"] as? Bool == true { voice.hush() }
            else { break }
        }
    }
}
