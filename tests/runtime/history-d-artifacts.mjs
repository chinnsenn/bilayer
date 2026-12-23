import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { auditDistribution, auditHostPermissions, auditPlaybackAccess } from "../../scripts/check.mjs";
import { assertNoPreviewArtifacts } from "../../scripts/check-preview.mjs";
import { auditPackagedFonts } from "../../scripts/notice-html.mjs";
import { packageChromeExtension } from "../../scripts/package-chrome.mjs";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";
import { extensionRoot, listFiles, projectRoot, version } from "./helpers/packageFixture.mjs";

const [output = join(projectRoot, ".output"), mode = "artifacts"] = process.argv.slice(2);
const root = mkdtempSync(join(tmpdir(), "bilayer-history-d-artifacts-"));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const browsers = ["chrome", "firefox", "safari"];
const browserPermissions = { chrome: ["declarativeNetRequestWithHostAccess"], firefox: [], safari: ["nativeMessaging"] };
const playbackStylesheet = "content-scripts/bilayer.css";
const dictionary = "src/background/japanese_lexicon";
const notice = "src/settings/third-party-notices.html";
const command = (script, args, input) => spawnSync(process.execPath, [join(projectRoot, "scripts", script), ...args],
  { encoding: "utf8", input });

function unpack(browser, sourceDir) {
  const packageExtension = browser === "chrome" ? packageChromeExtension : packageFirefoxExtension;
  const archivePath = join(root, `${browser}.zip`);
  packageExtension({ sourceDir, stagingDir: join(root, `${browser}-stage`), archivePath });
  const names = execFileSync("unzip", ["-Z1", archivePath], { encoding: "utf8" }).trim().split("\n")
    .filter((name) => !name.endsWith("/"));
  const expected = listFiles(sourceDir);
  assert.equal(new Set(names).size, names.length, `${browser} archive contains duplicate paths`);
  assert.deepEqual(names.sort(), expected);
  const dir = join(root, browser);
  execFileSync("unzip", ["-q", archivePath, "-d", dir]);
  for (const name of expected) {
    assert.ok(readFileSync(join(dir, name)).equals(readFileSync(join(sourceDir, name))), `${browser} archive bytes: ${name}`);
  }
  return dir;
}

function verifyRuntime(dir, browser) {
  const manifest = readJson(join(dir, "manifest.json"));
  assert.equal(manifest.version, version);
  auditDistribution(manifest, { browser, dir });
  auditHostPermissions(manifest, { browser });
  auditPlaybackAccess(manifest, { browser, dir });
  assertNoPreviewArtifacts(dir);
  assert.deepEqual(listFiles(join(dir, "content-scripts")), ["bilayer.css", "bilayer.js"]);
  for (const { css } of manifest.content_scripts) assert.deepEqual(css, [playbackStylesheet]);
  assert.deepEqual(listFiles(dir).filter((file) => file.endsWith("-page-bridge.js")),
    ["bilibili-page-bridge.js", "netflix-page-bridge.js", "youtube-page-bridge.js"]);
  assert.deepEqual(manifest.permissions.toSorted(), ["activeTab", "scripting", "storage", ...browserPermissions[browser]].sort());
  return manifest;
}

function verifyExtraStylesheetRejected(dir, browser, manifest) {
  const unapproved = "content-scripts/extra.css";
  writeFileSync(join(dir, unapproved), "html { outline: 1px solid transparent; }\n");
  manifest.content_scripts[0].css.push(unapproved);
  assert.throws(() => auditPlaybackAccess(manifest, { browser, dir }), {
    message: `${browser}: content_scripts[0].css must list exactly ${playbackStylesheet}`,
  });
  console.log(`${browser}: D134 production playback audit rejects an extra packaged stylesheet`);
}

function verifyAssets(dir, browser) {
  const dictionaryDir = join(dir, dictionary);
  const manifestBytes = readFileSync(join(dictionaryDir, "manifest.json"));
  assert.ok(manifestBytes.equals(readFileSync(join(extensionRoot, dictionary, "manifest.json"))));
  const { pages } = JSON.parse(manifestBytes);
  assert.deepEqual(listFiles(dictionaryDir), ["manifest.json", ...Object.values(pages).map(({ file }) => file)].sort());
  for (const page of Object.values(pages)) {
    const bytes = readFileSync(join(dictionaryDir, page.file));
    assert.equal(bytes.length, page.bytes, `${browser}/${page.file} compressed size`);
    assert.equal(hash(bytes), page.sha256, `${browser}/${page.file} compressed digest`);
    assert.equal(gunzipSync(bytes).length, page.rawBytes, `${browser}/${page.file} decoded size`);
  }
  assert.deepEqual(readFileSync(join(dir, notice)), readFileSync(join(extensionRoot, notice)));
  auditPackagedFonts(projectRoot, dir, listFiles(dir));
  assert.equal(listFiles(join(dir, "icons")).includes("icon-source.png"), browser === "safari");
  console.log(`${browser}: D134 runtime/permission and D136 ${Object.keys(pages).length} shard, font, icon and notice checks passed`);
}

function verifyUnsignedSafari(outputDir) {
  const app = join(root, "Bilayer.app");
  const appex = join(app, "Contents", "PlugIns", "Bilayer Extension.appex");
  const resources = join(appex, "Contents", "Resources");
  const bundleId = "com.chinnsenn.bilayer";
  const extensionId = `${bundleId}.Extension`;
  const build = "202612170801";
  const hostInfo = join(app, "Contents", "Info.plist");
  const extensionInfo = join(appex, "Contents", "Info.plist");
  cpSync(outputDir, resources, { recursive: true });
  const plist = (values) => `<?xml version="1.0"?><plist version="1.0"><dict>${Object.entries(values)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join("")}</dict></plist>`;
  const writeInfo = (path, values) => writeFileSync(path, plist({ CFBundleShortVersionString: version,
    CFBundleVersion: build, LSMinimumSystemVersion: "13.3", ...values }));
  writeInfo(hostInfo, { CFBundleIdentifier: bundleId, SafariExtensionBundleIdentifier: extensionId });
  writeInfo(extensionInfo, { CFBundleIdentifier: extensionId });
  const args = [app, outputDir, build];
  const audit = (path, ...args) => command("audit-safari-app.mjs", [...args, path, outputDir, build]);
  const unsigned = audit(app, "--staging");
  assert.equal(unsigned.status, 0, unsigned.stderr);
  const signedGate = command("audit-safari-app.mjs", args);
  assert.equal(signedGate.status, 1, signedGate.stdout);
  assert.match(signedGate.stderr, /not signed|signature|bundle format/i);
  for (const [info, replacement, pattern] of [[hostInfo, { CFBundleIdentifier: "org.example.wrong" }, /host bundle identifier/],
    [extensionInfo, { CFBundleIdentifier: extensionId, CFBundleVersion: `${build}1` }, /host and appex build number/]]) {
    const original = readFileSync(info);
    writeInfo(info, replacement);
    const result = audit(app, "--staging");
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
    writeFileSync(info, original);
  }
  const resource = join(resources, "background.js");
  const original = readFileSync(resource);
  const changed = Buffer.from(original);
  changed[0] ^= 1;
  writeFileSync(resource, changed);
  const corrupt = audit(app, "--staging");
  assert.equal(corrupt.status, 1, corrupt.stdout);
  assert.match(corrupt.stderr, /resource differs from WXT output: background\.js/);
  writeFileSync(resource, original);
  assert.equal(audit(app, "--staging").status, 0);

  const installed = `/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex`;
  const record = (path) => `+ ${extensionId}(${version})\n    ${path}\n`;
  for (const [transcript, status] of [["", 1], [record(installed), 0], [record(appex), 1],
    [record(installed) + record(appex), 1]]) {
    const result = command("safari-registration.mjs", ["verify", extensionId, installed], transcript);
    assert.equal(result.status, status, result.stderr);
  }
  console.log("safari: D135 native staging CLI accepts matching WXT resources, rejects unsigned release, mismatched identities and resources; verify CLI rejects absent or foreign paths");
}

try {
  if (mode === "artifacts") {
    for (const browser of browsers) {
      const source = resolve(output, `${browser}-mv3`);
      const dir = browser === "safari" ? join(root, browser) : unpack(browser, source);
      if (browser === "safari") cpSync(source, dir, { recursive: true });
      const manifest = verifyRuntime(dir, browser);
      verifyAssets(dir, browser);
      verifyExtraStylesheetRejected(dir, browser, manifest);
    }
  } else if (mode === "native") {
    verifyUnsignedSafari(resolve(output, "safari-mv3"));
  } else {
    throw new Error(`Unknown probe mode: ${mode}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
