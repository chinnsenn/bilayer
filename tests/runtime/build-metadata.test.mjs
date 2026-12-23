
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "vitest";
import * as metadata from "../../scripts/build-metadata.mjs";
import { fileURLToPath } from "node:url";
import {
  artifactName,
  formatBuildStamp,
  resolveBuildTime,
  toBuildNumber,
  versionName
} from "../../scripts/build-metadata.mjs";
import { packageChromeExtension } from "../../scripts/package-chrome.mjs";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const packagePath = join(projectRoot, "package.json");
const projectVersion = JSON.parse(readFileSync(packagePath, "utf8")).version;
const fixedEnv = { BILAYER_BUILD_TIME: "2026-10-14T19:30:45Z" };

test("Safari build and registration commands run through a checkout alias", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-cli-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const alias = join(root, "checkout");
  symlinkSync(projectRoot, alias, "junction");
  const run = (script, args, options = {}) => execFileSync(process.execPath, [join(alias, "scripts", script), ...args], { encoding: "utf8", ...options });

  const stamp = run("build-metadata.mjs", ["stamp"], { env: { ...process.env, ...fixedEnv } }).trim();
  assert.equal(stamp, "20261014.1930");
  assert.equal(run("build-metadata.mjs", ["number", stamp]).trim(), "202610141930");

  const id = "com.chinnsenn.bilayer.Extension";
  const installed = "/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
  assert.throws(() => run("safari-registration.mjs", ["verify", id, installed], { input: "" }), /扩展必须仅登记/);
  assert.throws(() => run("audit-safari-app.mjs", []), /path is required/);
});

// 合成 WXT 产物：打包器只读构建输出，因此这里不依赖 extension/ 的源树形状。
function writeBuildOutput(outputDir, browser) {
  mkdirSync(join(outputDir, "chunks"), { recursive: true });
  writeFileSync(join(outputDir, "background.js"), "(() => {})();\n");
  writeFileSync(join(outputDir, "chunks/runtime.js"), "export const runtime = 1;\n");
  writeFileSync(join(outputDir, "manifest.json"), `${JSON.stringify({
    manifest_version: 3,
    name: "Bilayer",
    version: projectVersion,
    ...(browser === "chrome" ? { version_name: `${projectVersion}+20261014.1930.4c8a31f` } : {}),
    background: browser === "firefox" ? { scripts: ["background.js"], persistent: false } : { service_worker: "background.js" },
    browser_specific_settings: { gecko: { id: "bilayer@senns-team.github.io" } }
  }, null, 2)}\n`);
  return outputDir;
}

test("build stamp is UTC YYYYMMDD.HHmm regardless of the offset in the input", () => {
  assert.equal(formatBuildStamp(resolveBuildTime({ env: fixedEnv })), "20261014.1930");
  // +08:00 的 03:30 即 UTC 前一天 19:30
  assert.equal(
    formatBuildStamp(resolveBuildTime({ env: { BILAYER_BUILD_TIME: "2026-10-15T03:30:00+08:00" } })),
    "20261014.1930"
  );
  assert.equal(formatBuildStamp(new Date(Date.UTC(2026, 0, 2, 3, 4))), "20260102.0304");
});

test("BILAYER_BUILD_TIME accepts ISO and epoch seconds and makes the stamp reproducible", () => {
  const epoch = String(Date.parse("2026-10-14T19:30:00Z") / 1000);
  const fromIso = formatBuildStamp(resolveBuildTime({ env: fixedEnv, now: new Date(0) }));
  const fromEpoch = formatBuildStamp(resolveBuildTime({ env: { BILAYER_BUILD_TIME: epoch }, now: new Date(0) }));
  assert.equal(fromIso, "20261014.1930");
  assert.equal(fromEpoch, fromIso);

  const now = new Date(Date.UTC(2030, 5, 7, 8, 9));
  assert.equal(formatBuildStamp(resolveBuildTime({ env: {}, now })), "20300607.0809");
  assert.equal(formatBuildStamp(resolveBuildTime({ env: { BILAYER_BUILD_TIME: " " }, now })), "20300607.0809");
});

test("invalid or zone-less BILAYER_BUILD_TIME fails instead of drifting with the host time zone", () => {
  for (const value of ["yesterday", "2026-10-14T19:30:00", "2026-13-40T99:99:00Z"]) {
    assert.throws(() => resolveBuildTime({ env: { BILAYER_BUILD_TIME: value } }), /BILAYER_BUILD_TIME/);
  }
});

test("derived identifiers: monotonic build number, version_name and artifact names", () => {
  assert.equal(toBuildNumber("20261014.1930"), "202610141930");
  assert.ok(Number(toBuildNumber("20261014.1931")) > Number(toBuildNumber("20261014.1930")));
  assert.equal(versionName("0.7.0", "20261014.1930"), "0.7.0+20261014.1930");
  assert.equal(versionName("0.7.0", "20261014.1930", "4c8a31f"), "0.7.0+20261014.1930.4c8a31f");
  assert.equal(artifactName("0.7.0", "20261014.1930", "-chrome.zip"), "Bilayer-0.7.0-build.20261014.1930-chrome.zip");
  assert.equal(artifactName("0.7.0", "20261014.1930", ".dmg"), "Bilayer-0.7.0-build.20261014.1930.dmg");
  assert.throws(() => toBuildNumber("2026-10-14"), /Invalid build stamp/);
});

test("git SHA resolves HEAD, accepts an explicit override and omits SHA outside git", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "bilayer-sha-"));
  context.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", directory]);
  execFileSync("git", ["-C", directory, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture"]);
  const head = execFileSync("git", ["-C", directory, "rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
  assert.equal(metadata.resolveGitSha({ env: {}, cwd: directory }), head);
  assert.equal(metadata.resolveGitSha({ env: { BILAYER_GIT_SHA: "4c8a31f" }, cwd: directory }), "4c8a31f");
  const outside = mkdtempSync(join(tmpdir(), "bilayer-no-git-"));
  context.onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
  assert.equal(metadata.resolveGitSha({ env: {}, cwd: outside }), "");
  assert.equal(metadata.resolveGitSha({ env: { BILAYER_GIT_SHA: "4c8a31f" }, cwd: outside }), "4c8a31f");
  for (const sha of ["", " ", "not-sha", "4c8a31f.extra", "4c8a31"]) {
    assert.throws(() => metadata.resolveGitSha({ env: { BILAYER_GIT_SHA: sha }, cwd: directory }), /BILAYER_GIT_SHA/);
  }
});

test("SOURCE_DATE_EPOCH supplies the build time unless BILAYER_BUILD_TIME overrides it", () => {
  const env = { SOURCE_DATE_EPOCH: String(Date.parse("2026-10-15T08:12:34Z") / 1000) };
  assert.equal(formatBuildStamp(resolveBuildTime({ env })), "20261015.0812");
  assert.equal(formatBuildStamp(resolveBuildTime({ env: { ...env, ...fixedEnv } })), "20261014.1930");
  assert.throws(() => resolveBuildTime({ env: { SOURCE_DATE_EPOCH: "tomorrow" } }), /SOURCE_DATE_EPOCH/);
});

test("Chrome and Firefox packages preserve build identities and source bytes", (context) => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "bilayer-build-metadata-"));
  context.onTestFinished(() => rmSync(temporaryRoot, { recursive: true, force: true }));
  const chromeSource = writeBuildOutput(join(temporaryRoot, "chrome-mv3"), "chrome");
  const firefoxSource = writeBuildOutput(join(temporaryRoot, "firefox-mv3"), "firefox");
  const manifestBefore = readFileSync(join(chromeSource, "manifest.json"));
  const firefoxManifestBefore = readFileSync(join(firefoxSource, "manifest.json"));
  const packageBefore = readFileSync(packagePath);
  const version = projectVersion;

  // 不传 archivePath 时默认落在 dist/；这里把默认文件名拼到临时目录，既验证命名规则又不污染 dist/
  const expectedName = (suffix) => artifactName(version, "20261014.1930", suffix);
  const chrome = packageChromeExtension({
    sourceDir: chromeSource,
    stagingDir: join(temporaryRoot, "chrome"),
    archivePath: join(temporaryRoot, expectedName("-chrome.zip")),
    env: { BILAYER_BUILD_TIME: "2026-10-15T08:12:34Z" }
  });
  const firefox = packageFirefoxExtension({
    sourceDir: firefoxSource,
    stagingDir: join(temporaryRoot, "firefox"),
    archivePath: join(temporaryRoot, expectedName("-firefox.xpi")),
    env: fixedEnv
  });

  const chromeManifest = JSON.parse(readFileSync(join(temporaryRoot, "chrome", "manifest.json"), "utf8"));
  assert.equal(chromeManifest.version, version);
  assert.equal(chromeManifest.version_name, `${version}+20261014.1930.4c8a31f`);
  const zippedChrome = JSON.parse(execFileSync("unzip", ["-p", chrome.archivePath, "manifest.json"], { encoding: "utf8" }));
  assert.equal(zippedChrome.version_name, chromeManifest.version_name);

  // Firefox 清单不声明 version_name，完整展示名由 WXT 编进设置页。
  const firefoxManifest = JSON.parse(execFileSync("unzip", ["-p", firefox.archivePath, "manifest.json"], { encoding: "utf8" }));
  assert.equal(firefoxManifest.version, version);
  assert.equal("version_name" in firefoxManifest, false);
  assert.match(firefoxManifest.version, /^\d+(?:\.\d+){0,3}$/);
  assert.equal(firefoxManifest.browser_specific_settings.gecko.id, "bilayer@senns-team.github.io");

  assert.equal(basename(chrome.archivePath), `Bilayer-${version}-build.20261014.1930-chrome.zip`);
  assert.equal(basename(firefox.archivePath), `Bilayer-${version}-build.20261014.1930-firefox.xpi`);

  assert.ok(readFileSync(join(chromeSource, "manifest.json")).equals(manifestBefore),
    "the Chrome build output is never rewritten");
  assert.ok(readFileSync(join(firefoxSource, "manifest.json")).equals(firefoxManifestBefore),
    "the Firefox build output is never rewritten");
  assert.ok(readFileSync(packagePath).equals(packageBefore));
  assert.ok(readFileSync(join(temporaryRoot, "chrome", "manifest.json")).equals(manifestBefore));
});
