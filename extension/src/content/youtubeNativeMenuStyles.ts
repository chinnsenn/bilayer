// [INPUT]: 无业务状态依赖；仅接收 DOM 节点与可选 track 标签查询回调。
// [OUTPUT]: 导出 YouTube 原生菜单样式常量、MENU_CSS、面板分类、子菜单样式快照、事件绑定与品牌图标构造器。
// [POS]: content/youtubeNativeMenu.ts 的纯样式与 DOM 辅助子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export const ENTRY_ATTR = "data-bilayer-youtube-entry";
export const SUBMENU_ATTR = "data-bilayer-youtube-submenu";
export const SPLIT_ATTR = "data-bilayer-yt-split";
export const COLUMN_ATTR = "data-bilayer-youtube-column";
export const FOOTER_ATTR = "data-bilayer-youtube-footer";
export const ITEMS_ATTR = "data-bilayer-youtube-items";
export const ITEM_ATTR = "data-bilayer-item";
export const GROUP_START_ATTR = "data-bilayer-group-start";
export const BACK_ATTR = "data-bilayer-back";
export const NATIVE_OFF_ATTR = "data-bilayer-native-off";
export const STYLE_ID = "bilayer-youtube-native-menu-style";

const SUBTITLES_TITLE_RE =
  /^(?:subtitles?(?:\s*\/\s*cc)?|closed\s+captions?|captions?|subt[íi]tulos(?:\s*\/\s*cc)?|legendas(?:\s*\/\s*(?:cc|legendas\s+ocultas))?|sous-titres(?:\s*\/\s*cc)?|untertitel(?:\s*\/\s*cc)?|(?:字幕|자막)(?:\s*[\/／]\s*cc|\s*[（(]\s*cc\s*[)）])?)(?:\s*[（(]\s*\d+\s*[)）])?$/i;
const SUBTITLES_HEADER_LOOSE_RE = /(?:subtitles?\s*\/\s*cc|closed\s+captions?|subtitles?|captions?|subt[íi]tulos|legendas(?:\s*\/\s*(?:cc|legendas\s+ocultas))?|sous-titres|untertitel|字幕|자막)/i;
export const OPTIONS_LABEL_RE = /^(?:options|opciones|opções|optionen|选项|選項|オプション|옵션)$/i;
export const NATIVE_OFF_LABEL_RE = /^(?:off|desactivados?|desativados?|désactivés?|aus|关闭|關閉|オフ|使用しない|사용\s*안\s*함)$/i;
const AUTO_TRANSLATE_RE = /^(?:auto(?:\s*[-‐‑–]\s*|\s+)translate|traducir\s+automáticamente|traducción\s+automática|tradução\s+automática|traduire\s+automatiquement|automatisch\s+übersetzen|自动翻译|自動翻譯|自動翻訳|자동\s*번역)$/i;
const ROOT_MENU_MARKER_RE = /^(?:playback\s+speed|quality|sleep\s+timer|voice\s+boost|velocidad\s+de\s+reproducción|calidad|velocidade\s+da\s+reprodução|qualidade|vitesse\s+de\s+lecture|qualité|wiedergabegeschwindigkeit|qualität|播放速度|画质|畫質|再生速度|画質|재생\s*속도|화질)$/i;

export const RADIO_IDS: Record<string, true> = { off: true, auto: true, native: true, ai: true };
export const PANEL_MARGIN = 24;
export const SPLIT_MIN_WIDTH = 560;
export const SPLIT_COLUMN_WIDTH = 280;
export const DRAWER_SELECTOR = '#bilayer-settings-drawer:not([data-state="closing"])';
export const SPLIT = `[${SPLIT_ATTR}="true"]`;
export const COLUMN = `[${COLUMN_ATTR}]`;
export const INJECTED_MENU = `:is([${SUBMENU_ATTR}="true"],${COLUMN})`;

export type PanelStyleProperty = "width" | "max-width" | "height" | "max-height" | "overflow-y";
export type SubmenuStyleSnapshot = Map<PanelStyleProperty, { value: string; priority: string; applied: string }>;

export function writeSubmenuStyle(node: HTMLElement, snapshot: SubmenuStyleSnapshot, property: PanelStyleProperty, value: string): void {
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

export function restoreSubmenuStyle(node: HTMLElement, snapshot: SubmenuStyleSnapshot): void {
  for (const [property, saved] of snapshot) {
    // YouTube may already have set dimensions for its next view in the same mutation batch.
    if (node.style.getPropertyValue(property) !== saved.applied || node.style.getPropertyPriority(property) !== saved.priority) continue;
    if (saved.value) node.style.setProperty(property, saved.value, saved.priority);
    else node.style.removeProperty(property);
  }
}

export function availableWidth(player: DOMRect | undefined, drawer: Element | null): number {
  if (!player) return 0;
  if (!drawer) return player.width;
  const layer = drawer.getBoundingClientRect();
  if (!layer.width || !layer.height || layer.bottom <= player.top || layer.top >= player.bottom
    || layer.right <= player.left || layer.left >= player.right) return player.width;
  return Math.max(0, layer.left - player.left);
}

export function menuIsVisible(node: HTMLElement | null, pageWindow: Window & typeof globalThis): boolean {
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

export const MENU_CSS = [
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

export function containPointer(node: HTMLElement): void {
  const stop = (event: Event): void => { event.stopPropagation(); };
  node.addEventListener("pointerdown", stop);
  node.addEventListener("mousedown", stop);
  node.addEventListener("click", stop);
}

export function bindActivation(node: HTMLElement, onActivate: () => void): void {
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

export function itemLabelText(element: Element): string {
  return (element.querySelector(".ytp-menuitem-label")?.textContent ?? element.textContent ?? "").trim();
}

export function insideInjectedSubmenu(node: Element): boolean {
  return Boolean(node.closest(`[${SUBMENU_ATTR}]`) || node.closest(COLUMN));
}

export function classifyPanel(header: HTMLElement | undefined, panelMenu: Element, getTrackLabels: () => readonly string[]): "subtitles" | "unsupported" | "other" {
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

export function createBrandIcon(pageDocument: Document): Element {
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
