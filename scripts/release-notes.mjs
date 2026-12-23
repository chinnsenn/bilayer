import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** 版本标题：`## <版本>` 后允许一个括号后缀，如 `(unreleased)` 或 `(2026-11-01)`。 */
function headingVersion(line) {
  return line.match(/^## (\S+)(?: \(.*\))?$/)?.[1];
}

export function extractReleaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const headings = lines.flatMap((line, index) => (line.startsWith("## ") ? [index] : []));
  const start = headings.find((index) => headingVersion(lines[index]) === version);
  if (start === undefined) throw new Error(`CHANGELOG.md has no ## ${version} section`);
  const end = headings.find((index) => index > start) ?? lines.length;
  return lines.slice(start + 1, end).join("\n").trim();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [version, ...extra] = process.argv.slice(2);
  if (!version || extra.length > 0) {
    console.error("Usage: node scripts/release-notes.mjs <version>");
    process.exit(1);
  }
  try {
    const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
    process.stdout.write(`${extractReleaseNotes(changelog, version)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
