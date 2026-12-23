
/** runtime 的失效判据只需要这两项；content 各消息边界都持有同一形状。 */
export interface ContextProbe {
  id?: string;
  lastError?: { message?: string } | null;
}

// Chrome / Safari 在扩展被重装或移除后统一报这句；Firefox 用 "Invalid extension context"。
const INVALIDATED = /(?:extension|invalid) context/i;

/** runtime.id 消失是扩展被重装后旧页面最直接的事实；lastError 是同一失效的回包面。 */
export function extensionContextLost(runtime: ContextProbe): boolean {
  if (!runtime.id) return true;
  return INVALIDATED.test(runtime.lastError?.message ?? "");
}

/** sendMessage 在失效上下文里同步抛出同一句话；调用方据此走同一条卸载路径。 */
export function contextInvalidatedError(error: unknown): boolean {
  // 错误可能来自页面或别的 realm，instanceof 不可靠；只读 message 字符串形状。
  if (typeof error === "string") return INVALIDATED.test(error);
  if (typeof error !== "object" || error === null || !("message" in error)) return false;
  const message = error.message;
  return typeof message === "string" && INVALIDATED.test(message);
}
