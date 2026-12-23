import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedBuild } from "./history-e-build.mjs";

const project = fileURLToPath(new URL("../../", import.meta.url));
const args = process.argv.slice(2);
const valid = ["safari-icon", "safari-project", "types"];
assert.ok(args.length === 1 && valid.includes(args[0]), `usage: node tests/runtime/history-e-toolchain-check.mjs ${valid.join("|")}`);
const scratch = mkdtempSync(join(tmpdir(), "bilayer-history-e-tools-"));

function run(command, argv, options = {}) {
  const result = spawnSync(command, argv, { cwd: scratch, encoding: "utf8", timeout: 45_000, ...options });
  assert.ifError(result.error);
  return result;
}
function checked(command, argv, options) {
  const result = run(command, argv, options);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

function icon() {
  assert.equal(process.platform, "darwin", "D166 requires macOS Swift with ImageIO and CoreGraphics");
  const moduleCache = join(scratch, "swift-cache");
  const swift = (file, ...argv) => ["swift", "-module-cache-path", moduleCache, file, ...argv];
  const source = join(project, "extension/icons/icon-source.png");
  const iconScript = join(project, "scripts/safari-app-icon.swift");
  const reader = join(project, "tests/runtime/history-e-icon-reader.swift");
  const icons = join(scratch, "AppIcon.appiconset");
  mkdirSync(icons);
  const declarations = [16, 32, 128, 256, 512].flatMap((size) => [1, 2].map((scale) => ({
    filename: `icon-${size}@${scale}x.png`, idiom: "mac", size: `${size}x${size}`, scale: `${scale}x`, pixels: size * scale,
  })));
  const inputs = (images) => writeFileSync(join(icons, "Contents.json"), JSON.stringify({ images, info: { version: 1 } }));
  inputs(declarations.toReversed());
  for (const [file, reason] of [[join(scratch, "absent.png"), /cannot read/], [join(project, "extension/icons/icon-512.png"), /source must be 1024x1024/]]) {
    const invalid = run("xcrun", swift(iconScript, file, icons));
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, reason);
    assert.deepEqual(readdirSync(icons), ["Contents.json"], "invalid input must not emit a partial icon set");
  }
  const inspect = (files) => checked("xcrun", swift(reader, ...files)).trim().split("\n").map((line) => JSON.parse(line));
  const [original] = inspect([source]);
  assert.equal(original.width, 1024);
  assert.equal(original.height, 1024);
  for (const order of [declarations.toReversed(), declarations]) {
    inputs(order);
    checked("xcrun", swift(iconScript, source, icons));
    assert.deepEqual(readdirSync(icons).toSorted(), ["Contents.json", ...declarations.map(({ filename }) => filename)].toSorted());
    const observed = inspect(declarations.map(({ filename }) => join(icons, filename)));
    for (const [index, { width, height, pixels, whiteInOuterBand }] of observed.entries()) {
      const { pixels: expected } = declarations[index];
      assert.equal(width, expected);
      assert.equal(height, expected);
      assert.ok(pixels.slice(0, 8).every((rgba) => rgba[3] <= 4), `${expected}px transparent outer margin`);
      assert.ok(pixels.slice(8).every((rgba) => rgba[3] >= (expected === 16 ? 180 : 245)), `${expected}px opaque artwork ${JSON.stringify(pixels.slice(8))}`);
      const originalWhite = original.whiteInOuterBand * (expected / 1024) ** 2;
      assert.ok(whiteInOuterBand <= Math.ceil(originalWhite) + 2, `${expected}px added opaque white surround (${whiteInOuterBand} vs ${originalWhite})`);
      if (expected === 1024) assert.deepEqual(pixels.slice(8), original.pixels.slice(8), "master interior preserves source colors");
    }
  }
  console.log("D166 1a24b53a: ten declared variants, source colors and transparency verified in declaration order and reverse");
}

function safariProject() {
  assert.equal(process.platform, "darwin", "D166 converter requires macOS Xcode");
  const build = isolatedBuild();
  try {
    const output = build.build("safari");
    const bins = join(build.root, "headless-bin");
    mkdirSync(bins);
    writeFileSync(join(bins, "xcrun"), `#!/bin/bash
if [[ "$1" == safari-web-extension-converter ]]; then
  exec /usr/bin/xcrun "$@" --no-open --no-prompt
fi
exec /usr/bin/xcrun "$@"
`, { mode: 0o700 });
    build.run("bash", ["scripts/create-safari-project.sh"], { PATH: `${bins}:${process.env.PATH}` });
    const root = join(build.root, "SafariApp", "Bilayer");
    const iconSet = join(root, "Bilayer", "Assets.xcassets", "AppIcon.appiconset");
    const { images } = JSON.parse(readFileSync(join(iconSet, "Contents.json"), "utf8"));
    const variants = images.filter(image => image.filename);
    assert.equal(variants.length, 10);
    const inspect = (...files) => build.run("xcrun", ["swift", "-module-cache-path", join(scratch, "swift-cache"),
      join(project, "tests/runtime/history-e-icon-reader.swift"), ...files]).trim().split("\n").map(JSON.parse);
    const rendered = inspect(...variants.map(image => join(iconSet, image.filename)));
    const dimensions = rendered.map((image, index) => {
      const expected = Number(variants[index].size.split("x")[0]) * Number(variants[index].scale.replace("x", ""));
      assert.deepEqual([image.width, image.height], [expected, expected]);
      assert.ok(image.pixels.slice(0, 8).every(pixel => pixel[3] <= 4), `${expected}px has an opaque outer margin`);
      assert.ok(image.pixels.slice(8).every(pixel => pixel[3] >= 180), `${expected}px artwork missing`);
      return expected;
    });
    assert.deepEqual(dimensions.toSorted((a, b) => a - b), [16, 32, 32, 64, 128, 256, 256, 512, 512, 1024]);
    const manifest = JSON.parse(readFileSync(join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.icons[1024], "icons/icon-source.png");
    const original = readFileSync(join(project, "extension/icons/icon-source.png"));
    assert.deepEqual(readFileSync(join(output, manifest.icons[1024])), original);
    const derived = join(scratch, "DerivedData");
    build.run("xcodebuild", ["-project", join(root, "Bilayer.xcodeproj"), "-scheme", "Bilayer", "-configuration", "Debug",
      "-destination", "generic/platform=macOS", "-derivedDataPath", derived, "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO",
      "REGISTER_APP_GROUPS=NO", "-quiet", "build"]);
    const host = join(derived, "Build/Products/Debug/Bilayer.app/Contents");
    const [appex] = readdirSync(join(host, "PlugIns")).filter(file => file.endsWith(".appex"));
    assert.ok(appex, "unsigned host app must contain its extension");
    const resources = join(host, "PlugIns", appex, "Contents/Resources");
    const list = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();
    const expectedFiles = list(output);
    assert.deepEqual(list(resources), expectedFiles, "extension resource inventory must match the WXT audit input");
    for (const file of expectedFiles) assert.ok(readFileSync(join(resources, file)).equals(readFileSync(join(output, file))), file);
    assert.deepEqual(readFileSync(join(resources, manifest.icons[1024])), original);
    const [variant] = inspect(join(host, "Resources/AppIcon.icns"));
    assert.ok(variant.width >= 16 && variant.height === variant.width);
    assert.ok(variant.pixels.slice(0, 8).every(pixel => pixel[3] <= 4), "compiled app icon corners must remain transparent");
    console.log(`D166 converter and unsigned app: ${variants.length} rendered variants, ${expectedFiles.length} matching extension resources, transparent compiled ICNS.`);
  } finally { build.dispose(); }
}

function types() {
  const local = path => join(project, path);
  for (const path of ["package.json", "tsconfig.json", "vue.d.ts", "wxt.config.ts", "vitest.config.ts", "entrypoints", "extension", "ui", "scripts"]) {
    cpSync(local(path), join(scratch, path), { recursive: true, filter: (file) => !/(?:^|[/\\])(?:node_modules|\.wxt|\.output)(?:[/\\]|$)/.test(file.slice(project.length)) });
  }
  mkdirSync(join(scratch, "tests/runtime"), { recursive: true });
  cpSync(local("tests/runtime/helpers"), join(scratch, "tests/runtime/helpers"), { recursive: true });
  symlinkSync(local("node_modules"), join(scratch, "node_modules"), "junction");
  assert.ok(!readdirSync(scratch).includes(".wxt"));
  const env = { ...process.env, BILAYER_BUILD_TIME: "2026-01-01T00:00:00Z", BILAYER_GIT_SHA: "1234567" };
  checked("npm", ["run", "postinstall"], { env });
  checked("npm", ["run", "typecheck"], { env });
  console.log("D169 2c1800ef 467e6d95 596fcaa5 c4bf8335: clean WXT prepare and root, app, test typechecks passed");
}
try {
  if (args[0] === "safari-icon") icon();
  else if (args[0] === "safari-project") safariProject();
  else types();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
