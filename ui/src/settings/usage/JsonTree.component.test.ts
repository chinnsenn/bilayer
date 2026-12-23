import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";
import * as jsonTree from "./jsonTree";

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  constructor(public tag: string) {}
  focus(): void { focused = this; }
  querySelector(selector: string): Host | null {
    const match = selector.match(/^\[data-path="([^"]+)"\]$/);
    if (!match) return null;
    return findAll(this, (node) => node.props["data-path"] === match[1])[0] ?? null;
  }
  scrollIntoView(): void {}
}
let focused: Host | null = null;
const renderer = createHostRenderer(Host);
const buttonStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.() ?? []); },
});
const inputStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs }) {
    return () => Vue.h("input", {
      ...attrs,
      value: attrs.modelValue ?? attrs["model-value"],
    });
  },
});
const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
function buildTreeView(): Vue.Component {
  const filename = new URL("./JsonTree.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t }) };
    if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
    if (id === "@/components/soft/BlInput.vue") return { __esModule: true, default: inputStub };
    if (id === "./jsonTree") return jsonTree;
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}
function findAll(node: Host, predicate: (candidate: Host) => boolean, out: Host[] = []): Host[] {
  if (predicate(node)) out.push(node);
  node.children.forEach((child) => findAll(child, predicate, out));
  return out;
}
function textOf(node: Host): string {
  return node.text + node.children.map(textOf).join("");
}
async function flush(): Promise<void> {
  for (let index = 0; index < 6; index++) await Vue.nextTick();
}

describe("JsonTree search navigation", () => {
  it("announces match position and keeps focus in search when Enter advances", async () => {
    focused = null;
    const root = new Host("root");
    const app = renderer.createApp(buildTreeView(), { value: { first: "hit one", second: "hit two" } });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    app.mount(root);
    try {
      const search = findAll(root, (node) => node.tag === "input")[0]!;
      search.focus();
      (search.props["onUpdate:modelValue"] as (value: string) => void)("hit");
      await flush();
      expect(textOf(root)).toContain("1 / 2");
      (search.props.onKeydown as (event: unknown) => void)({
        key: "Enter", shiftKey: false, preventDefault() {}, stopPropagation() {},
      });
      await flush();
      expect(textOf(root)).toContain("2 / 2");
      expect(focused).toBe(search);
      const next = findAll(root, (node) => node.tag === "button" && textOf(node) === "Next match")[0]!;
      (next.props.onClick as () => void)();
      await flush();
      expect(textOf(root)).toContain("1 / 2");
      expect(focused).toBe(search);
    } finally {
      app.unmount();
      vi.unstubAllGlobals();
    }
  });
});
