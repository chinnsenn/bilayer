
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactName, formatBuildStamp, resolveBuildTime } from "./build-metadata.mjs";
import { checkLocales } from "./check-locales.mjs";
import { archiveExtensionOutput, readProjectVersion } from "./package-chrome.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export function packageFirefoxExtension({
  sourceDir = resolve(projectRoot, ".output/firefox-mv3"),
  stagingDir = resolve(projectRoot, "build/firefox-extension"),
  archivePath,
  env = process.env
} = {}) {
  const version = readProjectVersion();
  const buildStamp = formatBuildStamp(resolveBuildTime({ env }));
  // Firefox 不支持 version_name；设置页构建名已由 WXT 编译，归档不改写。
  const result = archiveExtensionOutput({
    browser: "Firefox",
    sourceDir,
    stagingDir,
    archivePath: resolve(archivePath ?? join(projectRoot, "dist", artifactName(version, buildStamp, "-firefox.xpi"))),
    expectedVersion: version
  });
  return { ...result, buildStamp };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    // 与 package-chrome.mjs 相同：默认严格，仅 CI 可显式放行非 strict 缺口。
    checkLocales(undefined, { allowNonStrictGaps: process.env.BILAYER_ALLOW_LOCALE_GAPS === "1" });
    const result = packageFirefoxExtension();
    console.log(`Firefox package built: ${result.archivePath} (${result.fileCount} files, version ${result.version}, build ${result.buildStamp})`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
