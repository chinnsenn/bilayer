
// [INPUT]: 字幕原文、播放身份、菜单事件与外观/术语表入口。
// [OUTPUT]: 提供字幕右键菜单、键盘入口与焦点归还。
// [POS]: content/ 的字幕动作协调器；冻结菜单打开时的句与媒体身份。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ContextMenuRequestOutcome } from "../../../ui/src/player-menu/contextMenuModel";
import type { PlaybackSession } from "../settingsTypes";
import { copyTextToClipboard } from "./clipboard";
import type { SubtitleEditIntent, SubtitleOverlay, SubtitleRole } from "./overlay";
import type { SiteAdapter } from "./siteAdapter";
import { createSubtitleContextMenu, type CueRequestSnapshot } from "./subtitleContextMenu";
import { createSubtitleHoverEdit } from "./subtitleHoverEdit";

/** 右键瞬间把 overlay 的行关联冻结成可发给后台的快照；只接受非秘密批次与 cue 身份。 */
export function cueRequestSnapshot(value: unknown, session: PlaybackSession | null): CueRequestSnapshot | null {
  if (!session || !value || typeof value !== "object") return null;
  const ref = value as Record<string, unknown>;
  if ((ref.task !== "translation" && ref.task !== "annotation") || typeof ref.batchId !== "string" || !ref.batchId) return null;
  const cueId = typeof ref.cueId === "string" && ref.cueId ? ref.cueId : null;
  const relatedRaw = ref.related;
  let related: CueRequestSnapshot["related"];
  if (relatedRaw && typeof relatedRaw === "object") {
    const entry = relatedRaw as Record<string, unknown>;
    if (entry.task === "annotation" && typeof entry.batchId === "string" && entry.batchId) {
      related = { task: "annotation", batchId: entry.batchId,
        cueId: typeof entry.cueId === "string" && entry.cueId ? entry.cueId : null };
    }
  }
  return {
    mediaId: session.mediaId,
    contextKey: session.contextKey,
    task: ref.task,
    batchId: ref.batchId,
    cueId,
    ...(related ? { related } : {}),
  };
}

export interface ContentContextMenuOptions {
  adapter: SiteAdapter;
  overlay: Pick<
    SubtitleOverlay,
    | "getContextTarget"
    | "getContextTexts"
    | "isEditAffordanceTarget"
    | "isEditAffordanceCorridor"
    | "showEditAffordance"
    | "hideEditAffordance"
    | "setEditIntentHandler"
    | "setContextMenuHandler"
    | "restoreContextFocus"
  >;
  getSession(): PlaybackSession | null;
  getContextKey(): string;
  isDisposed(): boolean;
  isAppearanceEditActive(): boolean;
  enterAppearanceEdit(role: SubtitleRole): void;
  canAddGlossary?(): boolean;
  addGlossary?(sourceText: string): Promise<boolean>;
  send<T = unknown>(message: unknown): Promise<T>;
  text(key: string): string;
}

export interface ContentContextMenuController {
  closeMenu(): void;
  hideHover(): void;
  syncContext(contextKey: string): void;
  onAppearanceEditState(active: boolean): void;
  attachListeners(): () => void;
  dispose(): void;
}

export function createContentContextMenu({
  adapter,
  overlay,
  getSession,
  getContextKey,
  isDisposed,
  isAppearanceEditActive,
  enterAppearanceEdit,
  canAddGlossary,
  addGlossary,
  send,
  text,
}: ContentContextMenuOptions): ContentContextMenuController {
  // 菜单自己关闭时只有焦点原本在菜单内才把焦点还给字幕行；请求成功跳抽屉时不抢焦点。
  let suppressContextFocusRestore = false;
  let contextMenuContextKey = "";
  let hoverContextKey = getContextKey();

  async function openCueRequest(request: CueRequestSnapshot): Promise<ContextMenuRequestOutcome> {
    const response = await send<{ ok?: boolean; errorCode?: string }>({
      type: "BILAYER_OPEN_CUE_DIAGNOSTICS",
      ...request,
    }).catch(() => null);
    if (response?.ok === true) {
      // 抽屉接管焦点：关闭菜单不把焦点抢回字幕行。
      suppressContextFocusRestore = true;
      contextMenu.close();
      return "opened";
    }
    if (response?.errorCode === "context_changed") return "stale";
    if (response?.errorCode === "not_found" || response?.errorCode === "ambiguous") return "unavailable";
    return "failed";
  }

  const contextMenu = createSubtitleContextMenu({
    adapter,
    copy: copyTextToClipboard,
    viewRequest: (request) => openCueRequest(request),
    addGlossary: async (snapshot) => {
      const session = getSession();
      if (!session || session.mediaId !== snapshot.mediaId || session.contextKey !== snapshot.contextKey) return false;
      if (!await addGlossary?.(snapshot.sourceText)) return false;
      suppressContextFocusRestore = true;
      contextMenu.close();
      return true;
    },
    onAppearanceEdit: (role) => {
      if (contextMenu.opened) contextMenu.close();
      enterAppearanceEdit(role);
    },
    onClosed: (hadFocus) => {
      if (hadFocus && !suppressContextFocusRestore) overlay.restoreContextFocus();
      suppressContextFocusRestore = false;
    },
  });

  // 悬停按钮只发 enter 意图；未调整时由这里接回现有 enter，调整中则由 playerAppearanceEdit 接管同一处理器。
  const enterOnPlayerIntent = (intent: SubtitleEditIntent): void => {
    if (intent.type !== "enter") return;
    if (contextMenu.opened) contextMenu.close();
    enterAppearanceEdit(intent.role);
  };
  overlay.setEditIntentHandler(enterOnPlayerIntent);

  const hoverEdit = createSubtitleHoverEdit({
    getContextTarget: (clientX, clientY) => overlay.getContextTarget(clientX, clientY),
    isAffordanceTarget: (target) => overlay.isEditAffordanceTarget(target),
    isInAffordanceCorridor: (clientX, clientY) => overlay.isEditAffordanceCorridor?.(clientX, clientY) ?? false,
    showAffordance: (role, label) => overlay.showEditAffordance(role, label),
    hideAffordance: () => overlay.hideEditAffordance(),
    label: () => text("appearanceEditHover"),
    blocked: () => isAppearanceEditActive() || contextMenu.opened,
  });

  const onHoverPointerMove = (event: Event): void => {
    hoverEdit.handlePointerMove(event as PointerEvent);
  };

  const onHoverPointerLeave = (event?: Event): void => {
    const target = event?.target;
    if (target && target !== document && target !== document.documentElement) return;
    hoverEdit.handlePointerLeave();
  };
  const onHoverWindowBlur = (): void => hoverEdit.handleWindowBlur();
  const onHoverPointerOut = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (pointer.relatedTarget != null) return;
    const target = pointer.target;
    const view = typeof window !== "undefined" ? window : null;
    const width = Number(view?.innerWidth) || 0;
    const height = Number(view?.innerHeight) || 0;
    const hasCoords = typeof pointer.clientX === "number" && typeof pointer.clientY === "number";
    const outsideViewport = hasCoords && (
      pointer.clientX <= 0 || pointer.clientY <= 0
      || (width > 0 && pointer.clientX >= width)
      || (height > 0 && pointer.clientY >= height)
    );
    if (!outsideViewport && target && target !== document && target !== document.documentElement) return;
    hoverEdit.handlePointerLeave();
  };

  /** closed ShadowRoot 在宿主外只暴露 host；composedPath 内可命中它才视为菜单内部。 */
  function eventInsideContextMenu(event: Event): boolean {
    const host = contextMenu.getHost();
    if (!host) return false;
    if (event.target === host) return true;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.includes(host);
  }

  /** 指针与键盘共用唯一打开路径；键盘坐标来自 overlay 焦点行的盒中心。 */
  function openContextMenuAt(
    target: { role: SubtitleRole; request?: unknown },
    clientX: number,
    clientY: number,
  ): boolean {
    const texts = overlay.getContextTexts();
    const session = getSession();
    const sourceText = session?.firstSubtitleOnTop === false ? texts.secondary : texts.primary;
    const glossary = canAddGlossary?.() && session && sourceText.trim()
      ? { sourceText, mediaId: session.mediaId, contextKey: session.contextKey } : undefined;
    if (!contextMenu.open({
      clientX,
      clientY,
      role: target.role,
      primary: texts.primary,
      secondary: texts.secondary,
      request: cueRequestSnapshot(target.request, getSession()),
      ...(glossary ? { glossary } : {}),
    })) return false;
    contextMenuContextKey = getContextKey();
    hoverEdit.hide();
    return true;
  }

  overlay.setContextMenuHandler((intent) => {
    if (isDisposed()) return;
    openContextMenuAt(intent, intent.clientX, intent.clientY);
  });

  function onContextMenu(event: Event): void {
    if (isDisposed()) return;
    const mouse = event as MouseEvent;
    if (typeof mouse.clientX !== "number" || typeof mouse.clientY !== "number") return;
    const target = overlay.getContextTarget(mouse.clientX, mouse.clientY);
    if (!target) return;
    // 只在字幕行上接管；空白处完全放行站点原生菜单。
    event.preventDefault();
    event.stopPropagation();
    openContextMenuAt(target, mouse.clientX, mouse.clientY);
  }

  function onContextMenuPointerDown(event: Event): void {
    if (!contextMenu.opened || eventInsideContextMenu(event)) return;
    contextMenu.close();
  }

  function onContextMenuKeyDown(event: KeyboardEvent): void {
    if (!contextMenu.opened || event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    contextMenu.close();
  }

  function onContextMenuScroll(): void {
    if (contextMenu.opened) contextMenu.close();
    hoverEdit.hide();
  }

  function attachListeners(): () => void {
    hoverContextKey = getContextKey();
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("pointerdown", onContextMenuPointerDown, true);
    document.addEventListener("keydown", onContextMenuKeyDown, true);
    document.addEventListener("pointermove", onHoverPointerMove, { passive: true, capture: true });
    document.addEventListener("pointerleave", onHoverPointerLeave, false);
    document.addEventListener("pointerout", onHoverPointerOut, true);
    window.addEventListener("blur", onHoverWindowBlur);
    window.addEventListener("scroll", onContextMenuScroll, true);
    return () => {
      document.removeEventListener("contextmenu", onContextMenu, true);
      document.removeEventListener("pointerdown", onContextMenuPointerDown, true);
      document.removeEventListener("keydown", onContextMenuKeyDown, true);
      document.removeEventListener("pointermove", onHoverPointerMove, { capture: true });
      document.removeEventListener("pointerleave", onHoverPointerLeave, false);
      document.removeEventListener("pointerout", onHoverPointerOut, true);
      window.removeEventListener("blur", onHoverWindowBlur);
      window.removeEventListener("scroll", onContextMenuScroll, true);
    };
  }

  function syncContext(contextKey: string): void {
    if (contextKey !== hoverContextKey) {
      hoverContextKey = contextKey;
      hoverEdit.hide();
    }
    if (contextMenu.opened && contextKey !== contextMenuContextKey) contextMenu.close();
  }

  function onAppearanceEditState(active: boolean): void {
    // 调整模式内意图归 playerAppearanceEdit；退出后恢复「悬停按钮 → 进入」的唯一桥接。
    if (active) {
      if (contextMenu.opened) contextMenu.close();
      hoverEdit.hide();
    } else overlay.setEditIntentHandler(enterOnPlayerIntent);
  }

  function dispose(): void {
    hoverEdit.dispose();
    contextMenu.dispose();
  }

  return {
    closeMenu: () => contextMenu.close(),
    hideHover: () => hoverEdit.hide(),
    syncContext,
    onAppearanceEditState,
    attachListeners,
    dispose,
  };
}
