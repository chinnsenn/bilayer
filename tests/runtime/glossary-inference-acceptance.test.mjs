import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const plain = value => structuredClone(value);
const clock = { now: () => 1700000000000, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) };
const provider = { id: "fixture", model: "inference-model", apiKind: "chat_completions", modelParameters: {} };
const snapshot = { headers: [], credential: "", parameters: {}, modelParametersKey: "params-v1" };

async function modules() {
  return (await loadModuleGraph({ modules: {
    inference: new URL("../../extension/src/background/translation_glossary_inference.ts", import.meta.url),
    evidence: new URL("../../extension/src/background/glossary_inference_evidence.ts", import.meta.url),
  }, globals: { Date, setTimeout, clearTimeout, crypto: globalThis.crypto } })).modules;
}

function view(workId = "wikidata:Q45") {
  return { workId, title: "Work", entries: [{ entityId: "Q1", kind: "character", names: { zh: { label: "阿基拉", source: "wikidata" } },
    bridgeNames: [{ text: "Akira", source: "wikidata" }] }] };
}

function response(text, status = 200) {
  return Response.json({ choices: [{ message: { content: text } }] }, { status });
}

async function runInference({ sourceLanguage, targetLanguage, responseValue = response("[]"), stale = false, cues, health } = {}) {
  const loaded = await modules();
  const inference = loaded.inference;
  const originalView = view();
  const saved = [], requests = [];
  let verifyCount = 0;
  const epoch = new AbortController();
  const scope = { mediaId: "youtube:video", sourceTrackKey: "track-1", sourceVersion: "a".repeat(64), sourceLanguage, targetLanguage };
  const glossary = {
    inferenceGate: async () => epoch.signal,
    reserveInference: async (_workId, _generation, _scope, digests) => digests,
    saveInference: async (...args) => saved.push(args),
    read: async () => originalView,
  };
  const transport = { request: async (_url, _method, _snapshot, options) => {
    await options.beforeDispatch();
    options.onDispatch?.();
    requests.push(JSON.parse(options.body));
    return responseValue;
  } };
  await inference.inferGlossaryFromBlock({ glossary, originalView, scope, targetLanguage,
    cues: cues ?? [{ id: "1", text: sourceLanguage === "ja" ? "（アキラ）月の社へ行く。" : "Akira: Go to Moon Guild." }],
    transport, provider, health, endpoint: "https://provider.invalid/chat", snapshot, clock,
    blockSignal: new AbortController().signal, verifyContext: async () => {
      verifyCount++;
      if (stale && verifyCount > 1) throw new Error("context_changed");
    },
  });
  return { saved, requests, view: originalView };
}

test("inference sends the active source-target pair and keeps ja→zh and en→zh records isolated", async () => {
  const ja = await runInference({ sourceLanguage: "ja", targetLanguage: "zh",
    responseValue: response(JSON.stringify([{ id: "Q1", source: "アキラ", kind: "character", cueIds: ["1"] }])) });
  const en = await runInference({ sourceLanguage: "en", targetLanguage: "zh",
    responseValue: response(JSON.stringify([{ id: "Q1", source: "Akira", kind: "character", cueIds: ["1"] }])) });
  const jaInput = ja.requests[0].input ?? ja.requests[0].messages?.[1]?.content;
  const enInput = en.requests[0].input ?? en.requests[0].messages?.[1]?.content;
  assert.equal(jaInput.includes('"sourceLanguage":"ja"'), true);
  assert.equal(jaInput.includes('"targetLanguage":"zh"'), true);
  assert.equal(enInput.includes('"sourceLanguage":"en"'), true);
  assert.equal(enInput.includes('"targetLanguage":"zh"'), true);
  assert.equal(jaInput.includes('"workId"'), false);
  assert.equal(enInput.includes('"workId"'), false);
  assert.equal(ja.saved[0][2].sourceLanguage, "ja");
  assert.equal(ja.saved[0][2].targetLanguage, "zh");
  assert.equal(en.saved[0][2].sourceLanguage, "en");
  assert.equal(en.saved[0][2].targetLanguage, "zh");
  assert.notDeepEqual(ja.saved[0][2], en.saved[0][2]);
});

test("empty evidence, offline provider failure and stale response never create a candidate", async () => {
  const empty = await runInference({ sourceLanguage: "ja", targetLanguage: "zh", cues: [] });
  assert.equal(empty.requests.length, 0);
  assert.equal(empty.saved.length, 0);
  const failed = await runInference({ sourceLanguage: "ja", targetLanguage: "zh", responseValue: response("offline", 503) });
  assert.equal(failed.saved.length, 0);
  const stale = await runInference({ sourceLanguage: "ja", targetLanguage: "zh",
    responseValue: response(JSON.stringify([{ id: "Q1", source: "アキラ", kind: "character", cueIds: ["1"] }])), stale: true });
  assert.equal(stale.saved.length, 0);
});

test("a rejected inference request reports only failures that stop the whole service", async () => {
  for (const [status, recorded] of [[400, []], [422, []], [401, ["auth"]], [429, ["rate_limit"]]]) {
    const failures = [];
    const health = { gate: () => ({ allowed: true }), recordSuccess() {},
      recordFailure: (_id, _fingerprint, failure) => failures.push(failure.reason) };
    const result = await runInference({ sourceLanguage: "ja", targetLanguage: "zh", responseValue: response("rejected", status), health });
    assert.equal(result.requests.length, 1);
    assert.deepEqual(failures, recorded, `HTTP ${status}`);
  }
});

test("ambiguous one-character and ordinary-word proposals stay out of pending inference", async () => {
  const { evidence } = await modules();
  const candidateView = view();
  const cues = [{ id: "1", text: "A は来た。" }, { id: "2", text: "今日も来た。" }];
  const parsed = evidence.parseInferenceProposals(JSON.stringify([
    { id: null, source: "A", kind: "person", cueIds: ["1"] },
    { id: null, source: "今日", kind: "term", cueIds: ["2", "1"] },
  ]), cues, [], candidateView, "ja", new Map([["1", "digest-1"], ["2", "digest-2"]]));
  assert.deepEqual(plain(parsed), []);
});

test("accepted inference is review-only until the persistence decision path writes the pair", async () => {
  const result = await runInference({ sourceLanguage: "ja", targetLanguage: "zh",
    responseValue: response(JSON.stringify([{ id: "Q1", source: "アキラ", kind: "character", cueIds: ["1"] }])) });
  assert.equal(result.view.entries[0].names.ja, undefined);
  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0][3][0].modelProviderId, provider.id);
  assert.equal(result.saved[0][3][0].modelName, provider.model);
});
