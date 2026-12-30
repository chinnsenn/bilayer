import type { SubtitleRole } from "./overlay";
import type { TimerHandle } from "./types";

const ENTER_DELAY_MS = 175;
const HIDE_DELAY_MS = 400;

export interface SubtitleHoverEditDeps {
  getContextTarget(clientX: number, clientY: number): { role: SubtitleRole } | null;
  /** closed shadow 把按钮上的事件重定向到 host；命中它即视为指针仍在入口上。 */
  isAffordanceTarget(target: EventTarget | null): boolean;
  /** 指针正穿过字幕行与按钮之间的安全走廊时，保持入口不进入隐藏倒计时。 */
  isInAffordanceCorridor?(clientX: number, clientY: number): boolean;
  showAffordance(role: SubtitleRole, label: string): boolean;
  hideAffordance(): void;
  /** 每次都按当前界面语言读取，语言切换后无需重建模块。 */
  label(): string;
  /** 调整模式或右键菜单在场时不再显示入口。 */
  blocked(): boolean;
}

export interface SubtitleHoverEdit {
  handlePointerMove(event: PointerEvent): void;
  /** 指针离开视口或 window 失焦时立即撤下入口。 */
  handlePointerLeave(): void;
  handleWindowBlur(): void;
  /** 播放、全屏、滚动、路由与卸载等外部事实：立即撤下，不留延迟计时。 */
  hide(): void;
  dispose(): void;
}

export function createSubtitleHoverEdit({
  getContextTarget,
  isAffordanceTarget,
  isInAffordanceCorridor,
  showAffordance,
  hideAffordance,
  label,
  blocked,
}: SubtitleHoverEditDeps): SubtitleHoverEdit {
  let disposed = false;
  let shownRole: SubtitleRole | null = null;
  let hideTimer: TimerHandle | null = null;
  let enterTimer: TimerHandle | null = null;
  let pendingRole: SubtitleRole | null = null;
  let frameHandle: number | null = null;
  let framePending = false;
  let pointerX = 0;
  let pointerY = 0;
  let pointerInside = false;

  function clearHideTimer(): void {
    if (hideTimer === null) return;
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  function clearEnterTimer(): void {
    if (enterTimer === null) return;
    clearTimeout(enterTimer);
    enterTimer = null;
    pendingRole = null;
  }

  function hideNow(): void {
    clearHideTimer();
    clearEnterTimer();
    if (shownRole === null) return;
    shownRole = null;
    hideAffordance();
  }

  function scheduleHide(): void {
    if (hideTimer !== null) return;
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      hideNow();
    }, HIDE_DELAY_MS);
  }

  function applyHit(): void {
    framePending = false;
    frameHandle = null;
    if (disposed || !pointerInside || blocked()) {
      hideNow();
      return;
    }
    const hit = getContextTarget(pointerX, pointerY);
    if (!hit) {
      if (shownRole !== null && isInAffordanceCorridor?.(pointerX, pointerY)) {
        clearHideTimer();
        clearEnterTimer();
        return;
      }
      clearEnterTimer();
      scheduleHide();
      return;
    }
    clearHideTimer();
    if (shownRole === hit.role || pendingRole === hit.role) return;
    clearEnterTimer();
    pendingRole = hit.role;
    enterTimer = window.setTimeout(() => {
      enterTimer = null;
      const role = pendingRole;
      pendingRole = null;
      if (disposed || blocked() || role === null) return;
      const current = getContextTarget(pointerX, pointerY);
      if (!current || current.role !== role) return;
      shownRole = showAffordance(role, label()) ? role : null;
    }, ENTER_DELAY_MS);
  }

  function scheduleFrame(): void {
    if (framePending) return;
    framePending = true;
    frameHandle = requestAnimationFrame(applyHit);
  }

  function handlePointerMove(event: PointerEvent): void {
    if (disposed) return;
    const view = typeof window !== "undefined" ? window : null;
    if (event.clientX < 0 || event.clientY < 0
      || (Number(view?.innerWidth) > 0 && event.clientX >= Number(view?.innerWidth))
      || (Number(view?.innerHeight) > 0 && event.clientY >= Number(view?.innerHeight))) {
      pointerInside = false;
      hideNow();
      return;
    }
    pointerInside = true;
    // 触摸与笔没有悬停意图；触摸移动不应留下悬停入口。
    if (event.pointerType && event.pointerType !== "mouse") {
      hideNow();
      return;
    }
    if (blocked()) {
      hideNow();
      return;
    }
    // 指针在按钮上（closed shadow 重定向到 host）：保持，不做命中也不开始隐藏计时。
    if (isAffordanceTarget(event.target ?? null)) {
      clearHideTimer();
      return;
    }
    pointerX = event.clientX;
    pointerY = event.clientY;
    scheduleFrame();
  }

  function handlePointerLeave(): void {
    pointerInside = false;
    hideNow();
  }

  function handleWindowBlur(): void {
    pointerInside = false;
    hideNow();
  }

  return {
    handlePointerMove,
    handlePointerLeave,
    handleWindowBlur,
    hide: hideNow,
    dispose() {
      if (disposed) return;
      disposed = true;
      hideNow();
      if (frameHandle !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameHandle);
      frameHandle = null;
      framePending = false;
    },
  };
}
