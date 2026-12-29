import AppKit
import ApplicationServices
import AVFoundation
import Carbon
import CoreAudio
import ScreenCaptureKit

/// Checks that use each permission for real. macOS can report a switch as on after the approval stops applying.
enum Check {
    enum Result {
        case worked(String), failed(String)
        case skipped(String)  // couldn't be tried right now, which says nothing about the permission
    }

    static var locked: Bool {
        (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
    }

    /// Reads the Dock, which is always running, through Accessibility.
    static func readControl() -> Result {
        guard let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else { return .skipped("the Dock isn't running") }
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(dock.processIdentifier), kAXChildrenAttribute as CFString, &value)
        return error == .success ? .worked("read the Dock") : .failed("Reading other apps failed (\(error.rawValue)).")
    }

    private static let mark: Int64 = 0x52494646
    private static var caught = false

    /// Sends one tagged F20 key-up and catches it before any app sees it. Proves sending and listening.
    @MainActor static func sendInput() async -> Result {
        if IsSecureEventInputEnabled() { return .skipped("a password field is focused") }
        caught = false
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                          eventsOfInterest: 1 << CGEventType.keyUp.rawValue, callback: { _, _, event, _ in
            guard event.getIntegerValueField(.eventSourceUserData) == Check.mark else { return Unmanaged.passUnretained(event) }
            Check.caught = true
            return nil
        }, userInfo: nil) else { return .failed("Listening for input failed.") }
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_F20), keyDown: false)
        event?.setIntegerValueField(.eventSourceUserData, value: mark)
        event?.post(tap: .cgSessionEventTap)
        for _ in 0..<20 where !caught { try? await Task.sleep(for: .milliseconds(25)) }
        CFMachPortInvalidate(tap)
        CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        return caught ? .worked("sent and caught a key press") : .failed("Sending a key press failed.")
    }

    /// Takes one tiny screenshot in memory. Using this at least every 30 days also keeps macOS from asking again.
    static func captureScreen() async -> Result {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first else { return .skipped("no display is on") }
            let config = SCStreamConfiguration()
            config.width = 64
            config.height = 40
            let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: config)
            return .worked("took a \(image.width)x\(image.height) screenshot")
        } catch {
            return .failed("A screenshot failed (\((error as NSError).code)).")
        }
    }

    /// Records a moment from the built-in microphone, so Bluetooth headphones don't switch to call quality.
    static func recordMicrophone() async -> Result {
        #if RIFF_TEST
        return .skipped("test builds leave the microphone alone")
        #else
        let devices = AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone], mediaType: .audio, position: .unspecified).devices
        guard let device = devices.first(where: { $0.transportType == Int32(bitPattern: kAudioDeviceTransportTypeBuiltIn) }) else { return .skipped("no built-in microphone") }
        // Someone else is recording or on a call. Stay out of the way; the permission can be checked later.
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyDeviceIsRunningSomewhere, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var id = AudioDeviceID(0), uid = device.uniqueID as CFString, busy = UInt32(0), size = UInt32(4)
        var find = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyTranslateUIDToDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &find, UInt32(MemoryLayout<CFString>.size), &uid, &size, &id)
        size = 4
        if id != 0, AudioObjectGetPropertyData(id, &address, 0, nil, &size, &busy) == noErr, busy != 0 { return .skipped("another app is using the microphone") }
        do {
            let session = AVCaptureSession(), output = AVCaptureAudioDataOutput(), listener = Listener()
            session.addInput(try AVCaptureDeviceInput(device: device))
            output.setSampleBufferDelegate(listener, queue: DispatchQueue(label: "riff.mic"))
            session.addOutput(output)
            session.startRunning()
            for _ in 0..<60 where !listener.heard { try? await Task.sleep(for: .milliseconds(50)) }
            session.stopRunning()
            return listener.heard ? .worked("recorded from \(device.localizedName)") : .failed("The microphone sent no sound.")
        } catch {
            return .failed("The microphone didn't open (\((error as NSError).code)).")
        }
        #endif
    }

    private final class Listener: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
        var heard = false
        func captureOutput(_ output: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from connection: AVCaptureConnection) {
            if CMSampleBufferGetNumSamples(buffer) > 0 { heard = true }
        }
    }
}
