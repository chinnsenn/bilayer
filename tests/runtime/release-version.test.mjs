// [INPUT]: 发布版本登记脚本与真实的 package.json、package-lock.json、CHANGELOG。
// [OUTPUT]: 校验填写发布日期与换到下一个版本只改该改的几行。
// [POS]: 运行时测试中的版本登记回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { nextPatchVersion, setReleaseDate, startNextVersion } from "../../scripts/release-version.mjs";
import { assertChangelogVersion } from "../../scripts/versioning.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const files = { manifest: read("package.json"), lockfile: read("package-lock.json"), changelog: read("CHANGELOG.md") };
const current = JSON.parse(files.manifest).version;

function changedLines(before, after) {
  const known = new Set(before.split("\n"));
  return after.split("\n").filter((line) => !known.has(line));
}

test("dating a release changes only its heading and can be repeated on a later day", () => {
  const dated = setReleaseDate(files.changelog, current, "2027-01-05");
  assert.deepEqual(changedLines(files.changelog, dated), [`## ${current} (2027-01-05)`]);
  const later = setReleaseDate(dated, current, "2027-01-06");
  assert.deepEqual(changedLines(dated, later), [`## ${current} (2027-01-06)`]);
  assert.throws(() => setReleaseDate(files.changelog, current, "2027-02-30"), /invalid/);
  assert.throws(() => setReleaseDate(files.changelog, "99.0.0", "2027-01-05"), /does not match/);
});

test("starting the next version keeps every other byte and satisfies the changelog guard", () => {
  const next = startNextVersion(files, current, "2027-01-05");
  assert.equal(next.version, nextPatchVersion(current));
  assert.equal(JSON.parse(next.manifest).version, next.version);
  const lock = JSON.parse(next.lockfile);
  assert.deepEqual([lock.version, lock.packages[""].version], [next.version, next.version]);
  assert.deepEqual({ ...lock.packages, "": null }, { ...JSON.parse(files.lockfile).packages, "": null });
  assertChangelogVersion(next.changelog, next.version);
  assert.ok(next.changelog.includes(`## ${next.version} (unreleased)\n\n## ${current} (2027-01-05)\n`));
  assert.equal(changedLines(files.manifest, next.manifest).length, 1);
});

test("a branch that already moved on is left alone", () => {
  assert.equal(startNextVersion(files, "0.0.1", "2027-01-05"), null);
  assert.equal(nextPatchVersion("0.9.9"), "0.9.10");
});
