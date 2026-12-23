import type { SubtitleToggle, SubtitleToggleController, SubtitleToggleState } from "./siteAdapter";

export interface SubtitleToggleDeps {
  pageWindow: Window & typeof globalThis;
  pageDocument: Document;
  getPlayerRoot(): Element | null;
}

export interface YouTubeSubtitleToggle extends SubtitleToggle {
  dispose(): void;
}

export function createYouTubeSubtitleToggle({
  pageWindow,
  pageDocument,
  getPlayerRoot
}: SubtitleToggleDeps): YouTubeSubtitleToggle {
  let callback: (() => void) | null = null;
  let active = false;
  let disposed = false;
  let claimedKey: { code: string; key: string } | null = null;

  // adapter 构造时同步安装，绑定前放行；领取后的完整按键序列只切换一次。
  pageWindow.addEventListener("keydown", onKeyDown, { capture: true });
  pageWindow.addEventListener("keypress", onKeyPress, { capture: true });
  pageWindow.addEventListener("keyup", onKeyUp, { capture: true });
  pageWindow.addEventListener("blur", onBlur, { capture: true });

  function bind(options: { onToggleVisibility(): void }): SubtitleToggleController {
    callback = options.onToggleVisibility;
    return {
      update(next: SubtitleToggleState) {
        if (!disposed) active = next.active;
      },
      dispose() {
        active = false;
        callback = null;
      }
    };
  }

  function matchesClaimedKey(event: KeyboardEvent): boolean {
    return claimedKey !== null && ((claimedKey.code !== "" && event.code === claimedKey.code)
      || event.key.toLowerCase() === claimedKey.key);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (matchesClaimedKey(event)) {
      if (event.repeat) swallow(event);
      return;
    }
    if (!active || !callback) return;
    // 长按的后续重复事件不切换；第一个非重复事件已经完成一次切换。
    if (event.repeat) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.isComposing || event.keyCode === 229 || event.key === "Process") return;
    if (event.key.toLowerCase() !== "c") return;
    if (contextMenuHostInPath(event)) {
      // closed ShadowRoot 外只暴露 host；吞掉 YouTube 的 c 快捷键，但不切换 Bilayer 字幕。
      claimedKey = { code: event.code || "", key: event.key.toLowerCase() };
      swallow(event);
      return;
    }
    if (!inPlayerContext(event) || editTargetInPath(event)) return;
    claimedKey = { code: event.code || "", key: event.key.toLowerCase() };
    swallow(event);
    callback();
  }

  function onKeyPress(event: KeyboardEvent): void {
    if (matchesClaimedKey(event)) swallow(event);
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (!matchesClaimedKey(event)) return;
    // 关停后仍消费已领取手势的残余事件，下一次按键恢复原生行为。
    swallow(event);
    claimedKey = null;
  }

  function onBlur(): void {
    claimedKey = null;
  }

  function swallow(event: Event): void {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function inPlayerContext(event: Event): boolean {
    const root = getPlayerRoot();
    if (!root) return false;
    for (const target of eventPath(event)) {
      if (target === root || root.contains(target as Node)) return true;
    }
    const focused = pageDocument.activeElement;
    return Boolean(focused && (focused === root || root.contains(focused)));
  }

  function contextMenuHostInPath(event: Event): boolean {
    return eventPath(event).some((target) => {
      const element = target as Element;
      return element.nodeType === 1 && element.getAttribute("id") === "bilayer-subtitle-context-menu";
    });
  }

  function editTargetInPath(event: Event): boolean {
    for (const target of eventPath(event)) {
      const element = target as Element;
      if (element.nodeType !== 1) continue;
      const tag = element.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if ((element as HTMLElement).isContentEditable || element.getAttribute("role") === "textbox") return true;
      // closed ShadowRoot 只暴露宿主；面板及入口的快捷键交给各自控件。
      if (element.hasAttribute("data-bilayer-player-settings") ||
          element.hasAttribute("data-bilayer-player-settings-button") ||
          element.hasAttribute("data-bilayer-player-quick-menu-portal")) return true;
    }
    return false;
  }

  function eventPath(event: Event): EventTarget[] {
    const path = event.composedPath();
    return path.length ? path : event.target ? [event.target] : [];
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    active = false;
    callback = null;
    claimedKey = null;
    pageWindow.removeEventListener("keydown", onKeyDown, { capture: true });
    pageWindow.removeEventListener("keypress", onKeyPress, { capture: true });
    pageWindow.removeEventListener("keyup", onKeyUp, { capture: true });
    pageWindow.removeEventListener("blur", onBlur, { capture: true });
  }

  return { bind, dispose };
}
