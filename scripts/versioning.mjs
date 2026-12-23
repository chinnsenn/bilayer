import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
export function assertChangelogVersion(changelog, packageVersion, { requireReleaseDate = false } = {}) {
  const heading = changelog.split(/\r?\n/).find((line) => line.startsWith("## "));
  const match = heading?.match(/^## (\d+\.\d+\.\d+) \((unreleased|\d{4}-\d{2}-\d{2})\)$/);
  if (!match) throw new Error("CHANGELOG.md must start with ## x.y.z (unreleased) or ## x.y.z (YYYY-MM-DD)");
  if (match[1] !== packageVersion) {
    throw new Error(`CHANGELOG.md version ${match[1]} does not match package.json ${packageVersion}`);
  }
  if (match[2] !== "unreleased") {
    const date = new Date(`${match[2]}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[2]) {
      throw new Error(`CHANGELOG.md release date ${match[2]} is invalid`);
    }
  }
  if (requireReleaseDate && match[2] === "unreleased") {
    throw new Error("CHANGELOG.md first version heading must have a release date, not (unreleased)");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [changelogPath, packageVersion, option] = process.argv.slice(2);
  if (!changelogPath || !packageVersion || (option && option !== "--require-release-date")) {
    console.error("Usage: node scripts/versioning.mjs <CHANGELOG.md> <version> [--require-release-date]");
    process.exit(1);
  }
  try {
    assertChangelogVersion(readFileSync(changelogPath, "utf8"), packageVersion, {
      requireReleaseDate: option === "--require-release-date",
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
