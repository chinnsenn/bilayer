// [INPUT]: 官网商店版本说明、各语言文案与仓库里的 storeStatus.json。
// [OUTPUT]: 校验九种语言都写出两个版本号，没有信息时什么都不显示。
// [POS]: 运行时测试中的官网商店状态展示回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { test } from "vitest";
import { COPY } from "../../site/src/content/copy.ts";
import { STORE_STATUS, storeVersionNotes } from "../../site/src/lib/storeStatus.ts";

test("every language names the installable version before the one in review", () => {
  for (const [locale, { storeVersions }] of Object.entries(COPY)) {
    const [available, inReview, ...rest] = storeVersionNotes({ available: "9.8.7", inReview: "9.9.0" }, storeVersions);
    assert.ok(available.includes("9.8.7"), locale);
    assert.ok(inReview.includes("9.9.0"), locale);
    assert.notEqual(available.replace("9.8.7", ""), inReview.replace("9.9.0", ""), locale);
    assert.deepEqual(rest, []);
    assert.ok(![available, inReview].some((note) => note.includes("{version}")), locale);
  }
});

test("missing versions are left out, and the repository ships no store status", () => {
  const { storeVersions } = COPY.zh_CN;
  assert.deepEqual(storeVersionNotes({ available: "0.4.0", inReview: null }, storeVersions), ["0.4.0 可安装"]);
  assert.deepEqual(storeVersionNotes({ available: null, inReview: "0.5.0" }, storeVersions), ["0.5.0 审核中"]);
  for (const [store, status] of Object.entries(STORE_STATUS)) assert.deepEqual(storeVersionNotes(status, storeVersions), [], store);
});
