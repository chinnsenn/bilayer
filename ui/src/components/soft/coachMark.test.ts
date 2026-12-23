import { compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";

  constructor(public tag: string) {}
}

const renderer = Vue.createRenderer<Host, Host>({
  createElement: (tag) => new Host(tag),
  createText: (text) => Object.assign(new Host("#text"), { text }),
  createComment: () => new Host("#comment"),
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (node, text) => {
    node.text = text;
  },
  insert: (child, parent, anchor) => {
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) parent.children.splice(index, 0, child);
    else parent.children.push(child);
  },
  remove: (child) => {
    const parent = child.parent;
    if (!parent) return;
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    child.parent = null;
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) => {
    const parent = node.parent;
    if (!parent) return null;
    const index = parent.children.indexOf(node);
    return index >= 0 && index < parent.children.length - 1 ? parent.children[index + 1] : null;
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next;
  },
});

const buttonStub = Vue.defineComponent({
  props: ["variant", "busy", "disabled"],
  emits: ["click"],
  setup(props, { emit, slots }) {
    return () => Vue.h(
      "button",
      { "data-variant": props.variant, onClick: () => emit("click") },
      slots.default?.(),
    );
  },
});

const require = createRequire(import.meta.url);

function buildCoach(): Vue.Component {
  const filename = fileURLToPath(new URL("./BlCoachMark.vue", import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id.endsWith("BlButton.vue")) return { __esModule: true, default: buttonStub };
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function nodeText(node: Host): string {
  return (node.text + node.children.map(nodeText).join("")).trim();
}

async function mount(props: Record<string, unknown>): Promise<{ app: Vue.App<Host>; root: Host }> {
  const app = renderer.createApp(buildCoach(), { ...props, onNext: vi.fn(), onSkip: vi.fn() });
  const root = new Host("root");
  app.mount(root);
  for (let i = 0; i < 3; i += 1) await Vue.nextTick();
  return { app, root };
}

describe("BlCoachMark 引导卡", () => {
  it("有标题时标题承担可访问名，正文是描述", async () => {
    const { app, root } = await mount({
      title: "选择我的语言",
      message: "这是你能理解的语言。",
      step: "1 / 3",
      nextLabel: "下一步",
      skipLabel: "跳过",
      target: { x: 10, y: 20, width: 100, height: 40 },
      tip: { x: 16, y: 64 },
    });
    const title = descendants(root).find((node) => node.tag === "h2");
    expect(title).toBeDefined();
    expect(nodeText(title!)).toBe("选择我的语言");
    const aside = descendants(root).find((node) => node.tag === "aside");
    expect(aside!.props["aria-labelledby"]).toBe(title!.props.id);
    const message = descendants(root).find((node) => node.tag === "p");
    expect(message!.props.id).not.toBe(title!.props.id);
    expect(aside!.props["aria-describedby"]).toBe(message!.props.id);
    const step = descendants(root).find((node) => node.props.class === "bl2-coach-step");
    expect(step?.props["aria-live"]).toBe("polite");
    app.unmount();
  });

  it("没有标题时仍由正文命名，不渲染描述关联", async () => {
    const { app, root } = await mount({
      message: "双语字幕在这里",
      step: "1 / 3",
      nextLabel: "下一步",
      skipLabel: "跳过",
      target: { x: 0, y: 0, width: 10, height: 10 },
      tip: { x: 1, y: 2 },
    });
    expect(descendants(root).some((node) => node.tag === "h2")).toBe(false);
    const aside = descendants(root).find((node) => node.tag === "aside");
    const message = descendants(root).find((node) => node.tag === "p");
    expect(aside!.props["aria-labelledby"]).toBe(message!.props.id);
    expect(aside!.props["aria-describedby"]).toBeUndefined();
    app.unmount();
  });

  it("跳过是墨色 quiet 变体，前进是主按钮", async () => {
    const { app, root } = await mount({
      title: "查看 AI 设置",
      message: "AI 翻译在 03 组中单独配置。",
      step: "3 / 3",
      nextLabel: "完成",
      skipLabel: "跳过",
      target: { x: 0, y: 0, width: 10, height: 10 },
      tip: { x: 1, y: 2 },
    });
    const variants = descendants(root)
      .filter((node) => node.tag === "button")
      .map((node) => node.props["data-variant"]);
    expect(variants).toEqual(["quiet", "primary"]);
    app.unmount();
  });
});
