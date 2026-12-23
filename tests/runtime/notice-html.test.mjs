
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished, test } from "vitest";
import {
  auditPackagedFonts,
  auditPackagedThirdPartyAssets,
  collectNoticeEntries,
  renderNoticeHtml,
  resolveBundledPackageDir
} from "../../scripts/notice-html.mjs";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const noticesPath = join(projectRoot, "extension/src/settings/third-party-notices.html");
const lexiconManifest = JSON.parse(
  readFileSync(join(projectRoot, "extension/src/background/japanese_lexicon/manifest.json"), "utf8")
);

const EXPECTED_TITLES = [
  "Bilayer (MIT)",
  "semver (ISC)",
  "Vue (MIT)",
  "reka-ui (MIT)",
  "VueUse (MIT)",
  "Floating UI (MIT)",
  "Floating UI Vue (MIT)",
  "aria-hidden (MIT)",
  "defu (MIT)",
  "ohash (MIT)",
  "i18next (MIT)",
  "i18next-vue (MIT)",
  "Lucide icons (ISC and MIT)",
  "WXT (MIT)",
  "superlock (MIT)",
  "Tailwind CSS (MIT)",
  "Geist Mono (SIL Open Font License 1.1)",
  "Plus Jakarta Sans (SIL Open Font License 1.1)",
  "TMDB Logo (Trademark / API Attribution)"
];

/** 首个 <pre> 是固定 IPADIC 通知；按生成器的转义逆序反解后必须命中 manifest 固定哈希 */
function dictionaryNoticeFrom(html) {
  const escaped = html.match(/<pre>([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(escaped, "notice page must carry the dictionary notice in the first <pre>");
  return escaped
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

test("shipped notice page is byte-identical to generator output", () => {
  const html = readFileSync(noticesPath, "utf8");
  const dictionaryNotice = dictionaryNoticeFrom(html);
  assert.equal(
    createHash("sha256").update(dictionaryNotice, "utf8").digest("hex"),
    lexiconManifest.sourceNoticeSha256
  );
  assert.match(dictionaryNotice, /Nara Institute of Science and Technology/);
  assert.match(dictionaryNotice, /NO WARRANTY/);
  assert.equal(
    html,
    renderNoticeHtml({
      dictionaryVersion: lexiconManifest.dictionaryVersion,
      dictionaryNotice,
      entries: collectNoticeEntries(projectRoot)
    })
  );
});

test("notice page carries every bundled asset entry with non-empty text", () => {
  const html = readFileSync(noticesPath, "utf8");
  const entries = collectNoticeEntries(projectRoot);
  assert.deepEqual(
    entries.map(({ title }) => title),
    EXPECTED_TITLES
  );
  for (const { title, text } of entries) {
    assert.ok(text.trim().length > 0, `${title} license text must be non-empty`);
    assert.ok(html.includes(`<h2>${title}</h2>`), `${title} heading must appear`);
  }
});

test("entry descriptions carry the versions read from the installed packages", () => {
  const entries = collectNoticeEntries(projectRoot);
  const byTitle = new Map(entries.map((entry) => [entry.title, entry]));
  const installedVersion = (packageDir, nestedIn) =>
    JSON.parse(
      readFileSync(join(projectRoot, "node_modules", resolveBundledPackageDir(projectRoot, packageDir, nestedIn), "package.json"), "utf8")
    ).version;
  for (const [packageDir, title, nestedIn] of [
    ["semver", "semver (ISC)"],
    ["vue", "Vue (MIT)"],
    ["reka-ui", "reka-ui (MIT)"],
    ["@vueuse/core", "VueUse (MIT)", "reka-ui"],
    ["@vueuse/shared", "VueUse (MIT)", "reka-ui"],
    ["@floating-ui/core", "Floating UI (MIT)"],
    ["@floating-ui/dom", "Floating UI (MIT)"],
    ["@floating-ui/utils", "Floating UI (MIT)"],
    ["@floating-ui/vue", "Floating UI Vue (MIT)"],
    ["aria-hidden", "aria-hidden (MIT)"],
    ["defu", "defu (MIT)"],
    ["ohash", "ohash (MIT)"],
    ["i18next", "i18next (MIT)"],
    ["i18next-vue", "i18next-vue (MIT)"],
    ["@lucide/vue", "Lucide icons (ISC and MIT)"],
    ["wxt", "WXT (MIT)"],
    ["@wxt-dev/browser", "WXT (MIT)"],
    ["@wxt-dev/storage", "WXT (MIT)"],
    ["superlock", "superlock (MIT)"],
    ["tailwindcss", "Tailwind CSS (MIT)"]
  ]) {
    assert.ok(
      byTitle.get(title).description.includes(installedVersion(packageDir, nestedIn)),
      `${title} description must mention the installed ${packageDir} version`
    );
  }
  // Vue 家族随 vue 同版发布，五包版本必须一致且写入同一条描述
  const vueVersions = ["vue", "@vue/runtime-dom", "@vue/runtime-core", "@vue/reactivity", "@vue/shared"].map((dir) => installedVersion(dir));
  assert.equal(new Set(vueVersions).size, 1, `@vue/* runtime versions drifted: ${vueVersions.join(", ")}`);
});

test("resolveBundledPackageDir prefers the copy nested under the importing package", () => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-notice-nested-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const install = (dir) => {
    mkdirSync(join(root, "node_modules", dir), { recursive: true });
    writeFileSync(join(root, "node_modules", dir, "package.json"), JSON.stringify({ version: "1.0.0" }));
  };
  install("@vueuse/core");
  assert.equal(resolveBundledPackageDir(root, "@vueuse/core", "reka-ui"), "@vueuse/core");
  install("reka-ui/node_modules/@vueuse/core");
  assert.equal(resolveBundledPackageDir(root, "@vueuse/core", "reka-ui"), join("reka-ui", "node_modules", "@vueuse/core"));
  assert.equal(resolveBundledPackageDir(root, "@vueuse/core"), "@vueuse/core");
});

test("collectNoticeEntries fails closed on missing license originals and versions", () => {
  const makeRoot = () => {
    const root = mkdtempSync(join(tmpdir(), "bilayer-notice-fail-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    return root;
  };
  const installPackage = (root, packageDir, metadata, withLicense) => {
    const dir = join(root, "node_modules", packageDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: packageDir, ...metadata }));
    if (withLicense) writeFileSync(join(dir, "LICENSE"), "placeholder license text");
  };

  const missingLicenseRoot = makeRoot();
  writeFileSync(join(missingLicenseRoot, "LICENSE"), "placeholder own license");
  installPackage(missingLicenseRoot, "semver", { version: "9.9.9" }, false);
  assert.throws(
    () => collectNoticeEntries(missingLicenseRoot),
    /Third-party notice source is missing: semver\/LICENSE/
  );

  const missingVersionRoot = makeRoot();
  writeFileSync(join(missingVersionRoot, "LICENSE"), "placeholder own license");
  installPackage(missingVersionRoot, "semver", {}, true);
  assert.throws(
    () => collectNoticeEntries(missingVersionRoot),
    /Missing version in semver\/package.json/
  );

  const emptyLicenseRoot = makeRoot();
  writeFileSync(join(emptyLicenseRoot, "LICENSE"), "placeholder own license");
  installPackage(emptyLicenseRoot, "semver", { version: "9.9.9" }, true);
  writeFileSync(join(emptyLicenseRoot, "node_modules/semver/LICENSE"), "   ");
  assert.throws(
    () => collectNoticeEntries(emptyLicenseRoot),
    /Third-party notice source is empty: semver\/LICENSE/
  );
});

function createFontFixture() {
  const root = mkdtempSync(join(tmpdir(), "bilayer-font-audit-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fontDirectory = "ui/src/assets/fonts";
  const source = join(root, fontDirectory);
  const bundle = join(root, "bundle");
  const notice = join(bundle, "src/settings/third-party-notices.html");
  cpSync(join(projectRoot, fontDirectory), source, { recursive: true });
  mkdirSync(join(bundle, "assets"), { recursive: true });
  mkdirSync(dirname(notice), { recursive: true });
  copyFileSync(noticesPath, notice);
  for (const name of readdirSync(source).filter((file) => file.endsWith(".woff2"))) {
    copyFileSync(join(source, name), join(bundle, "assets", name.replace(/\.woff2$/, "-TestHash.woff2")));
  }
  return {
    source,
    bundle,
    notice,
    audit: () => {
      const files = readdirSync(bundle, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(bundle, join(entry.parentPath, entry.name)).split(sep).join("/"));
      auditPackagedFonts(root, bundle, files);
    }
  };
}

test("font audit accepts the approved fonts and ignores unrelated assets and notice copy", () => {
  const { audit, bundle, notice } = createFontFixture();
  writeFileSync(join(bundle, "assets/unrelated.png"), "unrelated");
  writeFileSync(notice, readFileSync(notice, "utf8").replace("<h1>Third-party notices</h1>", "<h1>About this build</h1>"));
  audit();
});

test("font audit rejects extra local fonts and a changed OFL original", () => {
  const { audit, source } = createFontFixture();
  const extra = join(source, "unlicensed.woff2");
  writeFileSync(extra, "extra");
  assert.throws(audit, /Unexpected local font: unlicensed\.woff2/);
  rmSync(extra);
  writeFileSync(join(source, "OFL-Geist.txt"), "changed OFL text");
  assert.throws(audit, /OFL-Geist\.txt differs from LICENSES\.txt SHA-256/);
});

test.for(["source", "bundle"])("font audit rejects truncated and same-length modified fonts in %s", (location) => {
  const fixture = createFontFixture();
  const path = join(fixture[location], location === "source" ? "geist-mono-400.woff2" : "assets/geist-mono-400-TestHash.woff2");
  const bytes = readFileSync(path);
  writeFileSync(path, bytes.subarray(0, -1));
  assert.throws(fixture.audit, /must be 50444 bytes; found 50443/);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(path, bytes);
  assert.throws(fixture.audit, /differs from LICENSES\.txt SHA-256/);
});

test("font audit requires exactly one emitted path per font and rejects extras anywhere in the bundle", () => {
  const { audit, bundle } = createFontFixture();
  const font = join(bundle, "assets/geist-mono-400-TestHash.woff2");
  const duplicate = join(bundle, "assets/geist-mono-400-OtherHash.woff2");
  const extra = join(bundle, "unlicensed.woff2");
  copyFileSync(font, duplicate);
  assert.throws(audit, /exactly one packaged font for geist-mono-400\.woff2; found 2/);
  rmSync(duplicate);
  copyFileSync(font, extra);
  assert.throws(audit, /Unexpected packaged fonts: unlicensed\.woff2/);
  rmSync(font);
  assert.throws(audit, /exactly one packaged font for geist-mono-400\.woff2; found 0/);
});

test("font audit fails when LICENSES.txt loses a font digest or reports a wrong byte length", () => {
  const { audit, source } = createFontFixture();
  const path = join(source, "LICENSES.txt");
  const metadata = readFileSync(path, "utf8");
  writeFileSync(path, metadata.replace(/^  geist-mono-400\.woff2 [0-9a-f]{64}$/m, ""));
  assert.throws(audit, /missing the SHA-256 for geist-mono-400\.woff2/);
  writeFileSync(path, metadata.replace("totals 184592 bytes", "totals 184591 bytes"));
  assert.throws(audit, /incorrect total WOFF2 byte length/);
});

test("font audit requires the original font license text in the packaged notice", () => {
  const { audit, notice } = createFontFixture();
  const html = readFileSync(notice, "utf8");
  writeFileSync(notice, html.replace(/(<h2>Geist Mono \(SIL Open Font License 1\.1\)<\/h2>\s*<p>.*<\/p>\s*<pre>)[\s\S]*?<\/pre>/, "$1changed OFL text</pre>"));
  assert.throws(audit, /missing the complete Geist Mono/);
});

function createThirdPartyAssetFixture() {
  const root = mkdtempSync(join(tmpdir(), "bilayer-third-party-assets-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const assetsSource = join(root, "ui/src/assets");
  const bundle = join(root, "bundle");
  const notice = join(bundle, "src/settings/third-party-notices.html");
  mkdirSync(assetsSource, { recursive: true });
  cpSync(join(projectRoot, "ui/src/assets/fonts"), join(assetsSource, "fonts"), { recursive: true });
  copyFileSync(join(projectRoot, "ui/src/assets/tmdb-logo.svg"), join(assetsSource, "tmdb-logo.svg"));
  mkdirSync(dirname(notice), { recursive: true });
  copyFileSync(noticesPath, notice);
  return {
    assetsSource,
    bundle,
    notice,
    audit: () => auditPackagedThirdPartyAssets(root, bundle)
  };
}

test("third-party asset audit accepts the registered TMDB logo and ignores fonts", () => {
  const { audit } = createThirdPartyAssetFixture();
  audit();
});

test("third-party asset audit rejects unregistered files under ui/src/assets", () => {
  const { audit, assetsSource } = createThirdPartyAssetFixture();
  writeFileSync(join(assetsSource, "unlicensed-brand.svg"), "<svg/>");
  assert.throws(audit, /Unexpected third-party UI asset: unlicensed-brand\.svg/);
});

test("third-party asset audit rejects truncated and same-length modified TMDB logo", () => {
  const { audit, assetsSource } = createThirdPartyAssetFixture();
  const logoPath = join(assetsSource, "tmdb-logo.svg");
  const bytes = readFileSync(logoPath);
  writeFileSync(logoPath, bytes.subarray(0, -1));
  assert.throws(audit, /must be 2065 bytes; found 2064/);
  const modified = Buffer.from(bytes);
  modified[modified.length - 1] ^= 1;
  writeFileSync(logoPath, modified);
  assert.throws(audit, /differs from LICENSES\.txt SHA-256/);
});

test("third-party asset audit requires the complete TMDB logo notice in the packaged page", () => {
  const { audit, notice } = createThirdPartyAssetFixture();
  const html = readFileSync(notice, "utf8");
  writeFileSync(
    notice,
    html.replace(
      /(<h2>TMDB Logo \(Trademark \/ API Attribution\)<\/h2>\s*<p>.*<\/p>\s*<pre>)[\s\S]*?<\/pre>/,
      "$1missing attribution</pre>"
    )
  );
  assert.throws(audit, /missing the complete TMDB Logo/);
});
