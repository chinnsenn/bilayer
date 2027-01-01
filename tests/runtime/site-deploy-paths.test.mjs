// [INPUT]: 官网源码的引用关系与 pages.yml 的触发路径。
// [OUTPUT]: 校验官网用到的每个站外文件改动后都会重新部署。
// [POS]: 运行时测试中的官网部署触发回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(import.meta.url);
const { yaml } = require(join(dirname(require.resolve("playwright-core/package.json")), "lib/utilsBundle.js"));
const pages = yaml.parse(readFileSync(join(repository, ".github/workflows/pages.yml"), "utf8"));

/** 一个文件引用的仓库内文件，认得相对路径与官网的 @ui 别名。 */
function references(file) {
  if (!/\.(?:ts|vue|css|mjs)$/.test(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(/["'(]((?:\.{1,2}|@ui)\/[^"'()\s]+)["')]/g)].flatMap(([, specifier]) => {
    const path = specifier.replace(/\?.*$/, "");
    const target = path.startsWith("@ui/") ? join(repository, "ui/src", path.slice(4)) : resolve(dirname(file), path);
    return [target, `${target}.ts`, `${target}/index.ts`].filter((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  });
}

test("changing any file the website reads from outside site/ redeploys it", () => {
  const seen = new Set();
  const queue = globSync("site/{src/**/*.{ts,vue,css},*.ts}", { cwd: repository }).map((path) => join(repository, path));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...references(file));
  }
  const outside = [...seen].map((file) => relative(repository, file)).filter((path) => !path.startsWith("site/")).sort();
  assert.ok(outside.includes("CHANGELOG.md") && outside.includes("extension/locales/index.json") && outside.includes("ui/src/styles/soft-theme.css"));
  assert.deepEqual(outside.filter((path) => !pages.on.push.paths.some((pattern) => matchesGlob(path, pattern))), []);
});
