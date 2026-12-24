
import assert from "node:assert/strict";
import { archiveFiles as readArchiveFiles, createExtensionOutput, extensionRoot, listFiles, temporaryDirectory, version } from "./helpers/packageFixture.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { packageChromeExtension } from "../../scripts/package-chrome.mjs";


function createChromeOutput(outputDir, options = {}) {
  return createExtensionOutput(outputDir, { browser: "chrome", ...options });
}

test("Chrome ZIP keeps the manifest at archive root and ships the WXT runtime files only", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-chrome-package-");

  const outputDir = join(temporaryRoot, ".output/chrome-mv3");
  const manifest = createChromeOutput(outputDir, { withUiEntries: true });
  const stagingDir = join(temporaryRoot, "unpacked extension");
  const archivePath = join(temporaryRoot, "Bilayer test package.zip");
  const result = packageChromeExtension({ sourceDir: outputDir, stagingDir, archivePath, env: { BILAYER_BUILD_TIME: "2026-10-14T19:30:45Z" } });
  const stagedManifest = JSON.parse(readFileSync(join(stagingDir, "manifest.json"), "utf8"));

  assert.equal(stagedManifest.manifest_version, 3);
  assert.equal(stagedManifest.version, version);
  assert.equal(stagedManifest.version_name, `${version}+20261014.1930.4c8a31f`, "the build identity survives packaging");
  assert.equal(manifest.version_name, stagedManifest.version_name, "the WXT output identity is preserved");

  const stagedFiles = listFiles(stagingDir).sort();
  assert.ok(stagedFiles.includes("manifest.json"));
  assert.ok(stagedFiles.includes("_locales/en/messages.json"));
  assert.ok(stagedFiles.includes("_locales/zh_CN/messages.json"));
  assert.ok(!stagedFiles.includes("icons/icon-source.png"));
  assert.ok(stagedFiles.includes("icons/icon-512.png"));
  assert.ok(stagedFiles.includes("background.js"));
  assert.ok(stagedFiles.includes("chunks/runtime.js"));
  assert.ok(stagedFiles.includes("content-scripts/bilayer.js"));
  for (const bridge of ["netflix", "youtube", "bilibili"]) {
    assert.ok(stagedFiles.includes(`${bridge}-page-bridge.js`), `${bridge} main-world bridge ships at the WAR root`);
  }
  assert.ok(stagedFiles.includes("src/settings/third-party-notices.html"));
  assert.ok(stagedFiles.includes("src/ui/settings.html"));
  assert.ok(stagedFiles.includes("src/ui/onboarding.html"));

  assert.ok(stagedFiles.includes("src/background/japanese_lexicon/index.json"),
    "nested dictionary index must remain available to the runtime");
  const lexiconManifest = JSON.parse(readFileSync(join(extensionRoot, "src/background/japanese_lexicon/index.json"), "utf8"));
  const lexiconPages = stagedFiles.filter((path) => /^src\/background\/japanese_lexicon\/page-[0-9a-f]{2,4}\.json$/.test(path));
  assert.equal(lexiconPages.length, Object.keys(lexiconManifest.pages).length);
  assert.ok(lexiconPages.length >= 300, "the local candidate shards must be included in the Chrome runtime");
  assert.ok(!stagedFiles.some((path) => /^src\/background\/japanese_lexicon\/page-[0-9a-f]{2,4}\.json\.gz$/.test(path)),
    "gzipped lexicon shards must not be staged");
  assert.equal(result.fileCount, stagedFiles.length);
  assert.equal(result.version, version);

  // 隐藏文件与内部 agent 文档都不能进入扩展载荷。
  for (const path of stagedFiles) {
    assert.ok(!path.split("/").some((part) => part.startsWith(".")), `hidden path included: ${path}`);
    assert.ok(!["AGENTS.md", "CLAUDE.md"].includes(path.split("/").at(-1)), `internal document included: ${path}`);
  }

  const archiveFiles = readArchiveFiles(archivePath);
  assert.deepEqual(archiveFiles.sort(), stagedFiles);
  assert.ok(archiveFiles.includes("manifest.json"), "manifest.json must be at the ZIP root");
  assert.deepEqual(
    archiveFiles.filter((path) => path === "manifest.json" || path.endsWith("/manifest.json")),
    ["manifest.json"],
    "Chrome Web Store requires exactly one manifest.json at the ZIP root"
  );
  assert.ok(!archiveFiles.some((path) => path.startsWith("Bilayer/")), "ZIP must not add a wrapper directory");
});

test("Chrome packaging rejects output paths that could erase or overlap the build output", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-chrome-path-guard-");
  const sourceDir = join(temporaryRoot, "chrome-mv3");
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version }));
  const sentinelPath = join(sourceDir, "keep.txt");
  writeFileSync(sentinelPath, "preserve source");

  const safeStaging = join(temporaryRoot, "safe-output");
  const safeArchive = join(temporaryRoot, "safe.zip");
  for (const stagingDir of [sourceDir, join(sourceDir, "nested"), temporaryRoot]) {
    assert.throws(
      () => packageChromeExtension({ sourceDir, stagingDir, archivePath: safeArchive }),
      /must not overlap/
    );
    assert.equal(readFileSync(sentinelPath, "utf8"), "preserve source");
  }
  for (const archivePath of [sourceDir, join(sourceDir, "nested.zip"), temporaryRoot]) {
    assert.throws(
      () => packageChromeExtension({ sourceDir, stagingDir: safeStaging, archivePath }),
      /must not overlap/
    );
    assert.equal(readFileSync(sentinelPath, "utf8"), "preserve source");
  }
  assert.throws(
    () => packageChromeExtension({ sourceDir, stagingDir: safeStaging, archivePath: join(safeStaging, "inside.zip") }),
    /must not overlap/
  );
  assert.equal(readFileSync(sentinelPath, "utf8"), "preserve source");
});

test("Chrome packaging refuses a stale build output and excludes foreign agent context", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-chrome-foreign-map-");

  const sourceDir = join(temporaryRoot, "chrome-mv3");
  const stagingDir = join(temporaryRoot, "unpacked");
  const archivePath = join(temporaryRoot, "Bilayer fixture.zip");
  mkdirSync(join(sourceDir, "chunks"), { recursive: true });
  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version: "0.0.1" }));
  writeFileSync(join(sourceDir, "chunks", "runtime.js"), "globalThis.fixture = true;");
  writeFileSync(join(sourceDir, "chunks", "CLAUDE.md"), "foreign agent context");

  assert.throws(() => packageChromeExtension({ sourceDir, stagingDir, archivePath }), /stale/,
    "a build output whose manifest version differs from package.json must be rebuilt");

  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version }));
  packageChromeExtension({ sourceDir, stagingDir, archivePath });
  const stagedFiles = listFiles(stagingDir);
  assert.ok(stagedFiles.includes("chunks/runtime.js"));
  // 归档器按扩展名白名单以外的内容原样复制（只跳过点文件），因此外部 CLAUDE.md 会随包走；
  assert.ok(!stagedFiles.includes("chunks/CLAUDE.md"), "foreign agent context must be filtered from the package");
  const archiveFiles = execFileSync("unzip", ["-Z1", archivePath], { encoding: "utf8" });
  assert.ok(!archiveFiles.includes("chunks/CLAUDE.md"), "foreign file must not be archived");
});

test("Chrome packaging rejects any nested manifest.json inside the build output", (context) => {
  const temporaryRoot = temporaryDirectory(context, "bilayer-chrome-nested-manifest-");
  const sourceDir = join(temporaryRoot, "chrome-mv3");
  const stagingDir = join(temporaryRoot, "unpacked");
  const archivePath = join(temporaryRoot, "Bilayer nested.zip");
  mkdirSync(join(sourceDir, "src", "background", "japanese_lexicon"), { recursive: true });
  writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version }));
  writeFileSync(join(sourceDir, "src", "background", "japanese_lexicon", "manifest.json"), "{}");

  assert.throws(
    () => packageChromeExtension({ sourceDir, stagingDir, archivePath }),
    /nested manifest\.json/
  );
});

test("Chrome packaging rejects any nested compressed file inside the build output", (context) => {
  for (const filename of ["page-138.json.gz", "archive.zip"]) {
    const temporaryRoot = temporaryDirectory(context, "bilayer-chrome-nested-archive-");
    const sourceDir = join(temporaryRoot, "chrome-mv3");
    const stagingDir = join(temporaryRoot, "unpacked");
    const archivePath = join(temporaryRoot, "Bilayer nested-archive.zip");
    mkdirSync(join(sourceDir, "src", "background", "japanese_lexicon"), { recursive: true });
    writeFileSync(join(sourceDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version }));
    writeFileSync(join(sourceDir, "src", "background", "japanese_lexicon", filename), "data");

    assert.throws(
      () => packageChromeExtension({ sourceDir, stagingDir, archivePath }),
      /nested compressed files/
    );
  }
});

