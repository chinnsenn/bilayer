import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageChromeExtension } from "../../scripts/package-chrome.mjs";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "bilayer-history-b-build-"));
const env = { ...process.env, BILAYER_BUILD_TIME: "2026-10-14T19:30:45Z" };
const run = (command, args, options = {}) => execFileSync(command, args, {
  cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options,
});
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const chromeFloor = "111";
const firefoxFloor = "140.0";
const macFloor = "13.3";
const output = (browser) => join(root, ".output", `${browser}-mv3`);

try {
  for (const file of ["package.json", "tsconfig.json", "wxt.config.ts", "entrypoints", "extension", "scripts", "ui"]) {
    cpSync(join(repository, file), join(root, file), { recursive: true });
  }
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"), "dir");
  for (const browser of ["chrome", "firefox", "safari"]) {
    run("npm", ["run", `build:${browser}`], { stdio: ["ignore", "inherit", "inherit"] });
    const manifest = json(join(output(browser), "manifest.json"));
    if (browser === "chrome") assert.equal(manifest.minimum_chrome_version, chromeFloor);
    if (browser === "firefox") assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, firefoxFloor);
    if (browser === "safari") continue;
    const pack = browser === "chrome" ? packageChromeExtension : packageFirefoxExtension;
    const archivePath = join(root, browser === "chrome" ? "chrome.zip" : "firefox.xpi");
    pack({ sourceDir: output(browser), stagingDir: join(root, `${browser}-stage`), archivePath, env });
    assert.deepEqual(JSON.parse(run("unzip", ["-p", archivePath, "manifest.json"])), manifest);
    console.log(`D063 ${browser}: built manifest and archive agree`);
  }
  if (process.argv.includes("--native")) {
    assert.equal(process.platform, "darwin", "native probe requires macOS with Xcode");
    const tools = join(root, "tools");
    mkdirSync(tools);
    writeFileSync(join(tools, "xcrun"), `#!/bin/bash
if [[ "$1" == safari-web-extension-converter ]]; then
  exec /usr/bin/xcrun "$@" --no-open --no-prompt
fi
exec /usr/bin/xcrun "$@"
`, { mode: 0o755 });
    const nativeEnv = { ...env, PATH: `${tools}:${env.PATH}` };
    run("/bin/bash", ["scripts/create-safari-project.sh"], { env: nativeEnv, stdio: ["ignore", "inherit", "inherit"] });
    const project = join(root, "SafariApp", "Bilayer", "Bilayer.xcodeproj");
    const buildDir = join(root, "native-build");
    const args = ["-project", project, "-scheme", "Bilayer", "-configuration", "Release", "-derivedDataPath", buildDir,
      "-destination", "generic/platform=macOS", "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO", "CODE_SIGN_IDENTITY=", "DEVELOPMENT_TEAM="];
    run("/usr/bin/xcodebuild", [...args, "-quiet", "build"], { env: nativeEnv, stdio: ["ignore", "inherit", "inherit"] });
    const host = join(buildDir, "Build", "Products", "Release", "Bilayer.app", "Contents");
    const extension = join(host, "PlugIns", "Bilayer Extension.appex", "Contents");
    for (const bundle of [host, extension]) {
      const plist = JSON.parse(run("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(bundle, "Info.plist")]));
      assert.equal(plist.LSMinimumSystemVersion, macFloor, bundle);
      assert.equal(existsSync(join(bundle, "_CodeSignature")), false, bundle);
    }
    assert.deepEqual(json(join(extension, "Resources", "manifest.json")), json(join(output("safari"), "manifest.json")));
    console.log(`D063 Safari: unsigned .app and .appex carry macOS ${macFloor}; packaged extension preserves manifest`);
  }
} finally {
  rmSync(root, { force: true, recursive: true });
}
