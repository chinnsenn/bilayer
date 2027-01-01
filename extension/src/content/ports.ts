// [INPUT]: 内容脚本消息与设置变更类型。
// [OUTPUT]: 提供内容脚本运行时及可撤销的存储事件接口。
// [POS]: 播放模块的浏览器端口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { RuntimeMessageListener, StorageChange } from "./types";

/** 后台消息回包：promise 化后的 send，用于翻译、消息接线与权限查询。 */
export type RuntimeSend = <T = unknown>(message: unknown) => Promise<T>;

/** content 实际消费的扩展 runtime 表面：消息与存储。 */
export interface ContentRuntime {
  /** 扩展 API 命名空间上的自身上下文事实；仅读取，不据此探测 storage。 */
  extension?: { inIncognitoContext?: boolean };
  runtime: {
    id?: string;
    lastError?: { message?: string } | null;
    sendMessage(message: unknown, callback?: (response: unknown) => void): void;
    getURL(path: string): string;
    onMessage: {
      addListener(listener: RuntimeMessageListener): void;
      removeListener(listener: RuntimeMessageListener): void;
    };
  };
  storage: {
    local: {
      get(
        keys: string[] | Record<string, unknown>,
        callback: (items: Record<string, unknown>) => void,
      ): void;
      set(items: Record<string, unknown>, callback?: () => void): unknown;
    };
    onChanged: {
      removeListener?(listener: (changes: Record<string, StorageChange>, areaName: string) => void): void;
      addListener(
        listener: (changes: Record<string, StorageChange>, areaName: string) => void,
      ): void;
    };
  };
}
