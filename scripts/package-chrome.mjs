// [INPUT]: 依赖 WXT 产物、构建元数据、语言校验与预览产物审计。
// [OUTPUT]: 提供 Chrome 和 Edge 打包入口、版本读取与通用归档器。
// [POS]: Chromium 按浏览器独立暂存和命名。Firefox 复用归档器。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactName, formatBuildStamp, resolveBuildTime } from "./build-metadata.mjs";
import { checkLocales } from "./check-locales.mjs";
import { assertNoPreviewArtifacts } from "./check-preview.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export function readProjectVersion(root = projectRoot) {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
}

export function packageChromeExtension({
  root = projectRoot,
  target = "chrome",
  sourceDir = resolve(root, ".output/chrome-mv3"),
  stagingDir = resolve(root, "build", target + "-extension"),
  archivePath,
  env = process.env
} = {}) {
  if (target !== "chrome" && target !== "edge") throw new Error(`Unsupported Chromium target: ${target}`);
  const browser = target === "edge" ? "Edge" : "Chrome";
  const version = readProjectVersion(root);
  // 归档时间只用于文件名；展示名已在 WXT 构建时固定。
  const buildStamp = formatBuildStamp(resolveBuildTime({ env }));
  const result = archiveExtensionOutput({
    browser,
    sourceDir,
    stagingDir,
    archivePath: resolve(archivePath ?? join(root, "dist", artifactName(version, buildStamp, `-${target}.zip`))),
    expectedVersion: version
  });
  return { ...result, browser, buildStamp };
}

/** 把 WXT 产物原样归档成一个不越界、不含符号链接的 ZIP。 */
export function archiveExtensionOutput({
  browser,
  sourceDir,
  stagingDir,
  archivePath,
  expectedVersion
}) {
  if (!browser || !sourceDir || !stagingDir || !archivePath) {
    throw new Error("A browser label and source, staging, and archive paths are required");
  }
  if (!expectedVersion) {
    throw new Error(`${browser} package requires the expected version from package.json`);
  }

  const source = canonicalSourceDirectory(sourceDir, browser);
  const staging = resolve(stagingDir);
  const archive = resolve(archivePath);
  assertDisjointPath(source, staging, "staging directory", browser);
  assertDisjointPath(source, archive, "archive", browser);
  assertDisjointPath(staging, archive, "archive and staging directory", browser);
  rejectSymlinkDestination(staging, "staging directory", browser);
  rejectSymlinkDestination(archive, "archive", browser);

  const manifestPath = join(source, "manifest.json");
  const sourceManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (sourceManifest.version !== expectedVersion) {
    throw new Error(
      `${browser} build output is stale: ${manifestPath} is ${sourceManifest.version}, package.json is ${expectedVersion}`
    );
  }
  assertNoPreviewArtifacts(source);

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  copyOutputTree(source, staging, browser, true);

  copyFileSync(manifestPath, join(staging, "manifest.json"));

  rmSync(archive, { force: true });
  mkdirSync(dirname(archive), { recursive: true });
  const result = spawnSync("zip", ["-q", "-X", "-r", archive, "."], {
    cwd: staging,
    encoding: "utf8"
  });
  if (result.error) {
    throw new Error(`Could not create ${browser} ZIP with the system zip command: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${browser} ZIP creation failed: ${(result.stderr || result.stdout || "zip exited unsuccessfully").trim()}`);
  }

  return {
    archivePath: archive,
    stagingDir: staging,
    version: sourceManifest.version,
    fileCount: listFiles(staging).length
  };
}

function canonicalSourceDirectory(sourceDir, browser) {
  const input = resolve(sourceDir);
  const info = lstatSync(input, { throwIfNoEntry: false });
  if (!info) {
    throw new Error(`${browser} build output is missing: ${input}; run the matching wxt build first`);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`${browser} package source must be a real directory`);
  }
  return realpathSync(input);
}

const forbiddenArchivePattern = /\.(?:gz|tgz|zip|bz2|xz|7z|rar|tar|zst|br)$/i;

function copyOutputTree(sourcePath, destinationPath, browser, isRoot = false) {
  for (const entry of readdirSync(sourcePath, { withFileTypes: true })) {
    // 跳过归档根清单；嵌套 manifest.json 会导致 Chrome Web Store 拒收。
    // 内部 agent 文档不属于扩展载荷，即使意外出现在构建目录也不能分发。
    if (!isRoot && entry.name === "manifest.json") {
      throw new Error(`${browser} package must not contain nested manifest.json: ${join(sourcePath, entry.name)}`);
    }
    // Microsoft Edge Add-ons 拒收任何嵌套压缩文件（如 .json.gz / .zip）。
    if (entry.isFile() && forbiddenArchivePattern.test(entry.name)) {
      throw new Error(`${browser} package must not contain nested compressed files: ${join(sourcePath, entry.name)}`);
    }
    if ((isRoot && entry.name === "manifest.json") || entry.name.startsWith(".") ||
        entry.name === "AGENTS.md" || entry.name === "CLAUDE.md") continue;
    const childSource = join(sourcePath, entry.name);
    const childDestination = join(destinationPath, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`${browser} package does not accept symbolic links: ${childSource}`);
    }
    if (entry.isDirectory()) {
      mkdirSync(childDestination, { recursive: true });
      copyOutputTree(childSource, childDestination, browser, false);
    } else if (entry.isFile()) {
      copyFileSync(childSource, childDestination);
    } else {
      throw new Error(`${browser} package contains an unsupported filesystem entry: ${childSource}`);
    }
  }
}

function listFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function rejectSymlinkDestination(path, label, browser) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`${browser} package ${label} must not be a symbolic link`);
  }
}

function assertDisjointPath(left, right, label, browser) {
  const canonicalLeft = canonicalizeExistingParent(left);
  const canonicalRight = canonicalizeExistingParent(right);
  if (isSameOrDescendant(canonicalLeft, canonicalRight) || isSameOrDescendant(canonicalRight, canonicalLeft)) {
    throw new Error(`${browser} ${label} must not overlap another package path`);
  }
}

function canonicalizeExistingParent(path) {
  let candidate = resolve(path);
  const suffix = [];
  while (true) {
    try {
      return resolve(realpathSync(candidate), ...suffix);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      suffix.unshift(candidate.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      candidate = parent;
    }
  }
}

function isSameOrDescendant(parent, candidate) {
  const pathFromParent = relative(parent, candidate);
  return pathFromParent === "" || (pathFromParent !== ".." && !pathFromParent.startsWith(`..${sep}`) && !isAbsolute(pathFromParent));
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    // 打包前严格校验全部已注册语言包；仅 CI 可显式传入 BILAYER_ALLOW_LOCALE_GAPS=1 跳过非 strict 缺口。
    checkLocales(undefined, { allowNonStrictGaps: process.env.BILAYER_ALLOW_LOCALE_GAPS === "1" });
    const result = packageChromeExtension({ target: process.argv[2] });
    console.log(`${result.browser} package built: ${result.archivePath} (${result.fileCount} files, version ${result.version}, build ${result.buildStamp})`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
