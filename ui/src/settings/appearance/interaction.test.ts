import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import * as Vue from "vue";
import * as Reka from "reka-ui";
import { describe, expect, it, vi, type Mock } from "vitest";
import { DEFAULT_SETTINGS } from "../../../../extension/src/settingsDefaults";
import { minCenterGapPercent } from "../../../../extension/src/subtitleGeometry";
import type { SettingsState } from "../../lib/storage";
import * as constants from "./constants";
import * as position from "./position";
import * as stageLayout from "./stageLayout";
import * as lineStyle from "./lineStyle";
import * as numeric from "./numeric";
import * as useAppearanceEditor from "./useAppearanceEditor";

/* 滑杆宽度归样式表：夹具读真实声明，样式表没有宽度时回落到拇指宽（缺陷形态）。 */
const controlsCss = postcss.parse(readFileSync(
  fileURLToPath(new URL("../../styles/soft-controls.css", import.meta.url)), "utf8",
));
function ruleDeclarations(selector: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  controlsCss.walkRules((rule) => {
    if (rule.selector.trim() !== selector) return;
    rule.walkDecls((declaration) => { declarations[declaration.prop] ??= declaration.value; });
  });
  return declarations;
}
const rootTokens = ruleDeclarations("[data-bl2-root]");
const wrapRule = ruleDeclarations('[data-bl2-root] [data-bl2-part="slider-wrap"]');
/* width 允许直接写像素，也可以引用令牌；解析不出数字即视为没有宽度约束 */
function wrapWidthFromStylesheet(): number | null {
  const declared = wrapRule.width;
  if (!declared) return null;
  const token = /^var\((--[\w-]+)\)$/.exec(declared);
  const resolved = token ? rootTokens[token[1]] : declared;
  const pixels = Number.parseFloat(resolved ?? "");
  return Number.isFinite(pixels) ? pixels : null;
}
const wrapWidth = wrapWidthFromStylesheet();
const wrapClampsToContainer = wrapRule["max-width"] === "100%";
const thumbRule = ruleDeclarations('[data-bl2-root] [data-bl2-part="slider-thumb"]');
function thumbWidthFromStylesheet(): number {
  const declared = thumbRule.width;
  if (!declared) return 16;
  const token = /^var\((--[\w-]+)\)$/.exec(declared);
  const resolved = token ? rootTokens[token[1]] : declared;
  const pixels = Number.parseFloat(resolved ?? "");
  return Number.isFinite(pixels) ? pixels : 16;
}
const thumbWidth = thumbWidthFromStylesheet();

interface HostProps {
  [key: string]: unknown;
  style?: Record<string, string | number>;
  onFocus?: (event: { target: Host }) => void;
}
/* 窄容器夹具：只有样式表声明 max-width: 100% 时，wrap 才被容器夹住 */
let containerWidth: number | null = null;
let stageClientWidth = 240;
let stageRectHeight = 360;
class Host {
  props: HostProps = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  captured = new Set<number>();
  nodeType = 1;
  ownerDocument = { activeElement: null as Host | null };
  constructor(public tag: string) {}
  get nodeName(): string { return this.tag; }
  get dataset(): Record<string, string> { return {}; }
  // 宿主几何夹具：设置行按内容收缩。wrap 宽度优先取样式表声明；没有声明时，有内联宽度的外层
  // （旧的位置滑杆包装）给出整行宽度，否则收缩到 44px 拇指宽。max-width: 100%（样式表或内联）
  // 才把 wrap 夹在容器内，其余情况按声明宽度溢出。
  get clientWidth(): number {
    if (String(this.props.class ?? "").split(/\s+/).includes("aspect-video")) return stageClientWidth;
    if (this.props.role === "slider") return thumbWidth;
    const part = this.props["data-bl2-part"];
    if (part === "slider-wrap") {
      let parentWidth: number | null = null;
      let clampsToContainer = wrapClampsToContainer;
      for (let node = this.parent; node; node = node.parent) {
        if (node.props.style?.maxWidth === "100%") clampsToContainer = true;
        const inline = node.props.style?.width;
        if (inline === undefined) continue;
        parentWidth = Number.parseFloat(String(inline));
        break;
      }
      const width = wrapWidth ?? parentWidth ?? 44;
      if (!clampsToContainer || containerWidth === null) return width;
      return Math.min(width, containerWidth);
    }
    if (part !== "slider") return 240;
    for (let node = this.parent; node; node = node.parent) {
      if (node.props["data-bl2-part"] === "slider-wrap") return node.clientWidth;
    }
    return 44;
  }
  // 画板行内容是唯一声明 content-box 的盒子：量它的自然高度，其余宿主给固定尺寸
  get offsetHeight(): number { return this.props.style?.boxSizing === "content-box" ? lineBoxHeight : 360; }
  getBoundingClientRect() {
    const min = Number(this.props["aria-valuemin"]);
    const max = Number(this.props["aria-valuemax"]);
    const fraction = (Number(this.props["aria-valuenow"]) - min) / (max - min);
    let slider = this.parent;
    while (slider && slider.props["data-bl2-part"] !== "slider") slider = slider.parent;
    const left = this.props.role === "slider" && slider ? fraction * slider.clientWidth - thumbWidth / 2 : 0;
    const isStage = String(this.props.class ?? "").split(/\s+/).includes("aspect-video");
    return { left, top: 0, width: this.clientWidth, height: isStage ? stageRectHeight : this.offsetHeight };
  }
  focus() {
    this.ownerDocument.activeElement = this;
    this.props.onFocus?.({ target: this });
  }
  setPointerCapture(id: number) { this.captured.add(id); }
  hasPointerCapture(id: number): boolean { return this.captured.has(id); }
  releasePointerCapture(id: number) { this.captured.delete(id); }
  closest() { return null; }
  matches() { return false; }
  getAttribute(key: string) { return this.props[key] ?? null; }
  setAttribute(key: string, value: string) { this.props[key] = value; }
  querySelectorAll(selector: string): Host[] {
    const key = selector.slice(1, -1);
    return descendants(this).filter((node) => key in node.props);
  }
  addEventListener() {}
  removeEventListener() {}
}

function descendants(node: Host): Host[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
function text(node: Host): string {
  return node.text + node.children.map(text).join("");
}
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Vue.nextTick();
}
function fire(node: Host, name: string, fields: Record<string, unknown> = {}): void {
  const event = { target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, ...fields };
  // 事件属性由 Vue renderer 写入，类型被通用 patchProp 边界擦除。
  type Handler = (event: Record<string, unknown>) => void;
  const handlers = node.props[name] as Handler | Handler[] | undefined;
  for (const handler of Array.isArray(handlers) ? handlers : [handlers]) handler?.(event);
}
const renderer = createHostRenderer(Host);
/* 画板行自然高度；归零即“测量未完成”，用来验证字幕在量完之前不显示 */
let lineBoxHeight = 40;
/* 盒高 40、参考帧行距 4、画面 720：中心距 6.111…% */
const round1 = (value: number): number => Math.round(value * 10) / 10;
const minGap = (): number => minCenterGapPercent({ primary: lineBoxHeight, secondary: lineBoxHeight }, 720, 4);
const pass = Vue.defineComponent({
  props: ["title", "label"],
  setup(props, { slots }) {
    return () => Vue.h("section", [props.title, props.label, slots.default?.(), slots.control?.()]);
  },
});
/* 分段切换的夹具：保留 modelValue / options / update 合同，只把每个选项渲染成真实可点击按钮 */
const segmented = Vue.defineComponent({
  props: ["modelValue", "options"],
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    return () => Vue.h("div", { role: "radiogroup", "data-bl2-part": "segmented" },
      (props.options as Array<{ value: string; label: string }> | undefined)?.map((option) => Vue.h("button", {
        type: "button",
        role: "radio",
        "aria-checked": option.value === props.modelValue,
        onClick: () => emit("update:modelValue", option.value),
      }, option.label)));
  },
});
/* 折叠替身：默认关闭、触发器翻转；只在不打开时卸载内容，与 BlDisclosure 的合同一致（真实 Reka 依赖 rAF/DOM） */
const confirmDialog = Vue.defineComponent({
  props: ["open", "title", "description", "confirmLabel", "cancelLabel", "busy", "error", "trigger"],
  emits: ["confirm", "update:open"],
  setup(props, { emit }) {
    return () => Vue.h("confirm", {
      ...props,
      onConfirm: () => emit("confirm"),
      onCancel: () => emit("update:open", false),
    });
  },
});
const disclosure = Vue.defineComponent({
  props: ["label", "hint", "defaultOpen"],
  setup(props, { slots }) {
    const open = Vue.ref(props.defaultOpen === true);
    return () => Vue.h("section", { "data-bl2-part": "disclosure" }, [
      Vue.h("button", {
        type: "button",
        "aria-expanded": open.value,
        onClick: () => { open.value = !open.value; },
      }, [props.label, props.hint]),
      open.value ? Vue.h("div", { "data-bl2-part": "disclosure-content" }, slots.default?.()) : null,
    ]);
  },
});
const require = createRequire(import.meta.url);
function component(relative: string, modules: Record<string, unknown>): Vue.Component {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const zh = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../extension/locales/zh_CN.json", import.meta.url)), "utf8"));
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "reka-ui") return Reka;
    if (id === "i18next-vue") return {
      useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
          const template = String(zh[key] ?? options?.defaultValue ?? key);
          return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
            options && name in options ? String(options[name]) : match);
        },
      }),
    };
    if (id in modules) return modules[id];
    if (id.endsWith(".vue")) return { __esModule: true, default: pass };
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

interface TestDrawerAppearance {
  active: Vue.Ref<boolean>;
  role: Vue.Ref<"primary" | "secondary">;
  enter(role: "primary" | "secondary"): void;
  exit(): void;
  setRole(role: "primary" | "secondary"): void;
}

interface AppearanceView {
  root: Host;
  settings: Vue.ShallowRef<SettingsState>;
  apply: Mock<(update: Partial<SettingsState>) => Promise<boolean>>;
  nodes: () => Host[];
  slider: () => Host;
  thumb: () => Host;
  settle: () => Promise<void>;
  dispose: () => void;
}

async function mountAppearance(
  overrides: Partial<SettingsState> = {},
  drawerAppearance?: TestDrawerAppearance,
): Promise<AppearanceView> {
  vi.stubGlobal("Element", Host);
  vi.stubGlobal("HTMLElement", Host);
  const settings = Vue.shallowRef<SettingsState>({ ...DEFAULT_SETTINGS, ...overrides });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const pending: Array<() => void> = [];
  const apply = vi.fn((update: Partial<SettingsState>) => {
    settings.value = { ...settings.value, ...update };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    pending.push(() => resolve(true));
    return promise;
  });
  const slider = component("../../components/soft/BlSlider.vue", {
    "./theme": { useSoftTheme: () => ({ language: Vue.computed(() => "zh-CN") }) },
  });
  const numberField = component("./NumberField.vue", { "./numeric": numeric });
  const styleCards = component("./AppearanceStyleCards.vue", {
    "./constants": constants,
    "./NumberField.vue": { __esModule: true, default: numberField },
    "./useAppearanceEditor": useAppearanceEditor,
    "@/components/soft/BlSlider.vue": { __esModule: true, default: slider },
  });
  const stage = component("./AppearanceStage.vue", {
    "./constants": constants, "./position": position, "./stageLayout": stageLayout, "./lineStyle": lineStyle,
    "./numeric": numeric,
  });
  const group = component("../groups/AppearanceGroup.vue", {
    "../context": { useSettingsContext: () => ({
      store: { settings, apply },
      ...(drawerAppearance ? { drawerAppearance } : {}),
    }) },
    "../appearance/constants": constants, "../appearance/position": position, "../appearance/numeric": numeric,
    "../appearance/useAppearanceEditor": useAppearanceEditor,
    "../appearance/AppearanceStage.vue": { __esModule: true, default: stage },
    "../appearance/AppearanceStyleCards.vue": { __esModule: true, default: styleCards },
    "../appearance/NumberField.vue": { __esModule: true, default: numberField },
    "@/components/soft/BlSlider.vue": { __esModule: true, default: slider },
    "@/components/soft/BlDisclosure.vue": { __esModule: true, default: disclosure },
    "@/components/soft/BlConfirmDialog.vue": { __esModule: true, default: confirmDialog },
    "@/components/soft/BlSegmented.vue": { __esModule: true, default: segmented },
  });
  const root = new Host("root");
  const app = renderer.createApp(group);
  app.mount(root);
  await flush();
  return {
    root, settings, apply,
    nodes: () => descendants(root),
    slider: () => descendants(root).find((node) => node.props["data-bl2-part"] === "slider")!,
    thumb: () => descendants(root).find((node) => node.props["data-bl2-part"] === "slider-thumb")!,
    async settle() { pending.splice(0).forEach((resolve) => resolve()); await flush(); },
    dispose: () => app.unmount(),
  };
}

type View = AppearanceView;

function exactTrigger(view: View): Host {
  return view.nodes().find(
    (node) => node.tag === "button" && node.props["aria-expanded"] !== undefined,
  )!;
}
async function openExact(view: View): Promise<void> {
  fire(exactTrigger(view), "onClick");
  await flush();
}
/* 精确滑杆与数字框默认折叠：需要它们语义的用例先展开 */
async function mountOpenAppearance(overrides: Partial<SettingsState> = {}): Promise<AppearanceView> {
  const view = await mountAppearance(overrides);
  await openExact(view);
  return view;
}

function line(view: View, role: "primary" | "secondary"): Host {
  return view.nodes().find((node) => node.props["data-role"] === role)!;
}
function grips(view: View, part: "size-grip" | "width-grip"): Host[] {
  return view.nodes().filter((node) => node.props["data-bl2-part"] === part);
}
function segment(view: View, label: string): Host {
  return view.nodes().find((node) => node.tag === "button" && node.props.role === "radio" && text(node) === label)!;
}
function lineBoxStyle(view: View, role: "primary" | "secondary"): Record<string, string | number> {
  return line(view, role).children[0]!.props.style!;
}
function positionTrack(view: View): { slider: Host; thumb: Host } {
  return tracksOf(view.nodes()).find((track) => track.label.endsWith("位置"))!;
}
/* 数字输入按可访问名定位：名称形如「第一字幕 · 字号」 */
function numberField(view: View, suffix: string): Host {
  return view.nodes().find(
    (node) => node.tag === "input" && String(node.props["aria-label"] ?? "").endsWith(` · ${suffix}`),
  )!;
}
function typeNumber(node: Host, value: string): void {
  fire(node, "onInput", { target: { value } });
}
const previewScale = 240 / 1280;

describe("角色切换与画板选行", () => {
  it("预览卡内画板前的分段与画板选行双向同步，切换不写存储", async () => {
    const view = await mountOpenAppearance();
    try {
      const nodes = view.nodes();
      const stage = nodes.find((node) => node.props["aria-label"] === "外观示意画板")!;
      const selector = nodes.find((node) => node.props["aria-labelledby"] === "appearance-role-label")!;
      expect(nodes.indexOf(selector)).toBeLessThan(nodes.indexOf(stage));
      expect(selector.parent).toBe(stage.parent);
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      expect(segment(view, "下行字幕").props["aria-checked"]).toBe(true);
      expect(segment(view, "上行字幕").props["aria-checked"]).toBe(false);
      expect(text(view.root)).toContain("下行字幕");
      fire(line(view, "primary"), "onFocus");
      await flush();
      expect(segment(view, "上行字幕").props["aria-checked"]).toBe(true);
      expect(view.apply).not.toHaveBeenCalled();
    } finally { view.dispose(); }

  });

  it("切换角色清理位置与样式草稿，旧保存完成不写回新角色", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 50, secondaryCenterY: 90 });
    try {
      const track = positionTrack(view);
      fire(track.slider, "onPointerdown", { pointerId: 2, clientX: 120 });
      fire(track.slider, "onPointermove", { pointerId: 2, clientX: 120 });
      await flush();
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      expect(track.thumb.props["aria-valuenow"]).toBe(90);
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(50);
      expect(view.settings.value.secondaryCenterY).toBe(90);
      expect(track.thumb.props["aria-valuenow"]).toBe(90);
      expect(view.apply).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });
});

 describe("抽屉外观作用域说明", () => {
  it("drawer keeps order and global scope notes while exact controls share the measured minGap", async () => {
    const drawerAppearance: TestDrawerAppearance = {
      active: Vue.ref(false),
      role: Vue.ref<"primary" | "secondary">("primary"),
      enter() {},
      exit() {},
      setRole() {},
    };
    const view = await mountAppearance({ primaryCenterY: 70, secondaryCenterY: 80 }, drawerAppearance);
    try {
      const note = view.nodes().find((node) => node.props.class === "drawer-geometry-note");
      expect(note).toBeDefined();
      expect(text(note!)).toContain("当前显示顺序");
      expect(text(note!)).toContain("全局默认样式");
      const measurement = view.nodes().find((node) => node.props.class === "appearance-measurement");
      expect(measurement?.props["aria-hidden"]).toBe("true");
      expect(measurement?.props.inert).toBe(true);
      await openExact(view);
      const field = numberField(view, "位置");
      const requested = 75;
      typeNumber(field, String(requested));
      fire(field, "onKeydown", { key: "Enter" });
      await view.settle();
      const expected = round1(80 - minGap());
      expect(view.settings.value.primaryCenterY).toBe(expected);
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryCenterY: expected });
    } finally { view.dispose(); }
  });
});

describe("位置滑杆", () => {
  it("拖动拇指即时更新显示，松开只提交最终位置", async () => {
    // 上行 50% / 下行 90%：60%、80% 都在 5–95 与实测最小间距之内
    const view = await mountOpenAppearance({ primaryCenterY: 50, secondaryCenterY: 90 });
    try {
      const { slider, thumb } = positionTrack(view);
      expect(slider.clientWidth - thumb.clientWidth).toBeGreaterThanOrEqual(150);
      const start = thumb.getBoundingClientRect().left + thumbWidth / 2;
      fire(slider, "onPointerdown", { target: thumb, pointerId: 1, clientX: start });
      fire(slider, "onPointermove", { target: thumb, pointerId: 1, clientX: start });
      fire(slider, "onPointermove", { target: thumb, pointerId: 1, clientX: 147 });
      await flush();
      expect(thumb.props["aria-valuenow"]).toBe(60);
      expect(view.apply).not.toHaveBeenCalled();
      fire(slider, "onPointerup", { target: thumb, pointerId: 1 });
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(60);
      expect(thumb.props["aria-valuenow"]).toBe(60);
      const secondStart = thumb.getBoundingClientRect().left + thumbWidth / 2;
      fire(slider, "onPointerdown", { target: thumb, pointerId: 3, clientX: secondStart });
      fire(slider, "onPointermove", { target: thumb, pointerId: 3, clientX: secondStart });
      fire(slider, "onPointermove", { target: thumb, pointerId: 3, clientX: 200 });
      await flush();
      expect(thumb.props["aria-valuenow"]).toBe(80);
      expect(view.thumb()).toBe(thumb);
      expect(thumb.hasPointerCapture(3)).toBe(true);
      fire(slider, "onPointerup", { target: thumb, pointerId: 3 });
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(80);
      expect(thumb.props["aria-valuenow"]).toBe(80);
    } finally { view.dispose(); }
  });

  it("键盘连续编辑在保存完成后继续显示已提交值", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67.3 });
    try {
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryCenterY: 68 });
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(68);
      await view.settle();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(68);
      expect(view.settings.value.primaryCenterY).toBe(68);
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowRight" });
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(69);
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(69);
    } finally { view.dispose(); }
  });

  it("点击轨道后松手提交对应位置并保持显示", async () => {
    const view = await mountOpenAppearance();
    try {
      const { slider } = positionTrack(view);
      fire(slider, "onPointerdown", { pointerId: 2, clientX: 120 });
      await flush();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(50);
      fire(slider, "onPointerup", { pointerId: 2, clientX: 120 });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryCenterY: 50 });
      expect(view.settings.value.primaryCenterY).toBe(50);
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(50);
    } finally { view.dispose(); }
  });

  it("逐行重置先确认具体字幕行，确认后仅提交该行默认值", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 31, secondaryCenterY: 79 });
    try {
      const reset = view.nodes().find((node) => node.props.onClick && text(node).includes("重置外观"))!;
      fire(reset, "onClick");
      await flush();
      const dialog = view.nodes().find((node) => typeof node.props.title === "string" && node.props.title.includes("重置"))!;
      expect(dialog.props.description).toContain("上行字幕");
      expect(view.apply).not.toHaveBeenCalled();
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      expect(dialog.props.description).toContain("上行字幕");
      fire(dialog, "onConfirm");
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ primaryCenterY: 67 }));
      expect(view.settings.value.primaryCenterY).toBe(67);
      expect(view.settings.value.secondaryCenterY).toBe(79);
    } finally { view.dispose(); }
  });

  it("两行均可聚焦选中，滑杆、标题、样式和重置跟随选中行", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 31.3, secondaryCenterY: 79.4 });
    try {
      const lines = view.nodes().filter((node) => node.props.role === "slider" && !node.props["data-bl2-part"]);
      expect(lines).toHaveLength(2);
      expect(lines.map((node) => node.props.tabindex)).toEqual([0, 0]);
      expect(lines[0].props["aria-label"]).toContain("上行字幕");
      expect(lines[1].props["aria-label"]).toContain("下行字幕");
      fire(lines[1], "onFocus");
      await flush();
      expect(text(view.root)).toContain("下行字幕");
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(79.4);
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowLeft" });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ secondaryCenterY: 78 });
      expect(view.settings.value.primaryCenterY).toBe(31.3);
      fire(lines[0], "onFocus");
      await flush();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(31.3);
      const reset = view.nodes().find((node) => node.props.onClick && text(node).includes("重置外观"))!;
      fire(reset, "onClick");
      await flush();
      const dialog = view.nodes().find((node) => typeof node.props.title === "string" && node.props.title.includes("重置"))!;
      fire(dialog, "onConfirm");
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(67);
      expect(view.settings.value.secondaryCenterY).toBe(78);
    } finally { view.dispose(); }
  });

  it("首次保存未完成时继续按键，旧提交完成不覆盖新草稿", async () => {
    const view = await mountOpenAppearance();
    try {
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      expect(view.settings.value.primaryCenterY).toBe(69);
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(69);
      await view.settle();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(69);
    } finally { view.dispose(); }
  });

  it("重置后再次拖动时，旧保存完成不能清空新草稿", async () => {
    const view = await mountOpenAppearance();
    try {
      fire(positionTrack(view).slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      const reset = view.nodes().find((node) => node.props.onClick && text(node).includes("重置外观"))!;
      fire(reset, "onClick");
      await flush();
      const dialog = view.nodes().find((node) => typeof node.props.title === "string" && node.props.title.includes("重置"))!;
      fire(dialog, "onConfirm");
      await flush();
      const { slider } = positionTrack(view);
      fire(slider, "onPointerdown", { pointerId: 8, clientX: 168 });
      await flush();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(68);
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(67);
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(68);
      fire(slider, "onPointerup", { pointerId: 8 });
      await view.settle();
      expect(view.settings.value.primaryCenterY).toBe(68);
    } finally { view.dispose(); }
  });

  it("画板直接拖动未选中行，只提交该行；方向键保留 1% / Shift 5%，取消不写入", async () => {
    // 起点贴近下边界，拖动与后续按键都不会撞上 5–95 或两行实测间距的夹边
    const view = await mountOpenAppearance({ primaryCenterY: 20, secondaryCenterY: 95 });
    try {
      const lower = line(view, "secondary");
      fire(lower, "onPointerdown", { pointerId: 4, pointerType: "mouse", button: 0, clientY: 200 });
      await flush();
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(95);
      fire(lower, "onPointermove", { pointerId: 4, clientY: 300 });
      await flush();
      const draftValue = positionTrack(view).thumb.props["aria-valuenow"] as number;
      expect(draftValue).toBeLessThan(95);
      fire(lower, "onPointerup", { pointerId: 4 });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ secondaryCenterY: draftValue });
      expect(view.settings.value.primaryCenterY).toBe(20);
      fire(lower, "onKeydown", { key: "ArrowUp", shiftKey: false });
      await view.settle();
      expect(view.settings.value.secondaryCenterY).toBe(draftValue - 1);
      fire(lower, "onKeydown", { key: "ArrowDown", shiftKey: true });
      await view.settle();
      expect(view.settings.value.secondaryCenterY).toBe(draftValue + 4);
      const writes = view.apply.mock.calls.length;
      fire(lower, "onPointerdown", { pointerId: 5, clientY: 150 });
      fire(lower, "onPointermove", { pointerId: 5, clientY: 180 });
      fire(lower, "onPointercancel", { pointerId: 5 });
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(writes);
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(draftValue + 4);
    } finally { view.dispose(); }
  });

  // 验证组件布局声明合同；真实浏览器中的布局几何与容器外层尺寸约束留待视觉验收
  it("画板样式声明 16:9 宽高比且撑满可用宽度", async () => {
    const view = await mountOpenAppearance();
    try {
      const stage = view.nodes().find(
        (node) => node.props.role === "group" && node.props["aria-label"] === "外观示意画板",
      )!;
      expect(stage).toBeDefined();
      expect(stage.props.style?.aspectRatio).toBe("16 / 9");
      expect(String(stage.props.class)).toContain("aspect-video");
      expect(String(stage.props.class)).toContain("w-full");
    } finally { view.dispose(); }
  });

  it("两行按原型暴露为垂直 slider：名称带角色、值文本与方向", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67, secondaryCenterY: 79 });
    try {
      const lines = view.nodes().filter((node) => node.props.role === "slider" && !node.props["data-bl2-part"]);
      expect(lines).toHaveLength(2);
      for (const [index, lineNode] of lines.entries()) {
        const name = index === 0 ? "上行字幕" : "下行字幕";
        expect(lineNode.props["aria-orientation"]).toBe("vertical");
        expect(lineNode.props["aria-label"]).toBe(`${name}: 位置`);
        expect(lineNode.props["aria-valuemin"]).toBe(5);
        expect(lineNode.props["aria-valuemax"]).toBe(95);
        expect(lineNode.props["aria-valuenow"]).toBe(index === 0 ? 67 : 79);
        expect(lineNode.props["aria-valuetext"]).toBe(`位置 ${index === 0 ? 67 : 79}% · 画面高度`);
      }
    } finally { view.dispose(); }
  });

  it("量完两行之前画板不显示字幕，量完即可见", async () => {
    lineBoxHeight = 0;
    const unmeasured = await mountOpenAppearance();
    try {
      const lines = unmeasured.nodes().filter((node) => node.props["data-role"]);
      expect(lines).toHaveLength(2);
      for (const lineNode of lines) expect(lineNode.props.style?.visibility).toBe("hidden");
    } finally {
      lineBoxHeight = 40;
      unmeasured.dispose();
    }
    const measured = await mountOpenAppearance();
    try {
      for (const lineNode of measured.nodes().filter((node) => node.props["data-role"])) {
        expect(lineNode.props.style?.visibility).toBe("visible");
      }
    } finally { measured.dispose(); }
  });

  it("下行向上拖不越过上行 + 盒高换算间距，选中后标题与重置仍按位置称呼第二字幕", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67, secondaryCenterY: 79 });
    try {
      const secondaryLine = line(view, "secondary");
      fire(secondaryLine, "onPointerdown", { pointerId: 9, pointerType: "mouse", button: 0, clientY: 200 });
      await flush();
      fire(secondaryLine, "onPointermove", { pointerId: 9, clientY: 20 });
      await flush();
      const boundary = round1(67 + minGap());
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(boundary);
      fire(secondaryLine, "onPointerup", { pointerId: 9 });
      await view.settle();
      expect(view.settings.value.secondaryCenterY).toBe(boundary);
      expect(view.settings.value.primaryCenterY).toBe(67);
      fire(secondaryLine, "onFocus");
      await flush();
      expect(text(view.root)).toContain("下行字幕");
      const reset = view.nodes().find((node) => node.props.onClick && text(node).includes("重置外观"));
      expect(reset).toBeDefined();
    } finally { view.dispose(); }
  });

  it("上行向下拖越过下行 − 盒高换算间距被夹住，松手只提交夹住后的值", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67, secondaryCenterY: 79 });
    try {
      const upper = line(view, "primary");
      fire(upper, "onPointerdown", { pointerId: 11, pointerType: "mouse", button: 0, clientY: 200 });
      fire(upper, "onPointermove", { pointerId: 11, clientY: 500 });
      await flush();
      const boundary = round1(79 - minGap());
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(boundary);
      expect(view.apply).not.toHaveBeenCalled();
      fire(upper, "onPointerup", { pointerId: 11 });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryCenterY: boundary });
      expect(view.settings.value.secondaryCenterY).toBe(79);
    } finally { view.dispose(); }
  });

  it("下行 Shift+↑ 越过上行 + 盒高换算间距被夹住，5/95 边界仍成立", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67, secondaryCenterY: 79 });
    try {
      const lower = line(view, "secondary");
      fire(lower, "onKeydown", { key: "ArrowUp", shiftKey: true });
      await view.settle();
      expect(view.settings.value.secondaryCenterY).toBe(74);
      fire(lower, "onKeydown", { key: "ArrowUp", shiftKey: true });
      await view.settle();
      const boundary = round1(67 + minGap());
      expect(view.apply).toHaveBeenLastCalledWith({ secondaryCenterY: boundary });
      expect(positionTrack(view).thumb.props["aria-valuenow"]).toBe(boundary);
      // 上行贴到 5% 时，下行 Shift+↑ 只能停在 5% + 实测间距
      const edge = await mountOpenAppearance({ primaryCenterY: 5, secondaryCenterY: 79 });
      try {
        const row = line(edge, "secondary");
        for (let i = 0; i < 20; i += 1) fire(row, "onKeydown", { key: "ArrowUp", shiftKey: true });
        await edge.settle();
        expect(edge.settings.value.secondaryCenterY).toBe(round1(5 + minGap()));
      } finally { edge.dispose(); }
    } finally { view.dispose(); }
  });
});

describe("精确数字输入", () => {
  it("位置输入回车提交一次，越界输入失焦回退且不写存储", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67, secondaryCenterY: 79 });
    try {
      const field = numberField(view, "位置");
      typeNumber(field, "42");
      fire(field, "onKeydown", { key: "Enter" });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryCenterY: 42 });
      expect(view.settings.value.primaryCenterY).toBe(42);

      typeNumber(field, "200");
      fire(field, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenCalledTimes(1);
      expect(field.props.value).toBe("42");
      expect(view.settings.value.primaryCenterY).toBe(42);

      typeNumber(field, "abc");
      fire(field, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenCalledTimes(1);
      expect(field.props.value).toBe("42");
    } finally { view.dispose(); }
  });

  it("字号输入 42px 精确提交并即时更新画板文字", async () => {
    const view = await mountOpenAppearance();
    try {
      const field = numberField(view, "字号");
      typeNumber(field, "42px");
      fire(field, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryFontSize: 42 });
      expect(lineBoxStyle(view, "primary")).toMatchObject(lineStyle.lineStyle({ ...view.settings.value, primaryFontSize: 42 }, "primary"));
      expect(lineBoxStyle(view, "primary").fontSize).toBe("42px");
    } finally { view.dispose(); }
  });

  it("行高与描边的小数精确提交", async () => {
    const view = await mountOpenAppearance();
    try {
      const height = numberField(view, "行高");
      typeNumber(height, "1.15");
      fire(height, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryLineHeight: 1.15 });
      const stroke = numberField(view, "描边宽度");
      typeNumber(stroke, "0.5");
      fire(stroke, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryStrokeWidth: 0.5 });
    } finally { view.dispose(); }
  });

  it("双击数字输入框保留原生全选；方向键微调，Esc 恢复，位置字段同样不重置", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 42, primaryFontSize: 60 });
    try {
      const size = numberField(view, "字号");
      expect(size.props.onDblclick).toBeUndefined();
      expect(size.props.title).toBe("18–80");
      const beforeDoubleClick = view.apply.mock.calls.length;
      fire(size, "onDblclick");
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(beforeDoubleClick);
      fire(size, "onInput", { target: { value: "31" } });
      fire(size, "onKeydown", { key: "ArrowUp" });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryFontSize: 32 });
      expect(size.props.value).toBe("32");
      fire(size, "onBlur");
      await view.settle();
      expect(view.apply).toHaveBeenCalledTimes(1);
      const place = numberField(view, "位置");
      expect(place.props.title).toBe("5–95");
      const beforePlaceDoubleClick = view.apply.mock.calls.length;
      fire(place, "onDblclick");
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(beforePlaceDoubleClick);
      fire(place, "onInput", { target: { value: "35" } });
      fire(place, "onKeydown", { key: "Escape" });
      await flush();
      expect(place.props.value).toBe("42");
      fire(place, "onInput", { target: { value: "35" } });
      fire(place, "onKeydown", { key: "ArrowDown" });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryCenterY: 34 });
      expect(place.props.value).toBe("34");
    } finally { view.dispose(); }
  });

  it("位置小数精度与画板读数一致，输入框原样显示一位小数", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 67.3, secondaryCenterY: 87.3 });
    try {
      expect(numberField(view, "位置").props.value).toBe("67.3");
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      expect(numberField(view, "位置").props.value).toBe("87.3");
      typeNumber(numberField(view, "位置"), "84.5");
      fire(numberField(view, "位置"), "onKeydown", { key: "Enter" });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ secondaryCenterY: 84.5 });
      expect(numberField(view, "位置").props.value).toBe("84.5");
    } finally { view.dispose(); }
  });

  it("第二字幕的数字输入只写 secondary 键", async () => {
    const view = await mountOpenAppearance();
    try {
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      const field = numberField(view, "字号");
      typeNumber(field, "32");
      fire(field, "onKeydown", { key: "Enter" });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ secondaryFontSize: 32 });
      expect(view.settings.value.primaryFontSize).toBe(24);
    } finally { view.dispose(); }
  });
});

/* 画板角 / 边手柄：几何从 stageLayout 与预览缩放推导，组件与用例读同一布局 */
const PREVIEW_SCALE = 240 / 1280;
function stageGeometry(view: View, role: "primary" | "secondary"): { centerX: number; centerY: number } {
  const layout = stageLayout.layoutStage({
    settings: view.settings.value,
    heights: { primary: lineBoxHeight, secondary: lineBoxHeight },
  });
  const rect = layout.rects[role];
  return { centerX: 120, centerY: (rect.top + rect.height / 2) * PREVIEW_SCALE };
}
function readout(view: View): Host | undefined {
  return view.nodes().find((node) => String(node.props.class ?? "").includes("stage-drag-readout"));
}

describe("精确调整默认折叠", () => {
  it("三个直接操控字段只在展开后出现，其余样式滑杆留在主表单", async () => {
    const view = await mountAppearance();
    try {
      expect(view.nodes().some((node) => node.props["data-bl2-part"] === "disclosure-content")).toBe(false);
      expect(tracksOf(view.nodes()).map((track) => track.label.split(" · ")[1])).toEqual([
        "行高", "文字透明度", "描边宽度", "背景透明度",
      ]);
      expect(exactTrigger(view).props["aria-expanded"]).toBe(false);
      await openExact(view);
      expect(exactTrigger(view).props["aria-expanded"]).toBe(true);
      expect(tracksOf(view.nodes()).map((track) => track.label.split(" · ")[1])).toEqual([
        "位置", "字号", "最大宽度", "行高", "文字透明度", "描边宽度", "背景透明度",
      ]);
      expect(numberField(view, "位置").props.value).toBe("67");
      expect(numberField(view, "字号").props.value).toBe("24");
      expect(numberField(view, "最大宽度").props.value).toBe("86");
      expect(view.apply).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });
});

 describe("画板角 / 边手柄", () => {
  it("zero width or height keeps the preview scale finite and prevents pointer capture", async () => {
    stageClientWidth = 0;
    stageRectHeight = 0;
    const view = await mountOpenAppearance();
    try {
      const stage = view.nodes().find((node) => node.props["aria-label"] === "外观示意画板")!;
      const playerPlane = descendants(stage).find((node) => String(node.props.style?.transform ?? "").startsWith("scale("))!;
      expect(playerPlane.props.style?.transform).toBe("scale(1)");
      const primary = line(view, "primary");
      fire(primary, "onPointerdown", { pointerId: 4, pointerType: "mouse", button: 0, clientX: 20, clientY: 20 });
      expect(primary.captured.size).toBe(0);
      expect(view.apply).not.toHaveBeenCalled();
    } finally {
      stageClientWidth = 240;
      stageRectHeight = 360;
      view.dispose();
    }
  });

  it("拖角按指针到盒中心的距离比缩放字号，拖动只写草稿，松手单次提交", async () => {
    const view = await mountOpenAppearance({ primaryFontSize: 24 });
    try {
      const handles = grips(view, "size-grip");
      expect(handles.map((handle) => handle.props["data-grip"])).toEqual(["corner-br", "corner-tr"]);
      const handle = handles[0]!;
      const { centerX, centerY } = stageGeometry(view, "primary");
      fire(handle, "onPointerdown", { pointerId: 40, clientX: centerX + 90, clientY: centerY + 20 });
      await flush();
      fire(handle, "onPointermove", { pointerId: 40, clientX: centerX + 180, clientY: centerY + 40 });
      await flush();
      // 距离恰好翻倍 → 24px → 48px，盒子与文字同步
      expect(lineBoxStyle(view, "primary").fontSize).toBe("48px");
      expect(text(readout(view)!)).toBe("字号 48px");
      expect(view.apply).not.toHaveBeenCalled();
      fire(handle, "onPointerup", { pointerId: 40 });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryFontSize: 48 });
      expect(view.settings.value.primaryFontSize).toBe(48);
      expect(readout(view)).toBeUndefined();
    } finally { view.dispose(); }
  });

  it("拖左右边缘改最大宽度，盒子边缘随指针，换行实时；取消零写入", async () => {
    const view = await mountOpenAppearance({ primaryMaxWidth: 86 });
    try {
      const right = grips(view, "width-grip").find((handle) => handle.props["data-grip"] === "edge-right")!;
      fire(right, "onPointerdown", { pointerId: 41, clientX: 400, clientY: 150 });
      fire(right, "onPointermove", { pointerId: 41, clientX: 406, clientY: 150 });
      await flush();
      // 居中对称扩展：6 屏幕像素 → 参考帧 32px 单边 → 2x = 64px (+5%)
      expect(line(view, "primary").props.style?.maxWidth).toBe("91%");
      expect(text(readout(view)!)).toBe("最大宽度 91% · 画面宽度");
      expect(view.apply).not.toHaveBeenCalled();
      fire(right, "onPointerup", { pointerId: 41 });
      await view.settle();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ primaryMaxWidth: 91 });

      const writes = view.apply.mock.calls.length;
      const left = grips(view, "width-grip").find((handle) => handle.props["data-grip"] === "edge-left")!;
      fire(left, "onPointerdown", { pointerId: 42, clientX: 400, clientY: 150 });
      fire(left, "onPointermove", { pointerId: 42, clientX: 394, clientY: 150 });
      await flush();
      expect(line(view, "primary").props.style?.maxWidth).toBe("96%");
      fire(left, "onPointercancel", { pointerId: 42 });
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(writes);
      expect(view.settings.value.primaryMaxWidth).toBe(91);
      expect(line(view, "primary").props.style?.maxWidth).toBe("91%");
    } finally { view.dispose(); }
  });

  it("角拖动越界夹在 18–80，取消回退草稿且零写入", async () => {
    const view = await mountOpenAppearance({ primaryFontSize: 24 });
    try {
      const handle = grips(view, "size-grip")[0]!;
      const { centerX, centerY } = stageGeometry(view, "primary");
      fire(handle, "onPointerdown", { pointerId: 43, clientX: centerX + 10, clientY: centerY + 10 });
      fire(handle, "onPointermove", { pointerId: 43, clientX: 4000, clientY: 4000 });
      await flush();
      expect(lineBoxStyle(view, "primary").fontSize).toBe("80px");
      fire(handle, "onPointerup", { pointerId: 43 });
      await view.settle();
      expect(view.apply).toHaveBeenLastCalledWith({ primaryFontSize: 80 });

      const writes = view.apply.mock.calls.length;
      fire(handle, "onPointerdown", { pointerId: 44, clientX: centerX + 200, clientY: centerY + 200 });
      fire(handle, "onPointermove", { pointerId: 44, clientX: centerX, clientY: centerY });
      await flush();
      expect(lineBoxStyle(view, "primary").fontSize).toBe("18px");
      fire(handle, "onPointercancel", { pointerId: 44 });
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(writes);
      expect(view.settings.value.primaryFontSize).toBe(80);
      expect(lineBoxStyle(view, "primary").fontSize).toBe("80px");
    } finally { view.dispose(); }
  });

  it("手柄只出现在选中行：切到第二字幕只写 secondaryFontSize", async () => {
    const view = await mountOpenAppearance();
    try {
      expect(grips(view, "size-grip")).toHaveLength(2);
      expect(grips(view, "width-grip")).toHaveLength(2);
      expect(line(view, "primary").children[0]!.children.some(
        (child) => child.props["data-bl2-part"] === "size-grip")).toBe(true);
      fire(segment(view, "下行字幕"), "onClick");
      await flush();
      expect(grips(view, "size-grip")).toHaveLength(2);
      expect(line(view, "secondary").children[0]!.children.some(
        (child) => child.props["data-bl2-part"] === "size-grip")).toBe(true);
      expect(line(view, "primary").children[0]!.children.some(
        (child) => child.props["data-bl2-part"] === "size-grip")).toBe(false);
      const handle = grips(view, "size-grip")[0]!;
      const { centerX, centerY } = stageGeometry(view, "secondary");
      fire(handle, "onPointerdown", { pointerId: 45, clientX: centerX + 50, clientY: centerY + 50 });
      fire(handle, "onPointermove", { pointerId: 45, clientX: centerX + 75, clientY: centerY + 75 });
      await flush();
      fire(handle, "onPointerup", { pointerId: 45 });
      await view.settle();
      expect(view.apply).toHaveBeenCalledTimes(1);
      expect(view.apply.mock.calls[0]![0]).toEqual({ secondaryFontSize: 42 });
      expect(view.settings.value.primaryFontSize).toBe(24);
    } finally { view.dispose(); }
  });

  it("行体拖动与手柄拖动都在盒子外显示当前值，并恢复为拖动前的排版语义", async () => {
    const view = await mountOpenAppearance({ primaryCenterY: 20, secondaryCenterY: 95 });
    try {
      const lower = line(view, "secondary");
      fire(lower, "onPointerdown", { pointerId: 46, pointerType: "mouse", button: 0, clientY: 200 });
      await flush();
      fire(lower, "onPointermove", { pointerId: 46, clientY: 300 });
      await flush();
      expect(text(readout(view)!)).toMatch(/^位置 .*% · 画面高度$/);
      fire(lower, "onPointerup", { pointerId: 46 });
      await view.settle();
      expect(readout(view)).toBeUndefined();

      // 选中/手柄不改变文字排版：拖动中字号字段之外的内边距、字重仍是设置投影
      const projected = lineStyle.lineStyle(view.settings.value, "primary");
      const handle = grips(view, "size-grip")[0]!;
      const { centerX, centerY } = stageGeometry(view, "primary");
      fire(handle, "onPointerdown", { pointerId: 47, clientX: centerX + 60, clientY: centerY + 60 });
      fire(handle, "onPointermove", { pointerId: 47, clientX: centerX + 90, clientY: centerY + 90 });
      await flush();
      expect(lineBoxStyle(view, "primary").padding).toBe(projected.padding);
      expect(lineBoxStyle(view, "primary").fontWeight).toBe(projected.fontWeight);
      expect(lineBoxStyle(view, "primary").lineHeight).toBe(projected.lineHeight);
      fire(handle, "onPointercancel", { pointerId: 47 });
      await flush();
    } finally { view.dispose(); }
  });

  it("两行都带悬停提示文本，选中行手柄不写入存储", async () => {
    const view = await mountOpenAppearance();
    try {
      for (const role of ["primary", "secondary"] as const) {
        expect(line(view, role).props.title).toContain("拖动");
      }
      fire(line(view, "secondary"), "onFocus");
      await flush();
      expect(view.apply).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });
});

/* 每个滑杆的根 wrap 都自带轨道宽度：设置行按内容收缩，宽度只能来自样式表。 */
function wrapOf(node: Host): Host | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.props["data-bl2-part"] === "slider-wrap") return current;
  }
  return null;
}
/* 名称落在唯一 thumb 上（组件把 $attrs 绑到 thumb），断言消息与定位都从 thumb 取。 */
function tracksOf(nodes: Host[]): Array<{ label: string; wrap: Host; slider: Host; thumb: Host }> {
  return nodes
    .filter((node) => node.props["data-bl2-part"] === "slider")
    .map((slider) => {
      const thumb = descendants(slider).find((node) => node.props["data-bl2-part"] === "slider-thumb")!;
      return { label: String(thumb.props["aria-label"]), wrap: wrapOf(slider)!, slider, thumb };
    });
}

const STYLE_TRACKS = [
  ["字号", "FontSize"], ["行高", "LineHeight"], ["最大宽度", "MaxWidth"],
  ["文字透明度", "TextOpacity"], ["背景透明度", "BackgroundOpacity"], ["描边宽度", "StrokeWidth"],
] as const;

describe("数值样式滑杆", () => {
  it.each(STYLE_TRACKS)("%s 连续拖动只改草稿与画板，松手提交一次最终值", async (label, suffix) => {
    const view = await mountOpenAppearance();
    try {
      const track = tracksOf(view.nodes()).find((track) => track.label.endsWith(label))!;
      const key = constants.styleKey("primary", suffix);
      const stored = view.settings.value[key];
      const { min, max, step } = constants.RANGES[suffix];
      const start = track.thumb.getBoundingClientRect().left + track.thumb.clientWidth / 2;
      fire(track.slider, "onPointerdown", { target: track.thumb, pointerId: 20, clientX: start });
      fire(track.slider, "onPointermove", { target: track.thumb, pointerId: 20, clientX: start });
      await flush();
      for (const x of [72, 120, 192]) {
        const clientX = x;
        fire(track.slider, "onPointermove", { target: track.thumb, pointerId: 20, clientX });
        await flush();
        const value = Number((min + Math.round((max - min) * x / 240 / step) * step).toFixed(2));
        expect(view.apply).not.toHaveBeenCalled();
        expect(view.settings.value[key]).toBe(stored);
        expect(track.thumb.props["aria-valuenow"]).toBe(value);
        const preview = { ...view.settings.value, [key]: value };
        expect(lineBoxStyle(view, "primary")).toMatchObject(lineStyle.lineStyle(preview, "primary"));
        expect(line(view, "primary").props.style?.maxWidth).toBe(`${preview.primaryMaxWidth}%`);
      }
      const finalValue = track.thumb.props["aria-valuenow"];
      fire(track.slider, "onPointerup", { target: track.thumb, pointerId: 20 });
      await flush();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ [key]: finalValue });
      await view.settle();
      expect(view.settings.value[key]).toBe(finalValue);
      expect(track.thumb.props["aria-valuenow"]).toBe(finalValue);
    } finally { view.dispose(); }
  });

  it.each(STYLE_TRACKS)("%s 一次方向键只写入一次并保持最终读数", async (label, suffix) => {
    const key = constants.styleKey("primary", suffix);
    const { min, step } = constants.RANGES[suffix];
    const view = await mountOpenAppearance({ [key]: min });
    try {
      const track = tracksOf(view.nodes()).find((track) => track.label.endsWith(label))!;
      const value = Number((min + step).toFixed(2));
      fire(track.slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      expect(view.apply).toHaveBeenCalledExactlyOnceWith({ [key]: value });
      expect(track.thumb.props["aria-valuenow"]).toBe(value);
      await view.settle();
      expect(view.settings.value[key]).toBe(value);
      expect(track.thumb.props["aria-valuenow"]).toBe(value);
      expect(view.apply).toHaveBeenCalledTimes(1);
    } finally { view.dispose(); }
  });

  it.each(["切行", "重置", "继续编辑"] as const)("保存未完成时%s，旧完成不清理新草稿", async (action) => {
    const view = await mountOpenAppearance();
    try {
      const track = tracksOf(view.nodes()).find((track) => track.label.endsWith("字号"))!;
      fire(track.slider, "onKeydown", { key: "ArrowRight" });
      await flush();
      expect(view.apply).toHaveBeenCalledTimes(1);
      let targetRole: "primary" | "secondary" = "primary";
      if (action === "切行") {
        targetRole = "secondary";
        fire(segment(view, "下行字幕"), "onClick");
      } else if (action === "重置") {
        const reset = view.nodes().find((node) => node.props.onClick && text(node).includes("重置外观"))!;
        fire(reset, "onClick");
        await flush();
        const dialog = view.nodes().find((node) => typeof node.props.title === "string" && node.props.title.includes("重置"))!;
        fire(dialog, "onConfirm");
      }
      await flush();
      const key = constants.styleKey(targetRole, "FontSize");
      const stored = view.settings.value[key];
      expect(track.thumb.props["aria-valuenow"]).toBe(stored);
      const start = track.thumb.getBoundingClientRect().left + track.thumb.clientWidth / 2;
      fire(track.slider, "onPointerdown", { target: track.thumb, pointerId: 21, clientX: start });
      fire(track.slider, "onPointermove", { target: track.thumb, pointerId: 21, clientX: start });
      fire(track.slider, "onPointermove", { target: track.thumb, pointerId: 21, clientX: 185 });
      await flush();
      expect(track.thumb.props["aria-valuenow"]).toBe(66);
      const beforeCompletion = { ...view.settings.value };
      await view.settle();
      expect(view.settings.value[key]).toBe(stored);
      expect(view.settings.value).toEqual(beforeCompletion);
      expect(track.thumb.props["aria-valuenow"]).toBe(66);
      expect(lineBoxStyle(view, targetRole)).toMatchObject(lineStyle.lineStyle({ ...view.settings.value, [key]: 66 }, targetRole));
      const writes = action === "重置" ? 2 : 1;
      expect(view.apply).toHaveBeenCalledTimes(writes);
      fire(track.slider, "onPointerup", { target: track.thumb, pointerId: 21 });
      await view.settle();
      expect(view.apply).toHaveBeenCalledTimes(writes + 1);
      expect(view.apply).toHaveBeenLastCalledWith({ [key]: 66 });
      expect(view.settings.value[key]).toBe(66);
    } finally { view.dispose(); }
  });
});

describe("滑杆轨道宽度与数字输入", () => {
  it("样式卡片里的每个滑杆都自带非零宽度，轨道明显长于拇指", async () => {
    const view = await mountOpenAppearance();
    try {
      const tracks = tracksOf(view.nodes());
      // 分组顺序：位置与大小（位置 / 字号 / 最大宽度）、字体与颜色（行高 / 文字透明度）、描边与背景（描边宽度 / 背景透明度）
      expect(tracks.map((track) => track.label.split(" · ")[1])).toEqual([
        "位置", "字号", "最大宽度", "行高", "文字透明度", "描边宽度", "背景透明度",
      ]);
      for (const track of tracks) {
        expect(track.wrap.clientWidth, track.label).toBeGreaterThan(track.thumb.clientWidth);
        // 轨道可用长度（根宽减拇指）本身也要长过拇指，拖动才有实际行程
        expect(track.slider.clientWidth - track.thumb.clientWidth, track.label)
          .toBeGreaterThan(track.thumb.clientWidth);
      }
    } finally { view.dispose(); }
  });

  it("160px 窄容器里滑杆收窄到容器内，轨道仍长于拇指", async () => {
    containerWidth = 160;
    const view = await mountOpenAppearance();
    try {
      for (const track of tracksOf(view.nodes())) {
        expect(track.wrap.clientWidth, track.label).toBeLessThanOrEqual(160);
        expect(track.slider.clientWidth, track.label).toBeLessThanOrEqual(160);
        expect(track.slider.clientWidth - track.thumb.clientWidth, track.label)
          .toBeGreaterThan(track.thumb.clientWidth);
      }
    } finally {
      containerWidth = null;
      view.dispose();
    }
  });

  it("位置滑杆不再依赖调用方的内联宽度包装，滑杆与数字输入并排", async () => {
    const view = await mountOpenAppearance();
    try {
      const position = tracksOf(view.nodes()).find((track) => track.label.endsWith("位置"))!;
      // 从 wrap 一直到设置行都不许出现内联宽度
      for (let current: Host | null = position.wrap; current; current = current.parent) {
        expect(current.props.style?.width).toBeUndefined();
        expect(current.props.style?.maxWidth).toBeUndefined();
        if (current.props["data-bl2-part"] === "setting-row") break;
      }
      expect(position.slider.clientWidth - position.thumb.clientWidth).toBeGreaterThan(position.thumb.clientWidth);
      expect(numberField(view, "位置").props.value).toBe("67");
    } finally { view.dispose(); }
  });

  it("每个数值滑杆只有一个读数：滑杆 output 隐藏，数字框显示当前值", async () => {
    const view = await mountOpenAppearance();
    try {
      const outputs = view.nodes().filter((node) => node.tag === "output");
      // 只剩三行颜色十六进制读数；数值滑杆不再各多一份 output
      expect(outputs).toHaveLength(3);
      expect(outputs.every((node) => node.props["aria-hidden"] === undefined)).toBe(true);
      expect(numberField(view, "字号").props.value).toBe("24");
      expect(numberField(view, "行高").props.value).toBe("1.28");
      expect(numberField(view, "描边宽度").props.value).toBe("1");
    } finally { view.dispose(); }
  });
});
