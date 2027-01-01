// [INPUT]: 站点注册表、宿主权限与用户语言。
// [OUTPUT]: 提供全部活动站点与单站授权和引导语言。
// [POS]: 引导页浏览器适配层。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { listSites, siteMatchPatterns } from "../../../extension/src/siteRegistry";
import { TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";
import type { TargetLanguage } from "../../../extension/src/settingsTypes";
import { welcomeLanguage } from "./completion";
import { callExtension } from "../lib/runtime";
import { readStoredSettings } from "../lib/storage";
export const SITES = listSites({ registration: "static" }).map((site) => ({ id: site.id, name: site.name }));
export const ALL_SITES = listSites().map((site) => ({
  id: site.id,
  name: site.name,
  registration: site.registration,
}));
export function siteOrigins(id: string): string[] {
  return siteMatchPatterns(id);
}
export function hasSiteAccess(id: string): Promise<boolean> {
  const permissions = { origins: siteOrigins(id) };
  return callExtension<boolean>(
    rt => rt.permissions.contains(permissions),
    (rt, done) => rt.permissions.contains(permissions, done),
  );
}

export function requestSiteAccess(id?: string): Promise<boolean> {
  const permissions = { origins: id ? siteOrigins(id) : ALL_SITES.flatMap((site) => siteOrigins(site.id)) };
  return callExtension<boolean>(
    rt => rt.permissions.request(permissions),
    (rt, done) => rt.permissions.request(permissions, done),
  );
}

export async function readWelcomeLanguage(browserLanguage: string): Promise<TargetLanguage> {
  const stored = await readStoredSettings(["myLanguage"]);
  const language = TARGET_LANGUAGE_CODES.find((code) => code === stored.myLanguage);
  return welcomeLanguage(language, browserLanguage);
}
