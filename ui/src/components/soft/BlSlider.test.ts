import { Host, createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import * as Vue from "vue";
import { describe, expect, it } from "vitest";


const renderer = createHostRenderer(Host);

const SliderRoot = Vue.defineComponent({
  props: {
    modelValue: { type: Array, default: () => [0] },
    thumbAlignment: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  setup(props, { slots, attrs }) {
    return () => Vue.h("slider-root", { ...attrs, ...props }, slots.default?.());
  },
});

const SliderTrack = Vue.defineComponent({
  setup(_props, { slots, attrs }) {
    return () => Vue.h("slider-track", { ...attrs }, slots.default?.());
  },
});

const SliderRange = Vue.defineComponent({
  setup(_props, { slots, attrs }) {
    return () => Vue.h("slider-range", { ...attrs }, slots.default?.());
  },
});

const SliderThumb = Vue.defineComponent({
  setup(_props, { slots, attrs }) {
    return () => Vue.h("slider-thumb", { ...attrs }, slots.default?.());
  },
});

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function mountSlider(props: Record<string, unknown> = {}): Host {
  const filename = new URL("./BlSlider.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  new Function("require", "module", "exports", code)(
    (id: string) => {
      if (id === "vue") return Vue;
      if (id === "reka-ui") return { SliderRoot, SliderTrack, SliderRange, SliderThumb };
      if (id === "./theme") return { useSoftTheme: () => ({ language: Vue.ref("zh-CN") }) };
      throw new Error(`Unexpected SFC dependency: ${id}`);
    },
    output,
    output.exports,
  );
  const app = renderer.createApp(output.exports.default, { modelValue: 50, ...props });
  const root = new Host("root");
  app.mount(root);
  return root;
}

const controlsCss = postcss.parse(readFileSync(
  new URL("../../styles/soft-controls.css", import.meta.url).pathname, "utf8",
));

function ruleDeclarations(selector: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  controlsCss.walkRules((rule) => {
    if (rule.selector.trim() !== selector) return;
    rule.walkDecls((declaration) => { declarations[declaration.prop] ??= declaration.value; });
  });
  return declarations;
}

describe("BlSlider 渲染结构 (PA-04)", () => {
  it("遵循标准 Reka 结构：Thumb 自身为视觉元素，无内部 .bl2-slider-dot", () => {
    const root = mountSlider();
    const nodes = descendants(root);
    const thumb = nodes.find((node) => node.tag === "slider-thumb");
    expect(thumb, "SliderThumb 必须存在").toBeDefined();
    // 严禁存在内部 dot 包装层，thumb 自身承担视觉圆点
    const dot = nodes.find((node) => node.props.class === "bl2-slider-dot");
    expect(dot, "不应存在内部 .bl2-slider-dot 元素").toBeUndefined();
    expect(thumb?.children.length, "SliderThumb 内部不应包含子元素").toBe(0);
  });

  it("默认对齐参数为 overflow，使填充终点与 thumb 中心在 0–100% 精确一致", () => {
    const root = mountSlider();
    const nodes = descendants(root);
    const sliderRoot = nodes.find((node) => node.tag === "slider-root");
    expect(sliderRoot, "SliderRoot 必须存在").toBeDefined();
    expect(sliderRoot?.props.thumbAlignment).toBe("overflow");
  });
});

describe("BlSlider 样式约束 (PA-04)", () => {
  it("thumb 自身使用 16px 视觉尺寸 (--bl2-slider-thumb)，不再取 44px 命中尺寸", () => {
    const thumbDecl = ruleDeclarations('[data-bl2-root] [data-bl2-part="slider-thumb"]');
    expect(thumbDecl.width).toBe("var(--bl2-slider-thumb)");
    expect(thumbDecl.height).toBe("var(--bl2-slider-thumb)");
  });

  it("44px 交互盒通过 ::before 伪元素扩展，不干扰 Reka 尺寸测量", () => {
    const beforeDecl = ruleDeclarations('[data-bl2-root] [data-bl2-part="slider-thumb"]::before');
    expect(beforeDecl, "::before 伪元素规则必须存在").toBeDefined();
    expect(beforeDecl.width).toBe("var(--bl2-target)");
    expect(beforeDecl.height).toBe("var(--bl2-target)");
    expect(beforeDecl.position).toBe("absolute");
  });

  it("清理废弃的 .bl2-slider-dot 样式声明", () => {
    const dotDecl = ruleDeclarations('[data-bl2-root] .bl2-slider-dot');
    expect(Object.keys(dotDecl).length, ".bl2-slider-dot 规则应已被清理").toBe(0);
  });
});
