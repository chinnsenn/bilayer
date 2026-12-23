import { afterEach, describe, expect, it, vi } from "vitest";
import { createSettingsStore } from "./useSettingsStore";

type Listener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area?: string) => void;

function install(initial: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...initial };
  const listeners: Listener[] = [];
  const control: {
    failRead: boolean;
    failWrite: boolean;
    writes: number;
    updates: Record<string, unknown>[];
    holdWrites: boolean;
    pendingWrites: Array<() => void>;
    startedResolvers: Array<() => void>;
    waitForNextWrite: () => Promise<void>;
  } = {
    failRead: false,
    failWrite: false,
    writes: 0,
    updates: [],
    holdWrites: false,
    pendingWrites: [],
    startedResolvers: [],
    waitForNextWrite: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      control.startedResolvers.push(resolve);
      return promise;
    },
  };
  const runtime: { lastError?: { message: string } } = {};
  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        get(keys: string[], cb: (value: Record<string, unknown>) => void) {
          queueMicrotask(() => {
            if (control.failRead) {
              runtime.lastError = { message: "read failed" };
              cb({});
              runtime.lastError = undefined;
              return;
            }
            cb(Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, data[key]])));
          });
        },
        set(update: Record<string, unknown>, cb: () => void) {
          control.writes += 1;
          control.updates.push({ ...update });
          const failWrite = control.failWrite;
          queueMicrotask(() => {
            const finish = () => {
              if (failWrite) runtime.lastError = { message: "write failed" };
              else Object.assign(data, update);
              cb();
              runtime.lastError = undefined;
            };
            if (control.holdWrites) {
              control.pendingWrites.push(finish);
              control.startedResolvers.shift()?.();
            } else {
              finish();
            }
          });
        },
      },
      onChanged: {
        addListener: (listener: Listener) => listeners.push(listener),
        removeListener: (listener: Listener) => listeners.splice(listeners.indexOf(listener), 1),
      },
    },
    runtime,
  };
  return { data, control, listeners, releaseWrite: () => control.pendingWrites.shift()?.() };
}

afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });

describe("设置读取状态", () => {
  it("读取成功才进入 ready，并把存储值交给分组", async () => {
    install({ myLanguage: "ko" });
    const store = createSettingsStore();
    expect(store.readState.value).toBe("loading");
    await store.reload();
    expect(store.readState.value).toBe("ready");
    expect(store.settings.value?.myLanguage).toBe("ko");
  });

  it("读取失败进入 failed，不把默认值冒充为已读取；重读成功后恢复", async () => {
    const harness = install({ enabled: false });
    const store = createSettingsStore();
    harness.control.failRead = true;
    await store.reload();
    expect(store.readState.value).toBe("failed");
    expect(store.settings.value).toBeNull();
    harness.control.failRead = false;
    await store.reload();
    expect(store.readState.value).toBe("ready");
    expect(store.settings.value?.enabled).toBe(false);
  });
});
describe("外部storage变化", () => {
  it("归一外部global选择且不写回，并保留My language", async () => {
    const harness = install({ myLanguage: "fr", secondSubtitle: { kind: "auto" } });
    const store = createSettingsStore();
    store.start();
    await store.reload();
    const listener = harness.listeners[0]!;

    listener({ secondSubtitle: { newValue: { kind: "native", language: "ja", preference: "legacy" } } }, "local");
    expect(store.settings.value?.secondSubtitle).toEqual({ kind: "native" });
    expect(store.settings.value?.myLanguage).toBe("fr");
    listener({ secondSubtitle: { newValue: { kind: "track", trackKey: "netflix:ja" } } }, "local");
    expect(store.settings.value?.secondSubtitle).toEqual({ kind: "auto" });
    expect(store.settings.value?.myLanguage).toBe("fr");
    expect(harness.control.writes).toBe(0);
    store.stop();
  });
});

describe("设置写入与重试", () => {
  it("写入成功时进入 saved 并清空待重试更新", async () => {
    install({});
    const store = createSettingsStore();
    await store.reload();
    expect(await store.apply({ myLanguage: "ja" })).toBe(true);
    expect(store.writeState.value).toBe("saved");
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(await store.retryPending()).toBe(false);
  });

  it("saved 状态在最新一次成功写入 2.5 秒后清除", async () => {
    vi.useFakeTimers();
    try {
      install({});
      const store = createSettingsStore();
      await store.reload();
      await store.apply({ myLanguage: "ja" });
      expect(store.writeState.value).toBe("saved");
      await vi.advanceTimersByTimeAsync(2000);
      await store.apply({ myLanguage: "fr" });
      expect(store.writeState.value).toBe("saved");
      await vi.advanceTimersByTimeAsync(2499);
      expect(store.writeState.value).toBe("saved");
      await vi.advanceTimersByTimeAsync(1);
      expect(store.writeState.value).toBe(null);
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("交互暂停已保存提示并从剩余时间恢复", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      install({});
      const store = createSettingsStore();
      await store.reload();
      await store.apply({ myLanguage: "ja" });
      await vi.advanceTimersByTimeAsync(1000);
      store.setSavedToastPaused(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.writeState.value).toBe("saved");
      store.setSavedToastPaused(false);
      await vi.advanceTimersByTimeAsync(1499);
      expect(store.writeState.value).toBe("saved");
      await vi.advanceTimersByTimeAsync(1);
      expect(store.writeState.value).toBe(null);
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("停止后完成的写入不会重新发布保存提示", async () => {
    const harness = install({});
    harness.control.holdWrites = true;
    const store = createSettingsStore();
    await store.reload();
    const started = harness.control.waitForNextWrite();
    const write = store.apply({ myLanguage: "ja" });
    await started;
    store.stop();
    harness.releaseWrite();
    expect(await write).toBe(true);
    expect(store.writeState.value).toBe(null);
  });

  it("写入失败回滚到写入前的值并保留这次更新，重试成功后恢复新值", async () => {
    const harness = install({});
    const store = createSettingsStore();
    await store.reload();
    harness.control.failWrite = true;
    expect(await store.apply({ myLanguage: "ja" })).toBe(false);
    expect(store.writeState.value).toBe("unsaved");
    expect(store.settings.value?.myLanguage).toBe("en");
    harness.control.failWrite = false;
    expect(await store.retryPending()).toBe(true);
    expect(store.writeState.value).toBe("saved");
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(harness.data.myLanguage).toBe("ja");
  });
  it("首次提交期间显示 saving，队列有后继时不提前显示 saved", async () => {
    const harness = install({});
    const store = createSettingsStore();
    await store.reload();
    harness.control.holdWrites = true;
    const firstStarted = harness.control.waitForNextWrite();
    const first = store.apply({ myLanguage: "ja" });
    expect(store.writeState.value).toBe("saving");
    await firstStarted;
    expect(store.writeState.value).toBe("saving");

    const secondStarted = harness.control.waitForNextWrite();
    const second = store.apply({ aiTargetLanguage: "fr" });
    expect(store.writeState.value).toBe("saving");
    harness.releaseWrite();
    await secondStarted;
    expect(store.writeState.value).toBe("saving");
    expect(harness.control.updates).toEqual([{ myLanguage: "ja" }, { aiTargetLanguage: "fr" }]);
    expect(harness.control.writes).toBe(2);
    harness.releaseWrite();

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(store.writeState.value).toBe("saved");
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(harness.data.myLanguage).toBe("ja");
  });

  it("未 ready 时 apply 返回 false 且不产生保存反馈或写入", async () => {
    const harness = install({});
    const store = createSettingsStore();
    expect(await store.apply({ myLanguage: "ja" })).toBe(false);
    expect(store.readState.value).toBe("loading");
    expect(store.writeState.value).toBeNull();
    expect(harness.control.writes).toBe(0);
  });

  it("队列先失败再成功时仍保留失败更新，队列清空后显示 unsaved", async () => {
    const harness = install({});
    const store = createSettingsStore();
    await store.reload();
    harness.control.holdWrites = true;
    harness.control.failWrite = true;
    const failedStarted = harness.control.waitForNextWrite();
    const failed = store.apply({ myLanguage: "ja" });
    const succeededStarted = harness.control.waitForNextWrite();
    const succeeded = store.apply({ aiTargetLanguage: "fr" });
    await failedStarted;
    harness.control.failWrite = false;
    harness.releaseWrite();
    await succeededStarted;
    expect(store.writeState.value).toBe("saving");
    harness.releaseWrite();

    expect(await failed).toBe(false);
    expect(await succeeded).toBe(true);
    expect(store.writeState.value).toBe("unsaved");
    expect(store.settings.value?.myLanguage).toBe("en");
    expect(store.settings.value?.aiTargetLanguage).toBe("fr");
    expect(harness.data.aiTargetLanguage).toBe("fr");
    harness.control.holdWrites = false;
    expect(await store.retryPending()).toBe(true);
    expect(store.writeState.value).toBe("saved");
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(harness.data.myLanguage).toBe("ja");
  });

  it("队列先成功再失败时不保留 saved，最终显示 unsaved 并回滚失败更新", async () => {
    const harness = install({});
    const store = createSettingsStore();
    await store.reload();
    harness.control.holdWrites = true;
    const succeededStarted = harness.control.waitForNextWrite();
    const succeeded = store.apply({ myLanguage: "ja" });
    const failedStarted = harness.control.waitForNextWrite();
    const failed = store.apply({ aiTargetLanguage: "fr" });
    await succeededStarted;
    harness.control.failWrite = true;
    harness.releaseWrite();
    await failedStarted;
    expect(store.writeState.value).toBe("saving");
    harness.releaseWrite();

    expect(await succeeded).toBe(true);
    expect(await failed).toBe(false);
    expect(store.writeState.value).toBe("unsaved");
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(store.settings.value?.aiTargetLanguage).toBe("inherit");
    expect(harness.data.myLanguage).toBe("ja");
  });
  it("后续成功覆盖失败键后不保留旧值供重试", async () => {
    const harness = install({ primaryFontSize: 24 });
    const store = createSettingsStore();
    await store.reload();
    harness.control.failWrite = true;
    expect(await store.apply({ primaryFontSize: 30 })).toBe(false);
    expect(store.writeState.value).toBe("unsaved");
    harness.control.failWrite = false;
    expect(await store.apply({ primaryFontSize: 40 })).toBe(true);
    expect(store.writeState.value).toBe("saved");
    expect(await store.retryPending()).toBe(false);
    expect(harness.control.writes).toBe(2);
    expect(store.settings.value?.primaryFontSize).toBe(40);
    expect(harness.data.primaryFontSize).toBe(40);
  });

  it("部分成功只从失败补丁移除已覆盖键，其余键单独重试", async () => {
    const harness = install({ primaryFontSize: 24, secondaryFontSize: 20 });
    const store = createSettingsStore();
    await store.reload();
    const failedUpdate = { primaryFontSize: 30, secondaryFontSize: 26 };
    harness.control.failWrite = true;
    expect(await store.apply(failedUpdate)).toBe(false);
    expect(failedUpdate).toEqual({ primaryFontSize: 30, secondaryFontSize: 26 });
    harness.control.failWrite = false;
    expect(await store.apply({ primaryFontSize: 40 })).toBe(true);
    expect(store.writeState.value).toBe("unsaved");
    const writesBeforeRetry = harness.control.writes;
    expect(await store.retryPending()).toBe(true);
    expect(harness.control.updates[writesBeforeRetry]).toEqual({ secondaryFontSize: 26 });
    expect(store.settings.value?.primaryFontSize).toBe(40);
    expect(store.settings.value?.secondaryFontSize).toBe(26);
    expect(harness.data.primaryFontSize).toBe(40);
    expect(harness.data.secondaryFontSize).toBe(26);
  });

  it("排队中的整组字段按执行时最新值解析，不用旧快照覆盖先前意图", async () => {
    const harness = install({ sites: { netflix: true, youtube: true, bilibili: true } });
    const store = createSettingsStore();
    await store.reload();
    harness.control.holdWrites = true;
    const firstStarted = harness.control.waitForNextWrite();
    const first = store.apply((latest) => ({ sites: { ...latest.sites, netflix: false } }));
    await firstStarted;
    const secondStarted = harness.control.waitForNextWrite();
    const second = store.apply((latest) => ({ sites: { ...latest.sites, youtube: false } }));
    harness.releaseWrite();
    await secondStarted;
    harness.releaseWrite();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(harness.control.updates).toEqual([
      { sites: { netflix: false, youtube: true, bilibili: true } },
      { sites: { netflix: false, youtube: false, bilibili: true } },
    ]);
    expect(store.settings.value?.sites).toMatchObject({ netflix: false, youtube: false, bilibili: true });
    expect(harness.data.sites).toMatchObject({ netflix: false, youtube: false, bilibili: true });
  });

  it("失败回滚不覆盖提交期间到达的外部同键更新", async () => {
    const harness = install({});
    const store = createSettingsStore();
    store.start();
    await store.reload();
    harness.control.holdWrites = true;
    harness.control.failWrite = true;
    const started = harness.control.waitForNextWrite();
    const pendingWrite = store.apply({ myLanguage: "es" });
    await started;
    // 另一个页面在本次写入 pending 时提交了同键更新。
    harness.listeners[0]!({ myLanguage: { oldValue: "en", newValue: "ja" } }, "local");
    expect(store.settings.value?.myLanguage).toBe("ja");
    harness.releaseWrite();
    expect(await pendingWrite).toBe(false);
    expect(store.settings.value?.myLanguage).toBe("ja");
    expect(store.writeState.value).toBe("saved");
    expect(await store.retryPending()).toBe(false);
    store.stop();
  });
});
