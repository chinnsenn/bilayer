import { test } from "vitest";
import assert from "node:assert/strict";
import { DiagnosticIndex } from "../../extension/src/background/diagnostics_query.ts";

const row = (id, extra = {}) => ({ id, generation: 1, at: 2_000_000_000_000, completedAt: null, state: "pending",
  model: "gpt-4.1-mini", providerId: "p", providerName: "测试服务 🌐", task: "translation", siteId: "youtube", mediaId: "youtube:abc",
  url: "https://api.example/v1/chat/completions", method: "POST", sourceLanguage: "ja", targetLanguage: "zh-Hans", batchId: "batch-42", attempt: 2,
  validated: null, error: null, errorCode: null, failure: null, durationMs: null, split: false, ...extra });
const search = (index, term, filter = "all", limit = 100, cursor = null) => index.query(filter, term, limit, cursor);

test("metadata substring includes bilingual aliases, ISO time and Unicode; body and arbitrary errors stay excluded", () => {
  const index = new DiagnosticIndex(1, 1, [row(1), row(2, { task: "annotation", state: "abnormal", failureCategory: "untranslated",
    failure: { reason: "untranslated", body: "payload-only" }, error: "upstream-secret", request: { body: "payload-only" } })]);
  for (const term of ["翻译", "TRANSLATION", "进行中", "2033-05-18", "-4.1-", "测试服", "🌐", "/v1/chat", "youtube:ab", "batch-4", " p "]) {
    assert.ok(search(index, term).total >= 1, term);
  }
  for (const term of ["annotation", "注音", "漏译", "untranslated", "异常"]) assert.deepEqual(search(index, term).ids, [2], term);
  for (const term of ["payload-only", "upstream-secret", "翻译 服务"]) assert.equal(search(index, term).total, 0, term);
});

test("exact matching counts span every page; time and id both anchor descending pagination", () => {
  const rows = Array.from({ length: 205 }, (_, i) => row(i + 1, { at: i === 0 ? 2_000_000_000_001 : 2_000_000_000_000,
    state: i % 2 ? "normal" : "abnormal" }));
  const index = new DiagnosticIndex(1, 7, rows);
  const first = search(index, "gpt", "all", 100);
  assert.equal(first.total, 205);
  assert.deepEqual(first.counts, { all: 205, normal: 102, abnormal: 103, pending: 0 });
  assert.deepEqual(first.matchingCounts, first.counts);
  assert.equal(first.ids[0], 1);
  const second = search(index, "gpt", "all", 100, first.nextCursor);
  const last = search(index, "gpt", "all", 100, second.nextCursor);
  assert.equal(second.total, 205); assert.equal(last.total, 205);
  assert.equal(new Set([...first.ids, ...second.ids, ...last.ids]).size, 205);
  assert.equal(last.nextCursor, null);
  assert.equal(search(index, "正常", "abnormal").total, 0);
  assert.equal(search(index, "正常", "abnormal").matchingCounts.normal, 102);
});

test("committed deltas replace metadata and delete every old posting", () => {
  const index = new DiagnosticIndex(1, 1, [row(1), row(2)]);
  index.apply({ generation: 1, version: 2, removed: [2], upserts: [row(1, { state: "normal", providerName: "new-service" })], clear: false });
  assert.equal(search(index, "测试").total, 0);
  assert.deepEqual(search(index, "new-service", "normal").ids, [1]);
  assert.equal(search(index, "进行中").total, 0);
  index.apply({ generation: 2, version: 3, removed: [], upserts: [], clear: true });
  assert.equal(search(index, "").total, 0);
});

test("pending records only appear under all; normal and abnormal filters exclude in-flight rows", () => {
  const index = new DiagnosticIndex(1, 1, [
    row(1, { at: 2_000_000_000_002 }),
    row(2, { at: 2_000_000_000_001, state: "normal", validated: true }),
    row(3, { at: 2_000_000_000_000, state: "abnormal", failureCategory: "format" }),
  ]);
  assert.deepEqual(new Set(search(index, "", "all").ids), new Set([1, 2, 3]));
  assert.deepEqual(search(index, "", "normal").ids, [2]);
  assert.deepEqual(search(index, "", "abnormal").ids, [3]);
  assert.equal(search(index, "", "all").counts.pending, 1);
  assert.equal(search(index, "", "abnormal").counts.pending, 1);
});

test("abnormal rows aggregate into safe clusters sorted by frequency and stay searchable by classification/stage", () => {
  const index = new DiagnosticIndex(1, 1, [
    row(1, { state: "abnormal", classification: "user_action", stage: "dispatched", errorCode: "authentication", failureCategory: "request" }),
    row(2, { state: "abnormal", classification: "user_action", stage: "dispatched", errorCode: "authentication", failureCategory: "request" }),
    row(3, { state: "abnormal", classification: "transient", stage: "cache_prepare", error: "prepare_timeout", failureCategory: "request" }),
    row(4, { state: "normal", validated: true }),
  ]);
  const result = search(index, "", "all");
  assert.equal(result.clusters.length, 2);
  assert.deepEqual(result.clusters[0], {
    key: "user_action:authentication",
    reason: "authentication",
    classification: "user_action",
    stage: "dispatched",
    count: 2,
    latestAt: 2_000_000_000_000,
    latestSiteId: "youtube",
    latestProviderName: "测试服务 🌐",
    latestRecordId: 2,
    queryTerm: "authentication",
  });
  assert.equal(result.clusters[1].reason, "prepare_timeout");
  assert.equal(result.clusters[1].stage, "cache_prepare");
  assert.deepEqual(search(index, "需介入", "abnormal").ids, [2, 1]);
  assert.deepEqual(search(index, "cache_prepare", "abnormal").ids, [3]);
});
test("issue clusters include only recent failures and identify the latest site and time", () => {
  const now = 200_000_000_000;
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  const index = new DiagnosticIndex(1, 1, [
    row(1, { at: now - sevenDays - 1, state: "abnormal", errorCode: "authentication", siteId: "youtube" }),
    row(2, { at: now - 1000, state: "abnormal", errorCode: "authentication", siteId: "netflix", providerName: "newest provider" }),
    row(3, { at: now - 2000, state: "abnormal", errorCode: "authentication", siteId: "youtube", providerName: "older provider" }),
  ]);
  const [cluster] = index.query("all", "", 100, null, now).clusters;
  assert.equal(cluster.count, 2);
  assert.equal(cluster.latestAt, now - 1000);
  assert.equal(cluster.latestSiteId, "netflix");
  assert.equal(cluster.latestProviderName, "newest provider");
  assert.equal(cluster.latestRecordId, 2);
});
