// [INPUT]: 依赖 bilibiliGeometry、fullscreenMount 与 siteAdapter 几何/控件合同。
// [OUTPUT]: 导出 createYouTubePlayerGeometry，提供 YouTube 播放器根节点、控制栏、几何快照与挂载观察。
// [POS]: content/youtubeAdapter.ts 的几何与控件探测子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createBilibiliGeometry, type BilibiliGeometry } from "./bilibiliGeometry";
import { installFullscreenHostManagement, pickMountTarget } from "./fullscreenMount";
import type { AdapterControls, AdapterGeometrySnapshot, Disposer } from "./siteAdapter";

export interface YouTubePlayerGeometryDeps {
  pageWindow: Window & typeof globalThis;
  pageDocument: Document;
  isPlaybackPage(): boolean;
  hasContext(): boolean;
  mutationObserverClass(): typeof MutationObserver | null;
}

export interface YouTubePlayerGeometry {
  findVideo(): HTMLVideoElement | null;
  getPlayerRoot(): Element | null;
  getOverlayMountTarget(): Element | null;
  installFullscreenManagement(host: HTMLElement): void;
  geometry: {
    coordinateSpace: "player";
    getMountTarget(): Element | null;
    getFrame(): AdapterGeometrySnapshot;
    observe(listener: (snapshot: AdapterGeometrySnapshot) => void): Disposer;
  };
  controls: AdapterControls;
  syncTargets(): void;
  dispose(): void;
}

function boundsOf(target: Element | null): { left: number; top: number; width: number; height: number } | null {
  const bounds = target?.getBoundingClientRect?.();
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return null;
  return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
}

export function createYouTubePlayerGeometry(deps: YouTubePlayerGeometryDeps): YouTubePlayerGeometry {
  const { pageWindow, pageDocument, isPlaybackPage, hasContext, mutationObserverClass } = deps;

  function establishesContainingBlock(element: Element): boolean {
    if (!element) return false;
    const getStyle = pageWindow.getComputedStyle ?? globalThis.getComputedStyle;
    if (typeof getStyle !== "function") return false;
    let style: CSSStyleDeclaration | null;
    try { style = getStyle.call(pageWindow, element); } catch { return false; }
    if (!style) return false;
    const nonStaticPosition = typeof style.position === "string" && style.position !== "static";
    const createsContainingBlock = [style.transform, style.filter, style.perspective, style.backdropFilter]
      .some((value) => typeof value === "string" && value !== "none");
    const containment = String(style.contain ?? "");
    const willChange = String(style.willChange ?? "");
    const contained = /(?:layout|paint|strict|content)/.test(containment) ||
      /(?:transform|filter|perspective)/.test(willChange) || style.contentVisibility === "auto";
    return nonStaticPosition || createsContainingBlock || contained;
  }

  function findVideo(): HTMLVideoElement | null {
    if (!isPlaybackPage()) return null;
    const player = pageDocument.querySelector("#movie_player") ?? pageDocument.querySelector("ytd-player");
    return player?.querySelector?.("video") ?? pageDocument.querySelector("video");
  }

  function getPlayerRoot(): Element | null {
    if (!isPlaybackPage()) return null;
    const video = findVideo();
    const root = video?.closest?.(".html5-video-player") ?? video?.closest?.("#movie_player") ??
      pageDocument.querySelector("#movie_player");
    if (!video || !root || root.isConnected === false || !establishesContainingBlock(root)) return null;
    if (typeof root.contains === "function" && !root.contains(video)) return null;
    const bounds = root.getBoundingClientRect?.();
    if (bounds && (!(bounds.width > 0) || !(bounds.height > 0))) return null;
    return root;
  }

  function isSupportedFullscreenTarget(target: Element): boolean {
    if (String(target?.tagName ?? "").toLowerCase() === "video" || !establishesContainingBlock(target)) return false;
    const video = findVideo();
    return Boolean(video && (target === getPlayerRoot() || target.contains?.(video)));
  }

  function getOverlayMountTarget(): Element | null {
    return pickMountTarget(getPlayerRoot, isSupportedFullscreenTarget) ?? getPlayerRoot();
  }

  function findControlsBar(): Element | null {
    return getPlayerRoot()?.querySelector(".ytp-chrome-bottom") ?? null;
  }

  function findSettingsMount(): { host: Element; before: Element | null } | null {
    if (!hasContext()) return null;
    const player = pageDocument.querySelector("ytd-player") ?? getPlayerRoot();
    const controls = player?.querySelector(".ytp-right-controls");
    if (!controls) return null;
    const before = controls.querySelector(".ytp-subtitles-button") ?? controls.querySelector(".ytp-settings-button");
    return { host: before?.parentElement ?? controls, before };
  }

  const playerGeometry: BilibiliGeometry = createBilibiliGeometry({
    pageWindow, pageDocument, findVideo, getPlayerRoot, getOverlayMountTarget, getControlsRoot: findControlsBar,
  });

  function geometrySnapshot(): AdapterGeometrySnapshot {
    const mount = getOverlayMountTarget();
    const root = getPlayerRoot();
    const controls = findControlsBar() ?? findSettingsMount()?.host ?? null;
    const controlsBounds = boundsOf(controls);
    const style = controls ? pageWindow.getComputedStyle?.(controls) : null;
    return {
      frame: mount ? playerGeometry.getPlayerFrame(mount) : null,
      playerBounds: boundsOf(root),
      controlsBounds,
      controlsVisible: !!controlsBounds && !root?.classList?.contains("ytp-autohide")
        && style?.display !== "none" && style?.visibility !== "hidden" && style?.opacity !== "0",
    };
  }

  const geometry = {
    coordinateSpace: "player" as const,
    getMountTarget: getOverlayMountTarget,
    getFrame: geometrySnapshot,
    observe(listener: (snapshot: AdapterGeometrySnapshot) => void): Disposer {
      return playerGeometry.observePlayerGeometry(() => listener(geometrySnapshot()));
    },
  };

  const controls: AdapterControls = {
    getMount: findSettingsMount,
    getAnchor(): Element | null {
      const mount = findSettingsMount();
      return mount?.before ?? mount?.host?.lastElementChild ?? null;
    },
    observe(listener: () => void): Disposer {
      const Observer = mutationObserverClass();
      const stableRoot = pageDocument.documentElement;
      if (!Observer || !stableRoot) return () => {};
      const controlsRoot = (): Element | null =>
        pageDocument.querySelector("ytd-player") ?? pageDocument.querySelector("#movie_player");
      let observedControls: Element | null = controlsRoot();
      let scheduled = false;
      let active = true;
      const hasControlsRoot = (node: Node): boolean => {
        if (observedControls && (node === observedControls || node.contains(observedControls))) return true;
        if (node.nodeType !== 1) return false;
        const element = node as Element;
        return element.matches("ytd-player, #movie_player") || element.querySelector("ytd-player, #movie_player") !== null;
      };
      const observer = new Observer((records) => {
        if (!active) return;
        let rootMayHaveChanged = false;
        for (const record of records) {
          if (!record || (record.target == null && !record.addedNodes && !record.removedNodes)) {
            schedule();
            return;
          }
          if (observedControls && (record.target === observedControls || observedControls.contains(record.target))) {
            schedule();
            return;
          }
          for (const node of record.addedNodes ?? []) if (hasControlsRoot(node)) rootMayHaveChanged = true;
          for (const node of record.removedNodes ?? []) if (hasControlsRoot(node)) rootMayHaveChanged = true;
          if (rootMayHaveChanged) break;
        }

        if (rootMayHaveChanged) {
          const next = controlsRoot();
          if (next !== observedControls) {
            observedControls = next;
            schedule();
            return;
          }
        }
      });
      function schedule(): void {
        if (scheduled) return;
        scheduled = true;
        const requestFrame = pageWindow.requestAnimationFrame ?? globalThis.requestAnimationFrame;
        const run = (): void => {
          scheduled = false;
          if (active) listener();
        };
        if (typeof requestFrame !== "function") {
          run();
          return;
        }
        requestFrame.call(pageWindow, run);
      }
      try { observer.observe(stableRoot, { childList: true, subtree: true }); }
      catch {
        observer.disconnect();
        return () => {};
      }
      return () => {
        active = false;
        observer.disconnect();
      };
    },
  };

  return {
    findVideo,
    getPlayerRoot,
    getOverlayMountTarget,
    installFullscreenManagement(host: HTMLElement): void {
      installFullscreenHostManagement(host, getPlayerRoot, isSupportedFullscreenTarget);
    },
    geometry,
    controls,
    syncTargets: () => playerGeometry.syncTargets(),
    dispose: () => playerGeometry.dispose(),
  };
}
