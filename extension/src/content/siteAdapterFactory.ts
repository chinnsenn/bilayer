// [INPUT]: 依赖 ./ports 的 ContentRuntime 与 ../siteRegistry 模块类型。
// [OUTPUT]: 导出 SiteAdapterFactoryOptions 接口。
// [POS]: content/ 站点适配器工厂选项叶子合同，避免 tedAdapter / vimeoAdapter / siteAdapterRegistry 与 siteAdapter 形成环。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ContentRuntime } from "./ports";
import type * as siteRegistry from "../siteRegistry";

export interface SiteAdapterFactoryOptions {
  runtime: ContentRuntime;
  registry: typeof siteRegistry;
}
