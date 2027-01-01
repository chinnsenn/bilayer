// [INPUT]: 官网版本解析、各语言文案与 CHANGELOG 标题。
// [OUTPUT]: 校验官网只展示已发布版本，文案不写死版本号。
// [POS]: 运行时测试中的官网版本回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { test } from "vitest";
import { COPY } from "../../site/src/content/copy.ts";
import { latestReleasedVersion, RELEASED_VERSION, withVersion } from "../../site/src/lib/release.ts";

test("the site skips an unreleased changelog heading", () => {
  const changelog = "# Changelog\n\n## 0.5.0 (unreleased)\n\n- Next.\n\n## 0.4.0 (2026-12-22)\n\n## 0.3.0 (2026-12-15)\n";
  assert.equal(latestReleasedVersion(changelog), "0.4.0");
  assert.equal(latestReleasedVersion(changelog.replace("(unreleased)", "(2027-01-05)")), "0.5.0");
  assert.throws(() => latestReleasedVersion("## 0.1.0 (unreleased)\n"), /no dated release heading/);
});

test("the install lead follows the released version in every site language", () => {
  assert.match(RELEASED_VERSION, /^\d+\.\d+\.\d+$/);
  for (const [locale, copy] of Object.entries(COPY)) {
    const lead = withVersion(copy.install.lead, "9.8.7");
    assert.ok(lead.includes("9.8.7"), locale);
    assert.ok(!lead.includes("{version}"), locale);
  }
});

test("site copy carries no hard-coded product version", () => {
  assert.doesNotMatch(JSON.stringify(COPY), /\b\d+\.\d+\.\d+\b/);
});
