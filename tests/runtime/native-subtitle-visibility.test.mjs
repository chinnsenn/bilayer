import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const shouldHide = (await loadModuleGraph({
  modules: { visibility: new URL("../../extension/src/content/nativeSubtitleVisibility.ts", import.meta.url) }
})).modules.visibility.nativeSubtitleShouldHide;

const base = { active: true, nativeOff: false, subtitlesVisible: true, hasActiveCue: true };

test("visible overlay text replaces the native rendering for its active interval", () => {
  assert.equal(shouldHide(base), true);
  assert.equal(shouldHide({ ...base, hasActiveCue: false }), false);
});

test("an explicit hide suppresses the native renderer even without a cue", () => {
  assert.equal(shouldHide({ ...base, subtitlesVisible: false, hasActiveCue: false }), true);
});

test("inactive controls or native Off release the native renderer for either display intent", () => {
  for (const subtitlesVisible of [false, true]) {
    assert.equal(shouldHide({ ...base, subtitlesVisible, active: false }), false);
    assert.equal(shouldHide({ ...base, subtitlesVisible, nativeOff: true }), false);
  }
});

test("ownsRendering keeps native subtitles hidden during cue gaps while active and native is on", () => {
  assert.equal(shouldHide({ ...base, hasActiveCue: false, ownsRendering: true }), true);
  assert.equal(shouldHide({ ...base, hasActiveCue: false, ownsRendering: false }), false);
  assert.equal(shouldHide({ ...base, hasActiveCue: false, ownsRendering: true, active: false }), false);
  assert.equal(shouldHide({ ...base, hasActiveCue: false, ownsRendering: true, nativeOff: true }), false);
});
