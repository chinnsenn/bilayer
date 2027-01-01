// [INPUT]: YouTube 原生字幕菜单、播放器和设置面板视口边界。
// [OUTPUT]: 提供第二字幕分栏、窄屏子菜单和原生选项入口。
// [POS]: content/ 的 YouTube 菜单适配器，按可用空间切换布局。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ColumnItem, ColumnModel, NativeMenu, NativeMenuController } from "./siteAdapter";
import { translator } from "../i18n";
import {
  BACK_ATTR,
  COLUMN,
  COLUMN_ATTR,
  DRAWER_SELECTOR,
  ENTRY_ATTR,
  FOOTER_ATTR,
  GROUP_START_ATTR,
  ITEMS_ATTR,
  ITEM_ATTR,
  MENU_CSS,
  NATIVE_OFF_ATTR,
  NATIVE_OFF_LABEL_RE,
  OPTIONS_LABEL_RE,
  PANEL_MARGIN,
  RADIO_IDS,
  SPLIT,
  SPLIT_ATTR,
  SPLIT_COLUMN_WIDTH,
  SPLIT_MIN_WIDTH,
  STYLE_ID,
  SUBMENU_ATTR,
  availableWidth,
  bindActivation,
  classifyPanel,
  containPointer,
  createBrandIcon,
  insideInjectedSubmenu,
  itemLabelText,
  menuIsVisible,
  restoreSubmenuStyle,
  writeSubmenuStyle,
  type PanelStyleProperty,
  type SubmenuStyleSnapshot,
} from "./youtubeNativeMenuStyles";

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
        header.append(createBrandIcon(pageDocument));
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
        const fits = leftWidth > 0 && availableWidth(playerBounds, drawer) >= requiredWidth;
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
