// [INPUT]: 服务端点或明确的可选权限域名列表与浏览器 permissions API。
// [OUTPUT]: Promise 形式的授权、拒绝、不支持或无效输入结果。
// [POS]: 设置界面的权限请求边界，保留用户手势内的同步调用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { originPattern } from "./endpoint";

export type PermissionOutcome = "granted" | "denied" | "unsupported" | "invalid";

export async function requestOriginsPermission(origins: readonly string[]): Promise<PermissionOutcome> {
  if (origins.length === 0) return "invalid";
  const runtime = globalThis.browser ?? globalThis.chrome;
  if (!runtime?.permissions?.request) return "unsupported";
  try {
    const granted = await runtime.permissions.request({ origins: [...origins] });
    return granted ? "granted" : "denied";
  } catch {
    return "denied";
  }
}

export function requestEndpointPermission(endpoint: string): Promise<PermissionOutcome> {
  const origin = originPattern(endpoint);
  return requestOriginsPermission(origin ? [origin] : []);
}
