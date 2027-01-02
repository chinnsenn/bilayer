/**
 * [INPUT]: 共享设置合同、站点表与本地预览场景。
 * [OUTPUT]: 提供预览用的 WebExtension API、存储事件和可复现的术语表错误。
 * [POS]: 供独立 UI 预览调用的宿主适配器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { createDefaultSettings, CACHE_DEFAULTS } from "../../extension/src/settingsDefaults";
import { prepareImportedSettingsUpdate, validateSettingsImportPatch } from "../../extension/src/settingsTransfer";
import { getSite, listSites, optionalSiteSpecs, siteForUrl, YOUTUBE_PRIVACY_EMBED_ID } from "../../extension/src/siteRegistry";
import type { Provider, ProviderMutation } from "../../extension/src/settingsTypes";
import type { DailyUsageRow } from "../../extension/src/diagnosticsTypes";
import { GLOSSARY_SOURCE_ORIGINS, type GlossaryMessage } from "../../extension/src/glossary";
import { reserveInferenceBatch, saveInferenceBatch, view as glossaryView, work as glossaryWork } from "../../extension/src/background/glossary_store";
import { resolveGroupId } from "../../ui/src/settings/groups";
import type { LiveFixture } from "./translationLiveFixture";
import { LOCALE_ENTRIES } from "../../extension/src/localeRegistry";
import { buildPseudoBundle } from "./pseudoLocale";
import enBundle from "../../extension/locales/en.json";

const LOCALE_URLS = import.meta.glob<string>("../../extension/locales/*.json", {
  query: "?url",
  import: "default",
  eager: true,
});
const PSEUDO_DATA_URL = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(buildPseudoBundle(enBundle)))}`;

export interface PreviewShimOptions {
  language: string;
  theme: "light" | "dark";
  partialSiteAccess?: boolean;
  live?: LiveFixture;
  reducedMotion?: boolean;
}

const PREVIEW_URL = "https://www.netflix.com/watch/81629304";

function sampleProviders(): Provider[] {
  return [
    {
      id: "preview-openai",
      name: "OpenAI",
      templateId: "openai",
      endpoint: "https://api.openai.com/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "sk-preview-demo-key",
      model: "gpt-4.1-mini",
      headers: [],
      modelParameters: { temperature: null, top_p: null, max_tokens: null },
    },
    {
      id: "preview-deepseek",
      name: "DeepSeek",
      templateId: "deepseek",
      endpoint: "https://api.deepseek.com/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "sk-preview-deepseek",
      model: "deepseek-chat",
      headers: [],
      modelParameters: { temperature: null, top_p: null, max_tokens: null },
    },
  ];
}

function sampleDiagnostics(now: number): Array<Record<string, unknown>> {
  return [
    {
      id: 105,
      generation: 1,
      at: now - 30_000,
      completedAt: now - 28_900,
      durationMs: 1100,
      task: "translation",
      state: "abnormal",
      siteId: "netflix",
      mediaId: "netflix:81629304",
      sourceLanguage: "en",
      targetLanguage: "zh-Hans",
      providerId: "preview-openai",
      providerName: "OpenAI",
      model: "gpt-4.1-mini",
      batchId: "b-7f32",
      attempt: 1,
      validated: false,
      stage: "dispatched",
      classification: "user_action",
      acceptedCount: 0,
      expectedCount: 6,
      firstLineMs: null,
      repairAttempts: 0,
      normalizedDropped: 0,
      failureCategory: "request",
      errorCode: "authentication",
      error: "authentication",
      failure: { reason: "authentication", errorCode: "authentication", stage: "dispatched" },
      request: {
        kind: "translation_block",
        url: "https://api.openai.com/v1/chat/completions",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-4.1-mini", stream: true }, null, 2),
      },
      response: {
        status: 401,
        block: {
          at: now - 30_000,
          completedAt: now - 28_900,
          blockId: "b-7f32",
          outcome: "failed",
          reason: "authentication",
          classification: "user_action",
          stage: "dispatched",
          timing: { dispatchedAt: now - 29_940, completedAt: now - 28_900 },
          counts: { expected: 6, accepted: 0, missing: 6 },
          input: {
            expectedIds: ["c1", "c2"],
            items: [
              { id: "c1", text: "Sometimes the quietest layer carries the whole scene." },
              { id: "c2", text: "Hold steady until the corridor clears." },
            ],
          },
          accepted: [],
        },
      },
    },
    {
      id: 104,
      generation: 1,
      at: now - 45_000,
      completedAt: now - 41_800,
      durationMs: 3200,
      task: "translation",
      state: "abnormal",
      siteId: "netflix",
      mediaId: "netflix:81629304",
      sourceLanguage: "en",
      targetLanguage: "zh-Hans",
      providerId: "preview-openai",
      providerName: "OpenAI",
      model: "gpt-4.1-mini",
      batchId: "b-7f31",
      attempt: 2,
      validated: false,
      stage: "dispatched",
      classification: "rate_limit",
      acceptedCount: 1,
      expectedCount: 2,
      firstLineMs: 680,
      repairAttempts: 1,
      normalizedDropped: 1,
      failureCategory: "request",
      errorCode: "rate_limit",
      error: "rate_limit",
      failure: { reason: "rate_limit", errorCode: "rate_limit", stage: "dispatched" },
      request: {
        kind: "translation_block",
        url: "https://api.openai.com/v1/chat/completions",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-4.1-mini", stream: true }, null, 2),
      },
      response: {
        status: 429,
        block: {
          at: now - 45_000,
          completedAt: now - 41_800,
          blockId: "b-7f31",
          outcome: "partial",
          reason: "rate_limit",
          classification: "rate_limit",
          stage: "dispatched",
          timing: { dispatchedAt: now - 44_920, firstAcceptedAt: now - 44_240, lastAcceptedAt: now - 42_100, completedAt: now - 41_800 },
          counts: { expected: 2, accepted: 1, missing: 1 },
          normalizedDropped: 1,
          repair: { attempts: 1, requestedIds: ["c2"], recoveredIds: [], exhausted: true },
          input: {
            expectedIds: ["c1", "c2"],
            items: [
              { id: "c1", text: "Sometimes the quietest layer carries the whole scene." },
              { id: "c2", text: "Every frame holds one unspoken decision." },
            ],
          },
          accepted: [{ id: "c1", text: "有时最安静的那一层扛着整场戏。" }],
        },
      },
    },
    {
      id: 103,
      generation: 1,
      at: now - 92_000,
      completedAt: now - 90_900,
      durationMs: 1100,
      task: "translation",
      state: "normal",
      siteId: "netflix",
      mediaId: "netflix:81629304",
      sourceLanguage: "en",
      targetLanguage: "zh-Hans",
      providerId: "preview-openai",
      providerName: "OpenAI",
      model: "gpt-4.1-mini",
      batchId: "b-7f30",
      attempt: 1,
      validated: true,
      stage: "dispatched",
      classification: null,
      acceptedCount: 2,
      expectedCount: 2,
      firstLineMs: 420,
      repairAttempts: 0,
      normalizedDropped: 0,
      failureCategory: null,
      request: {
        kind: "translation_block",
        url: "https://api.openai.com/v1/chat/completions",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-4.1-mini", messages: [{ role: "user", content: "c1\tThe next line lands before the light fades." }] }, null, 2),
      },
      response: {
        status: 200,
        block: {
          at: now - 92_000,
          completedAt: now - 90_900,
          blockId: "b-7f30",
          outcome: "completed",
          stage: "dispatched",
          timing: { dispatchedAt: now - 91_960, firstAcceptedAt: now - 91_540, lastAcceptedAt: now - 90_940, completedAt: now - 90_900 },
          counts: { expected: 2, accepted: 2, missing: 0 },
          normalizedDropped: 0,
          input: {
            expectedIds: ["c1", "c2"],
            items: [
              { id: "c1", text: "The next line lands before the light fades." },
              { id: "c2", text: "Keep the voice calm and grounded." },
            ],
          },
          accepted: [
            { id: "c1", text: "下一句在光淡去之前落下。" },
            { id: "c2", text: "保持语气平静而沉稳。" },
          ],
        },
      },
    },
    {
      id: 102,
      generation: 1,
      at: now - 210_000,
      completedAt: now - 208_800,
      durationMs: 1200,
      task: "connectivity",
      state: "normal",
      siteId: "settings",
      mediaId: "",
      providerId: "preview-openai",
      providerName: "OpenAI",
      model: "gpt-4.1-mini",
      batchId: "test-1",
      attempt: 1,
      validated: true,
      request: { url: "https://api.openai.com/v1/chat/completions", method: "POST", headers: {}, body: "{}" },
      response: { status: 200, headers: {}, body: "1\t连接正常。" },
    },
  ];
}

export function installPreviewChromeShim(options: PreviewShimOptions): () => void {
  const route = siteForUrl(PREVIEW_URL);
  const params = new URL(location.href).searchParams;
  const playbackScenario = params.get("playback");
  const previewYoutubeUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const dark = options.theme === "dark";

  // 让 BlThemeRoot 的 matchMedia 跟随预览工具栏的浅/深色切换
  const originalMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = ((query: string): MediaQueryList => {
    const scheme = query.includes("prefers-color-scheme");
    if (scheme || (options.reducedMotion && query.includes("prefers-reduced-motion"))) {
      const matches = scheme ? (query.includes("dark") ? dark : !dark) : query.includes(": reduce");
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      };
    }
    return originalMatchMedia(query);
  }) as typeof window.matchMedia;

  try {
    localStorage.setItem("bilayer.uiLanguage", options.language === "pseudo" ? "en" : options.language);
  } catch { /* ignore */ }

  const defaults = createDefaultSettings(
    options.language === "pseudo" ? "en" : (LOCALE_ENTRIES.find((entry) => entry.id === options.language)?.bcp47 ?? "en"),
  );
  const glossaryScenario = params.get("glossary");
  const previewGlossaryEnabled = glossaryScenario === "1";
  const previewGlossarySaved = glossaryScenario === "saved";
  let failedReviewAction = params.get("glossary-review-error");
  const tmdbOrigin = GLOSSARY_SOURCE_ORIGINS.tmdb[0]!;
  let denyTmdbPermission = params.get("tmdb-permission") === "deny-once";
  let previewTmdbConfigured = false;
  let previewTmdbEnabled = false;
  let previewTmdbPermission = false;
  type TmdbCheckOutcome = "valid" | "invalid_key" | "network" | "rate_limit";
  let previewTmdbLastCheck: { outcome: TmdbCheckOutcome; at: number } | undefined;
  const tmdbCheck = params.get("tmdb-check");
  let nextTmdbCheck: TmdbCheckOutcome = tmdbCheck === "invalid_key" || tmdbCheck === "network" || tmdbCheck === "rate_limit" ? tmdbCheck : "valid";
  const store: Record<string, unknown> = {
    ...defaults,
    ...CACHE_DEFAULTS,
    ...(previewGlossaryEnabled || previewGlossarySaved ? { aiTargetLanguage: "zh-Hans" } : {}),
    uiLanguage: options.language === "pseudo" ? "en" : options.language,
    aiGlossaryEnabled: previewGlossaryEnabled,
    aiGlossaryInferenceEnabled: previewGlossaryEnabled || previewGlossarySaved,
    aiGlossaryPlotEnabled: previewGlossarySaved,
    aiProviderId: "preview-openai",
    advancedDiagnostics: false,
    aiStyleGuide: "字幕保持口语、短句优先；人名不翻译；保留原文标点风格。",
    providers: sampleProviders(),
    guidance: { ...defaults.guidance, settingsSeen: new URL(location.href).searchParams.get("settings-guide") !== "1", entrySeen: true, panelSeen: true },
  };
  const grantedSites: Record<string, boolean> = Object.fromEntries(listSites().map((site) => [
    site.id,
    site.registration === "static" && (site.id !== "bilibili" || options.partialSiteAccess === false),
  ]));
  // 增强隐私嵌入单独授权，启停沿用 YouTube 偏好。
  grantedSites[YOUTUBE_PRIVACY_EMBED_ID] = false;
  const siteIdForOrigin = (origin: string): string | undefined =>
    optionalSiteSpecs().find((site) => site.matches.includes(origin))?.id ?? siteForUrl(origin.replace("*", ""))?.siteId;

  let diagnosticsEnabled = playbackScenario === null;
  let diagnosticsGeneration = 1;
  let diagnosticsVersion = 1;
  let diagnosticsRecords = sampleDiagnostics(Date.now());
  if (playbackScenario && playbackScenario !== "error") {
    diagnosticsRecords = diagnosticsRecords.filter((record) => record.state === "normal");
  }
  if (playbackScenario === "error") {
    diagnosticsRecords[0] = { ...diagnosticsRecords[0], siteId: "youtube", mediaId: "youtube:dQw4w9WgXcQ", httpStatus: 401 };
  }
  let cacheStats = { bytes: 4_823_449, subtitleCount: 1204, episodeCount: 18, currentBytes: 312_000, currentSubtitleCount: 94 };
  const usageDate = new Date();
  let dailyUsageRows: DailyUsageRow[] = [{
    day: `${usageDate.getFullYear()}-${String(usageDate.getMonth() + 1).padStart(2, "0")}-${String(usageDate.getDate()).padStart(2, "0")}`,
    providerId: "preview-openai",
    providerName: "OpenAI",
    model: "gpt-4.1-mini",
    upstreamCalls: 21,
    translatedCues: 86,
    cacheHits: 14,
    reportedCalls: 18,
    inputTokens: 21940,
    outputTokens: 5760,
    totalTokens: 27700,
    inputReportedCalls: 18,
    outputReportedCalls: 18,
    totalReportedCalls: 18,
  }];

  const storageListeners = new Set<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void>();
  const runtimeListeners = new Set<(...args: unknown[]) => void>();

  function emitStorageChanges(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): void {
    for (const listener of storageListeners) {
      try { listener(changes, "local"); } catch { /* ignore */ }
    }
  }

  function writeStorage(patch: Record<string, unknown>): void {
    const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
    for (const [key, value] of Object.entries(patch)) {
      changes[key] = { oldValue: store[key], newValue: value };
      store[key] = value;
    }
    emitStorageChanges(changes);
  }

  function mutateProvider(op: ProviderMutation): Record<string, unknown> {
    const providers = [...(store.providers as Provider[])];
    let aiProviderId = String(store.aiProviderId ?? "");
    const oldProviders = store.providers;
    const oldSelected = store.aiProviderId;
    if (op.kind === "select") {
      aiProviderId = op.id;
    } else if (op.kind === "add") {
      const next: Provider = { ...op.provider, id: op.provider.id || `preview-${Date.now()}` };
      providers.push(next);
      if (!aiProviderId) aiProviderId = next.id;
    } else if (op.kind === "patch") {
      const idx = providers.findIndex((p) => p.id === op.id);
      if (idx >= 0) {
        const { pendingSecrets, ...rest } = op.patch;
        providers[idx] = {
          ...providers[idx],
          ...rest,
          ...(pendingSecrets === null ? { pendingSecrets: undefined } : pendingSecrets ? { pendingSecrets } : {}),
        };
      }
    } else if (op.kind === "remove") {
      const nextList = providers.filter((p) => p.id !== op.id);
      providers.splice(0, providers.length, ...nextList);
      if (aiProviderId === op.id) aiProviderId = providers[0]?.id ?? "";
    }
    store.providers = providers;
    store.aiProviderId = aiProviderId;
    emitStorageChanges({
      providers: { oldValue: oldProviders, newValue: providers },
      aiProviderId: { oldValue: oldSelected, newValue: aiProviderId },
    });
    return { ok: true, providers, aiProviderId };
  }

  function queryDiagnostics(msg: Record<string, unknown>): Record<string, unknown> {
    const filter = String(msg.filter ?? "all");
    const search = String(msg.search ?? "").trim().toLowerCase();
    const isAbnormal = (r: Record<string, unknown>) => r.state === "abnormal" || r.validated === false;
    const allCount = diagnosticsRecords.length;
    const abnormalCount = diagnosticsRecords.filter(isAbnormal).length;
    const normalCount = allCount - abnormalCount;
    const matchingCounts = { all: 0, normal: 0, abnormal: 0, pending: 0 };
    const filtered = diagnosticsRecords.filter((r) => {
      const { request: _request, response: _response, ...summary } = r;
      if (search && !JSON.stringify(summary).toLowerCase().includes(search)) return false;
      const abnormal = isAbnormal(r);
      matchingCounts.all += 1;
      matchingCounts[abnormal ? "abnormal" : "normal"] += 1;
      return filter === "normal" ? !abnormal : filter === "abnormal" ? abnormal : true;
    });
    const counts = { all: allCount, normal: normalCount, abnormal: abnormalCount, pending: 0 };
    const clusterMap = new Map<string, {
      reason: string | null;
      classification: string | null;
      stage: string | null;
      count: number;
      queryTerm: string;
      latestAt: number | null;
      latestSiteId: string | null;
      latestProviderName: string | null;
      latestRecordId: unknown;
    }>();
    for (const r of diagnosticsRecords) {
      if (!isAbnormal(r)) continue;
      const reason = typeof r.errorCode === "string" ? r.errorCode : typeof r.error === "string" ? r.error : "unknown";
      const classification = typeof r.classification === "string" ? r.classification : null;
      const stage = typeof r.stage === "string" ? r.stage : null;
      const latestAt = typeof r.at === "number" ? r.at : null;
      const latestSiteId = typeof r.siteId === "string" ? r.siteId : null;
      const latestProviderName = typeof r.providerName === "string" ? r.providerName : null;
      const key = `${classification ?? "none"}:${reason}`;
      const prev = clusterMap.get(key);
      if (prev) {
        prev.count += 1;
        if (latestAt !== null && (prev.latestAt === null || latestAt > prev.latestAt)) {
          prev.latestAt = latestAt;
          prev.latestSiteId = latestSiteId;
          prev.latestProviderName = latestProviderName;
          prev.latestRecordId = r.id;
        }
      } else {
        clusterMap.set(key, { reason, classification, stage, count: 1, queryTerm: reason, latestAt, latestSiteId, latestProviderName,
          latestRecordId: r.id });
      }
    }
    const clusters = [...clusterMap.entries()].map(([key, v]) => ({ key, ...v }));
    const summaries = filtered.map(({ request: _request, response: _response, ...summary }) => summary);
    const limit = typeof msg.limit === "number" ? msg.limit : 100;
    return {
      ok: true,
      generation: diagnosticsGeneration,
      version: diagnosticsVersion,
      enabled: diagnosticsEnabled,
      preferenceKnown: true,
      ...(msg.view === "status" ? {} : { records: summaries.slice(0, limit) }),
      nextCursor: null,
      total: filtered.length,
      counts,
      matchingCounts,
      clusters,
    };
  }

  const previewTabState = {
    siteId: route?.siteId ?? "netflix",
    siteName: route?.siteName ?? "Netflix",
    contextKey: route?.contextKey ?? "netflix:81629304",
    mediaId: route?.mediaId ?? "netflix:81629304",
    watchId: route?.watchId ?? "81629304",
    url: PREVIEW_URL,
    subtitleAvailability: "available",
    playbackDiagnostics: {
      source: "site", cue: { id: "0", status: "ready" }, inFlight: 0, failure: null, retryAt: null,
      translatedAheadMs: null, providerName: null, newTranslatedCues: 0, cacheHits: 0,
    },
    nativeSelection: { state: "on", trackKey: "en:human" },
    tracks: [
      { key: "zh-Hans:human", language: "zh-Hans", label: "中文（简体）", type: "text", origin: "human" },
      { key: "en:human", language: "en", label: "English", type: "text", origin: "human" },
      { key: "ja:site-translation", language: "ja", label: "日本語", type: "text", origin: "site-translation" },
    ],
    resolved: {
      first: { status: "ready", source: { kind: "native", key: "en:human", language: "en" } },
      second: { status: "ready", source: { kind: "native", key: "zh-Hans:human", language: "zh-Hans" } },
    },
    providerReadiness: { configured: true },
  };
  const previewYoutubeState = {
    ...previewTabState,
    siteId: "youtube",
    siteName: "YouTube",
    contextKey: "youtube:dQw4w9WgXcQ",
    mediaId: "youtube:dQw4w9WgXcQ",
    watchId: "dQw4w9WgXcQ",
    url: previewYoutubeUrl,
    playbackDiagnostics: {
      source: "ai", cue: { id: "preview-cue", status: playbackScenario === "error" ? "waiting" : "ready" },
      inFlight: playbackScenario === "error" ? 0 : 1,
      failure: playbackScenario === "error" ? { reason: "authentication", classification: "user_action", batchId: "b-7f32" } : null,
      retryAt: null, translatedAheadMs: 72_000, providerName: "OpenAI", newTranslatedCues: 48, cacheHits: 96,
    },
  };
  const netflixTab = { id: 101, url: PREVIEW_URL, title: "The Quiet Layer - Netflix" };
  const youtubeTab = { id: 102, url: previewYoutubeUrl, title: "The Art of Code - YouTube" };
  const youtubeScenario = playbackScenario === "ai" || playbackScenario === "error" || options.live !== undefined;
  let previewPlaybackTabs = playbackScenario === "multiple" ? [netflixTab, youtubeTab]
    : youtubeScenario ? [youtubeTab] : playbackScenario === "single" || playbackScenario === "platform" ? [netflixTab] : [];

  function reply<T>(value: T, callback?: (value: T) => void): Promise<T> | undefined {
    if (callback) {
      queueMicrotask(() => callback(value));
      return;
    }
    return Promise.resolve(value);
  }

  const chromeShim = {
    runtime: {
      id: "bilayer-dev-preview",
      lastError: null,
      getManifest: () => ({
        version: "0.3.0",
        version_name: "0.3.0 · preview",
      }),
      getURL: (path: string) => {
        if (options.language === "pseudo" && /locales\/en\.json$/.test(path)) return PSEUDO_DATA_URL;
        const match = /locales\/([\w-]+)\.json$/.exec(path);
        if (match) {
          const target = LOCALE_URLS[`../../extension/locales/${match[1]}.json`];
          if (target) return new URL(target, location.href).href;
        }
        return new URL(path.replace(/^\//, ""), location.href).href;
      },
      sendMessage: (msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        const type = String(msg?.type ?? "");
        let res: unknown = { ok: true };
        if (type === "glossary") {
          if ((msg.action === "acceptInference" || msg.action === "rejectInference") && msg.action === failedReviewAction) {
            failedReviewAction = null;
            return reply({ ok: false, errorCode: "storage" }, cb);
          }
          const result = previewGlossary.then((service) => service.handle(msg as GlossaryMessage, msg.action === "readWork" || msg.workId !== undefined));
          if (cb) { void result.then(cb, () => cb({ ok: false, errorCode: "storage" })); return; }
          return result;
        } else if (type === "BILAYER_TMDB_CREDENTIAL") {
          // The preview keeps only credential presence, even if text is pasted into the form.
          const action = msg.action;
          if (action === "save" || action === "remove") {
            previewTmdbConfigured = action === "save";
            previewTmdbEnabled = previewTmdbPermission = false;
            previewTmdbLastCheck = undefined;
          } else if (action === "enable" || action === "retry") {
            if (!previewTmdbConfigured) return reply({ ok: false, errorCode: "missing_key" }, cb);
            if (action === "retry" && !previewTmdbEnabled) return reply({ ok: false, errorCode: "disabled" }, cb);
            if (!previewTmdbPermission) return reply({ ok: false, errorCode: "permission" }, cb);
            if (action === "enable") previewTmdbEnabled = true;
            previewTmdbLastCheck = { outcome: nextTmdbCheck, at: Date.now() };
            nextTmdbCheck = "valid";
          } else if (action === "disable") {
            previewTmdbEnabled = false;
          }
          if (action === "save" || action === "remove" || action === "enable" || action === "disable") {
            const sources = (store.aiGlossarySources as string[]).filter((source) => source !== "tmdb");
            writeStorage({ aiGlossarySources: previewTmdbEnabled ? [...sources, "tmdb"] : sources });
          }
          res = { ok: true, configured: previewTmdbConfigured, enabled: previewTmdbEnabled,
            authorized: previewTmdbPermission, ...(previewTmdbLastCheck ? { lastCheck: previewTmdbLastCheck } : {}) };
        } else if (type === "BILAYER_OPEN_GLOSSARY") {
          res = { ok: true, glossary: { ...(msg.target as object), token: crypto.randomUUID() } };
        } else if (type === "BILAYER_OPEN_SETTINGS") {
          const url = new URL("/surface-frame.html", location.href);
          url.searchParams.set("surface", "settings");
          url.searchParams.set("language", options.language);
          url.searchParams.set("theme", options.theme);
          url.searchParams.set("tab", resolveGroupId(msg.tab) ?? "subtitles");
          const opened = window.open(url.href, "_blank", "popup,width=1240,height=940");
          res = opened ? { ok: true } : { ok: false, errorCode: "unavailable" };
        } else if (type === "BILAYER_AUTHORIZE_SETTINGS_DRAWER") {
          res = { ok: true, request: null, ...(store.aiGlossaryEnabled && new URL(location.href).searchParams.get("drawer") === "1"
            ? { glossary: { token: "preview-glossary", mediaId: "netflix:81629304", contextKey: route?.contextKey ?? "",
                sourceLanguage: "en", targetLanguage: "zh-Hans", workId: "wikidata:Q45", title: "The Glass Harbor", intent: "view" } } : {}) };
        } else if (type === "BILAYER_READ_GUIDANCE") {
          res = { ok: true, guidance: store.guidance };
        } else if (type === "BILAYER_MARK_GUIDANCE") {
          const mark = typeof msg.mark === "string" ? msg.mark : "";
          if (mark && store.guidance && typeof store.guidance === "object") {
            (store.guidance as Record<string, unknown>)[mark] = true;
          }
          res = { ok: true, guidance: store.guidance };
        } else if (type === "BILAYER_SETTINGS_GET_TAB_STATE") {
          let state: Record<string, unknown> | null = msg.tabId === 101 ? previewTabState : msg.tabId === 102 ? previewYoutubeState : null;
          if (msg.tabId === 102 && options.live) {
            const snapshot = options.live.snapshot();
            state = {
              ...previewYoutubeState,
              playbackDiagnostics: snapshot.state,
              ...(msg.includeLivePreview === true ? { liveTranslationPreview: snapshot.cues } : {}),
            };
          }
          res = state ? { ok: true, state } : { ok: false, errorCode: "not_found" };
        } else if (type === "BILAYER_SETTINGS_QUERY_ACTIVE_TABS") {
          res = { ok: true, tabs: previewPlaybackTabs };
        } else if (type === "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB") {
          const selected = previewPlaybackTabs.find((tab) => tab.id === msg.tabId);
          if (selected) previewPlaybackTabs = [selected];
          res = selected ? { ok: true } : { ok: false, errorCode: "not_found" };
        } else if (type === "BILAYER_GET_SETTINGS_SOURCE") {
          const source = youtubeScenario
            ? { tabId: 102, siteId: "youtube", contextKey: previewYoutubeState.contextKey, title: youtubeTab.title }
            : { tabId: 101, siteId: "netflix", contextKey: previewTabState.contextKey, title: netflixTab.title };
          res = { ok: true, source: playbackScenario === "none" ? null : source };
        } else if (type === "BILAYER_SETTINGS_CACHE_ACTION") {
          const state = msg.tabId === 101 ? previewTabState : msg.tabId === 102 ? previewYoutubeState : null;
          res = state && state.mediaId === msg.mediaId ? { ok: true, result: { ok: true, mediaId: state.mediaId } }
            : { ok: false, errorCode: "context_changed" };
        } else if (type === "BILAYER_GET_SITE_ACCESS" || type === "BILAYER_SYNC_SITE_ACCESS") {
          res = {
            ok: true,
            sites: Object.entries(grantedSites).map(([siteId, granted]) => ({
              siteId,
              granted,
              registration: !granted ? "permission_denied"
                : getSite(siteId)?.registration === "static" ? "static"
                  : (store.sites as Record<string, boolean>)[siteId === YOUTUBE_PRIVACY_EMBED_ID ? "youtube" : siteId] ? "dynamic" : "disabled",
            })),
          };
        } else if (type === "BILAYER_MUTATE_PROVIDER") {
          const operation = msg.operation as { kind?: string; settings?: unknown };
          if (operation?.kind === "importSettings") {
            const checked = validateSettingsImportPatch(operation.settings);
            if (checked.ok) {
              const prepared = prepareImportedSettingsUpdate(checked.settings, store.providers);
              if (Object.keys(prepared.update).length) writeStorage(prepared.update);
              res = { ok: true, ...prepared };
            } else res = checked;
          } else res = mutateProvider(msg.operation as ProviderMutation);
        } else if (type === "BILAYER_TEST_PROVIDER") {
          res = { ok: true, latencyMs: 420, translated: "连接正常。" };
        } else if (type === "BILAYER_LIST_MODELS") {
          res = { ok: true, models: ["gpt-4.1-mini", "gpt-4.1", "deepseek-chat"] };
        } else if (type === "BILAYER_GET_DAILY_USAGE") {
          res = { ok: true, rows: dailyUsageRows };
        } else if (type === "BILAYER_CLEAR_DAILY_USAGE") {
          dailyUsageRows = [];
          res = { ok: true };
        } else if (type === "BILAYER_GET_TRANSLATION_CACHE_STATS") {
          res = { ok: true, ...cacheStats };
        } else if (type === "BILAYER_CLEAR_TRANSLATION_CACHE") {
          cacheStats = typeof msg.mediaId === "string"
            ? { ...cacheStats, bytes: cacheStats.bytes - cacheStats.currentBytes,
              subtitleCount: cacheStats.subtitleCount - cacheStats.currentSubtitleCount,
              episodeCount: Math.max(0, cacheStats.episodeCount - Number(cacheStats.currentBytes > 0)), currentBytes: 0, currentSubtitleCount: 0 }
            : { bytes: 0, subtitleCount: 0, episodeCount: 0, currentBytes: 0, currentSubtitleCount: 0 };
          res = { ok: true };
        } else if (type === "BILAYER_QUERY_RAW_DIAGNOSTICS") {
          res = queryDiagnostics(msg);
        } else if (type === "BILAYER_GET_RAW_DIAGNOSTIC") {
          const found = diagnosticsRecords.find((r) => String(r.id) === String(msg.id)) ?? null;
          res = found ? { ok: true, generation: diagnosticsGeneration, version: diagnosticsVersion, record: found, relatedAttempts: [] }
            : { ok: false, errorCode: "not_found" };
        } else if (type === "BILAYER_SET_RAW_DIAGNOSTICS") {
          diagnosticsEnabled = Boolean(msg.enabled);
          res = { ok: true, enabled: diagnosticsEnabled, persisted: true };
        } else if (type === "BILAYER_CLEAR_RAW_DIAGNOSTICS") {
          diagnosticsRecords = [];
          res = { ok: true, generation: ++diagnosticsGeneration, version: ++diagnosticsVersion };
        } else if (type === "BILAYER_EXPORT_RAW_DIAGNOSTICS") {
          const raw = msg.mode === "raw";
          const query = queryDiagnostics(msg);
          const matches = query.records as Array<Record<string, unknown>>;
          const records = raw ? diagnosticsRecords.filter((record) => matches.some((match) => match.id === record.id))
            : matches.map(({ id, task, state: status, durationMs, classification }) => ({ id, task, status, durationMs, classification }));
          const scope = { filter: msg.filter, count: records.length,
            ...(raw ? { search: msg.search } : { hasSearch: Boolean(msg.search) }) };
          const snapshot = { schemaVersion: 2, exportMode: raw ? "raw" : "shareable", scope, records,
            generation: diagnosticsGeneration, version: diagnosticsVersion, exportedAt: new Date().toISOString() };
          const chunk = JSON.stringify(snapshot);
          res = raw && !diagnosticsEnabled ? { ok: false, errorCode: "raw_capture_disabled" }
            : { ok: true, ...snapshot, snapshotId: "preview-report", offset: 0, totalChars: chunk.length, chunk, nextCursor: null };
        }
        return reply(res, cb);
      },
      onMessage: {
        addListener: (fn: (...args: unknown[]) => void) => runtimeListeners.add(fn),
        removeListener: (fn: (...args: unknown[]) => void) => runtimeListeners.delete(fn),
      },
    },
    storage: {
      local: {
        get: (keys: unknown, cb?: (items: Record<string, unknown>) => void) => {
          const out: Record<string, unknown> = {};
          const list = Array.isArray(keys) ? keys : keys && typeof keys === "object" ? Object.keys(keys) : Object.keys(store);
          for (const key of list) {
            if (key in store) out[key] = store[key];
          }
          return reply(out, cb);
        },
        set: (patch: Record<string, unknown>, cb?: () => void) => {
          writeStorage(patch ?? {});
          return reply(undefined, cb);
        },
        remove: (keys: string | string[], cb?: () => void) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete store[k];
          return reply(undefined, cb);
        },
      },
      onChanged: {
        addListener: (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void) => storageListeners.add(fn),
        removeListener: (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void) => storageListeners.delete(fn),
      },
    },
    permissions: {
      contains: (req: { origins?: string[] }, cb?: (granted: boolean) => void) => {
        const origins = req?.origins ?? [];
        const allGranted = origins.every((o) => {
          if (o === tmdbOrigin) return previewTmdbPermission;
          const id = siteIdForOrigin(o);
          return id ? grantedSites[id] === true : true;
        });
        return reply(allGranted, cb);
      },
      request: (req: { origins?: string[] }, cb?: (granted: boolean) => void) => {
        if (denyTmdbPermission && req?.origins?.includes(tmdbOrigin)) {
          denyTmdbPermission = false;
          return reply(false, cb);
        }
        for (const o of req?.origins ?? []) {
          if (o === tmdbOrigin) previewTmdbPermission = true;
          const id = siteIdForOrigin(o);
          if (id) grantedSites[id] = true;
        }
        return reply(true, cb);
      },
      remove: (req: { origins?: string[] }, cb?: (removed: boolean) => void) => {
        for (const origin of req.origins ?? []) {
          const id = siteIdForOrigin(origin);
          if (id) grantedSites[id] = false;
          if (origin === tmdbOrigin) previewTmdbPermission = false;
        }
        return reply(true, cb);
      },
    },
    tabs: {
      query: (_q: unknown, cb?: (tabs: Array<{ id: number; url: string }>) => void) => {
        return reply([{ id: 101, url: PREVIEW_URL }], cb);
      },
      sendMessage: (_tabId: number, msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        const res = msg?.type === "BILAYER_GET_STATE" ? previewTabState : { ok: true };
        return reply(res, cb);
      },
      create: () => {},
      update: () => {},
      getCurrent: (cb?: (tab: undefined) => void) => reply(undefined, cb),
    },
  };

  // 合成名称只用于预览；编辑、删除、撤销与观看记录走真实后台服务和 IndexedDB。
  const previewGlossary = import("../../extension/src/background/glossary_service").then(async ({ createGlossaryService }) => {
    let seedingSavedGlossary = previewGlossarySaved;
    const service = createGlossaryService({ runtime: chromeShim as unknown as typeof chrome,
      // Only the injected synthetic Wikidata client is reachable; never query real providers from previews.
      settings: { read: async (values) => ({ ...values, aiGlossaryEnabled: seedingSavedGlossary || store.aiGlossaryEnabled, aiGlossaryInferenceEnabled: store.aiGlossaryInferenceEnabled, aiGlossarySources: ['wikidata'] }) },
      wikidata: {
        resolveNetflix: async () => [{ qid: "Q45", title: "The Glass Harbor", description: "2023 television series", year: "2023" }],
        search: async () => [{ qid: "Q45", title: "The Glass Harbor", description: "2023 television series", year: "2023" },
          { qid: "Q46", title: "The Glass Harbor", description: "1998 novel", year: "1998" }],
        load: async (_qid, source, target) => ({ title: "The Glass Harbor", entries: [
          { entityId: "Q17", kind: "character", names: { [source]: { label: "Mira", aliases: ["Captain Mira"], source: "wikidata" },
            [target]: { label: "米拉", source: "wikidata" } } },
          { entityId: "Q18", kind: "person", names: { [source]: { label: "Lena Vale", source: "wikidata" },
            [target]: { label: "莉娜·韦尔", source: "wikidata" } } },
          { entityId: "Q19", kind: "character", names: { [target]: { label: "瑞文", source: "wikidata" } } },
        ] }),
      },
    });
    if (previewGlossaryEnabled || previewGlossarySaved) {
      const common = { type: "glossary" as const, mediaId: "netflix:81629304", sourceLanguage: "en", targetLanguage: "zh-Hans" };
      const existing = await service.handle({ ...common, action: "list" });
      if (!existing.works?.length) {
        await service.handle({ ...common, action: "select", qid: "Q45", title: "The Glass Harbor" });
        await service.markSeen?.(common.mediaId, "wikidata:Q45", common.sourceLanguage, common.targetLanguage, ["Q17"], Date.now());
        await service.handle({ ...common, action: "upsert", source: "Harbor", target: "港湾", aliases: [] });
      }
      const work = await glossaryWork("wikidata:Q45");
      if (work) {
        const scope = { mediaId: common.mediaId, sourceLanguage: common.sourceLanguage, targetLanguage: common.targetLanguage, sourceTrackKey: "preview-en", sourceVersion: "1" };
        const cue = new TextEncoder().encode("Raven: The Lantern Guild is at the harbor.");
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", cue)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const now = Date.now();
        const current = () => true;
        if ((await reserveInferenceBatch(work.workId, work.generation, scope, [digest], now, current)).length) {
          const view = await glossaryView(work.workId, common.sourceLanguage, common.targetLanguage, true);
          const raven = view.entries.find((entry) => entry.names[common.targetLanguage]?.label === "瑞文");
          await saveInferenceBatch(work.workId, work.generation, scope, [
            { source: "Lantern Guild", kind: "org", confidence: "candidate", evidence: "mentions", occurrences: 3 },
            ...(raven ? [{ source: "Raven", kind: "character", entityId: raven.entityId, confidence: "verified", evidence: "speaker", occurrences: 2 } as const] : []),
          ], now, current);
        }
      }
    }
    seedingSavedGlossary = false;
    return service;
  });
  Object.defineProperty(globalThis, "chrome", { value: chromeShim, configurable: true, writable: true });
  Object.defineProperty(globalThis, "browser", { value: chromeShim, configurable: true, writable: true });

  return () => {
    const event = { type: "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED" };
    const sender = { id: chromeShim.runtime.id, frameId: 0, tab: youtubeTab };
    for (const listener of runtimeListeners) listener(event, sender);
  };
}
