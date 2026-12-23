// [INPUT]: 原五项生产见证、真实结果与独立成功对照。
// [OUTPUT]: 将 B01–B05 纳入默认 runtime 回归门禁。
// [POS]: invariant 重放脚本的 Vitest 入口，不依赖 Git 历史。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { test } from "vitest";
import { replays } from "./invariant-replay.mjs";

for (const id of ["B01", "B02", "B03", "B04", "B05"]) {
  test(`${id} original witness and boundary controls satisfy the current production invariant`, async () => {
    assert.equal(typeof replays[id], "function", `${id} original witness must remain registered`);
    const actual = await replays[id]();
    assert.equal(actual.violated, false, `${id} must not regress`);
    console.log(JSON.stringify({ id, violated: actual.violated, boundaries: actual.boundaries.length }));
  }, 15000);
}
