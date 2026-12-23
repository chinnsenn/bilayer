import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "@tailwindcss/node";
import { is } from "css-select";
import { parse as parseSelector, type Selector } from "css-what";
import { Element } from "domhandler";
import postcss from "postcss";
import { compileStyle, parse } from "vue/compiler-sfc";
import { beforeAll, describe, expect, it } from "vitest";

type Color = [number, number, number, number];
type Style = Record<string, string>;
type Rule = { selector: string; priority: number; values: Style };

type PageStyles = (node: Element) => Style;

function element(tag: string, attributes: Style, parent?: Element): Element {
  const node = new Element(tag, { "data-v-contrast": "", ...attributes });
  if (parent) {
    node.parent = parent;
    const previous = parent.children.at(-1);
    if (previous) previous.next = node;
    node.prev = previous ?? null;
    parent.children.push(node);
  }
  return node;
}

function specificity(tokens: Selector[]): number {
  return tokens.reduce((total, token) => {
    if (token.type === "attribute") return total + (token.name === "id" ? 10000 : 100);
    if (token.type === "tag" || token.type === "pseudo-element") return total + 1;
    if (token.type !== "pseudo" || token.name === "where") return total;
    if (Array.isArray(token.data)) return total + Math.max(...token.data.map(specificity));
    return total + 100;
  }, 0);
}

async function pageStyles(): Promise<PageStyles> {
  const entry = fileURLToPath(new URL("./app-soft.css", import.meta.url));
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: fileURLToPath(new URL(".", import.meta.url)),
    onDependency() {},
  });
  const candidates = ["text-bl2-fg-2", "text-bl2-muted", "text-bl2-subtle", "text-bl2-success", "text-bl2-error", "bg-bl2-raised"];
  let css = compiler.build(candidates);
  for (const path of ["App.vue", "GroupHeader.vue", "groups/SubtitlesGroup.vue", "groups/AppearanceGroup.vue"]) {
    const filename = fileURLToPath(new URL(`../settings/${path}`, import.meta.url));
    const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
    for (const style of descriptor.styles) {
      const result = compileStyle({ source: style.content, filename, id: "data-v-contrast", scoped: true });
      if (result.errors.length) throw result.errors[0];
      css += result.code;
    }
  }
  const rules: Rule[] = [];
  postcss.parse(css).walkRules((rule) => {
    let layer = 3;
    for (let parent: postcss.Container | postcss.Document | undefined = rule.parent; parent; parent = parent.parent) {
      if (!(parent instanceof postcss.AtRule)) continue;
      if (["media", "keyframes"].includes(parent.name)) return;
      if (parent.name === "layer") layer = parent.params === "utilities" ? 2 : 1;
    }
    const values: Style = {};
    rule.walkDecls((declaration) => {
      let owner = declaration.parent;
      while (owner?.type === "atrule" && owner.name === "supports") owner = owner.parent;
      if (owner !== rule) return;
      const property = declaration.prop === "background-color" ? "background" : declaration.prop;
      values[property] = declaration.value;
    });
    for (const selector of postcss.list.comma(rule.selector)) {
      if (/:host|:lang|:hover|:active|:focus(?![-a-z])|::(?!(?:before|after)\b)|&/.test(selector)) continue;
      const testSelector = selector
        .replaceAll("::before", "[data-pseudo-before]")
        .replaceAll("::after", "[data-pseudo-after]")
        .replaceAll(":focus-visible", "[data-focus-visible]");
      const priority = layer * 1000000 + specificity(parseSelector(testSelector)[0]);
      rules.push({ selector: testSelector, priority, values });
    }
  });
  rules.sort((left, right) => left.priority - right.priority);
  const cache = new Map<Element, Style>();
  function computed(node: Element): Style {
    const cached = cache.get(node);
    if (cached) return cached;
    const parent = node.parent instanceof Element ? computed(node.parent) : {};
    const raw: Style = {};
    for (const [name, value] of Object.entries(parent)) {
      if (name.startsWith("--")) raw[name] = value;
    }
    raw.color = parent.color ?? "#000";
    raw.background = "transparent";
    raw.opacity = "1";
    for (const rule of rules) {
      if (is(node, rule.selector)) Object.assign(raw, rule.values);
    }
    const resolved: Style = {};
    function resolve(name: string, stack: string[] = []): string {
      if (name in resolved) return resolved[name];
      if (stack.includes(name)) throw new Error(`CSS variable cycle: ${[...stack, name].join(" -> ")}`);
      const value = raw[name];
      if (value === undefined) throw new Error(`Missing CSS value: ${name}`);
      resolved[name] = value.replace(/var\((--[\w-]+)\)/g, (_match, variable: string) => {
        return resolve(variable, [...stack, name]);
      });
      return resolved[name];
    }
    for (const name of Object.keys(raw)) resolve(name);
    if (resolved.color === "inherit") resolved.color = parent.color;
    cache.set(node, resolved);
    return resolved;
  }
  return computed;
}

function mix(front: Color, back: Color): Color {
  const alpha = front[3] + back[3] * (1 - front[3]);
  const channel = (index: number) => (front[index] * front[3] + back[index] * back[3] * (1 - front[3])) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

function color(value: string): Color {
  if (value === "transparent") return [0, 0, 0, 0];
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join("");
    const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    return [channels[0], channels[1], channels[2], 1];
  }
  const rgb = value.match(/^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+)%?)?\)$/);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] ? Number(rgb[4]) / 100 : 1];
  const blend = value.match(/^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/)
    ?? value.match(/^color-mix\(in oklab, (.+) (\d+)%, (transparent)\)$/);
  if (blend) {
    const front = color(blend[1]);
    front[3] *= Number(blend[2]) / 100;
    return mix(front, color(blend[3]));
  }
  throw new Error(`Unsupported test color: ${value}`);
}

function luminance(rgb: Color): number {
  return rgb.slice(0, 3).reduce((sum, channel, index) => {
    const value = channel / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

function gradientStops(value: string): Color[] {
  return [...value.matchAll(/#[\da-f]{3,8}\b/gi)].map(([stop]) => color(stop));
}

function contrast(styles: PageStyles, node: Element, foreground = "color"): number {
  function background(target: Element): Color {
    const back = target.parent instanceof Element ? background(target.parent) : color("#fff");
    return mix(color(styles(target).background), back);
  }
  const back = background(node);
  const front = color(styles(node)[foreground]);
  for (let target: Element | null = node; target; target = target.parent instanceof Element ? target.parent : null) {
    front[3] *= Number(styles(target).opacity);
  }
  const first = luminance(mix(front, back));
  const second = luminance(back);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function paintedBoundaryContrast(styles: PageStyles, node: Element): number {
  function surface(target: Element | null): Color {
    if (!target) return color("#fff");
    const parent = surface(target.parent instanceof Element ? target.parent : null);
    const current = color(styles(target).background);
    current[3] *= Number(styles(target).opacity);
    return mix(current, parent);
  }
  const computed = styles(node);
  const borderValue = computed["border-color"] ?? computed.border.match(/(?:#[\da-f]{3,8}\b|rgb\([^)]*\))/i)?.[0] ?? "transparent";
  const border = color(borderValue);
  const outer = surface(node.parent instanceof Element ? node.parent : null);
  const inner = color(computed.background);
  inner[3] *= Number(computed.opacity);
  const fill = mix(inner, outer);
  const paintedBorder = mix(border, fill);
  const ratio = (first: Color, second: Color) => {
    const a = luminance(first);
    const b = luminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  return Math.min(ratio(paintedBorder, fill), ratio(paintedBorder, outer));
}

let styles: PageStyles;
beforeAll(async () => {
  styles = await pageStyles();
});

for (const theme of ["light", "dark"]) {
  describe(`${theme} 页面主题`, () => {
    function fixture() {
      const root = element("div", {
        "data-bl2-root": "",
        "data-bl2-surface": "page",
        "data-bl2-theme": theme,
      });
      const shell = element("div", { class: "shell" }, root);
      return { root, shell };
    }

    const surfaces = [
      ["外壳标题", "div", "group-title"],
      ["页头说明", "p", "group-lead"],
      ["分区标题", "h2", "section-label"],
      ["分区说明", "p", "section-note"],
      ["编号", "p", "page-meta"],
      ["卡片标题", "section", "bl2-card"],
      ["折叠标题", "button", "bl2-disclosure-trigger"],
      ["折叠说明", "span", "text-bl2-muted"],
      ["正文", "span", "text-bl2-fg-2"],
      ["次要元信息", "span", "text-bl2-subtle"],
      ["记录编号", "button", "diagnostic-record"],
      ["记录成功", "span", "text-bl2-success"],
      ["记录异常", "span", "text-bl2-error"],
      ["悬停记录", "button", "bg-bl2-raised text-bl2-muted"],
    ];
    it.each(surfaces)("%s 的文字至少 4.5:1", (_label, tag, className) => {
      const { shell } = fixture();
      const node = element(tag, { class: className }, shell);
      expect(contrast(styles, node)).toBeGreaterThanOrEqual(4.5);
    });

    for (const disabled of [false, true]) {
      const state = disabled ? "禁用" : "可用";
      it.each(["input", "textarea"])(`${state} %s 的文字与边界可辨认`, (part) => {
        const { shell } = fixture();
        let input: Element;
        let border: Element;
        if (part === "input") {
          border = element("span", { class: "bl2-input-face", "data-pseudo-before": "" }, shell);
          input = element("input", { "data-bl2-part": "input", ...(disabled ? { disabled: "" } : {}) }, border);
        } else {
          input = element("textarea", { "data-bl2-part": "textarea", ...(disabled ? { disabled: "" } : {}) }, shell);
          border = input;
        }
        expect(contrast(styles, input)).toBeGreaterThanOrEqual(disabled ? 2 : 4.5);
        expect(disabled ? Number(styles(input).opacity) : paintedBoundaryContrast(styles, border)).toBeGreaterThanOrEqual(disabled ? 0.6 : 3);
        if (disabled) expect(styles(border)["border-style"]).toBe("dashed");
      });

      it(`${state}选中分段的文字与边界可辨认`, () => {
        const { shell } = fixture();
        const group = element("div", { "data-bl2-part": "segmented" }, shell);
        const segment = element("button", {
          "data-bl2-part": "segment",
          "data-state": "checked",
          ...(disabled ? { disabled: "" } : {}),
        }, group);
        const face = element("span", { class: "bl2-segment-face" }, segment);
        expect(contrast(styles, face)).toBeGreaterThanOrEqual(disabled ? 2 : 4.5);
        expect(disabled ? Number(styles(segment).opacity) : paintedBoundaryContrast(styles, face)).toBeGreaterThanOrEqual(disabled ? 0.6 : 3);
      });

      it.each(["primary", "secondary", "text", "danger"])(`${state} %s 按钮文字可辨认`, (variant) => {
        const { shell } = fixture();
        const button = element("button", {
          "data-bl2-part": "button",
          "data-variant": variant,
          ...(disabled ? { disabled: "" } : {}),
        }, shell);
        const face = element("span", { class: "bl2-button-face" }, button);
        expect(contrast(styles, face)).toBeGreaterThanOrEqual(disabled ? 2 : 4.5);
      });
    }

    it("未选开关、复选框、滑轨、输入 / 选择与色块边界使用实际绘制色并达到 3:1", () => {
      for (const surface of ["page", "video"]) {
        for (const theme of ["light", "dark"]) {
          if (surface === "video" && theme === "light") continue;
          const root = element("div", { "data-bl2-root": "", "data-bl2-theme": theme, "data-bl2-surface": surface });
          const panel = surface === "video" ? element("section", { class: "bl2-video-panel" }, root) : root;
          const nodes: Element[] = [];
          const switchButton = element("button", { "data-bl2-part": "switch", "data-state": "unchecked" }, panel);
          nodes.push(element("span", { class: "bl2-switch-track" }, switchButton));
          nodes.push(element("span", { class: "bl2-checkbox-box" }, element("button", { "data-bl2-part": "checkbox" }, panel)));
          nodes.push(element("span", { class: "bl2-slider-track" }, element("div", { "data-bl2-part": "slider" }, panel)));
          nodes.push(element("span", { class: "bl2-input-face", "data-pseudo-before": "" }, panel));
          nodes.push(element("span", { class: "bl2-select-face" }, element("button", { "data-bl2-part": "select" }, panel)));
          nodes.push(element("span", { class: "bl2-color-swatch" }, element("span", { "data-bl2-part": "color" }, panel)));
          for (const node of nodes) {
            expect(styles(node)["border-color"]).not.toBe("transparent");
            expect(paintedBoundaryContrast(styles, node)).toBeGreaterThanOrEqual(3);
          }
        }
      }
    });

    it("色块内缘可对黑、白、中灰及珊瑚填色保持 3:1", () => {
      const root = element("div", { "data-bl2-root": "", "data-bl2-surface": "page", "data-bl2-theme": "light" });
      const swatch = element("span", { class: "bl2-color-swatch" }, root);
      const rings = [...styles(swatch)["box-shadow"].matchAll(/inset 0 0 0 \d+px (#[\da-f]{3,8})/gi)].map(([, hex]) => color(hex));
      expect(rings.length).toBeGreaterThanOrEqual(2);
      for (const sample of ["#000000", "#ffffff", "#808080", "#d45230"]) {
        const fill = color(sample);
        const best = Math.max(...rings.map((ring) => {
          const foreground = luminance(ring);
          const background = luminance(fill);
          return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
        }));
        expect(best).toBeGreaterThanOrEqual(3);
      }
    });

    it.each(["switch", "checkbox", "slider", "input", "select", "select-item", "choice", "segment", "tab", "disclosure", "color"])("页面禁用 %s 控件保持可见降权", (kind) => {
      const { shell } = fixture();
      const nodes: Record<string, Element> = {
        switch: element("button", { "data-bl2-part": "switch", disabled: "" }, shell),
        checkbox: element("button", { "data-bl2-part": "checkbox", disabled: "" }, shell),
        slider: element("div", { "data-bl2-part": "slider", "data-disabled": "" }, shell),
        input: element("input", { "data-bl2-part": "input", disabled: "" }, shell),
        select: element("button", { "data-bl2-part": "select", "data-disabled": "" }, shell),
        "select-item": element("div", { "data-bl2-part": "select-item", "data-disabled": "" }, shell),
        choice: element("button", { "data-bl2-part": "choice", disabled: "" }, shell),
        segment: element("button", { "data-bl2-part": "segment", disabled: "" }, shell),
        tab: element("button", { class: "bl2-tab", disabled: "" }, shell),
        disclosure: element("button", { class: "bl2-disclosure-trigger", disabled: "" }, shell),
        color: element("span", { "data-bl2-part": "color", "data-disabled": "" }, shell),
      };
      expect(Number(styles(nodes[kind]).opacity)).toBe(0.6);
    });

    it("深色与视频主按钮渐变的所有色标达到 4.5:1", () => {
      for (const surface of ["page", "video"]) {
        const root = element("div", { "data-bl2-root": "", "data-bl2-theme": "dark", "data-bl2-surface": surface });
        const button = element("button", { "data-bl2-part": "button", "data-variant": "primary" }, root);
        const face = element("span", { class: "bl2-button-face" }, button);
        const stops = gradientStops(styles(face)["--bl2-pri-grad"]);
        const foreground = luminance(color(styles(face).color));
        expect(stops.length).toBeGreaterThanOrEqual(2);
        for (const stop of stops) {
          const background = luminance(stop);
          const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
          expect(ratio).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it("浅色主题抽屉侧栏的导航重试文字达到 4.5:1", () => {
      const { shell } = fixture();
      const sidebar = element("aside", { class: "sidebar" }, shell);
      const error = element("div", { class: "drawer-navigation-error" }, sidebar);
      const retry = element("button", { "data-bl2-part": "button", "data-variant": "text" }, error);
      const face = element("span", { class: "bl2-button-face" }, retry);
      expect(contrast(styles, face)).toBeGreaterThanOrEqual(4.5);
    });
    it.each([
      ["bl2-disclosure-trigger", "bl2-disclosure-label"],
      ["bl2-tab", "bl2-tab-face"],
    ])("禁用 %s 的文字仍可辨认", (className, faceClass) => {
      const { shell } = fixture();
      const tabs = element("div", { class: "bl2-tabs" }, shell);
      const button = element("button", { class: className, disabled: "" }, tabs);
      const face = element("span", { class: faceClass }, button);
      expect(contrast(styles, face)).toBeGreaterThanOrEqual(2);
    });

    it.each(["neutral", "mono", "success", "warning", "error"])("%s 状态标签的前景与柔和底色成对", (variant) => {
      const { shell } = fixture();
      const node = element("span", { class: "bl2-tag", "data-variant": variant }, shell);
      expect(contrast(styles, node)).toBeGreaterThanOrEqual(4.5);
    });

    it("页面焦点环在浅 / 深主题对比明确", () => {
      const { root, shell } = fixture();
      const button = element("button", { "data-bl2-part": "button", "data-focus-visible": "" }, shell);
      const focus = color(styles(button).outline.match(/#[\da-f]{3,8}/i)?.[0] ?? "transparent");
      const back = color(styles(root).background);
      const ratio = (Math.max(luminance(focus), luminance(back)) + 0.05) / (Math.min(luminance(focus), luminance(back)) + 0.05);
      expect(ratio).toBeGreaterThanOrEqual(3);
    });

    it("高亮 select 项的可见焦点环使用高对比前景", () => {
      const { root } = fixture();
      const item = element("div", { "data-bl2-part": "select-item", "data-highlighted": "", "data-focus-visible": "" }, root);
      expect(styles(item).outline).toBe(`2px solid ${styles(item).color}`);
      expect(contrast(styles, item)).toBeGreaterThanOrEqual(4.5);
    });

    it("视频控件焦点环不依赖视频像素", () => {
      const root = element("div", { "data-bl2-root": "", "data-bl2-theme": "dark", "data-bl2-surface": "video" });
      const button = element("button", { "data-bl2-part": "button", "data-focus-visible": "" }, root);
      expect(styles(button).outline).toBe("2px solid #ffffff");
      expect(styles(button)["box-shadow"]).toBe("0 0 0 4px #090d12");
    });

    it.each(["primary", "secondary", "text", "quiet", "danger"])("页面禁用 %s 按钮使用统一降权", (variant) => {
      const { shell } = fixture();
      const button = element("button", { "data-bl2-part": "button", "data-variant": variant, disabled: "" }, shell);
      expect(Number(styles(button).opacity)).toBe(0.6);
    });

    it.each(["warning", "error"])("选中诊断问题行（%s）的文字与焦点可辨认", (tone) => {
      const { shell } = fixture();
      const well = element("ol", { class: "bl2-well problem-list" }, shell);
      const row = element("button", { class: "problem-row", "aria-pressed": "true", "data-tone": tone }, well);
      const metadata = element("span", { class: "problem-latest" }, row);
      expect(contrast(styles, row)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(styles, metadata)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(styles, row, "--bl2-focus")).toBeGreaterThanOrEqual(3);
    });

    it("外观组选中眉标用强调色且至少 4.5:1", () => {
      const { shell } = fixture();
      const card = element("section", { class: "bl2-card" }, shell);
      const meta = element("span", { class: "form-head-meta bl2-meta" }, card);
      expect(contrast(styles, meta)).toBeGreaterThanOrEqual(4.5);
    });

    it("卡片内部的标签和说明采用同一主题", () => {
      const { shell } = fixture();
      const card = element("section", { class: "bl2-card" }, shell);
      const label = element("span", { class: "bl2-row-label" }, card);
      const hint = element("span", { class: "bl2-row-hint" }, card);
      expect(contrast(styles, label)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(styles, hint)).toBeGreaterThanOrEqual(4.5);
    });
  });
}
