
import { isLineElement, readClientRect, type SubtitleLine } from "./overlayTemplate";
import type { SubtitleContextIntent, SubtitleLineLabels, SubtitleRole } from "./overlayTypes";

/** roving 索引按可见行顺序推进；越界夹住，空列表返回 -1。 */
export function stepRovingIndex(current: number, length: number, direction: -1 | 1): number {
  if (length <= 0) return -1;
  const base = current >= 0 && current < length ? current : direction > 0 ? -1 : 0;
  return Math.min(length - 1, Math.max(0, base + direction));
}

export interface OverlayFocusDeps {
  host: HTMLElement;
  primaryContainer: HTMLElement;
  secondaryContainer: HTMLElement;
  isUnmounted: () => boolean;
  isEditing: () => boolean;
  getEditRole: () => SubtitleRole;
  onLineEditKeyDown: (event: KeyboardEvent, line: SubtitleLine) => void;
}

export interface OverlayFocusController {
  bind(): void;
  hasShadowFocus(): boolean;
  shadowFocused(): boolean;
  syncRovingTabindex(hadFocus?: boolean): void;
  restoreAfterEditExit(): void;
  restoreContextFocus(): void;
  setLineLabels(labels: SubtitleLineLabels): void;
  setContextMenuHandler(handler: ((intent: SubtitleContextIntent) => void) | null): void;
  reset(): void;
}

export function createOverlayFocusController({
  host,
  primaryContainer,
  secondaryContainer,
  isUnmounted,
  isEditing,
  getEditRole,
  onLineEditKeyDown,
}: OverlayFocusDeps): OverlayFocusController {
  let contextMenuHandler: ((intent: SubtitleContextIntent) => void) | null = null;
  let contextFocusLine: SubtitleLine | null = null;
  let contextShadowFocused = false;
  let contextFocusOnHost = false;
  let lineLabels: SubtitleLineLabels = { primary: "", secondary: "" };

  function lineRole(line: SubtitleLine): SubtitleRole | null {
    if (line.parentElement === primaryContainer) return "primary";
    if (line.parentElement === secondaryContainer) return "secondary";
    return null;
  }

  function containerLines(role: SubtitleRole): SubtitleLine[] {
    const container = role === "primary" ? primaryContainer : secondaryContainer;
    const lines: SubtitleLine[] = [];
    for (let index = 0; index < container.children.length; index++) {
      const child = container.children[index];
      if (child && isLineElement(child)) lines.push(child as SubtitleLine);
    }
    return lines;
  }

  function allLines(): SubtitleLine[] {
    return [...containerLines("primary"), ...containerLines("secondary")];
  }

  /** 可见行 = 容器未隐藏且有非空正文；空行与占位行不进入键盘焦点。 */
  function visibleLines(): SubtitleLine[] {
    return allLines().filter((line) => {
      const role = lineRole(line);
      if (!role) return false;
      const container = role === "primary" ? primaryContainer : secondaryContainer;
      return container.hidden !== true && Boolean(line.__cueText && line.__cueText.trim());
    });
  }

  /** 调整模式内只有选中角色参与 roving；其余时间两行都参与。 */
  function focusableLines(): SubtitleLine[] {
    return visibleLines().filter((line) => !isEditing() || lineRole(line) === getEditRole());
  }

  function setLineTabIndex(line: SubtitleLine, value: number): void {
    if (typeof line.setAttribute === "function") line.setAttribute("tabindex", String(value));
  }

  /** cue 消失后的焦点归属：host 只接收程序化焦点，tabindex=-1 不进入 Tab 顺序。 */
  function focusOverlayHost(): void {
    contextShadowFocused = false;
    contextFocusOnHost = true;
    const focusableHost = host as HTMLElement & { focus?: () => void };
    if (typeof focusableHost.focus === "function") focusableHost.focus();
  }

  function moveDomFocus(line: SubtitleLine | null): void {
    if (!line) return;
    const focusable = line as SubtitleLine & { focus?: () => void };
    if (typeof focusable.focus === "function") {
      contextFocusOnHost = false;
      contextShadowFocused = true;
      focusable.focus();
    }
  }

  function shadowFocused(): boolean {
    return contextShadowFocused || contextFocusOnHost ||
      (typeof document !== "undefined" && document.activeElement === host);
  }

  /** 只有当前焦点行暴露菜单触发器语义；其余行（含占位、隐藏行）清掉角色与可访问名。 */
  function applyLineFocusState(line: SubtitleLine, active: boolean): void {
    setLineTabIndex(line, active ? 0 : -1);
    if (typeof line.setAttribute !== "function") return;
    if (!active) {
      line.removeAttribute("aria-label");
      line.removeAttribute("aria-haspopup");
      line.removeAttribute("role");
      line.removeAttribute("aria-valuemin");
      line.removeAttribute("aria-valuemax");
      line.removeAttribute("aria-valuenow");
      line.removeAttribute("aria-valuetext");
      line.removeAttribute("aria-keyshortcuts");
      return;
    }
    const role = lineRole(line);
    const label = role ? lineLabels[role] : "";
    if (!isEditing()) {
      if (label) line.setAttribute("aria-label", label);
      else line.removeAttribute("aria-label");
      line.setAttribute("aria-haspopup", "menu");
      line.setAttribute("role", "button");
      line.removeAttribute("aria-keyshortcuts");
    } else {
      line.removeAttribute("aria-haspopup");
      line.setAttribute("role", "slider");
      line.setAttribute("aria-keyshortcuts", "Tab");
    }
  }

  /** 同步唯一 tabindex=0 的焦点行；原焦点行被整帧替换时把焦点还给新行或 host。 */
  function syncRovingTabindex(hadFocus = false): void {
    const lines = focusableLines();
    const previous = contextFocusLine;
    const active = previous && lines.includes(previous) ? previous : lines[0] ?? null;
    contextFocusLine = active;
    for (const line of lines) applyLineFocusState(line, line === active);
    for (const line of allLines()) {
      if (!lines.includes(line)) applyLineFocusState(line, false);
    }
    if (!hadFocus || (active === previous && !isEditing())) return;
    if (active) moveDomFocus(active);
    else if (previous) focusOverlayHost();

  }

  function openContextMenuAtLine(line: SubtitleLine | null): void {
    if (!line || !contextMenuHandler) return;
    const role = lineRole(line);
    const rect = readClientRect(line);
    if (!role || !rect) return;
    contextFocusLine = line;
    syncRovingTabindex();
    contextMenuHandler({
      role,
      ...(line.__cueRequest === undefined ? {} : { request: line.__cueRequest }),
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    });
  }

  function onLineKeyDown(event: KeyboardEvent): void {
    if (isUnmounted() || event.defaultPrevented || event.isComposing) return;
    const lines = focusableLines();
    if (!lines.length) return;
    const target = event.target;
    const targetLine = target && typeof target === "object" && isLineElement(target as Element)
      ? target as SubtitleLine
      : null;
    const line = targetLine && lines.includes(targetLine)
      ? targetLine
      : contextFocusLine && lines.includes(contextFocusLine)
        ? contextFocusLine
        : lines[0];
    if (!line) return;
    if (isEditing()) {
      onLineEditKeyDown(event, line);
      return;
    }
    const direction: -1 | 1 | 0 = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (direction) {
      const index = lines.indexOf(line);
      const next = stepRovingIndex(index, lines.length, direction);
      if (next !== index) {
        event.preventDefault();
        contextFocusLine = lines[next] ?? line;
        syncRovingTabindex();
        moveDomFocus(contextFocusLine);
      }
      return;
    }
    if (event.key === "Enter" || event.key === " "
      || (event.key === "F10" && event.shiftKey) || event.key === "ContextMenu" || event.key === "Apps") {
      event.preventDefault();
      event.stopPropagation();
      openContextMenuAtLine(line);
    }
  }

  function bindRoleKeyboard(container: HTMLElement): void {
    if (typeof container.addEventListener !== "function") return;
    container.addEventListener("keydown", (event) => onLineKeyDown(event as KeyboardEvent));
    container.addEventListener("focusin", () => { contextShadowFocused = true; });
    container.addEventListener("focusout", () => { contextShadowFocused = false; });
  }

  return {
    bind() {
      // 用户把焦点移出 host 后不再把下一帧可见行当成“回到字幕”；仅宿主真实失焦时清除。
      if (typeof host.addEventListener === "function") {
        host.addEventListener("focusout", () => { contextFocusOnHost = false; });
      }
      bindRoleKeyboard(primaryContainer);
      bindRoleKeyboard(secondaryContainer);
    },

    hasShadowFocus() {
      return contextShadowFocused || contextFocusOnHost;
    },

    shadowFocused,

    syncRovingTabindex,

    restoreAfterEditExit() {
      if (contextFocusLine) moveDomFocus(contextFocusLine);
      else focusOverlayHost();
    },

    restoreContextFocus() {
      if (isUnmounted() || isEditing()) return;
      syncRovingTabindex(false);
      if (contextFocusLine) moveDomFocus(contextFocusLine);
      else focusOverlayHost();
    },

    setLineLabels(labels: SubtitleLineLabels) {
      lineLabels = { primary: labels.primary, secondary: labels.secondary };
      syncRovingTabindex(false);
    },

    setContextMenuHandler(handler: ((intent: SubtitleContextIntent) => void) | null) {
      contextMenuHandler = handler;
    },

    reset() {
      contextMenuHandler = null;
      contextFocusLine = null;
      contextShadowFocused = false;
      contextFocusOnHost = false;
    },
  };
}
