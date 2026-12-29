import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers

/// A picture Astra can point into. Kept for a while, so an action can check that the spot still looks the same.
final class Picture: @unchecked Sendable {
    let id: String, width: Int, height: Int, row: Int
    /// Read once: `pack` can swap the raw pixels for packed ones at any moment.
    var pixels: Data { let now = held.value; return now.packed.flatMap { try? ($0 as NSData).decompressed(using: .lz4) as Data } ?? now.raw }
    private let held: Locked<(raw: Data, packed: Data?)>
    let origin: CGPoint, scale: CGFloat          // screen point = origin + pixel / scale
    let shown: CGFloat                           // pixels per point in the copy Astra sees, which may be smaller
    let window: Window?                          // set when the picture is of one window
    let display: CGDirectDisplayID?
    let pointer = CGEvent(source: nil)?.location ?? .zero, capturedAt = Date(), time = now()
    let space: CGColorSpace
    let windows: [Window]                        // front to back when a display was pictured, to know whose spot it was

    /// From a captured window image.
    init?(id: String, image: CGImage, window: Window, shown: CGFloat) {
        guard let data = image.dataProvider?.data as Data?, image.bitsPerPixel == 32, image.width > 0 else { return nil }
        (self.id, self.window, display, held) = (id, window, nil, Locked((data, nil)))
        (width, height, row) = (image.width, image.height, image.bytesPerRow)
        (origin, scale) = (window.frame.origin, CGFloat(image.width) / window.frame.width)
        self.shown = min(shown, scale)
        space = CGDisplayCopyColorSpace(CGMainDisplayID())
        windows = []
    }

    init(id: String, buffer: CVPixelBuffer, crop: CGRect? = nil, origin: CGPoint, scale: CGFloat, window: Window?, display: CGDirectDisplayID?, shown: CGFloat? = nil) {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let whole = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))
        let area = (crop ?? whole).integral.intersection(whole)
        let base = CVPixelBufferGetBaseAddress(buffer)!, stride = CVPixelBufferGetBytesPerRow(buffer)
        let (width, height, row) = (Int(area.width), Int(area.height), Int(area.width) * 4)
        (self.width, self.height, self.row) = (width, height, row)
        var data = Data(count: row * height)
        data.withUnsafeMutableBytes { out in
            for y in 0..<height { memcpy(out.baseAddress! + y * row, base + (y + Int(area.minY)) * stride + Int(area.minX) * 4, row) }
        }
        held = Locked((data, nil))
        self.id = id; self.scale = scale; self.shown = min(shown ?? scale, scale); self.window = window; self.display = display
        self.origin = CGPoint(x: origin.x + area.minX / scale, y: origin.y + area.minY / scale)
        space = CGColorSpace(name: CGColorSpace.sRGB)!
        windows = display == nil ? [] : Window.list()
    }
    /// Which windows covered this spot, above the given one. Nil if it wasn't there.
    static func above(_ window: Window, at point: CGPoint, in windows: [Window]) -> [CGWindowID]? {
        guard let index = windows.firstIndex(where: { $0.id == window.id && $0.pid == window.pid && $0.frame == window.frame }) else { return nil }
        return windows[..<index].filter { $0.frame.contains(point) && $0.pid != getpid() }.map(\.id)
    }

    /// Squeezes the pixels without losing any, so an action can still compare the spot exactly.
    func pack() {
        let raw = held.value.raw
        guard !raw.isEmpty, let packed = try? (raw as NSData).compressed(using: .lz4) as Data, packed.count < raw.count else { return }
        held.value = (Data(), packed)
    }
    var stored: Int { let now = held.value; return now.raw.count + (now.packed?.count ?? 0) }

    func screenPoint(_ x: Double, _ y: Double) -> CGPoint? {
        let point = CGPoint(x: origin.x + x / shown, y: origin.y + y / shown)
        return x >= 0 && y >= 0 && x * scale / shown <= Double(width) && y * scale / shown <= Double(height) ? point : nil
    }
    var shownSize: (Int, Int) { (Int((CGFloat(width) * shown / scale).rounded()), Int((CGFloat(height) * shown / scale).rounded())) }

    var image: CGImage? {
        guard let provider = CGDataProvider(data: pixels as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: row, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
    func jpeg(quality: Double = 0.7) -> Data? {
        let data = NSMutableData()
        guard var image else { return nil }
        if shown < scale {
            let (w, h) = shownSize
            guard let small = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
            small.interpolationQuality = .medium
            small.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            guard let made = small.makeImage() else { return nil }
            image = made
        }
        guard let out = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(out) ? data as Data : nil
    }

    /// How much of the area around a screen point looks different in another picture, 0 to 1. Nil if either misses it.
    /// The points are given separately because the window may have moved.
    func difference(from other: Picture, at mine: CGPoint, theirs: CGPoint, radius: CGFloat) -> Double? {
        guard scale == other.scale else { return nil }
        let r = Int(radius * scale)
        let ax = Int((mine.x - origin.x) * scale), ay = Int((mine.y - origin.y) * scale)
        let bx = Int((theirs.x - other.origin.x) * scale), by = Int((theirs.y - other.origin.y) * scale)
        guard (0..<width).contains(ax), (0..<height).contains(ay), (0..<other.width).contains(bx), (0..<other.height).contains(by) else { return nil }
        var changed = 0, total = 0
        pixels.withUnsafeBytes { a in
            other.pixels.withUnsafeBytes { b in
                for dy in -r...r {
                    for dx in -r...r {
                        guard (0..<width).contains(ax + dx), (0..<height).contains(ay + dy), (0..<other.width).contains(bx + dx), (0..<other.height).contains(by + dy) else { continue }
                        let i = (ay + dy) * row + (ax + dx) * 4, j = (by + dy) * other.row + (bx + dx) * 4
                        total += 1
                        var gap = 0
                        for channel in 0..<3 { gap += abs(Int(a[i + channel]) - Int(b[j + channel])) }
                        if gap > 60 { changed += 1 }
                    }
                }
            }
        }
        return total == 0 ? nil : Double(changed) / Double(total)
    }
}

/// One live stream per display, started on first use and stopped after a minute without one. Windows that are
/// covered, or on another Space, are captured on their own.
final class Camera: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    /// `time` is when it was captured, and `checked` is when macOS last said the screen still looks like this.
    private struct Frame { let buffer: CVPixelBuffer, time: TimeInterval; var checked: TimeInterval }
    private let lock = NSCondition()
    private var frames: [CGDirectDisplayID: Frame] = [:]
    private var streams: [CGDirectDisplayID: SCStream] = [:]
    private var kept: [Picture] = []         // oldest first
    private var moved: [CGDirectDisplayID: (time: TimeInterval, rects: [CGRect])] = [:]
    private let packing = DispatchQueue(label: "riff.packing", qos: .utility)
    private static let keepFor = 60.0, keepBytes = 400_000_000
    private var count = 0, lastUse = 0.0, starting = false
    private var content: SCShareableContent?
    private let queue = DispatchQueue(label: "riff.camera", qos: .userInteractive)

    override init() {
        super.init()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: nil) { [weak self] _ in self?.stop() }
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            guard let self, now() - self.lastUse > 60 else { return }
            self.stop()
        }
    }

    subscript(id: String) -> Picture? { lock.lock(); defer { lock.unlock() }; return kept.first { $0.id == id } }
    var live: Int { lock.lock(); defer { lock.unlock() }; return frames.count }

    func stop() {
        lock.lock()
        let old = streams
        streams = [:]; frames = [:]; moved = [:]
        lock.unlock()
        for stream in old.values { stream.stopCapture { _ in } }
    }

    /// Starts every display and waits for its first frame.
    func start() throws {
        lastUse = now()
        lock.lock()
        let running = !streams.isEmpty
        lock.unlock()
        if running { return }
        onMain { Overlay.shared.prepare() }  // so Riff is in the list and can be left out
        let content = try refresh()
        let me = content.applications.filter { $0.processID == getpid() }
        for display in content.displays {
            let config = SCStreamConfiguration()
            config.width = display.width
            config.height = display.height
            config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
            config.pixelFormat = kCVPixelFormatType_32BGRA
            config.colorSpaceName = CGColorSpace.sRGB
            config.showsCursor = false
            config.queueDepth = 5
            let stream = SCStream(filter: SCContentFilter(display: display, excludingApplications: me, exceptingWindows: []), configuration: config, delegate: self)
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            lock.lock()
            streams[display.displayID] = stream
            lock.unlock()
            stream.startCapture { error in if error != nil { self.stop() } }
        }
        lock.lock()
        let deadline = Date(timeIntervalSinceNow: 1.5)
        while frames.count < content.displays.count, lock.wait(until: deadline) {}
        lock.unlock()
    }

    private func refresh() throws -> SCShareableContent {
        let done = DispatchSemaphore(value: 0)
        var result: SCShareableContent?, failure: Error?
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { result = $0; failure = $1; done.signal() }
        guard done.wait(timeout: .now() + 3) == .success else { throw Refusal("macOS didn't list the screen's windows in time.") }
        guard let result else { throw failure ?? Refusal("Screen recording isn't available.") }
        lock.lock()
        content = result
        lock.unlock()
        return result
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let status = info[.status] as? Int else { return }
        lock.lock()
        if let id = streams.first(where: { $0.value === stream })?.key {
            if status == SCFrameStatus.idle.rawValue { frames[id]?.checked = now() }
            guard status == SCFrameStatus.complete.rawValue, let buffer = sample.imageBuffer else { lock.broadcast(); return lock.unlock() }
            frames[id] = Frame(buffer: buffer, time: sample.presentationTimeStamp.seconds, checked: now())
            var change = moved[id] ?? (0, [])
            for rect in Self.dirty(info) ?? [CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))] {
                change.time = now()
                // A caret blinking in one place counts once.
                if change.rects.count < 200, !change.rects.contains(where: { $0.contains(rect) }) { change.rects.append(rect) }
            }
            moved[id] = change
        }
        lock.broadcast()
        lock.unlock()
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { stop() }

    private static func dirty(_ info: [SCStreamFrameInfo: Any]) -> [CGRect]? {
        (info[.dirtyRects] as? [Any])?.compactMap { ($0 as? NSValue)?.rectValue ?? ($0 as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } }
    }
    /// When each display last changed, and how much of it since `seen`.
    var changes: [CGDirectDisplayID: (time: TimeInterval, area: CGFloat)] {
        lock.lock()
        defer { lock.unlock() }
        return moved.mapValues { ($0.time, $0.rects.reduce(0) { $0 + $1.width * $1.height }) }
    }
    func seen(_ ids: [CGDirectDisplayID], at time: TimeInterval) {
        lock.lock()
        for id in ids where (moved[id]?.time ?? .infinity) <= time { moved[id]!.rects = [] }
        lock.unlock()
    }
    /// Ends the live pictures now and forgets the ones kept.
    func forget() { stop(); lock.lock(); kept = []; lock.unlock() }
    func forget(_ id: String) { lock.lock(); kept.removeAll { $0.id == id }; lock.unlock() }

    /// Keeps pictures for a minute, within a fixed amount of memory. Call with the lock held.
    private func trim() {
        var bytes = kept.reduce(0) { $0 + $1.stored }
        while kept.count > 1, bytes > Self.keepBytes || now() - kept[0].time > Self.keepFor { bytes -= kept.removeFirst().stored }
    }
    private func made(_ picture: Picture) -> Bool { picture.width * picture.height > 250_000 }

    private func keep(_ make: (String) -> Picture?) -> Picture? {
        lock.lock()
        count += 1
        let id = "p\(count)"
        lock.unlock()
        guard let picture = make(id) else { return nil }
        lock.lock()
        kept.append(picture)
        trim()
        lock.unlock()
        if made(picture) { packing.async { [self] in picture.pack(); lock.lock(); trim(); lock.unlock() } }
        return picture
    }

    /// A display as it is now. After an action, gives its result a moment to reach the screen.
    func display(_ id: CGDirectDisplayID, after action: TimeInterval = 0, maxWidth: Double? = nil) throws -> Picture {
        try start()
        lock.lock()
        let deadline = Date(timeIntervalSinceNow: max(0, action + 0.05 - now()))
        while frames[id].map({ $0.time <= action }) ?? true, lock.wait(until: deadline) {}
        let limit = Date(timeIntervalSinceNow: 0.2)
        while frames[id].map({ now() - $0.checked > 0.3 }) ?? true, lock.wait(until: limit) {}
        let frame = frames[id]
        lock.unlock()
        // A frame from before the action, or one nobody has vouched for lately, may be old. Take a separate picture.
        guard let frame, frame.time > action, now() - frame.checked <= 0.3 else { return try shot(id, drawings: false, maxWidth: maxWidth) }
        let shown = maxWidth.map { CGFloat($0) / CGFloat(CVPixelBufferGetWidth(frame.buffer)) }
        return keep { Picture(id: $0, buffer: frame.buffer, origin: CGDisplayBounds(id).origin, scale: 1, window: nil, display: id, shown: shown) }!
    }

    /// The same view as an earlier picture, now.
    func again(_ old: Picture, after action: TimeInterval = 0) throws -> Picture {
        if let id = old.display { return try display(id, after: action) }
        guard let window = Window.find(old.window!.id) else { throw Refusal("That window is gone.") }
        return try self.window(window, scale: old.shown, keep: false)
    }

    /// One window on its own, even when it's covered. Captured at full sharpness, and shown to Astra at `scale`.
    func window(_ window: Window, scale: CGFloat = 1, keep wanted: Bool = true) throws -> Picture {
        if let image = Private.picture(of: window.id) {
            if !wanted, let made = Picture(id: "", image: image, window: window, shown: scale) { return made }
            if let made = keep({ Picture(id: $0, image: image, window: window, shown: scale) }) { return made }
        }
        lock.lock()
        var target = content?.windows.first { $0.windowID == window.id }
        lock.unlock()
        if target == nil || target?.frame != window.frame { target = try refresh().windows.first { $0.windowID == window.id } }
        guard let target else { throw Refusal("That window can't be captured.") }
        let config = SCStreamConfiguration()
        config.width = Int(window.frame.width * scale)
        config.height = Int(window.frame.height * scale)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        let done = DispatchSemaphore(value: 0)
        var buffer: CVPixelBuffer?, failure: Error?
        SCScreenshotManager.captureSampleBuffer(contentFilter: SCContentFilter(desktopIndependentWindow: target), configuration: config) { sample, error in
            buffer = sample?.imageBuffer; failure = error; done.signal()
        }
        guard done.wait(timeout: .now() + 2) == .success, let buffer else { throw failure ?? Refusal("That window can't be captured.") }
        return keep { Picture(id: $0, buffer: buffer, origin: window.frame.origin, scale: scale, window: window, display: nil) }!
    }

    /// Everything as he sees it, with Riff's cursor and drawings.
    func withDrawings(_ id: CGDirectDisplayID) throws -> Picture { try shot(id, drawings: true) }
    private func shot(_ id: CGDirectDisplayID, drawings: Bool, maxWidth: Double? = nil) throws -> Picture {
        let content = try refresh(), me = drawings ? [] : content.applications.filter { $0.processID == getpid() }
        guard let display = content.displays.first(where: { $0.displayID == id }) else { throw Refusal("No picture of display \(id).") }
        let config = SCStreamConfiguration()
        config.width = display.width; config.height = display.height
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        config.showsCursor = false
        let done = DispatchSemaphore(value: 0), began = now()
        var buffer: CVPixelBuffer?
        SCScreenshotManager.captureSampleBuffer(contentFilter: SCContentFilter(display: display, excludingApplications: me, exceptingWindows: []), configuration: config) { sample, _ in buffer = sample?.imageBuffer; done.signal() }
        guard done.wait(timeout: .now() + 2) == .success, let buffer else { throw Refusal("No picture of display \(id).") }
        if !drawings {
            // The live view may stay still from here on, so later looks can use this.
            lock.lock()
            if let old = frames[id], old.time < began { frames[id] = Frame(buffer: buffer, time: began, checked: now()) }
            lock.unlock()
        }
        let shown = maxWidth.map { CGFloat($0) / CGFloat(CVPixelBufferGetWidth(buffer)) }
        return keep { Picture(id: $0, buffer: buffer, origin: CGDisplayBounds(id).origin, scale: 1, window: nil, display: id, shown: shown) }!
    }

    static func displays() -> [CGDirectDisplayID] {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16), count: UInt32 = 0
        CGGetActiveDisplayList(16, &ids, &count)
        return Array(ids.prefix(Int(count)))
    }
}

/// A reason not to act, in words Astra can pass on.
struct Refusal: Error {
    let why: String, status: String
    init(_ why: String, status: String = "failed") { self.why = why; self.status = status }
}
