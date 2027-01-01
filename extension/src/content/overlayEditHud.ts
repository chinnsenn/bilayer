// [INPUT]: 依赖 overlayTemplate 的几何读取、appearanceEdit 的范围常量与 overlayEdit 的状态回调。
// [OUTPUT]: 导出 createOverlayEditHud 与 OverlayEditHudElements，管理悬停铅笔入口与就地浮动编辑胶囊。
// [POS]: content/overlayEdit.ts 的浮层 UI 子模块，承载悬停安全走廊、分段行切换、字号步进与设置跳转。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { EDIT_RANGES, appearanceEditKey, clampToRange, quantizeToStep } from "../appearanceEdit";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import type { RuntimeSettings } from "./types";
import { readClientRect, unionLineRects } from "./overlayTemplate";
import type { SubtitleEditIntent, SubtitleEditMode, SubtitleRole } from "./overlayTypes";

const AFFORDANCE_SIZE = 30;
const AFFORDANCE_GAP = 6;
const AFFORDANCE_CORRIDOR_PAD_X = 4;
const AFFORDANCE_CORRIDOR_PAD_Y = 6;
const HUD_MARGIN = 8;
const HUD_GAP_Y = 10;
const HOLD_DELAY_MS = 320;
const HOLD_INTERVAL_MS = 75;
const FALLBACK_HUD_WIDTH = 360;
const FALLBACK_HUD_HEIGHT = 36;

export interface OverlayEditHudElements {
  done: HTMLElement;
  affordance: HTMLElement;
  meta?: HTMLElement;
  hud?: HTMLElement;
  rolePrimary?: HTMLElement;
  roleSecondary?: HTMLElement;
  sizeStepper?: HTMLElement;
  sizeDec?: HTMLElement;
  sizeInc?: HTMLElement;
  sizeValue?: HTMLElement;
  widthValue?: HTMLElement;
  more?: HTMLElement;
}

export interface OverlayEditHudDeps {
  containers: Record<SubtitleRole, HTMLElement>;
  elements: OverlayEditHudElements;
  roleTexts: Record<SubtitleRole, string[]>;
  isUnmounted: () => boolean;
  getEditMode: () => SubtitleEditMode | null;
  getEditRole: () => SubtitleRole;
  getSettings: () => RuntimeSettings | null;
  effectiveFontSize: (role: SubtitleRole, value: number) => number;
  editOrigin: () => { left: number; top: number };
  editArea: () => { top: number; height: number; width: number } | null;
  onSelectRole: (role: SubtitleRole) => void;
  onPreviewFontSize: (role: SubtitleRole, value: number) => void;
  onCommitFontSize: (role: SubtitleRole, value: number) => void;
  onEmit: (intent: SubtitleEditIntent) => void;
}

export interface OverlayEditHudRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OverlayEditHudController {
  bind(): void;
  syncHud(): void;
  positionHud(
    lineRect: OverlayEditHudRect | null,
    area: { width: number; height: number } | null,
  ): { left: number; top: number; width: number; height: number; barLeft: number } | null;
  showEditAffordance(role: SubtitleRole, label?: string): boolean;
  hideEditAffordance(): void;
  positionEditAffordance(): void;
  isEditAffordanceCorridor(clientX: number, clientY: number): boolean;
  dispose(): void;
}

type TimerId = ReturnType<typeof setTimeout>;

function readNumericSetting(settings: RuntimeSettings | null, role: SubtitleRole, field: "FontSize" | "MaxWidth"): number {
  const key = appearanceEditKey(role, field);
  return settings ? Number(settings[key]) || DEFAULT_SETTINGS[key] : DEFAULT_SETTINGS[key];
}

function measuredSize(element: HTMLElement, fallbackWidth: number, fallbackHeight: number): { width: number; height: number } {
  const rect = readClientRect(element);
  const measured = element as HTMLElement & { offsetWidth?: number; offsetHeight?: number };
  return {
    width: rect?.width || Number(measured.offsetWidth) || fallbackWidth,
    height: rect?.height || Number(measured.offsetHeight) || fallbackHeight,
  };
}

function setDisabled(element: HTMLElement | undefined, disabled: boolean): void {
  if (!element) return;
  (element as HTMLButtonElement).disabled = disabled;
  if (typeof element.setAttribute === "function") {
    if (disabled) element.setAttribute("aria-disabled", "true");
    else element.removeAttribute("aria-disabled");
  }
}

export function createOverlayEditHud(deps: OverlayEditHudDeps): OverlayEditHudController {
  const { containers, elements, roleTexts } = deps;
  const { done: editDone, affordance: editAffordance, meta: editMeta, hud } = elements;

  let editAffordanceRole: SubtitleRole | null = null;
  let lastAffordanceViewportRect: ReturnType<typeof readClientRect> = null;
  let holdDelayTimer: TimerId | null = null;
  let holdRepeatTimer: ReturnType<typeof setInterval> | null = null;
  let holdRole: SubtitleRole | null = null;
  let holdValue: number | null = null;
  let suppressNextClick = false;

  function clearHoldTimers(): void {
    if (holdDelayTimer !== null) {
      clearTimeout(holdDelayTimer);
      holdDelayTimer = null;
    }
    if (holdRepeatTimer !== null) {
      clearInterval(holdRepeatTimer);
      holdRepeatTimer = null;
    }
  }

  function stepFontSize(role: SubtitleRole, delta: -1 | 1, baseValue?: number): number {
    const settings = deps.getSettings();
    const current = baseValue ?? readNumericSetting(settings, role, "FontSize");
    const range = EDIT_RANGES.FontSize;
    return clampToRange(quantizeToStep(current + delta * range.step, range), range);
  }

  function commitHoldIfActive(): void {
    clearHoldTimers();
    if (holdRole === null || holdValue === null) {
      holdRole = null;
      holdValue = null;
      return;
    }
    const role = holdRole;
    const value = holdValue;
    holdRole = null;
    holdValue = null;
    suppressNextClick = true;
    deps.onCommitFontSize(role, value);
  }

  function cancelHold(): void {
    clearHoldTimers();
    holdRole = null;
    holdValue = null;
  }

  function startHold(delta: -1 | 1, event: Event): void {
    const mode = deps.getEditMode();
    if (!mode || deps.isUnmounted()) return;
    const pointer = event as PointerEvent;
    if (pointer.pointerType === "mouse" && pointer.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    clearHoldTimers();
    const role = deps.getEditRole();
    const current = readNumericSetting(deps.getSettings(), role, "FontSize");
    const next = stepFontSize(role, delta, current);
    holdRole = role;
    holdValue = next;
    suppressNextClick = false;
    if (next !== current) deps.onPreviewFontSize(role, next);
    const repeat = () => {
      if (holdRole === null || holdValue === null || !deps.getEditMode() || deps.isUnmounted()) {
        cancelHold();
        return;
      }
      const stepped = stepFontSize(holdRole, delta, holdValue);
      if (stepped === holdValue) {
        clearHoldTimers();
        return;
      }
      holdValue = stepped;
      deps.onPreviewFontSize(holdRole, stepped);
    };
    const scheduleTimeout = typeof window !== "undefined" && typeof window.setTimeout === "function"
      ? window.setTimeout.bind(window) : setTimeout;
    const scheduleInterval = typeof window !== "undefined" && typeof window.setInterval === "function"
      ? window.setInterval.bind(window) : setInterval;
    holdDelayTimer = scheduleTimeout(() => {
      holdDelayTimer = null;
      holdRepeatTimer = scheduleInterval(repeat, HOLD_INTERVAL_MS);
    }, HOLD_DELAY_MS);
  }

  function handleStepClick(delta: -1 | 1, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (!deps.getEditMode() || deps.isUnmounted()) return;
    const role = deps.getEditRole();
    const current = readNumericSetting(deps.getSettings(), role, "FontSize");
    const next = stepFontSize(role, delta, current);
    if (next === current) return;
    deps.onPreviewFontSize(role, next);
    deps.onCommitFontSize(role, next);
  }

  function syncHud(): void {
    const mode = deps.getEditMode();
    if (editMeta) {
      editMeta.textContent = "";
      editMeta.hidden = true;
    }
    editDone.textContent = mode?.labels.done ?? "";
    editDone.hidden = mode === null;
    if (!hud) return;
    hud.hidden = mode === null;
    if (!mode) {
      cancelHold();
      return;
    }
    const role = deps.getEditRole();
    const settings = deps.getSettings();
    if (elements.rolePrimary) {
      elements.rolePrimary.textContent = mode.labels.rolePrimary ?? "";
      elements.rolePrimary.setAttribute("aria-pressed", role === "primary" ? "true" : "false");
    }
    if (elements.roleSecondary) {
      elements.roleSecondary.textContent = mode.labels.roleSecondary ?? "";
      elements.roleSecondary.setAttribute("aria-pressed", role === "secondary" ? "true" : "false");
    }
    const fontSize = readNumericSetting(settings, role, "FontSize");
    const effective = deps.effectiveFontSize(role, fontSize);
    if (elements.sizeValue) elements.sizeValue.textContent = `${effective}px`;
    if (elements.sizeDec && mode.labels.size) {
      elements.sizeDec.setAttribute("aria-label", `${mode.labels.size} −`);
    }
    if (elements.sizeInc && mode.labels.size) {
      elements.sizeInc.setAttribute("aria-label", `${mode.labels.size} +`);
    }
    setDisabled(elements.sizeDec, fontSize <= EDIT_RANGES.FontSize.min);
    setDisabled(elements.sizeInc, fontSize >= EDIT_RANGES.FontSize.max);
    const maxWidth = readNumericSetting(settings, role, "MaxWidth");
    if (elements.widthValue) elements.widthValue.textContent = `↔ ${maxWidth}%`;
    if (elements.more) {
      const moreLabel = mode.labels.more?.trim() ?? "";
      elements.more.hidden = !moreLabel;
      if (moreLabel) {
        elements.more.setAttribute("aria-label", moreLabel);
        elements.more.setAttribute("title", moreLabel);
      } else {
        elements.more.removeAttribute("title");
      }
    }
  }

  function positionHud(
    lineRect: OverlayEditHudRect | null,
    area: { width: number; height: number } | null,
  ): { left: number; top: number; width: number; height: number; barLeft: number } | null {
    if (!deps.getEditMode() || deps.isUnmounted()) return null;
    if (!hud) {
      if (!area) {
        editDone.hidden = false;
        editDone.style.left = "16px";
        editDone.style.top = "16px";
        return null;
      }
      const size = measuredSize(editDone, 84, 24);
      const left = Math.max(0, Math.min(area.width - size.width, area.width - size.width - HUD_MARGIN));
      const top = Math.max(0, Math.min(area.height - size.height, HUD_MARGIN));
      editDone.style.left = `${Math.round(left)}px`;
      editDone.style.top = `${Math.round(top)}px`;
      editDone.hidden = false;
      return { left, top, width: size.width, height: size.height, barLeft: left };
    }
    hud.hidden = false;
    editDone.hidden = false;
    if (!area) {
      hud.style.maxWidth = "";
      hud.style.left = `${HUD_MARGIN}px`;
      hud.style.top = `${HUD_MARGIN}px`;
      return null;
    }
    const availableWidth = Math.max(0, Math.round(area.width - HUD_MARGIN * 2));
    hud.style.maxWidth = `${availableWidth}px`;
    const size = measuredSize(hud, Math.min(FALLBACK_HUD_WIDTH, Math.max(120, availableWidth)), FALLBACK_HUD_HEIGHT);
    const hudWidth = Math.min(size.width, availableWidth);
    const origin = deps.editOrigin();
    let left: number;
    let top: number;
    if (lineRect) {
      const centerX = lineRect.left + lineRect.width / 2 - origin.left;
      left = centerX - hudWidth / 2;
      const aboveTop = lineRect.top - size.height - HUD_GAP_Y - origin.top;
      top = aboveTop >= HUD_MARGIN ? aboveTop : lineRect.top + lineRect.height + HUD_GAP_Y - origin.top;
    } else {
      left = (area.width - hudWidth) / 2;
      top = HUD_MARGIN;
    }
    const maxLeft = Math.max(HUD_MARGIN, area.width - hudWidth - HUD_MARGIN);
    const maxTop = Math.max(HUD_MARGIN, area.height - size.height - HUD_MARGIN);
    left = Math.round(Math.min(Math.max(HUD_MARGIN, left), maxLeft));
    top = Math.round(Math.min(Math.max(HUD_MARGIN, top), maxTop));
    hud.style.left = `${left}px`;
    hud.style.top = `${top}px`;
    return { left, top, width: hudWidth, height: size.height, barLeft: left };
  }

  function hideEditAffordance(): void {
    editAffordanceRole = null;
    lastAffordanceViewportRect = null;
    editAffordance.hidden = true;
    editAffordance.removeAttribute("title");
  }

  /** 按钮贴在有文字的行盒右侧并垂直居中；越过画面边界时向内夹回。 */
  function positionEditAffordance(): void {
    if (!editAffordanceRole || deps.getEditMode() || deps.isUnmounted()) return;
    const role = editAffordanceRole;
    const container = containers[role];
    if (container.hidden === true || !roleTexts[role].some((text) => text.trim().length > 0)) {
      hideEditAffordance();
      return;
    }
    const lineRect = unionLineRects(container);
    const area = deps.editArea();
    if (!lineRect || !area) {
      lastAffordanceViewportRect = null;
      editAffordance.hidden = true;
      return;
    }
    const origin = deps.editOrigin();
    const left = Math.round(Math.min(Math.max(0, lineRect.left + lineRect.width + AFFORDANCE_GAP - origin.left), Math.max(0, area.width - AFFORDANCE_SIZE)));
    const top = Math.round(Math.min(Math.max(0, lineRect.top + (lineRect.height - AFFORDANCE_SIZE) / 2 - origin.top), Math.max(0, area.height - AFFORDANCE_SIZE)));
    editAffordance.style.left = `${left}px`;
    editAffordance.style.top = `${top}px`;
    lastAffordanceViewportRect = {
      left: origin.left + left,
      top: origin.top + top,
      width: AFFORDANCE_SIZE,
      height: AFFORDANCE_SIZE,
    };
    editAffordance.hidden = false;
  }

  function isEditAffordanceCorridor(clientX: number, clientY: number): boolean {
    if (!editAffordanceRole || deps.getEditMode() || deps.isUnmounted() || editAffordance.hidden) return false;
    const lineRect = unionLineRects(containers[editAffordanceRole]);
    const buttonRect = readClientRect(editAffordance) ?? lastAffordanceViewportRect;
    if (!lineRect || !buttonRect) return false;
    const minX = Math.min(lineRect.left, buttonRect.left) - AFFORDANCE_CORRIDOR_PAD_X;
    const maxX = Math.max(lineRect.left + lineRect.width, buttonRect.left + buttonRect.width) + AFFORDANCE_CORRIDOR_PAD_X;
    const minY = Math.min(lineRect.top, buttonRect.top) - AFFORDANCE_CORRIDOR_PAD_Y;
    const maxY = Math.max(lineRect.top + lineRect.height, buttonRect.top + buttonRect.height) + AFFORDANCE_CORRIDOR_PAD_Y;
    return clientX >= minX && clientX <= maxX && clientY >= minY && clientY <= maxY;
  }

  function bindStepperButton(button: HTMLElement | undefined, delta: -1 | 1): void {
    if (!button || typeof button.addEventListener !== "function") return;
    button.addEventListener("pointerdown", (event) => startHold(delta, event));
    button.addEventListener("pointerup", (event) => {
      event.preventDefault();
      event.stopPropagation();
      commitHoldIfActive();
    });
    button.addEventListener("pointercancel", () => cancelHold());
    button.addEventListener("pointerleave", () => commitHoldIfActive());
    button.addEventListener("click", (event) => handleStepClick(delta, event));
  }

  function bindRoleButton(button: HTMLElement | undefined, role: SubtitleRole): void {
    if (!button || typeof button.addEventListener !== "function") return;
    button.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!deps.getEditMode() || deps.isUnmounted()) return;
      deps.onSelectRole(role);
    });
  }

  return {
    bind() {
      if (hud && typeof hud.addEventListener === "function") {
        hud.addEventListener("pointerdown", (event) => { event.stopPropagation(); });
      }
      bindRoleButton(elements.rolePrimary, "primary");
      bindRoleButton(elements.roleSecondary, "secondary");
      bindStepperButton(elements.sizeDec, -1);
      bindStepperButton(elements.sizeInc, 1);
      if (elements.sizeStepper && typeof elements.sizeStepper.addEventListener === "function") {
        elements.sizeStepper.addEventListener("wheel", (event) => {
          if (!deps.getEditMode() || deps.isUnmounted()) return;
          const wheel = event as WheelEvent;
          if (!wheel.deltaY) return;
          event.preventDefault();
          event.stopPropagation();
          const role = deps.getEditRole();
          const delta: -1 | 1 = wheel.deltaY < 0 ? 1 : -1;
          const current = readNumericSetting(deps.getSettings(), role, "FontSize");
          const next = stepFontSize(role, delta, current);
          if (next === current) return;
          deps.onPreviewFontSize(role, next);
          deps.onCommitFontSize(role, next);
        }, { passive: false });
      }
      if (elements.more && typeof elements.more.addEventListener === "function") {
        elements.more.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
        elements.more.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!deps.getEditMode() || deps.isUnmounted()) return;
          deps.onEmit({ type: "openSettings" });
        });
      }
      if (typeof editDone.addEventListener === "function") {
        editDone.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
        editDone.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          deps.onEmit({ type: "exit" });
        });
      }
      // 按钮自身吞掉指针按下：点击外观入口绝不能穿透到播放器触发暂停或换台。
      if (typeof editAffordance.addEventListener === "function") {
        editAffordance.addEventListener("pointerdown", (event) => { event.preventDefault(); event.stopPropagation(); });
        editAffordance.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (editAffordanceRole) deps.onEmit({ type: "enter", role: editAffordanceRole });
        });
      }
    },

    syncHud,
    positionHud,

    showEditAffordance(role: SubtitleRole, label?: string) {
      if (deps.isUnmounted() || deps.getEditMode()) {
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
    positionEditAffordance,
    isEditAffordanceCorridor,

    dispose() {
      cancelHold();
      hideEditAffordance();
    },
  };
}
