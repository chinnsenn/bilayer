// [INPUT]: WXT 与 i18next 配置、扩展源码和依赖目录。
// [OUTPUT]: 提供独立构建根、命令执行器和清理函数。
// [POS]: E 组扩展测试的隔离构建装置。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../../", import.meta.url));

export function isolatedBuild() {
  const root = mkdtempSync(join(tmpdir(), "bilayer-history-e-build-"));
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    for (const path of ["package.json", "tsconfig.json", "vue.d.ts", "wxt.config.ts", "i18next.config.mjs", "entrypoints", "extension", "ui", "scripts"]) {
      cpSync(join(project, path), join(root, path), { recursive: true });
    }
    symlinkSync(join(project, "node_modules"), join(root, "node_modules"), "junction");
  } catch (error) {
    dispose();
    throw error;
  }
  const run = (file, args, overrides = {}) => execFileSync(file, args, { cwd: root, encoding: "utf8", timeout: 90_000,
    env: { ...process.env, CI: "1", WXT_TELEMETRY_DISABLED: "1", BILAYER_BUILD_TIME: "2026-01-01T00:00:00Z", BILAYER_GIT_SHA: "1234567", ...overrides } });
  return { root, run, dispose, build(browser) {
    run("npm", ["run", `build:${browser}`]);
    return join(root, ".output", `${browser}-mv3`);
  } };
}
