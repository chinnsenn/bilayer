// [INPUT]: 后台执行器与模拟传输。
// [OUTPUT]: 验证块前文与字幕派发行为。
// [POS]: 翻译运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
const encoder = new TextEncoder();
const plain = value => structuredClone(value);
const flush = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
const waitFor = predicate => waitForCondition(predicate, "observable block state did not arrive");
const never = () => new Promise(() => {});
/** 卡死用例必须失败而不是把整个文件挂住：真实计时只作失败兜底。 */
async function settled(promise, label) {
  const outcome = await Promise.race([promise.then(() => "done", error => error), new Promise(resolve => setTimeout(() => resolve("hung"), 1000))]);
  assert.equal(outcome, "done", label);
}
function clock() {
  let at = 123000, next = 0;
  const timers = new Map();
  return { now: () => at, setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, at: at + ms, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }, timers,
    async tick(ms) { const end = at + ms; while (true) { const due = [...timers].filter(([, t]) => t.at <= end).sort((a,b) => a[1].at-b[1].at)[0]; if (!due) break; at = due[1].at; timers.delete(due[0]); due[1].fn(); await flush(); } at = end; await flush(); } };
}
function event() { const listeners = new Set(); return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), fire: value => { for (const fn of [...listeners]) fn(value); } }; }
function port() {
  const messages = [], onMessage = event(), onDisconnect = event();
  return { messages, onMessage, onDisconnect, postMessage: value => messages.push(plain(value)), disconnect() { onDisconnect.fire(); } };
}
const sourceVersion = "a".repeat(64);
const context = { mediaId: "netflix:42", sourceTrackKey: "actual-ja", sourceVersion, sourceLanguage: "ja", targetLanguage: "zh-Hans",
  subtitleRange: { firstIndex: 6, lastIndex: 8, startMs: 25000, endMs: 34000 } };
function provider(apiKind = "chat_completions", streamMode = "always") { return { id: "fixture", model: "m", apiKind, streamMode,
  endpoint: `https://fixture.invalid/v1/${apiKind === "responses" ? "responses" : "chat/completions"}`, credential: "synthetic-secret",
  headers: [{ name: "X-Private", value: "synthetic-header" }], modelParameters: { temperature: null, top_p: null, max_tokens: null } }; }
function open() { return { type: "block.open", contextKey: "ctx", generation: 4, planRevision: 7, blockId: "b42",
  mediaId: "netflix:42", sourceTrackKey: "actual-ja", sourceVersion,
  sourceLanguage: "ja", targetLanguage: "zh-Hans",
  identity: { providerId: "fixture", model: "m", modelParametersKey: "{}" },
  items: [{ id: "17", text: "最初の文ですよ" }, { id: "42", text: "これは次の文です" }, { id: "108", text: "最後の文章ですよ" }], expectedIds: ["17", "42", "108"],
  contextBefore: [{ source: "前の文", translation: "前一句" }] }; }
function delta(api, text) { return api === "responses" ? `data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\n` : `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`; }
function completed(api) { return api === "responses" ? 'data: {"type":"response.completed"}\n\n' : 'data: [DONE]\n\n'; }
function stream() {
  let controller, cancelled = false;
  const body = new ReadableStream({ start(c) { controller = c; }, cancel() { cancelled = true; } });
  return { response: new Response(body, { headers: { "Content-Type": "text/event-stream", "X-Trace": "raw-trace", "Authorization": "raw-server" } }),
    push(text) { if (!cancelled) controller.enqueue(encoder.encode(text)); }, bytes(bytes) { controller.enqueue(bytes); }, end() { controller.close(); }, fail() { controller.error(new Error("broken")); }, get cancelled() { return cancelled; } };
}
async function setup({ api = "chat_completions", mode = "always", responses, useCache = false, overrides = {}, stubs = [], globals = {} } = {}) {
  const { modules } = await loadModuleGraph({ modules: {
    executor: new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url),
    cache: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    providerTransport: new URL("../../extension/src/background/provider_headers_transport.ts", import.meta.url),
    limits: new URL("../../extension/src/ingestLimits.ts", import.meta.url),
  }, stubs, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, ReadableStream, ...globals } });
  const time = clock(), records = [], requests = [], dispatches = [], commits = [], sequence = [];
  const wire = stream(), p = port();
  const config = provider(api, mode);
  /** 默认修复响应：一块最多一次修复请求，立即 completed 的空流保留缺口断言。 */
  const repairResponse = () => new Response(api === "responses" ? 'data: {"type":"response.completed"}\n\n' : "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  const cache = useCache ? modules.cache.createTranslationCacheCommit({ onConflict: () => {} }) : { async prepare(_identity, isCurrent) { return { async commit(input) { if (!isCurrent()) return { ok: false, reason: "context_changed" }; commits.push(plain(input)); sequence.push(`commit:${input.id}`); return { ok: true }; } }; } };
  const executor = modules.executor.createTranslationBlockExecutor({
    readSettings: async () => ({ provider: config, aiStyleGuide: "语气自然" }), resolveContext: async block => ({ ...context, subtitleRange: block.subtitleRange ?? null }),
    transport: { async request(url, method, snapshot, options) { requests.push({ url, method, snapshot, options }); await options.beforeDispatch?.(); options.onDispatch(); dispatches.push(requests.length); return responses ? responses(requests.length, options) : requests.length === 1 ? wire.response : repairResponse(); } },
    cache, records: { async start() { return { id: records.length + 1, generation: 0, capturesRaw: () => true }; },
      async finish(_handle, record) { records.push(plain(record)); } }, clock: time, ...overrides,
  });
  const originalPost = p.postMessage;
  p.postMessage = value => { sequence.push(`${value.type}:${value.id ?? ""}`); originalPost(value); };
  const done = executor.runBlockPort(p);
  // 身份摘要要过一次真实散列：等到实际派发（或终态失败）再交还控制权，后续时钟推进才有意义。
  /** 虚拟时钟与断言都只在真正派发（deadline 已装设）或终态之后才有意义。 */
  async function dispatched() { await waitFor(() => dispatches.length > 0 || p.messages.at(-1)?.type === "block.failed"); }
  async function start(message = open()) { p.onMessage.fire(message); await dispatched(); }
  return { time, records, requests, dispatches, commits, sequence, wire, p, done, start, dispatched, config, cache, modules, providerTransport: modules.providerTransport, limits: modules.limits };
}
test("plot is a stable system prefix before matched terms, omitted from repair and diagnostics", async () => {
  const synopsis = "PRIVATE_EPISODE_SYNOPSIS";
  const plot = { instruction: `<episode_context>${synopsis}</episode_context>`, characters: synopsis.length };
  const seen = [];
  const h = await setup({ overrides: {
    readSettings: async () => ({ provider: provider(), aiStyleGuide: "语气自然", aiGlossaryPlotEnabled: true }),
    plot: request => { seen.push(request); return plot; },
    glossary: { async read() { return { workId: "tmdb:tv:99", entries: [{ entityId: "user:42", kind: "character", names: {
      ja: { label: "最初", source: "user" }, "zh-Hans": { label: "开头", source: "user" },
    } }] }; } },
  } });
  await h.start();
  h.wire.push(delta("chat_completions", `17\t${synopsis}\n42\t中句\n`) + completed("chat_completions"));
  await h.done;
  assert.deepEqual(plain(seen), [{ mediaId: "netflix:42", contextKey: "ctx", targetLanguage: "zh-Hans", workId: "tmdb:tv:99" }]);
  const [ordinary, repair] = h.requests.map(({ options }) => JSON.parse(options.body).messages);
  assert.match(ordinary[0].content, /语气自然\n<episode_context>PRIVATE_EPISODE_SYNOPSIS<\/episode_context>\n/);
  assert.deepEqual(JSON.parse(ordinary[1].content).glossary, [{ source: "最初", target: "开头" }]);
  assert.equal(ordinary[1].content.includes(synopsis), false);
  assert.equal(repair[0].content.includes(synopsis), false);
  assert.equal(h.records[0].plotContextChars, synopsis.length);
  assert.equal(JSON.stringify(h.records).includes(synopsis), false);
});

test("fresh plot consent is checked at dispatch and changes neither cache identity nor ordinary translation", async () => {
  const identities = [];
  const title = "PRIVATE_EPISODE_SYNOPSIS";
  for (const dispatchConsent of [false, true]) {
    let settingsReads = 0, plotReads = 0;
    const h = await setup({ mode: "never", overrides: {
      readSettings: async () => ({ provider: provider("chat_completions", "never"), aiStyleGuide: "",
        aiGlossaryPlotEnabled: ++settingsReads === 1 || dispatchConsent }),
      plot: () => { plotReads++; return { instruction: title, characters: title.length }; },
      cache: { async prepare(identity) { identities.push(plain(identity)); return { async commit() { return { ok: true }; } }; } },
    }, responses: () => Response.json({ choices: [{ message: { content: "17\t首句\n42\t次句\n108\t末句" } }] }) });
    await h.start(); await h.done;
    assert.equal(h.requests[0].options.body.includes(title), dispatchConsent);
    assert.equal(plotReads, Number(dispatchConsent));
    assert.equal(h.p.messages.at(-1).type, "block.completed");
  }
  assert.deepEqual(identities[0], identities[1]);
});

test("omits optional plot when the serialized provider request would exceed the byte budget", async () => {
  const title = "劇".repeat(600);
  const h = await setup({ mode: "never", overrides: {
    readSettings: async () => ({ provider: provider("chat_completions", "never"), aiStyleGuide: "", aiGlossaryPlotEnabled: true }),
    plot: () => ({ instruction: title, characters: 600 }),
  }, responses: () => Response.json({ choices: [{ message: { content: "17\t首句\n42\t次句" } }] }) });
  const items = [{ id: "17", text: "猫".repeat(2000) }, { id: "42", text: "犬".repeat(2000) }];
  await h.start({ ...open(), items, expectedIds: ["17", "42"], contextBefore: [{ source: "前句", translation: "前".repeat(8800) }] });
  await h.done;
  const body = h.requests[0].options.body;
  assert.ok(Buffer.byteLength(body) <= 40000);
  assert.ok(Buffer.byteLength(body + title) > 40000);
  assert.equal(body.includes(title), false);
  assert.equal(h.records[0].plotContextChars, undefined);
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42"]);
});

for (const api of ["chat_completions", "responses"]) test(`${api}: accepted lines commit before posting; malformed/unknown/duplicate/empty/untranslated remain gaps`, async () => {
  const h = await setup({ api }); await h.start();
  const text = delta(api, "42\t第二句\n42\t重复\n999\t未知\n坏行\n17\t \n108\t最後の文章ですよ\n") + completed(api);
  // 每字节分块覆盖多字节字符和半个 SSE 帧。
  for (const byte of encoder.encode(text)) h.wire.bytes(new Uint8Array([byte]));
  await h.done;
  assert.deepEqual(h.sequence.slice(0, 2), ["commit:42", "block.accepted:42"]);
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["17", "108"]);
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["42"]);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].outcome, "partial");
  assert.equal(h.records[0].responses[0].body, text);
  assert.equal(h.records[0].requests[0].credential, "synthetic-secret");
  assert.equal(h.records[0].counts.duplicate_id, 1);
  assert.equal(h.records[0].counts.untranslated, 1);
  assert.equal(JSON.stringify(h.p.messages).includes("synthetic"), false);
});
test("completed flushes an unterminated final line and records all IDs in expected order", async () => {
  const h = await setup(); await h.start();
  h.wire.push(delta("chat_completions", "108\t末句\n17\t首句\n42\t中句") + completed("chat_completions"));
  await h.done;
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42", "108"]);
  assert.deepEqual(h.p.messages.at(-1).missingIds, []);
  assert.equal(h.records[0].outOfOrder, 2);
});
for (const api of ["chat_completions", "responses"]) test(`${api}: auto fallback once uses non-stream request and the same per-line commit path`, async () => {
  const content = (text) => api === "responses" ? { output_text: text } : { choices: [{ message: { content: text } }] };
  const h = await setup({ api, mode: "auto", responses: count => count === 1 ? new Response("stream unsupported", { status: 400 }) :
    new Response(JSON.stringify(content(count === 2 ? "17\t首句\n42\t中句" : "\n"))) });
  await h.start(); await h.done;
  // 回退不消耗修复次数：第三个物理请求是只追问 108 的修复请求。
  assert.equal(h.requests.length, 3);
  assert.equal(JSON.parse(h.requests[0].options.body).stream, true);
  assert.equal("stream" in JSON.parse(h.requests[1].options.body), false);
  assert.equal("stream" in JSON.parse(h.requests[2].options.body), false);
  assert.deepEqual(h.commits.map(x => x.id), ["17", "42"]);
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["108"]);
  assert.deepEqual(h.records[0].upstreamAttempts.map(({ kind, stream, dispatched, status, outcome }) => ({ kind, stream, dispatched, status, outcome })), [
    { kind: "initial", stream: true, dispatched: true, status: 400, outcome: "http_error" },
    { kind: "stream_fallback", stream: false, dispatched: true, status: 200, outcome: "http_success" },
    { kind: "repair", stream: false, dispatched: true, status: 200, outcome: "http_success" },
  ]);
  assert.ok(h.records[0].upstreamAttempts.every(attempt =>
    !["endpoint", "credential", "headers", "body", "customHeaders"].some(key => Object.hasOwn(attempt, key))));
  assert.ok(h.records[0].upstreamAttempts.every(attempt => typeof attempt.startedAt === "number" && typeof attempt.dispatchedAt === "number"));
  assert.equal(h.records[0].fallback, true);
  assert.equal(h.records[0].repair.attempts, 1);
});
test("always capability failure does not fallback; never omits stream", async () => {
  const h = await setup({ responses: () => new Response("stream unsupported", { status: 422 }) });
  await h.start(); await h.done;
  assert.equal(h.requests.length, 1);
  assert.equal(h.p.messages.at(-1).classification, "user_action");
  const n = await setup({ mode: "never", responses: () => new Response(JSON.stringify({ choices: [{ message: { content: "17\t首句" } }] })) });
  await n.start(); await n.done;
  assert.equal("stream" in JSON.parse(n.requests[0].options.body), false);
  assert.deepEqual(n.commits.map(row => row.id), ["17"]);
});
test("first line timeout starts at dispatch, half a line does not count", async () => {
  const h = await setup(); await h.start(); await h.dispatched();
  h.wire.push(delta("chat_completions", "17\t半行")); await flush();
  const { firstLineMs } = h.modules.executor.BLOCK_TIMEOUTS;
  await h.time.tick(firstLineMs - 1); assert.equal(h.p.messages.length, 0);
  await h.time.tick(1); await h.done;
  assert.equal(h.p.messages[0].reason, "first_line_timeout");
  assert.deepEqual(h.p.messages[0].missingIds, ["17", "42", "108"]);
  assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal(h.records[0].timing.dispatchedAt, 123000);
  assert.equal(h.records[0].stage, "dispatched");
});
test("idle timeout resets only after accepted lines, with a nonzero first acceptance time", async () => {
  const h = await setup(); await h.start(); await h.dispatched();
  await h.time.tick(1000); h.wire.push(delta("chat_completions", "17\t首句\n"));
  await waitFor(() => h.p.messages.some(message => message.type === "block.accepted" && message.id === "17"));
  await h.time.tick(7000); h.wire.push(delta("chat_completions", "42\t中句\n"));
  await waitFor(() => h.p.messages.some(message => message.type === "block.accepted" && message.id === "42"));
  await h.time.tick(7999); assert.equal(h.p.messages.filter(x => x.type === "block.failed").length, 0);
  await h.time.tick(1); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "idle_timeout");
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["108"]);
  assert.equal(h.records[0].timing.firstAcceptedAt, 124000);
  assert.equal(h.records[0].timing.lastAcceptedAt, 131000);
});
test("guard timer is dispatched once at the first-line hard cap plus 8s per expected cue and aborts independently", async () => {
  const h = await setup(); await h.start();
  const { firstLineHardMs, idleMs } = h.modules.executor.BLOCK_TIMEOUTS;
  const guard = [...h.time.timers.values()].find(t => t.ms === firstLineHardMs + idleMs * 3);
  assert.ok(guard);
  guard.fn(); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "guard_timeout");
  assert.equal(h.requests[0].options.signal.aborted, true);
});
test("an 11s first delta still completes inside the 20s first-line window", async () => {
  const h = await setup(); await h.start(); await h.dispatched();
  await h.time.tick(11000);
  h.wire.push(delta("chat_completions", "17\t首句\n42\t中句\n108\t末句\n") + completed("chat_completions"));
  await h.done;
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42", "108"]);
  assert.equal(h.records[0].outcome, "completed");
});

test("keepalive activity resets an unaccepted first-line deadline; a 12s first delta still completes", async () => {
  const h = await setup(); await h.start();
  const { firstLineMs } = h.modules.executor.BLOCK_TIMEOUTS;
  await h.time.tick(5000); h.wire.push(": keepalive\n\n");
  await waitFor(() => [...h.time.timers.values()].some(timer => timer.ms === firstLineMs && timer.at === h.time.now() + firstLineMs));
  await h.time.tick(4000); h.wire.push(": keepalive\n\n");
  await waitFor(() => [...h.time.timers.values()].some(timer => timer.ms === firstLineMs && timer.at === h.time.now() + firstLineMs));
  await h.time.tick(3000);
  h.wire.push(delta("chat_completions", "17\t首句\n42\t中句\n108\t末句\n") + completed("chat_completions"));
  await h.done;
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42", "108"]);
  assert.equal(h.records[0].outcome, "completed");
  assert.equal(h.records[0].timing.firstActivityAt, 128000);
  assert.equal(h.records[0].timing.keepalives, 2);
});

test("keepalives alone cannot extend the first line beyond the dispatch hard cap", async () => {
  const h = await setup(); await h.start();
  const { firstLineMs, firstLineHardMs } = h.modules.executor.BLOCK_TIMEOUTS;
  const cap = 123000 + firstLineHardMs;
  await h.time.tick(1000);
  for (let step = 0; step < 6; step += 1) {
    h.wire.push(": keepalive\n\n");
    const expectedAt = Math.min(h.time.now() + firstLineMs, cap);
    await waitFor(() => [...h.time.timers.values()].some(timer => timer.at === expectedAt));
    await h.time.tick(4000);
  }
  await h.time.tick(5000);
  await h.done;
  assert.equal(h.p.messages.at(-1).reason, "first_line_timeout");
  assert.equal(h.records[0].timeoutPhase, "first_line_timeout");
  assert.equal(h.records[0].timing.keepalives, 6);
  assert.equal(h.requests[0].options.signal.aborted, true);
});

test("no data at all still fails at the 20s first-line deadline", async () => {
  const h = await setup(); await h.start();
  const { firstLineMs } = h.modules.executor.BLOCK_TIMEOUTS;
  await h.time.tick(firstLineMs - 1); assert.equal(h.p.messages.length, 0);
  await h.time.tick(1); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "first_line_timeout");
  assert.equal(h.records[0].timing.firstActivityAt, undefined);
  assert.equal(h.records[0].timing.keepalives, undefined);
});

test("activity after the first accepted line counts but never extends the idle deadline", async () => {
  const h = await setup(); await h.start();
  await h.time.tick(1000); h.wire.push(delta("chat_completions", "17\t首句\n"));
  await waitFor(() => h.p.messages.some(message => message.type === "block.accepted" && message.id === "17"));
  await h.time.tick(7000); h.wire.push(": keepalive\n\n"); await flush();
  await h.time.tick(999); assert.equal(h.p.messages.filter(message => message.type === "block.failed").length, 0);
  await h.time.tick(1); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "idle_timeout");
  assert.equal(h.records[0].timing.firstActivityAt, 131000);
  assert.equal(h.records[0].timing.keepalives, 1);
});

test("prepare timeout before open finishes the port and records await_open", async () => {
  const h = await setup();
  // 端口被接受即装设派发前总时限，open 未到达也有上界。
  assert.deepEqual([...h.time.timers.values()].map(timer => timer.ms), [h.modules.executor.BLOCK_TIMEOUTS.prepareMs]);
  await h.time.tick(h.modules.executor.BLOCK_TIMEOUTS.prepareMs);
  await settled(h.done, "await_open timeout did not finish the port");
  assert.equal(h.p.messages.at(-1).type, "block.failed");
  assert.equal(h.p.messages.at(-1).reason, "prepare_timeout");
  assert.equal(h.p.messages.at(-1).classification, "transient");
  assert.equal(h.records[0].stage, "await_open");
  assert.equal(h.records[0].timeoutPhase, "prepare_timeout");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.time.timers.size, 0);
});
// 真实的散列不可控，用永不返回的替身把 identity 步骤卡住；其余导出保持可用。
const staleHash = [{ specifier: "../translationCacheKey", code: `export function translationCacheSourceKey(input) { return JSON.stringify(input); }
export function isTranslationSourceVersion(value) { return typeof value === "string" && /^[0-9a-f]{64}$/.test(value); }
export async function sha256Hex() { return globalThis.stallIdentity(); }
export async function translationCacheSourceId(input) { return JSON.stringify(input); }
` }];
const stalls = [
  ["read_settings", stall => ({ overrides: { readSettings: stall } })],
  ["resolve_context", stall => ({ overrides: { resolveContext: stall } })],
  ["identity", () => ({ stubs: staleHash })],
  ["cache_prepare", stall => ({ overrides: { cache: { prepare: stall } } })],
  ["transport_queue", stall => ({ overrides: { transport: { request(_url, _method, _snapshot, options) {
    options.onStage?.("transport_queue"); return stall();
  } } } })],
  ["before_dispatch", stall => ({ overrides: {
    readSettings: (() => { let reads = 0; return () => ++reads === 1 ? Promise.resolve({ provider: provider(), aiStyleGuide: "" }) : stall(); })(),
    transport: { async request(_url, _method, _snapshot, options) {
      options.onStage?.("transport_queue"); await options.beforeDispatch(); options.onDispatch();
      return new Response("unreachable");
    } },
  } })],
];
for (const [stage, fixture] of stalls) test(`prepare timeout names ${stage} when that step never settles`, async () => {
  let entered = false;
  const stall = () => { entered = true; return never(); };
  const h = await setup({ ...fixture(stall), globals: { stallIdentity: stall } });
  h.p.onMessage.fire(open());
  // 只在目标步骤真正挂起后推进虚拟时钟，保留临界点之前无终态的否定断言。
  await waitFor(() => entered);
  assert.equal(h.p.messages.length, 0);
  await h.time.tick(h.modules.executor.BLOCK_TIMEOUTS.prepareMs - 1);
  assert.equal(h.p.messages.length, 0);
  await h.time.tick(1);
  await settled(h.done, `${stage} timeout did not finish the block`);
  assert.equal(h.p.messages.at(-1).type, "block.failed");
  assert.equal(h.p.messages.at(-1).reason, "prepare_timeout");
  assert.equal(h.p.messages.at(-1).classification, "transient");
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["17", "42", "108"]);
  assert.equal(h.records[0].stage, stage);
  assert.equal(h.records[0].timeoutPhase, "prepare_timeout");
  assert.equal(h.time.timers.size, 0);
});
for (const [status, body, classification] of [[401,"auth","user_action"], [403,"forbidden","user_action"], [429,"busy","rate_limit"], [429,'{"error":{"code":"insufficient_quota"}}',"user_action"], [503,"unavailable","transient"]]) test(`HTTP ${status}/${body} responsibility`, async () => {
  const h = await setup({ mode: "auto", responses: () => new Response(body, { status, headers: { "Retry-After": "12", "X-Raw": "kept" } }) });
  await h.start(); await h.done;
  assert.equal(h.p.messages.at(-1).classification, classification);
  if (classification === "rate_limit") assert.equal(h.p.messages.at(-1).retryAt, 135000);
  assert.equal(h.requests.length, 1);
  assert.equal(h.records.length, 1);
});
for (const kind of ["network", "read", "decode", "failed"]) test(`${kind} failure is transient and preserves accepted lines`, async () => {
  const h = await setup(kind === "network" ? { responses: () => { throw new Error("offline"); } } : {});
  await h.start();
  if (kind !== "network") {
    h.wire.push(delta("chat_completions", "17\t首句\n"));
    await waitFor(() => h.p.messages.some(message => message.type === "block.accepted"));
  }
  if (kind === "read") h.wire.fail();
  if (kind === "decode") h.wire.bytes(new Uint8Array([0xff]));
  if (kind === "failed") h.wire.push('data: {"choices":[{"finish_reason":"length"}]}\n\n');
  await h.done;
  assert.equal(h.p.messages.at(-1).classification, "transient");
  assert.deepEqual(h.p.messages.at(-1).missingIds, kind === "network" ? ["17", "42", "108"] : ["42", "108"]);
});
for (const kind of ["cancel", "disconnect"]) test(`${kind} aborts without later posts and retains persisted accepted text`, async () => {
  const h = await setup({ useCache: true }); await h.start();
  // 真正的 IDB 提交是宏任务；等待可观察的 accepted。
  h.wire.push(delta("chat_completions", "17\t首句\n"));
  await waitFor(() => h.p.messages.some(message => message.type === "block.accepted"));
  const count = h.p.messages.length;
  if (kind === "cancel") h.p.onMessage.fire({ ...open(), type: "block.cancel", reason: "seek" }); else h.p.onDisconnect.fire();
  h.wire.push(delta("chat_completions", "42\t迟到\n")); await h.done;
  assert.equal(h.p.messages.length, count);
  assert.equal(h.requests[0].options.signal.aborted, true);
  const identity = await h.modules.cache.completeTranslationIdentity({ ...context, styleGuide: "语气自然" }, h.config);
  assert.deepEqual(plain(await h.cache.read(identity)), [{ id: "17", text: "首句" }]);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].outcome, "interrupted");
});
test("cache hydration can recover a committed row whose accepted event was lost", async () => {
  const h = await setup({ useCache: true });
  const attemptedEvents = [];
  h.p.postMessage = (message) => {
    attemptedEvents.push(message.type);
    throw new Error("browser receiver disappeared");
  };
  await h.start();
  h.wire.push(delta("chat_completions", "17\t已提交\n42\t未提交\n") + completed("chat_completions"));
  await h.done;

  const identity = await h.modules.cache.completeTranslationIdentity({ ...context, styleGuide: "语气自然" }, h.config);
  const relaunchedCache = h.modules.cache.createTranslationCacheCommit();
  assert.deepEqual(attemptedEvents, ["block.accepted"]);
  assert.deepEqual(plain(await relaunchedCache.read(identity)), [{ id: "17", text: "已提交" }]);
  assert.equal(h.records[0].reason, "port_disconnected");
  assert.equal(h.dispatches.length, 1);
});
test("changed provider identity fails before requesting; invalid first messages fail and disconnect once", async () => {
  const h = await setup(); await h.start({ ...open(), identity: { ...open().identity, model: "changed" } }); await h.done;
  assert.equal(h.requests.length, 0); assert.equal(h.p.messages[0].reason, "context_changed");
  assert.equal(h.p.messages[0].type, "block.failed");
  assert.equal(h.p.messages[0].classification, "transient");
  const bad = await setup(); await bad.start({ ...open(), expectedIds: ["17"] }); await bad.done;
  await waitFor(() => bad.records.length === 1);
  assert.equal(bad.p.messages[0].reason, "invalid_block"); assert.equal(bad.records.length, 1); assert.equal(bad.requests.length, 0);
});
test("invalid payloads preserve a valid fence; all validation rejects before transport", async () => {
  for (const invalid of [
    { ...open(), type: "block.cancel", reason: "not-open" },
    { ...open(), items: [] },
    { ...open(), items: Array.from({ length: 101 }, (_, id) => ({ id: String(id), text: "句" })), expectedIds: Array.from({ length: 101 }, (_, id) => String(id)) },
    { ...open(), expectedIds: ["17", "17", "108"] },
    { ...open(), contextBefore: [{ source: " " }] },
    { ...open(), contextBefore: [{ source: "source", translation: " " }] },
    { ...open(), contextBefore: [{ source: "source", translation: null }] },
    { ...open(), generation: -1 },
  ]) {
    const h = await setup(); await h.start(invalid); await h.done;
    assert.equal(h.p.messages[0].type, "block.failed");
    assert.equal(h.p.messages[0].reason, "invalid_block");
    if (invalid.generation >= 0) assert.equal(h.p.messages[0].blockId, "b42");
    await waitFor(() => h.records.length === 1);
    assert.equal(h.requests.length, 0); assert.equal(h.records.length, 1);
  }
});
test("a stale cancel only enters diagnostics; first-line deadline ignores queue time and bad lines", async () => {
  let release, options;
  const gate = new Promise(resolve => { release = resolve; });
  const h = await setup({ overrides: { transport: { async request(_url, _method, _snapshot, opts) { options = opts; await gate; await opts.beforeDispatch(); opts.onDispatch(); return h.wire.response; } } } });
  // 这个 transport 在派发前就挂起：直接开块，等 release 之后才可能装设 deadline。
  h.p.onMessage.fire(open()); await waitFor(() => options !== undefined);
  // 排队时间只占派发前总时限，不装设首行计时器；停在上限之下不触发回执。
  await h.time.tick(h.modules.executor.BLOCK_TIMEOUTS.prepareMs - 1000);
  assert.deepEqual([...h.time.timers.values()].map(timer => timer.ms), [h.modules.executor.BLOCK_TIMEOUTS.prepareMs]);
  assert.equal(h.p.messages.length, 0);
  release();
  // 覆盖 transport 的用例不经过默认派发钩子：prepare 计时器被撤下、首行与保护计时器装上即代表已派发。
  await waitFor(() => h.time.timers.size === 2);
  h.p.onMessage.fire({ ...open(), type: "block.cancel", planRevision: 6, reason: "old" });
  h.wire.push(delta("chat_completions", "unknown\t坏行\n")); await flush();
  await h.time.tick(h.modules.executor.BLOCK_TIMEOUTS.firstLineMs); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "first_line_timeout");
  assert.equal(options.signal.aborted, true);
  assert.equal(h.records[0].fenceDrops[0].reason, "stale_event");
  assert.equal(h.records[0].timing.dispatchedAt, 123000 + h.modules.executor.BLOCK_TIMEOUTS.prepareMs - 1000);
});
test("cancelling a block queued at a saturated endpoint leaves the next block free to dispatch", async () => {
  const { modules: { transport: transportModule } } = await loadModuleGraph({ modules: {
    transport: new URL("../../extension/src/background/provider_headers_transport.ts", import.meta.url),
  } });
  const hold = Promise.withResolvers();
  const physical = [], queued = [];
  const transport = transportModule.createProviderHeadersTransport({
    runtime: { runtime: { getURL: () => "moz-extension://fixture/" } },
    async fetcher(_url, { body }) {
      if (body === undefined) {
        physical.push("occupied");
        await hold.promise;
        return new Response();
      }
      const { items } = JSON.parse(JSON.parse(body).messages[1].content);
      physical.push(items[0].id);
      return Response.json({ choices: [{ message: { content: `${items[0].id}\t译文` } }] });
    },
  });
  const config = provider("chat_completions", "never");
  const occupants = Array.from({ length: 2 }, () => transport.request(config.endpoint, "POST",
    transportModule.providerSnapshot(config), { lane: "translation", signal: new AbortController().signal }));
  const overrides = { transport: {
    request(url, method, snapshot, options) {
      return transport.request(url, method, snapshot, { ...options, onStage(stage) {
        queued.push(stage);
        options.onStage(stage);
      } });
    },
  } };
  try {
    await waitFor(() => physical.length === 2);
    const cancelled = await setup({ mode: "never", overrides });
    cancelled.p.onMessage.fire(open());
    await waitFor(() => queued.length === 1);
    await cancelled.time.tick(cancelled.modules.executor.BLOCK_TIMEOUTS.prepareMs - 1);
    cancelled.p.onMessage.fire({ ...open(), type: "block.cancel", reason: "seek" });
    await settled(cancelled.done, "cancel must finish before either endpoint slot is released");
    await waitFor(() => cancelled.records.length === 1);
    const [{ outcome, reason, stage, upstreamAttempts }] = cancelled.records;
    assert.deepEqual({ outcome, reason, stage, upstreamAttempts },
      { outcome: "interrupted", reason: "seek", stage: "transport_queue", upstreamAttempts: [] });

    const next = await setup({ mode: "never", overrides });
    next.p.onMessage.fire({ ...open(), blockId: "replacement", expectedIds: ["99"], items: [{ id: "99", text: "次の文" }] });
    await waitFor(() => queued.length === 2);
    assert.deepEqual(physical, ["occupied", "occupied"]);
    hold.resolve();
    await settled(next.done, "releasing capacity must dispatch the replacement");
    assert.deepEqual(physical, ["occupied", "occupied", "99"]);
    assert.deepEqual(next.p.messages.at(-1).acceptedIds, ["99"]);
  } finally {
    hold.resolve();
    await Promise.all(occupants);
  }
});
for (const phase of ["initial", "repair"]) {
  test(`lowering context to zero before ${phase} dispatch prevents sending the stale payload`, async () => {
    let reads = 0;
    const h = await setup({ mode: "never", overrides: {
      readSettings: async () => ({ provider: provider("chat_completions", "never"), aiStyleGuide: "",
        aiContextCount: ++reads >= (phase === "initial" ? 2 : 3) ? 0 : 4 }),
    }, responses: () => Response.json({ choices: [{ message: { content: "17\t首句" } }] }) });
    await h.start();
    await h.done;
    assert.deepEqual(h.dispatches, phase === "initial" ? [] : [1]);
    assert.deepEqual(h.commits.map(({ id }) => id), phase === "initial" ? [] : ["17"]);
    assert.equal(h.p.messages.at(-1).type, "block.failed");
    assert.equal(h.p.messages.at(-1).reason, "context_changed");
  });
}

test("provider reconfiguration while queued fails transiently before actual dispatch", async () => {
  let reads = 0;
  const h = await setup({ overrides: { readSettings: async () => ({ provider: { ...provider(), model: ++reads === 1 ? "m" : "other" }, aiStyleGuide: "" }) } });
  await h.start(); await h.done;
  assert.equal(h.p.messages[0].type, "block.failed");
  assert.equal(h.p.messages[0].classification, "transient");
  assert.equal(h.p.messages[0].reason, "context_changed");
  assert.equal(h.records[0].requests.length, 0);
});
test("changing a custom header while the first request is queued dispatches no old-snapshot request", async () => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const arrived = new Promise(resolve => { entered = resolve; });
  let current = provider();
  const queued = [], physical = [];
  const h = await setup({ overrides: {
    readSettings: async () => ({ provider: plain(current), aiStyleGuide: "语气自然" }),
    transport: { async request(_url, _method, snapshot, options) {
      queued.push(snapshot); entered();
      await gate;
      await options.beforeDispatch();
      options.onDispatch();
      physical.push(snapshot);
      return new Response("", { headers: { "Content-Type": "text/event-stream" } });
    } },
  } });
  h.p.onMessage.fire(open());
  await arrived;
  assert.equal(queued[0].headers[0].value, "synthetic-header");
  current = { ...current, headers: [{ name: "X-Private", value: "rotated-header" }] };
  release();
  await waitFor(() => h.p.messages.at(-1)?.type === "block.failed");
  await h.done;
  assert.equal(physical.length, 0, "头值变化后不得派发旧快照");
  assert.equal(h.p.messages.at(-1).reason, "context_changed");
  assert.equal(h.p.messages.at(-1).classification, "transient");
  assert.equal(h.records[0].reason, "context_changed");
  assert.equal(h.records[0].stage, "before_dispatch");
  assert.equal(JSON.stringify(h.records[0]).includes("rotated-header"), false);
});
test("rotating the credential before a queued repair request sends no old-snapshot HTTP", async () => {
  let current = provider();
  let releaseRepair;
  const repairGate = new Promise(resolve => { releaseRepair = resolve; });
  const first = stream();
  const queued = [], physical = [];
  const h = await setup({ overrides: {
    readSettings: async () => ({ provider: plain(current), aiStyleGuide: "语气自然" }),
    transport: { async request(_url, _method, snapshot, options) {
      queued.push(snapshot);
      if (queued.length === 2) await repairGate;
      await options.beforeDispatch();
      options.onDispatch();
      physical.push(snapshot);
      return first.response;
    } },
  } });
  h.p.onMessage.fire(open());
  await waitFor(() => physical.length === 1);
  first.push(delta("chat_completions", "17\t首句\n") + completed("chat_completions"));
  first.end();
  await waitFor(() => queued.length === 2, "一次缺口修复请求未进入队列");
  current = { ...current, credential: "rotated-secret" };
  releaseRepair();
  await waitFor(() => h.p.messages.at(-1)?.type === "block.failed");
  await h.done;
  assert.equal(physical.length, 1, "修复请求变化后不得派发旧快照");
  assert.equal(physical[0].credential, "synthetic-secret");
  assert.equal(physical[0].headers.length, 1);
  assert.equal(physical[0].headers[0].name, "x-private");
  assert.equal(physical[0].headers[0].value, "synthetic-header");
  assert.equal(h.p.messages.at(-1).reason, "context_changed");
  assert.equal(h.p.messages.at(-1).classification, "transient");
  assert.equal(h.records[0].reason, "context_changed");
  assert.equal(h.records[0].stage, "before_dispatch");
  assert.equal(h.records[0].upstreamAttempts.length, 1);
  assert.equal(JSON.stringify(h.records[0]).includes("rotated-secret"), false);
});
test("cancel during pending commit suppresses the accepted event and later lines", async () => {
  let resolveCommit, entered = false;
  const cache = { async prepare() { return { commit() { entered = true; return new Promise(resolve => { resolveCommit = resolve; }); } }; } };
  const h = await setup({ overrides: { cache } }); await h.start();
  h.wire.push(delta("chat_completions", "17\t首句\n42\t中句\n")); await waitFor(() => entered);
  h.p.onMessage.fire({ ...open(), type: "block.cancel", reason: "seek" });
  resolveCommit({ ok: true }); await h.done;
  assert.deepEqual(h.p.messages, []); assert.equal(h.records.length, 1);
});
test("nonstream pending body cancels promptly; disconnect before open still records one interruption", async () => {
  const h = await setup({ mode: "never" }); await h.start();
  h.p.onMessage.fire({ ...open(), type: "block.cancel", reason: "seek" }); await h.done;
  assert.deepEqual(h.p.messages, []); assert.equal(h.wire.cancelled, true);
  assert.equal(h.records[0].upstreamAttempts[0].outcome, "cancelled");
  assert.equal(h.records[0].upstreamAttempts[0].usage.status, "missing");
  const early = await setup(); early.p.onDisconnect.fire(); await early.done;
  await waitFor(() => early.records.length === 1);
  assert.equal(early.records.length, 1); assert.equal(early.records[0].reason, "port_disconnected");
});
test("cache conflict publishes the retained first text and keeps the rejected body out of the render", async () => {
  const cache = { async prepare() { return { async commit() { return { ok: false, reason: "conflict", existingText: "先到正文" }; } }; } };
  const h = await setup({ overrides: { cache } }); await h.start();
  h.wire.push(delta("chat_completions", "17\t后到正文\n") + completed("chat_completions")); await h.done;
  const accepted = h.p.messages.filter(message => message.type === "block.accepted");
  assert.deepEqual(accepted.map(message => [message.id, message.text]), [["17", "先到正文"]]);
  // 已提交到缓存的首文算作接受，剩余缺口继续按有限修复处理。
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["42", "108"]);
  assert.equal(h.records[0].conflicts[0].existingText, "先到正文");
});
test("always rejects non-SSE while retaining the complete raw body without fallback", async () => {
  const h = await setup({ responses: () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(encoder.encode("第一段原文"));
    controller.enqueue(encoder.encode("第二段原文")); controller.close();
  } }), { headers: { "Content-Type": "text/plain" } }) });
  await h.start(); await h.done;
  assert.equal(h.p.messages.at(-1).reason, "non_sse_response");
  assert.equal(h.requests.length, 1);
  assert.equal(h.records[0].responses[0].body, "第一段原文第二段原文");
});
test("block languages override injected context and bind prompt, payload and cache identity", async () => {
  const h = await setup();
  await h.start({ ...open(), sourceLanguage: "en", targetLanguage: "ko" });
  h.wire.push(delta("chat_completions", "17\t한국어\n") + completed("chat_completions")); await h.done;
  const body = JSON.parse(h.requests[0].options.body), payload = JSON.parse(body.messages[1].content);
  assert.equal(payload.sourceLanguage, "en"); assert.equal(payload.targetLanguage, "ko");
  assert.ok(body.messages[0].content.includes("源语言：en"));
  assert.ok(body.messages[0].content.includes("目标语言：ko"));
  assert.equal(h.commits[0].identity.sourceLanguage, "en"); assert.equal(h.commits[0].identity.targetLanguage, "ko");
});
test("missing, empty and whitespace block language fields reject before provider access", async () => {
  for (const change of [{ sourceLanguage: undefined }, { targetLanguage: undefined }, { sourceLanguage: "" }, { targetLanguage: "  " }]) {
    const h = await setup(); await h.start({ ...open(), ...change });
    // 旧行为会开始请求；用取消收回该请求再断言，避免测试留下悬挂端口。
    if (h.requests.length) h.p.onMessage.fire({ ...open(), type: "block.cancel", reason: "fixture-cleanup" });
    await h.done;
    assert.equal(h.requests.length, 0);
    assert.equal(h.p.messages[0].reason, "invalid_block");
  }
});
test("4000 code points containing four-byte characters are accepted as a multi-cue block", async () => {
  const h = await setup({ mode: "never", responses: () => new Response(JSON.stringify({ choices: [{ message: { content: "17\t首句\n42\t次句" } }] })) });
  const items = [{ id: "17", text: "😀𠮷".repeat(1000) }, { id: "42", text: "𠮷😀".repeat(1000) }];
  await h.start({ ...open(), items, expectedIds: ["17", "42"] }); await h.done;
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42"]);
  assert.deepEqual(h.p.messages.at(-1).missingIds, []);
});
test("40000 bytes bounds userPayload and permits a larger complete request with a long style guide", async () => {
  const h = await setup({ mode: "never", overrides: { readSettings: async () => ({ provider: provider("chat_completions", "never"), aiStyleGuide: "tone ".repeat(390) }) },
    responses: () => new Response(JSON.stringify({ choices: [{ message: { content: "17\t首句\n42\t次句" } }] })) });
  const items = [{ id: "17", text: "猫".repeat(2000) }, { id: "42", text: "犬".repeat(2000) }];
  await h.start({ ...open(), items, expectedIds: ["17", "42"], contextBefore: [{ source: "前句", translation: "前".repeat(8800) }] }); await h.done;
  assert.equal(h.requests.length, 1);
  const body = JSON.parse(h.requests[0].options.body);
  assert.ok(Buffer.byteLength(body.messages[1].content) <= 40000);
  assert.ok(Buffer.byteLength(h.requests[0].options.body) > 40000);
  assert.deepEqual(h.p.messages.at(-1).acceptedIds, ["17", "42"]);
});
test("oversized userPayload including contextBefore still fails before transport", async () => {
  const h = await setup();
  await h.start({ ...open(), contextBefore: [{ source: "前句", translation: "前".repeat(14000) }] }); await h.done;
  assert.equal(h.requests.length, 0);
  assert.equal(h.p.messages[0].reason, "invalid_block");
});
test("an oversized repair payload preserves committed rows without another physical request", async () => {
  const text = "译".repeat(2600);
  const accepted = [{ id: "17", text }, { id: "42", text }];
  const h = await setup({ mode: "never", overrides: {
    readSettings: async () => ({ provider: provider("chat_completions", "never"), aiStyleGuide: "", aiContextCount: 4 }),
  }, responses: () => Response.json({
    choices: [{ message: { content: accepted.map((row) => `${row.id}\t${row.text}`).join("\n") } }],
  }) });
  const contextBefore = Array.from({ length: 2 }, (_, index) => ({ source: `前文 ${index}`, translation: "过".repeat(4500) }));
  await h.start({ ...open(), contextBefore });
  await h.done;
  const initial = JSON.parse(JSON.parse(h.requests[0].options.body).messages[1].content);
  const repair = { ...initial, items: initial.items.slice(2), acceptedTranslations: accepted };
  assert.ok(Buffer.byteLength(JSON.stringify(initial)) <= 40000);
  assert.ok(Buffer.byteLength(JSON.stringify(repair)) > 40000);
  assert.equal(h.dispatches.length, 1);
  assert.deepEqual(h.commits.map(({ id, text }) => ({ id, text })), accepted);
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["108"]);
  assert.equal(h.records[0].repair.skipped, "payload_too_large");
});
for (const outcome of ["completed", "failed"]) test(`consumer disconnect after ${outcome} keeps the terminal diagnostic outcome`, async () => {
  const h = await setup(outcome === "failed" ? { responses: () => new Response("unauthorized", { status: 401 }) } : {});
  const post = h.p.postMessage;
  h.p.postMessage = message => {
    post(message);
    if (message.type === "block.completed" || message.type === "block.failed") h.p.onDisconnect.fire();
  };
  await h.start();
  if (outcome === "completed") h.wire.push(delta("chat_completions", "17\t首句\n42\t次句\n108\t末句\n") + completed("chat_completions"));
  await h.done;
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].outcome, outcome);
});
test("transport context_changed maps to a transient block.failed", async () => {
  const h = await setup({ responses: () => { throw new h.providerTransport.ProviderTransportError("context_changed"); } });
  await h.start(); await h.done;
  assert.equal(h.requests.length, 1);
  assert.equal(h.p.messages[0].type, "block.failed");
  assert.equal(h.p.messages[0].reason, "context_changed");
  assert.equal(h.p.messages[0].classification, "transient");
});
test("unsupported transport headers map to user_action", async () => {
  const h = await setup({ responses: () => { throw new h.providerTransport.ProviderTransportError("headers_unsupported"); } });
  await h.start(); await h.done;
  assert.equal(h.p.messages[0].type, "block.failed");
  assert.equal(h.p.messages[0].reason, "headers_unsupported");
  assert.equal(h.p.messages[0].classification, "user_action");
});
test("auto fallback stops after a second stream capability error", async () => {
  const h = await setup({ mode: "auto", responses: count => count <= 2 ? new Response("stream unsupported", { status: 400 }) :
    new Response(JSON.stringify({ choices: [{ message: { content: "17\t不应请求" } }] })) });
  await h.start(); await h.done;
  assert.equal(h.requests.length, 2);
  assert.equal(JSON.parse(h.requests[0].options.body).stream, true);
  assert.equal("stream" in JSON.parse(h.requests[1].options.body), false);
  assert.equal(h.p.messages[0].type, "block.failed");
  assert.equal(h.p.messages[0].classification, "user_action");
  assert.equal(h.p.messages[0].reason, "configuration");
  assert.deepEqual(h.p.messages[0].missingIds, ["17", "42", "108"]);
});
test("a malformed first response triggers one repair request that only asks for missing ids", async () => {
  const first = stream(), second = stream();
  const h = await setup({ responses: count => count === 1 ? first.response : second.response });
  await h.start();
  first.push(delta("chat_completions", "这是解释行\n17\t首句\n") + completed("chat_completions"));
  await waitFor(() => h.requests.length === 2);
  const repairBody = JSON.parse(h.requests[1].options.body);
  const repairPayload = JSON.parse(repairBody.messages[1].content);
  assert.deepEqual(repairPayload.items.map(({ id }) => id), ["42", "108"]);
  assert.deepEqual(repairPayload.acceptedTranslations, [{ id: "17", text: "首句" }]);
  assert.ok(repairBody.messages[0].content.includes("只输出仍缺失 id 的行"));
  second.push(delta("chat_completions", "42\t中句\n108\t末句\n") + completed("chat_completions"));
  await h.done;
  assert.deepEqual(h.commits.map(x => x.id), ["17", "42", "108"]);
  assert.deepEqual(h.p.messages.at(-1).missingIds, []);
  assert.equal(h.records[0].outcome, "completed");
  assert.equal(h.records[0].repair.attempts, 1);
  assert.deepEqual(h.records[0].repair.recoveredIds, ["42", "108"]);
  // 未变化时修复请求照常派发，且仍是同一份凭证与头值快照。
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].snapshot.credential, "synthetic-secret");
  assert.equal(h.requests[1].snapshot.headers.length, 1);
  assert.equal(h.requests[1].snapshot.headers[0].name, "x-private");
  assert.equal(h.requests[1].snapshot.headers[0].value, "synthetic-header");
  // 首轮解释行只进归一丢弃计数，不伪装成 malformed。
  assert.equal(h.records[0].normalizedDropped, 1);
  assert.equal(h.records[0].counts.malformed, 0);
});
for (const name of ["translation-corrupt-token", "translation-untranslated-japanese"]) {
  test(`${name} fixture repairs only rejected rows`, async () => {
    const fixture = JSON.parse(readFileSync(new URL(`../../cases/invalid-output/${name}.json`, import.meta.url), "utf8"));
    const { response, expectedUntranslatedIds } = fixture;
    const items = fixture.items ?? fixture.expectedIds.map((id) => ({ id, text: `合成した字幕の例 ${id}` }));
    const expectedIds = items.map(({ id }) => id);
    const missingIds = expectedUntranslatedIds ?? expectedIds;
    const acceptedIds = expectedIds.filter((id) => !missingIds.includes(id));
    const message = response.choices[0].message;
    if (typeof message.content !== "string") message.content = JSON.stringify(message.content);

    const repairContent = missingIds.map((id) => `${id}\t修复译文 ${id}`).join("\n");
    const repair = { choices: [{ message: { content: repairContent } }] };
    const h = await setup({ mode: "never", responses: (count) => new Response(JSON.stringify(count === 1 ? response : repair)) });
    await h.start({ ...open(), items, expectedIds });
    await h.done;

    assert.equal(h.requests.length, 2);
    const repairPayload = JSON.parse(JSON.parse(h.requests[1].options.body).messages[1].content);
    assert.deepEqual(repairPayload.items.map(({ id }) => id), missingIds);
    assert.deepEqual(repairPayload.acceptedTranslations.map(({ id }) => id), acceptedIds.slice(0, 1));
    assert.deepEqual(h.commits.map(({ id }) => id), [...acceptedIds, ...missingIds]);
    assert.deepEqual(h.records[0].repair.recoveredIds, missingIds);
    assert.equal(h.records[0].counts.untranslated, expectedUntranslatedIds?.length ?? 0);
    if (!expectedUntranslatedIds) assert.ok(h.records[0].normalizedDropped > 0);
    assert.deepEqual(h.p.messages.at(-1).missingIds, []);
  });
}

test("Responses SSE repairs all cues after escaped row separators without committing contaminated text", async () => {
  const api = "responses", first = stream(), second = stream();
  const h = await setup({ api, responses: count => count === 1 ? first.response : second.response });
  await h.start();
  first.push(delta(api, "17\t首句\\") + delta(api, "n42\t中句\\n108\t末句") + completed(api));
  first.end();
  await waitFor(() => h.requests.length === 2);
  const firstRound = {
    commits: h.commits.map(({ id, text }) => ({ id, text })),
    accepted: h.p.messages.filter(({ type }) => type === "block.accepted").map(({ id, text }) => ({ id, text })),
  };
  const repairBody = h.requests[1].options.body;

  second.push(delta(api, "17\t首句上半\\n首句下半\n42\t中句\n108\t末句\n") + completed(api));
  second.end();
  await settled(h.done, "repair should complete after the second stream ends");

  const repairPayload = JSON.parse(JSON.parse(repairBody).input);
  assert.deepEqual({ ...firstRound, repairIds: repairPayload.items.map(({ id }) => id), acceptedTranslations: repairPayload.acceptedTranslations }, {
    commits: [], accepted: [], repairIds: ["17", "42", "108"], acceptedTranslations: [],
  });
  const translations = [{ id: "17", text: "首句上半\n首句下半" }, { id: "42", text: "中句" }, { id: "108", text: "末句" }];
  assert.deepEqual(h.commits.map(({ id, text }) => ({ id, text })), translations);
  assert.deepEqual(h.p.messages.filter(({ type }) => type === "block.accepted").map(({ id, text }) => ({ id, text })), translations);
  const { type, acceptedIds, missingIds } = h.p.messages.at(-1);
  assert.deepEqual({ type, acceptedIds, missingIds }, { type: "block.completed", acceptedIds: ["17", "42", "108"], missingIds: [] });
  assert.equal(h.requests.length, 2);
});
test("a repair response that is still malformed keeps the gaps and reports the repair attempt", async () => {
  const first = stream(), second = stream();
  const h = await setup({ responses: count => count === 1 ? first.response : second.response });
  await h.start();
  first.push(delta("chat_completions", "17\t首句\n") + completed("chat_completions"));
  await waitFor(() => h.requests.length === 2);
  second.push(delta("chat_completions", "还是坏行\n") + completed("chat_completions"));
  await h.done;
  assert.equal(h.requests.length, 2);
  assert.equal(h.records[0].outcome, "partial");
  assert.deepEqual(h.records[0].repair.missingBefore, ["42", "108"]);
  assert.deepEqual(h.records[0].repair.recoveredIds, []);
  assert.equal(h.records[0].repair.exhausted, true);
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["42", "108"]);
});
test("user_action and rate_limit failures never issue a repair request", async () => {
  for (const [status, body] of [[401, "auth"], [403, "forbidden"], [429, "busy"]]) {
    const h = await setup({ responses: () => new Response(body, { status }) });
    await h.start(); await h.done;
    assert.equal(h.requests.length, 1, `${status}`);
    assert.equal(h.records[0].repair, undefined);
    assert.equal(h.records[0].outcome, "failed");
  }
});
test("repair is bounded to one extra logical request", async () => {
  const first = stream(), second = stream();
  const h = await setup({ responses: count => count === 1 ? first.response : second.response });
  await h.start();
  first.push(delta("chat_completions", "坏行\n") + completed("chat_completions"));
  await waitFor(() => h.requests.length === 2);
  second.push(delta("chat_completions", "坏行二\n") + completed("chat_completions"));
  await h.done;
  assert.equal(h.requests.length, 2);
  assert.equal(h.records[0].repair.attempts, 1);
  assert.equal(h.records[0].repair.exhausted, true);
  assert.deepEqual(h.p.messages.at(-1).missingIds, ["17", "42", "108"]);
});
test("repair request is bounded by the first-line timeout", async () => {
  const first = stream();
  const stalled = () => new Response(new ReadableStream({ start() {} }), { headers: { "Content-Type": "text/event-stream" } });
  const h = await setup({ responses: count => count === 1 ? first.response : stalled() });
  await h.start();
  first.push(delta("chat_completions", "17\t首句\n") + completed("chat_completions"));
  await waitFor(() => h.requests.length === 2);
  await waitFor(() => [...h.time.timers.values()].some(timer => timer.ms === h.modules.executor.BLOCK_TIMEOUTS.firstLineMs));
  await h.time.tick(h.modules.executor.BLOCK_TIMEOUTS.firstLineMs);
  await h.done;
  assert.equal(h.p.messages.at(-1).reason, "first_line_timeout");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.records[0].repair.attempts, 1);
  assert.equal(h.requests[1].options.signal.aborted, true);
});
for (const mode of ["always", "never"]) test(`${mode}: wrapped JSON commits only normalized expected rows`, async () => {
  const rows = { translations: [
    { id: "42", text: "『中句』" }, { id: "17", text: "“首句🐈”" }, { id: "108", text: "末句\n第二行" },
    { id: "999", text: "越界" }, { id: "17", text: "重复" },
  ] };
  const content = `\uFEFF\`\`\`json\n${JSON.stringify(rows, null, 2)}\n\`\`\`\n`;
  const h = await setup({ mode, useCache: true, ...(mode === "never" ? {
    responses: () => Response.json({ choices: [{ message: { content } }] }),
  } : {}) });
  await h.start();
  if (mode === "always") {
    const split = content.indexOf("🐈");
    h.wire.push(delta("chat_completions", content.slice(0, split)));
    h.wire.push(delta("chat_completions", content.slice(split)) + completed("chat_completions"));
  }
  await h.done;
  const expected = [{ id: "17", text: "首句🐈" }, { id: "42", text: "中句" }, { id: "108", text: "末句\n第二行" }];
  const cacheId = await h.modules.cache.completeTranslationIdentity({ ...context, styleGuide: "语气自然" }, h.config);
  const cached = plain(await h.cache.read(cacheId)).sort((left, right) => Number(left.id) - Number(right.id));
  assert.deepEqual(cached, expected);
  assert.deepEqual(h.p.messages.filter(({ type }) => type === "block.accepted").map(({ id, text }) => ({ id, text })), expected);
  assert.deepEqual(h.p.messages.at(-1).missingIds, []);
  assert.equal(h.records[0].normalizedDropped, 2);
  assert.equal(h.dispatches.length, 1);
});

test("non-stream response over the byte cap fails as transient response_oversize without commits or a retry", async () => {
  let body = "";
  const h = await setup({ mode: "never", responses: () => new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }) });
  const limit = h.limits.MAX_TRANSLATION_RESPONSE_BYTES;
  body = "x".repeat(limit + 1);
  await h.start();
  await h.done;
  const last = h.p.messages.at(-1);
  assert.equal(last.type, "block.failed");
  assert.equal(last.reason, "response_oversize");
  assert.equal(last.classification, "transient");
  assert.deepEqual(last.missingIds, ["17", "42", "108"]);
  assert.equal(h.commits.length, 0, "an oversize body never commits rows");
  assert.equal(h.requests.length, 1, "the oversize response is not retried");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.records[0].reason, "response_oversize");
  assert.equal(h.records[0].responses[0].oversize, true);
  assert.ok(h.records[0].responses[0].body.length <= limit, "the stored body stays inside the cap");
});

test("stream accumulation over the byte cap fails as response_oversize without commits or a second physical request", async () => {
  const h = await setup({ mode: "always" });
  const limit = h.limits.MAX_TRANSLATION_RESPONSE_BYTES;
  await h.start();
  const line = "garbage-not-a-wire-line\n";
  const chunk = line.repeat(1000);
  let sent = 0;
  while (sent <= limit + chunk.length) { h.wire.push(delta("chat_completions", chunk)); sent += chunk.length; }
  try { h.wire.end(); } catch { /* 超限时桥已取消底层流，close 不是本用例观测对象。 */ }
  await h.done;
  const last = h.p.messages.at(-1);
  assert.equal(last.type, "block.failed");
  assert.equal(last.reason, "response_oversize");
  assert.equal(last.classification, "transient");
  assert.equal(h.p.messages.some((message) => message.type === "block.accepted"), false);
  assert.equal(h.commits.length, 0, "accumulated wire junk never commits rows");
  assert.equal(h.requests.length, 1, "the oversize response is not retried");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.records[0].responses[0].oversize, true);
  assert.ok(h.records[0].responses[0].body.length <= limit, "the stored body stays inside the cap");
});

test("block.open with missing or malformed sourceVersion is rejected before dispatch or commit", async () => {
  for (const bad of [undefined, "", "legacy-v1", "A".repeat(64), "a".repeat(63)]) {
    const h = await setup();
    const message = open();
    if (bad === undefined) delete message.sourceVersion;
    else message.sourceVersion = bad;
    h.p.onMessage.fire(message);
    await h.done;
    assert.equal(h.requests.length, 0, `invalid sourceVersion=${String(bad)} must not dispatch`);
    assert.equal(h.commits.length, 0, `invalid sourceVersion=${String(bad)} must not commit`);
    assert.equal(h.p.messages.at(-1).type, "block.failed");
    assert.equal(h.p.messages.at(-1).reason, "invalid_block");
    assert.equal(h.p.messages.at(-1).classification, "transient");
    assert.equal(h.records.length, 0);
  }
});
test("block.open validates optional source range against its contiguous planned cue ids", async () => {
  const valid = await setup({ mode: "never", responses: () => new Response(JSON.stringify({ choices: [{ message: { content: "17\t一\n18\t二\n19\t三" } }] })) });
  const message = open();
  message.items = ["17", "18", "19"].map(id => ({ id, text: `source-${id}` }));
  message.expectedIds = message.items.map(({ id }) => id);
  message.subtitleRange = { firstIndex: 17, lastIndex: 19, startMs: 25000, endMs: 34000 };
  await valid.start(message); await valid.done;
  assert.deepEqual(valid.records[0].subtitleRange, message.subtitleRange);

  const invalid = await setup();
  const bad = open();
  bad.subtitleRange = { firstIndex: 17, lastIndex: 19, startMs: 25000, endMs: 34000 };
  invalid.p.onMessage.fire(bad);
  await invalid.done;
  assert.equal(invalid.requests.length, 0);
  assert.equal(invalid.p.messages.at(-1).reason, "invalid_block");
});
const sseResponse = frames => new Response(`${frames.map(frame => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join("")}`, {
  headers: { "Content-Type": "text/event-stream" },
});
test("Chat streaming requests usage and records provider-reported zero token counts", async () => {
  const h = await setup({ responses: () => sseResponse([
    { choices: [{ delta: { content: "17\t一\n42\t二\n108\t三" } }] },
    { choices: [], usage: { prompt_tokens: 0, completion_tokens: 7, total_tokens: 7 } },
    "[DONE]",
  ]) });
  await h.start(); await h.done;
  assert.deepEqual(JSON.parse(h.requests[0].options.body).stream_options, { include_usage: true });
  assert.deepEqual(h.records[0].upstreamAttempts[0].usage, {
    status: "reported", inputTokens: 0, outputTokens: 7, totalTokens: 7,
  });
});
test("Responses streaming takes usage from response.completed and nonstream formats retain usage", async () => {
  const responsesStream = await setup({ api: "responses", responses: () => sseResponse([
    { type: "response.output_text.delta", delta: "17\t一\n42\t二\n108\t三" },
    { type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } },
  ]) });
  await responsesStream.start(); await responsesStream.done;
  assert.deepEqual(responsesStream.records[0].upstreamAttempts[0].usage, {
    status: "reported", inputTokens: 5, outputTokens: 0, totalTokens: 5,
  });

  for (const api of ["chat_completions", "responses"]) {
    const payload = api === "responses"
      ? { output_text: "17\t一\n42\t二\n108\t三", usage: { input_tokens: 0, output_tokens: 3, total_tokens: 3 } }
      : { choices: [{ message: { content: "17\t一\n42\t二\n108\t三" } }], usage: { prompt_tokens: 0, completion_tokens: 3, total_tokens: 3 } };
    const h = await setup({ api, mode: "never", responses: () => new Response(JSON.stringify(payload)) });
    await h.start(); await h.done;
    assert.deepEqual(h.records[0].upstreamAttempts[0].usage, {
      status: "reported", inputTokens: 0, outputTokens: 3, totalTokens: 3,
    });
  }
});
test("Chat usage option retries once without usage only for explicit 400/422 rejection", async () => {
  const h = await setup({ mode: "auto", responses: count => count === 1
    ? new Response("Unrecognized request argument: stream_options is unsupported", { status: 400 })
    : sseResponse([
      { choices: [{ delta: { content: "17\t一\n42\t二\n108\t三" } }] },
      "[DONE]",
    ]) });
  await h.start(); await h.done;
  assert.equal(h.requests.length, 2);
  assert.deepEqual(JSON.parse(h.requests[0].options.body).stream_options, { include_usage: true });
  assert.equal("stream_options" in JSON.parse(h.requests[1].options.body), false);
  assert.deepEqual(h.records[0].upstreamAttempts.map(({ usage, compatibilityFallback }) => ({ usage, compatibilityFallback })), [
    { usage: { status: "missing" }, compatibilityFallback: undefined },
    { usage: { status: "missing" }, compatibilityFallback: "chat_usage" },
  ]);
});
test("Chat usage compatibility fallback rejects generic invalid-parameter errors", async () => {
  const h = await setup({ responses: () => new Response("invalid stream_options value", { status: 400 }) });
  await h.start(); await h.done;
  assert.equal(h.requests.length, 1);
  assert.equal(h.records[0].upstreamAttempts[0].usage.status, "missing");
});
test("repair response echoing all block sentinels never leaks out-of-scope markers into subtitles or cache", async () => {
  const items = [
    { id: "12", text: "Hello." },
    { id: "13", text: "Hold steady." },
    { id: "14", text: "We should leave." },
    { id: "15", text: "No one noticed." },
  ];
  const h = await setup({
    mode: "never",
    responses: (count) => Response.json({
      choices: [{
        message: {
          content: count === 1
            ? "[[14]] 我们该走了。\n[[15]] 没人注意到。"
            : "[[12]] 你好。\n[[13]] 稳住。\n[[14]] 我们该走了。\n[[15]] 没人注意到。",
        },
      }],
    }),
  });
  await h.start({ ...open(), items, expectedIds: items.map(({ id }) => id) });
  await h.done;
  assert.equal(h.requests.length, 2);
  const byId = Object.fromEntries(h.commits.map(({ id, text }) => [id, text]));
  assert.deepEqual(byId, {
    "14": "我们该走了。",
    "15": "没人注意到。",
    "12": "你好。",
    "13": "稳住。",
  });
  assert.equal(h.commits.some(({ text }) => text.includes("[[")), false);
  const acceptedById = Object.fromEntries(
    h.p.messages.filter((m) => m.type === "block.accepted").map(({ id, text }) => [id, text]),
  );
  assert.deepEqual(acceptedById, byId);
  assert.deepEqual(h.p.messages.at(-1).missingIds, []);
});
