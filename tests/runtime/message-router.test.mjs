import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const sender = { id: "extension-id", frameId: 0, tab: { id: 41, url: "https://www.netflix.com/watch/42" } };
const plain = (value) => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let round = 0; round < 4; round++) await new Promise((resolve) => setImmediate(resolve)); };

async function routerWith(spies) {
  const { modules } = await loadModuleGraph({
    modules: { router: new URL("../../extension/src/background/message_router.ts", import.meta.url) },
  });
  return modules.router.createMessageRouter({
    translationBlock: (...args) => { spies.translationBlock++; return { ok: true }; },
    prepareAnnotation: (...args) => { spies.prepareAnnotation++; return Promise.resolve({ ok: true }); },
    getSettingsSource: (...args) => { spies.getSettingsSource++; return Promise.resolve({ ok: true, source: "settings" }); },
    providerMutations: {
      handle: (...args) => { spies.mutateProvider++; return Promise.resolve({ ok: true }); },
    },
  });
}

function call(listener, message, source = sender) {
  let response;
  const keepAlive = listener(message, source, (value) => { response = value; });
  return { response: plain(response), keepAlive };
}

test.each([
  ["separate private background", true, sender],
  ["incognito tab in a shared background", false, { ...sender, tab: { ...sender.tab, incognito: true } }],
])("%s rejects every representative message before dispatch", async (_name, privateWindow, source) => {
  const { modules } = await loadModuleGraph({
    modules: { router: new URL("../../extension/src/background/message_router.ts", import.meta.url) },
  });
  const calls = { translationBlock: 0, prepareAnnotation: 0, getSettingsSource: 0, mutateProvider: 0, subtitle: 0, glossary: 0, tmdbCredential: 0 };
  const listener = modules.router.createMessageRouter({
    fetchSubtitle: async () => { calls.subtitle++; return { ok: true }; },
    fetchBilibiliSubtitle: async () => { calls.subtitle++; return { ok: true }; },
    glossary: async () => { calls.glossary++; return { ok: true }; },
    tmdbCredential: async () => { calls.tmdbCredential++; return { ok: true }; },
    translationBlock: () => { calls.translationBlock++; return { ok: true }; },
    prepareAnnotation: () => { calls.prepareAnnotation++; return Promise.resolve({ ok: true }); },
    getSettingsSource: () => { calls.getSettingsSource++; return Promise.resolve({ ok: true, source: "settings" }); },
    providerMutations: { handle: () => { calls.mutateProvider++; return Promise.resolve({ ok: true }); } },
  }, privateWindow);

  const messages = [
    { type: "BILAYER_TRANSLATION_BLOCK", message: { type: "block.open", blockId: "b1" } },
    { type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey: "netflix:42" },
    { type: "BILAYER_GET_SETTINGS_SOURCE" },
    { type: "BILAYER_MUTATE_PROVIDER", operation: { kind: "select", providerId: "p" } },
    { type: "BILAYER_TMDB_CREDENTIAL", action: "status" },
    { type: "BILAYER_FETCH_SUBTITLE", url: "https://assets.nflxvideo.net/text.vtt" },
    { type: "BILAYER_FETCH_BILIBILI_SUBTITLE" },
    { type: "glossary", action: "resolve", mediaId: "netflix:42", sourceLanguage: "es", targetLanguage: "ko", netflixId: "80192098" },
  ];
  for (const message of messages) {
    const result = call(listener, message, source);
    assert.deepEqual(result.response, { ok: false, errorCode: "private_window" },
      `${message.type} 在隐身窗口必须直接拒绝`);
    assert.equal(result.keepAlive, false, `${message.type} 已同步应答，不保留异步通道`);
  }
  assert.deepEqual(calls, { translationBlock: 0, prepareAnnotation: 0, getSettingsSource: 0, mutateProvider: 0, subtitle: 0, glossary: 0, tmdbCredential: 0 },
    "闸门必须在任何服务调用之前返回");
  await settle();
});

test("omitting the gate keeps the existing dispatch semantics", async () => {
  const calls = { translationBlock: 0, prepareAnnotation: 0, getSettingsSource: 0, mutateProvider: 0 };
  const listener = await routerWith(calls);
  let response;
  const keepAlive = listener({ type: "BILAYER_GET_SETTINGS_SOURCE" }, sender, (value) => { response = value; });
  assert.equal(keepAlive, true);
  await settle();
  assert.deepEqual(plain(response), { ok: true, source: "settings" });
  assert.equal(calls.getSettingsSource, 1);
  assert.equal(calls.translationBlock + calls.prepareAnnotation + calls.mutateProvider, 0);
});
