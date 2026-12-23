
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * wxt 0.21.4 的 npm 包不携带 LICENSE 文件（files: ["bin","dist"]），@wxt-dev/browser 0.3.5 同样只有 src/。
 * 以下原文逐字取自 wxt 仓库 tag v0.21.4 对应提交 8fea9b4837282f4ad2a0d085ced6bee1a7de08fb 的根 LICENSE，
 * 它是 wxt 与同仓 packages/browser（@wxt-dev/browser）共用的单一许可原件。
 * 若上游包日后随附 LICENSE，应改为读取 node_modules 并删除此内嵌。
 */
const WXT_LICENSE_TEXT = `MIT License

Copyright (c) 2023 Aaron

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

/** Bilayer 自身 MIT：随包二进制携带完整原文与版权声明 */
const OWN_ENTRY = {
  title: "Bilayer (MIT)",
  description: "Bilayer itself is distributed under the MIT License. The complete license follows.",
  textPath: "LICENSE"
};

/** 随包软件依赖：顺序即许可页条目顺序；版本只从锁定安装读数，不写死 */
const PACKAGE_ENTRIES = [
  {
    versionDirs: ["semver"],
    title: "semver (ISC)",
    describe: ([version]) => `Bilayer bundles semver ${version} to compare release versions.`
  },
  {
    versionDirs: ["vue", "@vue/runtime-dom", "@vue/runtime-core", "@vue/reactivity", "@vue/shared"],
    sameVersion: true,
    title: "Vue (MIT)",
    describe: ([version]) =>
      `Bilayer bundles the Vue ${version} runtime (vue, @vue/runtime-dom, @vue/runtime-core, @vue/reactivity and @vue/shared, released together) (https://vuejs.org).`
  },
  {
    versionDirs: ["reka-ui"],
    title: "reka-ui (MIT)",
    describe: ([version]) => `Bilayer bundles reka-ui ${version} headless UI primitives (https://reka-ui.com).`
  },
  {
    // reka-ui 锁定自己的 VueUse 大版本；npm 把它装在 reka-ui/node_modules 下时随包的是那一份，不是根依赖
    versionDirs: ["@vueuse/core", "@vueuse/shared"],
    nestedIn: "reka-ui",
    sameVersion: true,
    title: "VueUse (MIT)",
    describe: ([version]) =>
      `Bilayer bundles VueUse ${version} (@vueuse/core and @vueuse/shared, pulled in by reka-ui) (https://vueuse.org).`
  },
  {
    versionDirs: ["@floating-ui/core", "@floating-ui/dom", "@floating-ui/utils"],
    title: "Floating UI (MIT)",
    describe: ([coreVersion, domVersion, utilsVersion]) =>
      `Bilayer bundles @floating-ui/core ${coreVersion}, @floating-ui/dom ${domVersion} and @floating-ui/utils ${utilsVersion}, pulled in by reka-ui for popover positioning (https://floating-ui.com).`
  },
  {
    versionDirs: ["@floating-ui/vue"],
    title: "Floating UI Vue (MIT)",
    describe: ([version]) =>
      `Bilayer bundles @floating-ui/vue ${version}, pulled in by reka-ui (https://floating-ui.com). Its license file carries its own copyright line, so it is reproduced separately.`
  },
  {
    versionDirs: ["aria-hidden"],
    title: "aria-hidden (MIT)",
    describe: ([version]) =>
      `Bilayer bundles aria-hidden ${version}, pulled in by reka-ui to hide background content from assistive technology while a dialog is open (https://github.com/theKashey/aria-hidden).`
  },
  {
    versionDirs: ["defu"],
    title: "defu (MIT)",
    describe: ([version]) => `Bilayer bundles defu ${version}, pulled in by reka-ui (https://github.com/unjs/defu).`
  },
  {
    versionDirs: ["ohash"],
    title: "ohash (MIT)",
    describe: ([version]) => `Bilayer bundles ohash ${version}, pulled in by reka-ui (https://github.com/unjs/ohash).`
  },
  {
    versionDirs: ["i18next"],
    title: "i18next (MIT)",
    describe: ([version]) => `Bilayer bundles i18next ${version} for extension UI translation.`
  },
  {
    versionDirs: ["i18next-vue"],
    title: "i18next-vue (MIT)",
    describe: ([version]) => `Bilayer bundles i18next-vue ${version} as the Vue integration for i18next.`
  },
  {
    versionDirs: ["@lucide/vue"],
    title: "Lucide icons (ISC and MIT)",
    describe: ([version]) =>
      `Bilayer bundles @lucide/vue ${version} icon components (https://lucide.dev). License: ISC, plus MIT for icons derived from Feather.`
  },
  {
    versionDirs: ["wxt", "@wxt-dev/browser", "@wxt-dev/storage"],
    title: "WXT (MIT)",
    text: WXT_LICENSE_TEXT,
    describe: ([wxtVersion, browserVersion, storageVersion]) =>
      `Bilayer's bundled scripts embed small WXT runtime helpers: entry-point definition wrappers and the page-script injector from wxt ${wxtVersion}, the browser API passthrough from @wxt-dev/browser ${browserVersion}, and the storage wrapper from @wxt-dev/storage ${storageVersion} (https://wxt.dev). All three come from the same WXT repository and share its license. The complete license follows.`
  },
  {
    versionDirs: ["superlock"],
    licenseFile: "LICENSE.md",
    title: "superlock (MIT)",
    describe: ([version]) =>
      `Bilayer bundles superlock ${version}, pulled in by @wxt-dev/storage (https://github.com/Kikobeats/superlock).`
  },
  {
    versionDirs: ["tailwindcss"],
    title: "Tailwind CSS (MIT)",
    describe: ([version]) =>
      `Bilayer's stylesheets include theme variables and utility classes generated by Tailwind CSS ${version} (https://tailwindcss.com).`
  }
];

/** 随包字体：OFL 1.1 要求每份拷贝携带版权声明与许可全文，原文随许可页分发 */
const FONT_DIRECTORY = "ui/src/assets/fonts";
const FONT_FILE = /\.(?:woff2?|tt[cf]|otf|eot)$/i;
const FONT_ENTRIES = [
  {
    licenseName: "OFL-Geist.txt",
    fonts: { "geist-mono-400.woff2": 50444, "geist-mono-500.woff2": 51420 },
    title: "Geist Mono (SIL Open Font License 1.1)",
    description:
      "Bilayer bundles the Geist Mono 400 and 500 WOFF2 files from the official Geist release (https://github.com/vercel/geist-font). The font bytes are unmodified originals: no subsetting and no format conversion. License: SIL Open Font License 1.1."
  },
  {
    licenseName: "OFL-PlusJakartaSans.txt",
    fonts: { "plus-jakarta-sans-500.woff2": 41368, "plus-jakarta-sans-700.woff2": 41360 },
    title: "Plus Jakarta Sans (SIL Open Font License 1.1)",
    description:
      "Bilayer bundles the Plus Jakarta Sans 500 and 700 WOFF2 files from the official release (https://github.com/tokotype/PlusJakartaSans). The font bytes are unmodified originals: no subsetting and no format conversion. License: SIL Open Font License 1.1."
  }
];

/** 非字体的随包第三方静态素材（如商标标识）：逐字节校验并阻断未登记文件进入 ui/src/assets/ */
const UI_ASSETS_DIRECTORY = "ui/src/assets";
const THIRD_PARTY_ASSET_ENTRIES = [
  {
    assetPath: "tmdb-logo.svg",
    byteLength: 2065,
    sha256: "8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c",
    title: "TMDB Logo (Trademark / API Attribution)",
    description:
      "Bilayer bundles the official TMDB primary logo (ui/src/assets/tmdb-logo.svg) solely for attribution when the optional TMDB glossary source is displayed (https://www.themoviedb.org/about/logos-attribution).",
    text: `This product uses the TMDB API but is not endorsed or certified by TMDB.

The TMDB logo (ui/src/assets/tmdb-logo.svg) is a trademark of The Movie Database (TMDB) and is not licensed under Bilayer's MIT License. It is included solely to satisfy TMDB's logo and attribution requirements under the TMDB API Terms of Use (https://www.themoviedb.org/api-terms-of-use).

TMDB integration in Bilayer is optional, requires the user's own API credential, and is provided under TMDB's non-commercial terms. Commercial use requires separate authorization from TMDB.
`
  }
];

/** 固定条目顺序：Bilayer 自身 → PACKAGE_ENTRIES 的数组顺序 → 两款字体 → 第三方静态素材 */
export function collectNoticeEntries(rootDir) {
  const entries = [
    {
      title: OWN_ENTRY.title,
      description: OWN_ENTRY.description,
      text: readRequired(join(rootDir, OWN_ENTRY.textPath), OWN_ENTRY.textPath)
    }
  ];
  for (const { versionDirs, nestedIn, sameVersion, licenseFile = "LICENSE", title, describe, text } of PACKAGE_ENTRIES) {
    const packageDirs = versionDirs.map((dir) => resolveBundledPackageDir(rootDir, dir, nestedIn));
    const versions = packageDirs.map((dir) => readPackageVersion(rootDir, dir));
    if (sameVersion && new Set(versions).size !== 1) {
      throw new Error(`Bundled package versions drifted: ${versionDirs.join(", ")} (${versions.join(", ")})`);
    }
    entries.push({
      title,
      description: describe(versions),
      text: text ?? readRequired(join(rootDir, "node_modules", packageDirs[0], licenseFile), `${versionDirs[0]}/${licenseFile}`)
    });
  }
  entries.push(...readLicensedFontAssets(rootDir).licenses);
  entries.push(...readLicensedThirdPartyAssets(rootDir));
  return entries;
}

function readLicensedFontAssets(rootDir) {
  const directory = join(rootDir, FONT_DIRECTORY);
  const metadata = readRequired(join(directory, "LICENSES.txt"), `${FONT_DIRECTORY}/LICENSES.txt`);
  const expectedFonts = new Map(FONT_ENTRIES.flatMap(({ fonts }) => Object.entries(fonts)));
  const licenseNames = new Set(FONT_ENTRIES.map(({ licenseName }) => licenseName));
  const hashes = new Map();
  for (const [, name, sha256] of metadata.matchAll(/^[ \t]+(\S+)[ \t]+([0-9a-f]{64})[ \t]*\r?$/gm)) {
    if (!FONT_FILE.test(name) && !licenseNames.has(name)) continue;
    if (FONT_FILE.test(name) && !expectedFonts.has(name)) throw new Error(`LICENSES.txt lists an unexpected font: ${name}`);
    if (hashes.has(name)) throw new Error(`LICENSES.txt lists more than one SHA-256 for ${name}`);
    hashes.set(name, sha256);
  }

  const [, medium, bold, subtotal] = metadata.match(/^Font sizes: 500 = (\d+) bytes; 700 = (\d+) bytes; total = (\d+) bytes\.\r?$/m) ?? [];
  const jakartaMedium = expectedFonts.get("plus-jakarta-sans-500.woff2");
  const jakartaBold = expectedFonts.get("plus-jakarta-sans-700.woff2");
  if (Number(medium) !== jakartaMedium || Number(bold) !== jakartaBold || Number(subtotal) !== jakartaMedium + jakartaBold) {
    throw new Error("LICENSES.txt has incorrect Plus Jakarta Sans byte lengths");
  }
  const totalSize = metadata.match(/^The complete local WOFF2 set, including Geist Mono 400\/500, totals (\d+) bytes\.\r?$/m);
  const expectedTotal = [...expectedFonts.values()].reduce((sum, size) => sum + size, 0);
  if (Number(totalSize?.[1]) !== expectedTotal) throw new Error("LICENSES.txt has an incorrect total WOFF2 byte length");

  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() || !FONT_FILE.test(entry.name)) continue;
    const name = relative(directory, join(entry.parentPath, entry.name));
    if (!expectedFonts.has(name)) throw new Error(`Unexpected local font: ${name}`);
  }
  const digestFor = (name) => {
    if (!hashes.has(name)) throw new Error(`LICENSES.txt is missing the SHA-256 for ${name}`);
    return hashes.get(name);
  };
  const fonts = [...expectedFonts].map(([name, byteLength]) => {
    const sha256 = digestFor(name);
    readVerifiedAsset(directory, name, sha256, byteLength);
    return { name, byteLength, sha256 };
  });
  const licenses = FONT_ENTRIES.map(({ licenseName, title, description }) => ({
    title,
    description,
    text: readVerifiedAsset(directory, licenseName, digestFor(licenseName)).toString("utf8")
  }));
  return { fonts, licenses };
}

export function auditPackagedFonts(rootDir, directory, files) {
  const { fonts, licenses } = readLicensedFontAssets(rootDir);
  const packagedFonts = new Set(files.filter((file) => FONT_FILE.test(file)));
  for (const { name, sha256, byteLength } of fonts) {
    const stem = name.slice(0, -".woff2".length);
    const pattern = new RegExp(`^assets/${stem}-[A-Za-z0-9_-]+\\.woff2$`);
    const matches = [...packagedFonts].filter((file) => pattern.test(file));
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one packaged font for ${name}; found ${matches.length} in ${directory}`);
    }
    const [file] = matches;
    readVerifiedAsset(directory, file, sha256, byteLength);
    packagedFonts.delete(file);
  }
  if (packagedFonts.size > 0) {
    throw new Error(`Unexpected packaged fonts: ${[...packagedFonts].join(", ")} in ${directory}`);
  }

  const noticePath = join(directory, "src/settings/third-party-notices.html");
  const html = readRequired(noticePath, "src/settings/third-party-notices.html");
  for (const entry of licenses) {
    if (!html.includes(renderNoticeEntry(entry))) throw new Error(`${noticePath} is missing the complete ${entry.title} notice`);
  }
}

function readLicensedThirdPartyAssets(rootDir) {
  const directory = join(rootDir, UI_ASSETS_DIRECTORY);
  const expectedAssets = new Map(THIRD_PARTY_ASSET_ENTRIES.map((item) => [item.assetPath, item]));
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = relative(directory, join(entry.parentPath, entry.name)).replace(/\\/g, "/");
    if (name.startsWith("fonts/")) continue;
    if (!expectedAssets.has(name)) throw new Error(`Unexpected third-party UI asset: ${name}`);
  }
  return THIRD_PARTY_ASSET_ENTRIES.map((item) => {
    readVerifiedAsset(directory, item.assetPath, item.sha256, item.byteLength);
    return { title: item.title, description: item.description, text: item.text };
  });
}

export function auditPackagedThirdPartyAssets(rootDir, directory) {
  const entries = readLicensedThirdPartyAssets(rootDir);
  const noticePath = join(directory, "src/settings/third-party-notices.html");
  const html = readRequired(noticePath, "src/settings/third-party-notices.html");
  for (const entry of entries) {
    if (!html.includes(renderNoticeEntry(entry))) throw new Error(`${noticePath} is missing the complete ${entry.title} notice`);
  }
}

function readVerifiedAsset(directory, name, sha256, byteLength) {
  const path = join(directory, name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new Error(`Licensed asset must be a regular file: ${path}`);
  const bytes = readFileSync(path);
  if (byteLength !== undefined && bytes.length !== byteLength) {
    throw new Error(`${path} must be ${byteLength} bytes; found ${bytes.length}`);
  }
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${path} differs from LICENSES.txt SHA-256`);
  return bytes;
}

/** 渲染随包许可页；词典通知在前，随后按 collectNoticeEntries 的固定顺序。 */
export function renderNoticeHtml({ dictionaryVersion, dictionaryNotice, entries }) {
  const sections = entries.map(renderNoticeEntry).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Third-party notices — Bilayer</title>
  <style>html{background:#fff;color-scheme:light}body{background:#fff;max-width:70rem;margin:2rem auto;padding:0 1rem;font:16px/1.55 system-ui,sans-serif;color:#20242b}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style>
</head>
<body>
  <h1>Third-party notices</h1>
  <p>Bilayer ships derived candidate data from ${escapeHtml(dictionaryVersion)}. The following is the complete upstream data notice.</p>
  <pre>${escapeHtml(dictionaryNotice)}</pre>
${sections}
</body>
</html>
`;
}

function renderNoticeEntry({ title, description, text }) {
  return `  <h2>${escapeHtml(title)}</h2>\n  <p>${escapeHtml(description)}</p>\n  <pre>${escapeHtml(text)}</pre>`;
}

function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 随包副本所在目录（相对 node_modules）。nestedIn 指明哪个依赖实际引入该包：
 * npm 因版本冲突把它装在 <nestedIn>/node_modules 下时，打包器解析到的是那一份。
 */
export function resolveBundledPackageDir(rootDir, packageDir, nestedIn) {
  if (nestedIn) {
    const nested = join(nestedIn, "node_modules", packageDir);
    if (lstatSync(join(rootDir, "node_modules", nested, "package.json"), { throwIfNoEntry: false })?.isFile()) return nested;
  }
  return packageDir;
}

function readPackageVersion(rootDir, packageDir) {
  const packageJson = readRequired(join(rootDir, "node_modules", packageDir, "package.json"), `${packageDir}/package.json`);
  const metadata = JSON.parse(packageJson);
  if (typeof metadata.version !== "string" || metadata.version.length === 0) {
    throw new Error(`Missing version in ${packageDir}/package.json`);
  }
  return metadata.version;
}

function readRequired(path, label) {
  let content;
  try {
    content = readFileSync(path, "utf8");
  } catch {
    throw new Error(`Third-party notice source is missing: ${label} (${path})`);
  }
  if (content.trim().length === 0) {
    throw new Error(`Third-party notice source is empty: ${label} (${path})`);
  }
  return content;
}
