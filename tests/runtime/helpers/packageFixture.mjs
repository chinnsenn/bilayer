import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { locales, readLocales } from "../../../scripts/check-locales.mjs";
import { manifestKeys } from "../../../scripts/generate-locales.mjs";

export const projectRoot = fileURLToPath(new URL("../../..", import.meta.url));
export const extensionRoot = join(projectRoot, "extension");
export const version = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")).version;

export function temporaryDirectory(context, prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  context.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function createExtensionOutput(outputDir, { browser, withUiEntries = false }) {
  mkdirSync(join(outputDir, "chunks"), { recursive: true });
  mkdirSync(join(outputDir, "content-scripts"), { recursive: true });
  for (const entry of ["background.js", "content-scripts/bilayer.js", "netflix-page-bridge.js",
    "youtube-page-bridge.js", "bilibili-page-bridge.js"]) {
    writeFileSync(join(outputDir, entry), "(() => {})();\n");
  }
  writeFileSync(join(outputDir, "chunks/runtime.js"), "export const runtime = 1;\n");
  mkdirSync(join(outputDir, "icons"), { recursive: true });
  for (const name of readdirSync(join(extensionRoot, "icons"))) {
    if (name !== "icon-source.png") cpSync(join(extensionRoot, "icons", name), join(outputDir, "icons", name));
  }
  cpSync(join(extensionRoot, "src/background/japanese_lexicon"), join(outputDir, "src/background/japanese_lexicon"), { recursive: true });
  mkdirSync(join(outputDir, "src/settings"), { recursive: true });
  cpSync(join(extensionRoot, "src/settings/third-party-notices.html"), join(outputDir, "src/settings/third-party-notices.html"));
  const bundles = readLocales();
  for (const locale of locales) {
    const directory = join(outputDir, "_locales", locale);
    mkdirSync(directory, { recursive: true });
    const messages = Object.fromEntries(manifestKeys.map((key) => [key, { message: bundles[locale][key] }]));
    writeFileSync(join(directory, "messages.json"), JSON.stringify(messages, null, 2) + "\n");
  }
  if (withUiEntries) {
    mkdirSync(join(outputDir, "src/ui"), { recursive: true });
    writeFileSync(join(outputDir, "src/ui/settings.html"), "<!doctype html><title>Settings</title>\n");
    writeFileSync(join(outputDir, "src/ui/onboarding.html"), "<!doctype html><title>Onboarding</title>\n");
  }
  const manifest = {
    manifest_version: 3,
    name: "__MSG_extName__",
    description: "__MSG_extDescription__",
    version,
    ...(browser === "chrome" ? { version_name: `${version}+20261014.1930.4c8a31f` } : {}),
    default_locale: "en",
    ...(browser === "chrome" ? { minimum_chrome_version: "111" } : {}),
    icons: { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "128": "icons/icon-128.png" },
    permissions: ["storage", "activeTab", "scripting"],
    host_permissions: ["https://www.netflix.com/*", "https://www.youtube.com/*", "https://www.bilibili.com/*"],
    action: { default_title: "__MSG_extActionTitle__" },
    background: browser === "chrome" ? { service_worker: "background.js" } : { scripts: ["background.js"], persistent: false },
    ...(browser === "firefox" ? { browser_specific_settings: {
      gecko: {
        id: "bilayer@senns-team.github.io",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
      },
    } } : {}),
    web_accessible_resources: [{
      resources: ["netflix-page-bridge.js", "youtube-page-bridge.js", "bilibili-page-bridge.js",
        "icons/icon-32.png", "src/background/japanese_lexicon/*.json.gz", "src/settings/third-party-notices.html"],
      matches: ["https://netflix.com/*", "https://www.netflix.com/*", "https://www.youtube.com/*",
        "https://bilibili.com/*", "https://www.bilibili.com/*"],
    }],
  };
  writeFileSync(join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function listFiles(directory, prefix = "") {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(join(directory, entry.name), relativePath));
    else if (entry.isFile()) files.push(relativePath);
  }
  return files;
}

export function archiveFiles(archivePath) {
  return execFileSync("unzip", ["-Z1", archivePath], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter((path) => path && !path.endsWith("/"))
    .map((path) => path.replace(/^\.\//, ""));
}
