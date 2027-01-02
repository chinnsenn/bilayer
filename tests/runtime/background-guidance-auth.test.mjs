import { test } from "vitest";
import assert from "node:assert/strict";
import { sender, settingsSender, plain, createWorker, createBilibiliFetcher } from "./helpers/translationWorkerHarness.mjs";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const popupSender = { id: "extension-id", url: "extension://popup.html", tab: { id: 12, url: "extension://popup.html" } };
const eligibleContext = {
  eligiblePlayback: true,
  hasHumanSubtitleInMyLanguage: false,
  providerConnected: false,
  shownThisPlayback: false,
};
const claim = (identity, from = sender) => ({ type: "BILAYER_CLAIM_AI_PROMPT", context: eligibleContext, ...identity });

test("popup may open settings but cannot reach the provider surface", async () => {
  let networkCalls = 0;
  const worker = createWorker(async () => {
    networkCalls++;
    throw new Error("must not reach the network");
  });

  const opened = await worker({ type: "BILAYER_OPEN_SETTINGS", tab: "subtitles" }, popupSender);
  assert.equal(opened.ok, true, "工具栏 popup 是打开设置的自有页面");
  assert.equal(worker.windowCalls.create.length + worker.tabCalls.create.length, 1);

  const tested = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "openai" } }, popupSender);
  assert.equal(tested.ok, false);
  assert.equal(tested.errorCode, "configuration", "popup 不得扩大 provider 探测的可用面");
  const models = await worker({ type: "BILAYER_LIST_MODELS", target: { kind: "saved", providerId: "openai" } }, popupSender);
  assert.equal(models.ok, false);
  assert.equal((await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE" }, popupSender)).errorCode, "configuration",
    "popup 不能使用缓存管理面");
  assert.equal(networkCalls, 0, "被拒绝的 popup 请求必须在网络之前终止");

  // 设置页与新手引导仍可探测：授权收窄只针对 popup。
  const settingsTested = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "openai" } }, settingsSender);
  assert.equal(settingsTested.ok, false);
  assert.equal(settingsTested.errorCode === "configuration", false, "设置页通过授权，失败原因只能是上游结果");
});

test("AI prompt claims require the sender's current playback identity", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const identity = { mediaId: "netflix:42", contextKey: "netflix:42" };

  assert.deepEqual(plain(await worker(claim(identity), popupSender)).errorCode, "configuration",
    "popup 没有播放身份，不得代用户消费 AI 提示次数");
  assert.equal((await worker(claim({ mediaId: "netflix:43", contextKey: "netflix:43" }))).errorCode, "configuration",
    "谎报其他媒体身份必须被拒");
  assert.equal((await worker(claim({ mediaId: "netflix:42", contextKey: "netflix:43" }))).errorCode, "configuration",
    "contextKey 与 mediaId 不一致必须被拒");
  assert.equal((await worker(claim({ contextKey: "netflix:42" }))).errorCode, "configuration", "缺少 mediaId 必须被拒");
  assert.equal((await worker(claim(identity), { id: "other-extension", tab: sender.tab })).errorCode, "configuration");
  assert.equal((await worker({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 0, "被拒绝的领取不计数");

  const allowed = await worker(claim(identity));
  assert.equal(allowed.ok, true);
  assert.equal(allowed.allowed, true);
  const exposure = { type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", ...identity, reservationId: allowed.reservation.id };
  assert.equal((await worker(exposure, popupSender)).errorCode, "configuration");
  assert.equal((await worker(exposure, { ...sender, frameId: 1 })).errorCode, "configuration");
  assert.equal((await worker({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 0);
  assert.equal((await worker(exposure)).recorded, true);
  assert.equal((await worker({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 1);

  // 同一片播放的第二次领取由本片去重；后台只按本机计数与资格事实判定。
  const second = await worker(claim({ ...identity, context: { ...eligibleContext, shownThisPlayback: true } }));
  assert.equal(second.allowed, false, "本片已展示过时后台不再放行");
});

test("playback content may clear only its own verified translation cache slice", async () => {
  const sseBody = (text) => new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const worker = createWorker(async () => sseBody("0\t译文\n"), {
    aiCacheMode: "local",
    aiCacheMaxMiB: 256,
  });
  const seed = async (mediaId, tabId, url) => {
    const port = worker.connectBlock({ id: "extension-id", frameId: 0, url, tab: { id: tabId, url } });
    port.open({ blockId: `seed-${mediaId}`, contextKey: mediaId, mediaId, items: [{ id: "0", text: "A" }], expectedIds: ["0"] });
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (port.messages.some((m) => m?.type === "block.completed" || m?.type === "block.failed")) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    port.disconnect();
  };
  await seed("netflix:42", 5101, "https://www.netflix.com/watch/42");
  await seed("netflix:43", 5102, "https://www.netflix.com/watch/43");
  const bytesOf = async (mediaId) =>
    (await worker.asSettings({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS", mediaId })).currentEpisodeBytes;
  const cleared = async () => (await bytesOf("netflix:42")) === 0 && (await bytesOf("netflix:43")) === 0;
  assert.ok((await bytesOf("netflix:42")) > 0, "清除前 netflix:42 应有缓存字节");
  assert.ok((await bytesOf("netflix:43")) > 0, "清除前 netflix:43 应有缓存字节");

  const otherSender = { id: "extension-id", tab: { id: 5102, url: "https://www.netflix.com/watch/43" } };
  assert.equal((await worker({
    type: "BILAYER_CLEAR_TRANSLATION_CACHE",
    mediaId: "netflix:42",
    contextKey: "netflix:42",
  }, otherSender)).errorCode, "configuration", "不能清另一片播放的缓存");
  assert.equal((await worker({
    type: "BILAYER_CLEAR_TRANSLATION_CACHE",
    mediaId: "netflix:42",
    contextKey: "netflix:43",
  })).errorCode, "configuration", "contextKey 与媒体不一致必须被拒");
  assert.equal((await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", mediaId: "netflix:42" })).errorCode,
    "configuration", "缺 contextKey 的请求不是核验过的本片身份");

  const clearResult = await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", mediaId: "netflix:42", contextKey: "netflix:42" });
  assert.equal(clearResult.ok, true);
  assert.equal(clearResult.mediaId, "netflix:42");
  assert.equal(await bytesOf("netflix:42"), 0, "本片已清空");
  assert.ok((await bytesOf("netflix:43")) > 0, "另一片缓存必须保留");

  // 设置页仍保留管理面：统计只对它开放，清全部仍然可用。
  assert.equal((await worker({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS" })).errorCode, "configuration");
  assert.equal((await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE" })).errorCode, "configuration",
    "播放页不能清全部");
  assert.equal((await worker.asSettings({ type: "BILAYER_CLEAR_TRANSLATION_CACHE" })).ok, true);
  assert.equal(await cleared(), true);
});

test("router maps a rejected guidance save to storage_unavailable and rejects unknown messages", async () => {
  const { modules } = await loadModuleGraph({
    modules: { router: new URL("../../extension/src/background/message_router.ts", import.meta.url) },
  });
  const listener = modules.router.createMessageRouter({
    installYouTubeBridge: async () => ({ ok: false }),
    siteAccess: async () => ({ ok: true }),
    provider: {
      testProviderConnection: async () => ({ ok: true }),
      listProviderModels: async () => ({ ok: true }),
      aiReadinessSnapshot: async () => ({ configured: false, cacheIdentity: null, notice: null, tracksNotice: "", unreadNotice: "" }),
    },
    openSettings: async () => ({ ok: true }),
    getSettingsSource: async () => ({ ok: true, source: null }),
    prepareAnnotation: async () => ({ ok: true }),
    dispatchAnnotation: async () => ({ ok: true }),
    cancelAnnotation: () => ({ ok: true }),
    diagnostics: { handleDiagnosticsMessage: async () => ({ ok: true }) },
    guidance: { handle: async () => { throw new Error("storage_unavailable"); } },
    cache: { handleTranslationCacheMessage: async () => ({ ok: true }) },
    getBilibiliContext: async () => ({ ok: true }),
    fetchBilibiliSubtitle: async () => ({ ok: true }),
    fetchSubtitle: async () => ({ ok: true }),
    isSettingsSender: () => false,
    isPotentialContentSender: () => true,
    isOwnUiSender: () => false,
    isReadinessSender: () => false,
    verifiedPlaybackMediaId: async () => "netflix:42",
    allowsSubtitle: () => false,
  });
  const respond = (request) => new Promise((resolve) => {
    const handled = listener(request, sender, resolve);
    assert.equal(handled, true, `消息必须走异步应答路径：${request.type}`);
  });

  assert.deepEqual(plain(await respond({ type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" })), {
    ok: false, errorCode: "storage_unavailable",
  });
  const claimResponse = await respond({
    type: "BILAYER_CLAIM_AI_PROMPT",
    context: eligibleContext,
    mediaId: "netflix:42",
    contextKey: "netflix:42",
  });
  assert.deepEqual(plain(claimResponse), {
    ok: false, errorCode: "storage_unavailable",
  });
  assert.equal(listener({ type: "BILAYER_UNKNOWN" }, sender, () => assert.fail("未知消息不得应答")), false);
});

test("a stale playback identity is rejected once the tab has navigated", async () => {
  let liveUrl = "https://www.netflix.com/watch/42";
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  }, { aiCacheMode: "local" }, true, {}, {}, { getTab: (tabId) => Promise.resolve({ id: tabId, url: liveUrl }) });
  const identity = { mediaId: "netflix:42", contextKey: "netflix:42" };
  const tabbedSender = { id: "extension-id", tab: { id: 5201, url: "https://www.netflix.com/watch/42" } };
  const grant = await worker(claim(identity), tabbedSender);
  assert.equal(grant.allowed, true);

  liveUrl = "https://www.netflix.com/watch/99";
  assert.equal((await worker(claim(identity), tabbedSender)).errorCode, "configuration",
    "tab 已换片时旧身份的消息必须被拒");
  assert.equal((await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", ...identity }, tabbedSender)).errorCode,
    "configuration", "换片后也不能用旧身份清缓存");
  const guidance = (await worker({ type: "BILAYER_READ_GUIDANCE" })).guidance;
  assert.equal(guidance.aiPromptCount, 0, "被拒或未曝光的领取不改变计数");
  const exposure = { type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", ...identity, reservationId: grant.reservation.id };
  const browsing = { ...tabbedSender, tab: { ...tabbedSender.tab, url: "https://www.netflix.com/browse" } };
  assert.equal((await worker(exposure, { ...browsing, id: "not-the-extension" })).errorCode, "configuration");
  assert.equal((await worker(exposure, browsing)).recorded, true, "离开播放页后仍可结清先前已发生的曝光");
});

test("av routes authorize claims and scoped clears through the pagelist identity, not a BV prefix", async () => {
  const site = createBilibiliFetcher();
  const worker = createWorker(site.fetcher, { aiCacheMode: "local" });
  const avSender = {
    id: "extension-id",
    frameId: 0,
    url: "https://www.bilibili.com/video/av987654321?p=1",
    tab: { id: 7401, url: "https://www.bilibili.com/video/av987654321?p=1" },
  };
  // 规范 mediaId 恒为 bilibili:BV…:CID，由 pagelist/CID 与页面原生快照共同证明。
  const identity = { mediaId: "bilibili:BV1TEST00001:99887766", contextKey: "bilibili:av987654321:p:1" };
  assert.equal((await worker(claim(identity), avSender)).allowed, true, "av 路由不得因子串前缀核对被拒");

  assert.equal((await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", ...identity }, avSender)).ok, true,
    "av 路由同样只能清自己这一片");

  // 身份必须来自证明：谎报另一条 bvid 或另一页 cid 仍被拒。
  for (const forged of ["bilibili:BV1OTHER0000:99887766", "bilibili:BV1TEST00001:99887767"]) {
    assert.equal((await worker(claim({ ...identity, mediaId: forged }), avSender)).errorCode, "configuration", forged);
  }
});
