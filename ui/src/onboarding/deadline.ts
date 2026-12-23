// Safari 的标签页与存储回调有时不会返回。截止时间可防止按钮一直处于禁用状态。

export const TAB_DEADLINE_MS = 600;
/** 完成写入包含 providers 读-合并-写与设置写入两次存储往返，截止时间取旧存储截止的两倍 */
export const COMPLETION_DEADLINE_MS = 2400;

/** 先到先得：promise 在期限内落定则取其值，否则返回 onTimeout；定时器总会清理 */
export function withDeadline<T>(promise: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(onTimeout), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(onTimeout); },
    );
  });
}
