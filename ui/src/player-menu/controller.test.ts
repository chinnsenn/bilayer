import { menuState as state, trackControllers } from "../../../tests/runtime/helpers/playerMenuFixture";
import { expect, it, vi } from "vitest";
import { geometryEnvironment, geometryGraph } from "../../../tests/runtime/helpers/playerGeometryHarness.mjs";
import { prepareModuleGraph } from "../../../tests/runtime/helpers/esm-test-loader.mjs";
import type { createPlayerQuickMenu } from "./controller";

const graph = await geometryGraph(new URL("./controller.ts", import.meta.url));
const failedFontGraph = await prepareModuleGraph({
  modules: { consumer: new URL("./controller.ts", import.meta.url) },
  stubs: [
    {
      specifier: "vue",
      code: `
        export const ref = (value) => ({ value });
        export const shallowRef = ref;
        export const nextTick = () => Promise.resolve();
        export const h = (type, props, children) => ({ type, props, children });
        export const createApp = (component) => globalThis.renderApp(component);
      `,
    },
    { specifier: /\.vue$/, code: "export default {};" },
    { specifier: "i18next-vue", code: "export default {};" },
    {
      specifier: /(?:^|\/)i18n$/,
      code: `export const t = (key) => key; export const translator = { instance: { language: 'en', on() {}, off() {} } };`,
    },
    { specifier: /\/fonts$/, code: "export const loadSoftFonts = () => Promise.reject(new Error('font load failed'));" },
    { specifier: /\?(inline|url)$/, code: "export default '';" }
  ],
});
const controllers = trackControllers();


it.each([
  ["player", 1, 1],
  ["viewport", 1, 1],
  ["player", 2, 1.5],
] as const)(
  "%s（缩放 %s × %s）：字幕矩形不被读取，高低位置变化不改变 8px 落点与密度",
  async (coordinateSpace, scaleX, scaleY) => {
    const environment = geometryEnvironment({ coordinateSpace, scaleX, scaleY });
    const subtitle = { left: 200, top: 600, right: 700, bottom: 640, width: 500, height: 40 };
    const getSubtitleRects = vi.fn(() => [subtitle]);
    const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
    const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
    const create = consumer.createPlayerQuickMenu;
    const controller = create({
      adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
      pageDocument: environment.globals.document as unknown as Document,
      pageWindow: environment.globals.window as unknown as Window,
      getButton: () => environment.button as unknown as HTMLElement,
      getAnchor: () => environment.button as unknown as Element,
      getState: state,
      // 测试专属旧输入：不恢复生产合同，重新引入字幕依赖时必须触发访问哨兵或几何失败。
      ...{ getSubtitleRects },
      onAction: () => true,
      onOpenSettings() {},
    });
    controllers.push(controller);
    expect(controller.open()).toBe(true);
    await vi.runAllTimersAsync();

    const rendered = environment.apps[0];
    const portal = environment.mount.children[0];
    const panel = rendered.root.firstElementChild.getBoundingClientRect();
    const bounds = environment.mount.getBoundingClientRect();
    const left = bounds.left + Number.parseFloat(portal.style.left) * scaleX;
    const top = bounds.top + Number.parseFloat(portal.style.top) * scaleY;
    expect(rendered.props().density).toBe("std");
    expect(portal.style.visibility).toBe("visible");
    expect(left).toBeGreaterThanOrEqual(bounds.left + 16);
    expect(left + panel.width).toBeLessThanOrEqual(bounds.right - 16);
    expect(top).toBeGreaterThanOrEqual(bounds.top + 16);
    expect(top + panel.height).toBe(environment.button.getBoundingClientRect().top - 8);
    for (const subtitleTop of [320, 760, 600]) {
      subtitle.top = subtitleTop;
      subtitle.bottom = subtitleTop + subtitle.height;
      controller.refresh();
      await vi.runAllTimersAsync();
      expect(Number.parseFloat(portal.style.left)).toBe((left - bounds.left) / scaleX);
      expect(Number.parseFloat(portal.style.top)).toBe((top - bounds.top) / scaleY);
      expect(rendered.props().density).toBe("std");
    }
    expect(getSubtitleRects).not.toHaveBeenCalled();
  },
);

it("窄播放器在缩放与滚动后保持面板边界，锚点贴近上沿时关闭", async () => {
  const playerBounds = { left: 110, top: 64, width: 330, height: 180 };
  const scaleX = 1.25;
  const scaleY = 0.75;
  const environment = geometryEnvironment({ playerBounds, scaleX, scaleY });
  const { button, mount, globals } = environment;
  button.box = { left: 400, top: 64, width: 30, height: 24 };
  mount.clientLeft = 2;
  mount.clientTop = 3;
  const scrollListeners = new Set<() => void>();
  const pageWindow = globals.window as unknown as Window;
  pageWindow.addEventListener = ((type: string, listener: () => void) => {
    if (type === "scroll") scrollListeners.add(listener);
  }) as Window["addEventListener"];
  pageWindow.removeEventListener = ((type: string, listener: () => void) => {
    if (type === "scroll") scrollListeners.delete(listener);
  }) as Window["removeEventListener"];
  const result = graph.run({ ...globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const { createPlayerQuickMenu: create } = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const controller = create({
    adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument: globals.document as unknown as Document,
    pageWindow,
    getButton: () => button as unknown as HTMLElement,
    getAnchor: () => button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);

  controller.open();
  await vi.runAllTimersAsync();
  expect(button.attributes.get("aria-expanded")).toBe("false");
  expect(mount.children).toHaveLength(0);

  button.box.top = 140;
  controller.open();
  await vi.runAllTimersAsync();
  const portal = mount.children[0];
  const panel = environment.apps.at(-2)!;
  expect(panel.props().density).toBe("tiny");
  expect(portal.style.visibility).toBe("visible");
  mount.scrollLeft = 17;
  mount.scrollTop = 25;
  for (const onScroll of scrollListeners) onScroll();
  const left = playerBounds.left + (Number.parseFloat(portal.style.left) - mount.scrollLeft + mount.clientLeft) * scaleX;
  const top = playerBounds.top + (Number.parseFloat(portal.style.top) - mount.scrollTop + mount.clientTop) * scaleY;
  const box = panel.root.firstElementChild.getBoundingClientRect();
  expect(left).toBeGreaterThanOrEqual(playerBounds.left);
  expect(left + box.width).toBeLessThanOrEqual(playerBounds.left + playerBounds.width);
  expect(top).toBeGreaterThanOrEqual(playerBounds.top);
  expect(top + box.height).toBeCloseTo(button.box.top - 8);

  playerBounds.width = 300;
  controller.refresh();
  await vi.runAllTimersAsync();
  expect(button.attributes.get("aria-expanded")).toBe("false");
  expect(mount.children).toHaveLength(0);
});

it("font loading failure does not report an unrelated user action failure", async () => {
  const environment = geometryEnvironment();
  const result = failedFontGraph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const create = consumer.createPlayerQuickMenu;
  const controller = create({
    adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument: environment.globals.document as unknown as Document,
    pageWindow: environment.globals.window as unknown as Window,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: async () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);
  expect(controller.open()).toBe(true);
  await Promise.resolve();
  await vi.runAllTimersAsync();
  const panel = environment.apps[0].props();
  expect(panel.failed).toBe(false);
  expect(await panel.run({ type: "visibility", value: false })).toBe(true);
  expect(environment.apps[0].props().failed).toBe(false);
});

it("打开时几何暂缺，下一帧几何可用后面板最终可见", async () => {
  const environment = geometryEnvironment();
  let available = false;
  const originalGetFrame = environment.adapter.geometry.getFrame;
  environment.adapter.geometry.getFrame = () => {
    const current = originalGetFrame();
    return available ? current : { ...current, playerBounds: null };
  };
  const pageWindow = environment.globals.window as unknown as Window;
  const pending: FrameRequestCallback[] = [];
  pageWindow.requestAnimationFrame = (callback) => pending.push(callback);
  pageWindow.cancelAnimationFrame = () => {};
  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const create = consumer.createPlayerQuickMenu;
  const controller = create({
    adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument: environment.globals.document as unknown as Document,
    pageWindow,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });

  expect(controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  const portal = environment.mount.children[0];
  expect(portal.style.visibility).not.toBe("visible");
  expect(pending).toHaveLength(1);
  available = true;
  pending.shift()?.(0);
  await vi.runAllTimersAsync();
  expect(portal.style.visibility).toBe("visible");
  controller.dispose();
});
it("几何缺失 30 帧时关闭，重开后仍可在第 30 帧显示", async () => {
  const environment = geometryEnvironment();
  const getFrame = environment.adapter.geometry.getFrame;
  let available = false;
  const pageWindow = environment.globals.window as unknown as Window;
  const pending: FrameRequestCallback[] = [];
  pageWindow.requestAnimationFrame = (callback) => pending.push(callback);
  pageWindow.cancelAnimationFrame = () => {};
  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const create = consumer.createPlayerQuickMenu;
  const controller = create({
    adapter: {
      ...environment.adapter,
      geometry: {
        ...environment.adapter.geometry,
        getFrame: () => available ? getFrame() : { playerBounds: null },
      },
    } as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument: environment.globals.document as unknown as Document,
    pageWindow,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });

  controllers.push(controller);
  for (const recover of [false, true]) {
    expect(controller.open()).toBe(true);
    const portal = environment.mount.children[0];
    for (let frame = 1; frame <= 30; frame += 1) {
      await vi.runAllTimersAsync();
      expect(portal.style.visibility).not.toBe("visible");
      expect(pending).toHaveLength(1);
      available = recover && frame === 30;
      pending.shift()!(0);
    }
    await vi.runAllTimersAsync();
    expect(controller.opened).toBe(recover);
    expect(environment.button.attributes.get("aria-expanded")).toBe(String(recover));
    if (recover) expect(portal.style.visibility).toBe("visible");
    else expect(environment.mount.children).not.toContain(portal);
  }
});
it("外点关闭不抢焦点", async () => {
  const environment = geometryEnvironment();
  const pageDocument = environment.globals.document as unknown as Document;
  const listeners = new Map<string, (event: unknown) => void>();
  pageDocument.addEventListener = ((type: string, callback: (event: unknown) => void) => {
    listeners.set(type, callback);
  }) as Document["addEventListener"];
  pageDocument.removeEventListener = ((type: string) => {
    listeners.delete(type);
  }) as Document["removeEventListener"];
  const focus = vi.fn();
  environment.button.focus = focus;
  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const create = consumer.createPlayerQuickMenu;
  const controller = create({
    adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument,
    pageWindow: environment.globals.window as unknown as Window,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);
  expect(controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(environment.button.attributes.get("aria-expanded")).toBe("true");
  listeners.get("pointerdown")!({ composedPath: () => [] });
  expect(controller.opened).toBe(false);
  expect(focus).not.toHaveBeenCalled();
  controller.dispose();
});

/** 使用真实装置节点表达焦点；布局、显示与焦点请求的生命周期由生产 controller 驱动。 */
function secondFocusHarness(hasSecond = true) {
  const environment = geometryEnvironment();
  const initialFocus = environment.globals.document.createElement();
  const stageSecond = environment.globals.document.createElement();
  const probeSecond = environment.globals.document.createElement();
  const userFocus = environment.globals.document.createElement();
  stageSecond.setAttribute("data-fid", "second");
  probeSecond.setAttribute("data-fid", "second");
  const pageDocument = Object.assign(environment.globals.document, { activeElement: initialFocus });
  const focusEvents: { target: typeof stageSecond; visible: boolean }[] = [];
  for (const target of [initialFocus, stageSecond, probeSecond, userFocus]) {
    Object.defineProperty(target, "focus", { value: () => {
      pageDocument.activeElement = target;
      if (target === stageSecond || target === probeSecond) {
        focusEvents.push({ target, visible: environment.mount.children[0]?.style.visibility === "visible" });
      }
    } });
  }
  const controls: { panel: typeof stageSecond; second: typeof stageSecond }[] = [];
  function findAttribute(node: typeof stageSecond, name: string, value: string): typeof stageSecond | null {
    if (node.attributes.get(name) === value) return node;
    for (const child of node.children) {
      const found = findAttribute(child, name, value);
      if (found) return found;
    }
    return null;
  }
  const renderApp = environment.globals.renderApp;
  environment.globals.renderApp = (component) => {
    const app = renderApp(component);
    const mount = app.mount;
    app.mount = (root) => {
      const mounted = mount(root);
      const panel = root.firstElementChild;
      if (panel) {
        const second = root.inert ? probeSecond : stageSecond;
        controls.push({ panel, second });
        if (hasSecond) panel.append(second);
      }
      Object.defineProperty(root, "querySelector", { value: (selector: string) => {
        const attribute = selector.match(/\[([^=]+)=["']([^"']+)["']\]/);
        return attribute ? findAttribute(root, attribute[1], attribute[2]) : null;
      } });
      return mounted;
    };
    return app;
  };
  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const controller = consumer.createPlayerQuickMenu({
    adapter: environment.adapter as unknown as Parameters<typeof createPlayerQuickMenu>[0]["adapter"],
    pageDocument: pageDocument as unknown as Document,
    pageWindow: environment.globals.window as unknown as Window,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);
  return { environment, controller, pageDocument, initialFocus, stageSecond, probeSecond, userFocus, focusEvents,
    showSecond: () => { for (const { panel, second } of controls) panel.append(second); } };
}

it("second picker moves focus to the visible stage control once and updates respect later user focus", async () => {
  const h = secondFocusHarness();
  expect(h.controller.open("second")).toBe(true);
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  expect(h.environment.mount.children[0].style.visibility).not.toBe("visible");
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.stageSecond);
  expect(h.pageDocument.activeElement).not.toBe(h.probeSecond);
  expect(h.focusEvents.map((event) => event.visible)).toEqual([true]);
  h.userFocus.focus();
  h.controller.update();
  h.controller.refresh();
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.userFocus);
  expect(h.focusEvents.map((event) => event.visible)).toEqual([true]);
});

it("ordinary open preserves focus and second open reuses the visible panel for one focus transfer", async () => {
  const h = secondFocusHarness();
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  expect(h.focusEvents).toEqual([]);
  expect(h.controller.open()).toBe(false);
  const portal = h.environment.mount.children[0];
  expect(h.controller.open("second")).toBe(true);
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.stageSecond);
  expect(h.pageDocument.activeElement).not.toBe(h.probeSecond);
  expect(h.environment.mount.children[0]).toBe(portal);
  expect(h.focusEvents.map((event) => event.visible)).toEqual([true]);
});

it.each(["close", "dispose"] as const)("second picker preserves focus after a late %s", async (ending) => {
  const h = secondFocusHarness();
  expect(h.controller.open("second")).toBe(true);
  if (ending === "close") h.controller.close({ restoreFocus: false });
  else h.controller.dispose();
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  expect(h.focusEvents).toEqual([]);
  if (ending === "close") {
    expect(h.controller.open()).toBe(true);
    await vi.runAllTimersAsync();
    expect(h.pageDocument.activeElement).toBe(h.initialFocus);
    expect(h.focusEvents).toEqual([]);
  }
});

it("a missing second control preserves focus even when the control appears after the request is consumed", async () => {
  const h = secondFocusHarness(false);
  expect(h.controller.open("second")).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  expect(h.focusEvents).toEqual([]);
  h.showSecond();
  h.userFocus.focus();
  h.controller.update();
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.userFocus);
  expect(h.focusEvents).toEqual([]);
});

it("second focus stays on the original control until late player geometry makes the panel visible", async () => {
  const h = secondFocusHarness();
  const getFrame = h.environment.adapter.geometry.getFrame;
  let available = false;
  const frames: FrameRequestCallback[] = [];
  Object.defineProperty(h.environment.adapter.geometry, "getFrame", { value: () => {
    const frame = getFrame();
    return available ? frame : { ...frame, playerBounds: null };
  } });
  Object.defineProperty(h.environment.globals.window, "requestAnimationFrame", { value: (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  } });
  expect(h.controller.open("second")).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.initialFocus);
  expect(h.environment.mount.children[0].style.visibility).not.toBe("visible");
  expect(h.focusEvents).toEqual([]);
  available = true;
  for (const frame of frames.splice(0)) frame(0);
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(h.stageSecond);
  expect(h.pageDocument.activeElement).not.toBe(h.probeSecond);
  expect(h.focusEvents.map((event) => event.visible)).toEqual([true]);
});
