import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
const graph = await prepareModuleGraph({ modules: {
  stage: new URL("../../ui/src/settings/appearance/stageLayout.ts", import.meta.url),
  line: new URL("../../ui/src/settings/appearance/lineStyle.ts", import.meta.url),
  defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url),
} });
const { modules } = graph.run();

for (const [width, height] of [[1280, 720], [640, 360], [320, 180], [160, 90], [2560, 1440]]) {
  for (const [primaryHeight, secondaryHeight, center] of [[40, 44, 67], [84, 40, 50], [300, 260, 95]]) {
    test(`画板与 overlay 同帧一致 ${width}×${height} / ${primaryHeight},${secondaryHeight} / ${center}%`, () => {
      const frame = { left: 0, top: 0, width, height };
      const mount = { append(node) { node.parentNode = this; } };
      const view = createOverlay({ coordinateSpace: "player", getMountTarget: () => mount, getMountFrame: () => frame });
      const settings = {
        ...modules.defaults.DEFAULT_SETTINGS,
        primaryCenterY: center,
        secondaryCenterY: center === 67 ? 79 : center,
        primaryFontSize: 80,
        secondaryFontSize: 22,
        primaryStrokeWidth: 2.5,
        primaryMaxWidth: 55,
        primaryBackgroundOpacity: 40,
      };
      Object.assign(view.host, { clientHeight: height });
      Object.assign(view.primary, { offsetHeight: primaryHeight });
      Object.assign(view.secondary, { offsetHeight: secondaryHeight });
      view.overlay.applySettings(settings);
      view.overlay.render({ primaryCues: ["上行"], secondaryCues: ["下行"] });
      const stage = modules.stage.layoutStage({ settings, heights: {
        primary: primaryHeight, secondary: secondaryHeight,
      }, frame });
      assert.equal(stage.height, height, "固定参考帧，不随长句增高");
      for (const role of ["primary", "secondary"]) {
        const style = modules.line.lineStyle(settings, role, frame);
        assert.equal(style.fontSize, view.host.style[`--player-${role}-subtitle-size`]);
        assert.equal(style.WebkitTextStroke.split(" ")[0], view.host.style[`--player-${role}-stroke-width`]);
        assert.equal(`${stage.rects[role].top}px`, view.host.style[`--${role}-subtitle-top`]);
        const limit = view.host.style[`--${role}-subtitle-max-height`];
        const natural = role === "primary" ? primaryHeight : secondaryHeight;
        assert.equal(stage.rects[role].height, limit === "" ? natural : Number.parseFloat(limit));
        assert.equal(style.padding, ["top", "inline", "bottom"].map((part) =>
          view.host.style[`--player-line-padding-${part}`]).join(" "));
        assert.equal(style.borderRadius, view.host.style["--player-line-radius"]);
      }
      assert.equal(modules.line.lineStyle(settings, "primary", frame).background, view.host.style["--primary-subtitle-background"]);
    });
  }
}
