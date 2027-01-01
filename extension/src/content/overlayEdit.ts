// [INPUT]: 依赖 subtitleGeometry、appearanceEdit、overlayTemplate、overlayEditAria、overlayEditReadout 与 overlayEditHud。
// [OUTPUT]: 导出 createOverlayEditController，并转出 formatEditReadout、keyboardEditValue 与 EditGrip。
// [POS]: content/ 字幕原地编辑主控制器，协调行拖动、最大宽度手柄、键盘微调与点击空白退出。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { minCenterGapPercent, playerAppearance, type SubtitleCenters } from "../subtitleGeometry";
import {
  EDIT_RANGES, POSITION_MIN_GAP, appearanceEditKey, constrainCenter,
  widthFromEdge, type AppearanceEditValue,
} from "../appearanceEdit";
import type { GeometryFrame, RuntimeSettings } from "./types";
import { readClientRect, setElementBox, unionLineRects, type SubtitleLine } from "./overlayTemplate";
import type { OverlayFocusController } from "./overlayFocus";
import type { SubtitleEditIntent, SubtitleEditMode, SubtitleRole } from "./overlayTypes";
import { createOverlayEditHud, type OverlayEditHudElements } from "./overlayEditHud";
import {
  formatEditReadout,
  gripDirection,
  keyboardEditValue,
  readSetting,
  syncEditGripAria,
  type EditGrip,
} from "./overlayEditAria";
import { createOverlayEditReadout } from "./overlayEditReadout";

export { formatEditReadout, keyboardEditValue, type EditGrip };

/** 一次指针手势拥有唯一手势身份；last 为 null 表示本次没有产生可提交的草稿。 */
type EditDrag =
  | { kind: "position"; role: SubtitleRole; pointerId: number; grabOffsetPx: number; minGapPercent: number; last: number | null }
  | { kind: "width"; role: SubtitleRole; pointerId: number; edge: "left" | "right"; startClientX: number; startWidth: number; last: number | null };

export interface OverlayEditElements extends OverlayEditHudElements {
  layer: HTMLElement;
  band: HTMLElement;
  readout: HTMLElement;
  grips: Record<EditGrip, HTMLElement>;
}

export interface OverlayEditDeps {
  host: HTMLElement;
  primaryContainer: HTMLElement;
  secondaryContainer: HTMLElement;
  elements: OverlayEditElements;
  playerBound: boolean;
  centers: SubtitleCenters;
  roleTexts: Record<SubtitleRole, string[]>;
  isUnmounted: () => boolean;
  getLastFrame: () => GeometryFrame | null;
  getRightInset?: () => number;
  getLineGap: () => number;
  getAppliedSettings: () => RuntimeSettings | null;
  applyEffectiveSettings: () => void;
  focus: Pick<OverlayFocusController, "shadowFocused" | "syncRovingTabindex" | "restoreAfterEditExit">;
}

export interface OverlayEditController {
  bind(): void;
  isEditing(): boolean;
  getEditRole(): SubtitleRole;
  effectiveSettings(): RuntimeSettings | null;
  resetDraft(): void;
  syncGripAria(): void;
  positionEditDecorations(): void;
  positionEditAffordance(): void;
  onLineEditKeyDown(event: KeyboardEvent, line: SubtitleLine): void;
  setEditMode(mode: SubtitleEditMode | null): void;
  setEditRole(role: SubtitleRole): void;
  clearEditDraft(): void;
  setEditIntentHandler(handler: ((intent: SubtitleEditIntent) => void) | null): void;
  showEditAffordance(role: SubtitleRole, label?: string): boolean;
  hideEditAffordance(): void;
  isEditAffordanceCorridor(clientX: number, clientY: number): boolean;
  unmount(): void;
}

const WIDTH_GRIP_KINDS: readonly EditGrip[] = ["width-left", "width-right"];
const KEYBOARD_READOUT_MS = 1000;
/** 边手柄低存在感细药丸尺寸：8×30px。 */
const WIDTH_GRIP_WIDTH = 8;
const WIDTH_GRIP_HEIGHT = 30;
/** 边框上下余量，保证拖动到上下边界时不裁切描边与光晕。 */
const HANDLE_EDGE_CLEARANCE_PX = 12;

function releasePointer(element: HTMLElement, pointerId: number): void {
  if (typeof element.hasPointerCapture === "function" && !element.hasPointerCapture(pointerId)) return;
  element.releasePointerCapture?.(pointerId);
}

export function createOverlayEditController(deps: OverlayEditDeps): OverlayEditController {
  const { host, primaryContainer, secondaryContainer, playerBound, centers, roleTexts, focus } = deps;
  const { layer: editLayer, band: editBand, readout: editReadout, grips: editGrips } = deps.elements;
  const containers: Record<SubtitleRole, HTMLElement> = { primary: primaryContainer, secondary: secondaryContainer };

  let editMode: SubtitleEditMode | null = null;
  let editRole: SubtitleRole = "primary";
  let editDraft: AppearanceEditValue | null = null;
  let editIntentHandler: ((intent: SubtitleEditIntent) => void) | null = null;
  let editDrag: EditDrag | null = null;
  let resizeBound = false;
  let outsideBound = false;

  function effectiveSettings(): RuntimeSettings | null {
    const appliedSettings = deps.getAppliedSettings();
    if (!appliedSettings) return null;
    if (!editDraft) return appliedSettings;
    return { ...appliedSettings, [appearanceEditKey(editDraft.role, editDraft.field)]: editDraft.value };
  }

  /** player 空间优先取 host 实时视口盒，避免页面滚动后沿用旧 lastFrame 产生漂移；无盒时退回 lastFrame。 */
  function editOrigin(): { left: number; top: number } {
    if (!playerBound) return { left: 0, top: 0 };
    const hostRect = readClientRect(host);
    if (hostRect) return { left: hostRect.left, top: hostRect.top };
    const lastFrame = deps.getLastFrame();
    return lastFrame ? { left: lastFrame.left, top: lastFrame.top } : { left: 0, top: 0 };
  }

  function editArea(): { top: number; height: number; width: number } | null {
    const inset = Math.max(0, deps.getRightInset?.() ?? 0);
    if (playerBound) {
      const hostRect = readClientRect(host);
      const frame = hostRect ?? deps.getLastFrame();
      if (!frame || !(frame.height > 0) || !(frame.width > 0)) return null;
      return { top: frame.top, height: frame.height, width: Math.max(1, frame.width - inset) };
    }
    const view = typeof window !== "undefined" ? window as Window & { innerWidth?: number; innerHeight?: number } : null;
    const rawWidth = Number(view?.innerWidth) || 0;
    const height = Number(view?.innerHeight) || 0;
    return height > 0 && rawWidth > 0 ? { top: 0, height, width: Math.max(1, rawWidth - inset) } : null;
  }

  function setWidthDragging(active: boolean): void {
    if (active) host.dataset.widthDragging = "true";
    else delete host.dataset.widthDragging;
  }

  function effectiveFontSize(role: SubtitleRole, value: number): number {
    if (!playerBound) return value;
    const area = editArea();
    const settings = effectiveSettings();
    if (!area || !settings) return value;
    const appearance = playerAppearance(area, {
      primaryFontSize: role === "primary" ? value : settings.primaryFontSize,
      secondaryFontSize: role === "secondary" ? value : settings.secondaryFontSize,
      primaryStrokeWidth: settings.primaryStrokeWidth,
      secondaryStrokeWidth: settings.secondaryStrokeWidth,
    });
    const size = role === "primary" ? appearance.primaryFontSize : appearance.secondaryFontSize;
    return Number.parseFloat(size);
  }

  const readout = createOverlayEditReadout({
    element: editReadout,
    getEditMode: () => editMode,
    effectiveFontSize,
  });

  const hud = createOverlayEditHud({
    containers,
    elements: deps.elements,
    roleTexts,
    isUnmounted: deps.isUnmounted,
    getEditMode: () => editMode,
    getEditRole: () => editRole,
    getSettings: effectiveSettings,
    effectiveFontSize,
    editOrigin,
    editArea,
    onSelectRole: (role) => {
      if (role === editRole) return;
      editRole = role;
      applyEditModeDom();
      positionEditDecorations();
      editIntentHandler?.({ type: "select", role });
    },
    onPreviewFontSize: (role, value) => {
      previewEdit({ role, field: "FontSize", value }, KEYBOARD_READOUT_MS);
    },
    onCommitFontSize: (role, value) => {
      editIntentHandler?.({ type: "commit", edit: { role, field: "FontSize", value } });
    },
    onEmit: (intent) => { editIntentHandler?.(intent); },
  });

  /** 读数带与 slider 语义共用同一模板，仅暴露当前启用的宽度手柄与选中行。 */
  function syncGripAria(): void {
    syncEditGripAria({
      editMode,
      editRole,
      settings: effectiveSettings(),
      grips: editGrips,
      containers,
    });
    hud.syncHud();
  }

  /** 两行实际文字盒高 + 当前缩放后的行距，换算成画面高度百分比；量不到时退回兜底。 */
  function editMinGapPercent(areaHeight: number): number {
    const upper = unionLineRects(primaryContainer);
    const lower = unionLineRects(secondaryContainer);
    if (!upper || !lower) return POSITION_MIN_GAP;
    return minCenterGapPercent({ primary: upper.height, secondary: lower.height }, areaHeight, deps.getLineGap());
  }

  /** 按实测盒高 + 余量收紧上下边界，确保字幕边框不裁出视口。 */
  function constrainCenterInArea(
    rawPercent: number,
    role: SubtitleRole,
    areaHeight: number,
    minGapPercent: number,
  ): number {
    const base = constrainCenter(
      rawPercent,
      role,
      { primaryCenterY: centers.primary, secondaryCenterY: centers.secondary },
      minGapPercent,
    );
    const box = unionLineRects(containers[role]) ?? readClientRect(containers[role]);
    if (!box || !(areaHeight > 0)) return base;
    const halfExtentPercent = ((box.height / 2 + HANDLE_EDGE_CLEARANCE_PX) / areaHeight) * 100;
    const minCenter = Math.ceil(halfExtentPercent);
    const maxCenter = Math.floor(100 - halfExtentPercent);
    if (maxCenter < minCenter) return base;
    const clamped = Math.min(maxCenter, Math.max(minCenter, base));
    return clamped === base
      ? base
      : constrainCenter(
          clamped,
          role,
          { primaryCenterY: centers.primary, secondaryCenterY: centers.secondary },
          minGapPercent,
        );
  }

  /** 调整模式内方向键移动选中行 CenterY；Tab 切换第一/第二字幕。 */
  function onLineEditKeyDown(event: KeyboardEvent, line: SubtitleLine): void {
    if (!editMode || deps.isUnmounted() || event.defaultPrevented || event.isComposing) return;
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      const role: SubtitleRole = line.parentElement === primaryContainer ? "primary"
        : line.parentElement === secondaryContainer ? "secondary" : editRole;
      const nextRole: SubtitleRole = role === "primary" ? "secondary" : "primary";
      if (nextRole !== editRole) {
        editRole = nextRole;
        applyEditModeDom();
        positionEditDecorations();
        editIntentHandler?.({ type: "select", role: nextRole });
        focus.syncRovingTabindex(true);
      }
      return;
    }
    const direction: -1 | 1 | 0 = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!direction) return;
    const role: SubtitleRole = line.parentElement === primaryContainer ? "primary"
      : line.parentElement === secondaryContainer ? "secondary" : editRole;
    if (role !== editRole) {
      editRole = role;
      applyEditModeDom();
      positionEditDecorations();
      editIntentHandler?.({ type: "select", role });
    }
    const settings = effectiveSettings();
    const area = editArea();
    if (!settings || !area) return;
    const current = readSetting(settings, editRole, "CenterY");
    const minGapPercent = editMinGapPercent(area.height);
    const value = constrainCenterInArea(
      keyboardEditValue("CenterY", current, direction, event.shiftKey),
      editRole, area.height, minGapPercent,
    );
    event.preventDefault();
    event.stopPropagation();
    if (value === current) {
      if (readout.isVisible()) readout.show({ role: editRole, field: "CenterY", value, minGapPercent }, KEYBOARD_READOUT_MS);
      return;
    }
    const edit: AppearanceEditValue = { role: editRole, field: "CenterY", value, minGapPercent };
    previewEdit(edit, KEYBOARD_READOUT_MS);
    editIntentHandler?.({ type: "commit", edit });
  }

  function onGripKeyDown(event: KeyboardEvent, kind: EditGrip): void {
    if (!editMode || deps.isUnmounted() || event.defaultPrevented || event.isComposing) return;
    const direction = gripDirection(kind, event.key);
    if (!direction) return;
    const settings = effectiveSettings();
    if (!settings) return;
    const current = readSetting(settings, editRole, "MaxWidth");
    const value = keyboardEditValue("MaxWidth", current, direction, event.shiftKey);
    event.preventDefault();
    event.stopPropagation();
    if (value === current) {
      if (readout.isVisible()) readout.show({ role: editRole, field: "MaxWidth", value }, KEYBOARD_READOUT_MS);
      return;
    }
    const edit: AppearanceEditValue = { role: editRole, field: "MaxWidth", value };
    previewEdit(edit, KEYBOARD_READOUT_MS);
    editIntentHandler?.({ type: "commit", edit });
  }

  /** 宽度参考线、左右细药丸拉柄与浮动胶囊跟随真实文字盒；角缩放块保持隐藏。 */
  function positionEditDecorations(): void {
    if (!editMode || deps.isUnmounted()) return;
    const container = containers[editRole];
    const containerRect = readClientRect(container);
    const lineRect = unionLineRects(container) ?? containerRect;
    const origin = editOrigin();
    const area = editArea();
    editGrips["size-top"].hidden = true;
    editGrips["size-bottom"].hidden = true;
    if (!containerRect || !lineRect) {
      editBand.hidden = true;
      readout.syncHidden();
      editGrips["width-left"].hidden = true;
      editGrips["width-right"].hidden = true;
      const bar = hud.positionHud(null, area);
      if (area && bar && readout.isVisible()) readout.position(area, bar);
      return;
    }
    const band = {
      left: containerRect.left - origin.left,
      top: containerRect.top - origin.top,
      width: containerRect.width,
      height: containerRect.height,
    };
    setElementBox(editBand, band.left, band.top, band.width, band.height);
    editBand.hidden = false;
    const rightEdge = band.left + band.width;
    const gripTop = band.top + band.height / 2 - WIDTH_GRIP_HEIGHT / 2;
    setElementBox(editGrips["width-left"], band.left - WIDTH_GRIP_WIDTH / 2, gripTop, WIDTH_GRIP_WIDTH, WIDTH_GRIP_HEIGHT);
    setElementBox(editGrips["width-right"], rightEdge - WIDTH_GRIP_WIDTH / 2, gripTop, WIDTH_GRIP_WIDTH, WIDTH_GRIP_HEIGHT);
    editGrips["width-left"].hidden = false;
    editGrips["width-right"].hidden = false;
    readout.syncHidden();
    const bar = hud.positionHud(lineRect, area);
    if (area && bar && readout.isVisible()) readout.position(area, bar);
  }

  function applyEditModeDom(): void {
    if (editMode) host.dataset.editing = "true";
    else {
      delete host.dataset.editing;
      setWidthDragging(false);
    }
    editLayer.hidden = editMode === null;
    editGrips["size-top"].hidden = true;
    editGrips["size-bottom"].hidden = true;
    editGrips["width-left"].hidden = editMode === null;
    editGrips["width-right"].hidden = editMode === null;
    for (const role of ["primary", "secondary"] as const) {
      const container = containers[role];
      if (editMode) {
        container.dataset.editing = role === editRole ? "true" : "false";
        if (typeof container.setAttribute === "function") {
          container.setAttribute("title", role === editRole ? editMode.labels.move : "");
        }
      } else {
        delete container.dataset.editing;
        // 拖动提示只在调整模式内有效；退出后必须清掉，否则悬停会弹出过期原生 tooltip。
        container.removeAttribute("title");
      }
    }
    if (!editMode) {
      editBand.hidden = true;
      editReadout.hidden = true;
    }
    if (typeof editBand.setAttribute === "function") editBand.setAttribute("aria-label", editMode?.labels.band ?? "");
    syncGripAria();
  }

  function previewEdit(edit: AppearanceEditValue, persistReadoutMs = 0): void {
    editDraft = edit;
    readout.show(edit, persistReadoutMs);
    syncGripAria();
    deps.applyEffectiveSettings();
    editIntentHandler?.({ type: "preview", edit });
  }

  function cancelEditDrag(): void {
    if (!editDrag) return;
    editDrag = null;
    editDraft = null;
    setWidthDragging(false);
    readout.hide();
    deps.applyEffectiveSettings();
    editIntentHandler?.({ type: "cancel" });
  }

  function onRolePointerDown(event: PointerEvent, role: SubtitleRole, container: HTMLElement): void {
    if (!editMode || editDrag || deps.isUnmounted()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (editRole !== role) {
      editRole = role;
      applyEditModeDom();
      positionEditDecorations();
      editIntentHandler?.({ type: "select", role });
    }
    const rect = unionLineRects(container) ?? readClientRect(container);
    const area = editArea();
    if (!rect || !area) return;
    editDrag = {
      kind: "position", role, pointerId: event.pointerId,
      grabOffsetPx: event.clientY - (rect.top + rect.height / 2),
      minGapPercent: editMinGapPercent(area.height), last: null,
    };
    container.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  function onRolePointerMove(event: PointerEvent): void {
    if (!editDrag || editDrag.kind !== "position" || event.pointerId !== editDrag.pointerId) return;
    const area = editArea();
    if (!area) return;
    const centerPx = event.clientY - editDrag.grabOffsetPx;
    const value = constrainCenterInArea(
      ((centerPx - area.top) / area.height) * 100,
      editDrag.role, area.height, editDrag.minGapPercent,
    );
    editDrag.last = value;
    previewEdit({ role: editDrag.role, field: "CenterY", value });
    event.preventDefault();
  }

  function onRolePointerUp(event: PointerEvent, container: HTMLElement): void {
    if (!editDrag || editDrag.kind !== "position" || event.pointerId !== editDrag.pointerId) return;
    const drag = editDrag;
    editDrag = null;
    releasePointer(container, event.pointerId);
    if (drag.last === null) return;
    readout.hide();
    editIntentHandler?.({ type: "commit", edit: { role: drag.role, field: "CenterY", value: drag.last, minGapPercent: drag.minGapPercent } });
  }

  function onGripPointerDown(event: PointerEvent, kind: EditGrip): void {
    if (!editMode || editDrag || deps.isUnmounted()) return;
    if (kind !== "width-left" && kind !== "width-right") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const settings = effectiveSettings();
    if (!settings) return;
    editDrag = {
      kind: "width", role: editRole, pointerId: event.pointerId, edge: kind === "width-right" ? "right" : "left",
      startClientX: event.clientX, startWidth: readSetting(settings, editRole, "MaxWidth"), last: null,
    };
    setWidthDragging(true);
    editGrips[kind].setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  function onGripPointerMove(event: PointerEvent): void {
    if (!editDrag || editDrag.kind !== "width" || event.pointerId !== editDrag.pointerId) return;
    const area = editArea();
    if (!area) return;
    const value = widthFromEdge({
      startWidth: editDrag.startWidth, deltaX: event.clientX - editDrag.startClientX,
      edge: editDrag.edge, frameWidth: area.width, range: EDIT_RANGES.MaxWidth,
    });
    editDrag.last = value;
    previewEdit({ role: editDrag.role, field: "MaxWidth", value });
    event.preventDefault();
  }

  function onGripPointerUp(event: PointerEvent, kind: EditGrip): void {
    if (!editDrag || editDrag.kind !== "width" || event.pointerId !== editDrag.pointerId) return;
    const drag = editDrag;
    editDrag = null;
    setWidthDragging(false);
    releasePointer(editGrips[kind], event.pointerId);
    if (drag.last === null) return;
    readout.hide();
    editIntentHandler?.({ type: "commit", edit: { role: drag.role, field: "MaxWidth", value: drag.last } });
  }

  function bindPointerLifecycle(
    element: HTMLElement,
    onDown: (event: PointerEvent) => void,
    onMove: (event: PointerEvent) => void,
    onUp: (event: PointerEvent) => void,
  ): boolean {
    if (typeof element.addEventListener !== "function") return false;
    element.addEventListener("pointerdown", (event) => onDown(event as PointerEvent));
    element.addEventListener("pointermove", (event) => onMove(event as PointerEvent));
    element.addEventListener("pointerup", (event) => onUp(event as PointerEvent));
    element.addEventListener("pointercancel", () => cancelEditDrag());
    element.addEventListener("lostpointercapture", () => cancelEditDrag());
    return true;
  }

  function onEditKeyDown(event: KeyboardEvent): void {
    if (!editMode || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    editIntentHandler?.({ type: "exit" });
  }

  /** 点击视频空白处退出编辑态；closed shadow 内所有控件事件 target 均为 host，不会误触发。 */
  function onDocumentPointerDown(event: Event): void {
    if (!editMode || editDrag || deps.isUnmounted()) return;
    if (event.target === host) return;
    event.preventDefault();
    event.stopPropagation();
    editIntentHandler?.({ type: "exit" });
  }

  function setEditWindowListeners(active: boolean): void {
    if (typeof window !== "undefined") {
      if (active) {
        if (typeof window.addEventListener === "function") {
          if (!resizeBound) {
            window.addEventListener("resize", positionEditDecorations);
            resizeBound = true;
          }
          window.addEventListener("keydown", onEditKeyDown, true);
        }
      } else if (typeof window.removeEventListener === "function") {
        if (resizeBound) {
          window.removeEventListener("resize", positionEditDecorations);
          resizeBound = false;
        }
        window.removeEventListener("keydown", onEditKeyDown, true);
      }
    }
    if (typeof document !== "undefined") {
      if (active && !outsideBound && typeof document.addEventListener === "function") {
        document.addEventListener("pointerdown", onDocumentPointerDown, true);
        outsideBound = true;
      } else if (!active && outsideBound && typeof document.removeEventListener === "function") {
        document.removeEventListener("pointerdown", onDocumentPointerDown, true);
        outsideBound = false;
      }
    }
  }

  return {
    bind() {
      for (const role of ["primary", "secondary"] as const) {
        const container = containers[role];
        bindPointerLifecycle(container, (e) => onRolePointerDown(e, role, container), onRolePointerMove, (e) => onRolePointerUp(e, container));
      }
      for (const kind of WIDTH_GRIP_KINDS) {
        const grip = editGrips[kind];
        if (bindPointerLifecycle(grip, (e) => onGripPointerDown(e, kind), onGripPointerMove, (e) => onGripPointerUp(e, kind))) {
          grip.addEventListener("keydown", (event) => onGripKeyDown(event as KeyboardEvent, kind));
        }
      }
      hud.bind();
    },

    isEditing: () => editMode !== null,
    getEditRole: () => editRole,
    effectiveSettings,
    resetDraft: () => { editDraft = null; },
    syncGripAria,
    positionEditDecorations,
    positionEditAffordance: () => hud.positionEditAffordance(),
    onLineEditKeyDown,

    setEditMode(mode: SubtitleEditMode | null) {
      if (deps.isUnmounted()) return;
      if (mode) hud.hideEditAffordance();
      const hadFocus = editMode !== null && focus.shadowFocused();
      editMode = mode;
      editDrag = null;
      editDraft = null;
      setWidthDragging(false);
      readout.hide();
      if (mode) editRole = mode.role;
      setEditWindowListeners(mode !== null);
      applyEditModeDom();
      deps.applyEffectiveSettings();
      positionEditDecorations();
      focus.syncRovingTabindex(Boolean(mode) || hadFocus);
      if (!mode && hadFocus) focus.restoreAfterEditExit();
    },

    setEditRole(role: SubtitleRole) {
      if (deps.isUnmounted() || !editMode || editRole === role) return;
      editDrag = null;
      editDraft = null;
      setWidthDragging(false);
      readout.hide();
      editRole = role;
      applyEditModeDom();
      deps.applyEffectiveSettings();
      positionEditDecorations();
      focus.syncRovingTabindex(false);
    },

    clearEditDraft() {
      if (deps.isUnmounted()) return;
      editDraft = null;
      setWidthDragging(false);
      readout.hide();
      deps.applyEffectiveSettings();
      syncGripAria();
    },

    setEditIntentHandler: (handler) => { editIntentHandler = handler; },
    showEditAffordance: (role, label) => hud.showEditAffordance(role, label),
    hideEditAffordance: () => hud.hideEditAffordance(),
    isEditAffordanceCorridor: (clientX, clientY) => hud.isEditAffordanceCorridor(clientX, clientY),

    unmount() {
      hud.dispose();
      readout.clearTimer();
      setWidthDragging(false);
      setEditWindowListeners(false);
    },
  };
}
