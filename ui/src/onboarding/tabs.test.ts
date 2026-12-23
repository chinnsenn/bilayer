import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { returnToSettings, SETTINGS_PATH } from "./exit";
import { TAB_DEADLINE_MS, withDeadline } from "./deadline";

const url = `ext://bilayer/${SETTINGS_PATH}`;
let assigned: string[];

function install(tabs?: Record<string, unknown>) {
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => `ext://bilayer/${path}` }, tabs });
}

beforeEach(() => {
  vi.useFakeTimers();
  assigned = [];
  vi.stubGlobal("location", { assign: (value: string) => assigned.push(value) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("欢迎页退出", () => {
  it("正常更新当前页后不重复 location 导航", async () => {
    const update = vi.fn((_id, _props, done) => done());
    install({ getCurrent: (done: (tab: unknown) => void) => done({ id: 5 }), update });
    await returnToSettings();
    expect(update).toHaveBeenCalledWith(5, { url }, expect.any(Function));
    expect(assigned).toEqual([]);
  });

  it.each([
    undefined,
    { getCurrent: (done: (tab: unknown) => void) => done(undefined), update: vi.fn() },
    {
      getCurrent: () => {
        throw new Error("denied");
      },
      update: vi.fn(),
    },
    {
      getCurrent: (done: (tab: unknown) => void) => done({ id: 5 }),
      update: () => {
        throw new Error("denied");
      },
    },
  ])("API 缺失、无当前页或同步抛错时退回 location", async (tabs) => {
    install(tabs);
    await returnToSettings();
    expect(assigned).toEqual([url]);
  });

  it("Safari update 永不回调时在截止后离开", async () => {
    install({ getCurrent: (done: (tab: unknown) => void) => done({ id: 5 }), update: vi.fn() });
    const done = returnToSettings();
    await vi.advanceTimersByTimeAsync(TAB_DEADLINE_MS - 1);
    expect(assigned).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(assigned).toEqual([url]);
  });

  it("getCurrent 永不回调同样有截止", async () => {
    install({ getCurrent: vi.fn(), update: vi.fn() });
    const done = returnToSettings();
    await vi.advanceTimersByTimeAsync(TAB_DEADLINE_MS);
    await done;
    expect(assigned).toEqual([url]);
  });

  it.each(["getCurrent", "update"])("Firefox %s Promise 拒绝被消费并退出", async (method) => {
    const tabs = {
      getCurrent: (done: (tab: unknown) => void): unknown => done({ id: 5 }),
      update: (): unknown => Promise.resolve(),
    };
    tabs[method as keyof typeof tabs] = () => Promise.reject(new Error("permission"));
    install(tabs);
    await returnToSettings();
    expect(assigned).toEqual([url]);
  });
});

describe("deadline", () => {
  it("成功结果不等待截止并清理计时器", async () => {
    expect(await withDeadline(Promise.resolve("saved"), 100, "timeout")).toBe("saved");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("拒绝收敛为失败值", async () => {
    expect(await withDeadline(Promise.reject(new Error("failed")), 100, false)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("永不返回的操作截止后收敛且迟到值不改变结果", async () => {
    const pending = Promise.withResolvers<string>();
    const done = withDeadline(pending.promise, 100, "timeout");
    await vi.advanceTimersByTimeAsync(100);
    expect(await done).toBe("timeout");
    pending.resolve("late");
    expect(await done).toBe("timeout");
  });
});
