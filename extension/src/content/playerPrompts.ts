// [INPUT]: 提示视图、播放器几何及 Vue 提示组件。
// [OUTPUT]: 挂载提示和 coach，报告预约需求卡首次进入可见视口。
// [POS]: 提示层把视口曝光回传给内容引导，字幕与菜单各自渲染。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createApp, h, nextTick, shallowRef, type App } from "vue";
import I18NextVue from "i18next-vue";
import { translator } from "../i18n";
import BlThemeRoot from "../../../ui/src/components/soft/BlThemeRoot.vue";
import Prompts from "../../../ui/src/player-menu/Prompts.vue";
import type { PromptCoachStep, PromptView } from "../../../ui/src/player-menu/promptView";
export type { PromptView };
import css from "../../../ui/src/styles/player-soft.css?inline";
import { projectPlayerFrame, type FrameProjection } from "../../../ui/src/player-menu/projection";
import type { SiteAdapter } from "./siteAdapter";
import type { SubtitleRect } from "../../../ui/src/contracts/playerMenu";

export type PlayerCoachStep = PromptCoachStep;

/** 调用方给的 coach 几何是视口坐标，由本模块按播放器绘制框换算。 */
export interface PlayerCoachRequest {
  message: string;
  target: { x: number; y: number; width: number; height: number };
  tip: { x: number; y: number };
}

export interface PlayerPromptsOptions {
  adapter: SiteAdapter;
  getSubtitleRects?: () => SubtitleRect[];
}

export interface PlayerPrompts {
  update(view: PromptView | null): void;
  refreshPosition(): void;
  /** 压制底部提示（如快捷菜单打开时）；保留 coach 引导层正常可见。 */
  setSuppressed?(suppressed: boolean): void;
  /** 面板引导：空数组等于不显示；几何按当前播放器框换算到宿主局部坐标。 */
  coach(steps: PlayerCoachRequest[]): void;
  dispose(): void;
}

export function createPlayerPrompts({
  adapter,
  getSubtitleRects = () => [],
}: PlayerPromptsOptions): PlayerPrompts {
  const current = shallowRef<PromptView | null>(null);
  const suppressed = shallowRef(false);
  const controlsVisible = shallowRef(false);
  const coachSteps = shallowRef<PlayerCoachStep[]>([]);
  const anchor = shallowRef({ left: 0, top: 0, width: 420 });
  const narrow = shallowRef(false);
  /** 入口气泡坐标从播放器左上角起算。 */
  const entry = shallowRef<{ x: number; bottomY: number; pointer: number; width: number } | undefined>(undefined);
  let host: HTMLElement | null = null;
  let app: App | null = null;
  let pendingCoach: PlayerCoachRequest[] = [];
  let promptRoot: ShadowRoot | null = null;
  const observedPrompts = new WeakSet<PromptView>();
  let watchingPrompt: PromptView | null = null;
  let exposureObserver: IntersectionObserver | null = null;
  let promptObserver: MutationObserver | null = null;
  let exposureFrame = 0;

  function stopExposureWatch() {
    watchingPrompt = null;
    exposureObserver?.disconnect();
    exposureObserver = null;
    promptObserver?.disconnect();
    promptObserver = null;
    if (exposureFrame) cancelAnimationFrame(exposureFrame);
    exposureFrame = 0;
    document.removeEventListener("visibilitychange", watchExposure);
  }

  function watchExposure() {
    const prompt = current.value;
    const exposure = prompt?.exposure;
    if (!prompt || !exposure || observedPrompts.has(prompt) || prompt === watchingPrompt || suppressed.value
      || host?.hidden || Date.now() >= exposure.expiresAt) return;
    if (document.hidden) {
      document.addEventListener("visibilitychange", watchExposure);
      return;
    }
    watchingPrompt = prompt;
    void nextTick(() => {
      if (watchingPrompt !== prompt) return;
      const anchor = promptRoot?.querySelector(".bl2-prompt-anchor");
      if (!anchor) {
        stopExposureWatch();
        return;
      }
      const inspect = (card: Element) => {
        if (watchingPrompt !== prompt || current.value !== prompt || anchor.firstElementChild !== card
          || suppressed.value || host?.hidden || Date.now() >= exposure.expiresAt) return;
        if (document.hidden) {
          stopExposureWatch();
          document.addEventListener("visibilitychange", watchExposure);
          return;
        }
        if (!card.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          if (card.getAnimations().some(({ playState }) => playState === "running")) {
            exposureFrame = requestAnimationFrame(() => inspect(card));
          }
          return;
        }
        stopExposureWatch();
        observedPrompts.add(prompt);
        exposure.observe();
      };
      const observer = new IntersectionObserver((entries) => {
        cancelAnimationFrame(exposureFrame);
        const entry = entries.at(-1);
        if (entry?.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0) {
          inspect(entry.target);
        }
      });
      const watchCard = () => {
        observer.disconnect();
        if (anchor.firstElementChild) observer.observe(anchor.firstElementChild);
      };
      exposureObserver = observer;
      promptObserver = new MutationObserver(watchCard);
      promptObserver.observe(anchor, { childList: true });
      watchCard();
    });
  }

  /** 播放器绘制框到宿主局部坐标的换算；共享 projection 纯函数，与字幕右键菜单同源。 */
  function project(player: HTMLElement): FrameProjection | null {
    const bounds = adapter.geometry.getFrame().playerBounds;
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return null;
    const rect = player.getBoundingClientRect();
    if (adapter.geometry.coordinateSpace === "player" && (!(rect.width > 0) || !(rect.height > 0))) return null;
    const projected = projectPlayerFrame({
      bounds,
      playerRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      offsetWidth: player.offsetWidth,
      offsetHeight: player.offsetHeight,
      coordinateSpace: adapter.geometry.coordinateSpace,
    });
    return projected.width > 0 && projected.height > 0 ? projected : null;
  }

  function ensureHost(): HTMLElement {
    if (host) return host;
    const created = document.createElement("div");
    created.id = "bilayer-playback-prompt";
    Object.assign(created.style, {
      position: "fixed",
      zIndex: "2147483647",
      pointerEvents: "none",
    });
    const shadow = created.attachShadow({ mode: "closed" });
    promptRoot = shadow;
    const style = document.createElement("style");
    style.textContent = css;
    shadow.append(style);
    const root = document.createElement("div");
    shadow.append(root);
    app = createApp({
      render: () =>
        h(BlThemeRoot, { surface: "video" }, {
          default: () =>
            h(Prompts, {
              prompt: suppressed.value || (current.value?.exposure && !observedPrompts.has(current.value)
                && Date.now() >= current.value.exposure.expiresAt) ? null : current.value,
              controlsVisible: controlsVisible.value,
              coach: coachSteps.value,
              anchor: anchor.value,
              narrow: narrow.value,
              entry: entry.value,
              onCoachDone: () => coachSteps.value = [],
            }),
        }),
    });
    app.use(I18NextVue, { i18next: translator.instance });
    app.mount(root);
    created.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      current.value?.close();
      event.stopPropagation();
    });
    host = created;
    return created;
  }

  /** 提示卡贴在字幕上方 24px，并限制在控制栏上方至少 16px；无字幕时沿用该控制栏边界。 */
  function promptTop(frame: FrameProjection, controlsTop: number | undefined, subtitleTop: number): number {
    return Math.min((controlsTop ?? frame.height) - 16, subtitleTop - 24);
  }


  function position(): void {
    const element = host;
    if (!element) return;
    const snapshot = adapter.geometry.getFrame();
    const parent = adapter.geometry.getMountTarget();
    const frame = parent ? project(parent as HTMLElement) : null;
    if (!frame || !parent) {
      element.hidden = true;
      stopExposureWatch();
      return;
    }
    if (element.parentElement !== parent) parent.append(element);
    element.hidden = false;
    controlsVisible.value = snapshot.controlsVisible;
    const playerSpace = adapter.geometry.coordinateSpace === "player";
    element.style.position = playerSpace ? "absolute" : "fixed";
    element.style.left = `${frame.left}px`;
    element.style.top = `${frame.top}px`;
    element.style.width = `${frame.width}px`;
    element.style.height = `${frame.height}px`;
    const rawControlsTop = snapshot.controlsBounds && snapshot.controlsBounds.height > 0
      ? frame.y(snapshot.controlsBounds.top)
      : undefined;
    const buttonBox = adapter.controls?.getAnchor?.()?.getBoundingClientRect?.();
    const anchorTop = buttonBox && buttonBox.width > 0 && buttonBox.height > 0
      ? frame.y(buttonBox.top)
      : undefined;
    // 忽略覆盖整块播放器高度的外层容器，退回底部控件锚点上沿。
    const validControlsTop = rawControlsTop !== undefined && rawControlsTop > frame.height * 0.25
      ? rawControlsTop
      : undefined;
    const controlsTop = validControlsTop
      ?? (anchorTop !== undefined && anchorTop > frame.height * 0.25 ? anchorTop : undefined);
    narrow.value = frame.width < 640;
    const subtitleTop = getSubtitleRects().reduce(
      (top, subtitle) => Math.min(top, frame.y(subtitle.top)),
      Infinity,
    );
    const left = frame.width / 2;
    const top = Math.max(0, promptTop(frame, controlsTop, subtitleTop));
    const width = Math.min(420, Math.max(0, frame.width - 32));
    if (anchor.value.left !== left || anchor.value.width !== width || Math.abs(anchor.value.top - top) > 2) {
      anchor.value = { left, top, width };
    }
    // 箭头对准真实入口，有字幕行时保持与提示卡一致的 24px 净空。
    const barTop = controlsTop ?? frame.height;
    const bubbleBottom = Math.min(barTop - 8, Number.isFinite(subtitleTop) ? subtitleTop - 24 : barTop);
    const pointer = buttonBox && buttonBox.width > 0
      ? frame.x(buttonBox.left + buttonBox.width / 2)
      : null;
    // 气泡 260 宽，左右各留 16px：夹边后仍保持整个气泡在播放器内。
    const half = Math.min(130, Math.max(0, frame.width / 2 - 16));
    const minCenter = Math.min(half + 16, frame.width / 2);
    const maxCenter = Math.max(frame.width - half - 16, frame.width / 2);
    entry.value = pointer === null
      ? undefined
      : { x: Math.max(minCenter, Math.min(pointer, maxCenter)), bottomY: bubbleBottom, pointer, width: half * 2 };
    coachSteps.value = pendingCoach.map((step) => ({
      message: step.message,
      target: {
        x: frame.x(step.target.x),
        y: frame.y(step.target.y),
        width: step.target.width / frame.scaleX,
        height: step.target.height / frame.scaleY,
      },
      tip: { x: frame.x(step.tip.x), y: frame.y(step.tip.y) },
    }));
    watchExposure();
  }

  return {
    refreshPosition() {
      if ((current.value && !suppressed.value) || coachSteps.value.length) position();
    },
    setSuppressed(next: boolean) {
      if (suppressed.value === next) return;
      suppressed.value = next;
      if (next) stopExposureWatch();
      if (!host) return;
      if (next && !coachSteps.value.length) host.hidden = true;
      else if (!next && current.value) position();
    },
    update(view: PromptView | null) {
      if (current.value !== view) stopExposureWatch();
      if (!view) {
        current.value = null;
        if (host && !coachSteps.value.length) host.hidden = true;
        return;
      }
      ensureHost();
      current.value = view;
      if (suppressed.value && !coachSteps.value.length) {
        if (host) host.hidden = true;
        return;
      }
      position();
    },
    coach(steps: PlayerCoachRequest[]) {
      // coach 与卡片共用宿主：先记下视口几何，下一次定位时统一换算。
      pendingCoach = steps;
      if (!steps.length) {
        coachSteps.value = [];
        if (host && (!current.value || suppressed.value)) host.hidden = true;
        return;
      }
      ensureHost();
      position();
      // 面板在自己的 portal 里，coach 层要后插入才盖在面板之上。
      if (host?.parentElement) host.parentElement.append(host);
    },
    dispose() {
      stopExposureWatch();
      app?.unmount();
      host?.remove();
      app = null;
      host = null;
      promptRoot = null;
      current.value = null;
      suppressed.value = false;
      coachSteps.value = [];
      pendingCoach = [];
    },
  };
}
