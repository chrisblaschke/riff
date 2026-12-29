import AudioToolbox
import AVFoundation
import CoreAudio
import Foundation

/// The microphone and Riff's voice. Sound stays in memory and is thrown away once sent.
///
/// This uses the microphone the plain way, on purpose. macOS's voice processing would remove Riff's voice from it, but
/// opening that changes the microphone for every app and stopped a meeting recorder. `Gate` keeps Riff from hearing itself.
final class Voice: @unchecked Sendable {
    static let chunk = 320                     // 20 ms at 16 kHz
    static let quietChunk = Data(count: chunk * 2)
    /// 20 ms of 16 kHz mono sound and how loud it is, 0 to 1. Called on `queue`, as are the others.
    var heard: (Data, Float) -> Void = { _, _ in }
    /// How loud each 20 ms from the microphone really was, before anything is held back.
    var measured: (_ level: Float, _ riffSpeaks: Bool) -> Void = { _, _ in }
    /// Which microphone just opened.
    var opened: (Microphone) -> Void = { _ in }
    var switching: () -> Void = {}
    var failed: (String) -> Void = { _ in }

    private let queue = DispatchQueue(label: "riff.voice", qos: .userInteractive)
    private var ear: AudioUnit?, mouth: AudioUnit?, device = AudioDeviceID(0), wanted = false, muted = false, reopened = 0.0
    private var pending: DispatchWorkItem?
    private var watched = Set<AudioDeviceID>()       // microphones whose rate it's told about
    private static let sent = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var format = Voice.sent, converter: AVAudioConverter?, left = [Int16](), gate = Gate()
    private var piece = [Int16](repeating: 0, count: 16384)                        // the audio thread only
    // Riff's voice at 24 kHz, waiting to play, and how loud the last quarter second of it was.
    private var speech = [Int16](), next = 0, silent = false, pageHeld = false, played = [(time: TimeInterval, level: Float)](), lock = os_unfair_lock_s()

    init() {
        for what in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices] {
            var address = Microphone.at(what)
            AudioObjectAddPropertyListenerBlock(Microphone.system, &address, queue) { [weak self] _, _ in self?.changed() }
        }
    }

    /// Muted from the start, it never opens the microphone.
    func start(muted quiet: Bool = false) {
        queue.async { [self] in
            (wanted, muted) = (true, quiet)
            gate = Gate()
            open()
        }
    }
    func stop() { hush(); queue.async { [self] in wanted = false; pending?.cancel(); close(&ear); close(&mouth); left = [] } }

    /// Called only by the page socket thread, never from the audio queue or UI.
    /// Finish closing both units before the accept loop can admit another page.
    func finishPage() {
        #if RIFF_TEST
        pretendNoMore()
        #endif
        stop()
        queue.sync {
            heard = { _, _ in }
            failed = { _ in }
            reopened = 0
            played.removeAll()
        }
    }

    /// Another program can change the microphone's rate while Riff has it open, and then what Riff gets is no longer sound.
    private var stale: Bool { (Microphone.current?.id ?? 0) != device || ear != nil && Microphone.rate(device).map { $0 != format.sampleRate } == true }
    /// He switched microphones or unplugged one, or its rate changed. Reopens once. If it changes again right away, wait for him, so two programs can never keep
    /// resetting each other's microphone. The speakers need nothing: that unit follows macOS by itself.
    private func changed() {
        guard wanted, stale else { return }
        pending?.cancel()
        let work = DispatchWorkItem { [self] in
            guard wanted, stale else { return }
            close(&ear)
            guard !muted else { return }             // opens when he unmutes
            guard now() - reopened > 30 else { return failed("The microphone keeps changing. Click here to use it.") }
            reopened = now()
            switching()
            open()
        }
        pending = work
        queue.asyncAfter(deadline: .now() + 0.2, execute: work)
    }

    private struct Failure: Error { let status: OSStatus }
    private func check(_ status: OSStatus) throws { if status != noErr { throw Failure(status: status) } }
    private func set<T: BitwiseCopyable>(_ unit: AudioUnit, _ property: AudioUnitPropertyID, _ scope: AudioUnitScope, _ bus: AudioUnitElement, _ value: T) throws {
        var value = value
        try check(AudioUnitSetProperty(unit, property, scope, bus, &value, UInt32(MemoryLayout<T>.size)))
    }
    private func make(_ kind: OSType) throws -> AudioUnit {
        var kind = AudioComponentDescription(componentType: kAudioUnitType_Output, componentSubType: kind, componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0)
        var made: AudioUnit?
        guard let component = AudioComponentFindNext(nil, &kind) else { throw Failure(status: -1) }
        try check(AudioComponentInstanceNew(component, &made))
        return made!
    }
    private func close(_ unit: inout AudioUnit?) {
        guard let old = unit else { return }
        AudioOutputUnitStop(old)
        AudioUnitUninitialize(old)
        AudioComponentInstanceDispose(old)
        unit = nil
    }

    /// Muting never opens the microphone, whatever happened to it. Unmuting does if it isn't open.
    func mute(_ on: Bool) { queue.async { [self] in muted = on; if !on { reopened = 0; open() } } }
    /// He asked for it again, or chose another.
    func retry() { queue.async { [self] in reopened = 0; close(&ear); open() } }

    private func open() {
        guard wanted, !muted, ear == nil else { return }
        #if RIFF_TEST
        attempts += 1
        guard real else { return }
        #endif
        let began = now()
        do { try listen(); Stats.shared.note("microphone opened", (now() - began) * 1000) } catch {
            close(&ear)
            failed("The microphone didn't open (\((error as? Failure)?.status ?? 0)). Click here to try again.")
        }
    }
    private func listen() throws {
        let unit = try make(kAudioUnitSubType_HALOutput)
        ear = unit
        guard let microphone = Microphone.current else { device = 0; throw Failure(status: -2) }
        device = microphone.id
        try set(unit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, UInt32(1))
        try set(unit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Output, 0, UInt32(0))
        try set(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, device)
        // Take the sound at the rate the microphone already has. Nothing here changes the device itself.
        var its = AudioStreamBasicDescription(), size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        try check(AudioUnitGetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 1, &its, &size))
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: its.mSampleRate, channels: 1, interleaved: true) else { throw Failure(status: -3) }
        self.format = format
        converter = AVAudioConverter(from: format, to: Self.sent)
        left = []
        try set(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, format.streamDescription.pointee)
        try set(unit, kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 1, AURenderCallbackStruct(inputProc: { me, flags, time, bus, count, _ in
            Unmanaged<Voice>.fromOpaque(me).takeUnretainedValue().take(flags, time, bus, count)
        }, inputProcRefCon: Unmanaged.passUnretained(self).toOpaque()))
        try check(AudioUnitInitialize(unit))
        if watched.insert(device).inserted {
            var address = Microphone.at(kAudioDevicePropertyNominalSampleRate)
            AudioObjectAddPropertyListenerBlock(device, &address, queue) { [weak self] _, _ in self?.changed() }
        }
        opened(microphone)
        try check(AudioOutputUnitStart(unit))
    }

    /// Sound from the microphone, on the audio thread.
    private func take(_ flags: UnsafeMutablePointer<AudioUnitRenderActionFlags>, _ time: UnsafePointer<AudioTimeStamp>, _ bus: UInt32, _ count: UInt32) -> OSStatus {
        guard let ear, Int(count) <= piece.count else { return noErr }
        return piece.withUnsafeMutableBufferPointer { samples in
            var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 1, mDataByteSize: count * 2, mData: samples.baseAddress))
            let status = AudioUnitRender(ear, flags, time, bus, count, &list)
            guard status == noErr, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count) else { return status }
            buffer.frameLength = count
            buffer.int16ChannelData![0].update(from: samples.baseAddress!, count: Int(count))
            queue.async { [self] in if wanted { bring(buffer) } }
            return noErr
        }
    }
    /// Down to 16 kHz, in 20 ms pieces.
    private func bring(_ buffer: AVAudioPCMBuffer) {
        guard let converter, buffer.format == converter.inputFormat, let out = AVAudioPCMBuffer(pcmFormat: Self.sent, frameCapacity: buffer.frameLength + 64) else { return }
        var given = false
        converter.convert(to: out, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        left += UnsafeBufferPointer(start: out.int16ChannelData![0], count: Int(out.frameLength))
        while left.count >= Self.chunk { left.withUnsafeBufferPointer { pass(UnsafeBufferPointer(rebasing: $0[..<Self.chunk])) }; left.removeFirst(Self.chunk) }
    }
    private func pass(_ samples: UnsafeBufferPointer<Int16>) {
        let level = Self.level(samples)
        os_unfair_lock_lock(&lock)
        played.removeAll { now() - $0.time > 0.3 }
        let riff = played.map(\.level).max() ?? 0
        os_unfair_lock_unlock(&lock)
        measured(level, riff > 0.002)
        let (pieces, cutIn) = gate.pass(Data(buffer: samples), level, riff)
        if cutIn { hush() }
        for (sound, level) in pieces { heard(sound, level) }
    }
    static func level(_ samples: UnsafeBufferPointer<Int16>) -> Float {
        samples.isEmpty ? 0 : (samples.reduce(Float(0)) { $0 + Float($1) * Float($1) } / Float(samples.count)).squareRoot() / 32768
    }

    // MARK: Riff's voice

    enum Speaking: String, CaseIterable { case headphones, always, never }
    /// When Riff may speak. The captions say it all anyway, and through speakers the microphone would hear it.
    static var speaking: Speaking {
        get { UserDefaults.standard.string(forKey: "speaks").flatMap(Speaking.init) ?? .headphones }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "speaks") }
    }
    private static var mayspeak: Bool {
        #if RIFF_TEST
        return true
        #else
        return speaking == .always || (speaking == .headphones && headphones)
        #endif
    }
    /// Whether the current output is Bluetooth, the headphone jack or a headset with its own microphone. Only reads.
    private static var headphones: Bool {
        func read(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> UInt32 {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain), value = UInt32(0), size = UInt32(4)
            return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value : 0
        }
        let out = read(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal)
        switch read(out, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal) {
        case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return true
        case kAudioDeviceTransportTypeBuiltIn: return read(out, kAudioDevicePropertyDataSource, kAudioObjectPropertyScopeOutput) == 0x6864706E   // 'hdpn'
        case kAudioDeviceTransportTypeUSB:
            var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeInput, mElement: kAudioObjectPropertyElementMain), size = UInt32(0)
            return AudioObjectGetPropertyDataSize(out, &address, 0, nil, &size) == noErr && size > 0
        default: return false
        }
    }

    /// One message from the server: a 4-byte ID, then 24 kHz mono 16-bit sound.
    func play(_ message: Data, page: Bool = false) {
        // The website editor has its own voice selector, independent of the Mac assistant.
        guard message.count > 5, page || Self.mayspeak else { return }
        let samples = [Int16](unsafeUninitializedCapacity: (message.count - 4) / 2) { to, n in n = message.copyBytes(to: to, from: (message.startIndex + 4)...) / 2 }
        os_unfair_lock_lock(&lock)
        guard !silent else { return os_unfair_lock_unlock(&lock) }
        if next == speech.count || next > 240_000 { speech.removeFirst(next); next = 0 }
        speech += samples
        os_unfair_lock_unlock(&lock)
        #if !RIFF_TEST
        queue.async { [self] in if wanted, mouth == nil { do { try speak() } catch { close(&mouth) } } }
        #endif
    }
    /// No voice while others can hear it. The bar has the words.
    func silence(_ on: Bool) { os_unfair_lock_lock(&lock); silent = on; os_unfair_lock_unlock(&lock); if on { hush() } }
    func holdPage(_ hold: Bool) { os_unfair_lock_lock(&lock); pageHeld = hold; os_unfair_lock_unlock(&lock) }
    func hush() { os_unfair_lock_lock(&lock); pageHeld = false; speech.removeAll(keepingCapacity: true); next = 0; os_unfair_lock_unlock(&lock) }

    private func speak() throws {
        let unit = try make(kAudioUnitSubType_DefaultOutput)
        mouth = unit
        try set(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!.streamDescription.pointee)
        try set(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, AURenderCallbackStruct(inputProc: { me, flags, _, _, count, out in
            guard let data = out?.pointee.mBuffers.mData?.assumingMemoryBound(to: Int16.self) else { return noErr }
            let some = Unmanaged<Voice>.fromOpaque(me).takeUnretainedValue().give(UnsafeMutableBufferPointer(start: data, count: Int(count)))
            if !some { flags.pointee.insert(.unitRenderAction_OutputIsSilence) }
            return noErr
        }, inputProcRefCon: Unmanaged.passUnretained(self).toOpaque()))
        try check(AudioUnitInitialize(unit))
        try check(AudioOutputUnitStart(unit))
    }
    /// The next bit of Riff's voice, on the audio thread. False when there is none.
    private func give(_ out: UnsafeMutableBufferPointer<Int16>) -> Bool {
        out.update(repeating: 0)
        guard os_unfair_lock_trylock(&lock) else { return false }
        defer { os_unfair_lock_unlock(&lock) }
        guard !pageHeld else { return false }
        let n = min(out.count, speech.count - next)
        guard n > 0 else { return false }
        speech.withUnsafeBufferPointer { out.baseAddress!.update(from: $0.baseAddress! + next, count: n) }
        next += n
        if played.count < 64 { played.append((now(), Self.level(UnsafeBufferPointer(out)))) }
        return true
    }

    #if RIFF_TEST
    /// Lets a test build open the microphone. Off unless a test asks.
    var real = false
    /// How often it would have opened the microphone.
    var attempts = 0
    private var clock: DispatchSourceTimer?
    /// Test builds open neither the microphone nor the speakers. This plays a 16 kHz clip as if he had said it, then silence.
    func pretend(_ clip: [Int16]) {
        var at = 0, out = [Int16](repeating: 0, count: 480)
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(20), leeway: .milliseconds(1))
        timer.setEventHandler { [self] in
            guard wanted else { return }
            _ = out.withUnsafeMutableBufferPointer { give($0) }
            let part = at + Self.chunk <= clip.count ? Array(clip[at..<at + Self.chunk]) : [Int16](repeating: 0, count: Self.chunk)
            at += Self.chunk
            part.withUnsafeBufferPointer(pass)
        }
        queue.async { [self] in clock?.cancel(); clock = timer; timer.resume() }
    }
    func pretendNoMore() { queue.async { [self] in clock?.cancel(); clock = nil } }
    #endif
}

/// Keeps Riff from hearing its own voice through the speakers. While Riff speaks, the server gets silence, unless the
/// microphone is clearly louder than Riff's echo. Then that's him: Riff goes quiet, and what he said so far is passed on.
/// With headphones there is no echo, so an ordinary voice gets through.
struct Gate {
    private var echo: Float = 0.5                    // microphone level per level played
    private var learned = 0, over = 0
    private var held: [(Data, Float)] = []

    mutating func pass(_ sound: Data, _ level: Float, _ riff: Float) -> (pieces: [(Data, Float)], cutIn: Bool) {
        guard riff > 0.002 else { over = 0; held = []; return ([(sound, level)], false) }
        let ratio = level / riff
        // Measure this room and volume first, then follow slow changes.
        if learned < 15 { echo = learned == 0 ? ratio : max(echo, ratio); learned += 1 }
        else if ratio > echo * 2, level > 0.012 { over += 1 }
        else { over = 0; echo += (ratio - echo) * (ratio > echo ? 0.1 : 0.01) }
        held.append((sound, level))
        if held.count > 12 { held.removeFirst() }
        guard over >= 3 else { return ([(Voice.quietChunk, 0)], false) }
        defer { over = 0; held = [] }
        return (held, true)
    }
}

/// Notices speech starting and stopping from loudness alone. Only for timing: the server decides what is speech.
struct Ear {
    private(set) var speaking = false
    private var floor: Float = 0.0015, loud = 0, quiet = 0
    /// True when speech starts.
    mutating func hear(_ level: Float) -> Bool {
        let over = level > max(floor * 3, 0.002)
        if !over { floor += (min(level, 0.03) - floor) * (level < floor ? 0.2 : 0.02) }
        if over { loud += 1; quiet = 0 } else { quiet += 1; if quiet > 3 { loud = 0 } }
        if speaking, quiet > 30 { speaking = false }
        guard !speaking, loud >= 3 else { return false }
        speaking = true
        return true
    }
}
