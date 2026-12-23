import type { ApiKind } from "./settingsTypes";

/** 全部 API 类型；端点后缀推导与需要枚举协议的消费方共用这一份清单 */
export const API_KINDS: readonly ApiKind[] = Object.freeze(["chat_completions", "responses"]);

/** API 类型对应的请求路径后缀；endpoint 匹配、官方默认端点与模型根路径都由它推导 */
export function apiKindEndpointSuffix(apiKind: ApiKind): string {
  return apiKind === "responses" ? "/responses" : "/chat/completions";
}

export function defaultEndpoint(apiKind: ApiKind = "chat_completions"): string {
  return `https://api.openai.com/v1${apiKindEndpointSuffix(apiKind)}`;
}

/** 端点是否以该 API 类型的路径后缀结尾；不可解析的地址一律不匹配 */
export function endpointMatchesApiKind(endpoint: string, apiKind: ApiKind = "chat_completions"): boolean {
  try { return new URL(endpoint).pathname.endsWith(apiKindEndpointSuffix(apiKind)); }
  catch { return false; }
}
