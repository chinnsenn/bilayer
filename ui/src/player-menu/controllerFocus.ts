// [INPUT]: 依赖 stage/shadow/portal/document 读取器与 nativeOnly 查询回调。
// [OUTPUT]: 导出 containsElement、isDismissKey 与 createMenuFocusController。
// [POS]: ui/src/player-menu 的菜单焦点记忆、阴影根聚焦探测与键盘导航子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

/** 菜单项可聚焦的标签表；原生表单控件（select/input/textarea）保留自己的按键语义。 */
const FOCUSABLE_TAGS: Record<string, true> = { button: true, select: true, input: true, textarea: true };

export function containsElement(root: Element | null, element: Element | null): boolean {
  for (let current = element; current; current = current.parentElement) {
    if (current === root) return true;
  }
  return false;
}

export function isDismissKey(event: KeyboardEvent): boolean {
  return event.key === "Escape" && !event.defaultPrevented && !event.isComposing
    && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export interface MenuFocusDeps {
  doc: Document;
  getPortal(): HTMLElement | null;
  getShadow(): ShadowRoot | null;
  getStage(): HTMLElement | null;
  isNativeOnly(): boolean;
}

export interface MenuFocusController {
  trackMenuFocus(event: Event): void;
  activeInStage(): HTMLElement | null;
  enterMenuFocus(): void;
  canRecoverMenuFocus(): boolean;
  menuKeydown(event: KeyboardEvent): void;
}

export function createMenuFocusController(deps: MenuFocusDeps): MenuFocusController {
  const { doc } = deps;
  let lastFocusedKey: string | null = null;

  /** 菜单内 focusin 记录活动项 data-fid；重开与重渲染都按它恢复焦点。 */
  function trackMenuFocus(event: Event): void {
    const target = event.target as Element | null;
    const key = target?.getAttribute?.("data-fid");
    if (typeof key === "string" && key) lastFocusedKey = key;
    // 只滚动嵌入帧内的列表，不移动宿主页面。
    if (!deps.isNativeOnly() || !target) return;
    const body = target.closest<HTMLElement>(".bl2-video-panel-body");
    if (!body || body.scrollHeight <= body.clientHeight) return;
    const viewport = body.getBoundingClientRect();
    const item = target.getBoundingClientRect();
    if (item.top < viewport.top) body.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) body.scrollTop += item.bottom - viewport.bottom;
  }

  function activeInStage(): HTMLElement | null {
    // closed ShadowRoot 下 document.activeElement 指向宿主，真实焦点在 shadow.activeElement。
    const root = deps.getShadow() as (ShadowRoot & { activeElement?: Element | null }) | null;
    const active = root?.activeElement ?? doc.activeElement ?? null;
    return containsElement(deps.getStage(), active) ? (active as HTMLElement) : null;
  }

  function isFocusableItem(element: Element): element is HTMLElement {
    const tag = element.tagName?.toLowerCase() ?? "";
    const interactive = FOCUSABLE_TAGS[tag] === true || (tag === "a" && element.hasAttribute("href"));
    if (!interactive) return false;
    return !element.hasAttribute("disabled")
      && element.getAttribute("tabindex") !== "-1"
      && element.getAttribute("aria-hidden") !== "true";
  }

  function stageFocusables(): HTMLElement[] {
    const scope: (Element & { querySelectorAll?: (selector: string) => ArrayLike<Element> }) | null = deps.getStage();
    if (!scope || typeof scope.querySelectorAll !== "function") return [];
    return Array.from(scope.querySelectorAll("*")).filter(isFocusableItem);
  }

  function menuItems(): HTMLElement[] {
    return stageFocusables().filter((element) => element.hasAttribute("data-fid"));
  }

  function rememberedItem(items: HTMLElement[]): HTMLElement | undefined {
    if (lastFocusedKey === null) return undefined;
    return items.find((element) => element.getAttribute("data-fid") === lastFocusedKey);
  }

  function enterMenuFocus(): void {
    const items = menuItems();
    const pool = items.length ? items : stageFocusables();
    (rememberedItem(items) ?? pool[0])?.focus({ preventScroll: true });
  }

  function canRecoverMenuFocus(): boolean {
    const active = doc.activeElement;
    return !active || active === doc.body || active === deps.getPortal();
  }

  function focusMenuStep(delta: number): void {
    const items = menuItems();
    if (!items.length) return;
    const active = activeInStage();
    const index = active ? items.indexOf(active) : -1;
    const next = index < 0
      ? (delta > 0 ? 0 : items.length - 1)
      : (index + delta + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  }

  /** 菜单内键盘导航：Tab 循环 + 按钮/开关项移动键；原生表单控件不拦截。 */
  function menuKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const inside = containsElement(deps.getStage(), event.target as Element | null);
    if (event.key === "Tab") {
      const items = stageFocusables();
      if (!items.length) return;
      const active = activeInStage();
      const index = active ? items.indexOf(active) : -1;
      const wrap = event.shiftKey ? index <= 0 : index < 0 || index === items.length - 1;
      if (inside && !wrap) return;
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
      return;
    }
    if (!inside) return;
    const active = activeInStage();
    if (!active) return;
    const tag = active.tagName?.toLowerCase() ?? "";
    // 原生控件保留方向键与 Home/End（WCAG 2.1.1）；它们的值变更依赖这些键。
    if (tag === "select" || tag === "input" || tag === "textarea") return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusMenuStep(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const items = menuItems();
      const next = event.key === "End" ? items[items.length - 1] : items[0];
      next?.focus({ preventScroll: true });
    }
  }

  return {
    trackMenuFocus,
    activeInStage,
    enterMenuFocus,
    canRecoverMenuFocus,
    menuKeydown,
  };
}
