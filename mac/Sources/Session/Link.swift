import AppKit

/// The one connection to Riff's server. It opens by itself and comes back by itself.
final class Link: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    /// Set yours in Settings, or with `defaults write io.ax0s.riff server wss://…/mac`.
    static let usual = "ws://127.0.0.1:18470/mac"
    #if RIFF_TEST
    static let address = "ws://127.0.0.1:18499/mac"
    #else
    static var address: String { UserDefaults.standard.string(forKey: "server") ?? usual }
    #endif
    /// The page with the whole conversation, on the same server.
    static var chat: URL? {
        guard let url = accept(address), var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        (parts.scheme, parts.path, parts.query, parts.fragment, parts.user, parts.password) = (url.scheme == "wss" ? "https" : "http", "/chat", nil, nil, nil, nil)
        return parts.url
    }
    /// Only an encrypted address or this Mac will do, because pictures of the screen go there.
    static func accept(_ text: String) -> URL? {
        guard let url = URL(string: text), url.host() != nil else { return nil }
        #if RIFF_TEST
        return url.scheme == "ws" && url.host() == "127.0.0.1" ? url : nil
        #else
        return url.scheme == "wss" || url.scheme == "ws" && ["127.0.0.1", "localhost"].contains(url.host()) ? url : nil
        #endif
    }

    var opened: () -> Void = {}, closed: () -> Void = {}
    var text: (Data) -> Void = { _ in }, sound: (Data) -> Void = { _ in }

    private let queue = OperationQueue()
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: queue)
    private var task: URLSessionWebSocketTask?
    private var wait = 0.5, retry: DispatchWorkItem?, answered = true, connecting = false
    private let live = Locked(false)
    var open: Bool { live.value }
    /// During a session, try again quickly.
    var eager = false { didSet { if eager, !open { queue.addOperation { [self] in wait = 0.5; if !connecting { connect() } } } } }

    override init() {
        super.init()
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .userInteractive
        let beat = DispatchSource.makeTimerSource()
        beat.schedule(deadline: .now() + 10, repeating: 10, leeway: .seconds(1))
        beat.setEventHandler { [weak self] in self?.queue.addOperation { self?.ping() } }
        beat.resume()
        self.beat = beat
        // Sleep leaves a dead connection that looks open, and he may talk as soon as he opens the lid.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { [weak self] _ in self?.start() }
    }
    private var beat: DispatchSourceTimer?

    /// Also used after the address changes.
    func start() { queue.addOperation { [self] in wait = 0.5; connect() } }

    private func connect() {
        retry?.cancel()
        task?.cancel(with: .goingAway, reason: nil)
        if live.value { live.value = false; closed() }
        guard let url = Self.accept(Self.address) else { return }
        connecting = true
        answered = true
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 16 << 20
        self.task = task
        task.resume()
        receive(task)
    }
    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, task === self.task else { return }
            switch result {
            case .success(.string(let string)): text(Data(string.utf8))
            case .success(.data(let data)): sound(data)
            case .success: break
            case .failure: lost(task); return
            }
            receive(task)
        }
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard webSocketTask === task else { return }
        connecting = false
        wait = 0.5
        live.value = true
        opened()
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith code: URLSessionWebSocketTask.CloseCode, reason: Data?) { lost(webSocketTask) }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { lost(task) }

    private func lost(_ old: URLSessionTask) {
        guard old === task else { return }
        task = nil
        connecting = false
        if live.value { live.value = false; closed() }
        old.cancel()
        let again = DispatchWorkItem { [weak self] in self?.queue.addOperation { self?.connect() } }
        retry = again
        DispatchQueue.global().asyncAfter(deadline: .now() + wait, execute: again)
        wait = min(eager ? 4 : 30, wait * 2)
    }
    /// A sleeping or moved network leaves a connection that looks open. No answer in 10 seconds means it's gone.
    private func ping() {
        guard let task, live.value else { return }
        guard answered else { task.cancel(); return lost(task) }
        answered = false
        task.sendPing { [weak self] error in if error == nil { self?.queue.addOperation { self?.answered = true } } }
    }

    func send(_ message: [String: Any], done: @escaping () -> Void = {}) {
        guard let data = try? JSONSerialization.data(withJSONObject: message, options: .withoutEscapingSlashes) else { return done() }
        send(json: data, done: done)
    }
    func send(json: Data, done: @escaping () -> Void = {}) {
        queue.addOperation { [self] in
            guard let task, live.value else { return done() }
            task.send(.string(String(decoding: json, as: UTF8.self))) { _ in done() }
        }
    }
    /// Says whether it went, and how long it waited behind other things.
    func send(sound: Data, done: @escaping (Bool, TimeInterval) -> Void) {
        let began = now()
        queue.addOperation { [self] in
            guard let task, live.value else { return done(false, 0) }
            task.send(.data(sound)) { done($0 == nil, now() - began) }
        }
    }
}
