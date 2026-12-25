import type { ColumnItem, ColumnModel, NativeMenu, NativeMenuController } from "./siteAdapter";
import { translator } from "../i18n";

export interface YouTubeNativeMenuDeps {
  pageWindow: Window & typeof globalThis;
  pageDocument: Document;
  getPlayerRoot(): Element | null;
  getTrackLabels?: () => readonly string[];
  isActive?: () => boolean;
  onOpenAppearance?: () => void;
}
export interface YouTubeNativeMenu extends NativeMenu {
  observe(options: Parameters<NativeMenu["observe"]>[0]): NativeMenuController;
}
type ObserveOptions = Parameters<NativeMenu["observe"]>[0];

const ENTRY_ATTR = "data-bilayer-youtube-entry";
const SUBMENU_ATTR = "data-bilayer-youtube-submenu";
const SPLIT_ATTR = "data-bilayer-yt-split";
const COLUMN_ATTR = "data-bilayer-youtube-column";
const FOOTER_ATTR = "data-bilayer-youtube-footer";
const ITEMS_ATTR = "data-bilayer-youtube-items";
const ITEM_ATTR = "data-bilayer-item";
const GROUP_START_ATTR = "data-bilayer-group-start";
const BACK_ATTR = "data-bilayer-back";
const NATIVE_OFF_ATTR = "data-bilayer-native-off";
const STYLE_ID = "bilayer-youtube-native-menu-style";
const SUBTITLES_TITLE_RE =
  /^(?:subtitles?(?:\s*\/\s*cc)?|closed\s+captions?|captions?|subt[íi]tulos(?:\s*\/\s*cc)?|legendas(?:\s*\/\s*(?:cc|legendas\s+ocultas))?|sous-titres(?:\s*\/\s*cc)?|untertitel(?:\s*\/\s*cc)?|(?:字幕|자막)(?:\s*[\/／]\s*cc|\s*[（(]\s*cc\s*[)）])?)(?:\s*[（(]\s*\d+\s*[)）])?$/i;
const SUBTITLES_HEADER_LOOSE_RE = /(?:subtitles?\s*\/\s*cc|closed\s+captions?|subtitles?|captions?|subt[íi]tulos|legendas(?:\s*\/\s*(?:cc|legendas\s+ocultas))?|sous-titres|untertitel|字幕|자막)/i;
const OPTIONS_LABEL_RE = /^(?:options|opciones|opções|optionen|选项|選項|オプション|옵션)$/i;
const NATIVE_OFF_LABEL_RE = /^(?:off|desactivados?|desativados?|désactivés?|aus|关闭|關閉|オフ|使用しない|사용\s*안\s*함)$/i;
const AUTO_TRANSLATE_RE = /^(?:auto(?:\s*[-‐‑–]\s*|\s+)translate|traducir\s+automáticamente|traducción\s+automática|tradução\s+automática|traduire\s+automatiquement|automatisch\s+übersetzen|自动翻译|自動翻譯|自動翻訳|자동\s*번역)$/i;
const ROOT_MENU_MARKER_RE = /^(?:playback\s+speed|quality|sleep\s+timer|voice\s+boost|velocidad\s+de\s+reproducción|calidad|velocidade\s+da\s+reprodução|qualidade|vitesse\s+de\s+lecture|qualité|wiedergabegeschwindigkeit|qualität|播放速度|画质|畫質|再生速度|画質|재생\s*속도|화질)$/i;
const RADIO_IDS: Record<string, true> = { off: true, auto: true, native: true, ai: true };
const PANEL_MARGIN = 24;
const SPLIT_MIN_WIDTH = 560;
const SPLIT_COLUMN_WIDTH = 280;
const DRAWER_SELECTOR = '#bilayer-settings-drawer:not([data-state="closing"])';
// The public drawer host covers its mount target. Its 440px sheet is inside a closed shadow root.
const DRAWER_SHEET_WIDTH = 440;
const SPLIT = `[${SPLIT_ATTR}="true"]`;
const COLUMN = `[${COLUMN_ATTR}]`;
const INJECTED_MENU = `:is([${SUBMENU_ATTR}="true"],${COLUMN})`;
type PanelStyleProperty = "width" | "max-width" | "height" | "max-height" | "overflow-y";
type SubmenuStyleSnapshot = Map<PanelStyleProperty, { value: string; priority: string; applied: string }>;

function writeSubmenuStyle(node: HTMLElement, snapshot: SubmenuStyleSnapshot, property: PanelStyleProperty, value: string): void {
  const current = node.style.getPropertyValue(property);
  const priority = node.style.getPropertyPriority(property);
  const saved = snapshot.get(property);
  if (!saved || current !== saved.applied || priority !== saved.priority) {
    snapshot.set(property, { value: current, priority, applied: value });
  } else {
    saved.applied = value;
  }
  if (current !== value) node.style.setProperty(property, value, priority);
}

function restoreSubmenuStyle(node: HTMLElement, snapshot: SubmenuStyleSnapshot): void {
  for (const [property, saved] of snapshot) {
    // YouTube may already have set dimensions for its next view in the same mutation batch.
    if (node.style.getPropertyValue(property) !== saved.applied || node.style.getPropertyPriority(property) !== saved.priority) continue;
    if (saved.value) node.style.setProperty(property, saved.value, saved.priority);
    else node.style.removeProperty(property);
  }
}

function availableWidth(player: DOMRect | undefined, drawer: Element | null, viewportWidth: number): number {
  if (!player) return 0;
  if (!drawer) return player.width;
  const layer = drawer.getBoundingClientRect();
  const drawerLeft = layer.right - Math.min(DRAWER_SHEET_WIDTH, layer.width, viewportWidth);
  if (!layer.width || !layer.height || layer.bottom <= player.top || layer.top >= player.bottom
    || layer.right <= player.left || drawerLeft >= player.right) return player.width;
  return Math.max(0, drawerLeft - player.left);
}

function menuIsVisible(node: HTMLElement | null, pageWindow: Window & typeof globalThis): boolean {
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    const className = typeof current.className === "string" ? current.className : "";
    if (current.hidden || current.getAttribute("aria-hidden") === "true" || current.style.display === "none"
      || current.style.visibility === "hidden" || className.includes("ytp-hidden")) return false;
    const style = pageWindow.getComputedStyle?.(current);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
  }
  const bounds = node?.getBoundingClientRect?.();
  return Boolean(node && (!bounds || (bounds.width > 0 && bounds.height > 0)));
}

const MENU_CSS = [
  `[${NATIVE_OFF_ATTR}="true"]{display:none!important}`,
  `[${ENTRY_ATTR}="true"],${INJECTED_MENU} [${ITEM_ATTR}]{display:flex!important;align-items:center;min-height:36px;height:auto;width:100%;padding:0 12px;gap:8px;box-sizing:border-box;cursor:pointer;pointer-events:auto}`,
  `[${ENTRY_ATTR}="true"] .ytp-menuitem-icon,${INJECTED_MENU} [${ITEM_ATTR}] .ytp-menuitem-icon{flex:0 0 18px;width:18px;height:18px;display:flex;align-items:center;justify-content:center;padding:0!important}`,
  `[${ENTRY_ATTR}="true"] .ytp-menuitem-label,${INJECTED_MENU} [${ITEM_ATTR}] .ytp-menuitem-label{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0!important;line-height:1.35}`,
  `[${ENTRY_ATTR}="true"] .ytp-menuitem-content,${INJECTED_MENU} [${ITEM_ATTR}] .ytp-menuitem-content{flex:0 0 auto;white-space:nowrap;padding:0!important;display:flex;align-items:center;justify-content:flex-end}`,
  `[${ENTRY_ATTR}="true"]{background:rgba(244,147,92,.1)}`,
  `[${ENTRY_ATTR}="true"] .ytp-menuitem-content{color:#f4935c;font-weight:700}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][aria-disabled="true"]{cursor:default;opacity:.55}`,
  `${INJECTED_MENU} [${ITEM_ATTR}]:not([aria-disabled="true"]):is(:hover,:focus-visible){background:rgba(255,255,255,.1);outline:none}`,
  `[${ENTRY_ATTR}="true"]:is(:hover,:focus-visible){background:rgba(244,147,92,.18);outline:none}`,
  `${INJECTED_MENU} [${ITEM_ATTR}]:focus-visible,[${ENTRY_ATTR}="true"]:focus-visible{box-shadow:inset 0 0 0 1px currentColor}`,
  // 宿主会在返回按钮和选中标签上绘制背景图，子菜单只保留自己的标记与柔和焦点态。
  `[${SUBMENU_ATTR}="true"]{display:flex;flex-direction:column;max-height:100%;box-sizing:border-box}`,
  `[${SUBMENU_ATTR}="true"] .ytp-panel-header{display:flex;align-items:center;gap:8px;padding:6px 12px 6px 8px;border-bottom:1px solid rgba(255,255,255,.1);box-sizing:border-box}`,
  `[${SUBMENU_ATTR}="true"] .ytp-panel-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `[${SUBMENU_ATTR}="true"] .ytp-panel-header [${BACK_ATTR}]{display:grid;place-items:center;flex-shrink:0;width:32px;height:32px;min-width:32px;min-height:32px;border-radius:8px;border:0;background:transparent!important;background-image:none!important;color:inherit;cursor:pointer}`,
  `[${SUBMENU_ATTR}="true"] .ytp-panel-header [${BACK_ATTR}]:is(:hover,:focus-visible){background:rgb(255 255 255 / 12%)!important;outline:none}`,
  `[${SUBMENU_ATTR}="true"] .ytp-panel-header [${BACK_ATTR}]:focus-visible{box-shadow:inset 0 0 0 1px rgb(255 255 255 / 42%)}`,
  `[${SUBMENU_ATTR}="true"] [${BACK_ATTR}]::before{content:"";width:.6em;height:.6em;border:solid currentColor;border-width:0 0 2px 2px;transform:rotate(45deg);margin-inline-start:2px}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][${GROUP_START_ATTR}="true"]{position:relative;margin-top:6px}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][${GROUP_START_ATTR}="true"]::before{content:"";position:absolute;left:12px;right:12px;top:-3px;height:1px;background:rgba(255,255,255,.12);pointer-events:none}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][aria-checked="true"]{background:rgba(255,255,255,.11);font-weight:700}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][aria-checked="true"] .ytp-menuitem-label{background-image:none;color:#ffffff}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][aria-checked="true"] .ytp-menuitem-icon{color:#f4935c}`,
  `${INJECTED_MENU} [${ITEM_ATTR}][aria-checked="true"] .ytp-menuitem-icon::before{content:"";display:inline-block;width:.7em;height:.4em;border:solid #f4935c;border-width:0 0 2px 2px;transform:rotate(-45deg)}`,
  `${INJECTED_MENU} [${ITEM_ATTR}="more"] .ytp-menuitem-label{color:#f4935c;font-weight:700}`,
  `${INJECTED_MENU} [${ITEM_ATTR}="more"] .ytp-menuitem-content{color:#f4935c;font-weight:700;text-align:end}`,
  `${INJECTED_MENU} [${ITEM_ATTR}="more"] .ytp-menuitem-content::after{content:"›"}`,
  `[${SUBMENU_ATTR}="true"] [${ITEMS_ATTR}]{flex:1 1 auto;min-height:0;max-height:280px;overflow-y:auto;padding-bottom:8px;box-sizing:border-box}`,
  `.ytp-panel${SPLIT}{display:grid;grid-template-columns:minmax(0,1fr) ${SPLIT_COLUMN_WIDTH}px;grid-template-rows:auto minmax(0,1fr)}`,
  `${SPLIT}>.ytp-panel-header{grid-area:1/1;align-self:start;min-width:0}`,
  `${SPLIT}>.ytp-panel-menu{grid-area:2/1;align-self:start;display:block;box-sizing:border-box;width:auto!important;height:auto!important;max-height:100%!important}`,
  `${SPLIT}>.ytp-panel-menu,${COLUMN}>[${ITEMS_ATTR}]{min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain}`,
  `${COLUMN}>[${ITEMS_ATTR}]{flex:1 1 auto;padding-bottom:8px;box-sizing:border-box}`,
  `${SPLIT}>${COLUMN}{grid-area:1/2/3;min-width:0;min-height:0;display:flex;flex-direction:column;border-inline-start:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.025)}`,
  `${COLUMN}>header{display:flex;align-items:center;gap:6px;box-sizing:border-box;flex:none;padding-inline:12px;border-bottom:1px solid rgba(255,255,255,.12);font-weight:700}`,
  `${COLUMN}>header>svg{flex:none;width:14px;height:14px;border-radius:4px;display:block}`,
  `${COLUMN}>header>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `${SPLIT}>.ytp-panel-menu>.ytp-menuitem:not([${ENTRY_ATTR}="true"]){display:table;box-sizing:border-box;width:100%;table-layout:fixed}`,
  `${INJECTED_MENU}>[${FOOTER_ATTR}]{position:sticky;bottom:0;flex:none;margin-block-start:auto;border-top:1px solid rgba(255,255,255,.12);background:rgba(28,28,28,.96)}`
].join("\n");

function containPointer(node: HTMLElement): void {
  const stop = (event: Event): void => { event.stopPropagation(); };
  node.addEventListener("pointerdown", stop);
  node.addEventListener("mousedown", stop);
  node.addEventListener("click", stop);
}

function bindActivation(node: HTMLElement, onActivate: () => void): void {
  node.addEventListener("click", (event) => { event.preventDefault(); onActivate(); });
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onActivate();
    }
  });
  node.addEventListener("keyup", (event) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
}

function itemLabelText(element: Element): string {
  return (element.querySelector(".ytp-menuitem-label")?.textContent ?? element.textContent ?? "").trim();
}

function insideInjectedSubmenu(node: Element): boolean {
  return Boolean(node.closest(`[${SUBMENU_ATTR}]`) || node.closest(COLUMN));
}

function classifyPanel(header: HTMLElement | undefined, panelMenu: Element, getTrackLabels: () => readonly string[]): "subtitles" | "unsupported" | "other" {
  const optionsBtn = header?.querySelector(".ytp-panel-options");
  const items = Array.from(panelMenu.querySelectorAll(".ytp-menuitem"))
    .filter((item) => !item.hasAttribute(ENTRY_ATTR));
  const title = (header?.querySelector(".ytp-panel-title")?.textContent ?? "").trim();
  if (AUTO_TRANSLATE_RE.test(title || (header?.textContent ?? "").trim()) || ROOT_MENU_MARKER_RE.test(title)) return "other";
  if (SUBTITLES_TITLE_RE.test(title)) return "subtitles";

  if (optionsBtn && items.length > 0) {
    const radioLabels = items.filter(row => row.getAttribute("role") === "menuitemradio").map(itemLabelText);
    if (radioLabels.some(label => NATIVE_OFF_LABEL_RE.test(label))) return "subtitles";
    if (radioLabels.length > 0) {
      const trackLabels = new Set(getTrackLabels().map(label => label.trim().normalize("NFC")).filter(Boolean));
      if (radioLabels.some(label => trackLabels.has(label.normalize("NFC")))) return "subtitles";
    }
    return "unsupported";
  }
  if (title) return "other";
  const headerText = (header?.textContent ?? "").trim();
  if (headerText) return SUBTITLES_HEADER_LOOSE_RE.test(headerText) ? "subtitles" : "other";
  const labels = items.map(itemLabelText);
  return labels.some(l => NATIVE_OFF_LABEL_RE.test(l))
    && labels.some(l => OPTIONS_LABEL_RE.test(l) || AUTO_TRANSLATE_RE.test(l))
    && !labels.some(l => ROOT_MENU_MARKER_RE.test(l)) ? "subtitles" : "other";
}

export function createYouTubeNativeMenu(deps: YouTubeNativeMenuDeps): YouTubeNativeMenu {
  const { pageWindow, pageDocument } = deps;
  const isActive = deps.isActive ?? (() => true);
  const getTrackLabels = deps.getTrackLabels ?? (() => []);
  let activeHandle: { closeSubmenu(): void; dispose(): void } | null = null;
  let escapeDispatchedTo: HTMLElement | null = null;

  function makeEl(tag: string, className = "", text = ""): HTMLElement {
    const node = pageDocument.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function createBrandIcon(): Element {
    const ns = "http://www.w3.org/2000/svg";
    const mk = (tag: string, attrs: Record<string, string>): Element => {
      const el = typeof pageDocument.createElementNS === "function"
        ? pageDocument.createElementNS(ns, tag)
        : pageDocument.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
      return el;
    };
    const svg = mk("svg", { viewBox: "12 12 232 232", width: "14", height: "14", "aria-hidden": "true" });
    const defs = mk("defs", {});
    const addGradient = (id: string, attrs: Record<string, string>, stops: Array<[string, string, string?]>) => {
      const grad = mk("linearGradient", { id, ...attrs });
      for (const [offset, color, opacity] of stops) {
        grad.append(mk("stop", opacity ? { offset, "stop-color": color, "stop-opacity": opacity } : { offset, "stop-color": color }));
      }
      defs.append(grad);
    };
    addGradient("bl2-yt-ta-bg", { x1: "0", y1: "0", x2: "0", y2: "1" }, [["0%", "#1E253D"], ["55%", "#111626"], ["100%", "#090C16"]]);
    addGradient("bl2-yt-ta-left", { x1: "0.1", y1: "0", x2: "0.9", y2: "1" }, [["0%", "#FFFFFF"], ["60%", "#DCE6F9"], ["100%", "#A6B8DD"]]);
    addGradient("bl2-yt-ta-right", { x1: "0.15", y1: "0", x2: "0.85", y2: "1" }, [["0%", "#FFD67C"], ["55%", "#E59A2B"], ["100%", "#AF5E12"]]);
    addGradient("bl2-yt-ta-vesica", { x1: "0.5", y1: "0", x2: "0.5", y2: "1" }, [["0%", "#FFF5D6"], ["50%", "#FFA95B"], ["100%", "#E25638"]]);
    const clip = mk("clipPath", { id: "bl2-yt-ta-clip" });
    clip.append(mk("circle", { cx: "101", cy: "116", r: "56" }));
    defs.append(clip);
    const vesicaGroup = mk("g", { "clip-path": "url(#bl2-yt-ta-clip)" });
    vesicaGroup.append(mk("circle", { cx: "155", cy: "140", r: "56", fill: "url(#bl2-yt-ta-vesica)" }));
    svg.append(
      defs,
      mk("rect", { x: "12", y: "12", width: "232", height: "232", rx: "54", fill: "url(#bl2-yt-ta-bg)" }),
      mk("circle", { cx: "155", cy: "140", r: "56", fill: "url(#bl2-yt-ta-right)" }),
      mk("circle", { cx: "101", cy: "116", r: "56", fill: "url(#bl2-yt-ta-left)" }),
      vesicaGroup,
      mk("path", { d: "M128 111 C129.8 121 134 125.2 144 128 C134 130.8 129.8 135 128 145 C126.2 135 122 130.8 112 128 C122 125.2 126.2 121 128 111 Z", fill: "#111626" }),
    );
    return svg;
  }
  function findPlayerRoot(): Element | null {
    return deps.getPlayerRoot() ?? pageDocument.querySelector("#movie_player") ?? pageDocument.querySelector("ytd-player");
  }
  function findSettingsMenu(root: Element | null = findPlayerRoot()): HTMLElement | null {
    return (root?.querySelector(".ytp-settings-menu") ?? pageDocument.querySelector(".ytp-settings-menu")) as HTMLElement | null;
  }
  function close(): void {
    activeHandle?.closeSubmenu();
    const menu = findSettingsMenu();
    if (!menu || !menuIsVisible(menu, pageWindow)) {
      if (escapeDispatchedTo === menu) escapeDispatchedTo = null;
      return;
    }
    if (escapeDispatchedTo === menu || typeof pageWindow.KeyboardEvent !== "function") return;
    escapeDispatchedTo = menu;
    menu.dispatchEvent(new pageWindow.KeyboardEvent("keydown", {
      key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true
    }));
  }

  function observe(options: ObserveOptions): NativeMenuController {
    activeHandle?.dispose();
    let disposed = false;
    let status: "mounted" | "unavailable" = "unavailable";
    let mutating = false;
    let observer: MutationObserver | null = null;
    let observedRoot: Element | null = null;
    let observedDrawer: Element | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let resizeTargets: Element[] = [];
    let unsupportedTarget: Element | null = null;
    let styleEl: HTMLStyleElement | null = null;
    let attachedSettingsMenu: HTMLElement | null = null;
    let attachedPanel: HTMLElement | null = null;
    let attachedMenu: HTMLElement | null = null;
    let entryEl: HTMLElement | null = null;
    let entryLabelEl: HTMLElement | null = null;
    let entryContentEl: HTMLElement | null = null;
    let menuView: { node: HTMLElement; list: HTMLElement; header: HTMLElement; footer: HTMLElement | null; key: string } | null = null;
    let submenuOpen = false;
    let splitLeftWidth = 0;
    const submenuStyleSnapshots = new Map<HTMLElement, SubmenuStyleSnapshot>();
    const hiddenHostNodes = new Map<HTMLElement, { hidden: HTMLElement["hidden"]; display: string }>();
    const nativeOffItems = new Set<Element>();
    const optionsCleanups = new Map<Element, () => void>();

    function runMutating(work: () => void): void {
      mutating = true;
      try { work(); } finally { mutating = false; }
    }
    function restoreSubmenuStyles(): void {
      for (const [node, snapshot] of submenuStyleSnapshots) restoreSubmenuStyle(node, snapshot);
      submenuStyleSnapshots.clear();
    }
    function setPanelStyle(property: PanelStyleProperty, value: string): void {
      for (const node of [attachedSettingsMenu, attachedPanel]) {
        if (!node) continue;
        let snapshot = submenuStyleSnapshots.get(node);
        if (!snapshot) {
          snapshot = new Map();
          submenuStyleSnapshots.set(node, snapshot);
        }
        writeSubmenuStyle(node, snapshot, property, value);
      }
    }
    function availableHeight(player: Element | null, controls: Element | null): number {
      const playerHeight = player?.getBoundingClientRect().height ?? 0;
      const controlsHeight = controls?.getBoundingClientRect().height ?? 0;
      return Math.max(0, Math.floor(playerHeight - controlsHeight - PANEL_MARGIN));
    }
    function setPanelHeight(height: number, overflowY: "auto" | "hidden"): void {
      setPanelStyle("height", `${height}px`);
      setPanelStyle("max-height", `${height}px`);
      setPanelStyle("overflow-y", overflowY);
    }
    function clearMenuDom(): void {
      submenuOpen = false;
      if (splitLeftWidth) attachedPanel?.removeAttribute(SPLIT_ATTR);
      splitLeftWidth = 0;
      menuView?.node.remove();
      menuView = null;
      restoreSubmenuStyles();
      for (const [node, saved] of hiddenHostNodes) {
        node.hidden = saved.hidden;
        node.style.display = saved.display;
      }
      hiddenHostNodes.clear();
    }
    function exitSubmenu(restoreFocus: boolean): void {
      if (!submenuOpen) return;
      runMutating(clearMenuDom);
      if (restoreFocus && entryEl?.isConnected) entryEl.focus();
    }
    function detachSubtitlesInjection(): void {
      runMutating(() => {
        clearMenuDom();
        removeEntry();
        for (const item of nativeOffItems) item.removeAttribute(NATIVE_OFF_ATTR);
        nativeOffItems.clear();
        for (const cleanup of optionsCleanups.values()) cleanup();
        optionsCleanups.clear();
        attachedSettingsMenu = null;
        attachedPanel = null;
        attachedMenu = null;
      });
    }
    function detachAll(): void {
      detachSubtitlesInjection();
      runMutating(() => { styleEl?.remove(); styleEl = null; });
    }

    function syncNativeOffMarkers(panelMenu: Element): void {
      const nextMarked = new Set<Element>();
      for (const item of panelMenu.querySelectorAll(".ytp-menuitem")) {
        if (!item.hasAttribute(ENTRY_ATTR) && NATIVE_OFF_LABEL_RE.test(itemLabelText(item))) {
          item.setAttribute(NATIVE_OFF_ATTR, "true");
          nextMarked.add(item);
        }
      }
      for (const prev of nativeOffItems) if (!nextMarked.has(prev)) prev.removeAttribute(NATIVE_OFF_ATTR);
      nativeOffItems.clear();
      for (const item of nextMarked) nativeOffItems.add(item);
    }

    function syncOptionsInterception(panel: Element, panelMenu: Element): void {
      const handler: (() => void) | undefined = options.onOpenAppearance ?? deps.onOpenAppearance ?? options.onMore;
      const targets = new Set<Element>();
      if (typeof handler === "function") {
        for (const btn of panel.querySelectorAll(".ytp-panel-options")) {
          if (!insideInjectedSubmenu(btn)) targets.add(btn);
        }
        for (const item of panelMenu.querySelectorAll(".ytp-menuitem")) {
          if (!item.hasAttribute(ENTRY_ATTR) && OPTIONS_LABEL_RE.test(itemLabelText(item))) targets.add(item);
        }
      }
      for (const [el, cleanup] of [...optionsCleanups]) {
        if (!targets.has(el) || !el.isConnected) { cleanup(); optionsCleanups.delete(el); }
      }
      for (const target of targets) {
        if (optionsCleanups.has(target)) continue;
        const invoke = (event: Event): void => {
          if (disposed || !isActive()) return;
          const activeHandler: (() => void) | undefined = options.onOpenAppearance ?? deps.onOpenAppearance ?? options.onMore;
          if (typeof activeHandler !== "function") return;
          event.preventDefault();
          event.stopImmediatePropagation();
          event.stopPropagation();
          exitSubmenu(false);
          close();
          activeHandler();
        };
        const onKeyDown = (event: Event): void => {
          const key = (event as KeyboardEvent).key;
          if (key === "Enter" || key === " ") invoke(event);
        };
        target.addEventListener("click", invoke, true);
        target.addEventListener("keydown", onKeyDown, true);
        optionsCleanups.set(target, () => {
          target.removeEventListener("click", invoke, true);
          target.removeEventListener("keydown", onKeyDown, true);
        });
      }
    }

    function activateItem(id: string): void {
      if (disposed) return;
      if (id === "more") { exitSubmenu(false); close(); options.onMore(); }
      else if (id === "connectProvider") options.onAction({ type: "connectProvider" });
      else if (id === "off" || id === "auto" || id === "native" || id === "ai")
        options.onAction({ type: "secondSubtitle", value: { kind: id } });
      else if (id.startsWith("track:"))
        options.onAction({ type: "secondSubtitle", value: { kind: "track", trackKey: id.slice(6) } });
    }

    function buildSubmenuItem(item: ColumnItem): HTMLElement {
      const radio = RADIO_IDS[item.id] === true || item.id.startsWith("track:");
      const row = makeEl("div", "ytp-menuitem");
      row.setAttribute(ITEM_ATTR, item.id);
      row.setAttribute("role", radio ? "menuitemradio" : "menuitem");
      if (radio) row.setAttribute("aria-checked", item.selected ? "true" : "false");
      row.tabIndex = item.disabled ? -1 : 0;
      if (item.disabled) row.setAttribute("aria-disabled", "true");
      if (item.hint) row.title = item.hint;
      containPointer(row);
      row.append(makeEl("div", "ytp-menuitem-icon"), makeEl("div", "ytp-menuitem-label", item.label));
      if (item.id === "more") {
        const trailing = makeEl("div", "ytp-menuitem-content");
        trailing.setAttribute("aria-hidden", "true");
        row.append(trailing);
      }
      bindActivation(row, () => { if (!item.disabled) activateItem(item.id); });
      return row;
    }

    function focusedItemId(): string | null {
      const active = pageDocument.activeElement;
      return active && menuView?.node.contains(active) ? active.getAttribute(ITEM_ATTR) : null;
    }

    function bindMenuNavigation(container: HTMLElement, split: boolean): void {
      container.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (split) {
            if (!event.repeat) close();
          } else exitSubmenu(true);
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        event.stopPropagation();
        const focusable = Array.from(container.querySelectorAll<HTMLElement>(`[${ITEM_ATTR}]`))
          .filter((item) => item.getAttribute("aria-disabled") !== "true");
        if (!focusable.length) return;
        const current = focusable.findIndex(item => item.contains(event.target as Node));
        const down = event.key === "ArrowDown";
        const next = current < 0 ? (down ? 0 : focusable.length - 1)
          : (current + (down ? 1 : -1) + focusable.length) % focusable.length;
        focusable[next].focus();
      });
      container.addEventListener("keyup", (event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Escape") event.stopPropagation();
      });
    }

    function renderMenu(model: ColumnModel, title: string, split: boolean, focusOnOpen = false, transferredItemId: string | null = null): void {
      if (!attachedPanel) return;
      const key = JSON.stringify({ title, items: model.items });
      if (menuView?.node.parentElement === attachedPanel && key === menuView.key) return;
      const itemId = transferredItemId ?? focusedItemId();
      const focusedBack = Boolean(menuView?.node.contains(pageDocument.activeElement) && pageDocument.activeElement?.hasAttribute(BACK_ATTR));
      const scrollTop = menuView?.list.scrollTop ?? 0;
      menuView?.node.remove();

      const node = makeEl(split ? "aside" : "div");
      node.setAttribute(split ? COLUMN_ATTR : SUBMENU_ATTR, "true");
      node.setAttribute("role", "menu");
      node.setAttribute("aria-label", title);
      containPointer(node);
      bindMenuNavigation(node, split);
      const heading = makeEl("span", split ? "" : "ytp-panel-title", title);
      const header = makeEl(split ? "header" : "div", split ? "" : "ytp-panel-header");
      let back: HTMLButtonElement | null = null;
      if (split) {
        header.setAttribute("aria-hidden", "true");
        header.append(createBrandIcon());
        node.addEventListener("wheel", (event) => event.stopPropagation());
      } else {
        back = makeEl("button", "ytp-button ytp-panel-back-button") as HTMLButtonElement;
        back.type = "button";
        back.setAttribute(BACK_ATTR, "true");
        back.setAttribute("aria-label", String(translator.nativeCopyT()("netflixMenuBack", { defaultValue: "Back" })));
        containPointer(back);
        bindActivation(back, () => exitSubmenu(true));
        header.append(back);
      }
      header.append(heading);

      const list = makeEl("div", split ? "" : "ytp-panel-menu");
      list.setAttribute(ITEMS_ATTR, "true");
      let footer: HTMLElement | null = null;
      let previousGroup: "mode" | "action" | "track" | null = null;
      for (const item of model.items) {
        const row = buildSubmenuItem(item);
        if (item.id === "more") {
          footer = makeEl("div");
          footer.setAttribute(FOOTER_ATTR, "true");
          footer.append(row);
        } else {
          const group = item.id.startsWith("track:") ? "track" : RADIO_IDS[item.id] ? "mode" : "action";
          if (previousGroup !== null && group !== previousGroup) row.setAttribute(GROUP_START_ATTR, "true");
          previousGroup = group;
          list.append(row);
        }
      }
      node.append(header, list);
      if (footer) node.append(footer);
      attachedPanel.append(node);
      menuView = { node, list, header, footer, key };
      list.scrollTop = scrollTop;

      if (back && (focusOnOpen || focusedBack)) back.focus();
      else if (itemId || focusOnOpen) {
        const rows = Array.from(node.querySelectorAll<HTMLElement>(`[${ITEM_ATTR}]`))
          .filter(row => row.getAttribute("aria-disabled") !== "true");
        (rows.find(row => row.getAttribute(ITEM_ATTR) === itemId) ?? rows[0])?.focus({ preventScroll: true });
      }
    }

    function enterSubmenu(): void {
      if (disposed || !attachedPanel || !attachedMenu || submenuOpen || splitLeftWidth) return;
      submenuOpen = true;
      runMutating(() => {
        const header = Array.from(attachedPanel!.querySelectorAll<HTMLElement>(".ytp-panel-header"))
          .find(node => !insideInjectedSubmenu(node));
        for (const hostNode of [header, attachedMenu]) {
          if (!hostNode) continue;
          hiddenHostNodes.set(hostNode, { hidden: hostNode.hidden, display: hostNode.style.display });
          hostNode.hidden = true;
          hostNode.style.display = "none";
        }
        const player = findPlayerRoot();
        const height = availableHeight(player, player?.querySelector(".ytp-chrome-bottom") ?? null);
        if (height > 0) setPanelHeight(height, "auto");
        const model = options.render();
        renderMenu(model, String(translator.nativeCopyT()("youtubeNativeMenuEntry", { defaultValue: model.title })), false, true);
      });
    }

    function removeEntry(): void {
      entryEl?.remove();
      entryEl = null;
      entryLabelEl = null;
      entryContentEl = null;
    }

    function ensureEntry(panelMenu: HTMLElement, title: string, selectedLabel = ""): void {
      const readout = selectedLabel ? `${selectedLabel} ▸` : "▸";
      if (!entryEl || !entryEl.isConnected || entryEl.parentElement !== panelMenu) {
        entryEl?.remove();
        const entry = makeEl("div", "ytp-menuitem");
        entry.setAttribute(ENTRY_ATTR, "true");
        entry.setAttribute("role", "menuitem");
        entry.setAttribute("aria-haspopup", "menu");
        entry.tabIndex = 0;
        containPointer(entry);
        const label = makeEl("div", "ytp-menuitem-label", title);
        const content = makeEl("div", "ytp-menuitem-content", readout);
        entry.append(makeEl("div", "ytp-menuitem-icon"), label, content);
        bindActivation(entry, enterSubmenu);
        const optionsRow = Array.from(panelMenu.querySelectorAll(".ytp-menuitem"))
          .find((item) => item.parentElement === panelMenu && OPTIONS_LABEL_RE.test(itemLabelText(item))) ?? null;
        if (optionsRow) panelMenu.insertBefore(entry, optionsRow);
        else panelMenu.append(entry);
        const panel = attachedPanel!;
        if (panel.scrollHeight > panel.clientHeight) {
          const bounds = panel.getBoundingClientRect();
          const row = entry.getBoundingClientRect();
          if (row.top < bounds.top) panel.scrollTop += row.top - bounds.top;
          else if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
        }
        entryEl = entry;
        entryLabelEl = label;
        entryContentEl = content;
      }
      if (entryLabelEl && entryLabelEl.textContent !== title) entryLabelEl.textContent = title;
      if (entryContentEl && entryContentEl.textContent !== readout) entryContentEl.textContent = readout;
    }

    function ensureObserver(target: Element | null, drawer: Element | null): void {
      if (!target || (target === observedRoot && drawer === observedDrawer)) return;
      const ObserverCtor = pageWindow.MutationObserver ?? globalThis.MutationObserver;
      if (typeof ObserverCtor !== "function") return;
      observer?.disconnect();
      observer = new ObserverCtor(() => { if (!disposed && !mutating) sync(); });
      try {
        observer.observe(target, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden", "class", "aria-hidden", "data-state"] });
        // Fullscreen and document fallback can mount the drawer beside the player subtree.
        for (let parent = target.parentElement; parent; parent = parent.parentElement) observer.observe(parent, { childList: true });
        if (drawer && !target.contains(drawer)) observer.observe(drawer, { attributes: true, attributeFilter: ["data-state"] });
        observedRoot = target;
        observedDrawer = drawer;
      } catch {
        observer.disconnect();
        observer = null;
        observedRoot = null;
        observedDrawer = null;
      }
    }

    function observeSize(targets: Element[]): void {
      if (targets.length === resizeTargets.length && targets.every((target, index) => target === resizeTargets[index])) return;
      resizeObserver?.disconnect();
      resizeTargets = targets;
      if (!targets.length || typeof pageWindow.ResizeObserver !== "function") return;
      resizeObserver ??= new pageWindow.ResizeObserver(sync);
      for (const target of targets) resizeObserver.observe(target);
    }

    function layoutSplit(panel: HTMLElement, header: HTMLElement, panelMenu: HTMLElement, width: number, maxHeight: number): void {
      const view = menuView!;
      panel.setAttribute(SPLIT_ATTR, "true");
      setPanelStyle("width", `${width}px`);
      setPanelStyle("max-width", `${width}px`);
      const headerHeight = header.getBoundingClientRect().height;
      const headingHeight = `${headerHeight}px`;
      if (view.header.style.height !== headingHeight) view.header.style.height = headingHeight;
      const footerHeight = view.footer?.getBoundingClientRect().height ?? 0;
      const contentHeight = Math.ceil(headerHeight + Math.max(panelMenu.scrollHeight, view.list.scrollHeight + footerHeight));
      const targetHeight = Math.min(contentHeight, maxHeight);
      if (targetHeight > 0) setPanelHeight(targetHeight, "hidden");
    }

    function sync(): void {
      if (disposed || mutating) return;
      if (!isActive()) { observeSize([]); detachAll(); status = "unavailable"; return; }
      const root = findPlayerRoot();
      const settingsMenu = findSettingsMenu(root);
      const drawer = pageDocument.querySelector(DRAWER_SELECTOR);
      ensureObserver(root ?? settingsMenu, drawer);
      if (!settingsMenu) { observeSize([]); detachAll(); status = "unavailable"; return; }

      const panels = Array.from(settingsMenu.querySelectorAll<HTMLElement>(".ytp-panel"));
      const activePanel = panels.find(panel => !panel.hidden && panel.style.display !== "none" && panel.getAttribute("aria-hidden") !== "true"
        && pageWindow.getComputedStyle?.(panel)?.display !== "none");
      const visiblePanel = activePanel ?? settingsMenu;
      const header = Array.from(visiblePanel.querySelectorAll<HTMLElement>(".ytp-panel-header"))
        .find(node => !insideInjectedSubmenu(node));
      const controls = root?.querySelector(".ytp-chrome-bottom") ?? null;
      observeSize([root, visiblePanel, header, controls, drawer].filter((node): node is Element => Boolean(node)));
      if (!menuIsVisible(settingsMenu, pageWindow)) {
        escapeDispatchedTo = null;
        status = unsupportedTarget === visiblePanel ? "unavailable" : "mounted";
        detachSubtitlesInjection();
        return;
      }
      if (!activePanel && panels.length) {
        status = "mounted";
        detachSubtitlesInjection();
        return;
      }
      const panelMenu = Array.from(visiblePanel.querySelectorAll(".ytp-panel-menu"))
        .find((node) => !node.hasAttribute(ITEMS_ATTR)) as HTMLElement | undefined ?? null;
      if (!panelMenu) {
        detachAll();
        status = "unavailable";
        if (unsupportedTarget !== settingsMenu) { unsupportedTarget = settingsMenu; options.onUnsupported(); }
        return;
      }

      const panelKind = classifyPanel(header, panelMenu, getTrackLabels);
      if (panelKind === "unsupported") {
        detachSubtitlesInjection();
        status = "unavailable";
        if (unsupportedTarget !== visiblePanel) { unsupportedTarget = visiblePanel; options.onUnsupported(); }
        return;
      }
      unsupportedTarget = null;
      status = "mounted";
      if (panelKind !== "subtitles") {
        if (attachedPanel) detachSubtitlesInjection();
        return;
      }
      if (attachedSettingsMenu !== settingsMenu || attachedPanel !== visiblePanel || attachedMenu !== panelMenu) {
        detachSubtitlesInjection();
        attachedSettingsMenu = settingsMenu;
        attachedPanel = visiblePanel;
        attachedMenu = panelMenu;
      }

      const model = options.render();
      const title = String(translator.nativeCopyT()("youtubeNativeMenuEntry", { defaultValue: model.title }));
      runMutating(() => {
        if (!styleEl?.isConnected) {
          pageDocument.querySelector(`#${STYLE_ID}`)?.remove();
          const created = makeEl("style", "", MENU_CSS) as HTMLStyleElement;
          created.id = STYLE_ID;
          (pageDocument.head ?? pageDocument.documentElement).append(created);
          styleEl = created;
        }
        syncNativeOffMarkers(panelMenu);
        syncOptionsInterception(visiblePanel, panelMenu);
        const playerBounds = root?.getBoundingClientRect();
        const widthStyle = submenuStyleSnapshots.get(visiblePanel)?.get("width");
        const currentWidthStyle = visiblePanel.style.getPropertyValue("width");
        const hostResizedPanel = Boolean(widthStyle && currentWidthStyle !== widthStyle.applied);
        let leftWidth: number;
        if (splitLeftWidth && !hostResizedPanel) {
          leftWidth = splitLeftWidth;
        } else if (splitLeftWidth && hostResizedPanel) {
          const parsedWidth = Number.parseFloat(currentWidthStyle);
          const headerWidth = header?.getBoundingClientRect().width ?? 0;
          leftWidth = Number.isFinite(parsedWidth) && parsedWidth > 0
            ? Math.ceil(parsedWidth)
            : headerWidth > 0 ? Math.ceil(headerWidth) : splitLeftWidth;
        } else {
          leftWidth = Math.ceil(visiblePanel.getBoundingClientRect().width);
        }
        const width = leftWidth + SPLIT_COLUMN_WIDTH;
        const rightInset = playerBounds ? Math.max(0, playerBounds.right - settingsMenu.getBoundingClientRect().right) : 0;
        const requiredWidth = Math.max(SPLIT_MIN_WIDTH, width + Math.max(PANEL_MARGIN, rightInset + PANEL_MARGIN / 2));
        const fits = leftWidth > 0 && availableWidth(playerBounds, drawer, pageWindow.innerWidth) >= requiredWidth;
        const height = availableHeight(root, controls);
        if (fits && height > 0 && visiblePanel !== settingsMenu && header?.parentElement === visiblePanel && panelMenu.parentElement === visiblePanel) {
          const transferFocus = Boolean((entryEl && entryEl === pageDocument.activeElement)
            || (submenuOpen && menuView?.node.contains(pageDocument.activeElement)));
          const itemId = submenuOpen ? focusedItemId() : null;
          if (submenuOpen) clearMenuDom();
          removeEntry();
          splitLeftWidth = leftWidth;
          renderMenu(model, title, true, transferFocus, itemId);
          layoutSplit(visiblePanel, header, panelMenu, width, height);
        } else {
          const transferFocus = Boolean(splitLeftWidth && menuView?.node.contains(pageDocument.activeElement));
          if (splitLeftWidth) clearMenuDom();
          const selectedLabel = model.items.find((item) => item.selected)?.label ?? "";
          ensureEntry(panelMenu, title, selectedLabel);
          if (transferFocus) entryEl?.focus();
          if (submenuOpen) {
            if (height > 0) setPanelHeight(height, "auto");
            renderMenu(model, title, false);
          } else if (height > 0 && visiblePanel.scrollHeight > visiblePanel.clientHeight && attachedSettingsMenu?.style.height) {
            const needed = Math.min(height, visiblePanel.scrollHeight);
            if (needed > visiblePanel.clientHeight) setPanelHeight(needed, "auto");
          }
        }
      });
    }

    const controller: NativeMenuController = {
      get status() { return disposed ? "unavailable" : status; },
      update: sync,
      dispose() {
        if (disposed) return;
        disposed = true;
        observer?.disconnect();
        observer = null;
        observedRoot = null;
        observedDrawer = null;
        observeSize([]);
        resizeObserver = null;
        detachAll();
        status = "unavailable";
        if (activeHandle === handle) activeHandle = null;
      }
    };
    const handle = { closeSubmenu: () => exitSubmenu(false), dispose: () => controller.dispose() };
    activeHandle = handle;
    sync();
    return controller;
  }

  return { observe, close };
}
