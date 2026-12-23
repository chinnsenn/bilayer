import { menuState as state, trackControllers } from "../../../tests/runtime/helpers/playerMenuFixture";
import { expect, it, vi } from "vitest";
import { geometryEnvironment, geometryGraph } from "../../../tests/runtime/helpers/playerGeometryHarness.mjs";
import type { createPlayerQuickMenu } from "./controller";

const graph = await geometryGraph(new URL("./controller.ts", import.meta.url));
const controllers = trackControllers();


/** 只覆盖焦点与导航需要的 DOM 表面：属性、监听、focusin 冒泡与 ShadowRoot activeElement。 */
class FocusElement {
  tagName: string;
  parentNode: FocusElement | null = null;
  children: FocusElement[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(event: unknown) => void>>();
  style: Record<string, string> = {};
  shadowRoot: FocusShadow | null = null;
  ownerShadow: FocusShadow | null = null;
  box = { left: 0, top: 0, width: 0, height: 0 };
  offsetWidth = 0;
  offsetHeight = 0;
  scrollLeft = 0;
  scrollTop = 0;
  clientLeft = 0;
  clientTop = 0;
  inert = false;
  isConnected = true;
  focusOptions: { preventScroll?: boolean } | null | undefined;

  constructor(tagName = "div") {
    this.tagName = tagName;
  }

  get firstElementChild(): FocusElement | null {
    return this.children[0] ?? null;
  }

  get offsetParent(): FocusElement | null {
    return this.parentNode;
  }

  get parentElement(): FocusElement | null {
    return this.parentNode;
  }

  append(...nodes: FocusElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }

  remove(): void {
    const siblings = this.parentNode?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    if (this.ownerShadow?.activeElement === this) this.ownerShadow.activeElement = null;
    if (this.shadowRoot?.activeElement === this) this.shadowRoot.activeElement = null;
    this.parentNode = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void { this.attributes.delete(name); }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, callback: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(callback);
  }

  removeEventListener(type: string, callback: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(callback);
  }

  dispatch(type: string, event: unknown): void {
    for (const callback of this.listeners.get(type) ?? []) callback(event);
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return {
      left: this.box.left,
      top: this.box.top,
      width: this.box.width,
      height: this.box.height,
      right: this.box.left + this.box.width,
      bottom: this.box.top + this.box.height,
    };
  }

  attachShadow(): FocusShadow {
    this.shadowRoot = new FocusShadow(this);
    return this.shadowRoot;
  }

  querySelectorAll(selector: string): FocusElement[] {
    if (selector !== "*") throw new Error(`unsupported selector: ${selector}`);
    const out: FocusElement[] = [];
    const walk = (node: FocusElement): void => {
      for (const child of node.children) {
        out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FocusElement | null {
    const match = selector.match(/^([a-zA-Z]+)?\[([^=[\]]+)=["']([^"']+)["']]$/);
    if (!match) return null;
    return (
      this.querySelectorAll("*").find(
        (element) =>
          (!match[1] || element.tagName.toLowerCase() === match[1].toLowerCase()) &&
          element.getAttribute(match[2]) === match[3],
      ) ?? null
    );
  }

  focus(options?: { preventScroll?: boolean }): void {
    this.focusOptions = options ?? null;
    let node: FocusElement | null = this;
    while (node?.parentNode) node = node.parentNode;
    const root = node?.shadowRoot ?? node?.ownerShadow ?? null;
    if (root) root.activeElement = this;
    let ancestor: FocusElement | null = this.parentNode;
    while (ancestor) {
      ancestor.dispatch("focusin", { target: this });
      ancestor = ancestor.parentNode;
    }
  }
}

class FocusShadow {
  host: FocusElement;
  activeElement: FocusElement | null = null;

  constructor(host: FocusElement) {
    this.host = host;
  }

  append(...nodes: FocusElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentNode = null;
      node.ownerShadow = this;
      this.host.children.push(node);
    }
  }
}

interface PanelItems {
  settings: FocusElement;
  first: FocusElement;
  second: FocusElement;
  translation: FocusElement;
  visibility: FocusElement;
  swap: FocusElement;
  plus: FocusElement;
  minus: FocusElement;
  reset: FocusElement;
}

function menuFocusHarness() {
  const environment = geometryEnvironment();
  const mount = new FocusElement("div");
  mount.box = { left: 46, top: 290, width: 880, height: 495 };
  mount.offsetWidth = 880;
  mount.offsetHeight = 495;
  const captureListeners = new Map<string, Set<(event: unknown) => void>>();
  const bubbleListeners = new Map<string, Set<(event: unknown) => void>>();
  const pageDocument = {
    createElement: (tag?: string) => new FocusElement(tag ?? "div"),
    addEventListener(type: string, callback: (event: unknown) => void, capture = false) {
      const listeners = capture ? captureListeners : bubbleListeners;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(callback);
    },
    removeEventListener(type: string, callback: (event: unknown) => void, capture = false) {
      (capture ? captureListeners : bubbleListeners).get(type)?.delete(callback);
    },
    activeElement: null as FocusElement | null,
  };
  const pageWindow = {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const heights: Record<string, number> = { std: 270, compact: 220, min: 158, bar: 64, tiny: 32 };
  let items: PanelItems | null = null;
  function renderApp(component: unknown) {
    const render = component as {
      render: () => { children: { default: () => { props: { density: string } } } };
    };
    const app = {
      use: () => app,
      mount(root: FocusElement) {
        const density = render.render().children.default().props.density;
        const panel = new FocusElement("section");
        panel.getBoundingClientRect = () => ({
          left: 0,
          top: 0,
          width: 320,
          height: heights[density] ?? 270,
          right: 320,
          bottom: heights[density] ?? 270,
        });
        const header = new FocusElement("div");
        const settings = new FocusElement("button");
        settings.setAttribute("data-fid", "settings");
        const first = new FocusElement("select");
        first.setAttribute("data-fid", "first");
        const second = new FocusElement("select");
        second.setAttribute("data-fid", "second");
        const translation = new FocusElement("button");
        translation.setAttribute("data-fid", "translation");
        const visibility = new FocusElement("button");
        visibility.setAttribute("data-fid", "visibility");
        const swap = new FocusElement("button");
        swap.setAttribute("data-fid", "swap");
        const timingRow = new FocusElement("div");
        const minus = new FocusElement("button");
        minus.setAttribute("data-fid", "timing-decrease");
        const reset = new FocusElement("button");
        reset.setAttribute("data-fid", "timing-reset");
        const plus = new FocusElement("button");
        plus.setAttribute("data-fid", "timing-increase");
        timingRow.append(minus, reset, plus);
        panel.append(header, settings, first, second, translation, visibility, swap, timingRow);
        root.append(panel);
        if (!root.inert) {
          items = { settings, first, second, translation, visibility, swap, plus, minus, reset };
        }
        return app;
      },
      unmount() {},
    };
    return app;
  }
  const result = graph.run({
    document: pageDocument,
    window: pageWindow,
    chrome: { runtime: { getURL: () => "chrome-extension://focus/" } },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    renderApp,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const consumer = result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu };
  const button = new FocusElement("button");
  button.box = environment.button.box;
  const buttonFocus = vi.spyOn(button, "focus").mockImplementation(() => {
    pageDocument.activeElement = button;
    const root = shadow();
    if (root) root.activeElement = null;
  });
  const controller = consumer.createPlayerQuickMenu({
    adapter: {
      geometry: { ...environment.adapter.geometry, getMountTarget: () => mount },
      controls: environment.adapter.controls,
    } as unknown as Parameters<typeof consumer.createPlayerQuickMenu>[0]["adapter"],
    pageDocument: pageDocument as unknown as Document,
    pageWindow: pageWindow as unknown as Window,
    getButton: () => button as unknown as HTMLElement,
    getAnchor: () => button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);
  const portal = (): FocusElement => mount.children[0] as FocusElement;
  const shadow = (): FocusShadow | null => portal()?.shadowRoot ?? null;
  const playerKeydown = vi.fn();
  mount.addEventListener("keydown", playerKeydown);
  return {
    controller,
    pageDocument,
    button,
    buttonFocus,
    playerKeydown,
    items: () => items!,
    portal,
    shadow,
    docKey(key: string, target: FocusElement | null = null, extra: Record<string, unknown> = {}) {
      const event = keyEvent(key, { target, ...extra });
      for (const listener of captureListeners.get("keydown") ?? []) listener(event);
      if (event.stopPropagation.mock.calls.length === 0) {
        if (target) mount.dispatch("keydown", event);
        for (const listener of bubbleListeners.get("keydown") ?? []) listener(event);
      }
      return event;
    },
    docPointerDown() {
      const event = { composedPath: () => [] as FocusElement[] };
      for (const listener of captureListeners.get("pointerdown") ?? []) listener(event);
    },
  };
}

function keyEvent(key: string, extra: Record<string, unknown> = {}) {
  return {
    key,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    isComposing: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    target: null as FocusElement | null,
    ...extra,
  };
}

/** 键盘事件从目标冒泡到 stage（closed ShadowRoot 内的菜单根）。 */
function pressKey(target: FocusElement, key: string, extra: Record<string, unknown> = {}) {
  target.focus();
  const event = keyEvent(key, { target, ...extra });
  let node: FocusElement | null = target;
  while (node) {
    node.dispatch("keydown", event);
    node = node.parentNode;
  }
  return event;
}

it("键盘打开后焦点进入标题设置入口", async () => {
  const h = menuFocusHarness();
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.portal().style.visibility).toBe("visible");
  expect(h.shadow()?.activeElement).toBe(h.items().settings);
});

it("键盘重开时进入上次活动项", async () => {
  const h = menuFocusHarness();
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  const composing = pressKey(h.items().swap, "Escape", { isComposing: true });
  expect(composing.preventDefault).not.toHaveBeenCalled();
  expect(h.shadow()?.activeElement).toBe(h.items().swap);
  expect(h.controller.opened).toBe(true);
  const escape = pressKey(h.items().swap, "Escape");
  expect(escape.preventDefault).toHaveBeenCalled();
  expect(h.buttonFocus).toHaveBeenCalledWith({ preventScroll: true });
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.shadow()?.activeElement?.getAttribute("data-fid")).toBe("swap");
});

it("指针打开不移动焦点，内容更新也不把焦点拉进菜单", async () => {
  const h = menuFocusHarness();
  const pageInput = new FocusElement("input");
  h.pageDocument.activeElement = pageInput;
  h.docPointerDown();
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.shadow()?.activeElement).toBeNull();
  expect(h.pageDocument.activeElement).toBe(pageInput);
  h.controller.update();
  await vi.runAllTimersAsync();
  expect(h.pageDocument.activeElement).toBe(pageInput);
});

it("指针打开后，只有入口持焦时的普通 Escape 会先于播放器关闭菜单", async () => {
  const h = menuFocusHarness();
  h.docPointerDown();
  h.button.focus();
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.shadow()?.activeElement).toBeNull();

  for (const extra of [{ isComposing: true }, { ctrlKey: true }, { defaultPrevented: true }]) {
    const escape = h.docKey("Escape", h.button, extra);
    expect(escape.preventDefault).not.toHaveBeenCalled();
    expect(h.playerKeydown).toHaveBeenLastCalledWith(escape);
    expect(h.controller.opened).toBe(true);
  }

  const pageInput = new FocusElement("input");
  h.pageDocument.activeElement = pageInput;
  const outsideEscape = h.docKey("Escape", pageInput);
  expect(h.playerKeydown).toHaveBeenLastCalledWith(outsideEscape);
  expect(outsideEscape.preventDefault).not.toHaveBeenCalled();
  expect(h.pageDocument.activeElement).toBe(pageInput);
  expect(h.controller.opened).toBe(true);

  h.button.focus();
  h.playerKeydown.mockClear();
  const escape = h.docKey("Escape", h.button);
  expect(escape.preventDefault).toHaveBeenCalled();
  expect(h.playerKeydown).not.toHaveBeenCalled();
  expect(h.controller.opened).toBe(false);
  expect(h.pageDocument.activeElement).toBe(h.button);
});

it("按钮与开关项的 ArrowDown/ArrowUp 环绕，Home/End 到首末项；select 保留原生方向键", async () => {
  const h = menuFocusHarness();
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  const { first, second, translation, visibility, swap, settings, minus, reset, plus } = h.items();
  const nativeArrow = pressKey(first, "ArrowDown");
  expect(nativeArrow.preventDefault).not.toHaveBeenCalled();
  expect(h.shadow()?.activeElement).toBe(first);
  translation.focus();
  pressKey(translation, "ArrowDown");
  expect(h.shadow()?.activeElement).toBe(visibility);
  pressKey(visibility, "ArrowDown");
  expect(h.shadow()?.activeElement).toBe(swap);
  pressKey(swap, "ArrowDown");
  expect(h.shadow()?.activeElement).toBe(minus);
  pressKey(settings, "ArrowDown");
  expect(h.shadow()?.activeElement).toBe(first);
  pressKey(plus, "ArrowDown");
  expect(h.shadow()?.activeElement).toBe(settings);
  translation.focus();
  pressKey(translation, "ArrowUp");
  expect(h.shadow()?.activeElement).toBe(second);
  pressKey(translation, "Home");
  expect(h.shadow()?.activeElement).toBe(settings);
  pressKey(translation, "End");
  expect(h.shadow()?.activeElement).toBe(plus);
});

it("Tab/Shift+Tab 在菜单内循环，不移到背后页面", async () => {
  const h = menuFocusHarness();
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  const items = h.items();
  const tabFromLast = pressKey(items.plus, "Tab");
  expect(tabFromLast.preventDefault).toHaveBeenCalled();
  expect(h.shadow()?.activeElement).toBe(items.settings);
  const shiftTabFromFirst = pressKey(items.settings, "Tab", { shiftKey: true });
  expect(shiftTabFromFirst.preventDefault).toHaveBeenCalled();
  expect(h.shadow()?.activeElement).toBe(items.plus);
  const midTab = pressKey(items.first, "Tab");
  expect(midTab.preventDefault).not.toHaveBeenCalled();
});

it("菜单打开时背后的 Tab 把焦点拉回菜单", async () => {
  const h = menuFocusHarness();
  const pageInput = new FocusElement("input");
  h.pageDocument.activeElement = pageInput;
  h.docPointerDown();
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  const tab = h.docKey("Tab", pageInput);
  expect(tab.preventDefault).toHaveBeenCalled();
  expect(h.shadow()?.activeElement).toBe(h.items().settings);
});

it.each(["menu", "page"] as const)("布局关闭放不下的面板时尊重 %s 焦点", async (owner) => {
  const h = menuFocusHarness();
  const pageInput = new FocusElement("input");
  if (owner === "menu") h.docKey("Enter");
  else h.pageDocument.activeElement = pageInput;
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  expect(h.portal().style.visibility).toBe("visible");
  if (owner === "menu") expect(h.shadow()?.activeElement).toBe(h.items().settings);

  h.button.box.top = 290;
  h.controller.refresh();
  await vi.runAllTimersAsync();
  expect(h.controller.opened).toBe(false);
  expect(h.button.getAttribute("aria-expanded")).toBe("false");
  expect(h.pageDocument.activeElement).toBe(owner === "menu" ? h.button : pageInput);
});

it("内容更新移除焦点项后，焦点留在菜单内", async () => {
  const h = menuFocusHarness();
  h.docKey("Enter");
  expect(h.controller.open()).toBe(true);
  await vi.runAllTimersAsync();
  h.items().second.focus();
  h.controller.update();
  h.items().second.remove();
  await vi.runAllTimersAsync();
  expect(h.shadow()?.activeElement?.getAttribute("data-fid")).toBe("settings");
});
