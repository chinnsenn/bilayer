import { createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { describe, expect, it } from "vitest";
import * as detailView from "./detailView";
import * as reasons from "./reasons";
import * as glossaryDiagnostics from "./glossaryDiagnostics";
import type { DiagnosticRecord } from "./reasons";
import en from "../../../../extension/locales/en.json";

class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  constructor(public tag: string) { Vue.markRaw(this); }
}
const renderer = createHostRenderer(Host);

const MESSAGES: Record<string, string> = {
  diagnosticsOpenRecord: "Open record",
  diagnosticsBadgeRequest: "Request failed",
  diagnosticsBadgeAccepted: "Accepted",
  diagnosticsTaskTranslation: "Translation",
  diagnosticsAttemptFirst: "First request",
  diagnosticsReason_timeout: "The request timed out.",
  glossaryMismatch: en.glossaryMismatch,
};
const t = (key: string, options?: { defaultValue?: string; p1?: string | number }) => {
  const value = MESSAGES[key] ?? options?.defaultValue ?? key;
  return options?.p1 === undefined ? value : value.replaceAll("{{p1}}", String(options.p1));
};

function textOf(node: Host): string {
  return node.text + node.children.map(textOf).join("");
}

function mount(records: DiagnosticRecord[]) {
  const filename = new URL("./DiagnosticsList.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "en" } }) };
    if (id === "./detailView") return detailView;
    if (id === "./reasons") return reasons;
    if (id === "./glossaryDiagnostics") return glossaryDiagnostics;
    if (id.endsWith("BlTag.vue")) return { __esModule: true, default: Vue.defineComponent({
      setup(_, { slots }) { return () => Vue.h("span", slots.default?.()); },
    }) };
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  const app = renderer.createApp(output.exports.default, { records });
  const root = new Host("root");
  app.mount(root);
  const rows = () => {
    const walk = (node: Host): Host[] => node.children.flatMap((child) => [child, ...walk(child)]);
    return walk(root).filter((node) => node.tag === "button" && typeof node.props["data-diagnostic-id"] === "string");
  };
  return { rows, dispose: () => app.unmount() };
}

const failedRecord = (id: number, provider: string): DiagnosticRecord => ({
  id, providerName: provider, task: "translation", model: "gpt-4o", at: 1_760_000_000_000,
  state: "abnormal", failure: { reason: "timeout" },
});

describe("行按钮的可访问名", () => {
  it("renders metadata-only warning counts in visible and accessible row names without exposing raw glossary names", () => {
    const view = mount([
      { id: 21, task: "translation", state: "normal", acceptedCount: 2, glossaryMismatchCount: 2, glossaryMismatchCueIds: ["17"], response: null },
      { id: 22, task: "translation", state: "normal", acceptedCount: 2, glossaryMismatchCount: 0, response: null },
      { id: 23, task: "translation", state: "normal", acceptedCount: 2, glossaryMismatchCount: 1,
        response: { block: { glossaryMismatches: [{ id: "17", entityId: "Q17", source: "PRIVATE_SOURCE", target: "PRIVATE_TARGET" }] } } },
    ]);
    try {
      const [metadata, quiet, raw] = view.rows();
      expect(textOf(metadata!)).toContain("Glossary mismatches: 2");
      expect(metadata!.props["aria-label"]).toContain("Glossary mismatches: 2");
      expect(textOf(quiet!)).not.toContain("Glossary mismatches");
      expect(quiet!.props["aria-label"]).not.toContain("Glossary mismatches");
      expect(textOf(raw!)).toContain("Glossary mismatches: 1");
      expect(raw!.props["aria-label"]).toContain("Glossary mismatches: 1");
      for (const row of view.rows()) {
        expect(textOf(row)).not.toContain("PRIVATE_");
        expect(String(row.props["aria-label"])).not.toContain("PRIVATE_");
        expect(row.props.type).toBe("button");
      }
    } finally { view.dispose(); }
  });

  it("同结果不同服务的记录名称不同，且都含服务、结果与编号", () => {
    const view = mount([failedRecord(12, "OpenAI"), failedRecord(13, "DeepSeek")]);
    try {
      const [left, right] = view.rows();
      expect(view.rows()).toHaveLength(2);
      expect(left?.props["aria-label"]).toBe("Open record: Request failed · OpenAI · Translation · gpt-4o · #12");
      expect(right?.props["aria-label"]).toBe("Open record: Request failed · DeepSeek · Translation · gpt-4o · #13");
      expect(left?.props["aria-label"]).not.toBe(right?.props["aria-label"]);
    } finally { view.dispose(); }
  });

  it("即使结果、服务与编号相同，模型不同也不会同名", () => {
    const view = mount([
      { ...failedRecord(12, "OpenAI"), model: "gpt-4o" },
      { ...failedRecord(12, "OpenAI"), model: "gpt-4o-mini" },
    ]);
    try {
      const [left, right] = view.rows();
      expect(left?.props["aria-label"]).not.toBe(right?.props["aria-label"]);
    } finally { view.dispose(); }
  });

  it("keeps every record in the native button Tab order and formats known site names", () => {
    const view = mount([
      { ...failedRecord(12, "OpenAI"), siteId: "youtube" },
      { ...failedRecord(13, "DeepSeek"), siteId: "netflix" },
      { ...failedRecord(14, "Local"), siteId: "bilibili" },
    ]);
    try {
      const rows = view.rows();
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.props.type === "button")).toBe(true);
      expect(rows.every((row) => row.props.tabindex === undefined)).toBe(true);
      const visible = rows.map(textOf).join(" ");
      expect(visible).toContain("YouTube");
      expect(visible).toContain("Netflix");
      expect(visible).toContain("Bilibili");
    } finally { view.dispose(); }
  });
});
