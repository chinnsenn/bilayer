import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

vi.mock("vue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue")>()),
  nextTick: () => Promise.resolve(),
}));

import { openDetail, refreshKeepingPosition, type ScrollPort } from "./dataView";

const diagnostics = () => ({
  selectRecord: vi.fn(async () => {}),
  refreshNow: vi.fn(),
});

function scrollPort(initial = 0) {
  let top = initial;
  const port: ScrollPort = { read: () => top, write: (value) => { top = value; } };
  return { port, current: () => top };
}

beforeEach(() => vi.clearAllMocks());

describe("数据组画面切换", () => {
  it("打开详情记下当前阅读位置、滚回顶部并交给控制器选中", () => {
    const d = diagnostics(), scroll = scrollPort(640), position = ref(0);
    openDetail("7", d, scroll.port, position);
    expect(position.value).toBe(640);
    expect(scroll.current()).toBe(0);
    expect(d.selectRecord).toHaveBeenCalledWith("7");
  });

});

describe("refreshKeepingPosition", () => {
  it("先读当前位置，刷新完成后写回同一位置", async () => {
    let top = 720;
    const writes: number[] = [];
    const scroll: ScrollPort = { read: () => top, write: (value) => { writes.push(value); top = value; } };
    const gate = Promise.withResolvers<void>();
    const refreshNow = vi.fn(() => gate.promise);
    const refreshing = refreshKeepingPosition({ refreshNow }, scroll);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
    gate.resolve();
    await refreshing;
    expect(writes).toEqual([720]);
  });
});

