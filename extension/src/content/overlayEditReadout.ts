// [INPUT]: 依赖 appearanceEdit、overlayTemplate 的 readClientRect 与 overlayEditAria 的 formatEditReadout。
// [OUTPUT]: 导出 createOverlayEditReadout，管理在位编辑读数胶囊的显隐计时与定位。
// [POS]: content/overlayEdit.ts 的读数浮层子模块，锚定在浮动胶囊上方（靠顶时退到下方）。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { AppearanceEditValue } from "../appearanceEdit";
import { readClientRect } from "./overlayTemplate";
import { formatEditReadout } from "./overlayEditAria";
import type { SubtitleEditMode, SubtitleRole } from "./overlayTypes";

const READOUT_MARGIN = 8;
type EditTimerHandle = number | NodeJS.Timeout;

export interface OverlayEditReadoutDeps {
  element: HTMLElement;
  getEditMode: () => SubtitleEditMode | null;
  effectiveFontSize: (role: SubtitleRole, value: number) => number;
}

export interface OverlayEditReadoutController {
  isVisible(): boolean;
  show(edit: AppearanceEditValue, persistMs?: number): void;
  hide(): void;
  clearTimer(): void;
  syncHidden(): void;
  position(
    area: { width: number; height: number },
    bar: { left: number; top: number; width: number; height: number; barLeft: number },
  ): void;
}

export function createOverlayEditReadout(deps: OverlayEditReadoutDeps): OverlayEditReadoutController {
  const { element: editReadout } = deps;
  let readoutTimer: EditTimerHandle | null = null;
  let readoutVisible = false;

  function clearTimer(): void {
    if (readoutTimer === null) return;
    if (typeof readoutTimer === "number" && typeof window !== "undefined" && typeof window.clearTimeout === "function") {
      window.clearTimeout(readoutTimer);
    } else clearTimeout(readoutTimer);
    readoutTimer = null;
  }

  function hide(): void {
    clearTimer();
    readoutVisible = false;
    editReadout.hidden = true;
  }

  /** 读数带语义：字号读出小播放器实际封顶后的 px；键盘公告独立保留 1 秒。 */
  function show(edit: AppearanceEditValue, persistMs = 0): void {
    clearTimer();
    const editMode = deps.getEditMode();
    const template = edit.field === "FontSize" ? editMode?.labels.sizeReadout
      : edit.field === "MaxWidth" ? editMode?.labels.widthReadout : editMode?.labels.positionReadout;
    const value = edit.field === "FontSize" ? deps.effectiveFontSize(edit.role, edit.value) : edit.value;
    const text = formatEditReadout(template, value);
    editReadout.textContent = text;
    if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("aria-label", text);
    readoutVisible = true;
    editReadout.hidden = false;
    if (persistMs > 0) {
      const done = () => {
        readoutTimer = null;
        readoutVisible = false;
        editReadout.hidden = true;
      };
      readoutTimer = typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout(done, persistMs)
        : setTimeout(done, persistMs);
    }
  }

  /** 读数锚定在浮动胶囊正上方（靠顶时退到下方），紧贴当前控制区。 */
  function position(
    area: { width: number; height: number },
    bar: { left: number; top: number; width: number; height: number; barLeft: number },
  ): void {
    const rect = readClientRect(editReadout);
    const measured = editReadout as HTMLElement & { offsetWidth?: number; offsetHeight?: number };
    const badgeWidth = rect?.width || Number(measured.offsetWidth) || Math.min(160, area.width);
    const badgeHeight = rect?.height || Number(measured.offsetHeight) || 24;
    const centerX = bar.left + bar.width / 2;
    const clampedX = Math.max(READOUT_MARGIN + badgeWidth / 2, Math.min(area.width - READOUT_MARGIN - badgeWidth / 2, centerX));
    const aboveTop = bar.top - READOUT_MARGIN;
    if (aboveTop - badgeHeight >= READOUT_MARGIN) {
      editReadout.style.left = `${Math.round(clampedX)}px`;
      editReadout.style.top = `${Math.round(aboveTop)}px`;
      if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("data-placement", "above");
      return;
    }
    const belowTop = Math.min(Math.max(READOUT_MARGIN, area.height - badgeHeight - READOUT_MARGIN), bar.top + bar.height + READOUT_MARGIN);
    editReadout.style.left = `${Math.round(clampedX)}px`;
    editReadout.style.top = `${Math.round(belowTop)}px`;
    if (typeof editReadout.setAttribute === "function") editReadout.setAttribute("data-placement", "below");
  }

  return {
    isVisible: () => readoutVisible,
    show,
    hide,
    clearTimer,
    syncHidden() {
      editReadout.hidden = !readoutVisible;
    },
    position,
  };
}
