/**
 * [INPUT]: 依赖 providerHeaders 的协议与参数规范化，以及 providerProtocol 的默认端点推导。
 * [OUTPUT]: 导出 canonicalProviderEndpoint、canonicalProviderIdentity 与 providerServiceKey。
 * [POS]: 扩展与界面共用的 AI 服务语义身份纯函数单一真相，供备份去重与翻译缓存寻址复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { modelParametersKey, normalizeModelParameters, normalizeProviderProtocol } from "./providerHeaders";
import { defaultEndpoint } from "./providerProtocol";
import type { ApiKind } from "./settingsTypes";

export interface ProviderIdentityInput {
  endpoint?: unknown;
  apiKind?: unknown;
  model?: unknown;
  modelParameters?: unknown;
}

export interface CanonicalProviderIdentity {
  endpoint: string;
  apiKind: ApiKind;
  model: string;
  modelParametersKey: string;
}

/** 规范化服务请求端点：空值回落协议默认端点，统一折叠多余斜杠且剥离查询与哈希。 */
export function canonicalProviderEndpoint(endpoint: unknown, apiKind: ApiKind = "chat_completions"): string {
  const raw = typeof endpoint === "string" ? endpoint.trim() : "";
  const candidate = raw || defaultEndpoint(apiKind);
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return `${url.origin}${url.pathname.replace(/\/{2,}/g, "/")}`;
  } catch {
    return "";
  }
}

/** 生成不含随机 id 与密钥的服务语义身份；缺有效端点、模型或参数非法时返回 null。 */
export function canonicalProviderIdentity(provider: ProviderIdentityInput | null | undefined): CanonicalProviderIdentity | null {
  if (!provider || typeof provider !== "object") return null;
  const { apiKind } = normalizeProviderProtocol(provider);
  const endpoint = canonicalProviderEndpoint(provider.endpoint, apiKind);
  const model = typeof provider.model === "string" ? provider.model.trim() : "";
  if (!endpoint || !model) return null;
  const parameters = normalizeModelParameters(provider.modelParameters);
  if (!parameters.ok) return null;
  return {
    endpoint,
    apiKind,
    model,
    modelParametersKey: modelParametersKey(parameters.requestParameters),
  };
}

/** 稳定服务语义指纹（规范化地址 + 协议 + 模型 + 参数）；不含随机 id、凭据、请求头、名称与流式模式。 */
export function providerServiceKey(provider: ProviderIdentityInput | null | undefined): string | null {
  const identity = canonicalProviderIdentity(provider);
  if (!identity) return null;
  return JSON.stringify([identity.endpoint, identity.apiKind, identity.model, identity.modelParametersKey]);
}
