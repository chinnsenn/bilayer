// [INPUT]: 依赖精简面板、播放模型、Vue 自定义渲染器与共享样式。
// [OUTPUT]: 验证各档密度下的字幕操作、原生轨能力和状态提示。
// [POS]: 播放菜单的组件交互与样式测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import type { RolldownOutput } from "rolldown";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { parse } from "postcss";
import { fileURLToPath } from "node:url";
import { markRaw } from "vue";
import type { Component, createRenderer, h, nextTick, ref } from "vue";
import type { i18n } from "i18next";
import type I18NextVue from "i18next-vue";
import type { PlayerMenuAction, PlayerMenuGlossary, PlayerMenuState } from "../contracts/playerMenu";
import type { GlossaryResponse } from "../../../extension/src/glossary";
import type { PanelModel } from "./model";
import { buildPanelModel } from "./model";
import { createDefaultSettings } from "../../../extension/src/settingsDefaults";
import { createPlaybackSession } from "../../../extension/src/content/playbackSession";
import { createTranslator } from "../../../extension/src/i18n";
import englishCopy from "../../../extension/locales/en.json";
import { pickDensity, type Density } from "./fit";

const controlsCss = parse(readFileSync(new URL("../styles/soft-controls.css", import.meta.url), "utf8"));
const playerCss = parse(readFileSync(new URL("../styles/player-soft.css", import.meta.url), "utf8"));

function declarations(source: ReturnType<typeof parse>, selector: string): Record<string, string> {
  const values: Record<string, string> = {};
  source.walkRules((rule) => {
    if (rule.selectors.includes(selector)) {
      rule.walkDecls((declaration) => {
        values[declaration.prop] = declaration.value;
      });
    }
  });
  return values;
}

/** 面板外壳 = 上下边框 + 头部；行高由密度决定。 */
function panelShellHeight(density: Density): number {
  const border = Number.parseFloat(declarations(controlsCss, ".bl2-video-panel").border!);
  const header = Number.parseFloat(
    declarations(playerCss, density === "std" ? ".bl2-video-panel-header" : ".bl2-video-panel.is-compact .bl2-video-panel-header").height ??
    declarations(playerCss, density === "std" ? ".bl2-video-panel-header" : ".bl2-video-panel.is-compact .bl2-video-panel-header")["min-height"]!,
  );
  return 2 * border + header;
}

function rowHeight(density: Density): number {
  const declarationsForRow = density === "std"
    ? declarations(playerCss, ".bl2-quick-row")
    : declarations(playerCss, ".bl2-video-panel.is-compact .bl2-quick-row");
  return Number.parseFloat(declarationsForRow["min-height"]!);
}

const panelPath = fileURLToPath(new URL("./Panel.vue", import.meta.url));
const result = await build({
  configFile: false,
  resolve: { dedupe: ["vue"] },
  logLevel: "silent",
  publicDir: false,
  plugins: [vue(), {
    name: "panel-test-entry",
    resolveId(id) {
      return id === "virtual:panel-test" ? "\0panel-test" : null;
    },
    load(id) {
      if (id !== "\0panel-test") return null;
      return `
        import Panel from ${JSON.stringify(panelPath)};
        import { softThemeKey } from ${JSON.stringify(fileURLToPath(new URL('../components/soft/theme.ts', import.meta.url)))};
        import { computed, defineComponent, provide, createRenderer, h, nextTick, ref } from "vue";
        const ThemeProvider = defineComponent({ setup(_, { slots }) {
          provide(softThemeKey, { language: computed(() => "en"), surface: computed(() => "video"),
            theme: computed(() => "dark"), portalTarget: ref(null) });
          return () => h("div", slots.default?.());
        } });
        import i18next from "i18next";
        import I18NextVue from "i18next-vue";
        globalThis.panelExports = { Panel, ThemeProvider, createRenderer, h, nextTick, ref, i18next, I18NextVue };
      `;
    },
  }],
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    target: "esnext",
    rollupOptions: {
      input: "virtual:panel-test",
      output: { format: "iife", name: "PanelTest" },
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

  constructor(public tagName: string) {
    // Native DOM elements keep their identity when stored in component refs.
    markRaw(this);
  }

  static focused: HostNode | null = null;
  focus() { HostNode.focused = this; }
  querySelector(selector: string) {
    return descendants(this).find(node => node.tagName === selector) ?? null;
  }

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

function hasClass(node: HostNode, name: string): boolean {
  return String(node.props.class ?? "").split(/\s+/).includes(name);
}

function panelModel(overrides: Partial<PanelModel> = {}): PanelModel {
  return {
    nativeOnly: false,
    first: [
      { value: "en", label: "English", action: { type: "firstSubtitle", trackKey: "en" } },
      { value: "ko-asr", label: "Korean · ASR", action: { type: "firstSubtitle", trackKey: "ko-asr" } },
    ],
    second: [
      { value: "off", label: "Off", action: { type: "secondSubtitle", value: { kind: "off" } } },
      { value: "auto", label: "Auto · English", action: { type: "secondSubtitle", value: { kind: "auto" } } },
      { value: "native", label: "Native only · English", action: { type: "secondSubtitle", value: { kind: "native" } } },
      { value: "ai", label: "AI translation", action: { type: "secondSubtitle", value: { kind: "ai" } } },
      { value: "track:en", label: "English · human", action: { type: "secondSubtitle", value: { kind: "track", trackKey: "en" } } },
    ],
    firstValue: "ko-asr",
    secondValue: "ai",
    target: "zh-Hans",
    targetVisible: true,
    languages: [{ value: "zh-Hans", label: "Chinese (Simplified)" }, { value: "ja", label: "Japanese" }],
    sources: [
      { value: "first", label: "First subtitle", action: { type: "aiSource", value: { kind: "first" } } },
      { value: "en", label: "English", action: { type: "aiSource", value: { kind: "track", trackKey: "en" } } },
    ],
    sourceValue: "first",
    ai: true,
    connectService: false,
    providerBlocked: false,
    translationOnly: false,
    visible: true,
    showVisibility: true,
    offset: 250,
    notice: null,
    blocking: false,
    ...overrides,
  };
}

const disposers: Array<() => void> = [];

interface MountOptions {
  localized?: boolean;
  failed?: boolean;
  pending?: boolean;
  glossaryResponse?: GlossaryResponse;
  online?: boolean;
  onAction?: (action: PlayerMenuAction) => boolean | Promise<boolean>;
}

async function mountPanel(
  density: Density,
  overrides: Partial<PanelModel> = {},
  options: MountOptions = {},
) {
  const document = {
    createElement: (tag: string) => new HostNode(tag),
    head: { appendChild() {} },
    querySelector: () => null,
  };
  const scope = {
    document,
    window: { addEventListener() {}, removeEventListener() {} },
    navigator: { onLine: options.online ?? true },
    browser: options.glossaryResponse ? { runtime: { sendMessage: async () => options.glossaryResponse } } : undefined,
    Element: HostNode,
    HTMLElement: HostNode,
    SVGElement: HostNode,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    panelExports: undefined,
  };
  runInNewContext(code, scope);
  const api = scope.panelExports as unknown as {
    Panel: Component;
    ThemeProvider: Component;
    createRenderer: typeof createRenderer;
    h: typeof h;
    nextTick: typeof nextTick;
    ref: typeof ref;
    i18next: i18n;
    I18NextVue: typeof I18NextVue;
  };
  await api.i18next.init({ lng: "en", resources: { en: { translation: options.localized ? englishCopy : {} } } });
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
      if (node.parentNode) {
        node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1);
      }
      const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;
      parent.children.splice(index, 0, node);
      node.parentNode = parent;
    },
    remove(node) {
      node.parentNode?.children.splice(node.parentNode.children.indexOf(node), 1);
      node.parentNode = null;
    },
  });
  const actions: PlayerMenuAction[] = [];
  const settings: string[] = [];
  const root = new HostNode("root");
  const failedRef = api.ref(options.failed ?? false);
  const pendingRef = api.ref(options.pending ?? false);
  const densityRef = api.ref(density);
  const app = renderer.createApp({
    render() {
      return api.h(api.ThemeProvider, {}, { default: () => api.h(api.Panel, {
        model: panelModel(overrides),
        density: densityRef.value,
        pending: pendingRef.value,
        failed: failedRef.value,
        run: async (action: PlayerMenuAction) => {
          actions.push(action);
          failedRef.value = false;
          let ok = true;
          try {
            ok = options.onAction ? await options.onAction(action) : true;
          } catch {
            ok = false;
          }
          failedRef.value = !ok;
          await flush();
          return ok;
        },
        openSettings: (tab: string) => settings.push(tab),
      }) });
    },
  });
  app.use(api.I18NextVue, { i18next: api.i18next });
  app.mount(root);
  disposers.push(() => app.unmount());

  async function flush() {
    await api.nextTick();
    await vi.runOnlyPendingTimersAsync();
    await api.nextTick();
  }

  function find(predicate: (node: HostNode) => boolean) {
    const node = descendants(root).find(predicate);
    expect(node, "菜单控件必须可达").toBeDefined();
    return node!;
  }

  async function click(node: HostNode) {
    const handlers = [node.props.onClick].flat() as Array<(event: unknown) => void>;
    for (const handler of handlers) {
      handler({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    }
    await flush();
  }

  function byLabel(text: string) {
    return find((node) => node.tagName === "button" && textOf(node).includes(text));
  }

  function byAria(label: string) {
    return find((node) => node.props["aria-label"] === label);
  }

  function field(fid: string) {
    return find((node) => node.props["data-fid"] === fid);
  }

  async function change(fid: string, value: string) {
    const handler = field(fid).props.onChange as (event: unknown) => void;
    handler({ target: { value } });
    await flush();
  }

  function rows() {
    return descendants(root).filter((node) => node.nodeType === 1 && hasClass(node, "bl2-quick-row"));
  }

  function fieldset() {
    return descendants(root).find((node) => node.tagName === "fieldset");
  }

  function messageNode() {
    return descendants(root).find((node) => node.nodeType === 1 && hasClass(node, "bl2-quick-message"));
  }

  function height() {
    if (densityRef.value === "bar" || densityRef.value === "tiny")
      return panelShellHeight("compact") + 32;
    return panelShellHeight(densityRef.value) + rows().length * rowHeight(densityRef.value);
  }

  await flush();
  return {
    actions,
    settings,
    root,
    click,
    byLabel,
    byAria,
    field,
    change,
    rows,
    fieldset,
    messageNode,
    height,
    failed: failedRef,
    pendingRef,
    setDensity: async (d: Density) => {
      densityRef.value = d;
      await flush();
    },
    flush,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.useRealTimers();
});

describe("glossary status and dense drawer entry", () => {
  const identity = { mediaId: "youtube:video-a", contextKey: "ctx-a", sourceLanguage: "ja", targetLanguage: "zh-Hans" };
  it.each([
    [{ status: "loading" as const }, "Identifying work"],
    [{ status: "candidates" as const, candidateCount: 3 }, "Found 3 possible works"],
    [{ status: "unbound" as const }, "Specify work"],
    [{ status: "bound" as const, activeTitle: "Harbor", entryCount: 48, recognition: "automatic" as const }, "48 terms"],
    [{ status: "error" as const, errorCode: "network" as const }, "Public sources are temporarily unavailable"],
    [{ status: 'unbound' as const, title: 'Harbor', queried: ['wikidata', 'tvmaze'] }, 'Checked Wikidata · TVmaze; no match for Harbor'],
    [{ status: 'bound' as const, activeTitle: 'Harbor', links: { tvmaze: '94798' }, missingSourceNames: true }, "no original-language name"],
    [{ status: 'bound' as const, activeTitle: 'Harbor', failures: { tvmaze: 'permission' as const }, queried: ['wikidata', 'tvmaze'] }, 'TVmaze access is not authorized; other sources are being used'],
    [{ status: 'error' as const, failures: { tvmaze: 'rate_limit' as const }, queried: ['tvmaze'] }, 'TVmaze is rate limiting requests'],
    [{ status: "bound" as const, activeTitle: "Harbor", ai: false }, "Only used for AI translation"],
  ] satisfies [Partial<PlayerMenuGlossary>, string][])("exposes state %j without occupying the player notice", async (glossary, label) => {
    const panel = await mountPanel("std", { glossary: { ...identity, ...glossary } }, { localized: true });
    expect(String(panel.field("glossary").props["aria-label"])).toContain(label);
    expect(panel.field("glossary").props["aria-expanded"]).toBe(false);
    expect(panel.field("glossary").props["aria-controls"]).toBeUndefined();
    expect(panel.messageNode()).toBeUndefined();
  });
  it.each(["compact", "min"] as const)("%s keeps a closed source warning visible beside the work title and opens Back", async density => {
    const panel = await mountPanel(density, { glossary: { ...identity, workId: "local:work", status: "bound", activeTitle: "Harbor",
      failures: { tvmaze: "permission" }, queried: ["wikidata", "tvmaze"], sourceEntryCount: 3 } }, { localized: true });
    const trigger = panel.field("glossary");
    expect(trigger.props["aria-expanded"]).toBe(false);
    expect(textOf(trigger)).toContain("Harbor");
    expect(textOf(trigger)).toContain("TVmaze access is not authorized");
    const warning = descendants(trigger).find(node => hasClass(node, "glossary-status-detail"));
    expect(warning).toBeDefined(); expect(hasClass(warning!, "is-warning")).toBe(true);
    expect(String(trigger.props["aria-label"])).toContain("TVmaze access is not authorized");
    await panel.click(trigger);
    // 打开后设置列表让位给快速视图，入口行移到面板顶部并保持展开状态。
    expect(panel.field("glossary").props["aria-expanded"]).toBe(true);
    expect(panel.field("glossary").props["aria-controls"]).toBe("bilayer-glossary-editor");
    expect(textOf(HostNode.focused!)).toBe("Back");
    expect(panel.messageNode()).toBeUndefined();
  });
  it.each([
    [{ sourceEntryCount: 0, sessionHitStatus: "unknown" as const, sessionHitCount: 0 }, "0 usable source terms", "This playback: matches unknown"],
    [{ sourceEntryCount: 3, sessionHitStatus: "none" as const, sessionHitCount: 0 }, "3 usable source terms", "no matches in displayed cues yet"],
    [{ sourceEntryCount: 3, sessionHitStatus: "observed" as const, sessionHitCount: 2 }, "3 usable source terms", "This playback: 2 terms matched"],
    [{ sourceEntryCount: 3, sessionHitStatus: "unknown" as const, sessionHitCount: 2 }, "3 usable source terms", "at least 2 terms matched"],
  ] satisfies [Partial<PlayerMenuGlossary>, string, string][])("distinguishes source availability and displayed-session evidence %j", async (status, sources, playback) => {
    const panel = await mountPanel("std", { glossary: { ...identity, workId: "local:work", status: "bound", activeTitle: "Harbor",
      entryCount: 48, ...status } }, { localized: true });
    expect(textOf(panel.field("glossary"))).toContain(sources);
    expect(String(panel.field("glossary").props["aria-label"])).toContain(playback);
    expect(textOf(panel.field("glossary"))).not.toContain("48 terms");
  });
  it.each(["std", "compact", "min"] as const)("%s restores focus to the inline glossary row after Back", async density => {
    const panel = await mountPanel(density, { glossary: { ...identity, status: "unbound" } }, {
      localized: true, glossaryResponse: { ok: true },
    });
    await panel.click(panel.field("glossary"));
    const back = panel.byLabel(englishCopy.commonBack);
    expect(HostNode.focused).toBe(back);
    await panel.click(back);
    const trigger = panel.field("glossary");
    expect(trigger.props["aria-expanded"]).toBe(false);
    expect(HostNode.focused).toBe(trigger);
    expect(descendants(panel.root).some(node => hasClass(node, "glossary-quick"))).toBe(false);
  });

  it.each(["std", "compact", "min"] as const)("%s quick view separates missing-source names from partial source failures", async density => {
    const panel = await mountPanel(density, { glossary: { ...identity, workId: "local:work", status: "bound", activeTitle: "Harbor",
      missingSourceNames: true, queried: ["wikidata", "tvmaze"], failures: { tvmaze: "permission" } } }, {
      localized: true,
      glossaryResponse: { ok: true, view: { workId: "local:work", title: "Harbor", missingSourceNames: true, entries: [
        { entityId: "missing", kind: "character", names: { "zh-Hans": { label: "米拉", source: "wikidata" } } },
        { entityId: "seen", kind: "character", names: { ja: { label: "ミラ", source: "wikidata" } }, seenAt: 1 },
        { entityId: "alias", kind: "character", names: { ja: { aliases: ["レナ"], source: "wikidata" } } },
      ] } },
    });
    await panel.click(panel.field("glossary"));
    const quick = descendants(panel.root).find(node => hasClass(node, "glossary-quick"))!;
    const nodes = descendants(quick);
    const notices = nodes.filter(node => hasClass(node, "glossary-quick-notice"));
    expect(notices.map(node => textOf(node.children.find(child => child.tagName === "span")!))).toEqual([
      englishCopy.glossaryMissingSourceCount_one.replace("{{p1}}", "1"),
      englishCopy.glossarySourcePermissionPartial.replace("{{p1}}", "TVmaze"),
    ]);
    expect(notices[0].props.role).toBe("status");
    expect(hasClass(notices[0], "is-warning")).toBe(true);
    expect(textOf(quick)).not.toContain(englishCopy.glossaryMissingSourceNames);
    const seen = nodes.find(node => hasClass(node, "glossary-quick-entries"))!;
    expect(textOf(seen)).toContain("ミラ");
    if (density === "std") expect(nodes.indexOf(notices[0])).toBeLessThan(nodes.findIndex(node => node.tagName === "h3"));
    else expect(nodes.indexOf(notices[0])).toBeGreaterThan(nodes.indexOf(seen));
  });

  it("quick view retains the missing-source lookup notice when there is no per-entry count", async () => {
    const panel = await mountPanel("std", { glossary: { ...identity, workId: "local:work", status: "bound", missingSourceNames: true } }, {
      localized: true, glossaryResponse: { ok: true, view: { workId: "local:work", title: "Harbor", entries: [], missingSourceNames: true } },
    });
    await panel.click(panel.field("glossary"));
    const quick = descendants(panel.root).find(node => hasClass(node, "glossary-quick"))!;
    const notices = descendants(quick).filter(node => hasClass(node, "glossary-quick-notice"));
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toBe(englishCopy.glossaryMissingSourceNames);
  });

  it.each([
    { bound: true, readFailed: false }, { bound: false, readFailed: false },
    { bound: true, readFailed: true }, { bound: false, readFailed: true },
  ])("quick view keeps TMDB settings reachable alongside an error %j", async ({ bound, readFailed }) => {
    const panel = await mountPanel("std", { glossary: { ...identity, status: "error", errorCode: "network", failures: { tmdb: "invalid_key" } } }, {
      localized: true,
      glossaryResponse: { ok: !readFailed, queried: ["wikidata"], ...(bound ? { view: { workId: "local:work", title: "Harbor", entries: [] } } : {}) },
    });
    await panel.click(panel.field("glossary"));
    const quick = descendants(panel.root).find(node => hasClass(node, "glossary-quick"))!;
    const alert = descendants(quick).find(node => node.props.role === "alert")!;
    expect(textOf(alert)).toContain(readFailed ? englishCopy.glossaryLoadFailed : englishCopy.aiTmdbKeyRejected);
    const full = panel.byLabel(englishCopy.glossaryOpenFull);
    const settings = panel.byLabel(englishCopy.aiTmdbOpenSettings);
    const buttons = descendants(alert).filter(node => node.tagName === "button");
    expect(buttons).toEqual([full, settings]);
    await panel.click(settings);
    expect(panel.settings).toEqual(["ai"]);
  });

  it.each([
    { online: true, candidates: false, failed: false },
    { online: true, candidates: true, failed: false },
    { online: true, candidates: false, failed: true },
    { online: false, candidates: false, failed: false },
  ])("unbound quick view offers manual terms and work search %j", async ({ online, candidates, failed }) => {
    const panel = await mountPanel("std", { glossary: { ...identity, status: failed ? "error" : "unbound",
      ...(failed ? { errorCode: "network" as const } : {}),
      ...(candidates ? { candidates: [{ title: "Harbor", qid: "Q45" }], candidateCount: 1 } : {}) } }, {
      localized: true, online, glossaryResponse: { ok: !failed },
    });
    await panel.click(panel.field("glossary"));
    const quick = descendants(panel.root).find(node => hasClass(node, "glossary-quick"))!;
    const actions = descendants(quick).find(node => hasClass(node, "glossary-quick-actions"))!;
    const buttons = descendants(actions).filter(node => node.tagName === "button");
    expect(buttons.map(textOf)).toEqual([englishCopy.glossaryAddEntryTitle, englishCopy.glossarySearchWork]);
    await panel.click(buttons[0]);
    expect(panel.actions).toEqual([{ type: "openGlossary", intent: "add" }]);
    await panel.click(buttons[1]);
    expect(panel.actions).toEqual([{ type: "openGlossary", intent: "add" }, { type: "openGlossary", intent: "select" }]);
  });

  it("keeps master-off playback quiet without inventing a glossary status", async () => {
    const panel = await mountPanel("compact");
    expect(descendants(panel.root).some(node => node.props["data-fid"] === "glossary")).toBe(false);
  });

  it.each(["bar", "tiny"] as const)("%s opens the full drawer directly without mounting an inline editor", async (density) => {
    const panel = await mountPanel(density, { glossary: { ...identity, status: "bound", activeTitle: "Harbor" } });
    await panel.click(panel.field("glossary"));
    expect(panel.actions).toEqual([{ type: "openGlossary", intent: "view" }]);
    expect(descendants(panel.root).some((node) => node.props.id === "bilayer-glossary-editor")).toBe(false);
    expect(descendants(panel.root).some((node) => node.tagName === "input")).toBe(false);
  });
});

it.each(["std", "compact", "min", "bar", "tiny"] as const)("%s 没有更多、维护或返回入口，头部齿轮仍打开设置", async (density) => {
  const panel = await mountPanel(density);
  const labels = textOf(panel.root);
  for (const label of ["More", "Maintenance", "Retranslate", "ClearCache", "Diagnostics", "playerMenuBack"]) {
    expect(labels).not.toContain(label);
  }
  await panel.click(panel.byAria("playerMenuSettings"));
  expect(panel.settings).toEqual(["subtitles"]);
});

it.each(["std", "compact", "min", "bar", "tiny"] as const)("%s 嵌入面板保留双轨与显示操作，隐藏设置和引导", async (density) => {
  const panel = await mountPanel(density, {
    nativeOnly: true, ai: false, targetVisible: false, secondValue: "native",
    second: panelModel().second.filter(item => ["off", "native", "track:en"].includes(item.value)),
  });
  const nodes = descendants(panel.root);
  expect(nodes.some(node => node.props["data-guide"])).toBe(false);
  expect(nodes.map(node => node.props["data-fid"]).filter(Boolean)).toEqual([
    "first", "second", "translation", "visibility", "swap", "timing-decrease", "timing-reset", "timing-increase",
  ]);
  await panel.change("second", "track:en");
  await panel.click(panel.field("translation"));
  await panel.click(panel.field("timing-increase"));
  expect(panel.actions).toEqual([
    { type: "secondSubtitle", value: { kind: "track", trackKey: "en" } },
    { type: "translationOnly", value: true },
    { type: "timingOffset", value: 350 },
  ]);
});

describe("引导目标行", () => {
  it("显示开关在时间轴之前，第三步优先落在显示行", async () => {
    const panel = await mountPanel("std");
    const nodes = descendants(panel.root);
    const visibility = nodes.findIndex((node) => node.props["data-guide"] === "visibility");
    const timing = nodes.findIndex((node) => node.props["data-guide"] === "timing");
    expect(visibility).toBeGreaterThanOrEqual(0);
    expect(timing).toBeGreaterThan(visibility);
  });

  it("Netflix 没有显示行时第三步落在时间轴", async () => {
    const panel = await mountPanel("std", { showVisibility: false });
    const nodes = descendants(panel.root);
    expect(nodes.find((node) => node.props["data-guide"] === "visibility")).toBeUndefined();
    expect(nodes.find((node) => node.props["data-guide"] === "timing")).toBeDefined();
  });
});

describe("三档尺寸", () => {
  it("标准 320/40、紧凑 240/32、最小 240/32；最小只有两行字幕与头部齿轮", async () => {
    expect(declarations(controlsCss, "[data-bl2-root]")["--bl2-ref-video-panel-width"]).toBe("320px");
    expect(declarations(controlsCss, "[data-bl2-root]")["--bl2-ref-video-panel-compact"]).toBe("240px");
    expect(declarations(controlsCss, ".bl2-video-panel").width).toBe("var(--bl2-ref-video-panel)");
    expect(declarations(controlsCss, ".bl2-video-panel.is-compact").width).toBe("var(--bl2-ref-video-panel-compact)");
    expect(rowHeight("std")).toBe(40);
    expect(rowHeight("compact")).toBe(32);
    expect(rowHeight("min")).toBe(32);

    const standard = await mountPanel("std");
    const compact = await mountPanel("compact");
    const min = await mountPanel("min");
    expect(standard.rows().map((row) => row.props["data-fid"] ?? textOf(row).slice(0, 12))).toHaveLength(9);
    expect(compact.rows()).toHaveLength(9);
    expect(min.rows()).toHaveLength(2);
    const [firstRow, secondRow] = min.rows().map(textOf);
    expect(firstRow).toContain("playerMenuFirst");
    expect(firstRow).not.toContain("playerMenuSecond");
    expect(secondRow).toContain("playerMenuSecond");
    expect(textOf(min.root)).not.toContain("playerMenuTiming");
    expect(min.height()).toBe(106);
    expect(compact.height() - min.height()).toBe(9 * 32 - 2 * 32);
  });

  it.each(["bar", "tiny"] as const)("%s 只保留标题栏的单个设置入口", async (density) => {
    const panel = await mountPanel(density);
    expect(descendants(panel.root).filter((node) => node.props["aria-label"] === "playerMenuSettings")).toHaveLength(1);
  });

  it("min 保留错误、警告和带动作的消息", async () => {
    let fails = true;
    const error = await mountPanel("min", {}, {
      onAction: () => {
        if (!fails) return true;
        fails = false;
        return false;
      },
    });
    await error.change("second", "auto");
    expect(error.messageNode()?.props.role).toBe("alert");
    expect(textOf(error.messageNode()!)).toContain("playerMenuActionFailed");
    expect(textOf(error.messageNode()!)).toContain("playerMenuTryAgain");
    await error.click(error.field("notice-action"));
    expect(error.actions).toEqual([
      { type: "secondSubtitle", value: { kind: "auto" } },
      { type: "secondSubtitle", value: { kind: "auto" } },
    ]);
    expect(error.messageNode()).toBeUndefined();

    const warning = await mountPanel("min", {
      notice: {
        text: "playerMenuNoticeProviderMissing",
        action: { type: "connectProvider" },
        actionLabel: "commonConnect",
        tone: "warning",
      },
    });
    expect(textOf(warning.messageNode()!)).toContain("playerMenuNoticeProviderMissing");
    expect(textOf(warning.messageNode()!)).toContain("commonConnect");
    await warning.click(warning.field("notice-action"));
    expect(warning.actions).toEqual([{ type: "connectProvider" }]);
  });

  it("紧凑消息允许换行并最多显示两行，且样式归口到 player-soft.css 进入 closed ShadowRoot", () => {
    const panelCss = readFileSync(new URL("../styles/player-soft.css", import.meta.url), "utf8");
    expect(panelCss).toMatch(/\.bl2-video-panel\.is-compact \.bl2-quick-message\s*\{\s*white-space:\s*normal;/);
    expect(panelCss).toMatch(/\.bl2-video-panel\.is-compact \.bl2-quick-message > span\s*\{[^}]*-webkit-line-clamp:\s*2;/);
    const panelSource = readFileSync(new URL("./Panel.vue", import.meta.url), "utf8");
    expect(panelSource).not.toContain("<style scoped>");
  });

  it("控制栏上方高度按真实面板高度分档", async () => {
    const heights: Record<Density, number> = {
      std: panelShellHeight("std") + 8 * rowHeight("std"),
      compact: panelShellHeight("compact") + 8 * rowHeight("compact"),
      min: panelShellHeight("compact") + 2 * rowHeight("compact"),
      bar: 64,
      tiny: 32,
    };
    const limits = (clear: number) => ({ clear, inside: 600, playerHeight: 480 });
    expect(await pickDensity((d) => heights[d], limits(heights.std))).toBe("std");
    expect(await pickDensity((d) => heights[d], limits(heights.std - 1))).toBe("compact");
    expect(await pickDensity((d) => heights[d], limits(heights.min))).toBe("min");
    expect(await pickDensity((d) => heights[d], limits(heights.min - 1))).toBe("bar");
  });
});

describe("单页字幕选择", () => {
  it("第一与第二字幕在主面板内联选择，并保留当前精确轨道键", async () => {
    const panel = await mountPanel("std");
    expect(panel.fieldset()).toBeDefined();
    const first = panel.field("first");
    const second = panel.field("second");
    expect(first.tagName).toBe("select");
    expect(second.tagName).toBe("select");
    expect(first.props.value).toBe("ko-asr");
    expect(second.props.value).toBe("ai");
    expect(descendants(second).filter((node) => node.tagName === "option").map(textOf)).toEqual([
      "Off", "Auto · English", "Native only · English", "AI translation", "English · human",
    ]);
    expect(descendants(panel.root).some((node) => node.props["data-fid"] === "second-summary")).toBe(false);
    await panel.change("first", "en");
    await panel.change("second", "track:en");
    expect(panel.actions).toEqual([
      { type: "firstSubtitle", trackKey: "en" },
      { type: "secondSubtitle", value: { kind: "track", trackKey: "en" } },
    ]);
  });

  it("shows the common target for Auto and keeps AI-specific controls separate", async () => {
    const withoutAi = await mountPanel("std", { ai: false, targetVisible: true });
    expect(withoutAi.field("target").props.value).toBe("zh-Hans");
    expect(descendants(withoutAi.root).some((node) => node.props["data-fid"] === "source")).toBe(false);
    expect(descendants(withoutAi.root).some((node) => node.props["data-fid"] === "translation")).toBe(false);
    const panel = await mountPanel("std");
    await panel.change("target", "ja");
    await panel.change("source", "en");
    await panel.click(panel.field("translation"));
    expect(panel.actions).toEqual([
      { type: "targetLanguage", language: "ja" },
      { type: "aiSource", value: { kind: "track", trackKey: "en" } },
      { type: "translationOnly", value: true },
    ]);
  });

  it("keeps AI as the selected action when service connection is offered separately", async () => {
    const panel = await mountPanel("std", { connectService: true });
    await panel.change("second", "ai");
    await panel.click(panel.field("connect"));
    expect(panel.actions).toEqual([
      { type: "secondSubtitle", value: { kind: "ai" } },
      { type: "connectProvider" },
    ]);
  });

  it("显示开关、上下互换与时间偏移以 ±100ms 步进并可归零", async () => {
    const panel = await mountPanel("std");
    await panel.click(panel.field("visibility"));
    await panel.click(panel.field("swap"));
    expect(textOf(panel.messageNode()!)).toContain("playerMenuSwapped");
    await panel.click(panel.byAria("playerMenuDecrease"));
    await panel.click(panel.byAria("playerMenuIncrease"));
    await panel.click(panel.byAria("playerMenuResetTiming"));
    expect(panel.actions).toEqual([
      { type: "visibility", value: false },
      { type: "swap" },
      { type: "timingOffset", value: 150 },
      { type: "timingOffset", value: 350 },
      { type: "timingOffset", value: 0 },
    ]);
    const output = descendants(panel.root).find((node) => node.tagName === "output")!;
    expect(textOf(output)).toBe("0.3s");
  });

  it("长值只在视觉上截断，选择行保留完整文本", async () => {
    expect(declarations(playerCss, ".bl2-quick-row")).toMatchObject({
      "grid-template-columns": "minmax(0, 1fr) auto",
    });
    expect(declarations(playerCss, ".bl2-video-panel.is-compact .bl2-quick-label")).toMatchObject({
      overflow: "hidden",
      "text-overflow": "ellipsis",
    });
    expect(declarations(playerCss, ".bl2-video-panel.is-compact .bl2-quick-value select")).toMatchObject({
      "max-width": "150px",
    });
    expect(declarations(playerCss, ".bl2-quick-value select")).toMatchObject({
      "max-width": "200px",
      "text-overflow": "ellipsis",
    });
    expect(declarations(playerCss, ".bl2-quick-value select").appearance).toBe("none");
  });

  it("面板表面不透明，字幕不会透过面板", () => {
    expect(declarations(playerCss, ".bl2-video-panel").background).toBe("var(--bl2-ref-night-surface)");
    const theme = readFileSync(new URL("../styles/soft-theme.css", import.meta.url), "utf8");
    expect(/--bl2-ref-night-surface:\s*(#[0-9a-fA-F]{6});/.exec(theme)?.[1]).toBe("#111720");
  });
});

describe("状态", () => {
  it.each([
    ["noVideo", "playerMenuNoticeNoVideo", null],
    ["reading", "playerMenuNoticeReading", null],
    ["unread", "playerMenuNoticeUnread", "reload"],
    ["noTracks", "playerMenuNoticeNoTracks", "reload"],
  ] as const)("%s 只渲染头部与消息，并提供唯一恢复动作", async (readiness, text, action) => {
    const panel = await mountPanel("std", {
      blocking: true,
      notice: { text, action: action ? { type: action } : null, actionLabel: action ? "playerMenuReadAgain" : "", tone: "muted" },
    });
    expect(panel.fieldset()).toBeUndefined();
    expect(panel.rows()).toHaveLength(0);
    expect(textOf(panel.messageNode()!)).toContain(text);
    if (action) {
      const retry = panel.byLabel("playerMenuReadAgain");
      await panel.click(retry);
      expect(panel.actions).toEqual([{ type: action }]);
    } else {
      expect(descendants(panel.messageNode()!).some((node) => node.tagName === "button")).toBe(false);
    }
  });

  it("pending 锁定整块，包括头部齿轮", async () => {
    const panel = await mountPanel("std", {}, { pending: true });
    expect(panel.fieldset()!.props.disabled).toBe(true);
    const gear = panel.byAria("playerMenuSettings");
    expect(gear.props.disabled).toBe(true);
    await panel.click(gear);
    expect(panel.settings).toEqual([]);
  });

  it("动作失败保留行与唯一重试入口，重试重放最后一个动作", async () => {
    let fails = true;
    const panel = await mountPanel("std", {}, {
      onAction: () => {
        if (!fails) return true;
        fails = false;
        return false;
      },
    });
    await panel.change("second", "auto");
    expect(panel.failed.value).toBe(true);
    expect(panel.rows()).toHaveLength(9);
    const message = panel.messageNode()!;
    expect(textOf(message)).toContain("playerMenuActionFailed");
    expect(hasClass(message, "is-error")).toBe(true);
    expect(message.props.role).toBe("alert");
    await panel.click(panel.byLabel("playerMenuTryAgain"));
    expect(panel.actions).toEqual([
      { type: "secondSubtitle", value: { kind: "auto" } },
      { type: "secondSubtitle", value: { kind: "auto" } },
    ]);
    expect(panel.failed.value).toBe(false);
    expect(panel.messageNode()).toBeUndefined();
  });

  it("无 AI 服务仍可选 AI，选项标注需连接服务，并给出连接动作", async () => {
    const panel = await mountPanel("std", {
      second: [
        { value: "off", label: "Off", action: { type: "secondSubtitle", value: { kind: "off" } } },
        { value: "auto", label: "Auto · English", action: { type: "secondSubtitle", value: { kind: "auto" } } },
        { value: "ai", label: "AI translation", badge: "playerMenuNeedsService", action: { type: "connectProvider" } },
      ],
      secondValue: "off",
      ai: false,
      notice: {
        text: "playerMenuNoticeProviderMissing",
        action: { type: "connectProvider" },
        actionLabel: "commonConnect",
        tone: "warning",
      },
    });
    const ai = descendants(panel.field("second")).find((node) => node.tagName === "option" && textOf(node).includes("AI translation"))!;
    expect(textOf(ai)).toContain("playerMenuNeedsService");
    expect(ai.props.disabled).toBeFalsy();
    expect(hasClass(panel.messageNode()!, "is-warning")).toBe(true);
    await panel.click(panel.byLabel("commonConnect"));
    expect(panel.actions).toEqual([{ type: "connectProvider" }]);
  });

  it("非文字源禁用 AI 并说明原因", async () => {
    const panel = await mountPanel("std", {
      second: [
        { value: "off", label: "Off", action: { type: "secondSubtitle", value: { kind: "off" } } },
        {
          value: "ai",
          label: "AI translation",
          badge: "playerMenuNotTextShort",
          disabled: true,
          action: { type: "secondSubtitle", value: { kind: "ai" } },
        },
      ],
      secondValue: "off",
      ai: false,
      notice: { text: "playerMenuNoticeSourceNotText", action: null, actionLabel: "", tone: "muted" },
    });
    const ai = descendants(panel.field("second")).find((node) => node.tagName === "option" && textOf(node).includes("AI translation"))!;
    expect(ai.props.disabled).toBe(true);
    expect(textOf(ai)).toContain("playerMenuNotTextShort");
    expect(textOf(panel.messageNode()!)).toContain("playerMenuNoticeSourceNotText");
  });
});

describe("第二字幕缺失提示", () => {
  it.each([
    ["native", "No Spanish native subtitles are available for this video."],
    ["track", "The selected subtitle track is no longer available."],
  ] as const)("%s 缺失仍显示一条具体状态提示", async (kind, expected) => {
    const settings = createDefaultSettings("es");
    settings.secondSubtitle = { kind: "native" };
    const session = createPlaybackSession({ mediaId: "netflix:42", contextKey: "netflix:42" }, settings);
    session.nativeSelection = { ...session.nativeSelection, state: "selected", trackKey: "ja" };
    session.secondOverride = kind === "track" ? { kind: "track", trackKey: "gone" } : null;
    const state: PlayerMenuState = {
      settings,
      session,
      tracks: [{ key: "ja", language: "ja", label: "Japanese", origin: "human", type: "human", format: "text" }],
      nativeSelection: session.nativeSelection,
      resolved: {
        first: { source: { kind: "track", key: "ja", language: "ja" }, status: "ready", reason: null },
        second: { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" },
        secondChoice: session.secondOverride ?? settings.secondSubtitle,
        aiSourceTrackKey: "ja",
        aiSourceFallsBackToFirst: false,
      },
      subtitleAvailability: "available",
      providerReadiness: { configured: true },
      siteId: "netflix",
      nativeMenuStatus: "mounted",
      readiness: "secondMissing",
    };
    const translator = createTranslator();
    translator.instance.addResourceBundle("en", "translation", englishCopy, true, true);
    await translator.instance.changeLanguage("en");
    const panel = await mountPanel("std", buildPanelModel(state, translator.t));
    expect(textOf(panel.messageNode()!)).toBe(expected);
    expect(panel.messageNode()?.props.role).toBe("status");
    expect(descendants(panel.root).filter((node) => node.nodeType === 1 && hasClass(node, "bl2-quick-message"))).toHaveLength(1);
    expect(descendants(panel.root).filter((node) => node.props.role === "alert")).toHaveLength(0);
    expect(panel.field("second").props.value).toBe(kind === "native" ? "native" : "track:gone");
  });

  it("在 AI 服务阻断时展示重试入口并派发 retryProvider，未阻断时隐藏", async () => {
    const healthy = await mountPanel("std", { providerBlocked: false });
    expect(descendants(healthy.root).some((node) => node.props["data-fid"] === "retry-provider")).toBe(false);

    const blocked = await mountPanel("std", { providerBlocked: true });
    const retryButton = descendants(blocked.root).find((node) => node.props["data-fid"] === "retry-provider");
    expect(retryButton).toBeDefined();
    await blocked.click(retryButton!);
    expect(blocked.actions).toEqual([{ type: "retryProvider" }]);
  });
});
