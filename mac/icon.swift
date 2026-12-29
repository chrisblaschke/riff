// Draws Riff.iconset. Usage: icon <output folder>
import AppKit
let out = CommandLine.arguments[1]
for (points, scale) in [16, 32, 128, 256, 512].flatMap({ [($0, 1), ($0, 2)] }) {
    let px = CGFloat(points * scale)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(px), pixelsHigh: Int(px), bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let box = NSRect(x: px * 0.1, y: px * 0.1, width: px * 0.8, height: px * 0.8)
    NSGradient(starting: NSColor(red: 0.16, green: 0.17, blue: 0.22, alpha: 1), ending: NSColor(red: 0.07, green: 0.07, blue: 0.10, alpha: 1))!
        .draw(in: NSBezierPath(roundedRect: box, xRadius: px * 0.18, yRadius: px * 0.18), angle: -90)
    NSColor(red: 1.0, green: 0.62, blue: 0.27, alpha: 1).setFill()
    for (i, h) in [0.16, 0.34, 0.48, 0.26, 0.40, 0.18].enumerated() {
        let w = px * 0.055, x = px * (0.5 + (Double(i) - 2.5) * 0.095) - w / 2
        NSBezierPath(roundedRect: NSRect(x: x, y: px * (0.5 - h / 2), width: w, height: px * h), xRadius: w / 2, yRadius: w / 2).fill()
    }
    try! rep.representation(using: .png, properties: [:])!
        .write(to: URL(fileURLWithPath: "\(out)/icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"))
}
