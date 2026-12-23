import { Host, createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { describe, expect, it } from "vitest";
import { useForwardPropsEmits } from "reka-ui";

const renderer = createHostRenderer(Host);

/* 只替代需要真实 DOM 的两个原语；SwitchRoot 记录它收到的 disabled，thumb 保持透明 */
const SwitchRoot = Vue.defineComponent({
  props: { disabled: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () => Vue.h("switch-root", { disabled: props.disabled }, slots.default?.({ checked: false }));
  },
});
const SwitchThumb = Vue.defineComponent({
  setup(_props, { slots }) { return () => Vue.h("switch-thumb", {}, slots.default?.()); },
});

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function mountSwitch(props: Record<string, unknown>): Host {
  const filename = new URL("./BlSwitch.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  new Function("require", "module", "exports", code)(
    (id: string) => {
      if (id === "vue") return Vue;
      if (id === "reka-ui") return { SwitchRoot, SwitchThumb, useForwardPropsEmits };
      throw new Error(`Unexpected SFC dependency: ${id}`);
    },
    output,
    output.exports,
  );
  const app = renderer.createApp(output.exports.default, props);
  const root = new Host("root");
  app.mount(root);
  return root;
}

describe("BlSwitch 的禁用传递", () => {
  it("disabled 传到根开关元素", () => {
    const toggle = descendants(mountSwitch({ disabled: true, "aria-label": "Netflix: On" }))
      .find((node) => node.tag === "switch-root");
    expect(toggle, "switch root").toBeDefined();
    expect(toggle?.props.disabled).toBe(true);
  });

  it("可用时不带禁用标记", () => {
    const toggle = descendants(mountSwitch({ "aria-label": "YouTube: On" }))
      .find((node) => node.tag === "switch-root");
    expect(toggle?.props.disabled).toBe(false);
  });
});
