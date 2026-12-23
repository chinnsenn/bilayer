import type { AdapterGeometrySnapshot, Disposer } from "./siteAdapter";
export const PANEL = '[data-uia="selector-audio-subtitle"]';
export interface NetflixDom {
  refresh(): void;
  observe(listener: () => void): Disposer;
  panel(): HTMLElement | null;
  anchor(): Element | null;
  mount(): { host: Element; before: Element | null } | null;
  snapshot(): AdapterGeometrySnapshot;
  setHidden(value: boolean): void;
  getRoot(): Element | null;
  findVideo(): HTMLVideoElement | null;
  dispose(): void;
}
const TOGGLE = '[data-uia="control-audio-subtitle"]';
const CONTROLS = '[data-uia="controls-standard"]';
const ROOT = '.watch-video, .VideoContainer, [data-uia="player"]';
export function createNetflixDom(win: Window & typeof globalThis, doc: Document, active: () => boolean): NetflixDom {
  const listeners = new Set<() => void>();
  let root: Element | null = null;
  let observer: MutationObserver | null = null;
  let parentObserver: MutationObserver | null = null;
  let discovery: MutationObserver | null = null;
  let resize: ResizeObserver | null = null;
  let discoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let disposed = false;
  let style: HTMLStyleElement | null = null;
  const schedule = () => {
    if (frame || disposed) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      refresh();
    });
  };
  const findRoot = () => (active() ? doc.querySelector(ROOT) : null);
  function stopDiscovery(): void {
    discovery?.disconnect();
    discovery = null;
    clearTimeout(discoveryTimer);
    discoveryTimer = undefined;
  }
  function refresh(): void {
    if (disposed) return;
    const next = findRoot();
    if (root !== next) {
      observer?.disconnect();
      parentObserver?.disconnect();
      resize?.disconnect();
      root = next;
      if (root) {
        stopDiscovery();
        if (typeof MutationObserver === "function") {
          observer = new MutationObserver((records) => {
            if (records.some((record) => !isOwn(record.target))) schedule();
          });
          observer.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "style", "hidden", "aria-hidden", "data-uia"]
          });
          parentObserver = new MutationObserver(schedule);
          if (root.parentElement) parentObserver.observe(root.parentElement, { childList: true });
        }
        if (typeof ResizeObserver === "function") {
          resize = new ResizeObserver(schedule);
          resize.observe(root);
        }
      }
    }
    if (!root && !discovery && typeof MutationObserver === "function" && doc.documentElement) {
      discovery = new MutationObserver((records) => {
        if (
          records.some((record) =>
            Array.from(record.addedNodes).some((node) => node instanceof win.Element && (node.matches(ROOT) || node.querySelector(ROOT)))
          )
        )
          schedule();
      });
      discovery.observe(doc.documentElement, { childList: true, subtree: true });
      discoveryTimer = setTimeout(stopDiscovery, 5000);
    }
    for (const listener of listeners) listener();
  }
  function isOwn(node: Node): boolean {
    return (
      node instanceof win.Element && Boolean(node.closest("[data-bilayer-native-column], [data-bilayer-entry], #bilayer-native-hide-style"))
    );
  }
  function panel(): HTMLElement | null {
    return active() ? (root?.querySelector(PANEL) ?? null) : null;
  }
  function anchor(): Element | null {
    return root?.querySelector(TOGGLE) ?? null;
  }
  function mount(): { host: Element; before: Element | null } | null {
    const controls = root?.querySelector(CONTROLS);
    const toggle = controls?.querySelector(TOGGLE) ?? controls?.querySelector('[data-uia="control-speed"]');
    const wrapper = toggle?.parentElement;
    const host = wrapper?.parentElement;
    if (!host || !wrapper) return null;
    const spacer = wrapper.previousElementSibling;
    return { host, before: spacer && !spacer.querySelector("button, [data-uia]") ? spacer : wrapper };
  }
  function bounds(element: Element | null) {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
  }
  function snapshot(): AdapterGeometrySnapshot {
    const controls = root?.querySelector(CONTROLS) ?? null;
    const controlsBounds = bounds(controls);
    const visible = controls && win.getComputedStyle(controls);
    const playerBounds = bounds(root);
    const menu = panel();
    const menuBounds = bounds(menu);
    const menuStyle = menu && menuBounds && win.getComputedStyle(menu);
    // 宿主可能保留已关闭的菜单。只有实际打开时才暂停覆盖层绘制。
    const nativeMenuBounds = menu?.hidden || menu?.getAttribute("aria-hidden") === "true" ||
      menuStyle?.visibility === "hidden" || menuStyle?.display === "none" || menuStyle?.opacity === "0"
      ? null : menuBounds;
    return {
      frame: nativeMenuBounds ? null : playerBounds,
      playerBounds,
      controlsBounds,
      controlsVisible: Boolean(
        controlsBounds && visible?.visibility !== "hidden" && visible?.display !== "none" && visible?.opacity !== "0"
      ),
      nativeMenuBounds
    };
  }
  function setHidden(value: boolean): void {
    if (disposed) return;
    if (value && !style) {
      style = doc.createElement("style");
      style.id = "bilayer-native-hide-style";
      style.textContent = `
        .player-timedtext,
        .player-timedtext-text-container,
        .image-based-subtitles,
        [data-uia="player-timedtext"],
        [data-uia="player-subtitle"] {
          visibility: hidden !important;
          opacity: 0 !important;
        }
      `;
      doc.documentElement.append(style);
    } else if (!value) {
      style?.remove();
      style = null;
    }
  }
  function observe(listener: () => void): Disposer {
    if (disposed) return () => {};
    listeners.add(listener);
    if (listeners.size === 1) refresh();
    else listener();
    return () => {
      listeners.delete(listener);
    };
  }
  for (const type of ["resize", "scroll", "fullscreenchange", "webkitfullscreenchange"]) win.addEventListener(type, schedule, true);
  return {
    refresh,
    observe,
    panel,
    anchor,
    mount,
    snapshot,
    setHidden,
    getRoot: () => root,
    findVideo: () => root?.querySelector<HTMLVideoElement>("video") ?? doc.querySelector<HTMLVideoElement>("video"),
    dispose() {
      if (disposed) return;
      setHidden(false);
      disposed = true;
      stopDiscovery();
      observer?.disconnect();
      parentObserver?.disconnect();
      resize?.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      for (const type of ["resize", "scroll", "fullscreenchange", "webkitfullscreenchange"]) win.removeEventListener(type, schedule, true);
      listeners.clear();
      root = null;
    }
  };
}
