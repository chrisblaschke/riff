import CoreGraphics
import Foundation

/// Where a step acts: a control Riff reported, a control to look for, or a spot in a picture.
enum Place: Codable {
    case id(String)
    case find(String, role: String?)
    case spot(picture: String, x: Double, y: Double)
    /// For drawing: an item in the menu bar, by its path.
    case menu([String], app: String?)

    var isMenu: Bool { if case .menu = self { true } else { false } }
    private enum Keys: String, CodingKey { case find, role, picture, x, y, menu, app }
    init(from decoder: Decoder) throws {
        if let id = try? decoder.singleValueContainer().decode(String.self) { self = .id(id); return }
        let box = try decoder.container(keyedBy: Keys.self)
        if let text = try box.decodeIfPresent(String.self, forKey: .find) { self = .find(text, role: try box.decodeIfPresent(String.self, forKey: .role)); return }
        if let path = try box.decodeIfPresent([String].self, forKey: .menu) { self = .menu(path, app: try box.decodeIfPresent(String.self, forKey: .app)); return }
        self = .spot(picture: try box.decode(String.self, forKey: .picture), x: try box.decode(Double.self, forKey: .x), y: try box.decode(Double.self, forKey: .y))
    }
    func encode(to encoder: Encoder) throws {
        switch self {
        case .id(let id): var box = encoder.singleValueContainer(); try box.encode(id)
        case .find(let text, let role):
            var box = encoder.container(keyedBy: Keys.self)
            try box.encode(text, forKey: .find); try box.encodeIfPresent(role, forKey: .role)
        case .spot(let picture, let x, let y):
            var box = encoder.container(keyedBy: Keys.self)
            try box.encode(picture, forKey: .picture); try box.encode(x, forKey: .x); try box.encode(y, forKey: .y)
        case .menu(let path, let app):
            var box = encoder.container(keyedBy: Keys.self)
            try box.encode(path, forKey: .menu); try box.encodeIfPresent(app, forKey: .app)
        }
    }
}

struct Step: Codable {
    var act: String
    var on: Place?, from: Place?, to: Place?
    var text: String?, replace: Bool?       // type
    var keys: String?                       // keys, or held during a click
    var path: [String]?                     // menu
    var by: [Double]?                       // scroll: right, down, in points
    var app: String?, window: UInt32?       // open, switch, keys, menu, find
    var front: Bool?                        // may bring the window forward and use the real pointer
    var moving: Bool?                       // the picture is expected to change, as in a game
    var risky: Bool?                        // Astra says this sends, buys, deletes or changes security
    var what: String?                       // what it is and what will happen, for anything Riff can't read a name for
    var approval: String?
    var expect: String?                     // the label its control ID had when the server read it
    var count: Int?                         // repeat a click
    var command: String?, thread: Thread?   // command: its ID in the app's own list, and the T3 thread it's for
    /// For a step done without a model: it only runs while this app, and this window of it, are still in front.
    var focusPid: Int32?, focusWindow: UInt32?
    struct Thread: Codable { let environmentId: String, threadId: String }
    // burst: see Burst.swift
    var size: [Double]?, grid: [Double]?    // the area in a picture, and its columns and rows
    var hits: [[Double]]?, taps: [String]?  // clicks and drags, or keys
    var skip: Int?, perMinute: Double?      // how many are already done, and the speed
}

struct Work: Codable {
    var steps: [Step]
    var ifBusy: String?      // when the user uses the Mac: "stop" (default), "wait", or "continue" for background steps
    var perMinute: Double?   // action speed limit
    var keepGoing: Bool?     // carry on after a step that isn't done
}

struct Outcome: Codable {
    var step: Int, act: String, status: String
    var why: String?, how: String?
    var changed: [String]?
    var choices: [String]?        // the apps a spoken name could mean
    var tookFront: Bool?, windowRose: Bool?, movedPointer: Bool?, needsFront: Bool?
    var approval: String?
    var did: Int? = nil           // how much of a burst was sent
    var ms = 0.0, actMs: Double? = nil, waitedMs: Double? = nil   // in all, from acting to seeing it, and waiting for the user
}

struct Report: Codable {
    var status: String
    var outcomes: [Outcome]
    var left: Int                 // steps not tried
    var now: [String]?            // what differs in the window since Astra last read it
    var stoppedAfterMs: Double?   // from his input to Riff stopping
}
