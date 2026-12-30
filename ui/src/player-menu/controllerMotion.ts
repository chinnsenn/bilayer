// [INPUT]: 依赖 window 媒体查询、锚点读取器与阶段事件卸载回调。
// [OUTPUT]: 导出 createMenuMotionController 与 EXIT_FALLBACK_MS。
// [POS]: ui/src/player-menu 的指针进退场动效与退场层托管子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { App } from "vue";

/** CSS 退场未派发 transitionend 时的清理上限。 */
export const EXIT_FALLBACK_MS = 210;

export interface MenuMotionDeps {
  win: Window;
  getAnchor(): Element | null;
  getPortal(): HTMLElement | null;
  getStage(): HTMLElement | null;
  onDetachStage(stage: HTMLElement): void;
}

export interface MenuMotionController {
  prefersReducedMotion(): boolean;
  panelElement(stage?: HTMLElement | null): HTMLElement | null;
  armPointerEntrance(viaPointer: boolean): void;
  beginPointerEntrance(): void;
  cancelPointerMotion(): void;
  shouldAnimateClose(animate: boolean, lastInput: "keyboard" | "pointer" | "none", disposed: boolean): boolean;
  retireLayer(
    exitingPortal: HTMLElement,
    exitingStage: HTMLElement,
    exitingPanel: HTMLElement,
    exitingApp: App | null,
  ): void;
  reset(): void;
  flushExits(): void;
}

export function createMenuMotionController(deps: MenuMotionDeps): MenuMotionController {
  const { win } = deps;
  let pointerMotion = false;
  let motionStarted = false;
  /** 逻辑关闭后等待退场的层；dispose/pagehide 同步终结全部记录。 */
  const exitCleanups = new Set<() => void>();

  function prefersReducedMotion(): boolean {
    return win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  }

  function panelElement(stage = deps.getStage()): HTMLElement | null {
    return (stage?.firstElementChild?.firstElementChild as HTMLElement | null) ?? null;
  }

  function setPanelTransformOrigin(panel: HTMLElement): void {
    const anchor = deps.getAnchor();
    const rawAnchor = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
    const anchorRect = rawAnchor && rawAnchor.width > 0 && rawAnchor.height > 0 ? rawAnchor : null;
    const panelRect = panel.getBoundingClientRect();
    const scaleX = panel.offsetWidth ? panelRect.width / panel.offsetWidth : 1;
    const scaleY = panel.offsetHeight ? panelRect.height / panel.offsetHeight : 1;
    panel.style.transformOrigin = anchorRect
      ? `${(anchorRect.left + anchorRect.width / 2 - panelRect.left) / scaleX}px ${(anchorRect.top + anchorRect.height / 2 - panelRect.top) / scaleY}px`
      : "50% 100%";
  }

  /** 动画真实 panel 内层；stage 与 portal 的定位职责不变。 */
  function beginPointerEntrance(): void {
    const stage = deps.getStage();
    if (!pointerMotion || motionStarted || !stage || deps.getPortal()?.style.visibility !== "visible") return;
    const panel = panelElement(stage);
    if (!panel) return;
    setPanelTransformOrigin(panel);
    stage.setAttribute("data-menu-motion", "pointer");
    stage.setAttribute("data-menu-state", "entering");
    panel.getBoundingClientRect();
    stage.setAttribute("data-menu-state", "open");
    motionStarted = true;
  }

  function cancelPointerMotion(): void {
    const stage = deps.getStage();
    if (pointerMotion && stage) {
      pointerMotion = false;
      stage.removeAttribute("data-menu-motion");
      stage.removeAttribute("data-menu-state");
    }
  }

  function retireLayer(
    exitingPortal: HTMLElement,
    exitingStage: HTMLElement,
    exitingPanel: HTMLElement,
    exitingApp: App | null,
  ): void {
    exitingPortal.inert = true;
    exitingPortal.setAttribute("aria-hidden", "true");
    exitingPortal.removeAttribute("id");
    exitingPortal.removeAttribute("data-bilayer-player-quick-menu-portal");
    exitingStage.inert = true;
    exitingStage.setAttribute("aria-hidden", "true");
    exitingStage.style.pointerEvents = "none";
    deps.onDetachStage(exitingStage);
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === exitingPanel && event.propertyName === "opacity") finish();
    };
    const finish = () => {
      if (!exitCleanups.delete(finish)) return;
      clearTimeout(timer);
      exitingPanel.removeEventListener("transitionend", onTransitionEnd);
      exitingApp?.unmount();
      exitingPortal.remove();
    };
    exitCleanups.add(finish);
    exitingPanel.addEventListener("transitionend", onTransitionEnd);
    const timer = setTimeout(finish, EXIT_FALLBACK_MS);
    exitingStage.setAttribute("data-menu-state", "leaving");
  }

  return {
    prefersReducedMotion,
    panelElement,
    armPointerEntrance(viaPointer) {
      pointerMotion = viaPointer && !prefersReducedMotion();
      motionStarted = false;
    },
    beginPointerEntrance,
    cancelPointerMotion,
    shouldAnimateClose(animate, lastInput, disposed) {
      return animate && pointerMotion && motionStarted && lastInput !== "keyboard"
        && !disposed && !prefersReducedMotion();
    },
    retireLayer,
    reset() {
      pointerMotion = false;
      motionStarted = false;
    },
    flushExits() {
      for (const finish of exitCleanups) finish();
    },
  };
}
