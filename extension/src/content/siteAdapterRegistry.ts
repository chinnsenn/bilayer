// [INPUT]: 依赖站点适配器工厂（netflixAdapter / youtubeAdapter / bilibiliAdapter / tedAdapter / vimeoAdapter）与 SiteAdapter 合同。
// [OUTPUT]: 导出 createSiteAdapter、hasSiteAdapter、registeredAdapterIds 与 SiteAdapterFactory 类型。
// [POS]: content/ 的站点适配器注册表，使 content.ts 不再以硬编码三元分支选择站点实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createBilibiliAdapter } from "./bilibiliAdapter";
import { createNetflixAdapter } from "./netflixAdapter";
import { createVimeoAdapter } from "./vimeoAdapter";
import { createTedAdapter } from "./tedAdapter";
import { createYouTubeAdapter } from "./youtubeAdapter";
import type { SiteAdapter } from "./siteAdapter";
import type { ContentRuntime } from "./ports";
import type * as siteRegistry from "../siteRegistry";

export interface SiteAdapterFactoryOptions {
  runtime: ContentRuntime;
  registry: typeof siteRegistry;
}

export type SiteAdapterFactory = (options: SiteAdapterFactoryOptions) => SiteAdapter;

const adapterFactories = new Map<string, SiteAdapterFactory>([
  ["netflix", createNetflixAdapter],
  ["youtube", createYouTubeAdapter],
  ["bilibili", createBilibiliAdapter],
  ["ted", createTedAdapter],
  ["vimeo", createVimeoAdapter],
]);

export function createSiteAdapter(siteId: string, options: SiteAdapterFactoryOptions): SiteAdapter | null {
  const factory = adapterFactories.get(siteId);
  return factory ? factory(options) : null;
}

export function hasSiteAdapter(siteId: string): boolean {
  return adapterFactories.has(siteId);
}

export function registeredAdapterIds(): string[] {
  return [...adapterFactories.keys()];
}
