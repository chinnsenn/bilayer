
import type { AdapterGeometry, AdapterGeometrySnapshot, GeometryFrame } from "./siteAdapter";

export type { GeometryFrame };

/** teardown 句柄：撤销观察器、rAF 与全部监听；可重复调用。 */
export type Cleanup = () => void;

export interface BilibiliGeometryOptions {
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
  findVideo?: () => HTMLVideoElement | null;
  getPlayerRoot?: () => Element | null;
  getOverlayMountTarget?: () => Element | null;
  getControlsRoot?: () => Element | null;
}

export interface BilibiliGeometry {
  getPlayerFrame(target: Element | null): GeometryFrame | null;
  observePlayerGeometry(onChange: () => void): Cleanup;
  syncTargets(): void;
  dispose(): void;
}

/** v2 几何在既有 frame 表面之上再交付挂载事实与生命周期。 */
export interface BilibiliAdapterGeometry extends AdapterGeometry {
  syncTargets(): void;
  dispose(): void;
}

interface ObjectPosition {
  x: number;
  y: number;
}

function isMeasurable(target: Element | null | undefined): target is Element {
  return Boolean(target) && typeof target?.getBoundingClientRect === "function";
}

function isNode(target: Element | null | undefined): target is Element {
  return target !== null && target !== undefined;
}

function sameTargetSet(left: ReadonlySet<Node>, right: ReadonlySet<Node>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function parseObjectPosition(value: string): ObjectPosition | null {
  const tokens = String(value).trim().split(/\s+/);
  if (tokens.length < 1 || tokens.length > 2) return null;
  const first = tokens[0];
  if (first === undefined) return null;
  const second = tokens[1] ?? "50%";
  const parseAxis = (token: string, axis: "x" | "y"): number | null => {
    const keyword = token.toLowerCase();
    if (keyword === "center") return 0.5;
    if (keyword === (axis === "x" ? "left" : "top")) return 0;
    if (keyword === (axis === "x" ? "right" : "bottom")) return 1;
    const match = /^([-+]?(?:\d+(?:\.\d+)?|\.\d+))%$/.exec(keyword);
    return match && match[1] !== undefined ? Number(match[1]) / 100 : null;
  };
  const x = parseAxis(first, "x");
  const y = parseAxis(second, "y");
  return x === null || y === null ? null : { x, y };
}

/** video 的 CSS 盒可能含黑边；这里只返回浏览器按 object-fit 绘制的图像矩形。 */
function readVideoContentFrame(video: HTMLVideoElement, pageWindow: Window & typeof globalThis): GeometryFrame | null {
  const bounds = video.getBoundingClientRect?.();
  const intrinsicWidth = Number(video.videoWidth);
  const intrinsicHeight = Number(video.videoHeight);
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0) ||
      !Number.isFinite(intrinsicWidth) || !Number.isFinite(intrinsicHeight) ||
      !(intrinsicWidth > 0) || !(intrinsicHeight > 0)) return null;

  const getStyle = pageWindow.getComputedStyle ?? globalThis.getComputedStyle;
  let style: CSSStyleDeclaration | null | undefined;
  try { style = getStyle?.call(pageWindow, video); } catch { return null; }
  if (!style) return null;
  const fit = style.objectFit || "fill";
  if (fit === "fill" || fit === "cover") {
    return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
  }
  if (fit !== "contain") return null;

  const position = parseObjectPosition(style.objectPosition || "50% 50%");
  if (!position) return null;
  const scale = Math.min(bounds.width / intrinsicWidth, bounds.height / intrinsicHeight);
  const width = intrinsicWidth * scale;
  const height = intrinsicHeight * scale;
  return {
    left: bounds.left + (bounds.width - width) * position.x,
    top: bounds.top + (bounds.height - height) * position.y,
    width,
    height
  };
}

/** 把视频绘制框换算到 target 的 padding box 坐标；target 必须真的包含该视频。 */
function projectFrameInto(
  video: HTMLVideoElement,
  target: Element | null,
  pageWindow: Window & typeof globalThis,
  playerRoot: Element | null
): GeometryFrame | null {
  if (!playerRoot || !video || !target || String(target.tagName ?? "").toLowerCase() === "video") return null;
  if (target !== playerRoot && !target.contains?.(video)) return null;
  const videoFrame = readVideoContentFrame(video, pageWindow);
  const targetBounds = target.getBoundingClientRect?.();
  if (!videoFrame || !targetBounds || !(targetBounds.width > 0) || !(targetBounds.height > 0)) return null;
  const borderLeft = Number(target.clientLeft) || 0;
  const borderTop = Number(target.clientTop) || 0;
  return {
    left: videoFrame.left - targetBounds.left - borderLeft + (Number(target.scrollLeft) || 0),
    top: videoFrame.top - targetBounds.top - borderTop + (Number(target.scrollTop) || 0),
    width: videoFrame.width,
    height: videoFrame.height
  };
}

function readBoundsBox(target: Element | null): GeometryFrame | null {
  const bounds = target?.getBoundingClientRect?.();
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return null;
  return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
}

function createBilibiliGeometry({
  pageWindow = window,
  pageDocument = document,
  findVideo,
  getPlayerRoot,
  getOverlayMountTarget,
  getControlsRoot
}: BilibiliGeometryOptions = {}): BilibiliGeometry {
  let geometryCleanup: Cleanup | null = null;
  let syncObservedTargets: () => void = () => {};

  function getPlayerFrame(target: Element | null): GeometryFrame | null {
    return projectFrameInto(findVideo?.() as HTMLVideoElement, target, pageWindow, getPlayerRoot?.() ?? null);
  }

  function observePlayerGeometry(onChange: () => void): Cleanup {
    if (typeof onChange !== "function") return () => {};
    geometryCleanup?.();

    let active = true;
    let scheduledFrame: number | null = null;
    let observedVideo: HTMLVideoElement | null = null;
    const resizeTargets = new Set<Element>();
    const mutationTargets = new Set<Node>();
    const removers: Cleanup[] = [];
    const requestFrame = pageWindow.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    const cancelFrame = pageWindow.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    const ResizeObserverClass = pageWindow.ResizeObserver ?? globalThis.ResizeObserver;
    const MutationObserverClass = pageWindow.MutationObserver ?? globalThis.MutationObserver;
    const resizeObserver: ResizeObserver | null = typeof ResizeObserverClass === "function"
      ? new ResizeObserverClass(scheduleRefresh)
      : null;
    const mutationObserver: MutationObserver | null = typeof MutationObserverClass === "function"
      ? new MutationObserverClass(scheduleRefresh)
      : null;

    function scheduleRefresh(): void {
      if (!active || scheduledFrame !== null) return;
      if (typeof requestFrame !== "function") {
        syncTargets(false);
        onChange();
        return;
      }
      scheduledFrame = requestFrame.call(pageWindow, () => {
        scheduledFrame = null;
        if (!active) return;
        syncTargets(false);
        onChange();
      });
    }

    function syncTargets(refreshOnChange = true): void {
      if (!active) return;
      const video = findVideo?.() ?? null;
      const videoWrap: Element | null = video?.closest?.(".bpx-player-video-wrap") ?? null;
      const playerRoot = video?.closest?.(".bpx-player-container") ?? getPlayerRoot?.() ?? null;
      const mountTarget = getOverlayMountTarget?.() ?? null;
      const controlsRoot = getControlsRoot?.() ?? null;
      const nextResizeTargets = new Set<Element>([playerRoot, videoWrap, video, mountTarget, controlsRoot].filter(isMeasurable));
      let changed = video !== observedVideo || !sameTargetSet(resizeTargets, nextResizeTargets);

      if (video !== observedVideo) {
        observedVideo?.removeEventListener?.("resize", scheduleRefresh);
        video?.addEventListener?.("resize", scheduleRefresh);
        observedVideo = video;
      }

      for (const target of resizeTargets) {
        if (nextResizeTargets.has(target)) continue;
        resizeObserver?.unobserve?.(target);
        resizeTargets.delete(target);
      }
      for (const target of nextResizeTargets) {
        if (resizeTargets.has(target)) continue;
        try {
          resizeObserver?.observe?.(target);
          resizeTargets.add(target);
        } catch {}
      }

      const nextMutationTargets = new Set<Node>([pageDocument.documentElement, pageDocument.body, mountTarget, controlsRoot].filter(isNode));
      for (let node: Element | null = video; node !== null; node = node.parentElement) {
        nextMutationTargets.add(node);
        if (node === playerRoot) break;
      }
      for (let node: Element | null = controlsRoot; node !== null; node = node.parentElement) {
        nextMutationTargets.add(node);
        if (node === playerRoot) break;
      }
      if (!sameTargetSet(mutationTargets, nextMutationTargets)) {
        mutationObserver?.disconnect?.();
        mutationTargets.clear();
        for (const target of nextMutationTargets) {
          try {
            mutationObserver?.observe?.(target, { attributes: true, attributeFilter: ["class", "style"] });
            mutationTargets.add(target);
          } catch {}
        }
        changed = true;
      }
      if (changed && refreshOnChange) scheduleRefresh();
    }

    function listen(target: EventTarget, type: string, options?: boolean | AddEventListenerOptions): void {
      if (!target?.addEventListener) return;
      target.addEventListener(type, scheduleRefresh, options);
      removers.push(() => target.removeEventListener?.(type, scheduleRefresh, options));
    }

    listen(pageWindow, "resize", { passive: true });
    listen(pageWindow, "scroll", { capture: true, passive: true });
    listen(pageDocument, "fullscreenchange", true);
    listen(pageDocument, "webkitfullscreenchange", true);
    syncObservedTargets = syncTargets;
    syncTargets(false);
    scheduleRefresh();

    const cleanup: Cleanup = () => {
      if (!active) return;
      active = false;
      if (scheduledFrame !== null && typeof cancelFrame === "function") {
        cancelFrame.call(pageWindow, scheduledFrame);
      }
      scheduledFrame = null;
      for (const remove of removers) remove();
      removers.length = 0;
      observedVideo?.removeEventListener?.("resize", scheduleRefresh);
      observedVideo = null;
      resizeObserver?.disconnect?.();
      mutationObserver?.disconnect?.();
      resizeTargets.clear();
      mutationTargets.clear();
      if (syncObservedTargets === syncTargets) syncObservedTargets = () => {};
      if (geometryCleanup === cleanup) geometryCleanup = null;
    };
    geometryCleanup = cleanup;
    return cleanup;
  }

  function dispose(): void {
    geometryCleanup?.();
    geometryCleanup = null;
  }

  return Object.freeze({
    getPlayerFrame,
    observePlayerGeometry,
    syncTargets(): void { syncObservedTargets(); },
    dispose
  });
}

/**
 * v2 几何：同一 frame 数学 + 播放器/控件边界快照。
 * 观察器只覆盖播放器根与控件根（局部），初订阅即交付一次快照。
 */
function createBilibiliAdapterGeometry({
  pageWindow = window,
  pageDocument = document,
  findVideo,
  getPlayerRoot,
  getOverlayMountTarget,
  getControlsRoot
}: BilibiliGeometryOptions = {}): BilibiliAdapterGeometry {
  const frame = createBilibiliGeometry({ pageWindow, pageDocument, findVideo, getPlayerRoot, getOverlayMountTarget, getControlsRoot });
  const listeners = new Set<(snapshot: AdapterGeometrySnapshot) => void>();
  let cleanup: Cleanup | null = null;
  let lastSignature = "";

  function resolveMountTarget(): Element | null {
    return getOverlayMountTarget?.() ?? null;
  }

  function readSnapshot(): AdapterGeometrySnapshot {
    const mountTarget = resolveMountTarget();
    const controls = getControlsRoot?.() ?? null;
    const controlsBounds = readBoundsBox(controls);
    return {
      frame: mountTarget ? frame.getPlayerFrame(mountTarget) : null,
      playerBounds: readBoundsBox(getPlayerRoot?.() ?? null),
      controlsBounds,
      controlsVisible: controlsBounds !== null && isElementRendered(controls)
    };
  }

  function isElementRendered(target: Element | null): boolean {
    if (!target) return false;
    const getStyle = pageWindow.getComputedStyle ?? globalThis.getComputedStyle;
    const root = getPlayerRoot?.() ?? null;
    for (let current: Element | null = target; current; current = current.parentElement) {
      let style: CSSStyleDeclaration | null | undefined;
      try { style = getStyle?.call(pageWindow, current); } catch { return false; }
      if (!style) return false;
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      if (current === root) break;
    }
    return true;
  }

  function signatureOf(snapshot: AdapterGeometrySnapshot): string {
    return JSON.stringify([snapshot.frame, snapshot.playerBounds, snapshot.controlsBounds, snapshot.controlsVisible]);
  }

  function publish(): void {
    const snapshot = readSnapshot();
    const signature = signatureOf(snapshot);
    if (signature === lastSignature) return;
    lastSignature = signature;
    for (const listener of listeners) listener(snapshot);
  }

  function observe(listener: (snapshot: AdapterGeometrySnapshot) => void): Cleanup {
    listeners.add(listener);
    lastSignature = "";
    listener(readSnapshot());
    if (!cleanup) {
      cleanup = frame.observePlayerGeometry(() => {
        if (listeners.size === 0) return;
        publish();
      });
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      cleanup?.();
      cleanup = null;
      lastSignature = "";
    };
  }

  return Object.freeze({
    coordinateSpace: "player" as const,
    getMountTarget: resolveMountTarget,
    getFrame: readSnapshot,
    observe,
    syncTargets(): void { frame.syncTargets(); },
    dispose(): void {
      listeners.clear();
      cleanup?.();
      cleanup = null;
      frame.dispose();
    }
  });
}

export { createBilibiliGeometry, createBilibiliAdapterGeometry };
