import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "vitest";
import { gte, minVersion, satisfies } from "semver";
import { parse as parseSelector } from "css-what";
import { version as viteVersion } from "vite";
import { assertChangelogVersion } from "../../scripts/versioning.mjs";
import { auditSafariApp } from "../../scripts/audit-safari-app.mjs";
import { auditDistribution, auditPlaybackAccess } from "../../scripts/check.mjs";
import { assertNoPreviewArtifacts } from "../../scripts/check-preview.mjs";
import { packageChromeExtension } from "../../scripts/package-chrome.mjs";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";
import { auditPackagedFonts, collectNoticeEntries } from "../../scripts/notice-html.mjs";
import { assertInstalledPluginPaths, parsePluginPaths } from "../../scripts/safari-registration.mjs";
import { artifactName, formatBuildStamp, resolveBuildTime, toBuildNumber } from "../../scripts/build-metadata.mjs";
import { createExtensionOutput, extensionRoot, listFiles, projectRoot, temporaryDirectory, version } from "./helpers/packageFixture.mjs";

const buildNumber = "202612170801";
const bundleId = "org.example.history";
const teamId = "HISTORY123";
const appGroup = `${teamId}.${bundleId}`;
const cli = (path, args, options = {}) => spawnSync(process.execPath, [path, ...args], { encoding: "utf8", ...options });
const plist = (values) => `<?xml version="1.0"?><plist version="1.0"><dict>${Object.entries(values)
  .map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join("")}</dict></plist>`;

function appFixture(context) {
  const directory = temporaryDirectory(context, "bilayer-history-d-app-");
  const appPath = join(directory, "Bilayer.app");
  const appexPath = join(appPath, "Contents/PlugIns/Bilayer Extension.appex");
  const outputDir = join(directory, "output");
  const resources = join(appexPath, "Contents/Resources");
  mkdirSync(outputDir);
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(outputDir, "manifest.json"), JSON.stringify({ version }));
  writeFileSync(join(outputDir, "background.js"), "void 0;\n");
  cpSync(outputDir, resources, { recursive: true });
  function writeInfo(path, number) {
    const host = path === appPath;
    const identifier = host ? bundleId : `${bundleId}.Extension`;
    writeFileSync(join(path, "Contents/Info.plist"), plist({
      CFBundleIdentifier: identifier, CFBundleShortVersionString: version, LSMinimumSystemVersion: "13.3",
      ...(number === undefined ? {} : { CFBundleVersion: number }),
      ...(host ? { SafariExtensionBundleIdentifier: `${bundleId}.Extension` } : {}),
    }));
  }
  const options = { appPath, outputDir, expectedBundleId: bundleId, expectedTeamId: teamId, expectedVersion: version,
    readCodeSignature: () => `Authority=Apple Development: Fixture\nTeamIdentifier=${teamId}\n`,
    readEntitlements: () => `<key>com.apple.security.application-groups</key><array><string>${appGroup}</string></array>` };
  writeInfo(appPath, buildNumber);
  writeInfo(appexPath, buildNumber);
  return { directory, appPath, appexPath, resources, writeInfo, options };
}

test("D123 80aacde checkout aliases execute the Safari CLI and both bundles independently require build numbers", (context) => {
  const fixture = appFixture(context);
  const alias = join(fixture.directory, "checkout alias");
  symlinkSync(projectRoot, alias, "junction");
  for (const root of [projectRoot, alias]) {
    const result = cli(join(root, "scripts/build-metadata.mjs"), ["stamp"], {
      env: { ...process.env, BILAYER_BUILD_TIME: "2026-12-17T17:01:15+09:00" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "20261217.0801");
    const missing = cli(join(root, "scripts/audit-safari-app.mjs"), []);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /path is required/);
  }
  for (const host of [undefined, "", buildNumber]) for (const extension of [undefined, "", buildNumber, "202612170802"]) {
    fixture.writeInfo(fixture.appPath, host);
    fixture.writeInfo(fixture.appexPath, extension);
    const audit = () => auditSafariApp(fixture.options);
    if (host && host === extension) assert.equal(audit().version, version);
    else assert.throws(audit, !host || !extension ? /must each declare CFBundleVersion/ : /build number/);
  }
});

test("D133 7d51a40 01c28cf release dates and version agreement are checked on the first release heading", (context) => {
  for (const year of [1999, 2000, 2024, 2025, 2100]) {
    for (const month of [2, 4, 12]) for (const day of [0, 1, 28, 29, 30, 31, 32]) {
      const heading = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const leap = year % 400 === 0 || year % 100 !== 0 && year % 4 === 0;
      const days = month === 2 ? 28 + Number(leap) : month === 4 ? 30 : 31;
      const changelog = `# Changelog\n\n## 3.6.1 (${heading})\n\n## 3.6.0 (1998-04-20)\n`;
      const check = () => assertChangelogVersion(changelog, "3.6.1", { requireReleaseDate: true });
      if (day >= 1 && day <= days) assert.doesNotThrow(check, heading);
      else assert.throws(check, /release date.*invalid/, heading);
      assert.throws(() => assertChangelogVersion(changelog, "3.6.0", { requireReleaseDate: true }), /does not match/);
    }
  }
  const root = temporaryDirectory(context, "bilayer-history-d-release-");
  mkdirSync(join(root, "scripts"));
  for (const script of ["assert-release-version.sh", "versioning.mjs"]) {
    cpSync(join(projectRoot, "scripts", script), join(root, "scripts", script));
  }
  const releaseVersion = "3.6.1";
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: releaseVersion }));
  for (const date of ["2024-02-29", "2025-02-29", "unreleased"]) {
    writeFileSync(join(root, "CHANGELOG.md"), `# Changelog\n\n## ${releaseVersion} (${date})\n`);
    for (const tag of [`v${releaseVersion}`, `${releaseVersion}`, "v3.6.0"]) {
      const result = spawnSync("bash", [join(root, "scripts/assert-release-version.sh"), tag], {
        cwd: root, env: { ...process.env, GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag" },
        encoding: "utf8",
      });
      assert.equal(result.status, date === "2024-02-29" && tag === `v${releaseVersion}` ? 0 : 1, result.stderr);
    }
  }
});

const playbackSites = ["https://www.youtube.com/*", "https://www.bilibili.com/*", "https://bilibili.com/*",
  "https://www.netflix.com/*", "https://netflix.com/*"];
const playbackResources = ["assets/*.woff2", "icons/icon-128.png", "bilibili-page-bridge.js", "netflix-page-bridge.js", "settings.html"];

test("D134 29b2bb9 every resource and origin pair survives regrouping and is required individually", (context) => {
  const dir = temporaryDirectory(context, "bilayer-history-d-playback-package-");
  createExtensionOutput(dir, { browser: "chrome" });
  const css = "content-scripts/bilayer.css";
  writeFileSync(join(dir, css), "");
  const contextScript = { js: ["content-scripts/bilayer.js"], css: [css], matches: playbackSites, run_at: "document_start" };
  const pairs = playbackSites.flatMap((origin) => playbackResources.map((resource) => ({ resources: [resource], matches: [origin] })));
  const audit = (entries, content_scripts = [contextScript]) => auditPlaybackAccess({ content_scripts,
    web_accessible_resources: entries }, { browser: "chrome", dir });
  audit(pairs.toReversed());
  audit([{ matches: playbackSites.toReversed(), resources: playbackResources.toReversed() }]);
  for (const [index, pair] of pairs.entries()) {
    assert.throws(() => audit(pairs.filter((_, i) => i !== index)), (error) =>
      error.message.endsWith(`missing grant for ${pair.resources[0]} on ${pair.matches[0]}`));
  }
  assert.throws(() => audit(pairs, [{ ...contextScript, world: "MAIN" }]), { code: "STATIC_MAIN_WORLD" });
  assert.throws(() => audit(pairs, [contextScript, { ...contextScript, matches: [playbackSites[0]] }]), /more than once/);
  assert.throws(() => audit([...pairs, { resources: ["settings.html"], matches: [playbackSites[0]],
    extension_ids: ["fixture-extension"] }]), { code: "WAR_EXTENSION_ID_GRANT" });
  assert.throws(() => audit([...pairs, { resources: ["youtube-page-bridge.js"], matches: [playbackSites[0]] }]), /unapproved value/);
  assert.throws(() => audit([...pairs, { resources: ["settings.html"], matches: ["https://unrelated.invalid/*"] }]), /unapproved value/);
  assertNoPreviewArtifacts(dir);
  writeFileSync(join(dir, "preview-translation-live.html"), "<!doctype html><title>Preview</title>");
  assert.throws(() => assertNoPreviewArtifacts(dir), /preview/i);
});

test("D135 0645cbe 14d937e 95c5c0e c1f53d7 f3fbbd3 signed app and installed registration reject single-sided mismatches", (context) => {
  const fixture = appFixture(context);
  for (const target of [fixture.appPath, fixture.appexPath]) {
    for (const malformed of [`<key>com.apple.security.application-groups.extra</key><array><string>${appGroup}</string></array>`,
      `<key>com.apple.security.application-groups</key><array><string>${appGroup}.backup</string></array>`]) {
      assert.throws(() => auditSafariApp({ ...fixture.options,
        readEntitlements: (path) => path === target ? malformed : fixture.options.readEntitlements(path),
      }), /does not declare app group/);
    }
    assert.throws(() => auditSafariApp({ ...fixture.options,
      readCodeSignature: (path) => path === target ? "Authority=Apple Development: Fixture\nTeamIdentifier=OTHER\n"
        : fixture.options.readCodeSignature(path),
    }), /TeamIdentifier/);
  }
  assert.equal(auditSafariApp(fixture.options).teamId, teamId);
  const wanted = "/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
  const other = "/Users/fixture/Checkout (old)/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
  const id = `${bundleId}.Extension`;
  for (const installed of [false, true]) for (const foreign of [false, true]) {
    const registrations = [
      ...(installed ? [wanted, wanted] : []),
      ...(foreign ? [other] : []),
    ];
    const rows = registrations.map((path, index) => `${index % 2 ? "-" : "+"} ${id}(${index + 1}.0.0)\n    ${path}\n`);
    for (const input of [rows.join(""), rows.toReversed().join("").replaceAll("\n", "\r\n")]) {
      const paths = parsePluginPaths(input, id);
      assert.deepEqual(paths.toSorted(), [...new Set(registrations)].toSorted());
      if (installed && !foreign) assert.doesNotThrow(() => assertInstalledPluginPaths(paths, wanted));
      else assert.throws(() => assertInstalledPluginPaths(paths, wanted), /扩展必须仅登记/);
    }
  }
  writeFileSync(join(fixture.resources, "background.js"), "void 1;\n");
  assert.throws(() => auditSafariApp(fixture.options), /resource differs/);
});

test("D136 29b2bb9 957b043 shipped font bytes and license survive rebundling under valid hashed names", (context) => {
  const dir = temporaryDirectory(context, "bilayer-history-d-fonts-");
  const fontDir = join(projectRoot, "ui/src/assets/fonts");
  const noticePath = join(dir, "src/settings/third-party-notices.html");
  mkdirSync(dirname(noticePath), { recursive: true });
  mkdirSync(join(dir, "assets"));
  cpSync(join(extensionRoot, "src/settings/third-party-notices.html"), noticePath);
  const sources = listFiles(fontDir).filter((name) => name.endsWith(".woff2"));
  assert.equal(sources.length, 4);
  const audit = () => auditPackagedFonts(projectRoot, dir, listFiles(dir));
  for (const name of sources) cpSync(join(fontDir, name), join(dir, "assets", name.replace(".woff2", "-first.woff2")));
  audit();
  for (const name of sources) {
    const original = join(dir, "assets", name.replace(".woff2", "-first.woff2"));
    const emitted = join(dir, "assets", name.replace(".woff2", "-renamed.woff2"));
    renameSync(original, emitted);
    audit();
    const bytes = readFileSync(emitted);
    try {
      bytes[bytes.length - 1] ^= 1;
      writeFileSync(emitted, bytes);
      assert.throws(audit, /SHA-256/);
      writeFileSync(emitted, bytes.subarray(0, -1));
      assert.throws(audit, /bytes/);
    } finally {
      cpSync(join(fontDir, name), emitted);
    }
  }
  audit();
  rmSync(noticePath);
  assert.throws(audit, /third-party-notices\.html/);
});

test("D136 29b2bb9 957b043 source icon is accepted only for Safari and must match the maintained bytes", (context) => {
  const root = temporaryDirectory(context, "bilayer-history-d-icons-");
  const dir = join(root, "extension");
  const firefox = createExtensionOutput(dir, { browser: "firefox" });
  const icons = Object.fromEntries([16, 32, 48, 96, 128, 256, 512].map((size) => [size, `icons/icon-${size}.png`]));
  const sourceIcon = "icons/icon-source.png";
  const shipped = join(dir, sourceIcon);
  const safari = { icons: { ...icons, 1024: sourceIcon } };
  const chromium = { icons, minimum_chrome_version: "111" };
  const auditSafari = () => auditDistribution(safari, { browser: "safari", dir });
  for (const [browser, manifest] of [["chrome", chromium], ["firefox", { ...firefox, icons }]]) {
    const audit = () => auditDistribution(manifest, { browser, dir });
    audit();
    assert.throws(auditSafari, /missing file.*icon-source/);
    cpSync(join(extensionRoot, sourceIcon), shipped);
    auditSafari();
    assert.throws(audit, /icon-source\.png must not be included/);
    const bytes = readFileSync(shipped);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(shipped, bytes);
    assert.throws(auditSafari, /bytes differ/);
    rmSync(shipped);
    audit();
  }
});

const require = createRequire(import.meta.url);
const projectManifest = require("../../package.json");
const lockfile = require("../../package-lock.json");

function assertResolved(name, installed, floor, declared) {
  assert.ok(typeof declared === "string" && declared.length > 0, `${name} must be directly declared`);
  const minimumDeclared = minVersion(declared);
  assert.ok(minimumDeclared && satisfies(minimumDeclared, `>=${floor}`), `${name} declaration ${declared} allows versions below ${floor}`);
  const locked = lockfile.packages[`node_modules/${name}`]?.version;
  for (const [origin, actual] of [["installed", installed], ["lockfile", locked]]) {
    assert.ok(satisfies(actual, `>=${floor}`), `${name} ${origin} version ${actual} does not meet ${floor}`);
    assert.ok(satisfies(actual, declared), `${name} ${origin} version ${actual} is outside ${declared}`);
  }
}

test("D137 61cfe9a a18659e e91b40c declared, installed and locked Vite versions respect the security floor", () => {
  assertResolved("vite", viteVersion, "8.3.7", projectManifest.devDependencies.vite);
});

test("D138 61cfe9a a18659e e91b40c update comparison dependency resolves the same patched version as its notice", () => {
  const installed = require("semver/package.json").version;
  assertResolved("semver", installed, "7.8.6", projectManifest.dependencies.semver);
  const notice = collectNoticeEntries(projectRoot).find(({ title }) => title === "semver (ISC)");
  assert.match(notice.description, new RegExp(`\\b${installed.replaceAll(".", "\\.")}\\b`));
  for (const base of ["1.0.0", "1.0.10", "2.5.0"]) {
    for (const [previous, next] of [[`${base}-rc.9`, `${base}-rc.10`], [`${base}-rc.10`, base]]) {
      assert.equal(gte(previous, next), false);
      assert.equal(gte(next, previous), true);
    }
    assert.equal(gte(`${base}+new`, `${base}+old`), true);
    assert.equal(gte(`${base}+old`, `${base}+new`), true);
  }
});

test("D139 61cfe9a a18659e e91b40c selector fixture has a direct patched parser and preserves group structure", () => {
  const entry = require.resolve("css-what");
  let directory = dirname(entry);
  let manifest;
  while (directory !== dirname(directory)) {
    try {
      const candidate = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      if (candidate.name === "css-what") { manifest = candidate; break; }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    directory = dirname(directory);
  }
  assert.ok(manifest, "resolved CSS selector parser requires package metadata");
  assertResolved("css-what", manifest.version, "8.1.0", projectManifest.devDependencies["css-what"]);
  for (const separator of [",", ", ", " ,\n"]) {
    const selectors = ["#player", '.row[data-label="one,two"]', ":is(button, a)"];
    assert.deepEqual(parseSelector(selectors.join(separator)), selectors.map((selector) => parseSelector(selector)[0]));
  }
  assert.throws(() => parseSelector(".row,,button"));
});

test("D143 5a2d2fc UTC-derived artifact identities are invariant across offset and epoch encodings", () => {
  for (const day of ["2024-02-29", "2026-01-01", "2026-12-31"]) for (const minute of [0, 1, 59]) {
    const mm = String(minute).padStart(2, "0");
    const utc = `${day}T08:${mm}:59Z`;
    const seconds = String(Date.parse(utc) / 1000);
    const oracle = `${day.replaceAll("-", "")}.08${mm}`;
    for (const env of [{ BILAYER_BUILD_TIME: utc }, { BILAYER_BUILD_TIME: `${day}T17:${mm}:59+09:00` },
      { BILAYER_BUILD_TIME: `${day}T03:${mm}:59-05:00`, SOURCE_DATE_EPOCH: "1" }, { SOURCE_DATE_EPOCH: seconds }]) {
      const stamp = formatBuildStamp(resolveBuildTime({ env, now: new Date(0) }));
      assert.equal(stamp, oracle);
      assert.equal(toBuildNumber(stamp), oracle.replace(".", ""));
      assert.equal(artifactName("1.2.3", stamp, "-chrome.zip"), `Bilayer-1.2.3-build.${oracle}-chrome.zip`);
    }
    assert.throws(() => resolveBuildTime({ env: { BILAYER_BUILD_TIME: utc.slice(0, -1) } }), /time zone/);
    assert.throws(() => resolveBuildTime({ env: { SOURCE_DATE_EPOCH: utc } }), /epoch seconds/);
  }
});

test("D143 5a2d2fc changing archive metadata inputs cannot rewrite source or staged build identities", (context) => {
  const root = temporaryDirectory(context, "bilayer-history-d-archive-");
  for (const [browser, pack, suffix] of [["chrome", packageChromeExtension, "-chrome.zip"],
    ["firefox", packageFirefoxExtension, "-firefox.xpi"]]) {
    const sourceDir = join(root, `source-${browser}`);
    mkdirSync(sourceDir);
    const manifest = { version, ...(browser === "chrome" ? { version_name: `${version}+20240229.2359.1111111` } : {}) };
    const sourceFiles = new Map([["manifest.json", Buffer.from(JSON.stringify(manifest))],
      ["background.js", Buffer.from("void 0;\n")]]);
    for (const [name, bytes] of sourceFiles) writeFileSync(join(sourceDir, name), bytes);
    for (const [stamp, time, sha] of [["20240229.2359", "2024-02-29T18:59:45-05:00", "2222222"],
      ["20240301.0000", "2024-03-01T09:00:15+09:00", "3333333"]]) {
      const stagingDir = join(root, `stage-${browser}`);
      const archivePath = join(root, `Bilayer-${version}-build.${stamp}${suffix}`);
      const actual = pack({ sourceDir, stagingDir, archivePath, env: { BILAYER_BUILD_TIME: time, BILAYER_GIT_SHA: sha } });
      assert.equal(actual.buildStamp, stamp);
      for (const [name, bytes] of sourceFiles) {
        const entry = spawnSync("unzip", ["-p", archivePath, name]);
        assert.equal(entry.status, 0, entry.stderr.toString());
        assert.deepEqual(entry.stdout, bytes);
        assert.deepEqual(readFileSync(join(sourceDir, name)), bytes);
        assert.deepEqual(readFileSync(join(stagingDir, name)), bytes);
      }
    }
  }
});
