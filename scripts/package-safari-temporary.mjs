// [INPUT]: Safari MV3 产物、构建时间与共享归档器。
// [OUTPUT]: packageTemporarySafariExtension 将 Safari 临时扩展归档成 ZIP。
// [POS]: 独立于原生宿主和 Xcode 的 Safari 网页测试包入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactName, formatBuildStamp, resolveBuildTime } from "./build-metadata.mjs";
import { archiveExtensionOutput, readProjectVersion } from "./package-chrome.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export function packageTemporarySafariExtension({ root = projectRoot, env = process.env } = {}) {
  const version = readProjectVersion(root);
  const stamp = formatBuildStamp(resolveBuildTime({ env }));
  return archiveExtensionOutput({
    browser: "Safari",
    sourceDir: join(root, ".output/safari-mv3"),
    stagingDir: join(root, "build/safari-temporary"),
    archivePath: join(root, "dist", artifactName(version, stamp, "-safari-temporary.zip")),
    expectedVersion: version,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { archivePath } = packageTemporarySafariExtension();
    console.log(`Temporary Safari extension built at ${archivePath}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
