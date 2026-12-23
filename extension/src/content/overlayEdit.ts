
import { minCenterGapPercent, playerAppearance, type SubtitleCenters } from "../subtitleGeometry";
import {
  EDIT_RANGES, POSITION_EDIT_RANGE, POSITION_MIN_GAP, appearanceEditKey, clampToRange, constrainCenter,
  quantizeToStep, sizeFromCorner, stepCenter, widthFromEdge,
  type AppearanceEditValue, type AppearanceField,
} from "../appearanceEdit";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import type { GeometryFrame, RuntimeSettings } from "./types";
import { isLineElement, readClientRect, setElementBox, unionLineRects, type SubtitleLine } from "./overlayTemplate";
import type { OverlayFocusController } from "./overlayFocus";
import type { SubtitleEditIntent, SubtitleEditMode, SubtitleRole } from "./overlay";

/** 键盘编辑步长：字号 / 宽度用范围步长，粗粒度复用位置编辑既有的 Shift 5 常量。 */
export function keyboardEditValue(field: AppearanceField, current: number, direction: -1 | 1, shift: boolean): number {
  if (field === "CenterY") return stepCenter(current, direction, shift);
  const range = EDIT_RANGES[field];
  const delta = direction * range.step * (shift ? POSITION_EDIT_RANGE.shiftStep : 1);
  return clampToRange(quantizeToStep(current + delta, range), range);
}

/** 读数带、slider aria-valuetext 与拖动提示共用同一模板替换。 */
export function formatEditReadout(template: string | undefined, value: number): string {
  return (template ?? "{{p1}}").replace(/\{\{\s*p1\s*\}\}/g, String(value));
}

export type EditGrip = "size-top" | "size-bottom" | "width-left" | "width-right";

/** 一次指针手势拥有唯一手势身份；last 为 null 表示本次没有产生可提交的草稿。 */
type EditDrag =
  | { kind: "position"; role: SubtitleRole; pointerId: number; grabOffsetPx: number; minGapPercent: number; last: number | null }
  | { kind: "size"; role: SubtitleRole; pointerId: number; centerX: number; centerY: number; startDistancePx: number; startSize: number; last: number | null }
  | { kind: "width"; role: SubtitleRole; pointerId: number; edge: "left" | "right"; startClientX: number; startWidth: number; last: number | null };

export interface OverlayEditElements {
  layer: HTMLElement;
  band: HTMLElement;
  readout: HTMLElement;
  meta?: HTMLElement;
  done: HTMLElement;
  affordance: HTMLElement;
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
  unmount(): void;
}

const GRIP_KINDS: readonly EditGrip[] = ["size-top", "size-bottom", "width-left", "width-right"];
const KEYBOARD_READOUT_MS = 1000;
const DONE_MARGIN = 8;
/** 角手柄半径 11px + 1px 余量，保证拖到上下边界时不裁切边框与把手。 */
const HANDLE_EDGE_CLEARANCE_PX = 12;
type EditTimerHandle = number | NodeJS.Timeout;

function gripField(kind: EditGrip): AppearanceField {
  return kind === "size-top" || kind === "size-bottom" ? "FontSize" : "MaxWidth";
}

/** 手柄方向语义：角手柄上下 / 左右同向缩放；宽度手柄按左右边缘镜像。 */
function gripDirection(kind: EditGrip, key: string): -1 | 1 | 0 {
  if (kind === "size-top" || kind === "size-bottom") {
    return key === "ArrowUp" || key === "ArrowRight" ? 1 : key === "ArrowDown" || key === "ArrowLeft" ? -1 : 0;
  }
  if (key === "ArrowRight") return kind === "width-right" ? 1 : -1;
  if (key === "ArrowLeft") return kind === "width-right" ? -1 : 1;
  return 0;
}

function readSetting(settings: RuntimeSettings | null, role: SubtitleRole, field: AppearanceField): number {
  const key = appearanceEditKey(role, field);
  return settings ? Number(settings[key]) || DEFAULT_SETTINGS[key] : DEFAULT_SETTINGS[key];
}

function releasePointer(element: HTMLElement, pointerId: number): void {
  if (typeof element.hasPointerCapture === "function" && !element.hasPointerCapture(pointerId)) return;
  element.releasePointerCapture?.(pointerId);
}

export function createOverlayEditController(deps: OverlayEditDeps): OverlayEditController {
  const { host, primaryContainer, secondaryContainer, playerBound, centers, roleTexts, focus } = deps;
  const {
    layer: editLayer, band: editBand, readout: editReadout, meta: editMeta,
    done: editDone, affordance: editAffordance, grips: editGrips,
  } = deps.elements;
  const containers: Record<SubtitleRole, HTMLElement> = { primary: primaryContainer, secondary: secondaryContainer };

  let editMode: SubtitleEditMode | null = null;
  let editRole: SubtitleRole = "primary";
  let editDraft: AppearanceEditValue | null = null;
  let editIntentHandler: ((intent: SubtitleEditIntent) => void) | null = null;
  let editDrag: EditDrag | null = null;
  let editAffordanceRole: SubtitleRole | null = null;
  let readoutTimer: EditTimerHandle | null = null;
  let readoutVisible = false;
  let resizeBound = false;

  function effectiveSettings(): RuntimeSettings | null {
    const appliedSettings = deps.getAppliedSettings();
    if (!appliedSettings) return null;
    if (!editDraft) return appliedSettings;
    return { ...appliedSettings, [appearanceEditKey(editDraft.role, editDraft.field)]: editDraft.value };
  }

  /** player 空间扣掉画面原点；viewport 空间 edit-layer 自己就是视口。 */
  function editOrigin(): { left: number; top: number } {
    if (!playerBound) return { left: 0, top: 0 };
    const lastFrame = deps.getLastFrame();
    if (lastFrame) return { left: lastFrame.left, top: lastFrame.top };
    const hostRect = readClientRect(host);
    return hostRect ? { left: hostRect.left, top: hostRect.top } : { left: 0, top: 0 };
  }

  function editArea(): { top: number; height: number; width: number } | null {
    const inset = Math.max(0, deps.getRightInset?.() ?? 0);
    if (playerBound) {
      const lastFrame = deps.getLastFrame();
      if (!lastFrame || !(lastFrame.height > 0) || !(lastFrame.width > 0)) return null;
      return { top: lastFrame.top, height: lastFrame.height, width: Math.max(1, lastFrame.width - inset) };
    }
    const view = typeof window !== "undefined" ? window as Window & { innerWidth?: number; innerHeight?: number } : null;
    const rawWidth = Number(view?.innerWidth) || 0;
    const height = Number(view?.innerHeight) || 0;
    return height > 0 && rawWidth > 0 ? { top: 0, height, width: Math.max(1, rawWidth - inset) } : null;
  }

  function clearReadoutTimer(): void {
    if (readoutTimer === null) return;
    if (typeof readoutTimer === "number" && typeof window !== "undefined" && typeof window.clearTimeout === "function") {
      window.clearTimeout(readoutTimer);
    } else clearTimeout(readoutTimer);
    readoutTimer = null;
  }

  function hideReadout(): void {
    clearReadoutTimer();
    readoutVisible = false;
    editReadout.hidden = true;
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

  /** 读数带语义：字号读出小播放器实际封顶后的 px；键盘公告独立保留 1 秒。 */
  function showReadout(edit: AppearanceEditValue, persistMs = 0): void {
    clearReadoutTimer();
    const template = edit.field === "FontSize" ? editMode?.labels.sizeReadout
      : edit.field === "MaxWidth" ? editMode?.labels.widthReadout : editMode?.labels.positionReadout;
    const value = edit.field === "FontSize" ? effectiveFontSize(edit.role, edit.value) : edit.value;
    const text = formatEditReadout(template, value);
    editReadout.textContent = text;
    if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("aria-label", text);
    readoutVisible = true;
    editReadout.hidden = false;
    if (persistMs > 0) {
      const hide = () => {
        readoutTimer = null;
        readoutVisible = false;
        editReadout.hidden = true;
      };
      readoutTimer = typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout(hide, persistMs)
        : setTimeout(hide, persistMs);
    }
  }

  /** 读数带与 slider 语义共用同一模板，键盘与指针读出同一个值。 */
  function syncGripAria(): void {
    const settings = effectiveSettings();
    for (const [kind, grip] of Object.entries(editGrips) as [EditGrip, HTMLElement][]) {
      if (typeof grip.setAttribute !== "function") continue;
      if (!editMode) {
        grip.setAttribute("tabindex", "-1");
        grip.removeAttribute("role");
        grip.removeAttribute("aria-label");
        grip.removeAttribute("aria-orientation");
        grip.removeAttribute("aria-valuemin");
        grip.removeAttribute("aria-valuemax");
        grip.removeAttribute("aria-valuenow");
        grip.removeAttribute("aria-valuetext");
        continue;
      }
      const field = gripField(kind);
      const range = EDIT_RANGES[field];
      const value = readSetting(settings, editRole, field);
      const template = field === "FontSize" ? editMode.labels.sizeReadout : editMode.labels.widthReadout;
      grip.setAttribute("aria-label", field === "FontSize" ? editMode.labels.size : editMode.labels.width);
      grip.setAttribute("role", "slider");
      grip.setAttribute("tabindex", "0");
      grip.setAttribute("aria-orientation", field === "FontSize" ? "vertical" : "horizontal");
      grip.setAttribute("aria-valuemin", String(range.min));
      grip.setAttribute("aria-valuemax", String(range.max));
      grip.setAttribute("aria-valuenow", String(value));
      grip.setAttribute("aria-valuetext", formatEditReadout(template,
        field === "FontSize" ? effectiveFontSize(editRole, value) : value));
    }
    for (const role of ["primary", "secondary"] as const) {
      const container = containers[role];
      for (let index = 0; index < container.children.length; index++) {
        const line = container.children[index] as SubtitleLine | undefined;
        if (!line || !isLineElement(line)) continue;
        if (editMode && role === editRole && typeof line.setAttribute === "function") {
          const value = readSetting(settings, role, "CenterY");
          line.setAttribute("role", "slider");
          line.setAttribute("aria-label", editMode.labels.move);
          line.setAttribute("aria-valuemin", String(EDIT_RANGES.CenterY.min));
          line.setAttribute("aria-valuemax", String(EDIT_RANGES.CenterY.max));
          line.setAttribute("aria-valuenow", String(value));
          line.setAttribute("aria-valuetext", formatEditReadout(editMode.labels.positionReadout, value));
          line.setAttribute("aria-keyshortcuts", "Tab");
        } else if (typeof line.removeAttribute === "function") {
          line.removeAttribute("aria-valuemin");
          line.removeAttribute("aria-valuemax");
          line.removeAttribute("aria-valuenow");
          line.removeAttribute("aria-valuetext");
          line.removeAttribute("aria-keyshortcuts");
        }
      }
    }
  }

  /** 两行实际文字盒高 + 当前缩放后的行距，换算成画面高度百分比；量不到时退回兜底。 */
  function editMinGapPercent(areaHeight: number): number {
    const upper = unionLineRects(primaryContainer);
    const lower = unionLineRects(secondaryContainer);
    if (!upper || !lower) return POSITION_MIN_GAP;
    return minCenterGapPercent({ primary: upper.height, secondary: lower.height }, areaHeight, deps.getLineGap());
  }

  /** 按实测盒高 + 角手柄半径收紧上下边界，确保字幕边框与把手不会裁出视口。 */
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

  /** 调整模式内方向键移动选中行 CenterY；与指针拖动共用夹取与实测最小中心距。 */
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
      if (readoutVisible) showReadout({ role: editRole, field: "CenterY", value, minGapPercent }, KEYBOARD_READOUT_MS);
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
    const field = gripField(kind);
    const current = readSetting(settings, editRole, field);
    const value = keyboardEditValue(field, current, direction, event.shiftKey);
    event.preventDefault();
    event.stopPropagation();
    if (value === current) {
      if (readoutVisible) showReadout({ role: editRole, field, value }, KEYBOARD_READOUT_MS);
      return;
    }
    const edit: AppearanceEditValue = { role: editRole, field, value };
    previewEdit(edit, KEYBOARD_READOUT_MS);
    editIntentHandler?.({ type: "commit", edit });
  }

  /** 手柄、宽度带与读数跟随真实文字盒；调整模式之外全部隐藏，绝不参与命中。 */
  function measuredSize(element: HTMLElement, fallbackWidth: number, fallbackHeight: number): { width: number; height: number } {
    const rect = readClientRect(element);
    const measured = element as HTMLElement & { offsetWidth?: number; offsetHeight?: number };
    return {
      width: rect?.width || Number(measured.offsetWidth) || fallbackWidth,
      height: rect?.height || Number(measured.offsetHeight) || fallbackHeight,
    };
  }

  function positionDone(area: { width: number; height: number }): {
    left: number; top: number; width: number; height: number; barLeft: number;
  } {
    const size = measuredSize(editDone, 84, 24);
    const left = Math.max(0, Math.min(area.width - size.width, area.width - size.width - DONE_MARGIN));
    const top = Math.max(0, Math.min(area.height - size.height, DONE_MARGIN));
    editDone.style.left = `${Math.round(left)}px`;
    editDone.style.top = `${Math.round(top)}px`;
    editDone.hidden = false;
    let barLeft = left;
    if (editMeta && editMeta.textContent) {
      const metaSize = measuredSize(editMeta, 112, 24);
      const metaLeft = left - DONE_MARGIN - metaSize.width;
      if (metaLeft >= DONE_MARGIN) {
        editMeta.style.left = `${Math.round(metaLeft)}px`;
        editMeta.style.top = `${Math.round(top + (size.height - metaSize.height) / 2)}px`;
        editMeta.hidden = false;
        barLeft = metaLeft;
      } else {
        editMeta.hidden = true;
      }
    } else if (editMeta) {
      editMeta.hidden = true;
    }
    return { left, top, width: size.width, height: size.height, barLeft };
  }

  /** 读数锚定在顶部编辑条左侧（窄屏退至完成按钮下方），绝不压在相邻字幕行上。 */
  function positionReadout(
    area: { width: number; height: number },
    done: { left: number; top: number; width: number; height: number; barLeft: number },
  ): void {
    const badge = measuredSize(editReadout, Math.min(160, area.width), 24);
    const besideLeft = done.barLeft - DONE_MARGIN - badge.width;
    if (besideLeft >= DONE_MARGIN) {
      editReadout.style.left = `${Math.round(besideLeft)}px`;
      editReadout.style.top = `${Math.round(done.top + (done.height - badge.height) / 2)}px`;
      if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("data-placement", "bar");
      return;
    }
    const belowLeft = Math.max(DONE_MARGIN, Math.min(area.width - badge.width - DONE_MARGIN, area.width - badge.width - DONE_MARGIN));
    const belowTop = Math.min(Math.max(0, area.height - badge.height), done.top + done.height + DONE_MARGIN);
    editReadout.style.left = `${Math.round(belowLeft)}px`;
    editReadout.style.top = `${Math.round(belowTop)}px`;
    if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("data-placement", "below-bar");
  }

  /** 手柄、宽度带与读数跟随真实文字盒；调整模式之外全部隐藏，绝不参与命中。 */
  function positionEditDecorations(): void {
    if (!editMode || deps.isUnmounted()) return;
    const container = containers[editRole];
    const containerRect = readClientRect(container);
    const lineRect = unionLineRects(container) ?? containerRect;
    const origin = editOrigin();
    const area = editArea();
    if (!containerRect || !lineRect) {
      editBand.hidden = true;
      editReadout.hidden = !readoutVisible;
      for (const grip of Object.values(editGrips)) grip.hidden = true;
      if (area) {
        const done = positionDone(area);
        if (!editReadout.hidden) positionReadout(area, done);
      } else {
        editDone.hidden = false;
        editDone.style.left = "16px";
        editDone.style.top = "16px";
        if (editMeta) editMeta.hidden = true;
      }
      return;
    }
    const band = { left: containerRect.left - origin.left, top: containerRect.top - origin.top, width: containerRect.width, height: containerRect.height };
    setElementBox(editBand, band.left, band.top, band.width, band.height);
    editBand.hidden = false;
    const rightEdge = band.left + band.width;
    // 角手柄对齐边框四角；单行高度不足以与右中宽度手柄（34px）纵向错开时水平左移，保证命中区互斥。
    const cornerLeft = band.height < 66 ? rightEdge - 39 : rightEdge - 11;
    setElementBox(editGrips["size-top"], cornerLeft, band.top - 11, 22, 22);
    setElementBox(editGrips["size-bottom"], cornerLeft, band.top + band.height - 11, 22, 22);
    setElementBox(editGrips["width-left"], band.left - 6, band.top + band.height / 2 - 17, 12, 34);
    setElementBox(editGrips["width-right"], rightEdge - 6, band.top + band.height / 2 - 17, 12, 34);
    for (const grip of Object.values(editGrips)) grip.hidden = false;
    editReadout.hidden = !readoutVisible;
    if (area) {
      const done = positionDone(area);
      if (!editReadout.hidden) positionReadout(area, done);
    }
  }

  function hideEditAffordance(): void {
    editAffordanceRole = null;
    editAffordance.hidden = true;
    editAffordance.removeAttribute("title");
  }

  /** 按钮贴在有文字的行盒右上角外侧；越过画面边界时向内夹回，绝不覆盖行外控件之外的内容。 */
  function positionEditAffordance(): void {
    if (!editAffordanceRole || editMode || deps.isUnmounted()) return;
    const role = editAffordanceRole;
    const container = containers[role];
    if (container.hidden === true || !roleTexts[role].some((text) => text.trim().length > 0)) {
      hideEditAffordance();
      return;
    }
    const lineRect = unionLineRects(container);
    const area = editArea();
    if (!lineRect || !area) {
      editAffordance.hidden = true;
      return;
    }
    const origin = editOrigin();
    const left = Math.min(Math.max(0, lineRect.left + lineRect.width + 6 - origin.left), Math.max(0, area.width - 28));
    const top = Math.min(Math.max(0, lineRect.top - origin.top - 2), Math.max(0, area.height - 28));
    editAffordance.style.left = `${Math.round(left)}px`;
    editAffordance.style.top = `${Math.round(top)}px`;
    editAffordance.hidden = false;
  }

  function applyEditModeDom(): void {
    if (editMode) host.dataset.editing = "true";
    else delete host.dataset.editing;
    editLayer.hidden = editMode === null;
    editDone.hidden = editMode === null;
    editDone.textContent = editMode?.labels.done ?? "";
    if (editMeta) {
      if (editMode) {
        const roleLabel = editRole === "primary" ? editMode.labels.rolePrimary : editMode.labels.roleSecondary;
        const parts = [roleLabel, editMode.labels.escHint].filter((part): part is string => Boolean(part && part.trim()));
        editMeta.textContent = parts.join(" · ");
        editMeta.hidden = parts.length === 0;
      } else {
        editMeta.textContent = "";
        editMeta.hidden = true;
      }
    }
    for (const grip of Object.values(editGrips)) grip.hidden = editMode === null;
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
    showReadout(edit, persistReadoutMs);
    syncGripAria();
    deps.applyEffectiveSettings();
    editIntentHandler?.({ type: "preview", edit });
  }

  function cancelEditDrag(): void {
    if (!editDrag) return;
    editDrag = null;
    editDraft = null;
    hideReadout();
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
    hideReadout();
    editIntentHandler?.({ type: "commit", edit: { role: drag.role, field: "CenterY", value: drag.last, minGapPercent: drag.minGapPercent } });
  }

  function onGripPointerDown(event: PointerEvent, kind: EditGrip): void {
    if (!editMode || editDrag || deps.isUnmounted()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const role = editRole;
    const container = containers[role];
    const rect = unionLineRects(container) ?? readClientRect(container);
    const settings = effectiveSettings();
    if (!rect || !settings) return;
    if (kind === "size-top" || kind === "size-bottom") {
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      editDrag = {
        kind: "size", role, pointerId: event.pointerId, centerX, centerY,
        startDistancePx: Math.hypot(event.clientX - centerX, event.clientY - centerY),
        startSize: readSetting(settings, role, "FontSize"), last: null,
      };
    } else {
      editDrag = {
        kind: "width", role, pointerId: event.pointerId, edge: kind === "width-right" ? "right" : "left",
        startClientX: event.clientX, startWidth: readSetting(settings, role, "MaxWidth"), last: null,
      };
    }
    editGrips[kind].setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  function onGripPointerMove(event: PointerEvent): void {
    if (!editDrag || (editDrag.kind !== "size" && editDrag.kind !== "width") || event.pointerId !== editDrag.pointerId) return;
    if (editDrag.kind === "size") {
      const value = sizeFromCorner({
        startSize: editDrag.startSize, startDistancePx: editDrag.startDistancePx,
        distancePx: Math.hypot(event.clientX - editDrag.centerX, event.clientY - editDrag.centerY),
        range: EDIT_RANGES.FontSize,
      });
      editDrag.last = value;
      previewEdit({ role: editDrag.role, field: "FontSize", value });
    } else {
      const area = editArea();
      if (!area) return;
      const value = widthFromEdge({
        startWidth: editDrag.startWidth, deltaX: event.clientX - editDrag.startClientX,
        edge: editDrag.edge, frameWidth: area.width, range: EDIT_RANGES.MaxWidth,
      });
      editDrag.last = value;
      previewEdit({ role: editDrag.role, field: "MaxWidth", value });
    }
    event.preventDefault();
  }

  function onGripPointerUp(event: PointerEvent, kind: EditGrip): void {
    if (!editDrag || (editDrag.kind !== "size" && editDrag.kind !== "width") || event.pointerId !== editDrag.pointerId) return;
    const drag = editDrag;
    editDrag = null;
    releasePointer(editGrips[kind], event.pointerId);
    if (drag.last === null) return;
    hideReadout();
    editIntentHandler?.({ type: "commit", edit: { role: drag.role, field: drag.kind === "size" ? "FontSize" : "MaxWidth", value: drag.last } });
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

  function setEditWindowListeners(active: boolean): void {
    if (typeof window === "undefined") return;
    if (active) {
      if (typeof window.addEventListener !== "function") return;
      if (!resizeBound) {
        window.addEventListener("resize", positionEditDecorations);
        resizeBound = true;
      }
      window.addEventListener("keydown", onEditKeyDown, true);
      return;
    }
    if (typeof window.removeEventListener !== "function") return;
    if (resizeBound) {
      window.removeEventListener("resize", positionEditDecorations);
      resizeBound = false;
    }
    window.removeEventListener("keydown", onEditKeyDown, true);
  }

  return {
    bind() {
      for (const role of ["primary", "secondary"] as const) {
        const container = containers[role];
        bindPointerLifecycle(container, (e) => onRolePointerDown(e, role, container), onRolePointerMove, (e) => onRolePointerUp(e, container));
      }
      for (const kind of GRIP_KINDS) {
        const grip = editGrips[kind];
        if (bindPointerLifecycle(grip, (e) => onGripPointerDown(e, kind), onGripPointerMove, (e) => onGripPointerUp(e, kind))) {
          grip.addEventListener("keydown", (event) => onGripKeyDown(event as KeyboardEvent, kind));
        }
      }
      if (typeof editDone.addEventListener === "function") {
        editDone.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); editIntentHandler?.({ type: "exit" }); });
      }
      // 按钮自身吞掉指针按下：点击外观入口绝不能穿透到播放器触发暂停或换台。
      if (typeof editAffordance.addEventListener === "function") {
        editAffordance.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
        editAffordance.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (editAffordanceRole) editIntentHandler?.({ type: "enter", role: editAffordanceRole });
        });
      }
    },

    isEditing: () => editMode !== null,
    getEditRole: () => editRole,
    effectiveSettings,
    resetDraft: () => { editDraft = null; },
    syncGripAria,
    positionEditDecorations,
    positionEditAffordance,
    onLineEditKeyDown,

    setEditMode(mode: SubtitleEditMode | null) {
      if (deps.isUnmounted()) return;
      const hadFocus = focus.shadowFocused();
      // 手柄接管后悬停按钮立即撤下，调整模式内不再出现第二条入口。
      if (mode) hideEditAffordance();
      if (!mode) {
        editDrag = null;
        editDraft = null;
        hideReadout();
        setEditWindowListeners(false);

      } else {
        clearReadoutTimer();
        editRole = mode.role;
        setEditWindowListeners(true);
      }
      editMode = mode ? { role: mode.role, labels: mode.labels } : null;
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
      hideReadout();
      editRole = role;
      applyEditModeDom();
      deps.applyEffectiveSettings();
      positionEditDecorations();
      focus.syncRovingTabindex(false);
    },

    clearEditDraft() {
      if (deps.isUnmounted()) return;
      editDraft = null;
      hideReadout();
      deps.applyEffectiveSettings();
      syncGripAria();
    },

    setEditIntentHandler: (handler) => { editIntentHandler = handler; },

    showEditAffordance(role: SubtitleRole, label?: string) {
      if (deps.isUnmounted() || editMode) {
        hideEditAffordance();
        return false;
      }
      if (typeof label === "string" && label) {
        editAffordance.setAttribute("aria-label", label);
        editAffordance.setAttribute("title", label);
      }

      editAffordanceRole = role;
      positionEditAffordance();
      return !editAffordance.hidden;
    },

    hideEditAffordance,
    unmount() {
      hideEditAffordance();
      clearReadoutTimer();
      setEditWindowListeners(false);
    },
  };
}
