#!/usr/bin/env swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("safari-app-icon: \(message)\n".utf8))
  exit(1)
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
  fail("usage: safari-app-icon.swift <icon-source.png> <AppIcon.appiconset>")
}

let sourceURL = URL(fileURLWithPath: arguments[1])
let iconSetURL = URL(fileURLWithPath: arguments[2], isDirectory: true)
let contentsURL = iconSetURL.appendingPathComponent("Contents.json")

let canvas = 1024
/* macOS Big Sur 起的 App Icon 网格：1024 画布内容 824² 居中，连续圆角半径 185.4。 */
let contentInset = 100
let contentSide = 824
let cornerRadius = 185.4
let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

guard
  let source = CGImageSourceCreateWithURL(sourceURL as CFURL, nil),
  let artwork = CGImageSourceCreateImageAtIndex(source, 0, nil)
else {
  fail("cannot read \(sourceURL.path)")
}
guard artwork.width == canvas, artwork.height == canvas else {
  fail("source must be \(canvas)x\(canvas), got \(artwork.width)x\(artwork.height)")
}

struct Variant {
  let filename: String
  let pixels: Int
}

guard
  let contentsData = try? Data(contentsOf: contentsURL),
  let contents = try? JSONSerialization.jsonObject(with: contentsData) as? [String: Any],
  let images = contents["images"] as? [[String: Any]]
else {
  fail("cannot parse \(contentsURL.path)")
}

var variants: [Variant] = []
for image in images {
  guard
    let filename = image["filename"] as? String,
    let sizeText = image["size"] as? String,
    let scaleText = image["scale"] as? String,
    let side = Int(sizeText.split(separator: "x").first ?? ""),
    let scale = Int(scaleText.replacingOccurrences(of: "x", with: ""))
  else {
    fail("unexpected Contents.json image entry: \(image)")
  }
  variants.append(Variant(filename: filename, pixels: side * scale))
}
guard !variants.isEmpty else {
  fail("Contents.json lists no icon images")
}

func makeContext(pixels: Int) -> CGContext {
  guard let context = CGContext(
    data: nil,
    width: pixels,
    height: pixels,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else {
    fail("cannot create \(pixels)px context")
  }
  context.interpolationQuality = .high
  context.setShouldAntialias(true)
  return context
}

/* 先把官方源图放进系统图标网格：外缘透明边距被裁掉，深靛蓝渐变自然铺满 squircle。 */
let masterContext = makeContext(pixels: canvas)
let content = CGRect(
  x: CGFloat(contentInset),
  y: CGFloat(contentInset),
  width: CGFloat(contentSide),
  height: CGFloat(contentSide)
)
masterContext.addPath(CGPath(
  roundedRect: content,
  cornerWidth: CGFloat(cornerRadius),
  cornerHeight: CGFloat(cornerRadius),
  transform: nil
))
masterContext.clip()
masterContext.draw(artwork, in: CGRect(x: 0, y: 0, width: canvas, height: canvas))
guard let master = masterContext.makeImage() else {
  fail("cannot render master icon")
}

let pngType = UTType.png.identifier as CFString
for variant in variants where variant.pixels > 0 {
  let context = makeContext(pixels: variant.pixels)
  context.draw(master, in: CGRect(x: 0, y: 0, width: variant.pixels, height: variant.pixels))
  guard let image = context.makeImage() else {
    fail("cannot render \(variant.filename)")
  }
  let targetURL = iconSetURL.appendingPathComponent(variant.filename)
  guard
    let destination = CGImageDestinationCreateWithURL(targetURL as CFURL, pngType, 1, nil)
  else {
    fail("cannot write \(targetURL.path)")
  }
  CGImageDestinationAddImage(destination, image, nil)
  guard CGImageDestinationFinalize(destination) else {
    fail("cannot finalize \(targetURL.path)")
  }
}

print("safari-app-icon: rewrote \(variants.count) icons in \(iconSetURL.path)")
