import CoreAudio
import Foundation

/// The microphones on this Mac. Only reads them: choosing one is for Riff alone and never changes the Mac's own choice.
struct Microphone: Identifiable, Equatable {
    let id: AudioDeviceID, uid: String, name: String, virtual: Bool

    /// Real ones first, then virtual ones such as BlackHole or Teams.
    static func all() -> [Microphone] {
        var address = at(kAudioHardwarePropertyDevices), size = UInt32(0)
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / 4)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &ids) == noErr else { return [] }
        let found = ids.compactMap(Microphone.init)
        return found.filter { !$0.virtual } + found.filter(\.virtual)
    }
    init?(_ id: AudioDeviceID) {
        var streams = Self.at(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput), size = UInt32(0)
        guard id != 0, AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &size) == noErr, size > 0,
              let uid = Self.text(id, kAudioDevicePropertyDeviceUID), let name = Self.text(id, kAudioObjectPropertyName),
              Self.number(id, kAudioDevicePropertyIsHidden) != 1 else { return nil }
        let kind = Self.number(id, kAudioDevicePropertyTransportType)
        self.init(id: id, uid: uid, name: name, virtual: [kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate, kAudioDeviceTransportTypeAutoAggregate, kAudioDeviceTransportTypeUnknown].contains(kind))
    }
    private init(id: AudioDeviceID, uid: String, name: String, virtual: Bool) { (self.id, self.uid, self.name, self.virtual) = (id, uid, name, virtual) }

    /// The Mac's own choice.
    static var usual: Microphone? { Microphone(number(system, kAudioHardwarePropertyDefaultInputDevice) ?? 0) }
    /// His choice for Riff, by its lasting ID. Nil means whatever the Mac uses.
    static var chosen: String? {
        get { UserDefaults.standard.string(forKey: "microphone") }
        set { UserDefaults.standard.set(newValue, forKey: "microphone") }
    }
    /// The one Riff uses now: his choice, or the Mac's while that's unplugged.
    static var current: Microphone? { chosen.flatMap { uid in all().first { $0.uid == uid } } ?? usual }

    static func rate(_ id: AudioDeviceID) -> Double? {
        var address = at(kAudioDevicePropertyNominalSampleRate), value = 0.0, size = UInt32(8)
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value : nil
    }
    static let system = AudioObjectID(kAudioObjectSystemObject)
    static func at(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    static func number(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = at(selector), value = UInt32(0), size = UInt32(4)
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value : nil
    }
    static func text(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
        var address = at(selector), value: Unmanaged<CFString>?, size = UInt32(MemoryLayout<CFString?>.size)
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value?.takeRetainedValue() as String? : nil
    }
}

/// Whether he's talking to someone else on this Mac: people on a call, or OpenAI's assistant. macOS says which programs have a microphone
/// open, without a permission and without opening anything. A recorder that listens all day, such as a meeting recorder, isn't a
/// call, so only programs he talks through count.
enum Company {
    private static let theirs = ["us.zoom.xos", "com.google.Chrome", "com.apple.Safari", "com.apple.WebKit.GPU", "company.thebrowser.Browser", "com.microsoft.teams2", "com.tinyspeck.slackmacgap",
                                 "com.hnc.Discord", "com.apple.FaceTime", "com.apple.avconferenced", "com.apple.mobilephone", "RVS-Riverside.fm-Mac", "com.openai"]
    static var here: Bool {
        var address = Microphone.at(kAudioHardwarePropertyProcessObjectList), size = UInt32(0)
        guard AudioObjectGetPropertyDataSize(Microphone.system, &address, 0, nil, &size) == noErr, size > 0 else { return false }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / 4)
        guard AudioObjectGetPropertyData(Microphone.system, &address, 0, nil, &size, &ids) == noErr else { return false }
        return ids.prefix(Int(size) / 4).contains { id in
            guard Microphone.number(id, kAudioProcessPropertyIsRunningInput) == 1, let name = Microphone.text(id, kAudioProcessPropertyBundleID) else { return false }
            return theirs.contains { name == $0 || name.hasPrefix($0 + ".") }      // Chrome listens from com.google.Chrome.helper
        }
    }
}

/// Whether sound is really coming in and getting to the server. Levels and times only.
struct Health {
    enum State: Equatable { case starting, good, stopped, silent, quiet, unsent }
    private var opened: TimeInterval, piece: TimeInterval?, sound: TimeInterval?, sent: TimeInterval?
    private var floor: Float?, over = 0, works = false
    // The stretch of speech he's in, which ends with a second of quiet.
    private var talk = 0, rest = 50, noticed = false, missed = false
    // Since the last report.
    private var began: TimeInterval, count = 0, sum = 0.0, loudest: Float = 0, zero = 0, wait = 0.0, unsent = 0

    init(at time: TimeInterval) { opened = time; began = time }
    /// 20 ms from the microphone. Exactly zero means there's no sound at all, not a quiet room.
    /// `his`: this could be him talking to Riff. Not while muted, while Riff speaks or while it works.
    mutating func hear(_ level: Float, his: Bool = true, at time: TimeInterval) {
        piece = time
        count += 1; sum += Double(level); loudest = max(loudest, level)
        let low = floor ?? level
        if level > max(low * 3, 0.006) {
            if rest >= 50 { (talk, noticed) = (0, false) }
            rest = 0
            if his { talk += 1 }
            if talk == 75, !noticed { missed = true }
        } else { rest += 1 }
        guard level > 0 else { zero += 1; over = 0; return }
        sound = time
        floor = low + (level - low) * (level < low ? 0.2 : 0.001)
        over = level > max(low * 2, 0.0012) ? over + 1 : 0
        if over >= 4 { works = true }
    }
    mutating func sent(_ ok: Bool, took: TimeInterval, at time: TimeInterval) { if ok { sent = time; wait = max(wait, took) } else { unsent += 1 } }
    /// The server hears him now.
    mutating func confirm() { (works, noticed, missed) = (true, true, false) }
    /// He talked for about a second and a half in one stretch and the server hasn't noticed since it began.
    var ignored: Bool { missed }
    /// After a reconnect the server waits for quiet, so the rest of this stretch proves nothing.
    mutating func excuse() { (noticed, missed) = (true, false) }
    /// `acknowledged`: the server has answered since the last start or stop.
    func state(at time: TimeInterval, acknowledged: Bool) -> State {
        guard let piece else { return time - opened > 2 ? .stopped : .starting }
        if time - piece > 2 { return .stopped }
        if time - (sound ?? opened) > 2 { return .silent }
        if sound == nil { return .starting }
        guard acknowledged, let sent, time - sent < 2 else { return time - opened > 3 ? .unsent : .starting }
        return !works && time - opened > 8 ? .quiet : .good
    }
    /// Numbers since the last report.
    mutating func report(at time: TimeInterval) -> [String: Any] {
        defer { began = time; count = 0; sum = 0; loudest = 0; zero = 0; wait = 0; unsent = 0 }
        func short(_ x: Double) -> Double { (x * 1e5).rounded() / 1e5 }
        return ["perSecond": (Double(count) / max(0.001, time - began) * 10).rounded() / 10, "average": short(sum / Double(max(1, count))), "loudest": short(Double(loudest)),
                "zero": zero, "longestWaitMs": (wait * 1000).rounded(), "unsent": unsent]
    }
}
