// [INPUT]: 站点注册表、站点启用意愿和宿主权限。
// [OUTPUT]: 协调动态脚本与既有标签，为播放页与设置抽屉核验站点授权。
// [POS]: 后台站点访问入口，按站点串行核对权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as siteRegistry from "../siteRegistry";
import { type JsonObject } from "./types";
import type { Sender } from "./sender_context";
export type OptionalSiteAccess = siteRegistry.OptionalSiteSpec;

const STRICT_HTTPS_SINGLE_HOST_PATTERN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/\*$/i;

export function matchPatternCoveredBy(matchPattern: string, approvedPermissions: ReadonlySet<string>): boolean {
  if (typeof matchPattern !== "string" || !matchPattern) return false;
  if (approvedPermissions.has(matchPattern)) return true;
  if (approvedPermissions.has("https://*/*") && STRICT_HTTPS_SINGLE_HOST_PATTERN.test(matchPattern)) return true;
  return false;
}

/** 权限按整个域名申请，脚本只注入声明的路径。 */
function scriptMatches(site: OptionalSiteAccess): string[] {
  const path = site.scriptPath;
  return path ? site.matches.map((match) => new URL(match).origin + path) : [...site.matches];
}

export function createSiteAccess({ runtime, isAllowedSender, currentTabUrl, optionalSites = [], readEnabled }: {
  runtime: typeof chrome;
  isAllowedSender: (sender: Sender) => boolean;
  currentTabUrl: (tabId: number) => Promise<string>;
  readEnabled?: () => Promise<Record<string, unknown>>;
  optionalSites?: readonly OptionalSiteAccess[];
}) {
  const prefix = "bilayer-site-";
  const staticMatches = siteRegistry.staticSiteIds().flatMap(siteRegistry.siteMatchPatterns);
  let queue: Promise<unknown> = Promise.resolve();
  // 曾有按子帧注入的站点生效，撤权时须通知到帧。注册表跨后台重启保留，所以不必另存状态。
  let framesInUse = false;
  const contains = (matches: readonly string[]) => new Promise<boolean>((resolve, reject) => {
    if (globalThis.browser && runtime === globalThis.browser) {
      runtime.permissions.contains({ origins: [...matches] }).then(resolve, reject);
      return;
    }
    runtime.permissions.contains({ origins: [...matches] }, (allowed) => {
      if (runtime.runtime.lastError) reject(new Error("permission_unavailable")); else resolve(allowed);
    });
  });
  // 已打开的页面不触发 document_start。仅补装刚注册的站点，页面端再核验权限和实例。
  async function attachOpenTabs(site: OptionalSiteAccess, files: string[], css: string[]) {
    const { matches } = site;
    if (!runtime.tabs?.query || !runtime.scripting.executeScript) return;
    const tabs = await runtime.tabs.query({ url: scriptMatches(site) });
    await Promise.allSettled(tabs.map(async ({ id, url }) => {
      if (id === undefined || !url || !matches.includes(new URL(url).origin + "/*")) return;
      if (!await contains(matches)) return;
      const target = { tabId: id, frameIds: [0] };
      if (css.length && runtime.scripting.insertCSS) await runtime.scripting.insertCSS({ target, files: css });
      await runtime.scripting.executeScript({ target, files });
    }));
  }
  async function reconcile() {
    const manifest = runtime.runtime.getManifest();
    const approved = new Set<string>(
      (manifest.optional_host_permissions ?? []).filter((value: unknown): value is string => typeof value === "string"),
    );
    const sites = optionalSites.filter((site) =>
      /^[a-z][a-z0-9-]*$/.test(site.id)
      && siteRegistry.getSite(site.id)?.registration !== "static"
      && site.matches.length > 0
      && site.matches.every((match) => STRICT_HTTPS_SINGLE_HOST_PATTERN.test(match) && matchPatternCoveredBy(match, approved) && !staticMatches.includes(match)),
    );
    const states: Array<{ siteId: string; granted: boolean; registration: string }> = [];
    for (const siteId of siteRegistry.staticSiteIds()) {
      const matches = siteRegistry.siteMatchPatterns(siteId);
      states.push({ siteId, granted: await contains(matches), registration: "static" });
    }
    const scripting = runtime.scripting;
    const supported = !!scripting?.getRegisteredContentScripts && !!scripting.registerContentScripts && !!scripting.unregisterContentScripts;
    const registered = supported ? await scripting.getRegisteredContentScripts() : [];
    const enabled = sites.length && readEnabled ? await readEnabled() : null;
    const granted = new Map<string, boolean>();
    for (const site of sites) granted.set(site.id, await contains(site.matches));
    const content = manifest.content_scripts?.find((script) =>
      !("world" in script && script.world === "MAIN") && !script.all_frames && script.js?.length && script.matches?.some((match) => staticMatches.includes(match)));
    const active = (site: OptionalSiteAccess) => granted.get(site.id) && (!enabled || enabled[site.enabledBy ?? site.id] === true);
    const remove = registered.filter((script) => script.id.startsWith(prefix) && !sites.some((site) =>
      script.id === prefix + site.id && active(site) && content?.js?.length &&
      Boolean(script.allFrames) === Boolean(site.allFrames) && script.world !== "MAIN" &&
      JSON.stringify(script.js) === JSON.stringify(content.js) &&
      JSON.stringify(script.css ?? []) === JSON.stringify(content.css ?? []) &&
      JSON.stringify(script.matches) === JSON.stringify(scriptMatches(site)))).map((script) => script.id);
    framesInUse ||= registered.some((script) => script.id.startsWith(prefix) && script.allFrames) ||
      sites.some((site) => site.allFrames && active(site));
    if (remove.length) await scripting.unregisterContentScripts({ ids: remove });
    for (const site of sites) {
      const allowed = granted.get(site.id) === true;
      let registration = !allowed ? "permission_denied" : !active(site) ? "disabled" : "unavailable";
      if (supported && active(site) && content?.js?.length) {
        const id = prefix + site.id;
        const present = registered.some((script) => script.id === id && !remove.includes(id));
        try {
          if (!present) {
            await scripting.registerContentScripts([{ id, matches: scriptMatches(site), js: [...content.js],
              ...(content.css?.length ? { css: [...content.css] } : {}), runAt: content.run_at ?? "document_start", allFrames: Boolean(site.allFrames), persistAcrossSessions: false }]);
            await attachOpenTabs(site, [...content.js], [...(content.css ?? [])]).catch(() => undefined);
          }
          registration = "dynamic";
        } catch {
          registration = "unavailable";
        }
      }
      states.push({ siteId: site.id, granted: allowed, registration });
    }
    return { ok: true, sites: states };
  }
  function refresh(): Promise<JsonObject> {
    const operation = queue.catch(() => undefined).then(reconcile).catch(() => ({ ok: false, errorCode: "permission_unavailable" }));
    queue = operation;
    return operation;
  }
  async function hasOptionalAccess(siteId: string): Promise<boolean> {
    const site = optionalSites.find((candidate) => candidate.id === siteId);
    if (!site?.matches.length || (readEnabled && (await readEnabled())[site.enabledBy ?? siteId] !== true)) return false;
    return contains(site.matches);
  }
  async function contentAccess(sender: Sender): Promise<JsonObject> {
    const tabId = sender.tab?.id;
    const route = siteRegistry.siteForUrl(sender.url);
    if (sender.id !== runtime.runtime.id || sender.tab?.incognito ||
        typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0 || !route) {
      return { ok: false, errorCode: "configuration" };
    }
    const origin = new URL(route.url).origin;
    // 增强隐私嵌入页的路由属于 YouTube，授权却单独核对，所以按来源找到对应的可选项。
    const optional = optionalSites.find(site => (site.enabledBy ?? site.id) === route.siteId && site.matches.includes(origin + "/*"));
    if (sender.frameId !== 0) {
      // 浏览器提供帧地址。只返回该帧自身的授权状态，父页不参与授权。
      if (typeof sender.frameId !== "number" || !Number.isSafeInteger(sender.frameId) || sender.frameId < 1 ||
          !route.isPlaybackPage || (sender.origin !== undefined && sender.origin !== origin) || !optional?.allFrames) {
        return { ok: false, errorCode: "configuration" };
      }
      return { ok: true, granted: await hasOptionalAccess(optional.id) };
    }
    const matchesSenderOrigin = (url: string) => {
      const liveRoute = siteRegistry.siteForUrl(url);
      return liveRoute !== null && new URL(liveRoute.url).origin === origin;
    };
    if (!matchesSenderOrigin(sender.tab?.url ?? "") || !matchesSenderOrigin(await currentTabUrl(tabId))) {
      return { ok: false, errorCode: "configuration" };
    }
    const granted = optional || siteRegistry.getSite(route.siteId)?.registration === "optional"
      ? await hasOptionalAccess(optional?.id ?? route.siteId) : await contains([`${origin}/*`]);
    if (!matchesSenderOrigin(await currentTabUrl(tabId))) {
      return { ok: false, errorCode: "configuration" };
    }
    return { ok: true, granted };
  }
  async function notifyContent() {
    // 撤权后浏览器可能隐藏 tab.url；不能用 URL 查询漏掉仍在运行的 content。
    const includeFrames = framesInUse;
    const tabs = await runtime.tabs.query({});
    await Promise.all(tabs.map(async (tab) => {
      if (tab.id === undefined || (!includeFrames && tab.url && !siteRegistry.siteForUrl(tab.url))) return;
      try {
        const message = { type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" };
        if (includeFrames) await runtime.tabs.sendMessage(tab.id, message);
        else await runtime.tabs.sendMessage(tab.id, message, { frameId: 0 });
      } catch {
        // tab 已关闭或尚未安装接收端时，通知失败不影响权限协调与其他 tab。
      }
    }));
  }
  async function onPermissionChanged() {
    await refresh();
    await notifyContent();
  }
  function handle(message: JsonObject, sender: Sender): Promise<JsonObject> {
    if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") {
      return contentAccess(sender).catch(() => ({ ok: false, errorCode: "permission_unavailable" }));
    }
    if (!isAllowedSender(sender)) return Promise.resolve({ ok: false, errorCode: "configuration" });
    return refresh();
  }
  function install() {
    const onChanged = () => { void onPermissionChanged().catch(() => undefined); };
    runtime.permissions.onAdded.addListener(onChanged);
    runtime.permissions.onRemoved.addListener(onChanged);
    if (optionalSites.length) {
      runtime.storage?.onChanged?.addListener((changes, area) => {
        if (area === "local" && changes.sites) onChanged();
      });
    }
    runtime.runtime.onStartup?.addListener(() => { void refresh(); });
    void refresh();
  }
  return { install, refresh, handle, hasOptionalAccess };
}
