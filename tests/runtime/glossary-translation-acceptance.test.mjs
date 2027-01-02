import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const plain = value => structuredClone(value);
const sourceVersion = "a".repeat(64);
// Frozen issue #45 pre-change wire contract: deliberately not imported from production.
const baselineInstruction = [
  "1. 只翻译 items；contextBefore 只用于理解，不输出。",
  "2. 每个期待 id 最多产生一行；id 必须原样输出。",
  "3. 输出只能是 <id> + 一个真正的制表符（TAB） + <纯文本译文>（示例：<id>\t你好。）；不要用空格、冒号或其他字符分隔；不带 Markdown、标题、解释、思考过程、代码围栏或 JSON 包装。",
  "4. 译文正文中的实际换行编码为两个字符 \\n；正文里的实际制表符替换为空格（行首分隔符除外）；实际 LF 只能作为行边界。",
  "5. 不因某条 cue 无法翻译而改写其他行；流结束前不输出汇总对象。",
  "6. 译文使用目标语言；必要的人名、专名和拟声词可以按语义保留。",
  "7. 按输入 items 的顺序输出各行。",
].join("\n") + "\n源语言：es\n目标语言：ko\n语气自然";
const items = [{ id: "17", text: "Álvaro dice: «Hola» 🐈." }, { id: "42", text: "No vemos a Nairobi." }];
const contextBefore = [{ source: "Antes habló María.", translation: "앞서 마리아가 말했어요." }];
function open(changes = {}) {
  return { type: "block.open", contextKey: "netflix:42", generation: 4, planRevision: 7, blockId: "glossary-block",
    mediaId: "netflix:42", sourceTrackKey: "actual-es", sourceVersion, sourceLanguage: "es", targetLanguage: "ko",
    identity: { providerId: "fixture", model: "m", modelParametersKey: "{}" },
    items: plain(items), expectedIds: ["17", "42"], contextBefore: plain(contextBefore), ...changes };
}
function event() {
  const listeners = new Set();
  return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    fire: value => { for (const fn of [...listeners]) fn(value); } };
}
function response(api, mode, text) {
  if (mode === "never") return Response.json(api === "responses" ? { output_text: text } : { choices: [{ message: { content: text } }] });
  const delta = api === "responses" ? { type: "response.output_text.delta", delta: text } : { choices: [{ delta: { content: text } }] };
  const completed = api === "responses" ? JSON.stringify({ type: "response.completed" }) : "[DONE]";
  return new Response(`data: ${JSON.stringify(delta)}\n\ndata: ${completed}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}
async function setup({ api = "chat_completions", mode = "never", enabled, inference = false, realGlossary = enabled !== undefined,
  responses = ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"], settings, deps = {}, graphModules = {}, realDiagnostics = false, rawCapture = true,
  cacheMode = "local" } = {}) {
  const { modules } = await loadModuleGraph({ modules: {
    executor: new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url),
    cache: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    ...(realGlossary ? { glossaryService: new URL("../../extension/src/background/glossary_service.ts", import.meta.url) } : {}),
    ...(realDiagnostics ? { diagnostics: new URL("../../extension/src/background/diagnostics_service.ts", import.meta.url),
      blockRecord: new URL("../../extension/src/background/translation_block_record.ts", import.meta.url) } : {}),
    ...graphModules,
  }, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange,
    Date: class extends Date { static now() { return 123000; } } } });
  const provider = { id: "fixture", model: "m", apiKind: api, streamMode: mode,
    endpoint: `https://fixture.invalid/v1/${api === "responses" ? "responses" : "chat/completions"}`,
    credential: "synthetic-secret", headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null } };
  const records = [], requests = [], messages = [], timers = new Map();
  let nextTimer = 0;
  const clock = { now: () => 123000, setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } };
  const port = () => ({ onMessage: event(), onDisconnect: event(), postMessage: message => messages.push(plain(message)), disconnect() {} });
  const storageListeners = new Set();
  const glossaryState = { enabled: enabled !== false, inference, setInference(value) {
    this.inference = value;
    for (const listener of storageListeners) listener({ aiGlossaryInferenceEnabled: { newValue: value } }, "local");
  } };
  const makeGlossary = () => modules.glossaryService.createGlossaryService({
    runtime: { runtime: { lastError: null }, storage: { onChanged: { addListener: fn => storageListeners.add(fn) } },
      permissions: { contains(_query, callback) { callback(false); } } },
    settings: { read: async defaults => ({ ...defaults, aiGlossaryEnabled: glossaryState.enabled,
      aiGlossaryInferenceEnabled: glossaryState.inference, aiGlossarySources: ["wikidata"] }) },
  });
  const service = realGlossary ? makeGlossary() : undefined;
  let diagnostics, capture;
  if (realDiagnostics) {
    diagnostics = modules.diagnostics.createDiagnosticsService({ runtime: {
      runtime: { lastError: null, sendMessage(_message, callback) { callback?.(); } },
      storage: { local: { get(defaults, callback) { callback({ ...defaults, __raw_capture_enabled__: rawCapture }); },
        set(_values, callback) { callback(); } } },
    } });
    await diagnostics.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: rawCapture });
    capture = modules.blockRecord.createTranslationBlockRecord(diagnostics);
  }
  const executor = modules.executor.createTranslationBlockExecutor({
    readSettings: settings ?? (async () => ({ provider: plain(provider), aiStyleGuide: "语气自然", aiContextCount: 4 })),
    resolveContext: async block => ({ mediaId: block.mediaId, sourceTrackKey: block.sourceTrackKey, sourceVersion: block.sourceVersion, subtitleRange: null }),
    transport: { async request(url, method, snapshot, options) {
      await options.beforeDispatch?.();
      options.onDispatch();
      requests.push({ url, method, snapshot: plain(snapshot), body: options.body });
      return typeof responses === "function" ? responses(requests.at(-1), requests.length, api, mode)
        : response(api, mode, responses[requests.length - 1] ?? "");
    } },
    cache: modules.cache.createTranslationCacheCommit({ settings: { mode: cacheMode } }),
    records: { async start(record) { return capture ? capture.start(record) : { id: 1, generation: 0, capturesRaw: () => true }; },
      async finish(handle, record) { records.push(plain(record)); await capture?.finish(handle, record); } },
    clock, ...(service ? { glossary: service } : {}), ...deps,
  });
  return { modules, provider, records, requests, messages, clock, timers, service, makeGlossary, glossaryState, diagnostics,
    async run(block = open()) { const p = port(); const done = executor.runBlockPort(p); p.onMessage.fire(block); await done; } };
}
function baselineBody(api, mode, repair = false) {
  const payload = { sourceLanguage: "es", targetLanguage: "ko", contextBefore, items: repair ? [items[1]] : items,
    ...(repair ? { acceptedTranslations: [{ id: "17", text: "안녕하세요." }] } : {}) };
  const instruction = baselineInstruction + (repair ? "\n本次是修复请求：只输出仍缺失 id 的行（42），不要重复已接受的 id，不要解释或包装。" : "");
  return JSON.stringify({ model: "m", ...(api === "responses" ? { instructions: instruction, input: JSON.stringify(payload) }
    : { messages: [{ role: "system", content: instruction }, { role: "user", content: JSON.stringify(payload) }] }),
  ...(mode === "always" ? { stream: true } : {}), ...(mode === "always" && api === "chat_completions" ? { stream_options: { include_usage: true } } : {}) });
}
function payload(body) { const parsed = JSON.parse(body); return JSON.parse(parsed.input ?? parsed.messages[1].content); }
function entry(entityId, source, target, aliases = [], language = "es") {
  return { entityId, kind: "character", names: {
    [language]: { label: source, aliases, source: "wikidata" }, ...(target !== undefined ? { ko: { label: target, source: "wikidata" } } : {}),
  } };
}
function glossary(entries) {
  return { read: async () => ({ workId: "wikidata:Q45", title: "La casa de papel", entries: plain(entries) }),
    saveModel: async () => assert.fail("complete bilingual names must not require model supplementation") };
}
async function localTerm(service, changes = {}) {
  const base = { type: "glossary", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko" };
  await service.handle({ ...base, action: "select", title: "La casa de papel" });
  return service.handle({ ...base, action: "upsert", entityId: "Q17", source: "Álvaro", ...changes });
}

const inferenceStore = { store: new URL("../../extension/src/background/glossary_store.ts", import.meta.url) };
const inferenceWork = { type: "glossary", mediaId: "netflix:42", workId: "wikidata:Q45", sourceLanguage: "ja", targetLanguage: "zh" };
async function seedInferenceWork(store) {
  const { workId, mediaId } = inferenceWork;
  await store.bind(mediaId, { workId, title: "Cast" }, true);
  const generation = (await store.work(workId)).generation;
  await store.refresh([{ workId, source: "wikidata", language: "zh", fetchedAt: 1, title: "Cast", entries: [
    { entityId: "Q17", kind: "character", bridgeNames: [{ text: "Akira", source: "wikidata" }], name: { label: "阿基拉", source: "wikidata" } },
    { entityId: "Q18", kind: "character", bridgeNames: [{ text: "Rin", source: "wikidata" }], name: { label: "琳", source: "wikidata" } },
  ] }], generation);
}
const inferenceBlock = (blockId, sourceTrackKey, items) => open({ blockId, sourceTrackKey, items,
  sourceLanguage: "ja", targetLanguage: "zh", expectedIds: items.map(item => item.id), contextBefore: [] });

test("subtitle inference is asynchronous, verifies speaker evidence, scopes hits, and exposes review only to the editor", async () => {
  let release, saved = false;
  const held = new Promise(resolve => { release = resolve; });
  const h = await setup({ enabled: true, inference: true, graphModules: inferenceStore, responses: async ({ body }) => {
    const sent = payload(body);
    if (sent.roles) {
      await held;
      return response("chat_completions", "never", JSON.stringify([
        { id: "Q17", source: "アキラ", kind: "character", cueIds: ["17"] },
        { id: "Q18", source: "凛", kind: "character", cueIds: ["18"] },
        { id: null, source: "月の社", kind: "org", cueIds: ["17", "18"] },
        { id: null, source: "先生", kind: "person", cueIds: ["17", "18"] },
        { id: null, source: "捏造組織", kind: "org", cueIds: ["17", "18"] },
      ]));
    }
    return response("chat_completions", "never", sent.items.map(({ id }) => `${id}\t阿基拉来了。`).join("\n"));
  } });
  await seedInferenceWork(h.modules.store);
  const persist = h.service.saveInference;
  h.service.saveInference = async (...args) => { await persist(...args); saved = true; };
  const first = inferenceBlock("first-inference", "ja-actual", [{ id: "17", text: "（アキラ）先生、「月の社」に来て。" },
    { id: "18", text: "凛：先生も月の社へ行くの？" }]);
  await h.run(first);
  assert.equal(h.messages.at(-1).type, "block.completed");
  await waitForCondition(() => h.requests.some(({ body }) => payload(body).roles), "the background inference request did not dispatch");
  assert.equal(h.requests.length, 2);
  const inferenceRequest = payload(h.requests[1].body);
  assert.deepEqual(inferenceRequest.roles, [{ id: "Q17", names: ["Akira"] }, { id: "Q18", names: ["Rin"] }]);
  assert.deepEqual(inferenceRequest.items, first.items);
  assert.equal(inferenceRequest.contextBefore, undefined);
  assert.equal(h.records[0].upstreamAttempts.length, 1);
  assert.equal(saved, false);
  release();
  await waitForCondition(() => saved, "verified and unverified evidence did not persist");
  const { view } = await h.service.handle({ ...inferenceWork, action: "readWork" });
  assert.deepEqual(plain(view.inferenceCandidates.map(({ source, confidence }) => [source, confidence])),
    [["アキラ", "verified"], ["月の社", "candidate"], ["凛", "candidate"]]);
  assert.ok(view.entries.every(entry => !entry.names.ja));
  const playback = await h.service.handle({ ...inferenceWork, action: "read", workId: undefined }, false);
  assert.equal(playback.view.inferenceCandidates, undefined);
  await h.run(inferenceBlock("ordinary-mention", "ja-actual", [{ id: "30", text: "アキラと凛を見た。" }]));
  assert.equal(payload(h.requests.at(-1).body).glossary, undefined);
  await h.run(inferenceBlock("scoped-speaker", "ja-actual", [{ id: "40", text: "（アキラ）おはよう。" }]));
  assert.equal(payload(h.requests.at(-1).body).glossary, undefined, "verified candidates remain review-only until acceptance");
  await h.run(inferenceBlock("other-track", "ja-other", [{ id: "50", text: "（アキラ）こんばんは。" }]));
  assert.equal(payload(h.requests.at(-1).body).glossary, undefined);
  const reject = view.inferenceCandidates.find(candidate => candidate.source === "アキラ");
  assert.equal((await h.service.handle({ ...inferenceWork, action: "rejectInference", candidateId: reject.candidateId }, false)).ok, false);
  assert.equal((await h.service.handle({ ...inferenceWork, action: "rejectInference", candidateId: reject.candidateId })).ok, true);
  const accept = view.inferenceCandidates.find(candidate => candidate.source === "月の社");
  const accepted = await h.service.handle({ ...inferenceWork, action: "acceptInference", candidateId: accept.candidateId, target: "月之社" });
  assert.deepEqual(plain(accepted.view.entries.find(entry => entry.custom).names),
    { ja: { source: "user", label: "月の社" }, zh: { source: "user", label: "月之社" } });
  assert.deepEqual(plain(accepted.view.inferenceCandidates.map(({ source }) => source)), ["凛"]);
  assert.equal(h.requests.filter(({ body }) => payload(body).roles).length, 1);
});

test("disabling subtitle inference aborts the pending request and leaves the next subtitle independent", async () => {
  let release, providerSignal, saveCalls = 0;
  const held = new Promise(resolve => { release = resolve; });
  const h = await setup({ enabled: true, inference: true, graphModules: inferenceStore, deps: { transport: { async request(_url, _method, _snapshot, options) {
    await options.beforeDispatch();
    options.onDispatch();
    const sent = payload(options.body);
    if (sent.roles) {
      providerSignal = options.signal;
      await held;
      return response("chat_completions", "never", '[{"id":"Q17","source":"アキラ","kind":"character","cueIds":["17"]}]');
    }
    return response("chat_completions", "never", sent.items.map(({ id }) => `${id}\t你好。`).join("\n"));
  } } } });
  await seedInferenceWork(h.modules.store);
  const persist = h.service.saveInference;
  h.service.saveInference = async (...args) => { saveCalls++; await persist(...args); };
  await h.run(inferenceBlock("running", "ja-actual", [{ id: "17", text: "（アキラ）おはよう。" }]));
  await waitForCondition(() => providerSignal, "the model request did not start");
  h.glossaryState.setInference(false);
  assert.equal(providerSignal.aborted, true);
  release();
  await h.run(inferenceBlock("disabled", "ja-actual", [{ id: "18", text: "（アキラ）またね。" }]));
  assert.equal(h.messages.at(-1).type, "block.completed");
  assert.equal(saveCalls, 0);
  assert.equal((await h.service.handle({ ...inferenceWork, action: "readWork" })).view.inferenceCandidates, undefined);
});

test("concurrent Spanish-to-Korean blocks supplement a missing target once and persist it for subsequent dispatches", async () => {
  let releaseModel;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  let modelRequests = 0, completedModel = false;
  const h = await setup({ realGlossary: true, responses: async ({ body }) => {
    const sent = payload(body);
    if (sent.items[0].id === "Q17") {
      modelRequests++;
      await modelGate;
      assert.equal(sent.sourceLanguage, "es");
      assert.equal(sent.targetLanguage, "ko");
      assert.deepEqual(sent.items, [{ id: "Q17", source: "Álvaro" }]);
      return response("chat_completions", "never", '[{"id":"Q17","target":"알바로"}]');
    }
    if (completedModel) assert.deepEqual(sent.glossary, [{ source: "Álvaro", target: "알바로" }]);
    else assert.equal(Object.hasOwn(sent, "glossary"), false);
    return response("chat_completions", "never", sent.items.map(({ id }) => `${id}\t그가 기다려요.`).join("\n"));
  } });
  await localTerm(h.service);
  const first = h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }], expectedIds: ["17"], contextBefore: [] }));
  const second = h.run(open({ blockId: "second", items: [{ id: "42", text: "Álvaro espera." }], expectedIds: ["42"], contextBefore: [] }));
  await Promise.all([first, second]);
  await waitForCondition(() => modelRequests === 1, "first target supplementation did not dispatch");
  assert.equal(h.messages.filter(({ type }) => type === "block.completed").length, 2,
    "ordinary subtitles finish before the background model response");
  releaseModel();
  await waitForCondition(() => h.records.length === 2, "supplementation did not settle the block diagnostics");
  completedModel = true;
  assert.equal(modelRequests, 1);
  const persisted = await h.makeGlossary().read("netflix:42", "es", "ko");
  assert.deepEqual(plain(persisted.entries[0].names.ko), { label: "알바로", source: "llm" });
  await h.run(open({ blockId: "third", items: [{ id: "108", text: "Álvaro vuelve." }], expectedIds: ["108"], contextBefore: [] }));
  assert.equal(modelRequests, 1);
  assert.equal(h.requests.length, 4, "one supplement and three ordinary translations");
  assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id }) => id).sort(), ["108", "17", "42"]);
});

test("a user target entered while supplementation is in flight wins persistence and subsequent dispatch", async () => {
  let releaseModel, modelRequests = 0;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  const h = await setup({ realGlossary: true, responses: async ({ body }) => {
    const sent = payload(body);
    if (sent.items[0].id === "Q17") {
      modelRequests++;
      await modelGate;
      return response("chat_completions", "never", '[{"id":"Q17","target":"늦은 모델 이름"}]');
    }
    if (sent.items[0].id === "17") assert.equal(Object.hasOwn(sent, "glossary"), false);
    else assert.deepEqual(sent.glossary, [{ source: "Álvaro", target: "사용자 이름" }]);
    return response("chat_completions", "never", `${sent.items[0].id}\t그가 왔어요.\n`);
  } });
  await localTerm(h.service);
  await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  await waitForCondition(() => modelRequests === 1, "background model request did not dispatch");
  await h.service.handle({ type: "glossary", action: "upsert", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", entityId: "Q17", target: "사용자 이름" });
  releaseModel();
  await waitForCondition(() => h.records.length === 1, "background model request did not finish");
  const stored = await h.makeGlossary().read("netflix:42", "es", "ko");
  assert.deepEqual(plain(stored.entries[0].names.ko), { label: "사용자 이름", source: "user" });
  await h.run(open({ blockId: "after-edit", items: [{ id: "108", text: "Álvaro llega." }], expectedIds: ["108"], contextBefore: [] }));
  assert.equal(h.requests.length, 3);
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

test("switching works before repair cannot reuse a shared entity id's new-work glossary in the old block", async () => {
  const h = await setup({ realGlossary: true, responses: async ({ body }, index) => {
    const sent = payload(body);
    if (index === 1) {
      assert.deepEqual(sent.glossary, [{ source: "Álvaro", target: "첫 이름" }]);
      const base = { type: "glossary", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko" };
      await h.service.handle({ ...base, action: "select", title: "Another work" });
      await h.service.handle({ ...base, action: "upsert", entityId: "Q17", source: "Álvaro", target: "다른 작품 이름" });
      return response("chat_completions", "never", "17\t첫 이름가 인사했어요.\n");
    }
    assert.equal(Object.hasOwn(sent, "glossary"), false);
    return response("chat_completions", "never", "42\t그가 기다려요.\n");
  } });
  await localTerm(h.service, { target: "첫 이름" });
  await h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Álvaro espera." }], contextBefore: [] }));
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17", "42"]);
  assert.equal((await h.makeGlossary().read("netflix:42", "es", "ko")).entries[0].seenAt, undefined);
});

test("editing a local term changes the next new request without rewriting accepted translations", async () => {
  const h = await setup({ realGlossary: true, responses: ({ body }) => {
    const sent = payload(body);
    return response("chat_completions", "never", `${sent.items[0].id}\t${sent.glossary[0].target}가 왔어요.`);
  } });
  await localTerm(h.service, { target: "첫 이름" });
  await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  await h.service.handle({ type: "glossary", action: "upsert", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", entityId: "Q17", target: "새 이름" });
  await h.run(open({ blockId: "new-block", items: [{ id: "108", text: "Álvaro llega otra vez." }], expectedIds: ["108"], contextBefore: [] }));
  assert.deepEqual(h.requests.map(({ body }) => payload(body).glossary[0].target), ["첫 이름", "새 이름"]);
  assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id, text }) => ({ id, text })),
    [{ id: "17", text: "첫 이름가 왔어요." }, { id: "108", text: "새 이름가 왔어요." }]);
});

for (const action of ["edit", "disable"]) test(`${action} while queued is reflected in the next actual provider dispatch`, async () => {
  let enter, release;
  const queued = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const physical = [];
  const h = await setup({ realGlossary: true, deps: { transport: { async request(_url, _method, _snapshot, options) {
    enter();
    await gate;
    await options.beforeDispatch();
    options.onDispatch();
    physical.push(options.body);
    return response("chat_completions", "never", "17\t새 이름가 왔어요.\n");
  } } } });
  await localTerm(h.service, { target: "첫 이름" });
  const running = h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  await queued;
  try {
    if (action === "disable") h.glossaryState.enabled = false;
    else await h.service.handle({ type: "glossary", action: "upsert", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", entityId: "Q17", target: "새 이름" });
  } finally { release(); }
  await running;
  assert.equal(physical.length, 1);
  const sent = payload(physical[0]);
  if (action === "disable") assert.equal(Object.hasOwn(sent, "glossary"), false);
  else assert.deepEqual(sent.glossary, [{ source: "Álvaro", target: "새 이름" }]);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17"]);
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

test("a refused public-data refresh leaves ordinary initial and repair translation byte-identical", async () => {
  const h = await setup({ realGlossary: true, responses: ["17\t안녕하세요.\n", "42\t나이로비는 안 보여요.\n"] });
  const selected = await h.service.handle({ type: "glossary", action: "select", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", qid: "Q45" });
  assert.equal(selected.ok, false);
  assert.equal(selected.errorCode, "permission");
  await h.run();
  assert.deepEqual(Buffer.from(h.requests[0].body), Buffer.from(baselineBody("chat_completions", "never")));
  assert.deepEqual(Buffer.from(h.requests[1].body), Buffer.from(baselineBody("chat_completions", "never", true)));
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

for (const failure of ["reject", "timeout"]) test(`a local glossary read ${failure} degrades without rejecting or retrying translation`, async () => {
  let reads = 0;
  const h = await setup({ deps: { glossary: { read: async () => {
    if (++reads !== 1) return { workId: "", title: "", entries: [] };
    if (failure === "reject") throw new Error("storage_unavailable");
    return new Promise(() => {});
  }, saveModel: async () => assert.fail("empty glossary must not save a model name") } } });
  const running = h.run();
  if (failure === "timeout") {
    await waitForCondition(() => [...h.timers.values()].some(timer => timer.ms === 500), "bounded glossary-read timeout was not installed");
    const [id, timer] = [...h.timers].find(([, value]) => value.ms === 500);
    h.timers.delete(id);
    timer.fn();
  }
  await running;
  assert.equal(h.requests.length, 1);
  assert.deepEqual(Buffer.from(h.requests[0].body), Buffer.from(baselineBody("chat_completions", "never")));
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

for (const invalid of ['[{"id":"Q999","target":"알바로"}]', '[{"id":"Q17","target":"알바로"},{"id":"Q17","target":"다른 이름"}]',
  JSON.stringify([{ id: "Q17", target: "한".repeat(257) }]), " ".repeat(17000) + '[{"id":"Q17","target":"알바로"}]']) {
  test(`invalid target supplementation (${invalid.length} bytes/chars) does not persist terms or retry on later blocks`, async () => {
    let modelRequests = 0;
    const h = await setup({ realGlossary: true, responses: ({ body }) => {
      const sent = payload(body);
      if (sent.items[0].id === "Q17") { modelRequests++; return response("chat_completions", "never", invalid); }
      assert.equal(Object.hasOwn(sent, "glossary"), false);
      return response("chat_completions", "never", `${sent.items[0].id}\t그가 기다려요.\n`);
    } });
    await localTerm(h.service);
    await h.run(open({ items: [{ id: "17", text: "Álvaro espera." }], expectedIds: ["17"], contextBefore: [] }));
    await waitForCondition(() => h.records.length === 1, "invalid supplementation did not settle");
    await h.run(open({ blockId: "later", items: [{ id: "108", text: "Álvaro vuelve." }], expectedIds: ["108"], contextBefore: [] }));
    assert.equal(modelRequests, 1);
    assert.equal(h.requests.length, 3);
    assert.equal((await h.makeGlossary().read("netflix:42", "es", "ko")).entries[0].names.ko, undefined);
    assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id }) => id), ["17", "108"]);
  });
}

for (const action of ["delete", "disable"]) test(`${action} after a completed block clears glossary injection on the next request`, async () => {
  const h = await setup({ realGlossary: true, responses: ({ body }) => {
    const sent = payload(body);
    return response("chat_completions", "never", `${sent.items[0].id}\t알바로가 왔어요.`);
  } });
  await localTerm(h.service, { target: "알바로" });
  await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  if (action === "disable") h.glossaryState.enabled = false;
  else await h.service.handle({ type: "glossary", action: "delete", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", entityId: "Q17" });
  await h.run(open({ blockId: "new-block", items: [{ id: "108", text: "Álvaro llega otra vez." }], expectedIds: ["108"], contextBefore: [] }));
  assert.equal(h.requests.length, 2);
  assert.equal(Object.hasOwn(payload(h.requests[1].body), "glossary"), false);
  assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id }) => id), ["17", "108"]);
});

function paddedContext(block, bytes) {
  const empty = [{ source: "Antes.", translation: "" }];
  const fixed = Buffer.byteLength(JSON.stringify({ sourceLanguage: block.sourceLanguage, targetLanguage: block.targetLanguage,
    contextBefore: empty, items: block.items }));
  return [{ source: "Antes.", translation: "x".repeat(bytes - fixed) }];
}

test("injection skips a large hit but keeps a later smaller hit inside the UTF-8 request cap", async () => {
  const block = open({ items: [{ id: "17", text: "Álvaro y Ann esperan." }], expectedIds: ["17"] });
  block.contextBefore = paddedContext(block, 39900);
  const h = await setup({ responses: ["17\t앤은 기다려요.\n"], deps: { glossary: glossary([
    entry("Q17", "Álvaro", "한".repeat(256)), entry("Q42", "Ann", "앤"),
  ]) } });
  await h.run(block);
  assert.equal(h.requests.length, 1);
  const sent = payload(h.requests[0].body);
  assert.deepEqual(sent.glossary, [{ source: "Ann", target: "앤" }]);
  assert.equal(sent.contextBefore[0].translation, block.contextBefore[0].translation);
  assert.ok(Buffer.byteLength(JSON.stringify(sent)) <= 40000);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17"]);
});

test("a repair near the byte cap preserves glossary terms and drops lower-priority accepted context", async () => {
  const block = open({ items: [{ id: "17", text: "Álvaro espera." }, { id: "42", text: "Todos miran." }] });
  block.contextBefore = paddedContext(block, 39680);
  const h = await setup({ responses: [`17\t${"a".repeat(180)}\n`, "42\t모두 바라봐요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "한".repeat(80))]) } });
  await h.run(block);
  assert.equal(h.requests.length, 2);
  const initial = payload(h.requests[0].body);
  assert.equal(initial.glossary[0].target, "한".repeat(80));
  const repair = payload(h.requests[1].body);
  assert.deepEqual(repair.glossary, initial.glossary);
  assert.deepEqual(repair.items, [{ id: "42", text: "Todos miran." }]);
  assert.deepEqual(repair.contextBefore, initial.contextBefore);
  assert.deepEqual(repair.acceptedTranslations, []);
  assert.ok(h.requests.every(({ body }) => Buffer.byteLength(JSON.stringify(payload(body))) <= 40000));
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17", "42"]);
});

for (const api of ["chat_completions", "responses"]) test(`${api}: an effective empty glossary has the same initial and repair bytes as disabled`, async () => {
  const h = await setup({ api, responses: ["17\t안녕하세요.\n", "42\t나이로비는 안 보여요.\n"],
    deps: { glossary: glossary([]) } });
  await h.run();
  assert.deepEqual(Buffer.from(h.requests[0].body), Buffer.from(baselineBody(api, "never")));
  assert.deepEqual(Buffer.from(h.requests[1].body), Buffer.from(baselineBody(api, "never", true)));
});

for (const api of ["chat_completions", "responses"]) test(`${api}: only source-side Latin label/alias/context hits reach the provider`, async () => {
  const terms = [entry("Q1", "Ana", "교수", ["Profesora"]), entry("Q2", "Ann", "앤"),
    entry("Q3", "Berlín", "베를린"), entry("Q4", "Nairobi", "나이로비"), entry("Q5", "Álvaro", "알바로")];
  const h = await setup({ api, deps: { glossary: glossary(terms) } });
  await h.run(open({ items: [{ id: "17", text: "La Profesora saluda a ÁLVARO; Anne, joann, Ann2 y _Ann miran." },
    { id: "42", text: "Todos esperan." }], contextBefore: [{ source: "Ann dijo: hola.", translation: "나이로비" }] }));
  const injected = payload(h.requests[0].body).glossary;
  assert.deepEqual(injected.map(({ target }) => target).sort(), ["교수", "앤", "알바로"].sort());
  assert.equal(JSON.stringify(injected).includes("베를린"), false, "off-block characters must not leak into the prompt");
  assert.equal(JSON.stringify(injected).includes("나이로비"), false, "translated context is not original-language evidence");
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

test("Latin name boundaries do not match names embedded in other words, numbers or identifiers", async () => {
  const h = await setup({ deps: { glossary: glossary([entry("Q2", "Ann", "앤")]) } });
  await h.run(open({ items: [{ id: "17", text: "Anne, joann, Ann2 y _Ann esperan." }, { id: "42", text: "Todos miran." }], contextBefore: [] }));
  assert.equal(Object.hasOwn(payload(h.requests[0].body), "glossary"), false);
  assert.equal(h.messages.some(message => message.glossaryMismatches?.length), false);
});

test("Japanese labels and aliases match substrings without requiring Latin word boundaries", async () => {
  const h = await setup({ deps: { glossary: glossary([entry("Q10", "太郎", "타로", [], "ja"),
    entry("Q11", "花子", "하나코", ["先生"], "ja"), entry("Q12", "次郎", "지로", [], "ja")]) } });
  await h.run(open({ sourceLanguage: "ja", items: [{ id: "17", text: "小太郎は来た。" }, { id: "42", text: "待ってください。" }],
    contextBefore: [{ source: "先生が呼んだ。", translation: "선생님이 불렀다." }] }));
  assert.deepEqual(payload(h.requests[0].body).glossary.map(({ target }) => target).sort(), ["타로", "하나코"].sort());
});

test("repair reuses the initial block's hit terms, including accepted-cue and context-only hits", async () => {
  const h = await setup({ responses: ["17\t알바로가 인사했어요.\n", "42\t나이로비가 기다려요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로"), entry("Q42", "Nairobi", "나이로비"),
      entry("Q99", "María", "마리아"), entry("Q100", "Berlín", "베를린")]) } });
  await h.run();
  assert.equal(h.requests.length, 2);
  const initial = payload(h.requests[0].body), repair = payload(h.requests[1].body);
  assert.deepEqual(initial.glossary.map(({ target }) => target).sort(), ["알바로", "나이로비", "마리아"].sort());
  assert.deepEqual(repair.glossary, initial.glossary);
  assert.deepEqual(repair.items.map(({ id }) => id), ["42"]);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17", "42"]);
});

test("accepted cue hit evidence is item-specific, preserves recorded cache provenance, and stays absent for un-glossaried cache rows", async () => {
  const h = await setup({ responses: ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n", "17\t안녕하세요.\n42\t나이로비는 안 보여요.\n",
    "17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로"),
      entry("Q42", "Nairobi", "나이로비"), entry("Q99", "María", "마리아")]) } });
  await h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const accepted = h.messages.filter(({ type }) => type === "block.accepted");
  assert.deepEqual(accepted.map(({ glossaryHits }) => glossaryHits), [
    { workId: "wikidata:Q45", entityIds: ["Q17"] }, { workId: "wikidata:Q45", entityIds: [] },
  ]);
  assert.equal(JSON.stringify(h.records).includes("glossaryHits"), false);
  h.messages.length = 0;
  await h.run(open({ blockId: "cached-repeat", items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const cached = h.messages.filter(({ type }) => type === "block.accepted");
  assert.deepEqual(cached.map(({ id }) => id), ["17", "42"]);
  assert.deepEqual(cached.map(({ glossaryHits }) => glossaryHits), [
    { workId: "wikidata:Q45", entityIds: ["Q17"] }, { workId: "wikidata:Q45", entityIds: [] },
  ]);
  // A row cached without glossary provenance must stay absent when reused with glossary enabled.
  const h2 = await setup({ responses: ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"] });
  await h2.run(open({ blockId: "no-glossary-seed", items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const cache = h2.modules.cache.createTranslationCacheCommit();
  const identity = await h2.modules.cache.completeTranslationIdentity({
    mediaId: "netflix:42", sourceTrackKey: "actual-es", sourceVersion, sourceLanguage: "es", targetLanguage: "ko", styleGuide: "语气自然",
  }, h2.provider);
  const seeded = await cache.read(identity);
  assert.deepEqual(plain(seeded.map(({ id, glossaryHits }) => ({ id, glossaryHits }))), [
    { id: "17", glossaryHits: undefined }, { id: "42", glossaryHits: undefined },
  ]);
  const h3 = await setup({ responses: ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로")]) } });
  const cache3 = h3.modules.cache.createTranslationCacheCommit();
  const session = await cache3.prepare(identity);
  await session.commit({ identity, id: "17", sourceText: "Álvaro saluda.", text: "안녕하세요.", blockId: "seed", generation: 4, planRevision: 7 });
  await session.commit({ identity, id: "42", sourceText: "Todos esperan.", text: "나이로비는 안 보여요.", blockId: "seed", generation: 4, planRevision: 7 });
  await h3.run(open({ blockId: "reuse-unprovenanced", items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const reused = h3.messages.filter(({ type }) => type === "block.accepted");
  assert.deepEqual(reused.map(({ id }) => id), ["17", "42"]);
  assert.deepEqual(reused.map(({ glossaryHits }) => glossaryHits), [undefined, undefined]);
});

test("32-entry cap prioritizes current-block hits and higher frequency over context-only hits", async () => {
  const ctxOnly = Array.from({ length: 35 }, (_, i) => entry(`C${i}`, `CtxName${i}`, `컨텍스트${i}`));
  const frequent = entry("F1", "Frequent", "빈출");
  const single = entry("S1", "Single", "단일");
  const h = await setup({ deps: { glossary: glossary([...ctxOnly, single, frequent]) } });
  await h.run(open({
    items: [{ id: "17", text: "Frequent meets Frequent and Single." }, { id: "42", text: "Frequent returns." }],
    contextBefore: [{ source: ctxOnly.map((_, i) => `CtxName${i}`).join(" "), translation: "ok" }],
  }));
  const injected = payload(h.requests[0].body).glossary;
  assert.equal(injected.length, 32);
  assert.deepEqual(injected.slice(0, 2).map(({ target }) => target), ["빈출", "단일"]);
});

test("safe short-name derivation derives only unique non-stopword character tokens", async () => {
  const h = await setup({ deps: { glossary: glossary([
    entry("W1", "Walter White", "월터 화이트"),
    entry("W2", "Skyler White", "스카일러 화이트"),
    entry("C1", "Captain Miller", "밀러 대위"),
    entry("D1", "Doctor Crane", "크레인 박사"),
    entry("J1", "江戸川コナン", "코난", [], "ja"),
    entry("J2", "毛利蘭", "모리 란", [], "ja"),
  ]) } });
  await h.run(open({
    items: [
      { id: "17", text: "Walter calls Skyler while White, Captain and Doctor wait." },
      { id: "42", text: "Miller and Crane agree." },
    ],
    contextBefore: [],
  }));
  const targets = payload(h.requests[0].body).glossary.map(({ target }) => target).sort();
  assert.deepEqual(targets, ["월터 화이트", "스카일러 화이트", "밀러 대위", "크레인 박사"].sort());
  const hNoMatch = await setup({ deps: { glossary: glossary([
    entry("W1", "Walter White", "월터 화이트"),
    entry("W2", "Skyler White", "스카일러 화이트"),
    entry("C1", "Captain Miller", "밀러 대위"),
    entry("D1", "Doctor Crane", "크레인 박사"),
  ]) } });
  await hNoMatch.run(open({
    items: [{ id: "17", text: "White, Captain and Doctor waited." }, { id: "42", text: "Nobody else came." }],
    contextBefore: [],
  }));
  assert.equal(Object.hasOwn(payload(hNoMatch.requests[0].body), "glossary"), false);
  const hJa = await setup({ deps: { glossary: glossary([
    entry("J1", "江戸川コナン", "코난", [], "ja"),
    entry("J2", "毛利蘭", "모리 란", [], "ja"),
  ]) } });
  await hJa.run(open({
    sourceLanguage: "ja",
    items: [{ id: "17", text: "コナンが走った。" }, { id: "42", text: "蘭が笑った。" }],
    contextBefore: [],
  }));
  assert.deepEqual(payload(hJa.requests[0].body).glossary.map(({ target }) => target), ["코난"]);
});

test("Latin plural boundary matches plurals for 4+ char names while keeping 3-char strict boundaries", async () => {
  const h = await setup({ deps: { glossary: glossary([
    entry("L1", "Stark", "스타크"),
    entry("L2", "Lannister", "라니스터"),
    entry("L3", "Ann", "앤"),
  ]) } });
  await h.run(open({
    items: [
      { id: "17", text: "The Starks and Lannisters arrived." },
      { id: "42", text: "Anne, joann, Ann2 and _Ann waited." },
    ],
    contextBefore: [],
  }));
  assert.deepEqual(payload(h.requests[0].body).glossary.map(({ target }) => target).sort(), ["스타크", "라니스터"].sort());
});

test("readCues returns stored glossaryHits for glossaried cues and omits it for un-glossaried cues", async () => {
  const h = await setup({ responses: ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로")]) } });
  await h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const cache = h.modules.cache.createTranslationCacheCommit();
  const identity = await h.modules.cache.completeTranslationIdentity({
    mediaId: "netflix:42", sourceTrackKey: "actual-es", sourceVersion, sourceLanguage: "es", targetLanguage: "ko", styleGuide: "语气自然",
  }, h.provider);
  const rows = await cache.read(identity);
  assert.deepEqual(plain(rows.map(({ id, glossaryHits }) => ({ id, glossaryHits }))), [
    { id: "17", glossaryHits: { workId: "wikidata:Q45", entityIds: ["Q17"] } },
    { id: "42", glossaryHits: { workId: "wikidata:Q45", entityIds: [] } },
  ]);
  // Verify un-glossaried cue omits glossaryHits key completely
  const hPlain = await setup({ responses: ["17\t안녕하세요.\n42\t나이로비는 안 보여요.\n"] });
  await hPlain.run(open({ blockId: "plain", items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  const plainRows = await hPlain.modules.cache.createTranslationCacheCommit().read(identity);
  assert.equal(Object.hasOwn(plainRows[0], "glossaryHits"), false);
  assert.equal(Object.hasOwn(plainRows[1], "glossaryHits"), false);
});

for (const cacheMode of ["local", "session"]) test(`${cacheMode}: replaceCachedCues keeps block.accepted glossaryHits aligned with persisted cache rows`, async () => {
  let activeGlossary = { workId: "", title: "", entries: [] };
  const h = await setup({
    cacheMode,
    responses: [
      "17\t이전.\n42\t이전2.\n",
      "17\t이전.\n42\t이전2.\n",
      "17\t새 번역.\n42\t새 번역2.\n",
      "17\t새 번역.\n42\t새 번역2.\n",
    ],
    deps: { glossary: { read: async () => plain(activeGlossary), saveModel: async () => {} } },
  });
  const cache = h.modules.cache.createTranslationCacheCommit({ settings: { mode: cacheMode } });
  const identity = await h.modules.cache.completeTranslationIdentity({
    mediaId: "netflix:42", sourceTrackKey: "actual-es", sourceVersion, sourceLanguage: "es", targetLanguage: "ko", styleGuide: "语气自然",
  }, h.provider);
  const seed = await cache.prepare(identity);
  // Seed: cue 17 un-glossaried, cue 42 glossaried with Q17
  await seed.commit({ identity, id: "17", sourceText: "Nairobi llega.", text: "이전.", blockId: "seed", generation: 4, planRevision: 7 });
  await seed.commit({
    identity, id: "42", sourceText: "Todos esperan.", text: "이전2.", glossaryHits: { workId: "wikidata:Q45", entityIds: ["Q17"] },
    blockId: "seed", generation: 4, planRevision: 7,
  });
  const readById = async () => new Map(plain(await cache.read(identity)).map(row => [row.id, row.glossaryHits]));

  // Case A (cue 17 un-glossaried + glossary enabled + identical text) -> stays undefined
  activeGlossary = { workId: "wikidata:Q45", title: "La casa de papel", entries: [entry("Q42", "Nairobi", "나이로비")] };
  await h.run(open({
    blockId: "rerun-case-a", replaceCachedCues: true,
    items: [{ id: "17", text: "Nairobi llega." }, { id: "42", text: "Todos esperan." }],
  }));
  const caseA = h.messages.filter(({ type }) => type === "block.accepted").find(({ id }) => id === "17");
  assert.equal(caseA.glossaryHits, undefined);
  assert.equal((await readById()).get("17"), undefined);

  // Case B (cue 42 glossaried with Q17 + glossary disabled + identical text) -> stays Q17
  h.messages.length = 0;
  activeGlossary = { workId: "", title: "", entries: [] };
  await h.run(open({
    blockId: "rerun-case-b", replaceCachedCues: true,
    items: [{ id: "17", text: "Nairobi llega." }, { id: "42", text: "Todos esperan." }],
  }));
  const caseB = h.messages.filter(({ type }) => type === "block.accepted").find(({ id }) => id === "42");
  assert.deepEqual(caseB.glossaryHits, { workId: "wikidata:Q45", entityIds: ["Q17"] });
  assert.deepEqual((await readById()).get("42"), { workId: "wikidata:Q45", entityIds: ["Q17"] });

  // Case C (cue 17 un-glossaried + glossary enabled + changed text) -> replaced with Q42
  h.messages.length = 0;
  activeGlossary = { workId: "wikidata:Q45", title: "La casa de papel", entries: [entry("Q42", "Nairobi", "나이로비")] };
  await h.run(open({
    blockId: "rerun-case-c", replaceCachedCues: true,
    items: [{ id: "17", text: "Nairobi llega." }, { id: "42", text: "Todos esperan." }],
  }));
  const caseC = h.messages.filter(({ type }) => type === "block.accepted").find(({ id }) => id === "17");
  assert.deepEqual(caseC.glossaryHits, { workId: "wikidata:Q45", entityIds: ["Q42"] });
  assert.deepEqual((await readById()).get("17"), { workId: "wikidata:Q45", entityIds: ["Q42"] });

  // Case D (cue 42 glossaried with Q17 + glossary disabled + changed text) -> replaced with undefined
  await seed.commit({
    identity, id: "42", sourceText: "Todos esperan.", text: "재시드.", glossaryHits: { workId: "wikidata:Q45", entityIds: ["Q17"] },
    blockId: "seed-d", generation: 4, planRevision: 7, replaceExisting: true,
  });
  h.messages.length = 0;
  activeGlossary = { workId: "", title: "", entries: [] };
  await h.run(open({
    blockId: "rerun-case-d", replaceCachedCues: true,
    items: [{ id: "17", text: "Nairobi llega." }, { id: "42", text: "Todos esperan." }],
  }));
  const caseD = h.messages.filter(({ type }) => type === "block.accepted").find(({ id }) => id === "42");
  assert.equal(caseD.glossaryHits, undefined);
  assert.equal((await readById()).get("42"), undefined);
});

test("one cue's missing agreed name is a soft diagnostic, not a retry or a rejection", async () => {
  const h = await setup({ responses: ["17\t그가 인사했어요.\n42\t알바로는 기다려요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로"), entry("Q99", "María", "마리아")]) } });
  await h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }] }));
  assert.equal(h.requests.length, 1, "soft terminology warnings must not charge a repair request");
  const accepted = h.messages.filter(({ type }) => type === "block.accepted");
  assert.deepEqual(accepted.map(({ id, text }) => ({ id, text })), [{ id: "17", text: "그가 인사했어요." }, { id: "42", text: "알바로는 기다려요." }]);
  assert.deepEqual(accepted[0].glossaryMismatches, [{ id: "17", entityId: "Q17", source: "Álvaro", target: "알바로" }]);
  assert.equal(accepted[1].glossaryMismatches, undefined);
  assert.deepEqual(h.records[0].glossaryMismatches, accepted[0].glossaryMismatches);
  assert.equal(h.records[0].glossaryMismatchCount, 1);
  assert.deepEqual(h.records[0].glossaryMismatchCueIds, ["17"]);
  assert.equal(Object.hasOwn(payload(h.requests[0].body), "acceptedTranslations"), false);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17", "42"]);
  assert.deepEqual(h.messages.at(-1).missingIds, []);
});

for (const rawCapture of [false, true]) test(`${rawCapture ? "raw" : "metadata-only"} diagnostics retain cue warning counts and shareable export never leaks glossary names`, async () => {
  const h = await setup({ realDiagnostics: true, rawCapture, responses: ["17\t그가 인사했어요.\n42\t모두 기다려요.\n"],
    deps: { glossary: glossary([entry("Q17", "Álvaro", "알바로")]) } });
  await h.run(open({ items: [{ id: "17", text: "Álvaro saluda." }, { id: "42", text: "Todos esperan." }], contextBefore: [] }));
  const page = plain(await h.diagnostics.handleDiagnosticsMessage({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 20 }));
  assert.equal(page.records.length, 1);
  assert.equal(page.records[0].glossaryMismatchCount, 1);
  assert.deepEqual(page.records[0].glossaryMismatchCueIds, ["17"]);
  const ref = await h.diagnostics.resolveCueRequest({ mediaId: "netflix:42", task: "translation", batchId: "glossary-block", cueId: "17" });
  assert.equal(ref.ok, true, "the warning cue must be openable through the existing cue diagnostic route");
  const detail = plain(await h.diagnostics.handleDiagnosticsMessage({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: ref.record.id, generation: ref.record.generation }));
  assert.equal(detail.record.glossaryMismatchCount, 1);
  if (rawCapture) assert.deepEqual(detail.record.response.block.glossaryMismatches,
    [{ id: "17", entityId: "Q17", source: "Álvaro", target: "알바로" }]);
  else assert.equal(detail.record.response, null);
  const exported = plain(await h.diagnostics.handleDiagnosticsMessage({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: "glossary-safe", mode: "shareable", filter: "all", search: "" }));
  assert.equal(exported.ok, true);
  assert.equal(exported.nextCursor, null);
  assert.equal(JSON.parse(exported.chunk).records[0].stats.glossaryMismatchCount, 1);
  for (const privateValue of ["Álvaro", "알바로", "Q17", "glossaryMismatches"]) assert.equal(exported.chunk.includes(privateValue), false);
  assert.equal(h.requests.length, 1);
});

async function automaticTerms(h, entries) {
  const management = h.modules.glossaryService.createGlossaryService({ runtime: { runtime: {} },
    settings: { read: async defaults => ({ ...defaults, aiGlossaryEnabled: true, aiGlossarySources: ["wikidata"] }) },
    wikidata: { load: async () => ({ title: "La casa de papel", entries: plain(entries) }) } });
  await management.handle({ type: "glossary", action: "select", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", qid: "Q45" });
}

test("only accepted source names become seen, persist across diagnostic clear/restart, and rank by the latest real match", async () => {
  const h = await setup({ realGlossary: true, realDiagnostics: true, rawCapture: false,
    responses: ({ body }) => response("chat_completions", "never", payload(body).items.map(({ id }) => `${id}\t그가 기다려요.`).join("\n")) });
  await automaticTerms(h, [entry("Q17", "Álvaro", "알바로"), entry("Q42", "Nairobi", "나이로비"), entry("Q99", "María", "마리아"), entry("Q100", "Berlín", "베를린")]);
  await h.run(open({ items: [{ id: "17", text: "Álvaro espera." }, { id: "42", text: "Todos miran." }] }));
  let view = await h.makeGlossary().read("netflix:42", "es", "ko");
  const get = id => view.entries.find(entry => entry.entityId === id);
  assert.equal(get("Q17").seenAt, 123000);
  assert.equal(get("Q42").seenAt, undefined);
  assert.equal(get("Q99").seenAt, undefined, "context-only hits are not newly watched subtitle evidence");
  assert.equal(get("Q100").seenAt, undefined);
  assert.equal((await h.diagnostics.handleDiagnosticsMessage({ type: "BILAYER_CLEAR_RAW_DIAGNOSTICS" })).ok, true);
  view = await h.makeGlossary().read("netflix:42", "es", "ko");
  assert.equal(get("Q17").seenAt, 123000);
  h.clock.now = () => 124000;
  await h.run(open({ blockId: "next", items: [{ id: "108", text: "Nairobi llega." }], expectedIds: ["108"], contextBefore: [] }));
  view = await h.makeGlossary().read("netflix:42", "es", "ko");
  assert.deepEqual(plain(view.entries.filter(entry => entry.seenAt !== undefined).sort((a, b) => b.seenAt - a.seenAt).map(entry => entry.entityId)), ["Q42", "Q17"]);
  await h.service.handle({ type: "glossary", action: "deleteWork", mediaId: "", workId: "wikidata:Q45", sourceLanguage: "es", targetLanguage: "ko" });
  await automaticTerms(h, [entry("Q17", "Álvaro", "알바로")]);
  assert.equal((await h.makeGlossary().read("netflix:42", "es", "ko")).entries[0].seenAt, undefined);
});

test("a missing target still becomes seen after real translation, but rejected/unknown lines never do", async () => {
  const h = await setup({ realGlossary: true, responses: ({ body }) => {
    const sent = payload(body);
    return response("chat_completions", "never", sent.items[0].id === "Q17" ? '[{"id":"Q999","target":"bad"}]'
      : sent.items[0].id === "17" ? "17\t그가 기다려요.\n" : "unknown\t그가 왔어요.\n");
  } });
  await automaticTerms(h, [entry("Q17", "Álvaro", undefined), entry("Q42", "Nairobi", "나이로비")]);
  await h.run(open({ items: [{ id: "17", text: "Álvaro espera." }], expectedIds: ["17"], contextBefore: [] }));
  const first = await h.makeGlossary().read("netflix:42", "es", "ko");
  assert.equal(first.entries.find(entry => entry.entityId === "Q17").seenAt, 123000);
  assert.equal(first.entries.find(entry => entry.entityId === "Q17").names.ko, undefined);
  await h.run(open({ blockId: "rejected", items: [{ id: "108", text: "Nairobi llega." }], expectedIds: ["108"], contextBefore: [] }));
  assert.equal((await h.makeGlossary().read("netflix:42", "es", "ko")).entries.find(entry => entry.entityId === "Q42").seenAt, undefined);
  assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id }) => id), ["17"]);
});

test("a model response from a deleted work lifetime cannot supplement a recreated same-title work", async () => {
  const base = { type: "glossary", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko" };
  const h = await setup({ realGlossary: true, responses: async ({ body }) => {
    const sent = payload(body);
    if (sent.items[0].id === "Q17") {
      const old = await h.service.read("netflix:42", "es", "ko");
      await h.service.handle({ ...base, action: "deleteWork", mediaId: "", workId: old.workId });
      await localTerm(h.service);
      return response("chat_completions", "never", '[{"id":"Q17","target":"늦은 이름"}]');
    }
    assert.equal(Object.hasOwn(sent, "glossary"), false);
    return response("chat_completions", "never", "17\t그가 기다려요.\n");
  } });
  await localTerm(h.service);
  await h.run(open({ items: [{ id: "17", text: "Álvaro espera." }], expectedIds: ["17"], contextBefore: [] }));
  await waitForCondition(() => h.records.length === 1, "recreated-work supplementation did not settle");
  assert.equal((await h.makeGlossary().read("netflix:42", "es", "ko")).entries[0].names.ko, undefined);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.messages.at(-1).acceptedIds, ["17"]);
});

for (const api of ["chat_completions", "responses"]) for (const result of ["valid", "invalid", "http_error"]) {
  test(`${api}: background ${result} completion accounts actual requests and reported usage without counting names as cues`, async () => {
    let releaseModel, modelRequests = 0;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    const dispatches = [], usages = [], cues = [];
    const h = await setup({ api, realGlossary: true, deps: { usage: {
      async recordDispatch(value) { dispatches.push(plain(value)); },
      async recordUsage(value) { usages.push(plain(value)); },
      async recordTranslatedCues(value) { cues.push(plain(value)); },
    } }, responses: async ({ body }) => {
      const sent = payload(body);
      if (sent.items[0].id !== "Q17") return response(api, "never", "17\t그가 왔어요.\n");
      modelRequests++;
      await modelGate;
      const text = result === "invalid" ? '[{"id":"unexpected","target":"잘못된 이름"}]' : '[{"id":"Q17","target":"알바로"}]';
      return Response.json(api === "responses" ? { output_text: text, usage: { input_tokens: 23, output_tokens: 7, total_tokens: 30 } }
        : { choices: [{ message: { content: text } }], usage: { prompt_tokens: 23, completion_tokens: 7, total_tokens: 30 } },
      { status: result === "http_error" ? 429 : 200 });
    } });
    await localTerm(h.service);
    await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
    await waitForCondition(() => modelRequests === 1, "background model did not dispatch");
    assert.equal(h.messages.at(-1).type, "block.completed");
    h.clock.now = () => 124000;
    releaseModel();
    await waitForCondition(() => h.records.length === 1, "background model accounting did not settle");
    assert.equal(dispatches.length, 2);
    assert.equal(usages.length, 1);
    assert.deepEqual(usages[0].usage, { status: "reported", inputTokens: 23, outputTokens: 7, totalTokens: 30 });
    assert.equal(usages[0].at, 123000, "usage belongs to actual dispatch, not late completion");
    assert.deepEqual(cues.map(({ count }) => count), [1]);
    const attempt = h.records[0].upstreamAttempts.find(({ kind }) => kind === "glossary");
    assert.equal(attempt.finishedAt, 124000);
    assert.equal(attempt.usage.status, "reported");
    assert.equal(attempt.outcome, result === "http_error" ? "http_error" : "http_success");
    assert.equal(h.records[0].timing.completedAt, 123000, "background work cannot delay subtitle completion timing");
    const stored = await h.service.read("netflix:42", "es", "ko");
    assert.equal(stored.entries[0].names.ko?.label, result === "valid" ? "알바로" : undefined);
  });
}

for (const change of ["media", "track", "source_version", "provider", "disable", "binding", "delete_entry"]) {
  test(`a ${change} change after subtitle completion rejects a late background name`, async () => {
    let changed = false, currentProvider, releaseModel, modelRequests = 0;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    const h = await setup({ realGlossary: true,
      settings: async () => ({ provider: plain(currentProvider), aiStyleGuide: "语气自然", aiContextCount: 4 }),
      deps: { resolveContext: async block => ({ mediaId: changed && change === "media" ? "netflix:99" : block.mediaId,
        sourceTrackKey: changed && change === "track" ? "other-track" : block.sourceTrackKey,
        sourceVersion: changed && change === "source_version" ? "b".repeat(64) : block.sourceVersion, subtitleRange: null }) },
      responses: async ({ body }) => {
        if (payload(body).items[0].id !== "Q17") return response("chat_completions", "never", "17\t그가 왔어요.\n");
        modelRequests++;
        await modelGate;
        return response("chat_completions", "never", '[{"id":"Q17","target":"늦은 이름"}]');
      } });
    currentProvider = plain(h.provider);
    await localTerm(h.service);
    await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
    await waitForCondition(() => modelRequests === 1, "background model did not dispatch");
    changed = true;
    if (change === "provider") currentProvider.credential = "replacement-secret";
    if (change === "disable") h.glossaryState.enabled = false;
    if (change === "binding" || change === "delete_entry") await h.service.handle({ type: "glossary",
      action: change === "binding" ? "select" : "delete", title: "Different work", entityId: "Q17",
      mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko" });
    releaseModel();
    await waitForCondition(() => h.records.length === 1, "stale background model did not settle");
    h.glossaryState.enabled = true;
    const stored = await h.service.read("netflix:42", "es", "ko");
    assert.equal(stored.entries.some(entry => entry.names.ko?.source === "llm"), false);
    assert.equal(h.messages.at(-1).type, "block.completed");
    assert.deepEqual(h.messages.at(-1).acceptedIds, ["17"]);
  });
}

test("a background timeout releases deduplication and ignores a provider that returns after cancellation", async () => {
  let releaseModel, modelRequests = 0;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  const h = await setup({ realGlossary: true, responses: async ({ body }) => {
    const sent = payload(body);
    if (sent.items[0].id !== "Q17") return response("chat_completions", "never", `${sent.items[0].id}\t그가 왔어요.\n`);
    modelRequests++;
    await modelGate;
    return response("chat_completions", "never", '[{"id":"Q17","target":"늦은 이름"}]');
  } });
  await localTerm(h.service);
  await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  await waitForCondition(() => modelRequests === 1, "background model did not dispatch");
  const [id, timer] = [...h.timers].find(([, value]) => value.ms === 3500);
  h.timers.delete(id); timer.fn();
  await waitForCondition(() => h.records.length === 1, "timed-out background model did not settle");
  releaseModel();
  await h.run(open({ blockId: "after-timeout", items: [{ id: "108", text: "Álvaro espera." }], expectedIds: ["108"], contextBefore: [] }));
  await waitForCondition(() => h.records.length === 2, "cooldown block diagnostics did not finish");
  assert.equal(modelRequests, 1, "timeout is cooled down rather than retried for every subtitle block");
  assert.equal((await h.service.read("netflix:42", "es", "ko")).entries[0].names.ko, undefined);
  const attempt = h.records[0].upstreamAttempts.find(({ kind }) => kind === "glossary");
  assert.equal(attempt.outcome, "cancelled");
  assert.equal(attempt.usage.status, "missing");
});

test("a save stalled past the background deadline receives an expired write guard", async () => {
  const h = await setup({ graphModules: { glossaryBlock: new URL("../../extension/src/background/translation_block_glossary.ts", import.meta.url) } });
  const view = { workId: "wikidata:Q45", title: "La casa de papel", entries: [entry("Q17", "Álvaro", undefined)] };
  let releaseSave, enteredSave = false, settledSave = false, saved = false;
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  const service = { read: async () => view, async saveModel(_workId, _entityId, _sourceLanguage, _targetLanguage, _language, _label, _view, isCurrent) {
    enteredSave = true;
    await saveGate;
    if (isCurrent()) saved = true;
    settledSave = true;
  } };
  const hits = h.modules.glossaryBlock.matchBlockGlossary(view, "es", "ko", [{ text: "Álvaro llega." }], []);
  const work = h.modules.glossaryBlock.completeBlockGlossaryTargets(service, view, hits, "netflix:42", "es", "ko", h.clock,
    async () => new Map([["Q17", "알바로"]]), new AbortController().signal, async () => {});
  await waitForCondition(() => enteredSave, "model name did not reach persistence");
  const [id, timer] = [...h.timers].find(([, value]) => value.ms === 3500);
  h.timers.delete(id); timer.fn();
  await work;
  releaseSave();
  await waitForCondition(() => settledSave, "stalled persistence did not resume");
  assert.equal(saved, false, "late writes cannot survive the job deadline");
});

test("background completion sends existing aliases and reading only for actually matched missing names", async () => {
  const h = await setup({ realGlossary: true, responses: ({ body }) => {
    const sent = payload(body);
    if (sent.items[0].id !== "Q17") return response("chat_completions", "never", "17\t그가 왔어요.\n");
    assert.deepEqual(sent.items, [{ id: "Q17", source: "Álvaro", aliases: ["Alvaro"], reading: "alˈβaɾo" }]);
    return response("chat_completions", "never", '[{"id":"Q17","target":"알바로"}]');
  } });
  await localTerm(h.service, { aliases: ["Alvaro"], reading: "alˈβaɾo" });
  await h.service.handle({ type: "glossary", action: "upsert", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko",
    entityId: "Q99", source: "Unseen character" });
  await h.run(open({ items: [{ id: "17", text: "Álvaro llega." }], expectedIds: ["17"], contextBefore: [] }));
  await waitForCondition(() => h.records.length === 1, "matched-name supplementation did not settle");
  const stored = await h.service.read("netflix:42", "es", "ko");
  assert.equal(stored.entries.find(entry => entry.entityId === "Q17").names.ko?.label, "알바로");
  assert.equal(stored.entries.find(entry => entry.entityId === "Q99").names.ko, undefined);
});

for (const api of ["chat_completions", "responses"]) for (const mode of ["never", "always"]) for (const enabled of [undefined, false]) {
  test(`${api}/${mode}: ${enabled === false ? "disabled" : "unset"} glossary keeps initial and repair bytes identical to the pre-change contract`, async () => {
    const h = await setup({ api, mode, enabled, responses: ["17\t안녕하세요.\n", "42\t나이로비는 안 보여요.\n"] });
    if (enabled === false) await localTerm(h.service, { target: "알바로" });
    await h.run();
    assert.equal(h.requests.length, 2);
    assert.deepEqual(Buffer.from(h.requests[0].body), Buffer.from(baselineBody(api, mode)));
    assert.deepEqual(Buffer.from(h.requests[1].body), Buffer.from(baselineBody(api, mode, true)));
    assert.deepEqual(h.requests.map(({ url }) => new URL(url).hostname), ["fixture.invalid", "fixture.invalid"]);
    assert.deepEqual(h.messages.at(-1).acceptedIds, ["17", "42"]);
    assert.deepEqual(h.messages.at(-1).missingIds, []);
  });
}
