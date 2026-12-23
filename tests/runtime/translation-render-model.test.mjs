import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { createTranslationRenderModel } = (await loadModuleGraph({ modules: {
  model: new URL("../../extension/src/content/translation_render_model.ts", import.meta.url),
}, globals: { fetch() { assert.fail("render must not fetch"); }, chrome: { runtime: {
  connect() { assert.fail("render must not connect"); }, sendMessage() { assert.fail("render must not send"); },
} } } })).modules.model;

test("accepted text is idempotent and first acceptance wins; failed gaps stay blank", () => {
  const m = createTranslationRenderModel(); m.setContext("episode:73:ja");
  assert.equal(m.accept("episode:73:ja", "cue-73", "猫来了").changed, true);
  assert.equal(m.accept("episode:73:ja", "cue-73", "猫来了").changed, false);
  assert.equal(m.accept("episode:73:ja", "cue-73", "冲突").changed, false);
  m.hydrate("episode:73:ja", [{ id: "cue-80", text: "明天见" }, { id: "cue-73", text: "冲突" }]);
  m.markFailed("episode:73:ja", ["cue-87", "cue-73"]);
  for (let frame = 0; frame < 60; frame++) {
    assert.equal(m.secondLine("cue-73"), "猫来了"); assert.equal(m.secondLine("cue-80"), "明天见");
    assert.equal(m.secondLine("cue-87"), ""); assert.equal(m.secondLine("unknown"), "");
  }
  assert.equal(m.accept("episode:73:ja", "cue-87", "恢复了").changed, true);
  assert.equal(m.secondLine("cue-87"), "恢复了");
});

test("context changes clear rows; old accept/hydrate/failure cannot affect the new projection", () => {
  const m = createTranslationRenderModel(); m.setContext("old"); m.accept("old", "cue-73", "旧文");
  m.setContext("new"); assert.equal(m.secondLine("cue-73"), "");
  assert.equal(m.accept("old", "cue-73", "迟到").changed, false);
  m.hydrate("old", [{ id: "cue-80", text: "旧缓存" }]);
  m.accept("new", "cue-87", "新文"); m.markFailed("old", ["cue-87"]);
  assert.equal(m.secondLine("cue-73"), ""); assert.equal(m.secondLine("cue-80"), "");
  assert.equal(m.secondLine("cue-87"), "新文");
  m.setContext("new"); assert.equal(m.secondLine("cue-87"), "新文");
  m.setContext("old"); assert.equal(m.secondLine("cue-87"), "");
});

test("markFailed discards stale context writes before current cue failure or acceptance", () => {
  const m = createTranslationRenderModel(); m.setContext("episode:80:ja");
  m.accept("episode:80:ja", "cue-87", "当前已接受正文");
  assert.equal(m.markFailed("episode:73:ja", ["cue-73", "cue-80", "cue-87"]).changed, false);
  assert.equal(m.secondLine("cue-73"), ""); assert.equal(m.secondLine("cue-87"), "当前已接受正文");
  assert.equal(m.markFailed("episode:80:ja", ["cue-73"]).changed, true, "stale failure did not create a row");
  assert.equal(m.markFailed("episode:80:ja", ["cue-73", "cue-87"]).changed, false, "failure is idempotent and preserves accepted rows");
  assert.equal(m.accept("episode:80:ja", "cue-73", "当前恢复正文").changed, true);
  assert.equal(m.accept("episode:80:ja", "cue-80", "当前新正文").changed, true);
  assert.equal(m.secondLine("cue-73"), "当前恢复正文"); assert.equal(m.secondLine("cue-80"), "当前新正文");
  assert.equal(m.secondLine("cue-87"), "当前已接受正文");
});
