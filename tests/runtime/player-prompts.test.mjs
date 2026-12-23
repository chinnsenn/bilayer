import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  geometryEnvironment,
  geometryGraph,
  screenshotPlayer,
  screenshotSubtitle,
} from "./helpers/playerGeometryHarness.mjs";

const graph = await geometryGraph(new URL("../../extension/src/content/playerPrompts.ts", import.meta.url));
const prompts = [];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const controller of prompts.splice(0)) controller.dispose();
  vi.useRealTimers();
});

function setup(options = {}, subtitles = [screenshotSubtitle]) {
  const environment = geometryEnvironment(options);
  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const controller = result.modules.consumer.createPlayerPrompts({
    adapter: environment.adapter,
    getSubtitleRects: () => subtitles,
  });
  prompts.push(controller);
  controller.update({ key: "entry", title: "entry", message: "entry", close() {} });
  return {
    ...environment,
    controller,
    host: environment.mount.children[0],
    props: () => environment.apps[0].props(),
  };
}

test("截图 256：player 提示宿主从视口投影到播放器局部原点", () => {
  const page = setup();
  expect(page.host.style.position).toBe("absolute");
  expect(page.host.style.left).toBe("0px");
  expect(page.host.style.top).toBe("0px");
  expect(page.host.style.width).toBe("880px");
  expect(page.host.style.height).toBe("495px");
});

test("截图 256：卡片底边在局部字幕上沿之上 24px", () => {
  const page = setup();
  expect(page.props().anchor).toEqual({ left: 440, top: 286, width: 420 });
});
test("subtitle changes relocate the current prompt and ignore movements within two pixels", () => {
  const subtitles = [];
  const page = setup({}, subtitles);
  expect(page.props().anchor.top).toBe(431);
  subtitles.push({ ...screenshotSubtitle });
  page.controller.refreshPosition();
  expect(page.props().anchor.top).toBe(286);
  subtitles[0].top -= 2;
  page.controller.refreshPosition();
  expect(page.props().anchor.top).toBe(286);
  subtitles[0].top -= 10;
  page.controller.refreshPosition();
  expect(page.props().anchor.top).toBe(274);
  subtitles.length = 0;
  page.controller.refreshPosition();
  expect(page.props().anchor.top).toBe(431);
});

test("低位字幕不把提示锚点推入控制栏安全区", () => {
  const page = setup({}, [{ ...screenshotSubtitle, top: 755 }]);
  expect(page.props().anchor.top).toBe(431);
});

test("没有字幕时，卡片底边在局部控制栏上沿之上 16px", () => {
  const page = setup({}, []);
  expect(page.props().anchor.top).toBe(431);
});

test("DESIGN 392：入口气泡贴在控制栏上方，箭头落在入口按钮的水平范围内", () => {
  const page = setup();
  const entry = page.props().entry;
  // 装置里的入口按钮是视口 820..852，播放器左边 46，所以局部中心 790、按钮局部范围 774..806。
  expect(entry.pointer).toBe(790);
  expect(entry.x).toBe(734); // 气泡 260 宽，夹边后中心最多 880 - 130 - 16
  expect(entry.bottomY).toBe(310 - 24); // 有字幕行时与提示卡共用 24px 字幕上沿净空（局部 310）
  const arrowOffset = Math.max(20, Math.min(entry.pointer - (entry.x - 130), 240)) - 6;
  const arrowCenter = entry.x - 130 + arrowOffset + 6;
  expect(arrowCenter).toBeGreaterThanOrEqual(774);
  expect(arrowCenter).toBeLessThanOrEqual(806);
});

test("没有字幕行时入口气泡底边落在控制栏上方 8px", () => {
  const page = setup({}, []);
  expect(page.props().entry.bottomY).toBe(447 - 8); // 控制栏上方 8px
});

test("player coach 的目标与提示点统一从视口投影到提示宿主", () => {
  const page = setup();
  page.controller.coach([{
    message: "second",
    target: { x: 500, y: 400, width: 200, height: 40 },
    tip: { x: 600, y: 390 },
  }]);
  expect(page.props().coach).toEqual([{
    message: "second",
    target: { x: 454, y: 110, width: 200, height: 40 },
    tip: { x: 554, y: 100 },
  }]);
});

test("缩放挂载根：宿主、字幕锚点与 coach 大小均使用局部单位", () => {
  const page = setup({ scaleX: 2, scaleY: 1.5 });
  page.controller.coach([{
    message: "second",
    target: { x: 500, y: 400, width: 200, height: 60 },
    tip: { x: 600, y: 390 },
  }]);
  expect(page.host.style.width).toBe("440px");
  expect(page.host.style.height).toBe("330px");
  expect(page.props().anchor.left).toBe(220);
  expect(page.props().anchor.top).toBeCloseTo((600 - 290) / 1.5 - 24);
  expect(page.props().coach[0].target).toEqual({ x: 227, y: 110 / 1.5, width: 100, height: 40 });
  expect(page.props().coach[0].tip).toEqual({ x: 277, y: 100 / 1.5 });
});

test("挂载根大于播放器：宿主投影保留播放器内缩，锚点仍相对宿主", () => {
  const page = setup({
    mountBounds: { left: 6, top: 230, width: 1000, height: 600 },
    scaleX: 2,
    scaleY: 2,
  });
  expect(page.host.style.left).toBe("20px");
  expect(page.host.style.top).toBe("30px");
  expect(page.props().anchor.top).toBe(131);
});

test("Netflix viewport：挂载根偏移与缩放不改变 fixed 宿主和字幕锚点", () => {
  const page = setup({ coordinateSpace: "viewport", scaleX: 2, scaleY: 1.5 });
  expect(page.host.style.position).toBe("fixed");
  expect(page.host.style.left).toBe(`${screenshotPlayer.left}px`);
  expect(page.host.style.top).toBe(`${screenshotPlayer.top}px`);
  expect(page.host.style.width).toBe("880px");
  expect(page.host.style.height).toBe("495px");
  expect(page.props().anchor).toEqual({ left: 440, top: 286, width: 420 });
  page.controller.coach([{
    message: "second",
    target: { x: 500, y: 400, width: 200, height: 40 },
    tip: { x: 600, y: 390 },
  }]);
  expect(page.props().coach).toEqual([{
    message: "second",
    target: { x: 454, y: 110, width: 200, height: 40 },
    tip: { x: 554, y: 100 },
  }]);
});

test("Netflix viewport：无字幕时控制栏仍按 fixed 宿主原点换算", () => {
  const page = setup({ coordinateSpace: "viewport" }, []);
  expect(page.props().anchor.top).toBe(431);
});

test("setSuppressed 压制底部提示胶囊但保留 coach 引导层", () => {
  const page = setup();
  expect(page.props().prompt).not.toBeNull();
  expect(page.host.hidden).toBe(false);
  page.controller.setSuppressed(true);
  expect(page.props().prompt).toBeNull();
  expect(page.host.hidden).toBe(true);
  page.controller.coach([{
    message: "second",
    target: { x: 500, y: 400, width: 200, height: 40 },
    tip: { x: 600, y: 390 },
  }]);
  expect(page.host.hidden).toBe(false);
  expect(page.props().prompt).toBeNull();
  expect(page.props().coach).toHaveLength(1);
  page.controller.setSuppressed(false);
  expect(page.props().prompt).not.toBeNull();
});
