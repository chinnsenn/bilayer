
import assert from "node:assert/strict";
import { test } from "vitest";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { pos, defaults } = (await loadModuleGraph({
  modules: {
    pos: new URL("../../extension/src/subtitlePosition.ts", import.meta.url),
    defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url)
  }
})).modules;
const plain = (v) => JSON.parse(JSON.stringify(v));

// 统一样本：定位区域 720px
const H = 720;

test("defaults carry finite row centers instead of a legacy null layout", () => {
  assert.equal(defaults.DEFAULT_SETTINGS.primaryCenterY, 67);
  assert.equal(defaults.DEFAULT_SETTINGS.secondaryCenterY, 79);
  for (const key of ["primaryCenterY", "secondaryCenterY"]) {
    assert.equal(Number.isFinite(defaults.DEFAULT_SETTINGS[key]), true, key);
  }
  assert.equal("subtitleLayoutPreset" in defaults.DEFAULT_SETTINGS, false);
  assert.equal("primaryVerticalOffset" in defaults.DEFAULT_SETTINGS, false);
});

test("centerFromRect rounds to one decimal and clamps to 0..100", () => {
  assert.equal(pos.centerFromRect({ top: 498.4, height: 40 }, H), 72); // 518.4/720 = 72%
  assert.equal(pos.centerFromRect({ top: 100, height: 33 }, 700), 16.6);
  assert.equal(pos.centerFromRect({ top: -50, height: 20 }, H), 0);
  assert.equal(pos.centerFromRect({ top: 900, height: 20 }, H), 100);
});

test("centerFromRect rejects missing rects and unusable areas instead of guessing", () => {
  assert.equal(pos.centerFromRect(null, H), null);
  assert.equal(pos.centerFromRect({ top: 10, height: 10 }, 0), null);
  assert.equal(pos.centerFromRect({ top: NaN, height: 10 }, H), null);
});

test("rectFromCenter keeps the box inside the container", () => {
  assert.deepEqual(plain(pos.rectFromCenter(0, H, 40)), { top: 0, height: 40 });
  assert.deepEqual(plain(pos.rectFromCenter(100, H, 40)), { top: 680, height: 40 });
  assert.deepEqual(plain(pos.rectFromCenter(50, H, 40)), { top: 340, height: 40 });
  assert.deepEqual(plain(pos.rectFromCenter(150, H, 40)), { top: 680, height: 40 });
  assert.deepEqual(plain(pos.rectFromCenter(50, 30, 40)), { top: 0, height: 40 });
  assert.equal(pos.rectFromCenter(null, H, 40), null);
});

test("a taller box grows upward and downward around the same center", () => {
  const one = plain(pos.rectFromCenter(67, H, 40));
  const two = plain(pos.rectFromCenter(67, H, 80));
  assert.equal(one.top + one.height / 2, two.top + two.height / 2);
  assert.ok(two.top < one.top);
});

test("round trip through both directions preserves the measured center", () => {
  // 盒高 44 时中心落在 (50*44/720)=3.06% … 96.94% 才不被容器边界截断，只在该可逆域内断言往返。
  for (const center of [10, 12.5, 50, 67, 79.9, 90]) {
    const rect = pos.rectFromCenter(center, H, 44);
    assert.equal(pos.centerFromRect(rect, H), center, String(center));
  }
});

test("centers outside the reversible domain clamp to the container edge", () => {
  assert.deepEqual(plain(pos.rectFromCenter(0, H, 44)), { top: 0, height: 44 });
  assert.equal(pos.centerFromRect(pos.rectFromCenter(0, H, 44), H), 3.1, "top-clamped box reports its real center");
  assert.deepEqual(plain(pos.rectFromCenter(100, H, 44)), { top: H - 44, height: 44 });
  assert.equal(pos.centerFromRect(pos.rectFromCenter(100, H, 44), H), 96.9, "bottom-clamped box reports its real center");
});
