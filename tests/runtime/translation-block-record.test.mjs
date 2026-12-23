import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
let now = 2_000_000_000_000;
class TestDate extends Date { static now() { return now; } }
async function write(writer, input) {
  const handle = await writer.start(input);
  if (handle) await writer.finish(handle, input);
}

async function setup() {
  const { modules } = await loadModuleGraph({ modules: {
    record: new URL("../../extension/src/background/translation_block_record.ts", import.meta.url),
    store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
  }, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, Date: TestDate } });
  // 记录模块只做限界；写入端口由调用方提供，这里直接用存储层开关模拟原始诊断已启用。
  const capture = {
    async captureStart(record) {
      const handle = await modules.store.captureStart(record, true);
      return handle && { ...handle, capturesRaw: () => true };
    },
    captureFinish: (record) => modules.store.captureFinish({ id: record.id, generation: record.generation }, record),
  };
  return { ...modules, writer: modules.record.createTranslationBlockRecord(capture) };
}
const raw = () => ({ blockId: "b42", contextKey: "ctx", generation: 4, planRevision: 7,
  at: now, completedAt: now + 20, outcome: "completed", mediaId: "netflix:42", providerId: "fixture", model: "m",
  requests: [{ endpoint: "https://fixture.invalid/v1/responses", credential: "synthetic-key", headers: [{ name: "X-Secret", value: "全量秘密" }], body: '{"raw":"请求"}' }],
  responses: [{ status: 200, headers: [["authorization", "server-secret"], ["set-cookie", "all=headers"]], body: "原始响应\n42\t译文" }],
  expectedIds: ["17", "42", "108"], acceptedIds: ["42"], missingIds: ["17", "108"] });
test("one block record retains credentials, all headers and raw body through detail/export without time expiry", async () => {
  now = 2_000_000_000_000;
  const { writer, store } = await setup();
  await write(writer, raw());
  const page = await store.query({});
  const detail = (await store.detail(page.records[0].id, page.generation)).record.response.block;
  assert.equal(detail.requests[0].credential, "synthetic-key");
  assert.equal(detail.requests[0].headers[0].value, "全量秘密");
  assert.deepEqual(structuredClone(detail.responses[0].headers), [["authorization", "server-secret"], ["set-cookie", "all=headers"]]);
  assert.equal(detail.responses[0].body, "原始响应\n42\t译文");
  assert.equal(detail.truncated, false);
  now += 30 * 86400000;
  assert.equal((await store.query({})).counts.all, 1);
  assert.equal((await store.query({})).nextExpiryAt, null);
  assert.deepEqual(structuredClone((await store.exportSnapshot({})).records[0].response.block), structuredClone(detail));
});
test("a metadata-only block expires after seven days", async () => {
  now = 2_000_000_000_000;
  const { store } = await setup();
  const handle = await store.captureStart({ at: now, task: "translation", request: { kind: "translation_block" } }, true, () => false);
  await store.captureFinish(handle, { completedAt: now + 20, validated: true });
  now += 7 * 86400000 - 1;
  assert.equal((await store.detail(handle.id, handle.generation)).record.state, "normal");
  now++;
  assert.equal((await store.detail(handle.id, handle.generation)).errorCode, "not_found");
});
test("2 MB truncation preserves a literal UTF-8 prefix, valid Unicode and the export marker", async () => {
  const { writer, store, record } = await setup();
  const input = raw();
  input.responses[0].body = '译😀\\"\n'.repeat(400000);
  await write(writer, input);
  const block = (await store.exportSnapshot({})).records[0].response.block;
  assert.equal(block.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(block)) <= record.MAX_BLOCK_RECORD_BYTES);
  assert.ok(input.responses[0].body.startsWith(block.responses[0].body));
  assert.equal(block.responses[0].body.includes("\ufffd"), false);
  assert.equal(block.responses[0].body.isWellFormed(), true);
  assert.equal(block.requests[0].credential, input.requests[0].credential);
});
for (const remaining of [3, 4]) test(`surrogate boundary with ${remaining} UTF-8 bytes remaining stays whole`, async () => {
  const { writer, store, record } = await setup();
  const input = { at: 1, completedAt: 2, blockId: "b", outcome: "completed", body: "" };
  const budget = record.MAX_BLOCK_RECORD_BYTES - Buffer.byteLength(JSON.stringify({ ...input, truncated: true }));
  const prefix = "a".repeat(budget - remaining);
  input.body = prefix + "😀zz";
  await write(writer, input);
  const block = (await store.exportSnapshot({})).records[0].response.block;
  assert.equal(block.truncated, true);
  assert.equal(block.body.length, prefix.length + (remaining === 4 ? 2 : 0));
  assert.equal(block.body.slice(-2), remaining === 4 ? "😀" : "aa");
  assert.ok(input.body.startsWith(block.body));
  assert.equal(block.body.isWellFormed(), true);
  assert.ok(Buffer.byteLength(JSON.stringify(block)) <= record.MAX_BLOCK_RECORD_BYTES);
  if (remaining === 4) assert.equal(Buffer.byteLength(JSON.stringify(block)), record.MAX_BLOCK_RECORD_BYTES);
});
