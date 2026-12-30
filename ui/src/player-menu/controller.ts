// [INPUT]: 播放器几何、菜单状态、原生轨能力与交互回调。
// [OUTPUT]: 提供精简菜单的开关、更新、引导定位与焦点控制。
// [POS]: 播放器内挂载 Vue 菜单，按控制栏上方空间测量和定位。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createApp, h, nextTick, ref, shallowRef, type App, type VNode } from "vue";
import I18NextVue from "i18next-vue";
import { translator, t } from "../../../extension/src/i18n";
import type {
  PlayerMenuAction,
  PlayerMenuController,
  PlayerMenuOptions,
  PlayerMenuState,
} from "../contracts/playerMenu";
import type { SettingsTab } from "../../../extension/src/settingsTypes";
import type { PanelGuideStep } from "./promptView";
import type { GeometryFrame } from "../../../extension/src/content/siteAdapter";
import {
  availableHeights,
  bottomLineOf,
  pickDensity,
  placePanel,
  WIDE_PLAYER,
  type Density,
  type Rect,
} from "./fit";
import { buildPanelModel } from "./model";
import { createMenuFocusController, isDismissKey } from "./controllerFocus";
import { createMenuMotionController } from "./controllerMotion";
import BlThemeRoot from "../components/soft/BlThemeRoot.vue";
import Panel from "./Panel.vue";
import playerCss from "../styles/player-soft.css?inline";
import { loadSoftFonts } from "../components/soft/fonts";
import plusJakartaSans500 from "../assets/fonts/plus-jakarta-sans-500.woff2?url";
import plusJakartaSans700 from "../assets/fonts/plus-jakarta-sans-700.woff2?url";
import geistMono400 from "../assets/fonts/geist-mono-400.woff2?url";
import geistMono500 from "../assets/fonts/geist-mono-500.woff2?url";
const instances = new WeakMap<Document, PlayerMenuController>();
/** 每次打开后几何暂缺时的逐帧重试上限；约半秒。 */
const MAX_LAYOUT_FRAMES = 30;
const rect = (frame: GeometryFrame): Rect => ({
  left: frame.left,
  top: frame.top,
  right: frame.left + frame.width,
  bottom: frame.top + frame.height,
});
/** 面板引导的三步目标：第三行按站点落在外观开关或时间轴上，DOM 顺序决定同一选择器里的首选。 */
export const COACH_TARGET_SELECTORS = [
  { id: "second", selector: '[data-guide="second"]' },
  { id: "ai", selector: '[data-guide="ai"]' },
  { id: "options", selector: '[data-guide="visibility"], [data-guide="timing"]' },
] as const;

export interface PlayerQuickMenuOptions extends PlayerMenuOptions {
  /** 面板打开且停留在主页时回传真实行几何；关闭 / 子页 / 未挂载回 null。 */
  onCoachTargets?(targets: PanelGuideStep[] | null): void;
  /** 面板显隐变化回调：用于压制底部状态胶囊，避免两层 UI 重叠。 */
  onOpenChange?(opened: boolean): void;
  /** 未读状态下的细分诊断文案键（如 Bilibili 登录要求）。 */
  getUnreadNoticeKey?(): string | null;
}

export function createPlayerQuickMenu(options: PlayerQuickMenuOptions): PlayerMenuController {
  const doc = options.pageDocument ?? document;
  const win = options.pageWindow ?? window;
  const existing = instances.get(doc);
  if (existing) return existing;
  const state = shallowRef(options.getState());
  const language = ref(translator.instance.language);
  const runtime = globalThis.browser ?? globalThis.chrome;
  const base = runtime.runtime.getURL("/");
  const fontUrls = {
    plusJakartaSans500: new URL(plusJakartaSans500, base).href,
    plusJakartaSans700: new URL(plusJakartaSans700, base).href,
    geistMono400: new URL(geistMono400, base).href,
    geistMono500: new URL(geistMono500, base).href,
  };
  // 字体失败不阻断字幕操作；只有 run(action) 的结果拥有动作失败态，系统字体回退始终可用。
  void loadSoftFonts(doc, language.value, fontUrls).then(() => {
    if (opened) void layout();
  }).catch(() => {
    // Font loading is optional and must not mark an unrelated user action as failed.
  });
  const density = ref<Density>("std");
  const probeDensity = ref<Density>("std");
  const pending = ref(false);
  const failed = ref(false);
  let opened = false;
  let disposed = false;
  let portal: HTMLElement | null = null;
  let shadow: ShadowRoot | null = null;
  let stage: HTMLElement | null = null;
  let probe: HTMLElement | null = null;
  let app: App | null = null;
  let probeApp: App | null = null;
  let stopGeometry: (() => void) | null = null;
  let stopControls: (() => void) | null = null;
  let layoutFrame: number | null = null;
  let layoutFrames = 0;
  let busy = false;
  let dirty = false;
  let generation = 0;
  let focusSecond = false;
  let signature = "";
  let mount: Element | null = null;
  let lastAnchor: Rect | null = null;
  let coachSignature = "";
  let resizeObserver: ResizeObserver | null = null;
  let focusEnter = false;
  /** 文档捕获阶段记录最近一次真实输入；open 一次性消费，程序化打开保持不抢焦点。 */
  let lastInput: "keyboard" | "pointer" | "none" = "none";
  let freezeView: (() => void) | null = null;
  const focusCtl = createMenuFocusController({
    doc,
    getPortal: () => portal,
    getShadow: () => shadow,
    getStage: () => stage,
    isNativeOnly: () => Boolean(state.value.nativeOnly),
  });
  const motion = createMenuMotionController({
    win,
    getAnchor: () => options.getAnchor() ?? options.adapter.controls.getAnchor(),
    getPortal: () => portal,
    getStage: () => stage,
    onDetachStage(exitingStage) {
      exitingStage.removeEventListener("keydown", keydown);
      exitingStage.removeEventListener("focusin", focusCtl.trackMenuFocus);
    },
  });
  function button() {
    const el = options.getButton();
    return el?.isConnected ? el : null;
  }
  /** 忽略输入法组合与纯修饰键，保留当前的输入意图。 */
  function trackKeyboard(event: KeyboardEvent): void {
    const { key } = event;
    if (event.isComposing || key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") return;
    lastInput = "keyboard";
    motion.cancelPointerMotion();
    motion.flushExits();
    if (opened && isDismissKey(event)) {
      const trigger = button();
      if (trigger && doc.activeElement === trigger && event.target === trigger) {
        // 鼠标打开后焦点留在入口，先于播放器处理入口上的 Escape。
        event.stopPropagation();
        dismissFromKeyboard(event);
      }
    }
  }
  function trackPointer(): void {
    lastInput = "pointer";
  }
  function close({ restoreFocus = true, animate = true }: { restoreFocus?: boolean; animate?: boolean } = {}) {
    if (!opened) return;
    const pointerClose = motion.shouldAnimateClose(animate, lastInput, disposed);
    lastInput = "none";
    opened = false;
    options.onOpenChange?.(false);
    generation++;
    focusSecond = false;
    focusEnter = false;
    if (layoutFrame !== null) {
      win.cancelAnimationFrame?.(layoutFrame);
      layoutFrame = null;
    }
    stopGeometry?.();
    stopControls?.();
    stopGeometry = stopControls = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("click", outside, true);
    doc.removeEventListener("keydown", keydown);
    doc.removeEventListener("fullscreenchange", refresh);
    win.removeEventListener("resize", refresh);
    win.removeEventListener("scroll", reposition, true);

    const exitingPortal = portal;
    const exitingStage = stage;
    const exitingPanel = motion.panelElement();
    const exitingApp = app;
    freezeView?.();
    freezeView = null;
    probeApp?.unmount();
    probe?.remove();
    if (pointerClose && exitingPortal?.style.visibility === "visible" && exitingStage && exitingPanel) {
      // 保留原始主题树和当前CSS值继续退场，不复制DOM或重启动效。
      motion.retireLayer(exitingPortal, exitingStage, exitingPanel, exitingApp);
    } else {
      exitingApp?.unmount();
      exitingPortal?.remove();
    }
    reportCoachTargets();
    app = probeApp = null;
    portal = stage = probe = null;
    shadow = null;
    mount = null;
    lastAnchor = null;
    motion.reset();
    button()?.setAttribute("aria-expanded", "false");
    if (restoreFocus) button()?.focus({ preventScroll: true });
  }
  function outside(event: Event) {
    const path = event.composedPath();
    const trigger = button();
    if (!path.includes(portal!) && !(trigger && path.includes(trigger)))
      close({ restoreFocus: false });
  }
  function dismissFromKeyboard(event: KeyboardEvent): void {
    event.preventDefault();
    close();
  }
  function keydown(event: KeyboardEvent) {
    if (isDismissKey(event) && focusCtl.activeInStage()) {
      dismissFromKeyboard(event);
      return;
    }
    focusCtl.menuKeydown(event);
  }
  async function run(action: PlayerMenuAction): Promise<boolean> {
    if (pending.value) return false;
    const token = generation;
    pending.value = true;
    failed.value = false;
    let ok: boolean;
    try {
      ok = await options.onAction(action);
    } catch {
      ok = false;
    }
    if (token !== generation) return ok;
    pending.value = false;
    failed.value = !ok;
    update();
    return ok;
  }
  function openSettings(tab: SettingsTab) {
    close({ restoreFocus: false });
    options.onOpenSettings(tab);
  }
  function isAnchorWithinBounds(box: Rect, bounds: Rect): boolean {
    const margin = 48;
    return box.right >= bounds.left - margin
      && box.left <= bounds.right + margin
      && box.bottom >= bounds.top - margin
      && box.top <= bounds.bottom + margin;
  }
  function measureValidAnchor(element: Element | null | undefined, bounds: Rect): Rect | null {
    if (!element?.isConnected) return null;
    const r = element.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return null;
    const box = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    return isAnchorWithinBounds(box, bounds) ? box : null;
  }
  function snapshot() {
    const geometry = options.adapter.geometry;
    const frame = geometry.getFrame();
    if (!frame.playerBounds || !mount) return null;
    const bounds = rect(frame.playerBounds);
    const liveAnchor = measureValidAnchor(options.getAnchor(), bounds)
      ?? measureValidAnchor(options.adapter.controls.getAnchor(), bounds);
    if (liveAnchor) lastAnchor = liveAnchor;
    const cachedAnchor = lastAnchor && isAnchorWithinBounds(lastAnchor, bounds) ? lastAnchor : null;
    const playerHeight = bounds.bottom - bounds.top;
    const controlsTop = frame.controlsBounds
      && frame.controlsBounds.height > 0
      && frame.controlsBounds.top > bounds.top + playerHeight * 0.25
      ? frame.controlsBounds.top
      : bounds.bottom;
    const anchorRect = cachedAnchor ?? {
      left: bounds.right,
      right: bounds.right,
      top: controlsTop,
      bottom: bounds.bottom,
    };
    return { bounds, anchor: anchorRect };
  }
  /** 面板行只在自己实测后才回传几何；第一步联合高亮第一与第二字幕行，与提示文案一致。 */
  function measureCoachRect(root: HTMLElement, id: PanelGuideStep["id"], selector: string) {
    const selectors = id === "second" ? ['[data-guide="first"]', selector] : [selector];
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const query of selectors) {
      const box = root.querySelector(query)?.getBoundingClientRect();
      if (!box || !(box.width > 0) || !(box.height > 0)) continue;
      left = Math.min(left, box.left);
      top = Math.min(top, box.top);
      right = Math.max(right, box.right);
      bottom = Math.max(bottom, box.bottom);
    }
    if (!Number.isFinite(left) || right <= left || bottom <= top) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  function reportCoachTargets(): void {
    if (!options.onCoachTargets) return;
    const targets: PanelGuideStep[] = [];
    if (opened && stage) {
      for (const { id, selector } of COACH_TARGET_SELECTORS) {
        const measured = measureCoachRect(stage, id, selector);
        if (measured) targets.push({ id, rect: measured });
      }
    }
    const signature = JSON.stringify(targets);
    if (signature === coachSignature) return;
    coachSignature = signature;
    options.onCoachTargets(targets.length ? targets : null);
  }
  function position(bounds: Rect, anchor: Rect): boolean {
    if (!portal || !stage || !mount) return false;
    const panel = stage.firstElementChild?.getBoundingClientRect();
    if (!panel || !(panel.width > 0) || !(panel.height > 0)) return false;
    const spot = placePanel(anchor, bounds, panel);
    if (panel.width > bounds.right - bounds.left || spot.top < bounds.top || spot.top + panel.height > bounds.bottom) {
      return false;
    }
    // player 坐标空间下 mount 本身即包含块（如 Bilibili 的 transform/contain 播放器根），
    // 不回落到 document.body，避免面板错锚到视口左下角。
    const parent = (
      options.adapter.geometry.coordinateSpace === "player"
        ? (mount as HTMLElement | null)
        : (portal.offsetParent as HTMLElement | null)
    ) ?? (portal.offsetParent as HTMLElement | null);
    const origin = parent?.getBoundingClientRect();
    const scaleX = parent && origin && parent.offsetWidth ? origin.width / parent.offsetWidth : 1;
    const scaleY =
      parent && origin && parent.offsetHeight ? origin.height / parent.offsetHeight : 1;
    portal.style.left = `${(spot.left - (origin?.left ?? 0)) / scaleX + (parent?.scrollLeft ?? 0) - (parent?.clientLeft ?? 0)}px`;
    portal.style.top = `${(spot.top - (origin?.top ?? 0)) / scaleY + (parent?.scrollTop ?? 0) - (parent?.clientTop ?? 0)}px`;
    reportCoachTargets();
    return true;
  }
  function reposition(): void {
    if (!opened) return;
    const geometry = snapshot();
    if (!geometry || !position(geometry.bounds, geometry.anchor)) void layout();
  }
  function retryLayoutOnNextFrame(): void {
    // 打开瞬间 adapter 可能还没报告播放器几何：逐帧重试至多 MAX_LAYOUT_FRAMES 帧（约半秒）。
    // 预算耗尽直接关闭，避免 aria-expanded=true 与 visibility:hidden 形成卡死态。
    if (!opened || layoutFrame !== null) return;
    if (layoutFrames >= MAX_LAYOUT_FRAMES) {
      close({ restoreFocus: false });
      return;
    }
    layoutFrames += 1;
    const token = generation;
    layoutFrame = win.requestAnimationFrame(() => {
      layoutFrame = null;
      if (opened && token === generation) void layout();
    });
  }

  async function layout() {
    if (busy) {
      dirty = true;
      return;
    }
    busy = true;
    const token = generation;
    const hadMenuFocus = focusCtl.activeInStage() !== null;
    try {
      do {
        dirty = false;
        const geometry = snapshot();
        if (!geometry || !opened) {
          if (opened) retryLayoutOnNextFrame();
          return;
        }
        const { bounds, anchor } = geometry;
        const bottom = bottomLineOf(anchor);
        layoutFrames = 0;
        const playerWidth = bounds.right - bounds.left;
        const limits = availableHeights(bounds, bottom);
        if (state.value.nativeOnly) {
          portal?.style.setProperty("--bl2-native-menu-width", `${playerWidth}px`);
          portal?.style.setProperty("--bl2-native-menu-height", `${Math.max(0, limits.clear)}px`);
        }
        const measure = async (value: Density) => {
          probeDensity.value = value;
          await nextTick();
          const box = probe?.firstElementChild?.getBoundingClientRect();
          return box && box.width <= playerWidth ? box.height : Infinity;
        };
        const chosen = await pickDensity(
          (value) => value === "std" && playerWidth < WIDE_PLAYER ? Infinity : measure(value),
          { ...limits, playerHeight: bounds.bottom - bounds.top },
        );
        if (token !== generation || !opened) return;
        // 仅在实测仍放得下时保留错误提示与重试入口。
        const previous = density.value;
        const collapsed = (value: Density) => value === "bar" || value === "tiny";
        const keepRetry = failed.value && collapsed(chosen) && !collapsed(previous)
          && await measure(previous) <= bottom - bounds.top;
        if (token !== generation || !opened) return;
        density.value = keepRetry ? previous : chosen;
        await nextTick();
        if (token !== generation || !opened) return;
        if (dirty) continue;
        const liveGeometry = snapshot();
        if (!liveGeometry) {
          retryLayoutOnNextFrame();
          return;
        }
        // tiny 是最后一档，仍须在播放器内才发布可见状态。
        if (!position(liveGeometry.bounds, liveGeometry.anchor)) {
          close({
            animate: false,
            restoreFocus: focusCtl.activeInStage() !== null || (hadMenuFocus && focusCtl.canRecoverMenuFocus()),
          });
          return;
        }
        portal!.style.visibility = "visible";
        motion.beginPointerEntrance();
        if (focusSecond || focusEnter) {
          if (focusSecond) {
            focusSecond = false;
            stage?.querySelector<HTMLSelectElement>('select[data-fid="second"]')?.focus({ preventScroll: true });
          } else {
            focusEnter = false;
            focusCtl.enterMenuFocus();
          }
        } else if (hadMenuFocus && !focusCtl.activeInStage() && focusCtl.canRecoverMenuFocus()) {
          focusCtl.enterMenuFocus();
        }
      } while (dirty);
    } finally {
      busy = false;
      if (dirty && opened) void layout();
    }
  }
  function applyState(next: PlayerMenuState): void {
    state.value = next;
    void layout();
  }
  function update() {
    if (!opened) return;
    applyState(options.getState());
  }
  function refresh() {
    if (!opened) return;
    if (!mount?.isConnected || options.adapter.geometry.getMountTarget() !== mount) {
      close({ restoreFocus: false });
      return;
    }
    const next = options.getState();
    const geometry = snapshot();
    const unreadNoticeKey = options.getUnreadNoticeKey?.() ?? null;
    const nextSignature = JSON.stringify([next, geometry, unreadNoticeKey]);
    if (signature === nextSignature) {
      if (!geometry || !position(geometry.bounds, geometry.anchor)) void layout();
      return;
    }
    signature = nextSignature;
    applyState(next);
  }
  function open(focus?: "second") {
    if (disposed) return false;
    // 最近一次真实输入决定是否把焦点送进菜单；程序化打开保持不抢焦点。
    const viaKeyboard = lastInput === "keyboard" && focus !== "second";
    if (opened) {
      lastInput = "none";
      if (focus !== "second") return false;
      focusSecond = true;
      void layout();
      return true;
    }
    const viaPointer = lastInput === "pointer" && focus !== "second";
    lastInput = "none";
    mount = options.adapter.geometry.getMountTarget();
    if (!mount?.isConnected) return false;
    generation++;
    layoutFrames = 0;
    opened = true;
    options.onOpenChange?.(true);
    motion.armPointerEntrance(viaPointer);
    focusSecond = focus === "second";
    focusEnter = viaKeyboard;
    // 新会话必须重新布局：上次会话的签名相同会跳过 layout，焦点意图就不会被消费。
    signature = "";
    pending.value = false;
    failed.value = false;
    state.value = options.getState();
    portal = doc.createElement("div");
    portal.id = "bilayer-player-quick-menu-portal";
    portal.setAttribute("data-bilayer-player-quick-menu-portal", "");
    portal.style.cssText =
      "position:absolute;z-index:2147483647;width:0;height:0;overflow:visible;pointer-events:none;visibility:hidden";
    shadow = portal.attachShadow({ mode: "closed" });
    const style = doc.createElement("style");
    style.textContent =
      playerCss +
      `
      .stage {
        pointer-events: auto;
        width: max-content;
      }
      .probe {
        position: absolute;
        visibility: hidden;
        pointer-events: none;
        left: 0;
        top: 0;
      }
      .stage > [data-bl2-root], .probe > [data-bl2-root] {
        width: max-content;
      }
    `;
    stage = doc.createElement("div");
    stage.className = "stage";
    probe = doc.createElement("div");
    probe.className = "probe";
    probe.inert = true;
    probe.setAttribute("aria-hidden", "true");
    for (const type of ["pointerdown", "click", "keydown", "keyup", "keypress"])
      stage.addEventListener(type, (event) => event.stopPropagation());
    // Escape 在菜单根处理；select 原生弹层优先处理自己的关闭。
    stage.addEventListener("keydown", keydown);
    stage.addEventListener("focusin", focusCtl.trackMenuFocus);
    shadow.append(style, probe, stage);
    mount.append(portal);
    const render = (value: Density) => {
      const viewProps = {
        model: buildPanelModel(state.value, t, { unreadNoticeKey: options.getUnreadNoticeKey?.() ?? null }),
        density: value,
        pending: pending.value, failed: failed.value, run, openSettings,
        close: state.value.nativeOnly ? () => close() : undefined,
      };
      return h(BlThemeRoot, { surface: "video", lang: language.value }, {
        default: () => h(Panel, viewProps),
      });
    };
    // 每次打开各持有一个冻结视图；退场层不随新会话的响应式状态重渲。
    let frozen = false;
    let lastView: VNode | null = null;
    freezeView = () => { frozen = true; };
    app = createApp({ render: () => {
      if (frozen && lastView) return lastView;
      lastView = render(density.value);
      return lastView;
    } });
    probeApp = createApp({ render: () => render(probeDensity.value) });
    app.use(I18NextVue, { i18next: translator.instance }).mount(stage);
    probeApp.use(I18NextVue, { i18next: translator.instance }).mount(probe);
    resizeObserver = new ResizeObserver(reposition);
    resizeObserver.observe(stage);
    button()?.setAttribute("aria-expanded", "true");
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("click", outside, true);
    doc.addEventListener("keydown", keydown);
    doc.addEventListener("fullscreenchange", refresh);
    win.addEventListener("resize", refresh);
    win.addEventListener("scroll", reposition, true);
    stopGeometry = options.adapter.geometry.observe(refresh);
    stopControls = options.adapter.controls.observe(refresh);
    refresh();
    return true;
  }
  const onLanguage = (value: string) => {
    language.value = value;
    update();
  };
  translator.instance.on("languageChanged", onLanguage);
  function dispose(): void {
    if (disposed) return;
    doc.removeEventListener("keydown", trackKeyboard, true);
    doc.removeEventListener("pointerdown", trackPointer, true);
    win.removeEventListener("pagehide", dispose);
    disposed = true;
    lastInput = "none";
    close({ restoreFocus: false });
    motion.flushExits();
    translator.instance.off("languageChanged", onLanguage);
    instances.delete(doc);
  }
  doc.addEventListener("keydown", trackKeyboard, true);
  doc.addEventListener("pointerdown", trackPointer, true);
  win.addEventListener("pagehide", dispose);
  const controller: PlayerMenuController = Object.freeze({
    open,
    close,
    dispose,
    toggle() {
      if (opened) close();
      else open();
    },
    update,
    refresh,
    get opened() {
      return opened;
    },
  });
  instances.set(doc, controller);
  return controller;
}
