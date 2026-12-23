import * as siteRegistry from "../siteRegistry";
import { type JsonObject } from "./types";
import type { Sender } from "./sender_context";
export interface OptionalSiteAccess { id: string; matches: readonly string[] }

const STRICT_HTTPS_SINGLE_HOST_PATTERN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/\*$/i;

export function matchPatternCoveredBy(matchPattern: string, approvedPermissions: ReadonlySet<string>): boolean {
  if (typeof matchPattern !== "string" || !matchPattern) return false;
  if (approvedPermissions.has(matchPattern)) return true;
  if (approvedPermissions.has("https://*/*") && STRICT_HTTPS_SINGLE_HOST_PATTERN.test(matchPattern)) return true;
  return false;
}

export function createSiteAccess({ runtime, isAllowedSender, currentTabUrl, optionalSites = [] }: {
  runtime: typeof chrome;
  isAllowedSender: (sender: Sender) => boolean;
  currentTabUrl: (tabId: number) => Promise<string>;
  optionalSites?: readonly OptionalSiteAccess[];
}) {
  const prefix = "bilayer-site-";
  const staticMatches = siteRegistry.activeMatchPatterns();
  let queue: Promise<unknown> = Promise.resolve();
  const contains = (matches: readonly string[]) => new Promise<boolean>((resolve, reject) => {
    runtime.permissions.contains({ origins: [...matches] }, (allowed) => {
      if (runtime.runtime.lastError) reject(new Error("permission_unavailable")); else resolve(allowed);
    });
  });
  async function reconcile() {
    const manifest = runtime.runtime.getManifest();
    const approved = new Set<string>(
      (manifest.optional_host_permissions ?? []).filter((value: unknown): value is string => typeof value === "string"),
    );
    const sites = optionalSites.filter((site) =>
      /^[a-z][a-z0-9-]*$/.test(site.id)
      && siteRegistry.getSite(site.id)?.registration !== "static"
      && site.matches.length > 0
      && site.matches.every((match) => matchPatternCoveredBy(match, approved) && !staticMatches.includes(match)),
    );
    const states: Array<{ siteId: string; granted: boolean; registration: string }> = [];
    for (const siteId of siteRegistry.staticSiteIds()) {
      const matches = siteRegistry.siteMatchPatterns(siteId);
      states.push({ siteId, granted: await contains(matches), registration: "static" });
    }
    const scripting = runtime.scripting;
    if (!sites.length && !scripting?.getRegisteredContentScripts) return { ok: true, sites: states };
    const registered = await scripting.getRegisteredContentScripts();
    const granted = new Map<string, boolean>();
    for (const site of sites) granted.set(site.id, await contains(site.matches));
    const remove = registered.filter((script) => script.id.startsWith(prefix) && !sites.some((site) =>
      script.id === prefix + site.id && granted.get(site.id) && JSON.stringify(script.matches) === JSON.stringify(site.matches)))
      .map((script) => script.id);
    if (remove.length) await scripting.unregisterContentScripts({ ids: remove });
    const content = manifest.content_scripts?.find((script) => script.matches?.some((match) => staticMatches.includes(match)));
    for (const site of sites) {
      const allowed = granted.get(site.id) === true;
      let registration = allowed ? "unavailable" : "permission_denied";
      if (allowed && content?.js?.length) {
        const id = prefix + site.id;
        const present = registered.some((script) => script.id === id && !remove.includes(id));
        if (!present) await scripting.registerContentScripts([{ id, matches: [...site.matches], js: [...content.js],
          ...(content.css?.length ? { css: [...content.css] } : {}), runAt: content.run_at ?? "document_start", allFrames: false, persistAcrossSessions: false }]);
        registration = "dynamic";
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
  async function contentAccess(sender: Sender): Promise<JsonObject> {
    const tabId = sender.tab?.id;
    const route = siteRegistry.siteForUrl(sender.url);
    if (sender.id !== runtime.runtime.id || sender.frameId !== 0 ||
        typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0 || !route) {
      return { ok: false, errorCode: "configuration" };
    }
    const origin = new URL(route.url).origin;
    const matchesSenderOrigin = (url: string) => {
      const liveRoute = siteRegistry.siteForUrl(url);
      return liveRoute !== null && new URL(liveRoute.url).origin === origin;
    };
    if (!matchesSenderOrigin(sender.tab?.url ?? "") || !matchesSenderOrigin(await currentTabUrl(tabId))) {
      return { ok: false, errorCode: "configuration" };
    }
    const granted = await contains([`${origin}/*`]);
    if (!matchesSenderOrigin(await currentTabUrl(tabId))) {
      return { ok: false, errorCode: "configuration" };
    }
    return { ok: true, granted };
  }
  async function notifyContent() {
    // 撤权后浏览器可能隐藏 tab.url；不能用 URL 查询漏掉仍在运行的 content。
    const tabs = await runtime.tabs.query({});
    await Promise.all(tabs.map(async (tab) => {
      if (tab.id === undefined || (tab.url && !siteRegistry.siteForUrl(tab.url))) return;
      try {
        await runtime.tabs.sendMessage(tab.id, { type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" }, { frameId: 0 });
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
    runtime.runtime.onStartup?.addListener(() => { void refresh(); });
    void refresh();
  }
  return { install, refresh, handle };
}
