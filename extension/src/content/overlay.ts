
import { applyCenterPositions, readCenterY, writeCenterPositions } from "./overlayLayout";
import { SUBTITLE_LINE_GAP, type PlayerAppearance, type SubtitleCenters } from "../subtitleGeometry";
import type { AppearanceEditValue } from "../appearanceEdit";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import type { GeometryFrame, RuntimeSettings, CueRequestRef } from "./types";
import type { SubtitleRect } from "../../../ui/src/contracts/playerMenu";
import { hitTestSubtitleLines, type ContextHit, type ContextHitLine } from "../../../ui/src/player-menu/contextMenuModel";
import {
  applyPlayerAppearanceScale, applyRoleSettings, buildOverlayTemplate, ensureMounted, isLineElement,
  readClientRect, requireElement, type OverlayHost, type SubtitleLine,
} from "./overlayTemplate";
import { cancelPlaceholderWait, createRoleState, cueText, hidePlaceholder, renderLines, syncRole } from "./overlayLines";
import { createOverlayFocusController, stepRovingIndex } from "./overlayFocus";
import { createOverlayEditController, formatEditReadout, keyboardEditValue, type EditGrip } from "./overlayEdit";

/**
 * 字幕角色：样式变量、CenterY 与占位动画都按这两行分别计算。
 * aiSource 只是设置里的来源三联前缀（换轨/菜单用），overlay 不渲染该行，故不进入本类型。
 */
export type SubtitleRole = "primary" | "secondary";

/** 一行字幕的输入：纯文本或带 ruby 注音候选的 cue（annotations 来自外部解析，按 unknown 收窄）。 */
export type SubtitleCueInput = string | { text?: string; annotations?: unknown; request?: CueRequestRef };

/** 一帧渲染输入；缺省字段与旧调用 render() 等价。 */
export interface SubtitleView {
  primaryCues?: SubtitleCueInput[];
  secondaryCues?: SubtitleCueInput[];
  pending?: Partial<Record<SubtitleRole, boolean>>;
}

/** overlay → content：键盘在焦点行请求既有右键菜单；坐标取该行盒中心。 */
export interface SubtitleContextIntent {
  role: SubtitleRole;
  request?: CueRequestRef;
  clientX: number;
  clientY: number;
}

/**
 * 调整模式的本地化可访问名与读数模板；文案由 content 注入，overlay 不持有翻译。
 * 读数模板用 {{p1}} 占位，由 overlay 在拖动时替换成当前值。
 */
export interface SubtitleEditLabels {
  done: string;
  move: string;
  size: string;
  width: string;
  band: string;
  positionReadout: string;
  sizeReadout: string;
  widthReadout: string;
  rolePrimary?: string;
  roleSecondary?: string;
  more?: string;
  escHint?: string;
}

/** content 进入调整模式时给 overlay 的唯一输入。 */
export interface SubtitleEditMode {
  role: SubtitleRole;
  labels: SubtitleEditLabels;
}

/** content 注入的字幕行菜单触发器可访问名；只描述行的用途，不含字幕正文。 */
export interface SubtitleLineLabels {
  primary: string;
  secondary: string;
}

/** overlay → content：选择行、拖动草稿、松手提交、取消与完成胶囊，以及悬停按钮请求进入调整。 */
export type SubtitleEditIntent =
  | { type: "enter"; role: SubtitleRole }
  | { type: "select"; role: SubtitleRole }
  | { type: "preview"; edit: AppearanceEditValue }
  | { type: "commit"; edit: AppearanceEditValue }
  | { type: "openSettings" }
  | { type: "cancel" }
  | { type: "exit" };

export interface SubtitleOverlayOptions {
  installFullscreenManagement?: (host: HTMLElement) => void;
  getMountTarget?: () => Element | null;
  getMountFrame?: (target: Element) => GeometryFrame | null;
  coordinateSpace?: "viewport" | "player";
  onSubtitleLayout?: () => void;
  /** 挂载中的真实正文显隐发生变化时通知播放视图。 */
  onCueVisibilityChange?: (visible: boolean) => void;
}

export interface SubtitleOverlay {
  applySettings(settings: RuntimeSettings): void;
  render(view?: SubtitleView): void;
  refreshLayout(): void;
  /** 设置右侧遮挡内缩（如右侧设置抽屉宽度），保证字幕与编辑舞台落在未遮挡区。 */
  setRightInset?(px: number): void;
  getSubtitleRects(): SubtitleRect[];
  /** 右键命中：只返回正在显示且正文非空的行；调整模式与行外一律 null。text 为 cue 原始正文。 */
  getContextTarget(clientX: number, clientY: number): ContextHit | null;
  /** 当前两行正文（多个 cue 按显示顺序换行连接）；ruby 读音不在其中。 */
  getContextTexts(): { primary: string; secondary: string };
  /**
   * 悬停入口：在有可见文本的行右上角外显示外观按钮；调整模式、空行或无几何时返回 false 并保持隐藏。
   * 重复调用只更新位置与文案，不重建 DOM。
   */
  showEditAffordance(role: SubtitleRole, label?: string): boolean;
  hideEditAffordance(): void;
  /** 指针位于当前显示字幕行与外观按钮之间的过渡走廊内时返回 true，避免移向按钮途中提前隐藏。 */
  isEditAffordanceCorridor?(clientX: number, clientY: number): boolean;
  /** 指针移到外观按钮上时，closed shadow 会把事件目标重定向到 host；content 用它判定「仍在按钮上」。 */
  isEditAffordanceTarget(target: EventTarget | null): boolean;
  mount(): void;
  /** 进入 / 退出原地调整；null 立即关闭两行的指针事件与全部手柄。 */
  setEditMode(mode: SubtitleEditMode | null): void;
  /** 选中行切换：只改手柄与宽度带归属，不写草稿。 */
  setEditRole(role: SubtitleRole): void;
  /** 丢弃本地草稿并回到最近一次 applySettings 的持久值（写入失败回滚）。 */
  clearEditDraft(): void;
  setEditIntentHandler(handler: ((intent: SubtitleEditIntent) => void) | null): void;
  /** 键盘在焦点字幕行打开既有右键菜单；handler 为 null 时忽略。 */
  setContextMenuHandler(handler: ((intent: SubtitleContextIntent) => void) | null): void;
  /** 焦点行的菜单触发器可访问名（按界面语言注入）；非焦点行不保留任何菜单语义。 */
  setLineLabels(labels: SubtitleLineLabels): void;
  /** 菜单关闭后把焦点还给当时的字幕行；行已消失时回到当前可见首行。 */
  restoreContextFocus(): void;
  /** 终态卸载：取消占位计时、清空两行与提示条，并把字幕 host 从页面移除。 */
  unmount(): void;
}

export { stepRovingIndex, keyboardEditValue, formatEditReadout };

function createSubtitleOverlay({
  installFullscreenManagement,
  getMountTarget,
  getMountFrame,
  coordinateSpace = "viewport",
  onSubtitleLayout,
  onCueVisibilityChange,
}: SubtitleOverlayOptions = {}): SubtitleOverlay {
  const playerBound = coordinateSpace === "player" && typeof getMountTarget === "function" &&
    typeof getMountFrame === "function";
  const positionUnit = playerBound ? "%" : "vh";
  const widthUnit = playerBound ? "%" : "vw";
  // 终态卸载后迟到的渲染 / 布局信号不得把 host 重新挂回页面。
  let unmounted = false;
  const host = document.createElement("div") as OverlayHost;
  host.id = "bilayer-host";
  // 最后一条 cue 消失时的程序化焦点落点：-1 不进入 Tab 顺序，也绝不成为停靠点。
  host.tabIndex = -1;
  host.dataset.coordinateSpace = playerBound ? "player" : "viewport";
  Object.assign(host.style, {
    position: playerBound ? "absolute" : "fixed",
    inset: playerBound ? "auto" : "0",
    // 字幕保持高层，播放器内交互菜单使用更高的 sibling 层以免无指针字幕遮控件。
    zIndex: "2147483646",
    pointerEvents: "none",
    contain: "layout style paint"
  });
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = buildOverlayTemplate();

  const primaryContainer = requireElement(root.querySelector('[data-role="primary"]'));
  const secondaryContainer = requireElement(root.querySelector('[data-role="secondary"]'));
  const primaryState = createRoleState(primaryContainer);
  const secondaryState = createRoleState(secondaryContainer);
  const roleTexts: Record<SubtitleRole, string[]> = { primary: [], secondary: [] };
  let lastView: SubtitleView = {};
  let editSampleRole: SubtitleRole | null = null;
  let editSampleText = "";
  let playerAppearance: PlayerAppearance | null = null;
  let lineGap = SUBTITLE_LINE_GAP;
  const centers: SubtitleCenters = { primary: DEFAULT_SETTINGS.primaryCenterY, secondary: DEFAULT_SETTINGS.secondaryCenterY };
  const centerContainers: Record<SubtitleRole, HTMLElement> = {
    primary: primaryContainer,
    secondary: secondaryContainer
  };
  const editLayer = requireElement(root.querySelector(".edit-layer"));
  const editBand = requireElement(root.querySelector(".edit-band"));
  const editReadout = requireElement(root.querySelector(".edit-readout"));
  const editMeta = (root.querySelector(".edit-meta") as HTMLElement | null) ?? undefined;
  const editDone = requireElement(root.querySelector(".edit-done"));
  const editAffordance = requireElement(root.querySelector(".edit-affordance"));
  const editHud = (root.querySelector(".edit-hud") as HTMLElement | null) ?? undefined;
  const editHudRolePrimary = (root.querySelector('[data-hud="role-primary"]') as HTMLElement | null) ?? undefined;
  const editHudRoleSecondary = (root.querySelector('[data-hud="role-secondary"]') as HTMLElement | null) ?? undefined;
  const editHudSizeStepper = (root.querySelector('[data-hud="size-stepper"]') as HTMLElement | null) ?? undefined;
  const editHudSizeDec = (root.querySelector('[data-hud="size-dec"]') as HTMLElement | null) ?? undefined;
  const editHudSizeInc = (root.querySelector('[data-hud="size-inc"]') as HTMLElement | null) ?? undefined;
  const editHudSizeValue = (root.querySelector('[data-hud="size-value"]') as HTMLElement | null) ?? undefined;
  const editHudWidthValue = (root.querySelector('[data-hud="width-value"]') as HTMLElement | null) ?? undefined;
  const editHudMore = (root.querySelector('[data-hud="more"]') as HTMLElement | null) ?? undefined;
  const editGrips: Record<EditGrip, HTMLElement> = {
    "size-top": requireElement(root.querySelector('[data-grip="size-top"]')),
    "size-bottom": requireElement(root.querySelector('[data-grip="size-bottom"]')),
    "width-left": requireElement(root.querySelector('[data-grip="width-left"]')),
    "width-right": requireElement(root.querySelector('[data-grip="width-right"]'))
  };
  let appliedSettings: RuntimeSettings | null = null;
  let lastFrame: GeometryFrame | null = null;
  let requestedRightInset = 0;
  let rightInset = 0;
  // 播放器几何只在显式失效（挂载 / 全屏 / 尺寸观察 / 设置或草稿）后测量；同帧重绘不重复读布局。
  let layoutDirty = true;
  let lastLayoutTarget: Element | null = null;
  let hasCueText = false;
  let cueVisible = false;

  function syncCueVisibility(): void {
    const visible = !unmounted && hasCueText && host.isConnected && (!getMountFrame || lastFrame !== null);
    if (cueVisible === visible) return;
    cueVisible = visible;
    onCueVisibilityChange?.(visible);
  }

  /** 挂载目标身份是廉价信号：换播放器 / 全屏根变化时强制重测，而不是每帧读回几何。 */
  function resolveLayoutTarget(): Element | null {
    if (typeof getMountTarget !== "function") return null;
    try {
      return getMountTarget() ?? null;
    } catch {
      return null;
    }
  }

  function syncRightInset(): boolean {
    const totalWidth = playerBound
      ? (lastFrame?.width ?? 0)
      : (typeof window !== "undefined" ? Number(window.innerWidth) || 0 : 0);
    // 保证左侧舞台至少留出 240px 字幕可读区，抽屉占满窄屏时不把宽度压成负值。
    const clamped = requestedRightInset > 0 && totalWidth > 0
      ? Math.min(requestedRightInset, Math.max(0, totalWidth - 240))
      : requestedRightInset;
    if (clamped === rightInset) return false;
    rightInset = clamped;
    if (rightInset > 0) {
      host.dataset.drawerInset = "true";
      host.style.setProperty("--bilayer-drawer-inset", `${rightInset}px`);
    } else {
      delete host.dataset.drawerInset;
      host.style.removeProperty?.("--bilayer-drawer-inset");
    }
    return true;
  }

  /** 单行显示时自动下沉到较靠下的行中心，避免关闭第二字幕后第一字幕悬偏高；等待占位、编辑模式与双行时保留真实配置值。 */
  function effectiveCenters(): SubtitleCenters {
    if (edit.isEditing()) return centers;
    const primaryVisible = primaryContainer.hidden !== true;
    const secondaryVisible = secondaryContainer.hidden !== true;
    if (primaryVisible && !secondaryVisible && !lastView.pending?.secondary && centers.primary < centers.secondary) {
      return { primary: centers.secondary, secondary: centers.secondary };
    }
    if (!primaryVisible && secondaryVisible && !lastView.pending?.primary && centers.secondary < centers.primary) {
      return { primary: centers.primary, secondary: centers.primary };
    }
    return centers;
  }

  function layout(): void {
    layoutDirty = false;
    lastLayoutTarget = resolveLayoutTarget();
    const frame = ensureMounted(host, getMountTarget, getMountFrame, playerBound);
    lastFrame = frame;
    syncRightInset();
    if (playerBound && frame && playerAppearance) lineGap = applyPlayerAppearanceScale(host, frame, playerAppearance);
    applyCenterPositions(host, effectiveCenters(), centerContainers, lineGap);
    edit.positionEditDecorations();
    edit.positionEditAffordance();
  }

  function refreshLayout(): void {
    if (unmounted) return;
    layout();
    syncCueVisibility();
  }

  /** 持久设置或本地草稿的唯一应用点；字号封顶仍由 applyPlayerAppearanceScale 统一计算。 */
  function applyEffectiveSettings(): void {
    const settings = edit.effectiveSettings();
    if (!settings) return;
    centers.primary = readCenterY(settings.primaryCenterY, DEFAULT_SETTINGS.primaryCenterY);
    centers.secondary = readCenterY(settings.secondaryCenterY, DEFAULT_SETTINGS.secondaryCenterY);
    writeCenterPositions(host, centers, positionUnit);
    applyRoleSettings(host, "primary", settings, widthUnit);
    applyRoleSettings(host, "secondary", settings, widthUnit);
    playerAppearance = {
      primaryFontSize: settings.primaryFontSize,
      secondaryFontSize: settings.secondaryFontSize,
      primaryStrokeWidth: settings.primaryStrokeWidth,
      secondaryStrokeWidth: settings.secondaryStrokeWidth
    };
    if (host.parentNode) refreshLayout();
    else {
      edit.positionEditDecorations();
      edit.positionEditAffordance();
    }
  }

  const edit = createOverlayEditController({
    host,
    primaryContainer,
    secondaryContainer,
    elements: {
      layer: editLayer,
      band: editBand,
      readout: editReadout,
      meta: editMeta,
      done: editDone,
      affordance: editAffordance,
      hud: editHud,
      rolePrimary: editHudRolePrimary,
      roleSecondary: editHudRoleSecondary,
      sizeStepper: editHudSizeStepper,
      sizeDec: editHudSizeDec,
      sizeInc: editHudSizeInc,
      sizeValue: editHudSizeValue,
      widthValue: editHudWidthValue,
      more: editHudMore,
      grips: editGrips,
    },
    playerBound,
    centers,
    roleTexts,
    isUnmounted: () => unmounted,
    getLastFrame: () => lastFrame,
    getRightInset: () => rightInset,
    getLineGap: () => lineGap,
    getAppliedSettings: () => appliedSettings,
    applyEffectiveSettings,
    focus: {
      shadowFocused: () => focus.shadowFocused(),
      syncRovingTabindex: (hadFocus) => focus.syncRovingTabindex(hadFocus),
      restoreAfterEditExit: () => focus.restoreAfterEditExit(),
    },
  });

  const focus = createOverlayFocusController({
    host,
    primaryContainer,
    secondaryContainer,
    isUnmounted: () => unmounted,
    isEditing: () => edit.isEditing(),
    getEditRole: () => edit.getEditRole(),
    onLineEditKeyDown: (event, line) => edit.onLineEditKeyDown(event, line),
  });

  edit.bind();
  focus.bind();

  function render(view: SubtitleView = {}): void {
    if (unmounted) return;
    lastView = view;
    const { primaryCues = [], secondaryCues = [], pending } = view;
    const hadFocus = focus.hasShadowFocus();
    roleTexts.primary = primaryCues.map(cueText);
    roleTexts.secondary = secondaryCues.map(cueText);
    const primaryHasText = roleTexts.primary.some((text) => text.trim());
    const secondaryHasText = roleTexts.secondary.some((text) => text.trim());
    const primaryRenderCues = editSampleRole === "primary" && !primaryHasText ? [editSampleText] : primaryCues;
    const secondaryRenderCues = editSampleRole === "secondary" && !secondaryHasText ? [editSampleText] : secondaryCues;
    const mountTarget = resolveLayoutTarget();
    if (mountTarget !== lastLayoutTarget || (!host.parentNode && (lastFrame || !getMountFrame))) layoutDirty = true;
    if (layoutDirty) layout();
    const primaryChanged = syncRole(primaryState, primaryRenderCues, pending?.primary, refreshLayout);
    const secondaryChanged = syncRole(secondaryState, secondaryRenderCues, pending?.secondary, refreshLayout);
    // 正文或占位变化才重算中心定位；几何未变时不触发 clientHeight / offsetHeight 读取。
    if (primaryChanged || secondaryChanged) {
      applyCenterPositions(host, effectiveCenters(), centerContainers, lineGap);
      onSubtitleLayout?.();
    }
    edit.positionEditDecorations();
    edit.positionEditAffordance();
    focus.syncRovingTabindex(hadFocus);
    hasCueText = primaryHasText || secondaryHasText;
    syncCueVisibility();
  }

  return {
    applySettings(settings: RuntimeSettings) {
      appliedSettings = settings;
      edit.resetDraft();
      applyEffectiveSettings();
      edit.syncGripAria();
    },

    render,

    setEditMode(mode: SubtitleEditMode | null) {
      editSampleRole = mode?.role ?? null;
      editSampleText = mode?.labels.move ?? "";
      render(lastView);
      edit.setEditMode(mode);
      applyCenterPositions(host, effectiveCenters(), centerContainers, lineGap);
      edit.positionEditDecorations();
      edit.positionEditAffordance();
    },

    setEditRole(role: SubtitleRole) {
      editSampleRole = role;
      edit.setEditRole(role);
      render(lastView);
    },


    clearEditDraft() {
      edit.clearEditDraft();
    },

    setEditIntentHandler(handler: ((intent: SubtitleEditIntent) => void) | null) {
      edit.setEditIntentHandler(handler);
    },

    setContextMenuHandler(handler: ((intent: SubtitleContextIntent) => void) | null) {
      focus.setContextMenuHandler(handler);
    },

    setLineLabels(labels: SubtitleLineLabels) {
      focus.setLineLabels(labels);
    },

    restoreContextFocus() {
      focus.restoreContextFocus();
    },

    refreshLayout,

    setRightInset(px: number) {
      if (unmounted) return;
      requestedRightInset = Number.isFinite(px) && px > 0 ? Math.round(px) : 0;
      if (!syncRightInset()) return;
      applyCenterPositions(host, effectiveCenters(), centerContainers, lineGap);
      edit.positionEditDecorations();
      edit.positionEditAffordance();
      onSubtitleLayout?.();
    },

    // 只读：当前可见字幕行在 viewport 坐标下的矩形；隐藏行（hidden 或无盒）不返回，供播放器面板避让。
    getSubtitleRects() {
      const rects: SubtitleRect[] = [];
      for (const container of [primaryContainer, secondaryContainer]) {
        if (container.hidden === true) continue;
        const rect = container.getBoundingClientRect?.();
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
        rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height });
      }
      return rects;
    },

    getContextTarget(clientX, clientY) {
      if (unmounted || edit.isEditing()) return null;
      const lines: ContextHitLine[] = [];
      for (const [role, state] of [["primary", primaryState], ["secondary", secondaryState]] as const) {
        if (state.container.hidden === true) continue;
        for (let index = 0; index < state.container.children.length; index++) {
          const child = state.container.children[index] as SubtitleLine | undefined;
          if (!child || !isLineElement(child) || !child.__cueText) continue;
          const rect = readClientRect(child);
          if (!rect) continue;
          lines.push({ role, text: child.__cueText, rect, request: child.__cueRequest });
        }
      }
      return hitTestSubtitleLines(clientX, clientY, lines);
    },

    getContextTexts() {
      return {
        primary: roleTexts.primary.filter((text) => text.trim().length > 0).join("\n"),
        secondary: roleTexts.secondary.filter((text) => text.trim().length > 0).join("\n"),
      };
    },

    showEditAffordance(role, label) {
      return edit.showEditAffordance(role, label);
    },

    hideEditAffordance() {
      edit.hideEditAffordance();
    },

    isEditAffordanceCorridor(clientX, clientY) {
      return edit.isEditAffordanceCorridor(clientX, clientY);
    },

    isEditAffordanceTarget(target) {
      return target === host;
    },

    mount() {
      if (unmounted) return;
      refreshLayout();
      if (host.__fullscreenInstalled) return;
      if (typeof installFullscreenManagement === "function") installFullscreenManagement(host);
    },

    // 终态卸载：页面已无人能再驱动这一层，占位计时、两行正文、提示条与 host 一并撤掉，之后不再挂回。
    unmount() {
      if (unmounted) return;
      unmounted = true;
      edit.unmount();
      focus.reset();
      for (const state of [primaryState, secondaryState]) {
        cancelPlaceholderWait(state);
        hidePlaceholder(state);
        renderLines(state.container, []);
      }
      host.parentNode?.removeChild(host);
      syncCueVisibility();
    }
  };
}

export { createSubtitleOverlay };
