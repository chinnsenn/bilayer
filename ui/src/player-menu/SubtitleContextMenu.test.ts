import { afterEach, describe, expect, it } from "vitest";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import type { RolldownOutput } from "rolldown";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import type { Component, createRenderer, h, nextTick } from "vue";
import type { i18n } from "i18next";
import type I18NextVue from "i18next-vue";

const componentPath = fileURLToPath(new URL("./SubtitleContextMenu.vue", import.meta.url));
const result = await build({
  configFile: false,
  resolve: { dedupe: ["vue"] },
  logLevel: "silent",
  publicDir: false,
  plugins: [vue(), {
    name: "context-menu-test-entry",
    resolveId(id) {
      return id === "virtual:context-menu-test" ? "\0context-menu-test" : null;
    },
    load(id) {
      if (id !== "\0context-menu-test") return null;
      return `
        import SubtitleContextMenu from ${JSON.stringify(componentPath)};
        import { createRenderer, h, nextTick } from "vue";
        import i18next from "i18next";
        import I18NextVue from "i18next-vue";
        globalThis.contextMenuExports = { SubtitleContextMenu, createRenderer, h, nextTick, i18next, I18NextVue };
      `;
    },
  }],
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    target: "esnext",
    rollupOptions: {
      input: "virtual:context-menu-test",
      output: { format: "iife", name: "ContextMenuTest" },
    },
  },
});
const bundles = (Array.isArray(result) ? result : [result]) as RolldownOutput[];
const code = bundles.flatMap((bundle) => bundle.output)
  .filter((chunk) => chunk.type === "chunk")
  .map((chunk) => chunk.code)
  .join("\n");

class HostNode {
  parentNode: HostNode | null = null;
  children: HostNode[] = [];
  props: Record<string, unknown> = {};
  ownerDocument = { defaultView: undefined };
  nodeType = 1;
  text = "";
  focused = false;

  constructor(public tagName: string) {}

  closest() {
    return null;
  }

  getAttribute(name: string) {
    return this.props[name] ?? null;
  }

  hasAttribute(name: string) {
    return name in this.props;
  }

  get parentElement() {
    return this.parentNode;
  }

  focus() {
    this.focused = true;
  }
}

function descendants(node: HostNode): HostNode[] {
  return [node, ...node.children.flatMap(descendants)];
}

function textOf(node: HostNode): string {
  if (node.nodeType === 8) return "";
  return node.text + node.children.map(textOf).join("");
}

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

const entries = () => [
  { id: "primary" as const, text: "原文", disabled: false },
  { id: "secondary" as const, text: "", disabled: true },
  { id: "both" as const, text: "原文", disabled: false },
  { id: "request" as const, text: "", disabled: false },
];

async function mountContextMenu(
  copy: (text: string) => Promise<boolean> = async () => true,
  viewRequest: () => Promise<"opened" | "unavailable" | "stale" | "failed"> = async () => "unavailable",
  extraProps: Record<string, unknown> = {},
  menuRect?: { width: number; height: number },
) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const document = {
    createElement: (tag: string) => new HostNode(tag),
    head: { appendChild() {} },
    querySelector: () => null,
  };
  const scope = {
    document,
    Element: HostNode,
    HTMLElement: HostNode,
    SVGElement: HostNode,
    console,
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: (id: number) => {
      timers[id - 1] = { fn: () => {}, ms: 0 };
    },
    contextMenuExports: undefined as unknown,
  };
  runInNewContext(code, scope);
  const api = scope.contextMenuExports as unknown as {
    SubtitleContextMenu: Component;
    createRenderer: typeof createRenderer;
    h: typeof h;
    nextTick: typeof nextTick;
    i18next: i18n;
    I18NextVue: typeof I18NextVue;
  };
  await api.i18next.init({
    lng: "en",
    resources: {
      en: {
        translation: {
          playbackContextCopyFirst: "Copy first line",
          playbackContextCopySecond: "Copy second line",
          playbackContextCopyBoth: "Copy both lines",
          playbackContextMenuLabel: "Subtitle actions",
          playbackContextCopied: "Copied",
          playbackContextCopyFailed: "Copy failed",
          playbackContextViewRequest: "Check translation status",
          playbackContextAdjustAppearance: "Adjust appearance",
          playbackContextRequestUnavailable: "No request record available",
          playbackContextRequestStale: "Playback changed; no request record available",
          playbackContextRequestFailed: "Could not open request record",
        },
      },
    },
  });
  const renderer = api.createRenderer<HostNode, HostNode>({
    createElement: (tag) => {
      const node = new HostNode(tag);
      if (tag === "div" && menuRect) {
        Object.assign(node, {
          offsetWidth: menuRect.width,
          offsetHeight: menuRect.height,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: menuRect.width, height: menuRect.height }),
        });
      }
      return node;
    },
    createText: (text) => Object.assign(new HostNode("#text"), { text, nodeType: 3 }),
    createComment: (text) => Object.assign(new HostNode("#comment"), { text, nodeType: 8 }),
    setText(node, text) {
      node.text = text;
    },
    setElementText(node, text) {
      node.text = text;
    },
    parentNode: (node) => node.parentNode,
    nextSibling: (node) => node.parentNode?.children[node.parentNode.children.indexOf(node) + 1] ?? null,
    patchProp(node, key, _old, value) {
      node.props[key] = value;
    },
    setScopeId() {},
    insert(node, parent, anchor = null) {
      if (node.parentNode) node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1);
      const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;
      parent.children.splice(index, 0, node);
      node.parentNode = parent;
    },
    remove(node) {
      node.parentNode?.children.splice(node.parentNode.children.indexOf(node), 1);
      node.parentNode = null;
    },
  });
  const root = new HostNode("root");
  let closes = 0;
  let appearanceEdits = 0;
  const app = renderer.createApp({
    render: () => api.h(api.SubtitleContextMenu, {
      entries: entries(),
      position: { x: 24, y: 48 },
      copy,
      viewRequest,
      adjustAppearance: () => { appearanceEdits++; closes++; },
      close: () => { closes++; },
      ...extraProps,
    }),
  });
  app.use(api.I18NextVue, { i18next: api.i18next });
  app.mount(root);
  disposers.push(() => app.unmount());
  const flush = async () => {
    await api.nextTick();
    await api.nextTick();
  };
  await flush();
  const find = (predicate: (node: HostNode) => boolean) => descendants(root).find(predicate);
  const all = (predicate: (node: HostNode) => boolean) => descendants(root).filter(predicate);
  const byClass = (name: string) => find((node) => String(node.props.class ?? "").split(/\s+/).includes(name));
  const buttons = () => all((node) => node.tagName === "button");
  const key = async (keyName: string, shiftKey = false) => {
    const calls = { prevent: 0, stop: 0 };
    const handler = byClass("bl2-context-menu")?.props.onKeydown;
    if (typeof handler === "function") {
      (handler as (event: unknown) => void)({
        key: keyName,
        shiftKey,
        preventDefault() { calls.prevent++; },
        stopPropagation() { calls.stop++; },
      });
    }
    await flush();
    return calls;
  };
  const click = async (node: HostNode) => {
    for (const handler of [node.props.onClick].flat() as Array<(event: unknown) => void>) {
      handler?.({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    }
    await flush();
  };
  return { root, find, all, byClass, buttons, key, click, timers, flush, closes: () => closes, appearanceEdits: () => appearanceEdits };
}

describe("subtitle context menu presentation", () => {
  it("adds a keyboard-reachable glossary action only when supplied and calls the frozen host action", async () => {
    let adds = 0;
    const menu = await mountContextMenu(undefined, undefined, { addGlossary: async () => { adds++; return true; } });
    const glossary = menu.buttons()[4]!;
    expect(glossary.props.role).toBe("menuitem");
    await menu.key("End");
    expect(menu.buttons()[5]!.focused).toBe(true);
    await menu.key("ArrowUp");
    expect(glossary.focused).toBe(true);
    await menu.click(glossary);
    expect(adds).toBe(1);
  });
  it("failed glossary navigation produces an announced status instead of silently closing", async () => {
    const menu = await mountContextMenu(undefined, undefined, { addGlossary: async () => false });
    await menu.click(menu.buttons()[4]!);
    expect(menu.byClass("bl2-context-menu-status")?.props.role).toBe("status");
    expect(menu.closes()).toBe(0);
  });
  it("calls the appearance action so the host can close and enter edit mode", async () => {
    const menu = await mountContextMenu();
    await menu.click(menu.buttons()[4]!);
    expect(menu.appearanceEdits()).toBe(1);
    expect(menu.closes()).toBe(1);
  });

  it("renders three copy actions plus the translation status action and keeps the empty copy row disabled", async () => {
    const { buttons, byClass } = await mountContextMenu();
    expect(byClass("bl2-context-menu")?.props.role).toBe("menu");
    expect(byClass("bl2-context-menu")?.props["aria-label"]).toBe("Subtitle actions");
    const items = buttons();
    expect(items).toHaveLength(5);
    expect(items.map(textOf)).toEqual(["Copy first line", "Copy second line", "Copy both lines", "Check translation status", "Adjust appearance"]);
    expect(items.map((item) => Boolean(item.props.disabled))).toEqual([false, true, false, false, false]);
    expect(items[0]!.props.role).toBe("menuitem");
  });

  it("focuses the first enabled item and moves with arrows, Home and End", async () => {
    const { buttons, key } = await mountContextMenu();
    expect(buttons()[0]!.focused).toBe(true);
    await key("ArrowDown");
    expect(buttons()[2]!.focused).toBe(true);
    await key("ArrowDown");
    expect(buttons()[3]!.focused).toBe(true);
    await key("ArrowDown");
    expect(buttons()[4]!.focused).toBe(true);
    await key("ArrowDown");
    expect(buttons()[0]!.focused).toBe(true);
    await key("End");
    expect(buttons()[4]!.focused).toBe(true);
    await key("Home");
    expect(buttons()[0]!.focused).toBe(true);
    await key("ArrowUp");
    expect(buttons()[4]!.focused).toBe(true);
  });

  it("stops internal pointer and key events from reaching the player", async () => {
    const { byClass, key } = await mountContextMenu();
    const menu = byClass("bl2-context-menu")!;
    for (const name of ["onPointerdown", "onPointerup", "onMousedown", "onMouseup", "onClick", "onContextmenu", "onKeyup", "onKeypress"]) {
      let stopped = false;
      const handler = menu.props[name] as (event: { stopPropagation(): void; preventDefault(): void }) => void;
      handler({ stopPropagation() { stopped = true; }, preventDefault() {} });
      expect(stopped, `${name} should not bubble to the player`).toBe(true);
    }
    const tab = await key("Tab");
    expect(tab).toEqual({ prevent: 1, stop: 1 });
  });

  it("wraps Tab and Shift+Tab across enabled items", async () => {
    const { buttons, key } = await mountContextMenu();
    expect(buttons()[0]!.focused).toBe(true);
    await key("Tab");
    expect(buttons()[2]!.focused).toBe(true);
    await key("Tab", true);
    expect(buttons()[0]!.focused).toBe(true);
    await key("Tab", true);
    expect(buttons()[4]!.focused).toBe(true);
  });

  it("reports an unavailable request without pretending a copy happened", async () => {
    const { buttons, click, find, timers, flush } = await mountContextMenu();
    await click(buttons()[3]!);
    expect(find((node) => node.props.class === "bl2-context-menu-status")?.text).toBe("No request record available");
    expect(timers[0]?.ms).toBe(1200);
    timers[0]!.fn();
    await flush();
    expect(find((node) => node.props.class === "bl2-context-menu-status")).toBeUndefined();
  });

  it("shows Copied and closes after 800ms on a successful copy", async () => {
    const copied: string[] = [];
    const { buttons, click, find, timers, flush, closes } = await mountContextMenu(async (text) => {
      copied.push(text);
      return true;
    });
    await click(buttons()[0]!);
    expect(copied).toEqual(["原文"]);
    expect(find((node) => node.props.class === "bl2-context-menu-status")?.text).toBe("Copied");
    expect(timers[0]?.ms).toBe(800);
    expect(closes()).toBe(0);
    timers[0]!.fn();
    await flush();
    expect(closes()).toBe(1);
  });

  it("shows Copy failed when the clipboard path rejects", async () => {
    const { buttons, click, find } = await mountContextMenu(async () => Promise.reject(new Error("denied")));
    await click(buttons()[0]!);
    expect(find((node) => node.props.class === "bl2-context-menu-status")?.text).toBe("Copy failed");
  });

  it("closes on Escape", async () => {
    const menu = await mountContextMenu();
    await menu.key("Escape");
    expect(menu.closes()).toBe(1);
  });

  it("flips upward using measured height when pointer sits near the player bottom edge", async () => {
    const { byClass } = await mountContextMenu(
      async () => true,
      async () => "unavailable",
      { pointer: { x: 300, y: 460 }, bounds: { width: 800, height: 500 } },
      { width: 224, height: 252 },
    );
    const style = byClass("bl2-context-menu")?.props.style as { left: string; top: string } | undefined;
    // 460 + 252 > 500 - 8 → 向上翻转至 460 - 252 = 208px，不裁切底部菜单项。
    expect(style?.top).toBe("208px");
    expect(style?.left).toBe("300px");
  });
});
