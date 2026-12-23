import { contextInvalidatedError, extensionContextLost } from "./extensionContext";
import type { ContentRuntime } from "./ports";

export interface TransportLifecycle {
  /** 已卸载：不再向后台发消息。 */
  disposed(): boolean;
  /** 探到扩展上下文失效：交给组合入口的幂等 dispose。 */
  lost(): void;
}

/** 回调式传输：error 为 null 表示拿到回包。 */
export interface ContextTransport {
  (message: unknown, callback: (response: unknown, error: Error | null) => void): void;
}

export function createContextTransport(
  runtime: ContentRuntime,
  lifecycle: TransportLifecycle,
): ContextTransport {
  return (message, callback) => {
    if (lifecycle.disposed()) {
      callback(undefined, new Error("content_disposed"));
      return;
    }
    // 扩展被重装后旧 content 仍活着，但 runtime 已失效：只在既有往返处自检，不发额外消息。
    if (extensionContextLost(runtime.runtime)) {
      lifecycle.lost();
      callback(undefined, new Error("extension_context_invalidated"));
      return;
    }
    // 回调与 Promise 是同一份回包的两条通道：浏览器可能只走其中一条，也可能两条都回，
    // 因此只结算一次，先到者为准。
    let settled = false;
    const settle = (response: unknown, error: Error | null) => {
      if (settled) return;
      settled = true;
      callback(response, error);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      if (contextInvalidatedError(error)) lifecycle.lost();
      settle(undefined, error instanceof Error ? error : new Error(String(error)));
    };
    try {
      const result: unknown = runtime.runtime.sendMessage(message, (response) => {
        const error = runtime.runtime.lastError;
        if (error) {
          fail(new Error(error.message));
          return;
        }
        settle(response, null);
      });
      // Firefox 的 sendMessage 返回 Promise：成功要回传响应（YouTube 桥只认这条通道），
      // 拒绝同样要过失效判定，不能让错误绕开卸载。
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        void (result as PromiseLike<unknown>).then((response) => settle(response, null), fail);
      }
    } catch (error) {
      fail(error);
    }
  };
}

/**
 * 适配器与字幕下载共用的 runtime facade：sendMessage 走同一条传输，其余表面原样转发。
 * lastError 必须是真实 runtime 的投影——适配器在回调里读它，而浏览器的 lastError 只在回调窗口内有效；
 * 存储写入失败同样读同一个投影，因此这里不维护第二份状态。
 */
export function createGuardedRuntime(
  runtime: ContentRuntime,
  lifecycle: TransportLifecycle,
): ContentRuntime {
  const transport = createContextTransport(runtime, lifecycle);
  return {
    runtime: {
      get id() {
        return runtime.runtime.id;
      },
      get lastError() {
        return runtime.runtime.lastError;
      },
      sendMessage(message: unknown, callback?: (response: unknown) => void) {
        // 适配器里既有回调式也有 Promise 式调用：这条 Promise 永不 reject，避免未处理的全局拒绝。
        // Chrome 111 尚无 Promise.withResolvers，只能用执行器形式。
        return new Promise<unknown>((resolve) => {
          transport(message, (response) => {
            callback?.(response);
            resolve(response);
          });
        });
      },
      getURL: (path) => runtime.runtime.getURL(path),
      onMessage: {
        addListener: (listener) => runtime.runtime.onMessage.addListener(listener),
        removeListener: (listener) => runtime.runtime.onMessage.removeListener(listener),
      },
    },
    storage: runtime.storage,
  };
}
