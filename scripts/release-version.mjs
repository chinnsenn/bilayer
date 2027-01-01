// [INPUT]: package.json、package-lock.json 与 CHANGELOG.md 的首个版本标题。
// [OUTPUT]: 填写发布日期，或在发布后换到下一个补丁版本。
// [POS]: 发布前后的版本登记，由 release-prepare.yml 和 release.yml 运行，也可以在本地运行。分支对齐由 align-dev.mjs 负责。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertChangelogVersion } from "./versioning.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export function setReleaseDate(changelog, version, date) {
  assertChangelogVersion(changelog, version);
  const dated = changelog.replace(/^## \S+ \([^)]*\)/m, `## ${version} (${date})`);
  assertChangelogVersion(dated, version, { requireReleaseDate: true });
  return dated;
}

export function nextPatchVersion(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

/** 只换顶层版本号，保留文件其余内容和格式。 */
function replaceVersion(json, from, to, count) {
  let replaced = 0;
  const text = json.replace(/^( {2}| {6})"version": "([^"]+)"/gm, (match, indent, version) => {
    if (replaced >= count || version !== from) return match;
    replaced += 1;
    return `${indent}"version": "${to}"`;
  });
  if (replaced !== count) throw new Error(`Expected ${count} version fields set to ${from}, found ${replaced}`);
  return text;
}

/** 发布完成后开始下一个版本。项目已经往前走时返回 null，不改动任何内容。 */
export function startNextVersion({ manifest, lockfile, changelog }, released, date) {
  if (JSON.parse(manifest).version !== released) return null;
  const next = nextPatchVersion(released);
  const dated = setReleaseDate(changelog, released, date);
  return {
    version: next,
    manifest: replaceVersion(manifest, released, next, 1),
    lockfile: replaceVersion(lockfile, released, next, 2),
    changelog: dated.replace(/^## /m, `## ${next} (unreleased)\n\n## `),
  };
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const paths = { manifest: "package.json", lockfile: "package-lock.json", changelog: "CHANGELOG.md" };
  const read = (name) => readFileSync(join(projectRoot, paths[name]), "utf8");
  const write = (name, text) => writeFileSync(join(projectRoot, paths[name]), text);
  try {
    if (command === "date" && args.length === 1) {
      write("changelog", setReleaseDate(read("changelog"), JSON.parse(read("manifest")).version, args[0]));
    } else if (command === "next" && args.length === 2) {
      const next = startNextVersion({ manifest: read("manifest"), lockfile: read("lockfile"), changelog: read("changelog") }, ...args);
      if (next) for (const name of Object.keys(paths)) write(name, next[name]);
      console.log(next?.version ?? "");
    } else {
      throw new Error("usage: release-version.mjs date <YYYY-MM-DD> | next <released-version> <YYYY-MM-DD>");
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
