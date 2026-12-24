
import assert from "node:assert/strict";
import { archiveFiles as readArchiveFiles, createExtensionOutput, extensionRoot, listFiles, temporaryDirectory, version } from "./helpers/packageFixture.mjs";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";


function createFirefoxOutput(outputDir) {
  return createExtensionOutput(outputDir, { browser: "firefox" });
}

test("Firefox XPI ships the WXT MV3 manifest unchanged with honest built-in consent declarations", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-firefox-package-");

  const sourceDir = join(temporaryRoot, ".output/firefox-mv3");
  const sourceManifest = createFirefoxOutput(sourceDir);
  const sourceManifestText = readFileSync(join(sourceDir, "manifest.json"), "utf8");
  const stagingDir = join(temporaryRoot, "unpacked extension");
  const archivePath = join(temporaryRoot, "Bilayer test package.xpi");
  const result = packageFirefoxExtension({ sourceDir, stagingDir, archivePath, env: { BILAYER_BUILD_TIME: "2026-10-14T19:30:45Z" } });
  const manifest = JSON.parse(readFileSync(join(stagingDir, "manifest.json"), "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, version);
  assert.equal(manifest.browser_specific_settings.gecko.id, "bilayer@chinnsenn.com");
  assert.equal("minimum_chrome_version" in manifest, false, "Firefox omits minimum_chrome_version");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "140.0");
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, {
    required: ["authenticationInfo", "websiteContent"]
  });
  assert.deepEqual(manifest.background, { scripts: ["background.js"], persistent: false },
    "WXT's non-persistent event page is archived as-is");
  assert.equal("version_name" in manifest, false, "Firefox ignores version_name; the timestamp lives in the filename");
  assert.deepEqual(manifest, sourceManifest, "the XPI manifest is byte-equivalent in content to the build output");

  // 归档只读构建产物：源目录在打包前后字节不变
  assert.equal(readFileSync(join(sourceDir, "manifest.json"), "utf8"), sourceManifestText);
  assert.equal(result.version, version);
  assert.equal(result.archivePath, archivePath, "an explicit archive path is used verbatim");

  const stagedFiles = listFiles(stagingDir).sort();
  assert.ok(!stagedFiles.includes("icons/icon-source.png"));
  assert.ok(stagedFiles.includes("icons/icon-512.png"));
  assert.ok(stagedFiles.includes("src/background/japanese_lexicon/manifest.json"),
    "nested dictionary manifest must remain available to the runtime");
  const lexiconManifest = JSON.parse(readFileSync(join(extensionRoot, "src/background/japanese_lexicon/manifest.json"), "utf8"));
  const lexiconPages = stagedFiles.filter((path) => /^src\/background\/japanese_lexicon\/page-[0-9a-f]{2,4}\.json\.gz$/.test(path));
  assert.equal(lexiconPages.length, Object.keys(lexiconManifest.pages).length);
  assert.ok(lexiconPages.length >= 300, "the local candidate shards must be included in the Firefox runtime");
  assert.ok(!stagedFiles.some((path) => /^src\/background\/japanese_lexicon\/page-[0-9a-f]{2,4}\.json$/.test(path)),
    "uncompressed lexicon shards must not be staged");
  assert.ok(stagedFiles.includes("background.js"));
  assert.ok(stagedFiles.includes("chunks/runtime.js"));
  assert.ok(stagedFiles.includes("content-scripts/bilayer.js"));
  assert.ok(stagedFiles.includes("src/settings/third-party-notices.html"));
  for (const bridge of ["netflix", "youtube", "bilibili"]) {
    assert.ok(stagedFiles.includes(`${bridge}-page-bridge.js`), `${bridge} main-world bridge ships at the WAR root`);
  }
  assert.equal(result.fileCount, stagedFiles.length);
  // 归档器只跳过点文件；WXT 产物本应干净，故只断言这一条仍成立的规则。
  for (const path of stagedFiles) {
    assert.ok(!path.split("/").some((part) => part.startsWith(".")), `hidden path included: ${path}`);
  }

  const archiveFiles = readArchiveFiles(archivePath);
  assert.deepEqual(archiveFiles.sort(), stagedFiles);
  assert.ok(archiveFiles.includes("manifest.json"), "manifest.json must be at the XPI root");
});

test("Firefox package path aliases and source symlinks are rejected before they can overlap output", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-firefox-path-guard-");
  const sourceDir = join(temporaryRoot, "firefox-mv3");
  mkdirSync(join(sourceDir, "chunks"), { recursive: true });
  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version }));
  const sentinelPath = join(sourceDir, "keep.txt");
  writeFileSync(sentinelPath, "preserve source");

  const aliasPath = join(temporaryRoot, "source alias");
  symlinkSync(sourceDir, aliasPath, "dir");
  assert.throws(() => packageFirefoxExtension({
    sourceDir,
    stagingDir: join(temporaryRoot, "safe-output"),
    archivePath: join(aliasPath, "nested.zip")
  }), /must not overlap/);
  assert.equal(readFileSync(sentinelPath, "utf8"), "preserve source");

  const externalFile = join(temporaryRoot, "outside.js");
  writeFileSync(externalFile, "globalThis.outside = true;");
  symlinkSync(externalFile, join(sourceDir, "chunks", "linked.js"));
  assert.throws(() => packageFirefoxExtension({
    sourceDir,
    stagingDir: join(temporaryRoot, "safe-output"),
    archivePath: join(temporaryRoot, "safe.zip")
  }), /symbolic links/);
  assert.equal(readFileSync(sentinelPath, "utf8"), "preserve source");
  assert.ok(lstatSync(join(sourceDir, "chunks", "linked.js")).isSymbolicLink());
});

test("Firefox packaging rejects a stale build output and keeps the timestamp out of the manifest", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-firefox-stale-");

  const sourceDir = join(temporaryRoot, "firefox-mv3");
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version: "0.0.1" }));
  assert.throws(() => packageFirefoxExtension({
    sourceDir,
    stagingDir: join(temporaryRoot, "staging"),
    archivePath: join(temporaryRoot, "stale.xpi")
  }), /stale/, "a build output whose manifest version differs from package.json must be rebuilt");

  createFirefoxOutput(sourceDir);
  const result = packageFirefoxExtension({
    sourceDir,
    stagingDir: join(temporaryRoot, "staging"),
    archivePath: join(temporaryRoot, "fresh.xpi"),
    env: { BILAYER_BUILD_TIME: "2026-10-14T19:30:45Z" }
  });
  const zipped = JSON.parse(execFileSync("unzip", ["-p", result.archivePath, "manifest.json"], { encoding: "utf8" }));
  assert.equal(zipped.version, version);
  assert.equal("version_name" in zipped, false, "Firefox ignores version_name; only the filename carries the stamp");
  assert.equal(result.buildStamp, "20261014.1930");
});

