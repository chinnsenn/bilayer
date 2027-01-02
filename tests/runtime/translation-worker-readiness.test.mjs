import { test } from "vitest";
import assert from "node:assert/strict";
import {
  sender,
  settingsSender,
  settingsSenderNoTab,
  noticeText,
  localeFetcher,
  createWorker,
  readinessRequest,
  unconfiguredProvider,
} from "./helpers/translationWorkerHarness.mjs";

function stripInitialHealth(raw) {
  const value = JSON.parse(JSON.stringify(raw));
  assert.equal(value.health, null);
  assert.equal(typeof value.healthBootId, "string");
  assert.ok(value.healthBootId.length > 0);
  assert.equal(value.healthRevision, 0);
  delete value.health;
  delete value.healthBootId;
  delete value.healthRevision;
  return value;
}

test.each(["en", "zh_CN"])("readiness returns both neutral and AI missing-track wording in %s", async (uiLanguage) => {
  const worker = createWorker(localeFetcher(), { uiLanguage, providers: [], aiProviderId: "" });
  const result = await worker(readinessRequest, sender);
  assert.equal(result.noSubtitlesNotice, uiLanguage === "en" ? "No subtitles" : "没有字幕", "与原型 noSubtitles 文案一致");
  assert.equal(result.tracksNotice, noticeText(uiLanguage, "noticeSubtitleTracksMissing"));
});

test("empty service lists report unconfigured and reject translation without an upstream request", async () => {
  let fetches = 0;
  const worker = createWorker(async () => {
    fetches++;
    throw new Error("must not reach the network");
  }, { providers: [], aiProviderId: "" });
  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), {
    ok: true,
    configured: false,
    cacheIdentity: null,
    providerName: null,
    billing: { kind: "none", pricingUrl: "https://modelpricing.ai/compare" },
    notice: noticeText("en", "noticeProviderMissing"),
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });
  // 无可用服务时不发请求：块以用户需修复失败结束。
  const port = worker.connectBlock();
  port.open({ identity: { providerId: "missing", model: "m", modelParametersKey: "{}" } });
  for (let attempt = 0; attempt < 400 && !port.disconnected; attempt++) await new Promise((resolve) => setImmediate(resolve));
  const failure = port.messages.find((value) => value?.type === "block.failed");
  assert.equal(failure.reason, "configuration", JSON.stringify(failure));
  assert.equal(failure.classification, "user_action");
  assert.equal(fetches, 0);
});

test("AI readiness answers provider configuration and localized hints without any network call", async () => {
  let fetches = 0;
  const worker = createWorker(
    async () => {
      fetches++;
      throw new Error("must not reach the network");
    },
    {
      providers: [{ id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" }],
      aiProviderId: "openai",
    },
  );
  const result = await worker(readinessRequest, sender);
  assert.deepEqual(stripInitialHealth(result), {
    ok: true,
    configured: true,
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "openai", model: "gpt-4o-mini" },
    providerName: "OpenAI 官方",
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: null,
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });
  assert.equal(fetches, 0);
  // 已配置时连“未配置”那句文案都不去解析；两条轨道文案各自独立解析（none 与 unread 的证据不同）
});

test("a credential-less provider counts as ready only when it is the keyless local endpoint", async () => {
  const fetcher = async () => {
    throw new Error("must not reach the network");
  };
  const local = createWorker(fetcher, {
    providers: [
      {
        id: "ollama",
        name: "Ollama",
        endpoint: "http://localhost:11434/v1/chat/completions",
        model: "qwen2.5:7b",
        credential: "",
      },
    ],
    aiProviderId: "ollama",
  });
  assert.deepEqual(stripInitialHealth(await local(readinessRequest, sender)), {
    ok: true,
    configured: true,
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "ollama", model: "qwen2.5:7b" },
    providerName: "Ollama",
    billing: { kind: "local", pricingUrl: "https://modelpricing.ai/compare" },
    notice: null,
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });

  // 远端端点没有凭证（哪怕只是空白）＝不可用，与 popup 的“获取模型/测试连通性”门槛一致
  const remote = createWorker(fetcher, {
    providers: [
      { id: "custom", name: "Custom", endpoint: "https://provider.example/v1/chat/completions", model: "m", credential: "   " },
    ],
    aiProviderId: "custom",
  });
  assert.deepEqual(stripInitialHealth(await remote(readinessRequest, sender)), {
    ok: true,
    configured: false,
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "custom", model: "m" },
    providerName: "Custom",
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: noticeText("en", "noticeProviderMissing"),
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });

  // 没有与 aiProviderId 匹配的条目：与翻译侧 pickProvider() 的判定一致，按未配置处理
  const missing = createWorker(fetcher, { providers: [], aiProviderId: "openai" });
  assert.deepEqual(stripInitialHealth(await missing(readinessRequest, sender)), {
    ok: true,
    configured: false,
    cacheIdentity: null,
    providerName: null,
    billing: { kind: "none", pricingUrl: "https://modelpricing.ai/compare" },
    notice: noticeText("en", "noticeProviderMissing"),
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });
});

test("readiness returns the same reference link for official, proxy and loopback endpoints", async () => {
  const noNetwork = async () => {
    throw new Error("must not reach the network");
  };
  const worker = (provider) => createWorker(noNetwork, { providers: [{ id: "p", credential: "k", model: "gpt-4o-mini", ...provider }], aiProviderId: "p" });
  const billing = async (provider) => JSON.parse(JSON.stringify((await worker(provider)(readinessRequest, sender)).billing));
  const known = await billing({ templateId: "openai", endpoint: "" });
  assert.equal(known.kind, "provider");
  assert.equal(known.pricingUrl, "https://modelpricing.ai/compare");
  assert.deepEqual(await billing({ templateId: "openai", endpoint: "https://proxy.example/v1/chat/completions" }), {
    kind: "provider",
    pricingUrl: "https://modelpricing.ai/compare",
  });
  assert.deepEqual(await billing({ endpoint: "http://127.0.0.1:11434/v1/chat/completions" }), {
    kind: "local",
    pricingUrl: "https://modelpricing.ai/compare",
  });
});

test("a missing localization key yields no hint instead of half a sentence", async () => {
  const fetcher = localeFetcher({ texts: new Map([["extension://locales/en.json", { noticeSubtitleTracksMissing: "tracks" }]]) });
  const worker = createWorker(fetcher, { providers: [], aiProviderId: "openai" });
  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), {
    ok: true,
    configured: false,
    cacheIdentity: null,
    providerName: null,
    billing: { kind: "none", pricingUrl: "https://modelpricing.ai/compare" },
    notice: null,
    tracksNotice: "tracks",
    noSubtitlesNotice: "",
    unreadNotice: "",
  });
  assert.deepEqual(fetcher.calls, ["extension://locales/en.json"]);
});

test("a storage read failure reports unavailable instead of inventing a ready state", async () => {
  const worker = createWorker(
    async () => {
      throw new Error("must not reach the network");
    },
    {},
    true,
    {},
    {
      get() {
        throw new Error("storage unavailable");
      },
    },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(await worker(readinessRequest, sender))), { ok: false, errorCode: "unavailable" });
});

test("AI readiness is limited to watch-page content scripts and extension pages", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });

  const hostile = { id: "extension-id", url: "https://evil.example/watch/42", tab: { url: "https://evil.example/watch/42" } };
  const denied = await worker(readinessRequest, hostile);
  assert.deepEqual(JSON.parse(JSON.stringify(denied)), { ok: false, errorCode: "configuration" });
  assert.equal(JSON.stringify(denied).includes("notice"), false);
  // Netflix 的非观剧页（浏览页）同样不在授权范围
  assert.equal(
    (await worker(readinessRequest, { id: "extension-id", tab: { url: "https://www.netflix.com/browse" } })).ok,
    false,
  );
  // 其它扩展 id 即使挂在观剧页上也不行
  assert.equal(
    (await worker(readinessRequest, { id: "other-extension", tab: { url: "https://www.netflix.com/watch/42" } })).ok,
    false,
  );

  // 观剧页内容脚本与设置页、向导页可以问；已删除的诊断页不再是入口。
  assert.equal((await worker(readinessRequest, sender)).ok, true);
  // 设置页现在是窗口/标签页文档（带 tab），旧 action popup 的无 tab 形状也必须继续通过
  assert.equal((await worker(readinessRequest, settingsSender)).ok, true);
  assert.equal((await worker(readinessRequest, settingsSenderNoTab)).ok, true);
  // 其它扩展页面仍被拒。
  assert.equal(
    (
      await worker(readinessRequest, {
        id: "extension-id",
        url: "extension://src/settings/other.html",
        tab: { id: 4, url: "extension://src/settings/other.html" },
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await worker(readinessRequest, {
        id: "extension-id",
        url: "extension://onboarding.html",
        tab: { id: 1, url: "extension://onboarding.html" },
      })
    ).ok,
    true,
  );
  assert.equal(
    (
      await worker(readinessRequest, {
        id: "extension-id",
        url: "extension://src/diagnostics/diagnostics.html",
        tab: { url: "extension://src/diagnostics/diagnostics.html" },
      })
    ).ok,
    false,
  );
});

test("readiness hints follow the stored uiLanguage bundle and fetch it only once", async () => {
  const fetcher = localeFetcher();
  const worker = createWorker(fetcher, { uiLanguage: "zh_CN", ...unconfiguredProvider });
  const expected = {
    ok: true,
    configured: false,
    providerName: "Custom",
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "custom", model: "m" },
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: noticeText("zh_CN", "noticeProviderMissing"),
    tracksNotice: noticeText("zh_CN", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("zh_CN", "noticeNoSubtitles"),
    unreadNotice: noticeText("zh_CN", "noticeSubtitleTracksUnread"),
  };

  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), expected);
  // 命中包内文案后不再回落浏览器语言

  // 缓存：重复询问（含解析器状态在两次调用间变化）不再取包
  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), expected);
  assert.deepEqual(fetcher.calls, ["extension://locales/zh_CN.json"]);
});

test("a concrete uiLanguage resolves its own bundle instead of the browser language", async () => {
  const fetcher = localeFetcher();
  const worker = createWorker(fetcher, { uiLanguage: "en", ...unconfiguredProvider });
  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), {
    ok: true,
    configured: false,
    providerName: "Custom",
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "custom", model: "m" },
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: noticeText("en", "noticeProviderMissing"),
    tracksNotice: noticeText("en", "noticeSubtitleTracksMissing"),
    noSubtitlesNotice: noticeText("en", "noticeNoSubtitles"),
    unreadNotice: noticeText("en", "noticeSubtitleTracksUnread"),
  });
  assert.deepEqual(fetcher.calls, ["extension://locales/en.json"]);
});

test("auto, missing and invalid uiLanguage load only the browser-selected language", async () => {
  for (const stored of [{}, { uiLanguage: "auto" }, { uiLanguage: "zh-CN" }, { uiLanguage: "it" }, { uiLanguage: 7 }]) {
    const fetcher = localeFetcher();
    const worker = createWorker(fetcher, stored, true, { ...stored }, {}, { browserLanguage: "zh-Hans-SG" });
    const result = await worker(readinessRequest, sender);
    assert.equal(result.tracksNotice, noticeText("zh_CN", "noticeSubtitleTracksMissing"));
    assert.equal(result.unreadNotice, noticeText("zh_CN", "noticeSubtitleTracksUnread"));
    assert.deepEqual(fetcher.calls, ["extension://locales/zh_CN.json"]);
  }
  const twFetcher = localeFetcher();
  const twWorker = createWorker(twFetcher, { uiLanguage: "auto" }, true, { uiLanguage: "auto" }, {}, { browserLanguage: "zh-Hant-HK" });
  const twResult = await twWorker(readinessRequest, sender);
  assert.equal(twResult.tracksNotice, noticeText("zh_TW", "noticeSubtitleTracksMissing"));
  assert.deepEqual(twFetcher.calls, ["extension://locales/zh_TW.json"]);
});

test("an unavailable bundle preserves empty caller defaults without failing the answer", async () => {
  const rejected = localeFetcher({ reject: true });
  const worker = createWorker(rejected, { uiLanguage: "zh_CN", ...unconfiguredProvider });
  assert.deepEqual(stripInitialHealth(await worker(readinessRequest, sender)), {
    ok: true,
    configured: false,
    providerName: "Custom",
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "custom", model: "m" },
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: null,
    tracksNotice: "",
    noSubtitlesNotice: "",
    unreadNotice: "",
  });
  await worker(readinessRequest, sender);
  assert.deepEqual(rejected.calls, ["extension://locales/zh_CN.json"]);
  for (const texts of [new Map(), new Map([["extension://locales/zh_CN.json", "{ not json"]])]) {
    const fetcher = localeFetcher({ texts });
    const result = await createWorker(fetcher, { uiLanguage: "zh_CN" })(readinessRequest, sender);
    assert.deepEqual(stripInitialHealth(result), {
      ok: true,
      configured: true,
      providerName: "OpenAI 官方",
      cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "openai", model: "gpt-4o-mini" },
      billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
      notice: null,
      tracksNotice: "",
      noSubtitlesNotice: "",
      unreadNotice: "",
    });
    assert.deepEqual(fetcher.calls, ["extension://locales/zh_CN.json"]);
  }
});

test("missing bundle keys use empty caller defaults and never request another language", async () => {
  const url = "extension://locales/zh_CN.json";
  const fetcher = localeFetcher({
    texts: new Map([
      [
        url,
        {
          noticeProviderMissing: "ZH-PROVIDER",
          noticeSubtitleTracksMissing: "ZH-TRACKS",
        },
      ],
    ]),
  });
  const worker = createWorker(fetcher, { uiLanguage: "zh_CN", ...unconfiguredProvider });
  const result = await worker(readinessRequest, sender);
  assert.deepEqual(stripInitialHealth(result), {
    ok: true,
    configured: false,
    providerName: "Custom",
    cacheIdentity: { modelParametersKey: '{"temperature":0.2}', providerId: "custom", model: "m" },
    billing: { kind: "provider", pricingUrl: "https://modelpricing.ai/compare" },
    notice: "ZH-PROVIDER",
    tracksNotice: "ZH-TRACKS",
    noSubtitlesNotice: "",
    unreadNotice: "",
  });
  assert.deepEqual(fetcher.calls, [url]);
});

test("an explicit retry reaches playback pages even when no failure was recorded", async () => {
  const worker = createWorker(localeFetcher());
  const sent = () => worker.tabCalls.sendMessage.filter(({ request }) => request.type === "BILAYER_PROVIDER_HEALTH_CHANGED");
  const before = (await worker(readinessRequest, sender)).healthRevision;
  const result = await worker({ type: "BILAYER_RETRY_PROVIDER" }, worker.blockSender);
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.revision, before + 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent().length > 0, true);
  assert.equal(sent().at(-1).request.snapshot.revision, before + 1);
  assert.equal((await worker(readinessRequest, sender)).healthRevision, before + 1);
});
