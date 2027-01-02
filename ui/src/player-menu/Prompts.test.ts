import { afterEach, describe, expect, it, vi } from "vitest";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import type { RolldownOutput } from "rolldown";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import type { Component, createRenderer, h, nextTick } from "vue";
import type { i18n } from "i18next";
import type I18NextVue from "i18next-vue";
import type { PromptCoachStep, PromptView } from "./promptView";

const promptsPath = fileURLToPath(new URL("./Prompts.vue", import.meta.url));
const result = await build({
  configFile: false,
  resolve: { dedupe: ["vue"] },
  logLevel: "silent",
  publicDir: false,
  plugins: [vue(), {
    name: "prompts-test-entry",
    resolveId(id) {
      return id === "virtual:prompts-test" ? "\0prompts-test" : null;
    },
    load(id) {
      if (id !== "\0prompts-test") return null;
      return `
        import Prompts from ${JSON.stringify(promptsPath)};
        import { createRenderer, h, nextTick, ref } from "vue";
        import i18next from "i18next";
        import I18NextVue from "i18next-vue";
        globalThis.promptsExports = { Prompts, createRenderer, h, nextTick, ref, i18next, I18NextVue };
      `;
    },
  }],
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    target: "esnext",
    rollupOptions: {
      input: "virtual:prompts-test",
      output: { format: "iife", name: "PromptsTest" },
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
  vi.useRealTimers();
  for (const dispose of disposers.splice(0)) dispose();
});

const view = (overrides: Partial<PromptView> = {}): PromptView => ({
  key: "k",
  title: "promptTitle",
  message: "promptBody",
  close: () => {},
  ...overrides,
});

async function mountPrompts(
  prompt: PromptView | null,
  options: {
    controlsVisible?: boolean;
    coach?: PromptCoachStep[];
    narrow?: boolean;
    entry?: { x: number; bottomY: number; pointer: number; width: number };
    onPromptReady?: (setPrompt: (next: PromptView) => void) => void;
  } = {},
): Promise<{
  root: HostNode;
  find: (predicate: (node: HostNode) => boolean) => HostNode | undefined;
  all: (predicate: (node: HostNode) => boolean) => HostNode[];
  byClass: (name: string) => HostNode | undefined;
  click: (node: HostNode) => Promise<void>;
  flush: () => Promise<void>;
  setPrompt: (next: PromptView) => void;
}> {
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
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    promptsExports: undefined,
  };
  runInNewContext(code, scope);
  const api = scope.promptsExports as unknown as {
    Prompts: Component;
    createRenderer: typeof createRenderer;
    h: typeof h;
    nextTick: typeof nextTick;
    ref: (value: PromptView | null) => { value: PromptView | null };
    i18next: i18n;
    I18NextVue: typeof I18NextVue;
  };
  await api.i18next.init({ lng: "en", resources: { en: { translation: {} } } });
  const renderer = api.createRenderer<HostNode, HostNode>({
    createElement: (tag) => new HostNode(tag),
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
  const promptRef = api.ref(prompt);
  const app = renderer.createApp({
    render: () => api.h(api.Prompts, {
      prompt: promptRef.value,
      controlsVisible: options.controlsVisible ?? true,
      coach: options.coach ?? [],
      anchor: { left: 200, top: 300, width: 420 },
      narrow: options.narrow ?? false,
      entry: options.entry,
      onCoachDone: () => {},
    }),
  });
  options.onPromptReady?.((next) => { promptRef.value = next; });
  app.use(api.I18NextVue, { i18next: api.i18next });
  app.mount(root);
  disposers.push(() => app.unmount());

  const flush = async () => {
    await api.nextTick();
    await api.nextTick();
  };
  const find = (predicate: (node: HostNode) => boolean) => descendants(root).find(predicate);
  const all = (predicate: (node: HostNode) => boolean) => descendants(root).filter(predicate);
  const byClass = (name: string) => find((node) => String(node.props.class ?? "").split(/\s+/).includes(name));
  const click = async (node: HostNode) => {
    for (const handler of [node.props.onClick].flat() as Array<(event: unknown) => void>) {
      handler?.({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    }
    await flush();
  };
  return { root, find, all, byClass, click, flush, setPrompt: (next: PromptView) => { promptRef.value = next; } };
}

describe("player prompt presentation", () => {
  it("renders a status pill with icon, message and coral recovery actions", async () => {
    const { byClass, all } = await mountPrompts(view({
      variant: "pill",
      tone: "error",
      primary: { label: "playbackOpenSettings", shortLabel: "playbackOpenSettingsShort", run: () => {} },
      secondary: { label: "playbackViewReason", shortLabel: "playbackViewReasonShort", run: () => {} },
    }));
    const pill = byClass("bl2-pill")!;
    expect(pill).toBeDefined();
    expect(pill.props["data-state"]).toBe("error");
    expect(byClass("bl2-pill-icon")).toBeDefined();
    expect(byClass("bl2-pill-message")?.text).toBe("promptTitle");
    const buttons = all((node) => node.tagName === "button");
    expect(buttons).toHaveLength(3);
    expect(textOf(buttons[0]!)).toContain("playbackOpenSettings");
    expect(textOf(buttons[0]!)).toContain("playbackOpenSettingsShort");
    expect(textOf(buttons[1]!)).toContain("playbackViewReasonShort");
    expect(buttons[2]!.props["aria-label"]).toBe("commonClose");
  });

  it("uses short shared copy on narrow players", async () => {
    const { byClass } = await mountPrompts(view({ variant: "pill", title: "Long shared title", shortTitle: "Short title",
      message: "Long detail", shortMessage: "Short detail" }), { narrow: true });
    expect(byClass("bl2-pill-message")?.text).toBe("Short title");
  });

  it("keeps the collapsed pill bottom-anchored as its label changes", async () => {
    let setPrompt!: (next: PromptView) => void;
    const { byClass, click, find, flush } = await mountPrompts(view(), {
      controlsVisible: false,
      onPromptReady: (set) => { setPrompt = set; },
    });
    const anchor = find((node) => node.props.class === "bl2-prompt-anchor")!;
    expect(anchor.props["data-collapsed"]).toBe("true");
    expect(anchor.props.style).toEqual({ left: "200px", "--bl2-prompt-bottom-y": "300px" });
    expect(byClass("bl2-pill")).toBeDefined();
    setPrompt(view({ title: "a much longer translated prompt title" }));
    await flush();
    expect(find((node) => node.props.class === "bl2-prompt-anchor")?.props.style)
      .toEqual({ left: "200px", "--bl2-prompt-bottom-y": "300px" });
    const expand = find((node) => node.tagName === "button" && textOf(node).includes("promptExpand"))!;
    await click(expand);
    expect(find((node) => node.props.class === "bl2-prompt-anchor")?.props["data-collapsed"]).toBeUndefined();
  });

  it("never collapses a pill that is already the controls-hidden form", async () => {
    const { byClass, all } = await mountPrompts(
      view({ variant: "pill", primary: { label: "playbackOpenSettings", run: () => {} } }),
      { controlsVisible: false },
    );
    expect(byClass("bl2-pill-message")?.text).toBe("promptTitle");
    expect(all((node) => node.tagName === "button").map(textOf).join()).not.toContain("promptExpand");
  });

  it("uses a different icon for the retrying warning pill than for user-fix errors", async () => {
    const iconClasses = async (tone: "warning" | "error") => {
      const { find } = await mountPrompts(view({ variant: "pill", tone }));
      const icon = find((node) => node.props.class === "bl2-pill-icon")!;
      const svg = descendants(icon).find((node) => node.tagName === "svg")!;
      return String(svg.props.class ?? "");
    };
    expect(await iconClasses("warning")).toContain("ellipsis");
    expect(await iconClasses("error")).toContain("triangle");
  });

  it("renders the first-run language chip ahead of the actions", async () => {
    const { byClass, find } = await mountPrompts(view({
      variant: "first-run",
      chip: "commonMyLanguage: langEn",
      primary: { label: "promptChange", run: () => {} },
    }));
    expect(find((node) => node.props.class === "bl2-prompt-chip")?.text).toBe("commonMyLanguage: langEn");
    expect(byClass("bl2-prompt")?.props["data-variant"]).toBe("first-run");
  });

  it("anchors the first-run bubble on the entry button and points the arrow at it", async () => {
    const { find } = await mountPrompts(view({
      variant: "first-run",
      chip: "chip",
      primary: { label: "promptChange", run: () => {} },
    }), { entry: { x: 200, bottomY: 300, pointer: 260, width: 260 } });
    expect(find((node) => node.props.class === "bl2-prompt-anchor")?.props.style)
      .toEqual({ left: "200px", "--bl2-entry-bottom-y": "300px", width: "260px" });
    expect(find((node) => node.props.class === "bl2-prompt-arrow")?.props.style)
      .toEqual({ left: "184px", right: "auto" });
  });

  it("opens the pricing reference in a new tab without sending a referrer", async () => {
    const href = "https://modelpricing.ai/compare";
    const { find } = await mountPrompts(view({ link: { href, label: "aiCostPricing" } }));
    const link = find((node) => node.tagName === "a");
    expect(link?.props).toMatchObject({
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      referrerpolicy: "no-referrer",
    });
  });

  it("shows the prompt-specific failure text instead of the generic one", async () => {
    const { byClass, click, find } = await mountPrompts(view({
      errorLabel: "playbackAiCostNotSaved",
      primary: { label: "playbackAiCostAgree", run: () => Promise.reject(new Error("nope")) },
    }));
    const primary = find((node) => node.tagName === "button" && textOf(node).includes("playbackAiCostAgree"))!;
    await click(primary);
    const failure = byClass("bl2-prompt-failure")!;
    expect(failure.text).toBe("playbackAiCostNotSaved");
    expect(byClass("bl2-prompt")).toBeDefined();
  });

  it("gives the coach a title, a mono step and Done on the last step", async () => {
    const steps: PromptCoachStep[] = [
      { message: "promptTourPanel", target: { x: 10, y: 20, width: 30, height: 40 }, tip: { x: 60, y: 20 } },
      { message: "promptTourAi", target: { x: 10, y: 80, width: 30, height: 40 }, tip: { x: 60, y: 80 } },
    ];
    const { find, all, click } = await mountPrompts(null, { coach: steps });
    expect(find((node) => node.props.class === "bl2-coach-title")?.text).toBe("promptGuideTitle");
    expect(find((node) => node.props.class === "bl2-coach-step")?.text).toBe("1/2");
    const next = all((node) => node.tagName === "button" && textOf(node).includes("promptNext"))[0]!;
    await click(next);
    expect(find((node) => node.props.class === "bl2-coach-step")?.text).toBe("2/2");
    expect(all((node) => node.tagName === "button").map(textOf).join()).toContain("promptDone");
  });

  it("attaches batchId only to hidden data-batch attribute and never renders it in visible text", async () => {
    const batchId = "block-secret-9988";
    const { root, byClass, all } = await mountPrompts(view({
      variant: "pill",
      tone: "error",
      title: "playerFailureBody",
      batchId,
    }));
    const anchors = all((node) => node.props.class === "bl2-prompt-anchor");
    expect(anchors).toHaveLength(1);
    expect(byClass("bl2-prompt-anchor")?.props["data-batch"]).toBe(batchId);
    expect(textOf(root)).not.toContain(batchId);
  });

  it("renders a tertiary retry action on failure pills and invokes its callback", async () => {
    const retried = vi.fn();
    const { all, click } = await mountPrompts(view({
      variant: "pill",
      tone: "error",
      primary: { label: "serviceChangeModel", run: () => {} },
      secondary: { label: "playbackViewReason", run: () => {} },
      tertiary: { label: "settingsRetry", shortLabel: "settingsRetry", run: retried },
    }));
    const buttons = all((node) => node.tagName === "button");
    expect(buttons).toHaveLength(4);
    expect(textOf(buttons[2]!)).toContain("settingsRetry");
    await click(buttons[2]!);
    expect(retried).toHaveBeenCalledTimes(1);
  });
});
