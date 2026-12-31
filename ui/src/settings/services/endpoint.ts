import type { ApiKind } from "../../../../extension/src/settingsTypes";
import { API_KINDS, apiKindEndpointSuffix } from "../../../../extension/src/providerProtocol";
import { hasUrlCredentials } from "../../../../extension/src/urlSafety";

/** 全部 API 类型的路径后缀，只由共享推导函数生成，避免后缀字符串在 UI 再写一遍 */
const PROTOCOL_SUFFIXES: readonly string[] = API_KINDS.map(apiKindEndpointSuffix);

/** 端点被拒的原因：表单按原因给一句就地说明，不把四种错误合成一句 */
export type EndpointIssue = "invalid" | "credentials" | "query" | "http";

/** 补全为所选 API 类型的完整地址；不安全或无法解析时抛错 */
export function normalizeProviderEndpoint(raw: string, apiKind: ApiKind = "chat_completions"): string {
  const url = new URL(raw);
  if (hasUrlCredentials(url) || url.search || url.hash) throw new Error("unsafe endpoint");
  const suffix = apiKindEndpointSuffix(apiKind);
  if (url.pathname.endsWith(suffix)) return url.href;
  if (PROTOCOL_SUFFIXES.some((other) => other !== suffix && url.pathname.endsWith(other))) return url.href;
  const base = url.pathname.replace(/\/+$/, "");
  url.pathname = `${base.endsWith("/v1") ? base : `${base}/v1`}${suffix}`;
  return url.href;
}

/** 与后台同口径：协议与回环限制，且已是规范化形态 */
export function isAcceptableEndpoint(normalized: string): boolean {
  try {
    const url = new URL(normalized);
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return (url.protocol === "https:" || (url.protocol === "http:" && loopback)) && url.href === normalized;
  } catch {
    return false;
  }
}

/**
 * 空串 = 使用官方默认（有效，endpoint 为 "" 且无原因）；否则按原型的四种拒绝顺序给出原因：
 * 协议不支持 → 内嵌凭据 → 查询或片段 → 远程 HTTP。
 */
export function inspectEndpointInput(
  raw: string,
  apiKind: ApiKind = "chat_completions",
): { endpoint: string | null; issue: EndpointIssue | null } {
  const text = raw.trim();
  if (!text) return { endpoint: "", issue: null };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { endpoint: null, issue: "invalid" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { endpoint: null, issue: "invalid" };
  if (hasUrlCredentials(url)) return { endpoint: null, issue: "credentials" };
  if (url.search || url.hash) return { endpoint: null, issue: "query" };
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol === "http:" && !loopback) return { endpoint: null, issue: "http" };
  try {
    const normalized = normalizeProviderEndpoint(text, apiKind);
    return isAcceptableEndpoint(normalized) ? { endpoint: normalized, issue: null } : { endpoint: null, issue: "invalid" };
  } catch {
    return { endpoint: null, issue: "invalid" };
  }
}

/**
 * 空串 = 使用官方默认（有效，结果 ""）；否则返回规范化端点，非法返回 null
 */
export function parseEndpointInput(raw: string, apiKind: ApiKind = "chat_completions"): string | null {
  return inspectEndpointInput(raw, apiKind).endpoint;
}

/** permissions.request 的 origin 匹配模式（Chrome 匹配模式不含端口） */
export function originPattern(endpoint: string): string | null {
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}
