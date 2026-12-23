
import type { AdapterControls } from "./siteAdapter";

const CONTROL_WRAP = ".bpx-player-control-wrap";
const CONTROL_BOTTOM_RIGHT = ".bpx-player-control-bottom-right";
const SETTINGS_BUTTON = ".bpx-player-ctrl-setting";
const SUBTITLE_BUTTON = ".bpx-player-ctrl-subtitle";

export interface BilibiliControlsOptions {
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
  /** 当前 route 命中播放页时才允许挂载；换片后返回 null。 */
  canMount(): boolean;
}

export interface BilibiliControls extends AdapterControls {
  /** 宿主重建控制栏（换片/全屏/影院）后重绑并通知；由 adapter 的播放器观察与轨道报告调用。 */
  rebind(): void;
  dispose(): void;
}

function createBilibiliControls({
  pageWindow = window,
  pageDocument = document,
  canMount
}: BilibiliControlsOptions): BilibiliControls {
  const listeners = new Set<() => void>();
  const removers: Array<() => void> = [];
  let observedRoot: Element | null = null;
  let observer: MutationObserver | null = null;
  let scheduledFrame: number | null = null;
  let active = false;

  function controlRoot(): Element | null {
    return pageDocument.querySelector?.(CONTROL_WRAP) ?? null;
  }

  function getMount(): { host: Element; before: Element | null } | null {
    if (!canMount()) return null;
    const wrap = controlRoot();
    const host = wrap?.querySelector?.(CONTROL_BOTTOM_RIGHT) ?? null;
    if (!host) return null;
    const before = host.querySelector?.(SETTINGS_BUTTON) ?? host.querySelector?.(SUBTITLE_BUTTON) ?? null;
    return { host, before };
  }

  function getAnchor(): Element | null {
    if (!canMount()) return null;
    const wrap = controlRoot();
    const host = wrap?.querySelector?.(CONTROL_BOTTOM_RIGHT) ?? null;
    return host?.querySelector?.(SETTINGS_BUTTON)
      ?? host?.querySelector?.(SUBTITLE_BUTTON)
      ?? host
      ?? wrap?.querySelector?.(SETTINGS_BUTTON)
      ?? wrap?.querySelector?.(SUBTITLE_BUTTON)
      ?? null;
  }

  function publish(): void {
    for (const listener of listeners) listener();
  }

  function schedule(): void {
    if (!active || scheduledFrame !== null) return;
    const requestFrame = pageWindow.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof requestFrame !== "function") { publish(); return; }
    scheduledFrame = requestFrame.call(pageWindow, () => {
      scheduledFrame = null;
      if (active) publish();
    });
  }

  /** 只观察当前控制栏根本身的 childList 与 class 变化；根替换时重绑，不接触页面其他区域。 */
  function rebind(): void {
    const root = controlRoot();
    if (root === observedRoot) return;
    observer?.disconnect();
    observer = null;
    observedRoot = root;
    schedule();
    const MutationObserverClass = pageWindow.MutationObserver ?? globalThis.MutationObserver;
    if (!root || typeof MutationObserverClass !== "function") return;
    observer = new MutationObserverClass(schedule);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
  }

  function observe(listener: () => void): () => void {
    listeners.add(listener);
    if (!active) {
      active = true;
      rebind();
      const listen = (target: EventTarget | null | undefined, type: string): void => {
        if (!target?.addEventListener) return;
        const handler = (): void => { rebind(); schedule(); };
        target.addEventListener(type, handler, { passive: true });
        removers.push(() => target.removeEventListener?.(type, handler));
      };
      // 控制栏会在全屏/影院/换片时整体重建：这些信号只触发一次重绑判断。
      listen(pageWindow, "resize");
      listen(pageDocument, "fullscreenchange");
      listen(pageDocument, "webkitfullscreenchange");
    }
    listener();
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      active = false;
      observer?.disconnect();
      observer = null;
      observedRoot = null;
      if (scheduledFrame !== null) {
        const cancelFrame = pageWindow.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
        if (typeof cancelFrame === "function") cancelFrame.call(pageWindow, scheduledFrame);
        scheduledFrame = null;
      }
      for (const remove of removers.splice(0)) remove();
    };
  }

  return {
    getMount,
    getAnchor,
    observe,
    rebind,
    dispose(): void {
      listeners.clear();
      active = false;
      observer?.disconnect();
      observer = null;
      observedRoot = null;
      for (const remove of removers.splice(0)) remove();
    }
  };
}

export { createBilibiliControls };
