import { Host, createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as glossaryDiagnostics from "./glossaryDiagnostics";
import en from "../../../../extension/locales/en.json";
import zhCn from "../../../../extension/locales/zh_CN.json";
import * as realDetailView from "./detailView";
import * as realPayload from "./payload";
import * as realReasons from "./reasons";
import * as realTriage from "./triage";
import * as subtitlePreview from "./subtitlePreview";
import { localeBcp47 } from "../../../../extension/src/localeRegistry";

const renderer = createHostRenderer(Host);
const navigationRuntime = {
  getSettingsSource: vi.fn(async (): Promise<{ ok: boolean; source?: { tabId: number; siteId: string; contextKey: string } }> => ({ ok: true })),
  getTabState: vi.fn(async (_tabId: number): Promise<Record<string, unknown> | null> => null),
  openGlossaryDrawer: vi.fn(async (_target: unknown) => ({ ok: true })),
};
beforeEach(() => {
  vi.clearAllMocks();
  navigationRuntime.getSettingsSource.mockResolvedValue({ ok: true });
  navigationRuntime.getTabState.mockResolvedValue(null);
  navigationRuntime.openGlossaryDrawer.mockResolvedValue({ ok: true });
});
const playbackSource = { tabId: 7, siteId: "youtube", contextKey: "youtube:abcdefghijk" };
const playbackState = { mediaId: "youtube:abcdefghijk", contextKey: playbackSource.contextKey,
  glossary: { mediaId: "youtube:abcdefghijk", contextKey: playbackSource.contextKey, workId: "wikidata:Q123",
    sourceLanguage: "es", targetLanguage: "ko", title: "Synthetic work" } };
async function settleNavigation(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Vue.nextTick();
}
const detailView = {
  attemptRows: () => [{ id: 13, state: "abnormal", providerName: "Service" }],
  copyCurrent: vi.fn(async () => true),
  formatRecordTime: () => "2026-12-15",
  knownContext: () => [],
  orderedRows: (rows: unknown[]) => rows,
  providerCallRows: () => [],
  providerText: (record: { providerName?: string }) => record.providerName ?? "Service",
  recordFailureTrace: () => undefined,
  relatedAttemptLabel: (row: { id: number }) => `Related request #${row.id}`,
  sourceContext: (record: { siteId?: string; mediaId?: string }) => record.siteId === "youtube" ? [
    { key: "siteId", labelKey: "diagnosticsSite", value: "YouTube" },
    { key: "mediaId", labelKey: "diagnosticsVideo", value: record.mediaId?.replace(/^youtube:/u, "") },
  ] : [],
  taskText: () => "",
  subtitleRows: () => [],
};
const reasons = {
  describeFailure: () => "",
  recordBadge: () => "request",
  recordBadgeLabel: () => "Request failed",
};
const triage = {
  classificationLabelKey: () => null,
  classificationTone: () => "neutral",
  remediationAction: () => null,
  stageTimeline: () => [],
};
const payload = {
  recordPayloadText: (record: { request?: { body?: string }; response?: { body?: string } }, area: "request" | "response") => record[area]?.body ?? "",
  resolvePayload: (text: string) => ({ failed: false, parsed: null, text }),
};
const stub = (tag: string) => Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h(tag, attrs, slots.default?.() ?? []); },
});
const buttonStub = stub("button");
const enMessages = en as Record<string, string>;
const zhMessages = zhCn as Record<string, string>;
const t = (key: string, options?: Record<string, unknown>) => {
  const pluralKey = typeof options?.count === "number" ? `${key}_${options.count === 1 ? "one" : "other"}` : undefined;
  const fallback = (pluralKey && (enMessages[pluralKey] ?? zhMessages[pluralKey]))
    ?? enMessages[key]
    ?? zhMessages[key]
    ?? (typeof options?.defaultValue === "string" ? options.defaultValue : key);
  return Object.entries(options ?? {}).reduce((result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)), fallback);
};
const require = createRequire(import.meta.url);
function buildDetail(realProjections = false): Vue.Component {
  const filename = fileURLToPath(new URL("./DiagnosticDetail.vue", import.meta.url));
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "en" } }) };
    if (id === "./detailView") return realProjections ? realDetailView : detailView;
    if (id === "./payload") return realProjections ? realPayload : payload;
    if (id === "./reasons") return realProjections ? realReasons : reasons;
    if (id === "./triage") return realProjections ? realTriage : triage;
    if (id === "./glossaryDiagnostics") return glossaryDiagnostics;
    if (id === "../../../../extension/src/localeRegistry") return { localeBcp47 };
    if (id === "../../lib/runtime") return navigationRuntime;
    if (id === "./subtitlePreview") return realProjections ? subtitlePreview : { buildSubtitleCards: () => [] };
    if (id === "./RubyText.vue") return { __esModule: true, default: stub("span") };
    if (id === "./JsonTree.vue" || id === "../FailureLog.vue") return { __esModule: true, default: stub("div") };
    if (id === "../services/diagnostics") return { describeFailureGuidance: () => null };
    if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
    if (id === "@/components/soft/BlSegmented.vue") return { __esModule: true, default: stub("div") };
    if (id === "@/components/soft/BlTag.vue") return { __esModule: true, default: stub("span") };
    return require(id);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}
function findAll(node: Host, predicate: (candidate: Host) => boolean, out: Host[] = []): Host[] {
  if (predicate(node)) out.push(node);
  node.children.forEach((child) => findAll(child, predicate, out));
  return out;
}
function textOf(node: Host): string { return node.text + node.children.map(textOf).join(""); }

describe("DiagnosticDetail glossary warnings", () => {
  const record = {
    id: 21, task: "translation", state: "normal", acceptedCount: 2, expectedCount: 2,
    mediaId: "youtube:abcdefghijk", sourceLanguage: "es", targetLanguage: "ko",
    glossaryMismatchCount: 2, glossaryMismatchCueIds: ["17"],
    response: { block: {
      input: { sourceLanguage: "es", targetLanguage: "ko", items: [{ id: "17", text: "First line" }, { id: "42", text: "Second line" }] },
      accepted: [{ id: "17", text: "First result" }, { id: "42", text: "Second result" }],
      glossaryMismatches: [
        { id: "17", entityId: "Q17", source: "PRIVATE_SOURCE_A", target: "PRIVATE_TARGET_A" },
        { id: "17", entityId: "Q18", source: "PRIVATE_SOURCE_B", target: "PRIVATE_TARGET_B" },
      ],
    } },
  };

  it.each([
    { cueId: "17", notice: "Glossary mismatches: 2" },
    { cueId: "42", notice: "Other cues in this block have glossary mismatches." },
  ])("distinguishes selected cue $cueId from other cues in the same accepted block", ({ cueId, notice }) => {
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(true), { record, highlightCueId: cueId, captureKnown: true, captureEnabled: true });
    app.mount(root);
    try {
      expect(textOf(root)).toContain("Glossary mismatches: 2");
      const cueNotice = findAll(root, node => Object.hasOwn(node.props, "data-glossary-cue-notice"))[0]!;
      expect(textOf(cueNotice)).toBe(notice);
      const rows = findAll(root, node => node.props.role === "row" && String(node.props.class).includes("comparison-row"));
      expect(rows).toHaveLength(2);
      const warned = rows.find(row => textOf(row).includes("#17"))!;
      const other = rows.find(row => textOf(row).includes("#42"))!;
      expect(findAll(warned, node => Object.hasOwn(node.props, "data-glossary-cue-warning"))).toHaveLength(1);
      expect(findAll(other, node => Object.hasOwn(node.props, "data-glossary-cue-warning"))).toHaveLength(0);
      expect(warned.props["data-state"]).toBe("ok");
      expect(other.props["data-state"]).toBe("ok");
      expect(textOf(warned)).toContain("The source contains PRIVATE_SOURCE_A; the agreed name is PRIVATE_TARGET_A, but the translation did not use it.");
      expect(textOf(warned)).toContain("The source contains PRIVATE_SOURCE_B; the agreed name is PRIVATE_TARGET_B, but the translation did not use it.");
      expect(textOf(other)).not.toContain("PRIVATE_");
    } finally { app.unmount(); }
  });

  it.each([
    { mode: "metadata-only record", raw: false, captureKnown: true, captureEnabled: false },
    { mode: "disabled raw capture", raw: true, captureKnown: true, captureEnabled: false },
    { mode: "unknown raw preference", raw: true, captureKnown: false, captureEnabled: true },
  ])("keeps count and cue attribution without leaking names with $mode", async ({ raw, captureKnown, captureEnabled }) => {
    const Detail = buildDetail(true);
    const cueId = Vue.ref("17");
    const root = new Host("root");
    const app = renderer.createApp({ render: () => Vue.h(Detail, {
      record: { ...record, response: raw ? record.response : null }, highlightCueId: cueId.value, captureKnown, captureEnabled,
    }) });
    app.mount(root);
    try {
      expect(textOf(root)).toContain("Glossary mismatches: 2");
      expect(textOf(findAll(root, node => Object.hasOwn(node.props, "data-glossary-cue-notice"))[0]!)).toBe("This cue has a glossary mismatch.");
      expect(textOf(root)).not.toContain("PRIVATE_");
      expect(findAll(root, node => node.props.class === "glossary-mismatches")).toHaveLength(0);
      expect(findAll(root, node => Object.hasOwn(node.props, "data-open-glossary"))).toHaveLength(0);
      expect(navigationRuntime.getSettingsSource).not.toHaveBeenCalled();
      cueId.value = "42";
      await Vue.nextTick();
      expect(textOf(findAll(root, node => Object.hasOwn(node.props, "data-glossary-cue-notice"))[0]!)).toBe("Other cues in this block have glossary mismatches.");
      expect(textOf(root)).toContain("Glossary mismatches: 2");
      expect(textOf(root)).not.toContain("PRIVATE_");
    } finally { app.unmount(); }
  });

  it("offers an accessible glossary action for the exact current work, entry and languages", async () => {
    navigationRuntime.getSettingsSource.mockResolvedValue({ ok: true, source: playbackSource });
    navigationRuntime.getTabState.mockResolvedValue(playbackState);
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(true), { record, captureKnown: true, captureEnabled: true });
    app.mount(root);
    try {
      await settleNavigation();
      const buttons = findAll(root, node => node.tag === "button" && Object.hasOwn(node.props, "data-open-glossary"));
      expect(buttons).toHaveLength(2);
      expect(buttons[0]!.props["aria-label"]).toBe("Open glossary to edit PRIVATE_SOURCE_A → PRIVATE_TARGET_A");
      expect(textOf(buttons[0]!)).toBe("Open glossary");
      await (buttons[0]!.props.onClick as () => Promise<void>)();
      await Vue.nextTick();
      expect(navigationRuntime.openGlossaryDrawer).toHaveBeenCalledWith({
        mediaId: "youtube:abcdefghijk", contextKey: playbackSource.contextKey, sourceLanguage: "es", targetLanguage: "ko",
        workId: "wikidata:Q123", entityId: "Q17", title: "Synthetic work", intent: "edit",
      });
      const sent = navigationRuntime.openGlossaryDrawer.mock.calls[0]![0];
      expect(JSON.stringify(sent)).not.toContain("PRIVATE_");
    } finally { app.unmount(); }
  });

  it.each([
    { mode: "another video", state: { ...playbackState, mediaId: "youtube:zyxwvutsrqp" } },
    { mode: "another context", state: { ...playbackState, contextKey: "youtube:zyxwvutsrqp" } },
    { mode: "another language pair", state: { ...playbackState, glossary: { ...playbackState.glossary, targetLanguage: "ar" } } },
    { mode: "unresolved work", state: { ...playbackState, glossary: { ...playbackState.glossary, workId: "" } } },
  ])("does not link a raw mismatch to $mode", async ({ state }) => {
    navigationRuntime.getSettingsSource.mockResolvedValue({ ok: true, source: playbackSource });
    navigationRuntime.getTabState.mockResolvedValue(state);
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(true), { record, captureKnown: true, captureEnabled: true });
    app.mount(root);
    try {
      await settleNavigation();
      expect(textOf(root)).toContain("PRIVATE_SOURCE_A");
      expect(textOf(root)).toContain("Play the corresponding video with the same language pair");
      expect(findAll(root, node => Object.hasOwn(node.props, "data-open-glossary"))).toHaveLength(0);
      expect(navigationRuntime.openGlossaryDrawer).not.toHaveBeenCalled();
    } finally { app.unmount(); }
  });

  it('keeps the standalone Netflix ID when opening an entry from diagnostics', async () => {
    const source = { tabId: 7, siteId: 'netflix', contextKey: 'netflix:123' };
    const state = { mediaId: 'netflix:123', contextKey: source.contextKey,
      glossary: { ...playbackState.glossary, mediaId: 'netflix:123', contextKey: source.contextKey, netflixId: '123', netflixKind: 'standalone' } };
    navigationRuntime.getSettingsSource.mockResolvedValue({ ok: true, source });
    navigationRuntime.getTabState.mockResolvedValue(state);
    const root = new Host('root');
    const app = renderer.createApp(buildDetail(true), { record: { ...record, mediaId: 'netflix:123' }, captureKnown: true, captureEnabled: true });
    app.mount(root);
    try {
      await settleNavigation();
      const button = findAll(root, node => Object.hasOwn(node.props, 'data-open-glossary'))[0]!;
      await (button.props.onClick as () => Promise<void>)();
      expect(navigationRuntime.openGlossaryDrawer).toHaveBeenCalledWith(expect.objectContaining({ netflixId: '123', netflixKind: 'standalone', mediaId: 'netflix:123' }));
    } finally { app.unmount(); }
  });

  it("rechecks current playback on activation and reports a changed context without navigating", async () => {
    navigationRuntime.getSettingsSource.mockResolvedValue({ ok: true, source: playbackSource });
    navigationRuntime.getTabState.mockResolvedValueOnce(playbackState).mockResolvedValue({ ...playbackState, mediaId: "youtube:zyxwvutsrqp" });
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(true), { record, captureKnown: true, captureEnabled: true });
    app.mount(root);
    try {
      await settleNavigation();
      const button = findAll(root, node => Object.hasOwn(node.props, "data-open-glossary"))[0]!;
      await (button.props.onClick as () => Promise<void>)();
      await Vue.nextTick();
      expect(navigationRuntime.openGlossaryDrawer).not.toHaveBeenCalled();
      const alert = findAll(root, node => node.props.role === "alert")[0]!;
      expect(textOf(alert)).toContain("The playback context changed");
    } finally { app.unmount(); }
  });
});

describe("DiagnosticDetail related attempts", () => {
  it("renders related records as buttons and emits the selected record ID", async () => {
    const openRelated = vi.fn();
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(), {
      record: { id: 12, at: 1_000, state: "abnormal", providerName: "Service", task: "translation" },
      relatedAttempts: [{ id: 13, state: "abnormal", providerName: "Service" }],
      onOpenRelated: openRelated,
    });
    app.mount(root);
    try {
      const resultCard = findAll(root, (node) => node.tag === "section" && String(node.props.class).includes("detail-card"))[0];
      expect(resultCard, "detail-card").toBeDefined();
      expect(String(resultCard?.props.class)).toContain("bl2-card");
      expect(String(resultCard?.props.class)).not.toContain("bl2-well");
      const related = findAll(root, (node) => node.tag === "button" && node.props.class === "attempt-row")[0]!;
      expect(related.props.type).toBe("button");
      expect(textOf(related)).toContain("Related request #13");
      (related.props.onClick as () => void)();
      await Vue.nextTick();
      expect(openRelated).toHaveBeenCalledWith("13");
    } finally { app.unmount(); }
  });

  it("strips redundant site prefix from mediaId, shows sampled cue count, and drops duplicate missing-translation pill", () => {
    const origSubtitleRows = detailView.subtitleRows;
    detailView.subtitleRows = () => [
      { id: "1", state: "missing", card: { id: "1", source: [{ text: "Hello" }] } },
    ] as never;
    const root = new Host("root");
    const app = renderer.createApp(buildDetail(), {
      record: {
        id: 14, at: 1_000, durationMs: 1106, siteId: "youtube", mediaId: "youtube:abc123",
        expectedCount: 5, state: "abnormal", providerName: "Service", task: "translation",
      },
      relatedAttempts: [],
    });
    app.mount(root);
    try {
      const fullText = textOf(root);
      expect(fullText).toContain("YouTube · abc123");
      expect(fullText).toContain("Service · 1.11 s");
      expect(fullText).not.toContain("youtube:abc123");
      expect(fullText).toContain("1 / 5");
      const card = findAll(root, (node) => String(node.props.class).includes("detail-card"))[0]!;
      const diffId = findAll(card, (node) => node.props.class === "diff-id")[0]!;
      expect(textOf(diffId)).not.toContain("diagnosticsRowMissing");
    } finally {
      detailView.subtitleRows = origSubtitleRows;
      app.unmount();
    }
  });
});

describe("DiagnosticDetail raw payload and navigation", () => {
  it("keeps a metadata-only request unavailable after enabling capture", async () => {
    const Detail = buildDetail();
    const captureEnabled = Vue.ref(false);
    const enableCapture = vi.fn(() => { captureEnabled.value = true; });
    const root = new Host("root");
    const app = renderer.createApp({ render: () => Vue.h(Detail, {
      record: { id: 15, request: null, response: null },
      captureEnabled: captureEnabled.value,
      captureKnown: true,
      onEnableCapture: enableCapture,
    }) });
    app.mount(root);
    try {
      expect(textOf(root)).toContain(en.diagnosticsDetailRawUnavailable);
      expect(textOf(root)).toContain(en.diagnosticsDetailRawFuture);
      const enable = findAll(root, (node) => node.tag === "button" && textOf(node).includes(en.diagnosticsDetailEnableCapture))[0]!;
      (enable.props.onClick as () => void)();
      await Vue.nextTick();
      expect(enableCapture).toHaveBeenCalledOnce();
      expect(textOf(root)).toContain(en.diagnosticsDetailRawUnavailable);
      expect(textOf(root)).not.toContain(en.diagnosticsDetailExpandRaw);
    } finally { app.unmount(); }
  });

  it("reveals an existing response only with a known, enabled preference and an expanded payload", async () => {
    const Detail = buildDetail();
    const captureKnown = Vue.ref(false);
    const captureEnabled = Vue.ref(false);
    const root = new Host("root");
    const app = renderer.createApp({ render: () => Vue.h(Detail, {
      record: { id: 16, request: null, response: { body: "saved response" } },
      captureEnabled: captureEnabled.value,
      captureKnown: captureKnown.value,
    }) });
    app.mount(root);
    try {
      expect(textOf(root)).toContain(en.diagnosticsPreferenceUnknown);
      expect(textOf(root)).not.toContain(en.diagnosticsDetailEnableCapture);
      captureKnown.value = true;
      await Vue.nextTick();
      expect(textOf(root)).toContain(en.diagnosticsDetailRawRetained);
      expect(textOf(root)).not.toContain("saved response");
      captureEnabled.value = true;
      await Vue.nextTick();
      const toggle = findAll(root, (node) => node.tag === "button" && node.props["aria-expanded"] === false)[0]!;
      expect(textOf(root)).not.toContain("saved response");
      (toggle.props.onClick as () => void)();
      await Vue.nextTick();
      expect(toggle.props["aria-expanded"]).toBe(true);
      expect(textOf(root)).toContain("saved response");
      captureEnabled.value = false;
      await Vue.nextTick();
      expect(textOf(root)).not.toContain("saved response");
    } finally { app.unmount(); }
  });

  it.each([
    { fromHistory: true, label: en.diagnosticsBackToAdvanced },
    { fromHistory: false, label: en.diagnosticsBackToList },
  ])("returns to $label and keeps the focus targets", ({ fromHistory, label }) => {
    const root = new Host("root");
    const back = vi.fn();
    const app = renderer.createApp(buildDetail(), { record: { id: 17 }, fromHistory, onBack: back });
    app.mount(root);
    try {
      const button = findAll(root, (node) => Object.hasOwn(node.props, "data-diagnostic-back"))[0]!;
      expect(textOf(button)).toContain(label);
      expect(findAll(root, (node) => node.tag === "h2" && Object.hasOwn(node.props, "data-diagnostic-detail-heading"))).toHaveLength(1);
      (button.props.onClick as () => void)();
      expect(back).toHaveBeenCalledOnce();
    } finally { app.unmount(); }
  });
});
