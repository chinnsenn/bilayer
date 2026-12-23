import { menuState as state, trackControllers } from "../../../tests/runtime/helpers/playerMenuFixture";
import { expect, it, vi, type Mock } from "vitest";
import { geometryEnvironment, geometryGraph } from "../../../tests/runtime/helpers/playerGeometryHarness.mjs";
import type { createPlayerQuickMenu } from "./controller";

const graph = await geometryGraph(new URL("./controller.ts", import.meta.url));
const controllers = trackControllers();


type Listener = (event: unknown) => void;
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type AppComponent = { render(): { children: { default(): { props: { density: string } } } } };

class MenuElement {
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly children: MenuElement[] = [];
  readonly style: Record<string, string> = {};
  parentElement: MenuElement | null = null;
  shadow: MenuElement | null = null;
  host: MenuElement | null = null;
  className = "";
  inert = false;
  isConnected = true;
  offsetWidth = 0;
  offsetHeight = 0;
  box: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

  constructor(readonly tagName = "div") {
    Object.defineProperty(this.style, "cssText", {
      get: () => Object.entries(this.style).filter(([key]) => key !== "cssText").map(([key, value]) => `${key}:${value}`).join(";"),
      set: (text: string) => {
        for (const part of text.split(";")) {
          const separator = part.indexOf(":");
          if (separator < 0) continue;
          const name = part.slice(0, separator).trim().replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
          this.style[name] = part.slice(separator + 1).trim();
        }
      },
    });
  }

  get firstElementChild(): MenuElement | null { return this.children[0] ?? null; }
  get offsetParent(): MenuElement | null { return this.parentElement; }

  append(...nodes: MenuElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }

  remove(): void {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
    this.isConnected = false;
  }

  attachShadow(): MenuElement {
    this.shadow = new MenuElement("#shadow-root");
    this.shadow.host = this;
    return this.shadow;
  }

  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  removeAttribute(name: string): void { this.attributes.delete(name); }

  addEventListener(type: string, callback: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(callback);
  }

  removeEventListener(type: string, callback: Listener): void { this.listeners.get(type)?.delete(callback); }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  getBoundingClientRect(): Rect {
    if (this.className === "bl2-video-panel") {
      let node: MenuElement | null = this;
      while (node && !node.host) node = node.parentElement;
      const mount = node?.host?.parentElement;
      const bounds = mount?.getBoundingClientRect() ?? this.box;
      const portal = node?.host;
      const left = bounds.left + Number.parseFloat(portal?.style.left ?? "0");
      const top = bounds.top + Number.parseFloat(portal?.style.top ?? "0");
      const width = this.offsetWidth || 320;
      const height = this.offsetHeight || 270;
      return { left, top, right: left + width, bottom: top + height, width, height };
    }
    if (this.hasAttribute("data-bl2-root") && this.firstElementChild) return this.firstElementChild.getBoundingClientRect();
    return this.box;
  }
}

interface MountedApp {
  root: MenuElement;
  panel: MenuElement;
  unmount: Mock<() => void>;
}

function harness(reducedMotion = false) {
  const environment = geometryEnvironment();
  const documentListeners = new Map<string, Set<Listener>>();
  const windowListeners = new Map<string, Set<Listener>>();
  const pageDocument = environment.globals.document as unknown as {
    activeElement: typeof environment.button;
    createElement(tagName?: string): MenuElement;
    addEventListener(type: string, callback: Listener): void;
    removeEventListener(type: string, callback: Listener): void;
  };
  pageDocument.activeElement = environment.button;
  pageDocument.createElement = (tagName = "div") => new MenuElement(tagName);
  pageDocument.addEventListener = (type, callback) => {
    if (!documentListeners.has(type)) documentListeners.set(type, new Set());
    documentListeners.get(type)!.add(callback);
  };
  pageDocument.removeEventListener = (type, callback) => {
    const listeners = documentListeners.get(type);
    listeners?.delete(callback);
    if (listeners?.size === 0) documentListeners.delete(type);
  };

  const pageWindow = environment.globals.window as unknown as {
    addEventListener(type: string, callback: Listener): void;
    removeEventListener(type: string, callback: Listener): void;
    matchMedia(query: string): { matches: boolean };
  };
  pageWindow.addEventListener = (type, callback) => {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type)!.add(callback);
  };
  pageWindow.removeEventListener = (type, callback) => {
    const listeners = windowListeners.get(type);
    listeners?.delete(callback);
    if (listeners?.size === 0) windowListeners.delete(type);
  };
  pageWindow.matchMedia = (query) => ({ matches: query.includes("prefers-reduced-motion") && reducedMotion });

  let observerStops = 0;
  for (const owner of [environment.adapter.geometry, environment.adapter.controls]) {
    const observe = owner.observe;
    owner.observe = (...args: Parameters<typeof observe>) => {
      const stop = observe(...args);
      return () => { observerStops += 1; stop(); };
    };
  }

  const mounted: MountedApp[] = [];
  environment.globals.renderApp = (component: unknown) => {
    const appComponent = component as AppComponent;
    const app = {
      props: () => appComponent.render().children.default().props,
      use: () => app,
      mount(root: MenuElement) {
        const surface = new MenuElement("div");
        surface.setAttribute("data-bl2-root", "");
        const panel = new MenuElement("section");
        panel.className = "bl2-video-panel";
        panel.offsetWidth = 320;
        panel.offsetHeight = ({ std: 270, compact: 220, min: 158, bar: 64, tiny: 32 } as Record<string, number>)[app.props().density] ?? 270;
        surface.append(panel);
        root.append(surface);
        panel.getBoundingClientRect = () => {
          let node: MenuElement | null = panel;
          while (node && !node.host) node = node.parentElement;
          const portal = node?.host;
          const bounds = environment.mount.getBoundingClientRect();
          const left = bounds.left + Number.parseFloat(portal?.style.left ?? "0");
          const top = bounds.top + Number.parseFloat(portal?.style.top ?? "0");
          return { left, top, right: left + 320, bottom: top + panel.offsetHeight, width: 320, height: panel.offsetHeight };
        };
        const unmount = vi.fn(() => surface.remove());
        mounted.push({ root, panel, unmount });
        return app;
      },
      unmount() { mounted.find((instance) => instance.root === currentRoot)?.unmount(); },
    };
    let currentRoot: MenuElement | null = null;
    const mount = app.mount;
    app.mount = (root: MenuElement) => {
      currentRoot = root;
      return mount(root);
    };
    return app;
  };

  const result = graph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval });
  const create = (result.modules.consumer as { createPlayerQuickMenu: typeof createPlayerQuickMenu }).createPlayerQuickMenu;
  const controller = create({
    adapter: environment.adapter as unknown as Parameters<typeof create>[0]["adapter"],
    pageDocument: pageDocument as unknown as Document,
    pageWindow: pageWindow as unknown as Window,
    getButton: () => environment.button as unknown as HTMLElement,
    getAnchor: () => environment.button as unknown as Element,
    getState: state,
    onAction: () => true,
    onOpenSettings() {},
  });
  controllers.push(controller);
  const dispatch = (type: string, event: unknown, listeners = documentListeners) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const portal = (index = 0) => environment.mount.children[index] as unknown as MenuElement;
  const stage = (host = portal()) => host.shadow!.children.find((child) => child.className === "stage")!;
  const panel = (host = portal()) => stage(host).firstElementChild!.firstElementChild!;
  return {
    controller,
    environment,
    documentListeners,
    windowListeners,
    mounted,
    observerStops: () => observerStops,
    portal,
    stage,
    panel,
    flushLayout: () => vi.advanceTimersByTimeAsync(0),
    pointer: () => dispatch("pointerdown", { composedPath: () => [] }),
    key: (name: string) => dispatch("keydown", {
      key: name, target: pageDocument.activeElement, preventDefault() {}, stopPropagation() {},
    }),
  };
}

it("指针关闭即时释放交互与订阅，残层不挡输入，probe/几何保持且最终清理", async () => {
  const h = harness();
  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  const portal = h.portal();
  const stage = h.stage(portal);
  const panel = h.panel(portal);

  const bounds = h.environment.adapter.geometry.getFrame().playerBounds!;
  const box = panel.getBoundingClientRect();
  const anchor = h.environment.button.getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(bounds.left + 16);
  expect(box.right).toBeLessThanOrEqual(bounds.left + bounds.width - 16);
  expect(box.bottom).toBe(anchor.top - 8);
  expect(portal.style.transform).toBeUndefined();
  expect(stage.style.transform).toBeUndefined();
  const [originX, originY] = panel.style.transformOrigin.split(" ").map(Number.parseFloat);
  expect(box.left + originX).toBe(anchor.left + anchor.width / 2);
  expect(box.top + originY).toBe(anchor.top + anchor.height / 2);
  expect(portal.shadow!.children.some((child) => child.className === "probe")).toBe(true);

  h.pointer();
  expect(h.controller.opened).toBe(false);
  expect(h.environment.button.attributes.get("aria-expanded")).toBe("false");
  expect(h.observerStops()).toBe(2);
  expect(h.environment.mount.children).toHaveLength(1);
  expect(portal.inert).toBe(true);
  expect(portal.getAttribute("aria-hidden")).toBe("true");
  expect(stage.inert).toBe(true);
  expect(stage.getAttribute("aria-hidden")).toBe("true");
  expect(stage.style.pointerEvents).toBe("none");
  expect(portal.shadow!.children.some((child) => child.className === "probe")).toBe(false);

  h.mounted[0].panel.dispatch("transitionend", { target: h.mounted[0].panel, propertyName: "opacity" });
  expect(h.environment.mount.children).toHaveLength(0);
  expect(h.mounted[0].unmount).toHaveBeenCalledTimes(1);
});

it("close 后立即重开时，旧 transitionend/fallback 只清旧层", async () => {
  const h = harness();
  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  const old = h.portal();
  h.pointer();
  expect(h.environment.mount.children).toHaveLength(1);

  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  const current = h.portal(1);
  expect(h.environment.button.attributes.get("aria-expanded")).toBe("true");
  expect(h.mounted[0].root.children).toHaveLength(1);
  expect(h.mounted[0].unmount).not.toHaveBeenCalled();
  h.mounted[0].panel.dispatch("transitionend", { target: h.mounted[0].panel, propertyName: "opacity" });
  expect(h.environment.mount.children).toEqual([current]);
  await vi.advanceTimersByTimeAsync(180);
  expect(h.environment.mount.children).toEqual([current]);
  expect(h.controller.opened).toBe(true);
  expect(h.environment.button.attributes.get("aria-expanded")).toBe("true");
  expect(old.isConnected).toBe(false);
});

it("键盘路径开关即时，键盘输入终止正在退场的指针层", async () => {
  const h = harness();
  h.key("Enter");
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  expect(h.stage().hasAttribute("data-menu-motion")).toBe(false);
  h.key("Escape");
  expect(h.controller.opened).toBe(false);
  expect(h.environment.mount.children).toHaveLength(0);

  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  h.pointer();
  expect(h.environment.mount.children).toHaveLength(1);
  h.key("ArrowDown");
  expect(h.environment.mount.children).toHaveLength(0);
});

it("prefers-reduced-motion 下指针开关即时关闭", async () => {
  const h = harness(true);
  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  expect(h.stage().hasAttribute("data-menu-motion")).toBe(false);
  h.pointer();
  expect(h.controller.opened).toBe(false);
  expect(h.environment.mount.children).toHaveLength(0);
});

it("dispose 与 pagehide 同步清除打开层、退场层、计时及全部监听", async () => {
  const h = harness();
  h.pointer();
  expect(h.controller.open()).toBe(true);
  await h.flushLayout();
  h.pointer();
  expect(h.environment.mount.children).toHaveLength(1);
  h.controller.dispose();
  expect(h.environment.mount.children).toHaveLength(0);
  expect(h.documentListeners.get("keydown")).toBeUndefined();
  expect(h.documentListeners.get("pointerdown")).toBeUndefined();
  expect(h.windowListeners.get("pagehide")).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  expect(h.controller.open()).toBe(false);

  const reloaded = harness();
  reloaded.pointer();
  expect(reloaded.controller.open()).toBe(true);
  await reloaded.flushLayout();
  for (const listener of reloaded.windowListeners.get("pagehide") ?? []) listener({});
  expect(reloaded.environment.mount.children).toHaveLength(0);
  expect(reloaded.controller.opened).toBe(false);
  expect(reloaded.controller.open()).toBe(false);
});
