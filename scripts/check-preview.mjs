import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
const marker = "data-bilayer-ui-preview-only";
const normalize = (value) => value.replace(/\\+/g, "/");
const sourcePath = /(?:^|\/)dev\/ui-preview(?:\/|$)/i;
const previewFile = /(?:^|\/)(?:ui-preview|preview(?:[-.][^/]*)?\.html|legacy-player\.(?:html|[cm]?[jt]s))(?:\/|$)/i;
/** 对专属路径和标记失败关闭；正常产品文案中的 preview 不受影响。 */
export function assertNoPreviewArtifacts(directory) {
  function visit(current, prefix = "") {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const path = join(current, entry.name);
      if (sourcePath.test(normalize(name)) || previewFile.test(normalize(name))) throw new Error(`Preview artifact is forbidden: ${name}`);
      if (entry.isSymbolicLink()) throw new Error(`Preview audit refuses symbolic links: ${name}`);
      if (entry.isDirectory()) { visit(path, `${name}/`); continue; }
      if (!entry.isFile()) throw new Error(`Preview audit refuses unsupported entry: ${name}`);
      if (!/\.(?:html?|[cm]?js|css|map|json)$/i.test(name)) continue;
      const text = readFileSync(path, "utf8");
      if (text.includes(marker) || sourcePath.test(normalize(text))) throw new Error(`Preview content is forbidden: ${name}`);
    }
  }
  visit(directory);
}
/** Vite/Rolldown 均提供 getModuleIds；render 前检查所有模块，包括 tree-shaken 与动态依赖。 */
export function previewSourceGuard(root) {
  const forbidden = normalize(realpathSync(resolve(root)) + "/dev/ui-preview/");
  function check(id) {
    const clean = id.split("?")[0].replace(/^\0/, "");
    let canonical;
    try { canonical = normalize(realpathSync(clean)); } catch { canonical = normalize(clean); }
    if ((canonical + "/").startsWith(forbidden)) throw new Error(`Preview source is forbidden in extension build: ${id}`);
  }
  return {
    name: "bilayer-no-preview", apply: "build",
    moduleParsed(info) { check(info.id); },
    generateBundle() { for (const id of this.getModuleIds()) check(id); },
  };
}
