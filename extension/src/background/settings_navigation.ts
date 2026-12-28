/**
 * [INPUT]: 浏览器标签页 API、sender_context、站点路由与可选站点授权。
 * [OUTPUT]: 设置页与抽屉导航、诊断和术语定位、当前播放握手与授权。
 * [POS]: 设置页的后台代理，复核播放标签路由与抽屉授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
// 设置子帧通过后台代理访问 tabs API，以免触发 Safari 的 WebExtensionContext_TabsSendMessage 崩溃。
import * as siteRegistry from "../siteRegistry";
import type { MediaContext } from "../runtimeTypes";
import { createSenderContext, type Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";
import type { DiagnosticsService } from "./diagnostics_service";
import type { DiagnosticDrawerSelection, DiagnosticRecordRef, DiagnosticTask } from "../diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../glossary";

type GlossaryDrawerTarget = Omit<GlossaryDrawerSelection, "token">;
const GLOSSARY_TARGET_KEYS: Readonly<Record<string, true | undefined>> = { mediaId: true, contextKey: true,
  sourceLanguage: true, targetLanguage: true, workId: true, entityId: true, title: true, netflixId: true, netflixKind: true, intent: true, sourceText: true };
function readGlossaryTarget(value: unknown): GlossaryDrawerTarget | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !Object.hasOwn(GLOSSARY_TARGET_KEYS, key))) return null;
  if (typeof value.mediaId !== "string" || (value.mediaId !== "" && !siteRegistry.isValidMediaId(value.mediaId))
    || typeof value.contextKey !== "string" || value.contextKey.length > 1024
    || /[\u0000-\u001f\u007f]/.test(value.contextKey)
    || Boolean(value.mediaId) !== Boolean(value.contextKey)
    || typeof value.intent !== "string" || !["view", "edit", "add", "select"].includes(value.intent)) return null;
  for (const key of ["sourceLanguage", "targetLanguage"]) {
    const language = value[key];
    if (typeof language !== "string" || language.length > 64 || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language)) return null;
    try { new Intl.Locale(language); } catch { return null; }
  }
  if (value.workId !== undefined && (typeof value.workId !== "string" || value.workId.length > 4608
    || !/^(?:wikidata:Q[1-9]\d{0,15}|(?:tvmaze|anilist):[1-9]\d{0,14}|tmdb:(?:tv|movie):[1-9]\d{0,14}|local:(?:[A-Za-z0-9_.!~*'()-]|%[0-9a-fA-F]{2})+)$/.test(value.workId))) return null;
  if (typeof value.workId === "string" && value.workId.startsWith("local:")) {
    try {
      const title = decodeURIComponent(value.workId.slice(6));
      if (!title.trim() || /[\u0000-\u001f\u007f]/.test(title)) return null;
    } catch { return null; }
  }
  if (value.entityId !== undefined && (typeof value.entityId !== "string"
    || !/^(?:Q[1-9]\d{0,15}|(?:tvmaze|anilist):[cp]:[1-9]\d{0,14}|tmdb:p:[1-9]\d{0,14}|tmdb:(?:tv|movie):[1-9]\d{0,14}:c:[0-9a-f]{64}|user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(value.entityId))) return null;
  if (value.title !== undefined && (typeof value.title !== "string" || !value.title.trim()
    || value.title.length > 500 || /[\u0000-\u001f\u007f]/.test(value.title))) return null;
  if (value.netflixId !== undefined && (typeof value.netflixId !== "string" || !/^\d{1,20}$/.test(value.netflixId)
    || !value.mediaId.startsWith("netflix:"))) return null;
  if (value.netflixKind !== undefined && (!value.netflixId || !['standalone', 'series'].includes(String(value.netflixKind)))) return null;
  if (value.netflixId && (value.netflixKind === 'standalone') !== (value.mediaId === `netflix:${value.netflixId}`)) return null;
  if (value.sourceText !== undefined && (value.intent !== "add" || !value.mediaId || typeof value.sourceText !== "string"
    || !value.sourceText.trim() || value.sourceText.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.sourceText))) return null;
  if (value.intent === "edit" && (!value.workId || !value.entityId)) return null;
  return value as GlossaryDrawerTarget;
}
function readGlossarySelection(value: unknown): GlossaryDrawerSelection | null {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token || value.token.length > 200) return null;
  const { token, ...raw } = value;
  const target = readGlossaryTarget(raw);
  return target ? { token, ...target } : null;
}
interface SettingsSource {
  tabId: number;
  siteId: string;
  contextKey: string;
}
// 沿用历史站点探测的标签页枚举与 BILAYER_GET_STATE 握手期限。
const PLAYBACK_TAB_READ_DEADLINE_MS = 600;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value.then === "function";
}
function readRecordRef(value: unknown): DiagnosticRecordRef | null {
  if (!isRecord(value)) return null;
  const id = Number(value.id), generation = Number(value.generation), task = value.task;
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(generation) || generation < 0
      || (task !== "translation" && task !== "annotation")) return null;
  return { id, generation, task };
}
function readDrawerSelection(value: unknown): DiagnosticDrawerSelection | null {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token) return null;
  const primary = readRecordRef(value.primary);
  if (!primary) return null;
  const related = readRecordRef(value.related);
  const cueId = typeof value.cueId === "string" && value.cueId.length > 0 && value.cueId.length <= 200 ? value.cueId : undefined;
  return { token: value.token, primary, ...(related ? { related } : {}), ...(cueId ? { cueId } : {}) };
}

export function createSettingsNavigation({ runtime, senderContext, diagnostics, hasOptionalAccess }: {
  runtime: typeof chrome;
  senderContext: ReturnType<typeof createSenderContext>;
  diagnostics: Pick<DiagnosticsService, "resolveCueRequest">;
  hasOptionalAccess: (siteId: string) => Promise<boolean>;
}) {
  const SETTINGS_PAGE = "settings.html";
  const { currentTabUrl, stripQueryAndHash, isOwnUiSender, isSettingsSender,
    isPotentialContentSender, verifiedPlaybackMediaId } = senderContext;
  // 同一 tab 的抽屉授权与诊断定位共用一个读改写队列：旧快照不得覆盖后来写入的 request。
  const drawerGrantQueues = new Map<number, Promise<unknown>>();
  function withDrawerGrant<T>(tabId: number, work: () => Promise<T>): Promise<T> {
    const previous = drawerGrantQueues.get(tabId) ?? Promise.resolve();
    const next = previous.then(work, work);
    drawerGrantQueues.set(tabId, next.catch(() => undefined));
    return next;
  }
  function onStartup() {
    const generation = ++settingsSourceGeneration;
    forgetSettingsWindow();
    void rememberSettingsSource(null, generation);
    const area = settingsWindowArea();
    area?.get(null, (stored: JsonObject) => {
      if (runtime.runtime.lastError) return;
      const keys = Object.keys(stored).filter((key) => key.startsWith("__settings_drawer_"));
      if (keys.length) area.remove(keys, () => { void runtime.runtime.lastError; });
    });
  }
  function open(message: JsonObject, sender: Sender): Promise<unknown> {
      const allowedExtensionPage = isOwnUiSender(sender);
      if (!allowedExtensionPage && sender?.id !== runtime.runtime.id) {
        return Promise.resolve({ ok: false, errorCode: "configuration" });
      }
      const generation = ++settingsSourceGeneration;
      const source: Promise<SettingsSource | null> = allowedExtensionPage ? Promise.resolve(null) : captureSettingsSourceFromSender(sender);
      const opening = source.then((hint) => {
        if (generation !== settingsSourceGeneration) return { ok: false, errorCode: "context_changed" };
        if (!allowedExtensionPage && !hint) return { ok: false, errorCode: "configuration" };
        return openSettingsWindow(hint, generation, settingsTabOf(message?.tab));
      });
      return trackSettingsSourceUpdate(opening, generation);
  }
  async function openDrawer(message: JsonObject, sender: Sender): Promise<unknown> {
    return openDrawerInternal(message, sender, null);
  }
  async function openDrawerInternal(message: JsonObject, sender: Sender, selection: DiagnosticDrawerSelection | null,
    glossary: GlossaryDrawerSelection | null = null): Promise<unknown> {
    if (sender.id !== runtime.runtime.id) return { ok: false, errorCode: "configuration" };
    let source: SettingsSource | null = null;
    if (isOwnUiSender(sender)) {
      if (stripQueryAndHash(sender.url ?? "") !== stripQueryAndHash(runtime.runtime.getURL("popup.html"))) return open(message, sender);
      if (message.target === undefined) return open(message, sender);
      const target = message.target;
      if (!isRecord(target) || typeof target.tabId !== "number" || !Number.isSafeInteger(target.tabId)
        || target.tabId < 0 || typeof target.contextKey !== "string" || !target.contextKey) {
        return { ok: false, errorCode: "configuration" };
      }
      const route = supportedSettingsRoute(await currentTabUrl(target.tabId));
      if (!route || route.contextKey !== target.contextKey) return { ok: false, errorCode: "context_changed" };
      source = settingsSourceHint(target.tabId, route);
    } else {
      source = await captureSettingsSourceFromSender(sender);
      if (!source) return { ok: false, errorCode: "configuration" };
    }
    const key = `__settings_drawer_${source.tabId}__`;
    const area = settingsWindowArea();
    if (!area) return { ok: false, errorCode: "storage_unavailable" };
    // 与授权读取共用同一 tab 队列：新定位写入后，旧快照不能把它覆盖回去。
    return withDrawerGrant(source.tabId, async () => {
      const previous = await new Promise<unknown>((resolve) => {
        area.get(key, (values: JsonObject) => resolve(runtime.runtime.lastError ? null : values[key]));
      });
      const reusable = isRecord(previous) && previous.contextKey === source.contextKey
        && typeof previous.token === "string" && (previous.active === true
          || (typeof previous.expiresAt === "number" && previous.expiresAt >= Date.now()));
      const token = reusable ? previous.token as string : crypto.randomUUID();
      const grant = { token, contextKey: source.contextKey, expiresAt: Date.now() + 30_000,
        active: reusable && previous.active === true,
        ...(selection ? { request: selection } : {}), ...(glossary ? { glossary } : {}) };
      if (!await settingsSourceIsCurrent(source)) return { ok: false, errorCode: "context_changed" };
      await new Promise<void>((resolve, reject) => {
        area.set({ [key]: grant }, () => {
          const error = runtime.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      });
      if (!await settingsSourceIsCurrent(source)) return { ok: false, errorCode: "context_changed" };
      const url = new URL(runtime.runtime.getURL(SETTINGS_PAGE));
      url.searchParams.set("drawer", "1");
      url.searchParams.set("tab", settingsTabOf(message.tab) || "subtitles");
      url.hash = token;
      return new Promise<JsonObject>((resolve) => {
        runtime.tabs.sendMessage(source.tabId, { type: "BILAYER_SHOW_SETTINGS_DRAWER", url: url.href,
          tab: settingsTabOf(message.tab) || "subtitles" }, { frameId: 0 }, (response: unknown) => {
          const error = runtime.runtime.lastError;
          resolve(!error && isRecord(response) && response.ok === true
            ? { ok: true } : { ok: false, errorCode: "unavailable" });
        });
      });
    });
  }

  async function settingsSourceIsCurrent(source: SettingsSource) {
    const route = await accessibleSettingsRoute(source.tabId, await currentTabUrl(source.tabId));
    return route?.siteId === source.siteId && route.contextKey === source.contextKey;
  }

  async function openCueDiagnostics(message: JsonObject, sender: Sender): Promise<unknown> {
    if (sender.frameId !== 0 || !isPotentialContentSender(sender)) return { ok: false, errorCode: "configuration" };
    const task = message.task, batchId = message.batchId;
    if ((task !== "translation" && task !== "annotation") || typeof batchId !== "string" || !batchId
        || batchId.length > 200) return { ok: false, errorCode: "configuration" };
    const mediaId = await verifiedPlaybackMediaId(sender, message.mediaId, message.contextKey);
    if (!mediaId) return { ok: false, errorCode: "context_changed" };
    const cueId = typeof message.cueId === "string" && message.cueId ? message.cueId : null;
    const primary = await diagnostics.resolveCueRequest({ mediaId, task, batchId, cueId });
    if (!primary.ok) return primary;
    let related: DiagnosticRecordRef | undefined;
    if (task === "translation" && isRecord(message.related) && message.related.task === "annotation"
        && typeof message.related.batchId === "string" && message.related.batchId) {
      const found = await diagnostics.resolveCueRequest({ mediaId, task: "annotation",
        batchId: message.related.batchId,
        cueId: typeof message.related.cueId === "string" ? message.related.cueId : null });
      if (found.ok) related = found.record;
    }
    const selection: DiagnosticDrawerSelection = {
      token: crypto.randomUUID(),
      primary: primary.record,
      ...(related ? { related } : {}),
      ...(cueId ? { cueId } : {}),
    };
    return openDrawerInternal({ tab: "data" }, sender, selection);
  }

  async function openGlossary(message: JsonObject, sender: Sender): Promise<unknown> {
    if (sender.id !== runtime.runtime.id || sender.tab?.incognito === true) return { ok: false, errorCode: "configuration" };
    const target = readGlossaryTarget(message.target);
    if (!target) return { ok: false, errorCode: "configuration" };
    const glossary: GlossaryDrawerSelection = { ...target, token: crypto.randomUUID() };
    if (isSettingsSender(sender)) {
      // 自有完整设置页直接切子页面；嵌入页仍须持有当前抽屉授权。
      if (typeof sender.frameId === "number" && sender.frameId > 0 && !(await authorizeDrawer(sender)).ok) {
        return { ok: false, errorCode: "context_changed" };
      }
      if (target.sourceText !== undefined) return { ok: false, errorCode: "configuration" };
      if (target.mediaId) {
        const result = await getSource(sender);
        const source = result.source;
        if (!isRecord(source) || typeof source.tabId !== "number" || source.contextKey !== target.contextKey) {
          return { ok: false, errorCode: "context_changed" };
        }
        const url = await currentTabUrl(source.tabId);
        const playbackSender: Sender = { id: sender.id, frameId: 0, url, tab: { id: source.tabId, url } };
        if (await verifiedPlaybackMediaId(playbackSender, target.mediaId, target.contextKey) !== target.mediaId) {
          return { ok: false, errorCode: "context_changed" };
        }
      }
      return { ok: true, glossary };
    }
    if (sender.frameId !== 0 || !isPotentialContentSender(sender)) return { ok: false, errorCode: "configuration" };
    if (!target.mediaId || await verifiedPlaybackMediaId(sender, target.mediaId, target.contextKey) !== target.mediaId) {
      return { ok: false, errorCode: "context_changed" };
    }
    return openDrawerInternal({ tab: "ai" }, sender, null, glossary);
  }

  async function authorizeDrawer(sender: Sender): Promise<JsonObject> {
    const tabId = sender.tab?.id;
    if (!isSettingsSender(sender) || typeof tabId !== "number" || !Number.isSafeInteger(tabId)
      || typeof sender.frameId !== "number" || sender.frameId <= 0) return { ok: false };
    const key = `__settings_drawer_${tabId}__`;
    const area = settingsWindowArea();
    if (!area) return { ok: false };
    // 排队读取 / 复核 / 写回：等待实时路由期间不会有新定位插入，旧快照也就不会覆盖新 request。
    return withDrawerGrant(tabId, async () => {
      const grant = await new Promise<unknown>((resolve) => {
        area.get(key, (values: JsonObject) => resolve(runtime.runtime.lastError ? null : values[key]));
      });
      const url = new URL(sender.url!);
      if (!isRecord(grant) || grant.token !== url.hash.slice(1) || typeof grant.expiresAt !== "number"
        || (grant.active !== true && grant.expiresAt < Date.now()) || url.searchParams.get("drawer") !== "1") return { ok: false };
      const route = await accessibleSettingsRoute(tabId, await currentTabUrl(tabId));
      if (!route || route.contextKey !== grant.contextKey) return { ok: false };
      const latest = await new Promise<unknown>((resolve) => {
        area.get(key, (values: JsonObject) => resolve(runtime.runtime.lastError ? null : values[key]));
      });
      // 队列外仍可能有其他写入者：以最新对象合入 active；token 已被替换时拒绝旧授权。
      const base = isRecord(latest) ? latest : grant;
      if (!isRecord(base) || base.token !== grant.token || base.contextKey !== route.contextKey) return { ok: false };
      await new Promise<void>((resolve, reject) => {
        area.set({ [key]: { ...base, active: true } }, () => {
          const error = runtime.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      });
      const request = readDrawerSelection(base.request);
      const glossary = readGlossarySelection(base.glossary);
      if (glossary && glossary.contextKey !== route.contextKey) return { ok: false };
      return { ok: true, ...(request ? { request } : {}), ...(glossary ? { glossary } : {}) };
    });
  }
  async function revokeDrawer(message: JsonObject, sender: Sender): Promise<JsonObject> {
    const tabId = sender.tab?.id;
    if (sender.id !== runtime.runtime.id || typeof tabId !== "number" || sender.frameId !== 0
      || typeof message.token !== "string") return { ok: false };
    const key = `__settings_drawer_${tabId}__`;
    const area = settingsWindowArea();
    if (!area) return { ok: false };
    const grant = await new Promise<unknown>((resolve) => {
      area.get(key, (values: JsonObject) => resolve(runtime.runtime.lastError ? null : values[key]));
    });
    if (!isRecord(grant) || grant.token !== message.token) return { ok: false };
    await new Promise<void>((resolve, reject) => {
      area.remove(key, () => {
        const error = runtime.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve();
      });
    });
    return { ok: true };
  }
  function getSource(sender: Sender): Promise<JsonObject> {
    if (!isSettingsSender(sender)) return Promise.resolve({ ok: false, errorCode: "configuration" });
    if (sender.tab?.id !== undefined && sender.frameId !== undefined && sender.frameId > 0) {
      const tabId = sender.tab.id;
      return currentTabUrl(tabId).then(async (url) => {
        const route = await accessibleSettingsRoute(tabId, url);
        if (!route) return { ok: true, source: null };
        const source = settingsSourceHint(tabId, route);
        const tab = sender.tab;
        const tabRoute = typeof tab?.url === "string" ? supportedSettingsRoute(tab.url) : null;
        return { ok: true, source: { ...source,
          ...(tabRoute?.contextKey === route.contextKey && typeof tab?.title === "string" ? { title: tab.title } : {}) } };
      });
    }
    return verifiedSettingsSource().then((source) => ({ ok: true, source }))
      .catch(() => ({ ok: true, source: null }));
  }
  // 设置窗口的唯一实现：同一设置页已开着就把该标签激活并聚焦其窗口（重复点击不叠窗），否则开一个独立窗口。
  // 只聚焦窗口不够：设置页与视频同开在一个窗口时，聚焦后界面毫无变化，用户看到的是“点了没反应”。
  // 引擎可能不把扩展页 url 交给扩展：Chrome 未授予 tabs 权限时窗口里每个 tab.url 都是 null（本机 Chrome for
  // Testing 实测，连扩展自己的页面也一样），此时 url 匹配必然落空，故再用上次记录的开窗 id 兜底，避免每次
  // 点击都叠出一个新窗口；id 校验用 windows.get，窗口已被关掉就照常新建。
  // windows.create 在 iOS Safari 等引擎上可能不存在或拒绝，回落 tabs.create 这条跨引擎可用路径；
  // 两者都不可用时才如实报告失败，不静默吞掉点击。
  const SETTINGS_WINDOW_KEY = "__settings_window_id__";
  const SETTINGS_SOURCE_KEY = "__settings_source_hint__";
  let settingsSourceGeneration = 0;
  let settingsSourceWriteQueue: Promise<boolean | void> = Promise.resolve();
  let settingsSourceUpdatePromise: Promise<unknown> | null = null;

  function trackSettingsSourceUpdate(operation: unknown, generation: number): Promise<unknown> {
    const tracked = Promise.resolve(operation).finally(() => {
      if (settingsSourceUpdatePromise === tracked && generation === settingsSourceGeneration) settingsSourceUpdatePromise = null;
    });
    settingsSourceUpdatePromise = tracked;
    return tracked;
  }

  // 记录位置优先 session 存储（会话结束即清空，窗口 id 不会被下一次会话复用）；不支持时退回 local，
  // 并在浏览器启动（onStartup）时清掉旧记录，避免拿上一次会话的窗口 id 去聚焦无关窗口。
  function settingsWindowArea(): chrome.storage.StorageArea | null {
    return runtime.storage?.session ?? runtime.storage?.local ?? null;
  }

  function rememberSettingsWindow(windowId: unknown): void {
    if (typeof windowId !== "number") return;
    try {
      settingsWindowArea()?.set({ [SETTINGS_WINDOW_KEY]: windowId });
    } catch {}
  }

  function forgetSettingsWindow() {
    try {
      settingsWindowArea()?.set({ [SETTINGS_WINDOW_KEY]: null });
    } catch {}
  }

  function rememberSettingsSource(source: SettingsSource | null, generation: number): Promise<boolean> {
    const write = async () => generation === settingsSourceGeneration ? writeSettingsSource(source) : false;
    const operation = settingsSourceWriteQueue.catch(() => false).then(write);
    settingsSourceWriteQueue = operation;
    return operation;
  }

  function writeSettingsSource(source: SettingsSource | null): Promise<boolean> {
    const area = settingsWindowArea();
    if (typeof area?.set !== "function") return Promise.resolve(source === null);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (error: unknown = null) => {
        if (settled) return;
        settled = true;
        const runtimeError = runtime.runtime.lastError;
        resolve(!error && !runtimeError);
      };
      try {
        const result: unknown = area.set({ [SETTINGS_SOURCE_KEY]: source }, () => finish());
        if (isThenable(result)) result.then(() => finish(), finish);
      } catch (error) { finish(error); }
    });
  }

  function storedSettingsSource(): Promise<unknown> {
    const area = settingsWindowArea();
    if (typeof area?.get !== "function") return Promise.resolve(null);
    return new Promise<unknown>((resolve) => {
      try {
        area.get([SETTINGS_SOURCE_KEY], (stored: JsonObject) => {
          if (runtime.runtime.lastError) { resolve(null); return; }
          resolve(stored?.[SETTINGS_SOURCE_KEY] ?? null);
        });
      } catch { resolve(null); }
    });
  }

  function storedSettingsWindowId(): Promise<number | null> {
    const area = settingsWindowArea();
    if (typeof area?.get !== "function") return Promise.resolve(null);
    return new Promise<number | null>((resolve) => {
      try {
        area.get([SETTINGS_WINDOW_KEY], (stored: JsonObject) => {
          if (runtime.runtime.lastError) { resolve(null); return; }
          const id = stored?.[SETTINGS_WINDOW_KEY];
          resolve(typeof id === "number" ? id : null);
        });
      } catch { resolve(null); }
    });
  }

  // 设置页分组白名单：与 ui/src/settings/groups.ts 的 GROUP_IDS 同序；?tab= 拼接与 BILAYER_SELECT_SETTINGS_TAB 共用，白名单外一律丢弃为空串。
  const SETTINGS_TAB_IDS = Object.freeze(["subtitles", "appearance", "ai", "data", "about"]);
  function settingsTabOf(raw: unknown): string {
    return typeof raw === "string" && SETTINGS_TAB_IDS.includes(raw) ? raw : "";
  }

  async function activateTab(tabId: number | undefined): Promise<boolean> {
    if (typeof runtime.tabs?.update !== "function" || typeof tabId !== "number") return false;
    try { await runtime.tabs.update(tabId, { active: true }); return true; }
    catch { return false; }
  }
  async function focusWindow(windowId: number | undefined, remember = false): Promise<boolean> {
    if (typeof runtime.windows?.update !== "function" || typeof windowId !== "number") return false;
    try {
      await runtime.windows.update(windowId, { focused: true });
      if (remember) rememberSettingsWindow(windowId);
      return true;
    } catch { return false; }
  }
  async function openSettingsWindow(
    source: SettingsSource | null = null, generation = settingsSourceGeneration, requestedTab: unknown = ""
  ): Promise<JsonObject> {
    if (generation !== settingsSourceGeneration) return { ok: false, errorCode: "context_changed" };
    const sourceSaved = await rememberSettingsSource(source, generation);
    if (generation !== settingsSourceGeneration) return { ok: false, errorCode: "context_changed" };
    if (source && !sourceSaved) return { ok: false, errorCode: "unavailable" };
    const tabName = settingsTabOf(requestedTab);
    const url = runtime.runtime.getURL(SETTINGS_PAGE + (tabName ? `?tab=${tabName}` : ""));
    const baseUrl = runtime.runtime.getURL(SETTINGS_PAGE);
    const isSettingsUrl = (candidate: unknown) => stripQueryAndHash(candidate) === baseUrl;
    const selectSettingsTab = (tabId: number | undefined) => new Promise<boolean>((resolve) => {
      if (!tabName || typeof tabId !== "number" || !Number.isSafeInteger(tabId) ||
          typeof runtime.tabs?.sendMessage !== "function") {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (response: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void runtime.runtime.lastError;
        resolve(isRecord(response) && response.ok === true && response.tab === tabName);
      };
      const timer = setTimeout(() => finish(null), 350);
      try {
        const pending: unknown = runtime.tabs.sendMessage(tabId, { type: "BILAYER_SELECT_SETTINGS_TAB", tab: tabName }, finish);
        if (isThenable(pending)) pending.then(finish, () => finish(null));
      } catch { finish(null); }
    });
    const windows = runtime.windows;
    if (typeof windows?.getAll === "function") {
      try {
        const open = await windows.getAll({ populate: true });
        const settingsTabs = (Array.isArray(open) ? open : []).flatMap((win) =>
          Array.isArray(win?.tabs) ? win.tabs.filter((tab) => isSettingsUrl(tab?.url)).map((tab) => ({ win, tab })) : []);
        const existing = settingsTabs.find(({ tab }) => tab.url === url) ?? settingsTabs[0];
        if (existing) {
          if (tabName && !await selectSettingsTab(existing.tab.id)) {
            try {
              await runtime.tabs.create({ url });
              return { ok: true, reused: false };
            } catch { return { ok: false, errorCode: "unavailable" }; }
          }
          if (await activateTab(existing.tab.id) && await focusWindow(existing.win.id, true)) return { ok: true, reused: true };
        }
      } catch {}
    }
    const remembered = await storedSettingsWindowId();
    if (remembered !== null && typeof windows?.get === "function") {
      try {
        const existingWindow = await windows.get(remembered, { populate: true });
        const tabs = Array.isArray(existingWindow?.tabs) ? existingWindow.tabs : [];
        const visible = tabs.filter((tab) => isSettingsUrl(tab?.url));
        const opaque = tabs.filter((tab) => typeof tab?.url !== "string");
        // 只信两种证据：url 可见且是设置页，或 url 不可见但该标签自己应答了定向切组。
        // 绝不按顺序猜标签——同一窗口里的视频页 url 同样不可见，猜中它就会把用户正在看的内容顶掉。
        const candidates = tabName ? [...visible, ...opaque] : visible;
        for (const tab of candidates) {
          if (tabName && !await selectSettingsTab(tab.id)) continue;
          if (await activateTab(tab.id) && await focusWindow(remembered, true)) return { ok: true, reused: true };
        }
        // 没有可证明身份的标签（url 不可见且未定向切组）：聚焦窗口是这条路径的上限，也不该为此叠一个新窗口。
        if (!tabName && visible.length === 0 && await focusWindow(remembered, true)) return { ok: true, reused: true };
      } catch {}
    }
    if (typeof windows?.create === "function") {
      try {
        // 940 是窗口外高口径（含标题栏/窗口框），实测内高约 852；1240 宽为七组设置留出可读的导航和表单宽度。
        const created = await windows.create({ type: "popup", width: 1240, height: 940, url });
        rememberSettingsWindow(created?.id);
        return { ok: true, reused: false };
      } catch {}
    }
    try {
      await runtime.tabs.create({ url });
      return { ok: true, reused: false };
    } catch {
      return { ok: false, errorCode: "unavailable" };
    }
  }

  async function captureSettingsSourceFromSender(sender: Sender | undefined): Promise<SettingsSource | null> {
    const tabId = sender?.tab?.id;
    const senderUrl = sender?.tab?.url;
    if (sender?.id !== runtime.runtime.id || typeof tabId !== "number" || !Number.isSafeInteger(tabId) || typeof senderUrl !== "string" ||
        (sender.frameId !== undefined && sender.frameId !== 0)) return null;
    const route = supportedSettingsRoute(senderUrl);
    if (!route || (siteRegistry.getSite(route.siteId)?.registration === "optional"
      && (sender.frameId !== 0 || typeof sender.url !== "string"))) return null;
    if (typeof sender.url === "string" && supportedSettingsRoute(sender.url)?.contextKey !== route.contextKey) return null;
    const freshUrl = await currentTabUrl(tabId);
    if ((await accessibleSettingsRoute(tabId, freshUrl || senderUrl))?.contextKey !== route.contextKey) return null;
    return settingsSourceHint(tabId, route);
  }

  function supportedSettingsRoute(url: string): MediaContext | null {
    const route = siteRegistry.siteForUrl(url);
    return route?.active && route.isPlaybackPage ? route : null;
  }

  async function accessibleSettingsRoute(tabId: number, url: string): Promise<MediaContext | null> {
    const route = supportedSettingsRoute(url);
    if (!route || siteRegistry.getSite(route.siteId)?.registration === "static") return route;
    try {
      if (!await hasOptionalAccess(route.siteId)) return null;
      // 权限查询期间可能切换演讲，按查询完成时的播放身份授予抽屉。
      const live = supportedSettingsRoute(await currentTabUrl(tabId));
      return live?.contextKey === route.contextKey ? live : null;
    } catch { return null; }
  }

  function settingsSourceHint(tabId: number, route: MediaContext): SettingsSource {
    return { tabId, siteId: route.siteId, contextKey: route.contextKey };
  }

  async function verifiedSettingsSource(): Promise<SettingsSource | null> {
    for (;;) {
      const pendingUpdate = settingsSourceUpdatePromise;
      if (pendingUpdate) await pendingUpdate.catch(() => null);
      const generation = settingsSourceGeneration;
      const hint = await storedSettingsSource();
      if (generation !== settingsSourceGeneration) continue;
      if (!isRecord(hint)) return null;
      const { tabId, siteId, contextKey } = hint;
      if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) ||
          typeof siteId !== "string" || typeof contextKey !== "string") return null;
      let url = await currentTabUrl(tabId);
      if (!url) {
        const state = await sendSettingsProbe(tabId);
        url = typeof state?.url === "string" ? state.url : "";
        if (state?.contextKey && state.contextKey !== contextKey) url = "";
      }
      if (generation !== settingsSourceGeneration) continue;
      const route = await accessibleSettingsRoute(tabId, url);
      if (generation !== settingsSourceGeneration) continue;
      if (route?.siteId === siteId && route.contextKey === contextKey) return settingsSourceHint(tabId, route);
      await rememberSettingsSource(null, generation);
      if (generation !== settingsSourceGeneration) continue;
      return null;
    }
  }

  function sendToPlaybackTab(tabId: number, payload: JsonObject): Promise<JsonObject | null> {
    return new Promise<JsonObject | null>((resolve) => {
      if (typeof runtime.tabs?.sendMessage !== "function") { resolve(null); return; }
      let settled = false;
      const finish = (response: unknown) => {
        if (settled) return;
        settled = true;
        resolve(isRecord(response) ? response : null);
      };
      try {
        const result: unknown = runtime.tabs.sendMessage(tabId, payload, (response: unknown) => {
          finish(runtime.runtime.lastError ? null : response);
        });
        if (isThenable(result)) result.then(finish, () => finish(null));
      } catch { finish(null); }
    });
  }
  function sendSettingsProbe(tabId: number, includeLivePreview = false): Promise<JsonObject | null> {
    // Chrome 111 不提供 Promise.withResolvers。
    return new Promise((resolve) => {
      let settled = false;
      const finish = (state: JsonObject | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve(state);
      };
      const deadline = setTimeout(() => finish(null), PLAYBACK_TAB_READ_DEADLINE_MS);
      void sendToPlaybackTab(tabId, {
        type: "BILAYER_GET_STATE",
        ...(includeLivePreview ? { includeLivePreview: true } : {}),
      }).then(async (state) => {
        if (settled) return;
        if (typeof state?.url !== "string") { finish(state); return; }
        const url = await currentTabUrl(tabId);
        const route = siteRegistry.siteForUrl(state.url);
        if (url && (!route || siteRegistry.siteForUrl(url)?.contextKey !== route.contextKey)) {
          finish(null);
          return;
        }
        finish(state);
      }).catch(() => finish(null));
    });
  }
  function queryTabsOnce(query: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[] | null> {
    return new Promise((resolve) => {
      if (typeof runtime.tabs?.query !== "function") { resolve(null); return; }
      let settled = false;
      const finish = (found: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve(Array.isArray(found) ? found as chrome.tabs.Tab[] : null);
      };
      const deadline = setTimeout(() => finish(null), PLAYBACK_TAB_READ_DEADLINE_MS);
      try {
        const result: unknown = runtime.tabs.query(query, (found) => finish(runtime.runtime.lastError ? null : found));
        if (isThenable(result)) result.then(finish, () => finish(null));
      } catch { finish(null); }
    });
  }
  async function queryActivePlaybackTabs() {
    const queries: chrome.tabs.QueryInfo[] = [
      { active: true, currentWindow: true },
      { active: true, lastFocusedWindow: true },
      { active: true },
      { url: siteRegistry.activeMatchPatterns() },
    ];
    const replies = await Promise.all(queries.map(queryTabsOnce));
    const tabs = new Map<number, { id: number; url?: string; title?: string; windowId?: number }>();
    for (const reply of replies) {
      if (!reply) continue;
      for (const tab of reply) {
        if (typeof tab.id !== "number" || !Number.isInteger(tab.id)) continue;
        const route = typeof tab.url === "string" ? siteRegistry.siteForUrl(tab.url) : null;
        const title = route?.active === true && route.isPlaybackPage && typeof tab.title === "string" ? tab.title : undefined;
        const current = tabs.get(tab.id);
        if (!current) {
          tabs.set(tab.id, {
            id: tab.id,
            ...(typeof tab.url === "string" ? { url: tab.url } : {}),
            ...(title ? { title } : {}),
            ...(typeof tab.windowId === "number" ? { windowId: tab.windowId } : {}),
          });
        } else {
          if (!current.url && typeof tab.url === "string") current.url = tab.url;
          if (!current.title && title) current.title = title;
          if (typeof current.windowId !== "number" && typeof tab.windowId === "number") current.windowId = tab.windowId;
        }
      }
    }
    return { tabs: [...tabs.values()], incomplete: replies.includes(null) };
  }
  function createTab(url: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (typeof runtime.tabs?.create !== "function") { resolve(false); return; }
      let settled = false;
      const finish = (created: unknown) => {
        if (settled) return;
        settled = true;
        resolve(!runtime.runtime.lastError && Boolean(created));
      };
      try {
        const result: unknown = runtime.tabs.create({ url }, finish);
        if (isThenable(result)) result.then(finish, () => finish(null));
      } catch { finish(null); }
    });
  }
  const CACHE_ACTIONS = new Set(["retranslate", "clear-current", "clear-all"]);
  async function handleTabProxy(message: JsonObject, sender: Sender): Promise<JsonObject> {
    if (!isSettingsSender(sender)) return { ok: false, errorCode: "configuration" };
    switch (message.type) {
      case "BILAYER_SETTINGS_GET_TAB_STATE": {
        const tabId = message.tabId;
        if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0) {
          return { ok: false, errorCode: "configuration" };
        }
        const includeLivePreview = message.includeLivePreview === true;
        const state = await sendSettingsProbe(tabId, includeLivePreview);
        if (!includeLivePreview && state && "liveTranslationPreview" in state) {
          const { liveTranslationPreview: _, ...publicState } = state;
          return { ok: true, state: publicState };
        }
        return { ok: true, state };
      }
      case "BILAYER_SETTINGS_RELOAD_TAB": {
        const tabId = message.tabId;
        if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0) {
          return { ok: false, errorCode: "configuration" };
        }
        const result = await sendToPlaybackTab(tabId, { type: "BILAYER_RELOAD" });
        return { ok: true, result };
      }
      case "BILAYER_SETTINGS_CACHE_ACTION": {
        const tabId = message.tabId;
        const action = message.action;
        if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0
            || typeof action !== "string" || !CACHE_ACTIONS.has(action)
            || (message.mediaId !== undefined && typeof message.mediaId !== "string")) {
          return { ok: false, errorCode: "configuration" };
        }
        const mediaId = typeof message.mediaId === "string" && message.mediaId ? message.mediaId : undefined;
        const result = await sendToPlaybackTab(tabId, {
          type: "BILAYER_CACHE_ACTION",
          action,
          ...(mediaId ? { mediaId } : {}),
        });
        return { ok: true, result };
      }
      case "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB": {
        const tabId = message.tabId;
        if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0) {
          return { ok: false, errorCode: "configuration" };
        }
        const { tabs } = await queryActivePlaybackTabs();
        const tab = tabs.find((candidate) => candidate.id === tabId);
        const route = typeof tab?.url === "string" ? siteRegistry.siteForUrl(tab.url) : null;
        if (!tab || route?.active !== true || route.isPlaybackPage !== true) return { ok: false, errorCode: "not_found" };
        if (!await activateTab(tabId) || !await focusWindow(tab.windowId)) return { ok: false, errorCode: "unavailable" };
        return { ok: true };
      }
      case "BILAYER_SETTINGS_QUERY_ACTIVE_TABS": {
        const { tabs, incomplete } = await queryActivePlaybackTabs();
        return { ok: true, ...(incomplete ? { incomplete } : {}), tabs: tabs.map(({ id, url, title }) => ({
          id, ...(url ? { url } : {}), ...(title ? { title } : {}),
        })) };
      }
      case "BILAYER_OPEN_ONBOARDING": {
        const opened = await createTab(runtime.runtime.getURL("onboarding.html"));
        return opened ? { ok: true } : { ok: false, errorCode: "unavailable" };
      }
      default:
        return { ok: false, errorCode: "configuration" };
    }
  }
  return { open, openDrawer, openCueDiagnostics, openGlossary, authorizeDrawer, revokeDrawer, getSource, handleTabProxy, onStartup };
}
