// [INPUT]: 冻结字幕原文、句关联与播放器几何。
// [OUTPUT]: 提供复制、诊断、术语表新增与外观调整菜单。
// [POS]: content/ 的字幕菜单挂载器，菜单键盘交互由共用 Vue 组件实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createApp, h, type App } from "vue";
import I18NextVue from "i18next-vue";
import { translator } from "../i18n";
import BlThemeRoot from "../../../ui/src/components/soft/BlThemeRoot.vue";
import SubtitleContextMenu from "../../../ui/src/player-menu/SubtitleContextMenu.vue";
import {
  buildContextMenuEntries,
  clampContextMenuPosition,
  type ContextMenuRequestOutcome,
} from "../../../ui/src/player-menu/contextMenuModel";
import { projectPlayerFrame } from "../../../ui/src/player-menu/projection";
import css from "../../../ui/src/styles/player-soft.css?inline";
import type { SubtitleRole } from "./overlay";
import type { SiteAdapter } from "./siteAdapter";

const HOST_ID = "bilayer-subtitle-context-menu";
const MENU_WIDTH = 224;
const ITEM_HEIGHT = 40;
const SEPARATOR_HEIGHT = 6;
const MENU_PADDING = 10;
const STATUS_RESERVE = 24;
const EDGE_MARGIN = 8;

export interface CueRequestSnapshot {
  mediaId: string;
  contextKey: string;
  task: "translation" | "annotation";
  batchId: string;
  cueId: string | null;
  related?: { task: "annotation"; batchId: string; cueId: string | null };
}

export interface GlossaryCueSnapshot { sourceText: string; mediaId: string; contextKey: string }

export interface SubtitleContextMenuRequest {
  clientX: number;
  clientY: number;
  role: SubtitleRole;
  primary: string;
  secondary: string;
  request: CueRequestSnapshot | null;
  glossary?: GlossaryCueSnapshot;
}

export interface SubtitleContextMenuOptions {
  adapter: SiteAdapter;
  copy(text: string): Promise<boolean>;
  viewRequest(request: CueRequestSnapshot): Promise<ContextMenuRequestOutcome>;
  /** 调整菜单命中的字幕行外观；调用方负责关菜单并进入调整。 */
  onAppearanceEdit(role: SubtitleRole): void;
  addGlossary?(snapshot: GlossaryCueSnapshot): Promise<boolean>;
  /** 关闭后回调：hadFocus 表示关闭前焦点在菜单内，调用方据此把焦点还给字幕行。 */
  onClosed?(hadFocus: boolean): void;
}

export interface SubtitleContextMenu {
  open(request: SubtitleContextMenuRequest): boolean;
  close(): void;
  dispose(): void;
  readonly opened: boolean;
  /** 外点判定用：closed shadow 在宿主外只暴露这个元素。 */
  getHost(): HTMLElement | null;
}

export function createSubtitleContextMenu({
  adapter,
  copy,
  viewRequest,
  onAppearanceEdit,
  addGlossary,
  onClosed,
}: SubtitleContextMenuOptions): SubtitleContextMenu {
  let host: HTMLElement | null = null;
  let app: App | null = null;
  let opened = false;
  let disposed = false;

  /** 关闭并移除菜单；返回关闭前焦点是否在菜单内（closed shadow 在宿主外只暴露 host）。 */
  function closeInternal(): boolean {
    if (!opened && !host) return false;
    const hadFocus = typeof document !== "undefined" && host !== null && document.activeElement === host;
    app?.unmount();
    host?.remove();
    app = null;
    host = null;
    opened = false;
    return hadFocus;
  }

  function close(): void {
    if (!opened && !host) return;
    onClosed?.(closeInternal());
  }

  function open(request: SubtitleContextMenuRequest): boolean {
    if (disposed) return false;
    closeInternal();
    const parent = adapter.geometry.getMountTarget();
    const snapshot = adapter.geometry.getFrame();
    const bounds = snapshot.playerBounds ?? snapshot.frame;
    if (!parent || !bounds || !(bounds.width > 0) || !(bounds.height > 0)) return false;
    const player = parent as HTMLElement;
    const rect = player.getBoundingClientRect?.();
    if (!rect) return false;
    const projection = projectPlayerFrame({
      bounds,
      playerRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      offsetWidth: player.offsetWidth,
      offsetHeight: player.offsetHeight,
      coordinateSpace: adapter.geometry.coordinateSpace,
    });
    const entries = buildContextMenuEntries(request.primary, request.secondary);
    const pointer = { x: projection.x(request.clientX), y: projection.y(request.clientY) };
    const playerBounds = { width: projection.width, height: projection.height };
    const menu = {
      width: MENU_WIDTH,
      height: (entries.length + 1 + (request.glossary ? 1 : 0)) * ITEM_HEIGHT + SEPARATOR_HEIGHT + MENU_PADDING + STATUS_RESERVE,
    };
    const position = clampContextMenuPosition(
      pointer,
      menu,
      { left: 0, top: 0, width: projection.width, height: projection.height },
      EDGE_MARGIN,
    );
    const created = document.createElement("div");
    created.id = HOST_ID;
    const playerSpace = adapter.geometry.coordinateSpace === "player";
    Object.assign(created.style, {
      position: playerSpace ? "absolute" : "fixed",
      left: `${projection.left}px`,
      top: `${projection.top}px`,
      width: `${projection.width}px`,
      height: `${projection.height}px`,
      zIndex: "2147483647",
      pointerEvents: "none",
      contain: "layout style paint",
    });
    const shadow = created.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = css;
    shadow.append(style);
    const root = document.createElement("div");
    shadow.append(root);
    app = createApp({
      render: () =>
        h(BlThemeRoot, { surface: "video" }, {
          default: () =>
            h(SubtitleContextMenu, {
              entries,
              position,
              pointer,
              bounds: playerBounds,
              copy,
              viewRequest: () => request.request ? viewRequest(request.request) : Promise.resolve("unavailable"),
              adjustAppearance: () => onAppearanceEdit(request.role),
              ...(request.glossary && addGlossary ? { addGlossary: () => addGlossary(request.glossary!) } : {}),
              close: () => close(),
            }),
        }),
    });
    app.use(I18NextVue, { i18next: translator.instance });
    app.mount(root);
    parent.append(created);
    host = created;
    opened = true;
    return true;
  }

  return {
    open,
    close,
    dispose() {
      if (disposed) return;
      closeInternal();
      disposed = true;
    },
    get opened() {
      return opened;
    },
    getHost() {
      return host;
    },
  };
}
