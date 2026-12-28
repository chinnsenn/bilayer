// [INPUT]: 站点注册表、宿主权限与用户语言。
// [OUTPUT]: 提供内置站点授权和引导语言。
// [POS]: 引导页浏览器适配层。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { listSites, siteMatchPatterns } from "../../../extension/src/siteRegistry";
import { TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";
import type { TargetLanguage } from "../../../extension/src/settingsTypes";
import { welcomeLanguage } from "./completion";
import { callExtension } from "../lib/runtime";
import { readStoredSettings } from "../lib/storage";
export const SITES = listSites({ registration: "static" }).map((site) => ({ id: site.id, name: site.name }));
const api = () => globalThis.browser ?? globalThis.chrome;
export function siteOrigins(id: string): string[] {
  return siteMatchPatterns(id);
}
export function needsAuthorization(): boolean {
  const manifest = api().runtime.getManifest();
  return (
    Boolean(manifest.browser_specific_settings?.gecko) ||
    (/Safari/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent))
  );
}
export function hasSiteAccess(id: string): Promise<boolean> {
  const permissions = { origins: siteOrigins(id) };
  return callExtension<boolean>(
    rt => rt.permissions.contains(permissions),
    (rt, done) => rt.permissions.contains(permissions, done),
  );
}

export function requestSiteAccess(id?: string): Promise<boolean> {
  const permissions = { origins: id ? siteOrigins(id) : SITES.flatMap((site) => siteOrigins(site.id)) };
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
