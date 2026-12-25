/**
 * [INPUT]: Real diagnostic and glossary projections, failure trace, persisted stores and repository IDB fixture.
 * [OUTPUT]: D150/D152/D153/D168/D172/D173 deterministic diagnostic and replacement-ledger properties.
 * [POS]: History E diagnostics boundary; payloads remain outside public summaries.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { test } from "vitest";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { rawTrace, responseShape, modelText } from "../../extension/src/background/failure_trace";
import * as detailView from "../../ui/src/settings/usage/detailView";
import * as reasons from "../../ui/src/settings/usage/reasons";
import * as glossaryDiagnostics from "../../ui/src/settings/usage/glossaryDiagnostics";
import { resolvePayload } from "../../ui/src/settings/usage/payload";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { compileComponent, mount, deliver, pass, textOf } from "./history-e-ui-host.mjs";

const { recordAccessibleName, recordFailureTrace, attemptRows, sourceContext } = detailView;
const { failureInfo } = reasons;
const plain = value => JSON.parse(JSON.stringify(value));
const t = (key, args = {}) => String(args.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name] ?? ""));
function compileDiagnosticsList(translate) {
  return compileComponent(new URL("../../ui/src/settings/usage/DiagnosticsList.vue", import.meta.url), {
    "i18next-vue": { useTranslation: () => ({ t: translate, i18next: { language: "en" } }) },
    "@/components/soft/BlTag.vue": { default: pass }, "./detailView": detailView, "./reasons": reasons,
    "./glossaryDiagnostics": glossaryDiagnostics,
  });
}
const graph = await prepareModuleGraph({ modules: {
  diagnostics: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
  usage: new URL("../../extension/src/background/daily_usage_store.ts", import.meta.url),
} });

test("D150 64106480 642ffcb1 a22b3145 raw excerpts retain both ends and distinguish actual response shape", () => {
  for (const length of [0, 1, 2999, 3000, 3001, 5999, 6000, 6001, 18000]) {
    const body = "H" + "中".repeat(length) + "TAIL";
    const trace = rawTrace(` \r\n${body}\r\n `);
    assert.equal(trace.detailTotal, body.length);
    assert.ok(trace.detail.startsWith("H"));
    assert.ok(trace.detail.endsWith("TAIL"));
    assert.ok(trace.detail.length <= 6005);
    if (body.length <= 6000) assert.equal(trace.detail, body);
    else {
      assert.equal(trace.detail.slice(0, 3000), body.slice(0, 3000));
      assert.equal(trace.detail.slice(-3000), body.slice(-3000));
      assert.ok(!trace.detail.includes(body), "a long response must be bounded rather than silently retained");
    }
  }
  for (let count = 1; count <= 4; count++) {
    const wire = Array.from({ length: count }, () => 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta"}\n\n').join("");
    assert.deepEqual(responseShape(wire, "text/event-stream", true, false).events,
      [count === 1 ? "response.output_text.delta" : `response.output_text.delta×${count}`]);
  }
  for (const body of ["", " ", "not-json", "[]", "null"]) {
    const shape = responseShape(body, "text/plain", false, false);
    assert.deepEqual(shape.jsonKeys, body === "[]" ? [] : undefined);
    assert.equal("events" in shape, false);
    assert.equal("message" in shape, false);
  }
  assert.deepEqual(modelText(""), {});
  for (const text of ["回答但不是行协议", "首\n" + "长".repeat(800)]) {
    const result = modelText(text);
    assert.equal(result.textLength, text.length);
    assert.ok(result.text.length <= 400);
    assert.ok(result.text.startsWith(text.split("\n")[0]));
  }
  for (const key of ["network_error", "timeout", "invalid_response"]) {
    assert.equal(recordFailureTrace({ id: 1, errorCode: key, failure: { reason: key } }), undefined,
      "a reason enum alone is not a returned response");
  }
  for (const count of [0, 1, 8, 9, 20]) {
    const trace = recordFailureTrace({ id: 1, failure: { events: Array.from({ length: count }, (_, i) => `event${i}`) } });
    assert.equal(trace?.events?.length ?? 0, Math.min(count, 8));
  }
});

test("D152 95772128 4669feb3 diagnostic row names are injective over record identity and retain actual service/model", () => {
  const names = new Set();
  for (const providerName of ["甲服务", "Beta"]) for (const model of ["m1", "m2"]) for (let id = 1; id <= 8; id++) {
    const row = { id, providerName, model, validated: id % 2 === 0, task: id % 3 ? "translation" : "annotation" };
    const name = recordAccessibleName(row, t);
    assert.ok(name.includes(providerName));
    assert.ok(name.includes(model));
    assert.ok(name.endsWith(`#${id}`));
    assert.equal(names.has(name), false, name);
    names.add(name);
    assert.equal(recordAccessibleName({ ...row, credential: "private", request: { body: "private" } }, t), name,
      "unrelated private fields cannot affect a public accessible name");
  }
});

test("D152 95772128 4669feb3 rendered diagnostic actions preserve native button order and emit independent record ids", async () => {
  const List = compileDiagnosticsList(t);
  const data = [1, 3, 10].map((id, index) => ({ id, providerId: `provider-${id}`, model: `model-${id}`,
    task: "translation", state: ["completed", "pending", "failed"][index], validated: [true, null, false][index] }));
  for (const records of [data, data.toReversed(), [...data.slice(1), data[0]]]) {
    const chosen = [];
    const view = mount(List, { records, onSelect: (id) => chosen.push(id) });
    try {
      const buttons = view.all().filter(({ tag }) => tag === "button");
      assert.deepEqual(buttons.map(({ props }) => props["data-diagnostic-id"]), records.map(({ id }) => String(id)));
      for (const [index, { props }] of buttons.entries()) {
        const { id, model, providerId } = records[index];
        assert.equal(props.tabindex, undefined);
        assert.equal(props.disabled, undefined);
        assert.equal(props.type, "button");
        assert.ok(props["aria-label"].includes(model) && props["aria-label"].includes(providerId));
        assert.ok(props["aria-label"].endsWith(`#${id}`));
      }
      for (const index of [2, 0, 1, 0]) await deliver(buttons[index], "onClick");
      assert.deepEqual(chosen, [2, 0, 1, 0].map((index) => String(records[index].id)));
    } finally { view.dispose(); }
  }
});

test("D153 53ff2012 non-JSON views never fabricate trees; attempts preserve stable order under permutations", () => {
  for (const text of ["{", "[1,", "undefined", "```json\n{}\n```", "正文😀", "{\"x\":NaN}"]) {
    for (const view of ["raw", "json", "tree"]) {
      const result = resolvePayload(text, view);
      assert.equal(result.text, text);
      assert.equal(result.parsed, null);
      assert.equal(result.effective, "raw");
      assert.equal(result.failed, true);
    }
  }
  for (const value of [{ x: "😀" }, [1, 2], null, 0, false]) {
    const text = JSON.stringify(value);
    for (const view of ["json", "tree"]) {
      const result = resolvePayload(text, view);
      assert.equal(result.failed, false);
      assert.deepEqual(result.parsed, value);
    }
  }
  const rows = [{ id: "b", attempt: 1, at: 10 }, { id: "a", attempt: 1, at: 10 },
    { id: "z", attempt: 0, at: 20 }, { id: "u", at: 0 }];
  for (let shift = 0; shift < rows.length; shift++) {
    const permuted = [...rows.slice(shift), ...rows.slice(0, shift)];
    assert.deepEqual(attemptRows(permuted[0], permuted.slice(1)).map(r => r.id), ["z", "a", "b", "u"]);
  }
  for (const record of [{}, { providerName: null, model: null }, { request: { body: "malformed" }, unknown: "private" }]) {
    assert.deepEqual(sourceContext(record), []);
  }
});

test("D173 e10466fa e2910ece unknown expected counts do not invent a mismatch cardinality", () => {
  for (const expectedCount of [undefined, null]) for (const receivedCount of [undefined, null, 0, 2]) {
    const info = failureInfo({ id: 1, failure: { reason: "items_mismatch", expectedCount, receivedCount } });
    assert.equal(info.counts, null);
  }
  for (const expectedCount of [0, 1, 512]) for (const receivedCount of [0, 2, 513]) {
    if (expectedCount === receivedCount) continue;
    const failure = { reason: "items_mismatch", expectedCount, receivedCount };
    assert.deepEqual(failureInfo({ id: 1, failure }).counts, { expected: expectedCount, received: receivedCount });
  }
  for (const reason of ["envelope_not_json", "content_missing", "network_error", "unknown"]) {
    const info = failureInfo({ id: 1, failure: { reason, expectedCount: 8, receivedCount: 1 },
      request: { body: "secret" }, credential: "secret" });
    assert.equal(info.counts, null);
    assert.equal(JSON.stringify(info).includes("secret"), false);
  }
});

test("D173 e10466fa e2910ece renders only legal count differences, with unknown actual count reserved for detail", () => {
  const messages = JSON.parse(readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8"));
  const translate = (key, args = {}) => {
    const pluralKey = typeof args.count === "number" ? `${key}_${args.count === 1 ? "one" : "other"}` : undefined;
    return ((pluralKey && messages[pluralKey]) ?? messages[key] ?? args.defaultValue ?? key)
      .replace(/\{\{(\w+)\}\}/g, (_, name) => args[name]);
  };
  const List = compileDiagnosticsList(translate);
  const valid = [0, 1, 512];
  const values = [...valid, null, undefined, -1, 0.5, "1", Infinity, NaN];
  const records = values.flatMap(expectedCount => values.map(receivedCount => ({ failure: {
    reason: "items_mismatch", errorCode: "invalid_response", expectedCount, receivedCount,
  }, response: { body: "provider-body-marker" } }))).map((record, index) => ({ ...record, id: index + 1 }));
  const mounted = mount(List, { records });
  try {
    const headings = mounted.all().filter(node => node.props.class === "record-head-line");
    assert.equal(headings.length, records.length);
    for (const [index, record] of records.entries()) {
      const { expectedCount, receivedCount } = record.failure;
      const pair = valid.includes(expectedCount) && valid.includes(receivedCount) && expectedCount !== receivedCount;
      const unknown = valid.includes(expectedCount) && receivedCount == null;
      const countCopy = translate("diagnosticsItemCounts", { count: expectedCount, p1: expectedCount, p2: receivedCount ?? "—" });
      const label = textOf(headings[index]);
      assert.equal(label.includes(countCopy), pair, `summary ${expectedCount}/${receivedCount}`);
      const detail = reasons.describeFailure(record, translate, true);
      assert.equal(detail, `${messages.diagnosticsReason_items_mismatch}${pair || unknown ? ` ${countCopy}` : ""} (invalid_response · items_mismatch)`);
      assert.doesNotMatch(`${label} ${detail}`, /provider-body-marker/);
    }
  } finally { mounted.dispose(); }
});

test("D168 45033ce3 thousand-record infrastructure case uses real summary IO with deterministic filtered oracle", async () => {
  const now = 2_000_000_000_000;
  class TestDate extends Date { static now() { return now; } }
  const { diagnostics: store } = graph.run({ indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, Date: TestDate }).modules;
  await store.initialize();
  const expected = [];
  for (let i = 0; i < 1001; i++) {
    const model = i % 2 ? "odd-model" : "even-model";
    const handle = await store.captureStart({ at: now + i, model }, true, () => false);
    expected.push({ id: handle.id, model, at: now + i });
  }
  const snapshot = await store.query({ view: "status", filter: "all" });
  assert.equal(snapshot.counts.all, 1000);
  for (const search of ["odd-model", "even-model", "absent-model"]) {
    const oracle = expected.slice(1).filter(r => r.model === search).toReversed().slice(0, 10).map(r => r.id);
    const result = await store.query({ filter: "all", search, limit: 10 });
    assert.deepEqual(plain(result.records.map(r => r.id)), oracle);
    assert.ok(result.records.every(r => !("request" in r) && !("response" in r)));
  }
  await store.clear();
}, 60_000);

test("D172 9000bc4d fd3c2b5f replacement daily ledger survives module restart and cache-independent reads", async () => {
  const at = new Date(2026, 10, 12, 12).getTime();
  class Clock extends Date { static now() { return at + 100; } }
  const bucket = { at, providerId: "p", providerName: "甲", model: "m" };
  for (const count of [0, 1, 3]) {
    const globals = { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, Date: Clock };
    const { usage } = graph.run(globals).modules;
    await usage.clearDailyUsage(at - 1);
    for (let i = 0; i < count; i++) await usage.recordDispatch({ ...bucket, at: at + i });
    await usage.recordUsage({ ...bucket, usage: { totalTokens: 7 } });
    const restarted = graph.run(globals).modules.usage;
    const before = plain(await restarted.queryDailyUsage(at + 10));
    const [row] = before;
    assert.equal(row.upstreamCalls, count);
    assert.equal(row.totalTokens, 7);
    assert.deepEqual(plain(await restarted.queryDailyUsage(at + 10)), before, "refresh/read is not a reset");
    await restarted.recordDispatch({ ...bucket, providerId: "q" });
    assert.equal((await restarted.queryDailyUsage(at + 10)).find(r => r.providerId === "p").upstreamCalls, count,
      "another provider bucket cannot reset the existing one");
    await restarted.clearDailyUsage(at + 10);
    await restarted.recordDispatch(bucket);
    assert.deepEqual(plain(await restarted.queryDailyUsage(at + 10)), [], "late pre-clear counts stay fenced");
  }
});
