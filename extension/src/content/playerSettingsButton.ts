// [INPUT]: 依赖站点控制栏策略、播放器快捷菜单与多语言文案。
// [OUTPUT]: 导出 createPlayerSettingsButton 和按钮控制器契约。
// [POS]: content/ 控制栏入口。协调原生控件的替换、尺寸、焦点与菜单开合。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { t } from "../i18n";
import { createPlayerQuickMenu } from "../../../ui/src/player-menu/controller";
import type { PanelGuideStep } from "../../../ui/src/player-menu/promptView";
import type { PlayerMenuAction, PlayerMenuController, PlayerMenuState } from "../../../ui/src/contracts/playerMenu";
import type { SiteAdapter, AdapterControlsBehavior } from "./siteAdapter";

const STANDARD_CONTROLS_BEHAVIOR: AdapterControlsBehavior = Object.freeze({});
const LEGACY_YOUTUBE_CONTROLS_BEHAVIOR: AdapterControlsBehavior = Object.freeze({
  keepButtonWithNativeMenu: true,
  pinBeforeAnchor: true,
  omitSlotMargin: true,
  hideNativeStyle: "ytd-player .ytp-subtitles-button,#movie_player .ytp-subtitles-button{display:none!important}",
});

const instances = new WeakMap<Document, PlayerSettingsButton>();
const BUTTON_ID = "bilayer-player-settings-button";
const SLOT_ID = "bilayer-player-settings-slot";
const GROUP_ID = /^[a-z][a-z0-9-]{0,31}$/;
const FALLBACK = Object.freeze({ width: 40, glyph: 24, color: "#fff" });
const REST_OPACITY = ".85";
const BUTTON_LABELS = {
  playerSettingsOpenFailed: "Could not open Bilayer settings. Activate to retry.",
  youtubeSubtitleSettingsOpen: "Open Bilayer subtitle settings",
  youtubeSubtitleToggleHide: "Hide subtitles for this video",
  youtubeSubtitleToggleShow: "Show subtitles for this video",
  playerQuickMenuButton: "Bilayer quick settings"
};

/** glyph 跟随原生控件的三个可测量值；null 表示尚未写入过样式。 */
interface ButtonMetrics {
  width: number | null;
  glyph: number | null;
  color: string | null;
}

/** 实测出的目标值：三项都可直接写入样式。 */
interface MeasuredMetrics {
  width: number;
  glyph: number;
  color: string;
}

/** 详细设置请求的响应：只有 ok === true 视为成功，其余按 errorCode 拒绝。 */
interface SettingsResponse {
  ok?: boolean;
  errorCode?: string;
  reused?: boolean;
}

export interface PlayerSettingsButtonOptions {
  adapter: SiteAdapter;
  /** 官方 PNG 的完整 URL：生产由 runtime.getURL 解析，预览由本地资源入口提供。 */
  iconUrl: string;
  /** 详细设置请求的端口：由 content 注入，走统一的失效自检与卸载路径。 */
  openSettings(tab?: string): Promise<unknown>;
  pageWindow?: Window;
  pageDocument?: Document;
  getState: () => PlayerMenuState;
  onAction: (action: PlayerMenuAction) => boolean | Promise<boolean>;
  /** 原生菜单列的实际注入状态（由 secondarySubtitleColumn.status 提供）；必须在按钮构造前就可安全调用。 */
  getNativeMenuStatus?: () => "mounted" | "unavailable";
  /** 面板打开后回传真实行几何（关闭 / 子页为 null），供面板 coach 使用。 */
  onPanelCoach?: (targets: PanelGuideStep[] | null) => void;
  /** 面板显隐变化回调：打开时压制底部状态胶囊，避免重叠。 */
  onMenuOpenChange?: (opened: boolean) => void;
  /** 未读状态下的细分诊断文案键（如 Bilibili 登录要求）。 */
  getUnreadNoticeKey?: () => string | null;
  /** 由播放会话判断当前是否接管原生控件。 */
  isTakeoverActive?: () => boolean;
}

export interface PlayerSettingsButton {
  /** 聚焦实际入口节点，即使它位于页面不可访问的闭合 ShadowRoot 内。 */
  focus(): boolean;
  refresh(): void;
  update(): void;
  openMenu(focus?: "second"): boolean;
  enableGlyphFallback(): void;
  dispose(): void;
}

function createPlayerSettingsButton({
  adapter,
  iconUrl,
  openSettings,
  pageWindow = window,
  pageDocument = document,
  getState,
  onAction,
  getNativeMenuStatus,
  onPanelCoach,
  onMenuOpenChange,
  getUnreadNoticeKey,
  isTakeoverActive = () => getState().settings.enabled
}: PlayerSettingsButtonOptions): PlayerSettingsButton {
  const existing = instances.get(pageDocument);
  if (existing) return existing;

  let disposed = false;
  let disposeControls: (() => void) | null = null;
  let slot: HTMLSpanElement | null = null;
  let button: HTMLButtonElement | null = null;
  let mountedHost: Element | null = null;
  let mountedBefore: Element | null = null;
  let mountedContext = "";
  let quickMenu: PlayerMenuController | null = null;
  let glyph: HTMLImageElement | null = null;
  let glyphFallback = false;
  let applied: ButtonMetrics = { width: null, glyph: null, color: null };
  let hovered = false;
  let focused = false;
  const controlsBehavior = adapter.controlsBehavior
    ?? (adapter.siteId === "youtube" ? LEGACY_YOUTUBE_CONTROLS_BEHAVIOR : STANDARD_CONTROLS_BEHAVIOR);

  function refreshLabels(): void {
    if (!button) return;
    let labelKey: keyof typeof BUTTON_LABELS = "playerQuickMenuButton";
    if (button.dataset.state === "error") labelKey = "playerSettingsOpenFailed";
    const label = t(labelKey, { defaultValue: BUTTON_LABELS[labelKey] });
    button.title = label;
    button.setAttribute("aria-label", label);
    button.removeAttribute("aria-pressed");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", quickMenu?.opened ? "true" : "false");
    if (glyph) glyph.style.opacity = "1";
    if (button.dataset.state !== "error") button.style.boxShadow = "none";
    syncEmphasis();
  }

  // L2 站点的配置入口在原生菜单列：Netflix 在列挂载成功时隐藏 glyph，未注入或显式兜底时恢复；
  // YouTube 与 TED 仅在有效接管期间替换 CC。配置入口由各站原生菜单能力决定。
  function glyphWanted(): boolean {
    if (controlsBehavior.keepButtonWithNativeMenu) return isTakeoverActive();
    if (!adapter.nativeMenu) return true;
    return glyphFallback || getNativeMenuStatus?.() !== "mounted";
  }

  // 已创建的节点：createButton 之后的调用路径都保证存在，缺失即内部状态损坏
  function requireSlot(): HTMLSpanElement {
    if (!slot) throw new Error("player_settings_slot_missing");
    return slot;
  }

  function requireButton(): HTMLButtonElement {
    if (!button) throw new Error("player_settings_button_missing");
    return button;
  }

  function requireGlyph(): HTMLImageElement {
    if (!glyph) throw new Error("player_settings_glyph_missing");
    return glyph;
  }

  function refresh(): void {
    if (disposed) return;
    const context = adapter.mediaContext(pageWindow.location.href);
    const playback = context !== null && context.active && context.isPlaybackPage;
    const contextKey = context?.contextKey ?? "";
    if (!playback || (mountedContext && contextKey !== mountedContext)) quickMenu?.close();
    mountedContext = contextKey;

    // 挂载事实只来自 adapter.controls：控制栏被站点重建/收起时返回 null
    const target = playback && glyphWanted() ? adapter.controls.getMount() : null;
    if (!target?.host.isConnected) {
      if (controlsBehavior.pinBeforeAnchor) quickMenu?.close();
      removeSlot();
      quickMenu?.refresh();
      return;
    }
    if (!slot) createButton();
    const before = target.before?.parentElement === target.host ? target.before : null;
    const hostChanged = slot?.parentElement !== target.host || mountedHost !== target.host;
    const anchorMoved = Boolean(controlsBehavior.pinBeforeAnchor) && slot?.nextElementSibling !== before;
    if (hostChanged || mountedBefore !== before || anchorMoved) {
      if (hostChanged) quickMenu?.close();
      // 样式随插槽生效。在原生按钮隐藏前记住键盘焦点，包括由容器包裹的按钮。
      const takeFocus = controlsBehavior.pinBeforeAnchor && before?.contains(pageDocument.activeElement);
      removeFromParent(slot);
      target.host.insertBefore(requireSlot(), before);
      mountedHost = target.host;
      mountedBefore = before;
      if (takeFocus) requireButton().focus({ preventScroll: true });
    }
    refreshLabels();
    applyMetrics(target.host, before);
    quickMenu?.refresh();
  }

  // 只在数值变化时写样式；局部观察只看子结构，样式写入不会回灌，也不重建节点
  function applyMetrics(host: Element, before: Element | null): void {
    const metrics = measureNeighbor(host, before);
    const targetButton = requireButton();
    const targetGlyph = requireGlyph();
    if (metrics.width !== applied.width) targetButton.style.width = `${metrics.width}px`;
    if (metrics.glyph !== applied.glyph) {
      targetGlyph.style.width = `${metrics.glyph}px`;
      targetGlyph.style.height = `${metrics.glyph}px`;
    }
    if (metrics.color !== applied.color) targetButton.style.color = String(metrics.color);
    applied = metrics;
  }

  // before 可能只是站点的空 spacer：自 before 起向后找第一个带图标的邻居（至多 3 步），
  // 都没有则沿用 before
  function neighborOf(before: Element | null): Element | null {
    let node: Element | null = before;
    for (let hops = 0; node && hops < 3; hops += 1, node = node.nextElementSibling) {
      if (node !== slot && node.querySelector?.("svg, img") && sizeOf(node).width > 0) return node;
    }
    return before;
  }

  function measureNeighbor(host: Element, before: Element | null): MeasuredMetrics {
    const neighbor = neighborOf(before) ?? Array.from(host.children ?? []).find((node) =>
      node !== slot && node.tagName?.toLowerCase() !== "script" && sizeOf(node).width > 0);
    if (!neighbor) return FALLBACK;
    const box = sizeOf(neighbor);
    const candidates = typeof neighbor.querySelectorAll === "function"
      ? Array.from(neighbor.querySelectorAll("svg, img"))
      : (() => {
        const first = neighbor.querySelector?.("svg, img");
        return first ? [first] : [];
      })();
    const icon = candidates.find((el) => {
      const rect = sizeOf(el);
      return rect.width > 0 && rect.height > 0;
    }) ?? null;
    const iconSide = icon ? measureIconSide(icon, box) : 0;
    let color = "";
    try { color = pageWindow.getComputedStyle?.(neighbor)?.color ?? ""; } catch { /* cross-document neighbor: keep fallback */ }
    if (!color || /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$|^transparent$/.test(color)) color = FALLBACK.color;
    return {
      width: box.width > 0 ? clamp(Math.round(box.width), 32, 64) : FALLBACK.width,
      glyph: iconSide > 0 ? clamp(Math.round(iconSide), 16, 48) : FALLBACK.glyph,
      color
    };
  }

  function measureSvgBBox(icon: Element, vbW: number, vbH: number): { width: number; height: number } | null {
    if (typeof icon.querySelectorAll === "function") {
      const primitives = Array.from(icon.querySelectorAll("path, circle, rect, polygon, polyline, ellipse, use"));
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const primitive of primitives) {
        if (typeof primitive.closest === "function" && primitive.closest("defs, clipPath, mask")) continue;
        const fill = primitive.getAttribute?.("fill")?.trim().toLowerCase();
        const stroke = primitive.getAttribute?.("stroke")?.trim().toLowerCase();
        const opacity = primitive.getAttribute?.("opacity")?.trim();
        if (opacity === "0") continue;
        if (fill === "none" && (!stroke || stroke === "none")) continue;
        const graphics = primitive as SVGGraphicsElement;
        if (typeof graphics.getBBox !== "function") continue;
        try {
          const bbox = graphics.getBBox();
          if (bbox.width <= 0 || bbox.height <= 0) continue;
          if (vbW > 0 && vbH > 0 && bbox.width >= vbW * 0.95 && bbox.height >= vbH * 0.95) continue;
          left = Math.min(left, bbox.x);
          top = Math.min(top, bbox.y);
          right = Math.max(right, bbox.x + bbox.width);
          bottom = Math.max(bottom, bbox.y + bbox.height);
        } catch { /* skip unrendered primitive */ }
      }
      if (Number.isFinite(left) && right > left && bottom > top) {
        return { width: right - left, height: bottom - top };
      }
    }
    const graphics = icon as SVGGraphicsElement;
    if (typeof graphics.getBBox === "function") {
      try {
        const bbox = graphics.getBBox();
        if (bbox.width > 0 && bbox.height > 0) return { width: bbox.width, height: bbox.height };
      } catch { /* getBBox fails on unrendered or mocked SVG: fall through */ }
    }
    return null;
  }

  function measureIconSide(icon: Element, buttonBox: { width: number; height: number }): number {
    const iconBox = sizeOf(icon);
    if (iconBox.width <= 0 || iconBox.height <= 0) return 0;
    if (icon.tagName?.toLowerCase() === "svg") {
      const { width: vbW, height: vbH } = svgViewBoxSize(icon);
      const bbox = measureSvgBBox(icon, vbW, vbH);
      let measured: number;
      if (bbox) {
        if (vbW > 0 && vbH > 0) {
          const scale = Math.min(iconBox.width / vbW, iconBox.height / vbH);
          measured = Math.max(bbox.width, bbox.height) * scale;
        } else {
          measured = Math.max(bbox.width, bbox.height);
        }
      } else {
        measured = Math.min(iconBox.width, iconBox.height);
      }
      const minButton = Math.min(buttonBox.width, buttonBox.height);
      // Full-button padded SVGs (e.g. YouTube 100%×100% viewBox="0 0 36 36") need ink-ratio scaling.
      if (minButton > 0 && measured >= minButton * 0.85 && measured > 28) {
        return measured * 0.58;
      }
      return measured;
    }
    return Math.min(iconBox.width, iconBox.height);
  }

  function svgViewBoxSize(icon: Element): { width: number; height: number } {
    const baseVal = (icon as SVGSVGElement).viewBox?.baseVal;
    if (baseVal && baseVal.width > 0 && baseVal.height > 0) {
      return { width: baseVal.width, height: baseVal.height };
    }
    const raw = icon.getAttribute?.("viewBox");
    if (!raw) return { width: 0, height: 0 };
    const parts = raw.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
      return { width: parts[2]!, height: parts[3]! };
    }
    return { width: 0, height: 0 };
  }

  function sizeOf(node: Element): { width: number; height: number } {
    try {
      const rect = node.getBoundingClientRect();
      return { width: Number(rect.width) || 0, height: Number(rect.height) || 0 };
    } catch { return { width: 0, height: 0 }; }
  }

  function removeOrphanNodes(): void {
    for (const orphan of pageDocument.querySelectorAll(`#${SLOT_ID},#${BUTTON_ID}`)) removeFromParent(orphan);
  }

  function createButton(): void {
    removeOrphanNodes();
    const createdSlot = pageDocument.createElement("span");
    createdSlot.id = SLOT_ID;
    createdSlot.setAttribute("data-bilayer-player-settings", "");
    createdSlot.style.cssText =
      (controlsBehavior.omitSlotMargin ? "display:inline-flex;" : "display:inline-flex;margin-inline:2px;") +
      "align-items:stretch;flex:0 0 auto;height:100%;min-height:36px;vertical-align:middle";
    slot = createdSlot;

    const createdButton = pageDocument.createElement("button");
    createdButton.id = BUTTON_ID;
    createdButton.type = "button";
    createdButton.setAttribute("aria-haspopup", "dialog");
    createdButton.setAttribute("aria-expanded", "false");
    createdButton.setAttribute("data-bilayer-player-settings-button", "");
    createdButton.style.cssText =
      "appearance:none;border:0;border-radius:3px;box-sizing:border-box;display:grid;place-items:center;" +
      "height:100%;min-height:36px;margin:0;padding:0;background:transparent;cursor:pointer;outline:none";
    button = createdButton;
    refreshLabels();

    const createdGlyph = pageDocument.createElement("img");
    createdGlyph.src = iconUrl;
    createdGlyph.alt = "";
    createdGlyph.draggable = false;
    createdGlyph.setAttribute("aria-hidden", "true");
    createdGlyph.style.cssText = "display:block;pointer-events:none";
    createdGlyph.style.objectFit = "contain";
    glyph = createdGlyph;
    createdButton.append(createdGlyph);
    createdButton.style.opacity = REST_OPACITY;
    if (!prefersReducedMotion()) createdButton.style.transition = "opacity 120ms";
    applied = { width: null, glyph: null, color: null };
    createdButton.addEventListener("pointerenter", () => { hovered = true; syncEmphasis(); });
    createdButton.addEventListener("pointerleave", () => { hovered = false; syncEmphasis(); });
    createdButton.addEventListener("pointerdown", stopPlayerEvent);
    createdButton.addEventListener("mousedown", stopPlayerEvent);
    createdButton.addEventListener("click", onClick);
    createdButton.addEventListener("keydown", isolateKeyboardEvent);
    createdButton.addEventListener("keyup", isolateKeyboardEvent);
    createdButton.addEventListener("focus", onFocus);
    createdButton.addEventListener("blur", onBlur);
    createdSlot.append(createdButton);
    if (controlsBehavior.hideNativeStyle) {
      // 样式随入口一起挂卸，宿主节点、ARIA、tabindex 与更新始终由播放器宿主持有。
      const nativeHideStyle = pageDocument.createElement("style");
      nativeHideStyle.textContent = controlsBehavior.hideNativeStyle;
      createdSlot.append(nativeHideStyle);
    }
  }

  function onClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const target = requireButton();
    if (target.dataset.state === "opening") return;
    target.dataset.state = "ready";
    target.style.background = "transparent";
    target.style.boxShadow = "none";
    quickMenu?.toggle();
  }

  // glyph 可能不存在（L2 站点默认入口在原生列）：此时只发请求，不画按钮状态
  function openDetailedSettings(tab = ""): Promise<void> {
    const target = button;
    if (disposed || target?.dataset.state === "opening") return Promise.resolve();
    if (target) {
      target.dataset.state = "opening";
      target.setAttribute("aria-busy", "true");
      target.style.background = "rgba(255,255,255,.14)";
      target.style.boxShadow = "none";
    }
    return requestSettings(tab).then(() => {
      if (disposed || !target) return;
      target.dataset.state = "ready";
      target.removeAttribute("aria-busy");
      refreshLabels();
      target.style.background = "transparent";
      target.style.boxShadow = "none";
    }).catch(() => {
      if (disposed) return;
      if (target) {
        target.dataset.state = "error";
        target.removeAttribute("aria-busy");
        refreshLabels();
        target.style.background = "rgba(204,54,64,.62)";
        target.style.boxShadow = "inset 0 0 0 2px #ff7b83";
      }
      throw new Error("settings_unavailable");
    });
  }

  function onFocus(): void {
    const target = requireButton();
    let keyboardFocus = true;
    try { keyboardFocus = target.matches(":focus-visible"); } catch { /* detached button: assume keyboard focus */ }
    target.style.outline = keyboardFocus ? "2px solid #7db0ff" : "none";
    target.style.outlineOffset = "-3px";
    focused = true;
    syncEmphasis();
  }

  function syncEmphasis(): void {
    if (button) {
      button.style.opacity = hovered || focused ? "1" : REST_OPACITY;
    }
  }

  function prefersReducedMotion(): boolean {
    try { return pageWindow.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true; }
    catch { return false; }
  }

  function onBlur(): void {
    const target = requireButton();
    target.style.outline = "none";
    target.style.outlineOffset = "0";
    focused = false;
    syncEmphasis();
  }

  function stopPlayerEvent(event: Event): void { event.stopPropagation(); }

  function isolateKeyboardEvent(event: KeyboardEvent): void {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  }

  // 分组 id 是小写短标识（subtitles/appearance/ai/data/about）；形状不合法一律不带，由后台再按白名单校验。
  function requestSettings(tab = ""): Promise<SettingsResponse> {
    const group = typeof tab === "string" && GROUP_ID.test(tab) ? tab : undefined;
    return Promise.resolve(openSettings(group)).then((response) => {
      const payload = typeof response === "object" && response !== null ? response as SettingsResponse : null;
      if (payload?.ok !== true) throw new Error(payload?.errorCode ?? "settings_unavailable");
      return payload;
    });
  }

  function removeSlot(): void {
    if (!slot) return;
    const restoreFocus = Boolean(controlsBehavior.pinBeforeAnchor) && pageDocument.activeElement === button;
    removeFromParent(slot);
    if (restoreFocus && mountedBefore?.isConnected) {
      const target = mountedBefore.querySelector("button") ?? (mountedBefore as HTMLElement);
      target.focus({ preventScroll: true });
    }
    mountedHost = null;
    mountedBefore = null;
  }

  // 幂等且粘性：原生列无法注入时由 content 调用，随后 refresh 即挂上 glyph
  function enableGlyphFallback(): void {
    if (disposed || glyphFallback) return;
    glyphFallback = true;
    refresh();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    disposeControls?.();
    disposeControls = null;
    quickMenu?.dispose();
    quickMenu = null;
    removeSlot();
    button = null;
    glyph = null;
    slot = null;
    if (instances.get(pageDocument) === controller) instances.delete(pageDocument);
  }

  // 菜单独立于 glyph 创建：getButton 只在 glyph 挂载时有值（aria-expanded、焦点归还），
  // getAnchor 是弹出几何锚点——有 glyph 用 glyph，否则用 adapter 的原生控件锚点
  quickMenu = createPlayerQuickMenu({
    adapter, pageWindow, pageDocument, getState, onAction,
    getButton: () => (button?.isConnected ? button : null),
    getAnchor: () => (button?.isConnected ? button : adapter.controls.getAnchor()),
    onOpenSettings: openDetailedSettings,
    onCoachTargets: onPanelCoach,
    onOpenChange: onMenuOpenChange,
    getUnreadNoticeKey
  });

  const controller: PlayerSettingsButton = Object.freeze({
    focus: () => {
      if (!button?.isConnected) return false;
      button.focus({ preventScroll: true });
      return true;
    },
    refresh,
    // 菜单状态变化（原生列注入/失效）经 update 驱动 glyph 显隐，再刷新已开面板
    update: () => { refresh(); quickMenu?.update(); },
    openMenu: (focus?: "second") => quickMenu?.open(focus) === true,
    enableGlyphFallback,
    dispose
  });
  instances.set(pageDocument, controller);
  // 局部观察控制栏：根重建、按钮插入/移除只由 adapter 报告，不观察整棵文档树
  disposeControls = adapter.controls.observe(() => refresh());
  refresh();
  return controller;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function removeFromParent(element: Element | null): void {
  if (element?.parentElement) element.parentElement.removeChild(element);
}

export { createPlayerSettingsButton };
