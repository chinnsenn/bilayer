import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../../../extension/src/settingsDefaults";
import type { Role } from "../../../../extension/src/settingsTypes";
import type { SettingsState } from "../../lib/storage";
import * as constants from "../appearance/constants";
import * as numeric from "../appearance/numeric";
import * as useAppearanceEditor from "../appearance/useAppearanceEditor";
import * as position from "../appearance/position";
import { createDrawerAppearanceBridge } from "../drawerAppearance";

const zh = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../extension/locales/zh_CN.json", import.meta.url)), "utf8"));

interface HostProps { [key: string]: unknown }
class Host {
  props: HostProps = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  nodeType = 1;
  constructor(public tag: string) {}
  get nodeName(): string { return this.tag; }
  setAttribute(key: string, value: string) { this.props[key] = value; }
  addEventListener() {}
  removeEventListener() {}
  querySelectorAll(): Host[] { return []; }
  closest() { return null; }
  matches() { return false; }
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
  const handlers = node.props[name] as ((event: Record<string, unknown>) => void) | Array<(event: Record<string, unknown>) => void> | undefined;
  for (const handler of Array.isArray(handlers) ? handlers : [handlers]) handler?.(event);
}
const renderer = createHostRenderer(Host);
const pass = Vue.defineComponent({
  props: ["title", "label", "hint", "modelValue", "options", "defaultOpen", "variant"],
  setup(_props, { slots, emit }) {
    return () => Vue.h("div", { onUpdateModelValue: (value: unknown) => emit("update:modelValue", value) }, [
      slots.default?.(), slots.control?.(),
    ]);
  },
});
const button = Vue.defineComponent({
  props: ["variant", "disabled"],
  emits: ["click"],
  setup(_props, { slots, emit }) {
    return () => Vue.h("button", { type: "button", onClick: () => emit("click") }, slots.default?.());
  },
});
const segmented = Vue.defineComponent({
  props: ["modelValue", "options"],
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    return () => Vue.h("div", { role: "radiogroup" },
      (props.options as Array<{ value: string; label: string }> | undefined)?.map((option) => Vue.h("button", {
        type: "button",
        role: "radio",
        "aria-checked": option.value === props.modelValue,
        onClick: () => emit("update:modelValue", option.value),
      }, option.label)));
  },
});
const require = createRequire(import.meta.url);
function component(relative: string, modules: Record<string, unknown>): Vue.Component {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return {
      useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => zh[key] ?? options?.defaultValue ?? key }),
    };
    if (id in modules) return modules[id];
    if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: button };
    if (id === "@/components/soft/BlSegmented.vue") return { __esModule: true, default: segmented };
    if (id.endsWith(".vue")) return { __esModule: true, default: pass };
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

function mount(useDrawer = true) {
  const settings = Vue.shallowRef<SettingsState>({ ...DEFAULT_SETTINGS });
  const active = Vue.ref(false);
  const role = Vue.ref<Role>("primary");
  const enter = vi.fn();
  const exit = vi.fn();
  const setRole = vi.fn();
  const drawerAppearance = { active, role, enter, exit, setRole, handleMessage: () => false };
  const stageStub = Vue.defineComponent({
    name: "AppearanceStage",
    setup() { return () => Vue.h("appearance-stage"); },
  });
  const group = component("../groups/AppearanceGroup.vue", {
    "../context": {
      useSettingsContext: () => ({
        store: { settings, apply: vi.fn(async () => true) },
        ...(useDrawer ? { drawerAppearance } : {}),
      }),
    },
    "../appearance/AppearanceStage.vue": { __esModule: true, default: stageStub },
    "../appearance/useAppearanceEditor": useAppearanceEditor,
    "../appearance/constants": constants,
    "../appearance/position": position,
    "../appearance/numeric": numeric,
  });
  const root = new Host("root");
  const app = renderer.createApp(group);
  app.mount(root);
  return { root, app, active, role, enter, exit, setRole };
}

function findButton(root: Host, label: string): Host | undefined {
  return descendants(root).find((node) => node.tag === "button" && text(node) === label);
}

describe("抽屉外观入口", () => {
  it("非抽屉环境渲染离线参考画板，不渲染“在播放器上直接调整”", async () => {
    const view = mount(false);
    try {
      await flush();
      expect(findButton(view.root, "在播放器上直接调整")).toBeUndefined();
      expect(descendants(view.root).some((node) => text(node).includes("在播放器上直接调整"))).toBe(false);
      expect(descendants(view.root).some((node) => node.tag === "appearance-stage")).toBe(true);
    } finally {
      view.app.unmount();
    }
  });

  it("抽屉环境移除可见假画板，改用真视频联动控制卡，点击发出 enter / exit", async () => {
    const view = mount();
    try {
      await flush();
      const stages = descendants(view.root).filter((node) => node.tag === "appearance-stage");
      const measurementHosts = descendants(view.root).filter((node) => node.props.class === "appearance-measurement");
      expect(measurementHosts).toHaveLength(1);
      expect(measurementHosts[0]!.props["aria-hidden"]).toBe("true");
      expect(measurementHosts[0]!.props.inert).toBe(true);
      expect(stages.every((stage) => descendants(measurementHosts[0]!).includes(stage))).toBe(true);
      const start = findButton(view.root, "在播放器上直接调整");
      expect(start).toBeTruthy();
      fire(start!, "onClick");
      expect(view.enter).toHaveBeenCalledWith("primary");
      expect(view.active.value).toBe(false);

      view.active.value = true;
      await flush();
      const finish = findButton(view.root, "结束调整");
      expect(finish).toBeTruthy();
      fire(finish!, "onClick");
      expect(view.exit).toHaveBeenCalledTimes(1);
    } finally {
      view.app.unmount();
    }
  });

  it("播放器选行写回分段与槽位读数卡，设置页切行把角色发给播放器", async () => {
    const view = mount();
    try {
      await flush();
      view.role.value = "secondary";
      await flush();
      const slotButtons = descendants(view.root).filter((node) => node.props.class === "slot-readout-item");
      expect(slotButtons.map((node) => [node.props["data-role"], node.props["aria-pressed"]])).toEqual([
        ["primary", false],
        ["secondary", true],
      ]);

      view.active.value = true;
      await flush();
      fire(slotButtons[0]!, "onClick");
      expect(view.setRole).toHaveBeenCalledWith("primary");
    } finally {
      view.app.unmount();
    }
  });
});

describe("抽屉消息桥", () => {
  it("enter / exit / role 只发非特权载荷，状态消息可反向同步", () => {
    const posted: unknown[] = [];
    const bridge = createDrawerAppearanceBridge((message) => posted.push(message));
    bridge.enter("secondary");
    bridge.setRole("primary");
    bridge.exit();
    expect(posted).toEqual([
      { type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "enter", role: "secondary" },
      { type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "role", role: "primary" },
      { type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "exit", role: "primary" },
    ]);
    expect(bridge.active.value).toBe(false);

    expect(bridge.handleMessage({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_STATE", active: true, role: "secondary" })).toBe(true);
    expect(bridge.active.value).toBe(true);
    expect(bridge.role.value).toBe("secondary");
    expect(bridge.handleMessage({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_STATE", active: true, role: "tertiary" })).toBe(false);
    expect(bridge.handleMessage({ type: "BILAYER_SETTINGS_DRAWER_CLOSE" })).toBe(false);
  });

  it("未进入模式时切角色只更新本地分段，不发消息", () => {
    const posted: unknown[] = [];
    const bridge = createDrawerAppearanceBridge((message) => posted.push(message));
    bridge.setRole("secondary");
    expect(bridge.role.value).toBe("secondary");
    expect(posted).toEqual([]);
  });
});
