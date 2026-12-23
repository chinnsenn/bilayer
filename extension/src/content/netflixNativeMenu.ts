import type { NativeMenu, NativeMenuController } from "./siteAdapter";
import type { NetflixDom } from "./netflixDom";
import { translator } from "../i18n";
type NetflixMenuOptions = Parameters<NativeMenu["observe"]>[0];
export interface NetflixNativeMenu extends NativeMenu {
  observe(options: NetflixMenuOptions): NativeMenuController;
}
export interface NetflixMenuTrack {
  isNoneTrack: boolean;
  displayName: string;
}
const COLUMN = "data-bilayer-native-column";
const ENTRY = "data-bilayer-entry";
// 播放器上沿留 8px，菜单与控制栏之间留 16px。
const MENU_VERTICAL_MARGIN = 24;
function setStyle<K extends keyof CSSStyleDeclaration>(node: HTMLElement, property: K, value: CSSStyleDeclaration[K]): void {
  if (node.style[property] !== value) node.style[property] = value;
}
function verticalInsets(style: CSSStyleDeclaration): number {
  return (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    + (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0);
}
function stopPointerPropagation(event: Event): void {
  event.stopPropagation();
}
function containPointerInteraction(node: HTMLElement): void {
  // 保留默认聚焦，但不让宿主先在按下时关菜单或在 click 时切换播放。
  node.addEventListener("pointerdown", stopPointerPropagation);
  node.addEventListener("mousedown", stopPointerPropagation);
  node.addEventListener("click", stopPointerPropagation);
}
export function createNetflixMenu(
  win: Window & typeof globalThis,
  doc: Document,
  dom: NetflixDom,
  getTracks: () => NetflixMenuTrack[]
): NetflixNativeMenu {
  let current: NativeMenuController | null = null;
  let active = true;
  let escapeDispatchedTo: HTMLElement | null = null;
  function panelIsVisible(panel: HTMLElement | null): boolean {
    for (let node: HTMLElement | null = panel; node; node = node.parentElement) {
      if (node.hidden || node.getAttribute("aria-hidden") === "true" || node.style.display === "none"
        || node.style.visibility === "hidden") return false;
      const style = win.getComputedStyle?.(node);
      if (style?.display === "none" || style?.visibility === "hidden") return false;
    }
    const bounds = panel?.getBoundingClientRect?.();
    return Boolean(panel && (!bounds || (bounds.width > 0 && bounds.height > 0)));
  }
  function close(): void {
    const panel = dom.panel();
    if (!panel || !panelIsVisible(panel)) {
      if (escapeDispatchedTo === panel) escapeDispatchedTo = null;
      return;
    }
    if (escapeDispatchedTo === panel || typeof win.KeyboardEvent !== "function") return;
    escapeDispatchedTo = panel;
    panel.dispatchEvent(new win.KeyboardEvent("keydown", {
      key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true
    }));
  }
  return {
    close,
    setActive(value) {
      active = value;
    },
    observe(options) {
      current?.dispose();
      let disposed = false;
      let status: "mounted" | "unavailable" = "unavailable";
      let panel: HTMLElement | null = null;
      let columns: HTMLElement | null = null;
      let columnsStyle: string | null = null;
      let column: HTMLElement | null = null;
      let entry: HTMLButtonElement | null = null;
      let entryLabel: HTMLSpanElement | null = null;
      let resize: ResizeObserver | null = null;
      let unsupported: Element | null = null;
      let submenu = false;
      let originalStyle: string | null = null;
      let modelKey = "";
      let pendingMore = 0;
      let columnWidth = 0;
      const nativeStyles = new Map<HTMLElement, string | null>();
      const nativeWidths = new Map<HTMLElement, number>();
      const hiddenColumns = new Map<HTMLElement, { hidden: HTMLElement["hidden"]; display: string }>();
      function restoreColumns(): void {
        for (const [node, state] of hiddenColumns) {
          node.hidden = state.hidden;
          node.style.display = state.display;
        }
        hiddenColumns.clear();
      }
      function resetSubmenu(): void {
        submenu = false;
        restoreColumns();
        const back = column?.querySelector<HTMLButtonElement>("[data-bilayer-back]");
        if (back) {
          back.hidden = true;
          back.style.display = "none";
        }
      }
      function restoreNativeStyles(): void {
        for (const [node, style] of nativeStyles) {
          if (style === null) node.removeAttribute("style");
          else node.setAttribute("style", style);
        }
        nativeStyles.clear();
      }
      function detach(): void {
        restoreColumns();
        restoreNativeStyles();
        column?.remove();
        entry?.remove();
        resize?.disconnect();
        if (columns && columns !== panel) {
          if (columnsStyle === null) columns.removeAttribute("style");
          else columns.setAttribute("style", columnsStyle);
        }
        if (panel) {
          if (originalStyle === null) panel.removeAttribute("style");
          else panel.setAttribute("style", originalStyle);
          for (const item of panel.querySelectorAll("[data-bilayer-native-off]")) item.removeAttribute("data-bilayer-native-off");
        }
        column = null;
        entry = null;
        entryLabel = null;
        panel = null;
        columns = null;
        columnsStyle = null;
        resize = null;
        originalStyle = null;
        modelKey = "";
        submenu = false;
        status = "unavailable";
        columnWidth = 0;
        nativeWidths.clear();
      }
      function unavailable(): void {
        status = "unavailable";
        if (panel && unsupported !== panel) {
          unsupported = panel;
          options.onUnsupported();
        }
      }
      function layout(): void {
        if (!panel || !columns || !column || !entry) return;
        const { playerBounds: player, controlsBounds: controls } = dom.snapshot();
        const native = Array.from(nativeWidths.keys());
        const available = player ? player.width - 16 : 0;
        const panelStyle = win.getComputedStyle(panel);
        // Netflix can retain a closed panel. Reopening starts on the native columns.
        if (panel.getBoundingClientRect().height <= 0 || panelStyle.visibility === "hidden") {
          if (submenu) resetSubmenu();
          status = "mounted";
          return;
        }
        if (!player || available <= 0) {
          unavailable();
          return;
        }
        // 面板隐藏期间测量的宽度可能全为 0；可见后按宿主实际列宽补齐。
        if (!columnWidth || native.some((child) => !(nativeWidths.get(child)! > 0))) {
          for (const child of native)
            if (!(nativeWidths.get(child)! > 0)) nativeWidths.set(child, child.getBoundingClientRect().width);
          if (!columnWidth) {
            columnWidth = column.previousElementSibling?.getBoundingClientRect().width ?? 0;
            setStyle(column, "flex", `0 0 ${columnWidth}px`);
          }
        }
        const maxWidth = `${available}px`;
        // 宿主会按菜单尺寸重定位浮层。控制栏位置独立于浮层尺寸，避免反复改写高度。
        const playerBottom = player.top + player.height;
        const availableHeight = Math.min(controls?.top ?? playerBottom, playerBottom) - player.top - MENU_VERTICAL_MARGIN;
        const panelInsets = verticalInsets(panelStyle);
        const maxHeight = `${Math.max(0, availableHeight - (panelStyle.boxSizing === "border-box" ? 0 : panelInsets))}px`;
        if (panel.style.maxWidth !== maxWidth) panel.style.maxWidth = maxWidth;
        if (panel.style.maxHeight !== maxHeight) panel.style.maxHeight = maxHeight;
        if (panel.style.overflowY !== "auto") panel.style.overflowY = "auto";
        setStyle(panel, "width", "max-content");
        // 第三列采用注入前字幕列宽；不读取尚未进入横向布局时的撑满宽度。
        const computed = columns === panel ? panelStyle : win.getComputedStyle(columns);
        const columnInsets = columns === panel ? panelInsets : panelInsets + verticalInsets(computed);
        const padding = (Number.parseFloat(computed.paddingLeft) || 0) + (Number.parseFloat(computed.paddingRight) || 0);
        const gaps = (Number.parseFloat(computed.columnGap) || 0) * native.length;
        const width = native.reduce((sum, child) => sum + nativeWidths.get(child)!, 0) + columnWidth + padding + gaps;
        const narrow = submenu || width > available;
        entry.hidden = !narrow || submenu;
        setStyle(entry, "display", entry.hidden ? "none" : "flex");
        column.hidden = narrow && !submenu;
        setStyle(column, "display", column.hidden ? "none" : "flex");
        setStyle(column, "maxHeight", `${Math.max(0, availableHeight - columnInsets)}px`);
        setStyle(columns, "display", "flex");
        setStyle(columns, "flexDirection", "row");
        setStyle(columns, "flexWrap", narrow ? "wrap" : "nowrap");
        setStyle(columns, "alignItems", narrow && !submenu ? "flex-start" : "");
        setStyle(columns, "alignContent", narrow && !submenu ? "flex-start" : "");
        setStyle(columns, "width", "max-content");
        setStyle(columns, "maxWidth", maxWidth);
        for (const child of native) {
          if (!nativeStyles.has(child)) nativeStyles.set(child, child.getAttribute("style"));
          setStyle(child, "flex", `0 0 ${nativeWidths.get(child)}px`);
          setStyle(child, "maxWidth", "100%");
        }
        status = "mounted";
      }
      function activate(id: string): void {
        if (id === "more") {
          close();
          pendingMore = win.requestAnimationFrame(() => {
            pendingMore = 0;
            if (!disposed) options.onMore();
          });
          return;
        }
        if (id === "off" || id === "auto" || id === "native" || id === "ai")
          options.onAction({ type: "secondSubtitle", value: { kind: id } });
        else if (id === "connectProvider") options.onAction({ type: "connectProvider" });
        else if (id.startsWith("track:"))
          options.onAction({ type: "secondSubtitle", value: { kind: "track", trackKey: id.slice(6) } });
      }
      function sync(): void {
        if (disposed) return;
        const next = active ? dom.panel() : null;
        if (next !== panel) {
          detach();
          panel = next;
          originalStyle = panel?.getAttribute("style") ?? null;
          unsupported = null;
        }
        if (!panel) { escapeDispatchedTo = null; return; }
        if (!panelIsVisible(panel)) escapeDispatchedTo = null;
        const nativeItems = Array.from(panel.querySelectorAll<HTMLLIElement>("li[data-uia]")).filter((li) =>
          li.getAttribute("data-uia")?.startsWith("subtitle-item")
        );
        const selected = nativeItems.find((li) => li.getAttribute("data-uia")?.startsWith("subtitle-item-selected"));
        const plain = nativeItems.find((li) => !li.getAttribute("data-uia")?.startsWith("subtitle-item-selected"));
        const nativeColumn = selected?.closest("ul")?.parentElement;
        const heading = nativeColumn?.querySelector("h3");
        const list = nativeColumn?.querySelector("ul");
        const check = selected?.querySelector("svg");
        const container = nativeColumn?.parentElement;
        if (!selected || !plain || !heading || !list || !check || !nativeColumn || !container || !panel.contains(container)) {
          detach();
          panel = next;
          originalStyle = panel?.getAttribute("style") ?? null;
          unavailable();
          return;
        }
        if (columns !== container) {
          if (columns) detach();
          panel = next;
          originalStyle = panel!.getAttribute("style");
          columns = container;
          columnsStyle = columns.getAttribute("style");
          for (const child of Array.from(columns.children) as HTMLElement[]) {
            nativeWidths.set(child, child.getBoundingClientRect().width);
          }
        }
        const tracks = getTracks();
        nativeItems.forEach((item, index) => {
          const track = tracks[index];
          const suffix = item.getAttribute("data-uia")?.replace(/^subtitle-item-(?:selected-)?/, "");
          const hideOff = nativeItems.length === tracks.length && track?.isNoneTrack === true && suffix === track.displayName;
          if (hideOff === item.hasAttribute("data-bilayer-native-off")) return;
          if (hideOff) item.setAttribute("data-bilayer-native-off", "");
          else item.removeAttribute("data-bilayer-native-off");
        });
        const model = options.render();
        const key = JSON.stringify({ title: model.title, items: model.items });
        if (column?.isConnected) {
          if (key === modelKey) {
            layout();
            return;
          }
        }
        const focused = column?.contains(doc.activeElement) ? (doc.activeElement as Element).getAttribute("data-bilayer-item") : null;
        const scroll = column?.querySelector("ul")?.scrollTop ?? 0;
        const focusedBack = Boolean(
          column?.contains(doc.activeElement) && (doc.activeElement as Element).hasAttribute("data-bilayer-back")
        );
        column?.remove();
        column = doc.createElement("div");
        column.className = nativeColumn.className;
        column.setAttribute(COLUMN, "");
        column.style.minWidth = "0";
        column.style.overflowWrap = "anywhere";
        column.style.flex = `0 0 ${nativeWidths.get(nativeColumn)}px`;
        columnWidth = nativeWidths.get(nativeColumn)!;
        column.style.flexDirection = "column";
        column.style.maxWidth = "100%";
        column.style.boxSizing = "border-box";
        column.style.minHeight = "0";
        // 宿主播放器层可默认透传鼠标；注入列不能依赖仅匹配原生控件的命中规则。
        column.style.pointerEvents = "auto";
        containPointerInteraction(column);
        const interactionStyle = doc.createElement("style");
        interactionStyle.textContent = `
          [data-bilayer-native-off] { display: none !important; }
          [data-bilayer-native-column] [data-bilayer-item] {
            pointer-events: auto;
            cursor: pointer;
            border-radius: 6px;
            padding-inline: 8px !important;
            box-sizing: border-box;
          }
          [data-bilayer-native-column] [data-bilayer-item] > div {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
            box-sizing: border-box;
          }
          [data-bilayer-native-column] .bl2-nf-check {
            flex: 0 0 18px;
            width: 18px;
            height: 18px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
          }
          [data-bilayer-native-column] .bl2-nf-check > svg {
            width: 16px;
            height: 16px;
            display: block;
          }
          [data-bilayer-native-column] .bl2-nf-label {
            flex: 1 1 auto;
            min-width: 0;
          }
          [data-bilayer-native-column] [data-bilayer-item][aria-disabled="true"] { cursor: default; }
          [data-bilayer-native-column] [data-bilayer-item]:not([aria-disabled="true"]):is(:hover, :focus-visible),
          [data-bilayer-native-column] [data-bilayer-item]:not([aria-disabled="true"]):is(:hover, :focus-visible) div {
            color: ${win.getComputedStyle(selected.querySelector("div > div") ?? selected).color};
          }
          [data-bilayer-native-column] [data-bilayer-item]:not([aria-disabled="true"]):is(:hover, :focus-visible),
          [data-bilayer-native-column] [data-bilayer-back]:is(:hover, :focus-visible),
          [data-bilayer-entry]:is(:hover, :focus-visible) {
            background: rgb(255 255 255 / 10%);
          }
          [data-bilayer-native-column] [data-bilayer-item]:focus-visible,
          [data-bilayer-native-column] [data-bilayer-back]:focus-visible,
          [data-bilayer-entry]:focus-visible { outline: 1px solid currentColor; outline-offset: -1px; }
          [data-bilayer-native-column] [data-bilayer-item="more"],
          [data-bilayer-native-column] [data-bilayer-item="more"] div {
            color: #f4935c;
            font-weight: 700;
          }
        `;
        const title = doc.createElement("h3");
        title.className = heading.className;
        title.textContent = model.title;
        title.style.font = win.getComputedStyle(heading).font;
        const back = doc.createElement("button");
        back.type = "button";
        // 原型子菜单独立一行「← Back」置于列标题上方；箭头只是装饰，可访问名不得重复读出箭头。
        const backLabel = translator.nativeCopyT()("netflixMenuBack");
        back.className = plain.className;
        back.textContent = `← ${backLabel}`;
        back.setAttribute("aria-label", backLabel);
        back.setAttribute("data-bilayer-back", "");
        back.hidden = !submenu;
        back.style.display = back.hidden ? "none" : "block";
        back.style.width = "100%";
        back.style.textAlign = "left";
        back.style.borderRadius = "6px 6px 0 0";
        back.style.background = "transparent";
        back.style.border = "0";
        back.style.borderBottom = "1px solid rgb(255 255 255 / 12%)";
        back.style.paddingBottom = "8px";
        back.style.marginBottom = "8px";
        back.style.color = "inherit";
        back.style.font = win.getComputedStyle(plain).font;
        back.style.cursor = "pointer";
        back.addEventListener("click", () => {
          resetSubmenu();
          layout();
          entry?.focus();
        });
        const items = doc.createElement("ul");
        items.className = list.className;
        items.style.overflowY = "auto";
        items.style.minHeight = "0";
        items.style.flex = "1 1 auto";
        items.style.paddingBottom = "8px";
        items.style.boxSizing = "border-box";
        for (const item of model.items) {
          const li = doc.createElement("li");
          li.className = item.selected ? selected.className : plain.className;
          li.style.font = win.getComputedStyle(item.selected ? selected : plain).font;
          li.setAttribute("data-bilayer-item", item.id);
          li.tabIndex = item.disabled ? -1 : 0;
          li.setAttribute("role", "button");
          if (item.selected) li.setAttribute("aria-current", "true");
          if (item.disabled) li.setAttribute("aria-disabled", "true");
          li.title = item.hint;
          const box = doc.createElement("div");
          const checkSlot = doc.createElement("span");
          checkSlot.className = "bl2-nf-check";
          checkSlot.setAttribute("aria-hidden", "true");
          if (item.selected) {
            const icon = check.cloneNode(true) as Element;
            icon.removeAttribute("data-uia");
            icon.removeAttribute("data-icon-id");
            checkSlot.append(icon);
          }
          box.append(checkSlot);
          const label = doc.createElement("div");
          const nativeLabelClass = (item.selected ? selected : plain).querySelector("div > div")?.className ?? "";
          label.className = nativeLabelClass ? `${nativeLabelClass} bl2-nf-label` : "bl2-nf-label";
          label.textContent = item.label;
          box.append(label);
          if (item.id === "more") {
            const chevron = doc.createElement("span");
            chevron.textContent = "›";
            chevron.setAttribute("aria-hidden", "true");
            chevron.style.flexShrink = "0";
            chevron.style.marginInlineStart = "8px";
            box.append(chevron);
          }
          li.append(box);
          const choose = () => {
            if (!item.disabled) activate(item.id);
          };
          li.addEventListener("click", choose);
          li.addEventListener("keydown", (event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const focusable = (Array.from(items.children) as HTMLElement[])
                .filter((candidate) => candidate.getAttribute("aria-disabled") !== "true");
              if (!focusable.length) return;
              const currentIndex = focusable.indexOf(li);
              const delta = event.key === "ArrowDown" ? 1 : -1;
              const nextIndex = currentIndex < 0
                ? (delta > 0 ? 0 : focusable.length - 1)
                : (currentIndex + delta + focusable.length) % focusable.length;
              event.preventDefault();
              event.stopPropagation();
              focusable[nextIndex].focus();
              return;
            }
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              choose();
            }
          });
          li.addEventListener("keyup", (event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          });
          items.append(li);
        }
        column.append(back, title, items, interactionStyle);
        columns.append(column);
        items.scrollTop = scroll;
        if (focused)
          (
            Array.from(items.children).find((node) => node.getAttribute("data-bilayer-item") === focused) as HTMLElement | undefined
          )?.focus();
        if (focusedBack) back.focus();
        if (!entry) {
          entry = doc.createElement("button");
          entry.type = "button";
          entry.className = plain.className;
          entry.setAttribute(ENTRY, "");
          entry.style.flexBasis = "100%";
          entry.style.width = "100%";
          entry.style.whiteSpace = "normal";
          entry.style.alignItems = "center";
          entry.style.justifyContent = "space-between";
          entry.style.textAlign = "left";
          entry.style.font = win.getComputedStyle(plain).font;
          entry.style.fontWeight = "700";
          entry.style.color = "#f4935c";
          entry.style.background = "transparent";
          entry.style.border = "0";
          entry.style.borderTop = "1px solid rgb(255 255 255 / 12%)";
          entry.style.marginTop = "6px";
          entry.style.padding = "10px 8px 8px";
          entry.style.borderRadius = "0 0 6px 6px";
          entry.style.pointerEvents = "auto";
          entry.style.cursor = "pointer";
          entryLabel = doc.createElement("span");
          const entryChevron = doc.createElement("span");
          entryChevron.textContent = "›";
          entryChevron.setAttribute("aria-hidden", "true");
          entryChevron.style.flexShrink = "0";
          entryChevron.style.marginInlineStart = "8px";
          entry.append(entryLabel, entryChevron);
          containPointerInteraction(entry);
          entry.addEventListener("click", () => {
            submenu = true;
            for (const child of nativeWidths.keys()) {
              hiddenColumns.set(child, { hidden: child.hidden, display: child.style.display });
              child.hidden = true;
              child.style.display = "none";
            }
            const back = column?.querySelector<HTMLButtonElement>("[data-bilayer-back]");
            if (back) {
              back.hidden = false;
              back.style.display = "block";
              layout();
              back.focus();
            }
          });
          columns.append(entry);
        }
        if (entryLabel) entryLabel.textContent = model.title;
        modelKey = key;
        if (typeof ResizeObserver === "function" && !resize) {
          resize = new ResizeObserver(layout);
          resize.observe(columns);
        }
        layout();
      }
      const stop = dom.observe(() => sync());
      const controller: NativeMenuController = {
        get status() {
          return status;
        },
        update: sync,
        dispose() {
          if (disposed) return;
          disposed = true;
          stop();
          win.cancelAnimationFrame(pendingMore);
          detach();
          if (current === controller) current = null;
        }
      };
      current = controller;
      return controller;
    }
  };
}
