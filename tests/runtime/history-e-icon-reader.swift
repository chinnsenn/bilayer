import CoreGraphics
import Foundation
import ImageIO

for path in CommandLine.arguments.dropFirst() {
    let url = URL(fileURLWithPath: path)
    guard let input = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(input, 0, nil),
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                  bytesPerRow: image.width * 4, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
          let data = context.data?.assumingMemoryBound(to: UInt8.self) else {
        fatalError("Could not decode \(path)")
    }
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    let fractions: [(Double, Double)] = [(0, 0), (0.99, 0), (0, 0.99), (0.99, 0.99),
        (0.5, 0.03), (0.03, 0.5), (0.5, 0.97), (0.97, 0.5),
        (0.5, 0.18), (0.18, 0.5), (0.5, 0.82), (0.82, 0.5), (0.5, 0.5)]
    let pixels = fractions.map { (fx, fy) in
        let index = Int(fy * Double(image.height)) * context.bytesPerRow + Int(fx * Double(image.width)) * 4
        return Array(UnsafeBufferPointer(start: data + index, count: 4)).map(Int.init)
    }
    var white = 0
    for y in 0..<image.height {
        for x in 0..<image.width {
            let px = Double(x) / Double(image.width), py = Double(y) / Double(image.height)
            guard px < 0.22 || px > 0.78 || py < 0.22 || py > 0.78 else { continue }
            let index = y * context.bytesPerRow + x * 4
            if data[index + 3] > 240 && data[index] > 235 && data[index + 1] > 235 && data[index + 2] > 235 { white += 1 }
        }
    }
    let report: [String: Any] = ["width": image.width, "height": image.height, "pixels": pixels, "whiteInOuterBand": white]
    print(String(decoding: try JSONSerialization.data(withJSONObject: report), as: UTF8.self))
}
