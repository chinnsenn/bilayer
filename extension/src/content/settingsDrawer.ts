// [INPUT]: 后台授权 URL、播放器视口边界与受信 iframe 事件。
// [OUTPUT]: 提供窗口级设置抽屉、字幕避让量与编辑通知。
// [POS]: content/ 的抽屉宿主；精确核验 iframe、扩展 origin 与关闭焦点。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  SETTINGS_DRAWER_MOTION_DURATION_MS,
  SETTINGS_DRAWER_MOTION_EASING,
} from "../settingsDrawerMotion";
import type { GeometryFrame } from "./siteAdapter";
import type { DocumentWithWebkitFullscreen } from "./types";
import { DRAWER_GLOSSARY_EDIT } from "../glossary";
import {
  DRAWER_APPEARANCE_EDIT, DRAWER_APPEARANCE_STATE,
  type DrawerAppearanceAction, type DrawerAppearanceState,
} from "../appearanceEdit";

/** 父页面 → iframe：复用已开面板时只切分组，不重载，草稿得以保留。 */
const SETTINGS_DRAWER_SELECT = "BILAYER_SETTINGS_DRAWER_SELECT";
/** iframe → 父页面：精确匹配frame与扩展origin，inputMode只影响关闭呈现。 */
const SETTINGS_DRAWER_CLOSE = "BILAYER_SETTINGS_DRAWER_CLOSE";
/** iframe → 父页面：设置页已安装消息监听。 */
const SETTINGS_DRAWER_READY = "BILAYER_SETTINGS_DRAWER_READY";
/** 测试与宿主诊断用的稳定 host id。 */
const SETTINGS_DRAWER_HOST_ID = "bilayer-settings-drawer";

const MIN_WIDTH = 360;
const MAX_WIDTH = 504;
const EDGE_GAP = 16;
const COMPACT_WIDTH = 680;
const DRAWER_Z_INDEX = "2147483647";
// 自定义协议的 URL.origin 在部分引擎为 "null"；扩展协议本身是可信边界，按 scheme + host 还原。
const EXTENSION_SCHEMES = Object.freeze(["chrome-extension:", "moz-extension:", "safari-web-extension:"]);

const DRAWER_STYLE = `
:host { all: initial; }
.sheet {
  position: absolute; inset: 0; overflow: hidden; border-radius: 16px;
  --drawer-slide: 24px;
  --drawer-rise: 0px;
  display: flex; pointer-events: auto;
  box-shadow: 0 0 0 1px rgb(91 111 135 / 22%), 0 12px 40px rgb(8 18 34 / 24%);
  animation: bilayer-settings-drawer-in ${SETTINGS_DRAWER_MOTION_DURATION_MS}ms ${SETTINGS_DRAWER_MOTION_EASING} both;
}
:host([data-state="closing"]) .sheet {
  pointer-events: none;
  animation: bilayer-settings-drawer-out ${SETTINGS_DRAWER_MOTION_DURATION_MS}ms ${SETTINGS_DRAWER_MOTION_EASING} both;
}
.frame { width: 100%; height: 100%; border: 0; display: block; background: transparent; }
.close {
  position: absolute; top: 8px; right: 8px; width: 32px; height: 32px;
  display: grid; place-items: center; padding: 0;
  border: 0; border-radius: 999px; cursor: pointer;
  background: rgb(0 0 0 / 0.55); color: #fff;
  font: 18px/1 system-ui, sans-serif;
}
.close:hover { background: rgb(0 0 0 / 0.75); }
.close:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .sheet,
  :host([data-state="closing"]) .sheet { animation: none; }
}
@media (max-width: 980px) { .sheet { --drawer-slide: 100%; } }
:host([data-layout="edge"]) .sheet { border-radius: 0; }
:host([data-layout="bottom"]) .sheet {
  border-radius: 16px 16px 0 0; --drawer-slide: 0px; --drawer-rise: 100%;
}
@keyframes bilayer-settings-drawer-in { from { opacity: 0; transform: translate(var(--drawer-slide), var(--drawer-rise)); } to { opacity: 1; transform: none; } }
@keyframes bilayer-settings-drawer-out { from { opacity: 1; transform: none; } to { opacity: 0; transform: translate(var(--drawer-slide), var(--drawer-rise)); } }
`;

export interface SettingsDrawerOptions {
  /** 宿主授权后的完整设置页URL；原样交给iframe，不重拼query或丢弃token hash。 */
  getUrl(tab?: string): string;
  /** 播放器在视口内的边界，独立于字幕挂载坐标系。 */
  getPlayerBounds?(): GeometryFrame | null;
  onInsetChange?(right: number): void;
  /** 宿主关闭按钮文案；缺省不渲染额外按钮，交给设置页自己关闭。 */
  closeLabel?(): string;
  pageWindow?: Window;
  pageDocument?: Document;
  /** 首次打开抽屉后回调一次。 */
  onOpen?(): void;
  /** 真正关闭（含dispose）回调一次供宿主撤销授权；内部全屏重挂不算关闭。 */
  onClose?(): void;
  /** 宿主可用闭合 ShadowRoot 所持句柄恢复精确 opener 焦点；返回 true 表示已处理。 */
  restoreFocus?(opener: HTMLElement | null): boolean;
  /** 外观入口只切content本地模式，不承载持久化写入。 */
  onAppearanceEdit?(action: DrawerAppearanceAction): void;
  onGlossaryEdit?(action: "enter" | "exit"): void;
}

export interface SettingsDrawer {
  /** 首次创建iframe，已打开只发SELECT保留草稿；不可用环境静默不显示。 */
  open(tab?: string): void;
  /** 同步播放器调整模式与选中行，不写持久设置。 */
  setAppearanceState(state: DrawerAppearanceState): void;
  /** 关闭并归焦；指针保留退场，键盘/减少动态效果即时；dispose同步清所有host。 */
  close(): void;
  /** 播放器几何变化时更新面板位置和字幕避让量。 */
  refreshLayout(): void;
  readonly isOpen: boolean;
  /** 终态：之后open/close为空操作，并解除全部监听。 */
  dispose(): void;
}

function extensionOrigin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!EXTENSION_SCHEMES.includes(parsed.protocol) || !parsed.host) return null;
  // Chrome给tuple origin；Firefox/Safari可能序列化为"null"，消息origin仍按scheme+host核验。
  return parsed.origin && parsed.origin !== "null" ? parsed.origin : `${parsed.protocol}//${parsed.host}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return element.isContentEditable === true;
}

function createSettingsDrawer({
  getUrl,
  getPlayerBounds,
  onInsetChange,
  closeLabel,
  pageWindow = window,
  pageDocument = document,
  onOpen,
  onClose,
  onAppearanceEdit,
  onGlossaryEdit,
  restoreFocus,
}: SettingsDrawerOptions): SettingsDrawer {
  let host: HTMLElement | null = null;
  let frame: HTMLIFrameElement | null = null;
  let sheet: HTMLDivElement | null = null;
  let shadow: ShadowRoot | null = null;
  let expectedOrigin: string | null = null;
  let frameUrl = "";
  let invoker: HTMLElement | null = null;
  let frameState: "loading" | "loaded" | "ready" = "loading";
  let pendingSelect: { type: typeof SETTINGS_DRAWER_SELECT; tab: string; url?: string } | undefined;
  let pendingAppearance: DrawerAppearanceState | null = null;
  let disposed = false;
  const exitingHosts = new Set<() => void>();

  /** 标准与Safari vendor全屏元素二选一；补齐只识别标准成员的宿主解析器。 */
  function activeFullscreen(): Element | null {
    const documentWithWebkit = pageDocument as DocumentWithWebkitFullscreen;
    return documentWithWebkit.fullscreenElement ?? documentWithWebkit.webkitFullscreenElement ?? null;
  }

  let pendingLayout: number | null = null;
  let lastInset = 0;

  function publishInset(right: number): void {
    if (right === lastInset) return;
    lastInset = right;
    onInsetChange?.(right);
  }

  function refreshLayout(): void {
    if (!host) return;
    const width = pageDocument.documentElement.clientWidth || pageWindow.innerWidth;
    const height = pageDocument.documentElement.clientHeight || pageWindow.innerHeight;
    if (!width || !height) return;
    const player = getPlayerBounds?.();
    const bottom = width <= COMPACT_WIDTH && height >= COMPACT_WIDTH && height > width;
    const gap = width > COMPACT_WIDTH && height > 480 ? EDGE_GAP : 0;
    const top = bottom ? Math.round(height * 0.46) : gap;
    const right = player ? player.left + player.width : 0;
    // 侧栏贴近推荐区。空间不足时保留可编辑宽度，只让字幕避开被覆盖的部分。
    const preferred = Math.min(MAX_WIDTH, Math.round(width * 0.34));
    const available = Math.floor(width - right - gap * 2);
    const limit = available < 0 ? 432 : available;
    const panelWidth = bottom || width <= MIN_WIDTH + 80 ? width
      : Math.max(MIN_WIDTH, Math.min(preferred, limit));
    const layout = bottom ? "bottom" : gap ? "floating" : "edge";
    const inset = `${top}px ${gap}px ${gap}px auto`;
    const size = `${panelWidth}px`;
    // 公开宿主本身就是静止的面板边界，进退动画只作用于内部 sheet。
    if (host.style.width !== size) host.style.width = size;
    if (host.style.inset !== inset) host.style.inset = inset;
    if (host.getAttribute("data-layout") !== layout) host.setAttribute("data-layout", layout);
    const left = width - gap - panelWidth;
    const overlaps = player && player.top < height - gap && player.top + player.height > top
      && player.left < width - gap && right > left;
    publishInset(overlaps && !bottom ? Math.min(player.width, Math.ceil(right - left)) : 0);
  }

  function scheduleLayout(): void {
    if (pendingLayout !== null || !host) return;
    pendingLayout = pageWindow.requestAnimationFrame(() => {
      pendingLayout = null;
      refreshLayout();
    });
  }

  function mount(): void {
    if (!host || !frame) return;
    const target = activeFullscreen() ?? pageDocument.documentElement;
    if (!target || target.ownerDocument !== pageDocument) return;
    // 页面播放固定在视口。全屏时仅活动的全屏根能在顶层显示。
    host.style.position = target === pageDocument.documentElement ? "fixed" : "absolute";
    refreshLayout();
    host.style.zIndex = DRAWER_Z_INDEX;
    host.style.pointerEvents = "none";
    if (host.parentElement === target) return;
    if (host.isConnected && target.isConnected && typeof target.moveBefore === "function") {
      // 普通 append 会销毁 iframe 的浏览上下文；原子移动保留文档与当前焦点。
      target.moveBefore(host, null);
      return;
    }

    // 普通挂载会从 src 重新导航。先断开再写入最新授权，避免加载旧 token。
    const focused = shadow?.activeElement as HTMLElement | null;
    host.remove();
    frameState = "loading";
    if (frame.src !== frameUrl) frame.src = frameUrl;
    target.append(host);
    focused?.focus({ preventScroll: true });
  }

  function postToFrame(message: object): void {
    if (expectedOrigin && frameState !== "loading") frame?.contentWindow?.postMessage(message, expectedOrigin);
  }

  function postAppearance(state: DrawerAppearanceState): void {
    pendingAppearance = state;
    postToFrame({ type: DRAWER_APPEARANCE_STATE, ...state });
  }

  /** 复用面板时，设置页原地接收新分组和授权 URL。 */
  function pushSelect(tab?: string): void {
    let url: string | undefined;
    try {
      const next = getUrl(tab);
      if (typeof next === "string" && extensionOrigin(next) === expectedOrigin) {
        url = next;
        frameUrl = next;
      }
    } catch {
      // 旧分组消息仍可在没有新授权 URL 时投递。
    }
    const message = { type: SETTINGS_DRAWER_SELECT, tab: typeof tab === "string" ? tab : "", ...(url ? { url } : {}) } as const;
    if (frameState !== "ready") pendingSelect = message;
    postToFrame(message);
  }

  function flushFrameMessages(state: "loaded" | "ready"): void {
    if (frameState === "ready") return;
    frameState = state;
    if (pendingSelect) postToFrame(pendingSelect);
    // load 兼容旧页面。新页面的监听可能在 load 后才注册，等 READY 再清队列。
    if (state === "ready") pendingSelect = undefined;
    if (pendingAppearance) postAppearance(pendingAppearance);
  }

  function onFrameLoad(event: Event): void {
    if (event.target === frame) flushFrameMessages("loaded");
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (isEditableTarget(event.target)) return;
    // 抽屉在全屏内容前捕获 Escape，避免先触发页面的退出全屏处理。
    event.preventDefault();
    event.stopPropagation();
    closeWithInputMode("keyboard");
  }

  function onMessage(event: MessageEvent): void {
    const source = frame?.contentWindow;
    if (!source || !expectedOrigin || event.isTrusted === false) return;
    if (event.source !== source || event.origin !== expectedOrigin) return;
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null || !("type" in data)) return;
    if (data.type === SETTINGS_DRAWER_READY) {
      flushFrameMessages("ready");
      return;
    }
    if (data.type === SETTINGS_DRAWER_CLOSE) {
      const inputMode = "inputMode" in data && data.inputMode === "keyboard" ? "keyboard" : "pointer";
      closeWithInputMode(inputMode);
      return;
    }
    if (data.type === DRAWER_GLOSSARY_EDIT) {
      const action = "action" in data ? data.action : undefined;
      if (action === "enter" || action === "exit") onGlossaryEdit?.(action);
      return;
    }
    if (data.type !== DRAWER_APPEARANCE_EDIT) return;
    const action = "action" in data ? data.action : undefined;
    const role = "role" in data ? data.role : undefined;
    if (action === "enter" || action === "exit") {
      onAppearanceEdit?.({ action, ...(role === "primary" || role === "secondary" ? { role } : {}) });
    } else if (action === "role" && (role === "primary" || role === "secondary")) {
      onAppearanceEdit?.({ action, role });
    }
  }

  function onFullscreenChange(): void {
    if (!host || disposed) return;
    mount();
  }

  function addListeners(): void {
    pageDocument.addEventListener("keydown", onKeyDown, true);
    pageDocument.addEventListener("fullscreenchange", onFullscreenChange, true);
    pageDocument.addEventListener("webkitfullscreenchange", onFullscreenChange, true);
    pageWindow.addEventListener("message", onMessage);
    pageWindow.addEventListener("resize", scheduleLayout);
    pageWindow.addEventListener("scroll", scheduleLayout, true);
  }

  function removeListeners(): void {
    pageDocument.removeEventListener("keydown", onKeyDown, true);
    pageDocument.removeEventListener("fullscreenchange", onFullscreenChange, true);
    pageDocument.removeEventListener("webkitfullscreenchange", onFullscreenChange, true);
    pageWindow.removeEventListener("message", onMessage);
    pageWindow.removeEventListener("resize", scheduleLayout);
    pageWindow.removeEventListener("scroll", scheduleLayout, true);
    if (pendingLayout !== null) pageWindow.cancelAnimationFrame(pendingLayout);
    pendingLayout = null;
  }

  function clearExitingHosts(): void {
    for (const finish of [...exitingHosts]) finish();
  }

  function teardown(shouldRestoreFocus: boolean, animateExit: boolean): void {
    if (!host && !frame) {
      if (!animateExit) clearExitingHosts();
      return;
    }
    removeListeners();
    const closingHost = host;
    const closingSheet = sheet;
    frame?.removeEventListener("load", onFrameLoad);
    host = null;
    frame = null;
    sheet = null;
    shadow = null;
    expectedOrigin = null;
    frameUrl = "";
    frameState = "loading";
    pendingSelect = undefined;
    pendingAppearance = null;
    if (closingHost && closingSheet && animateExit) {
      closingHost.setAttribute("aria-hidden", "true");
      closingHost.setAttribute("inert", "");
      closingHost.setAttribute("data-state", "closing");
      let timer = 0;
      const onAnimationEnd = (event: AnimationEvent): void => {
        if (event.target !== closingSheet || event.animationName !== "bilayer-settings-drawer-out") return;
        finish();
      };
      const finish = (): void => {
        closingSheet.removeEventListener("animationend", onAnimationEnd);
        pageWindow.clearTimeout(timer);
        closingHost.remove();
        exitingHosts.delete(finish);
      };
      timer = pageWindow.setTimeout(finish, SETTINGS_DRAWER_MOTION_DURATION_MS + 50);
      closingSheet.addEventListener("animationend", onAnimationEnd);
      exitingHosts.add(finish);
    } else {
      closingHost?.remove();
      if (!animateExit) clearExitingHosts();
    }
    const target = invoker;
    invoker = null;
    const restoredByHost = shouldRestoreFocus && restoreFocus?.(target) === true;
    if (shouldRestoreFocus && !restoredByHost && target?.isConnected && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
    publishInset(0);
    onClose?.();
  }

  function closeWithInputMode(inputMode: "keyboard" | "pointer"): void {
    if (disposed) return;
    const animateExit = inputMode === "pointer"
      && !(pageWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
    teardown(true, animateExit);
  }

  function close(): void {
    closeWithInputMode("pointer");
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    teardown(false, false);
  }

  function createHost(url: string, origin: string): void {
    const layer = pageDocument.createElement("div");
    layer.id = SETTINGS_DRAWER_HOST_ID;
    const drawerShadow = layer.attachShadow({ mode: "closed" });
    const style = pageDocument.createElement("style");
    style.textContent = DRAWER_STYLE;
    const drawerSheet = pageDocument.createElement("div");
    drawerSheet.className = "sheet";
    drawerSheet.setAttribute("role", "dialog");
    drawerSheet.setAttribute("aria-modal", "false");
    drawerSheet.setAttribute("aria-label", "Bilayer");
    const iframe = pageDocument.createElement("iframe");
    iframe.className = "frame";
    iframe.title = "Bilayer";
    // 诊断复制需cross-origin委托；不加sandbox，避免隔离扩展API与下载。
    iframe.setAttribute("allow", "clipboard-write");
    // 授权URL的query与一次性token hash原样保留，抽屉不自行重拼。
    iframe.src = url;
    iframe.addEventListener("load", onFrameLoad);
    drawerSheet.append(iframe);
    const label = typeof closeLabel === "function" ? String(closeLabel() ?? "") : "";
    if (label) {
      const button = pageDocument.createElement("button");
      button.type = "button";
      button.className = "close";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.textContent = "×";
      button.addEventListener("click", (event) => {
        closeWithInputMode(event.detail === 0 ? "keyboard" : "pointer");
      });
      drawerSheet.append(button);
    }
    drawerShadow.append(style, drawerSheet);
    host = layer;
    frame = iframe;
    sheet = drawerSheet;
    shadow = drawerShadow;
    expectedOrigin = origin;
    frameUrl = url;
  }

  function open(tab?: string): void {
    if (disposed) return;
    if (host && frame) {
      pushSelect(tab);
      return;
    }
    let url: string;
    try {
      url = getUrl(tab);
    } catch {
      return;
    }
    const origin = typeof url === "string" && url ? extensionOrigin(url) : null;
    if (!url || !origin) return;
    const active = pageDocument.activeElement as HTMLElement | null;
    invoker = active && active !== pageDocument.body && typeof active.focus === "function" ? active : null;
    createHost(url, origin);
    mount();
    addListeners();
    frame?.focus({ preventScroll: true });
    onOpen?.();
  }

  return {
    open,
    close,
    refreshLayout,
    setAppearanceState: postAppearance,
    get isOpen(): boolean {
      return host !== null;
    },
    dispose,
  };
}

export { createSettingsDrawer, SETTINGS_DRAWER_CLOSE, SETTINGS_DRAWER_HOST_ID, SETTINGS_DRAWER_SELECT };
