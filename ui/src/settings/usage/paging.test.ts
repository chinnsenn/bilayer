import { describe, expect, it } from "vitest";
import {
  applyQueryOutcome, applySummaryOutcome, canLoadMore, initialListState, resetPaging, scopeCount, scopeSummary,
  type DiagnosticCursor, type QueryResult,
} from "./paging";
const rec = (id: number) => ({ id });
const cursor: DiagnosticCursor = { generation: 1, version: 1, filter: "all", search: "", limit: 100, beforeAt: 100, beforeId: 4 };
const ok = (over: Partial<QueryResult>): QueryResult => ({
  ok: true, generation: 1, version: 1, records: [], nextCursor: null, total: 0, ...over,
});

describe("applyQueryOutcome", () => {
  it("保留后台时间顺序；只有同版本的下一页可以追加", () => {
    const first = applyQueryOutcome(initialListState(), ok({ records: [rec(1), rec(4)], nextCursor: cursor, total: 4 }), false);
    if (first.kind !== "ok") throw new Error("first");
    expect(canLoadMore(first.state)).toBe(true);
    const next = applyQueryOutcome(first.state, ok({ records: [rec(3), rec(2)], total: 4 }), true);
    if (next.kind !== "ok") throw new Error("next");
    expect(next.state.summaries.map(row => row.id)).toEqual([1, 4, 3, 2]);
    expect(canLoadMore(next.state)).toBe(false);
    const duplicate = applyQueryOutcome(first.state, ok({ records: [{ id: 4, page: 2 }, rec(3)], total: 4 }), true);
    if (duplicate.kind !== "ok") throw new Error("duplicate");
    expect(duplicate.state.summaries.map(row => row.id)).toEqual([1, 4, 3]);
    expect(duplicate.state.summaries[1]).toEqual({ id: 4, page: 2 });
    const mismatch = applyQueryOutcome(first.state, ok({ records: [rec(9)], version: 2 }), true);
    expect(mismatch.kind).toBe("stale"); expect(mismatch.state.cursor).toBeNull(); expect(mismatch.state.summaries).toEqual([]);
  });

  it("刷新替换范围，去除已完成失配和淘汰行；全库与搜索计数保持独立", () => {
    const before = { ...initialListState(), summaries: [rec(9), rec(8), rec(7)], generation: 1 };
    const out = applyQueryOutcome(before, ok({ records: [rec(9), rec(6)], version: 2, total: 2,
      counts: { all: 20, normal: 15, abnormal: 5, pending: 0 }, matchingCounts: { all: 4, normal: 2, abnormal: 2, pending: 0 } }), false);
    if (out.kind !== "ok") throw new Error("refresh");
    expect(out.state.summaries.map(row => row.id)).toEqual([9, 6]);
    expect(out.state.counts.all).toBe(20); expect(out.state.matchingCounts.all).toBe(4); expect(out.state.total).toBe(2);
  });

  it("stale_cursor 清除失效游标和旧页范围", () => {
    const before = { ...initialListState(), summaries: [rec(1)], cursor, hasLoadedPages: true, generation: 1, version: 1 };
    const out = applyQueryOutcome(before, { ok: false, errorCode: "stale_cursor" }, true);
    expect(out.kind).toBe("stale");
    expect(out.state.cursor).toBeNull(); expect(out.state.summaries).toEqual([]);
    expect(out.state.hasLoadedPages).toBe(false);
  });
  it("存储失败保留旧列表和游标", () => {
    const before = { ...initialListState(), summaries: [rec(1)], cursor, generation: 1, version: 1 };
    const out = applyQueryOutcome(before, { ok: false, errorCode: "storage_unavailable" }, true);
    expect(out.kind).toBe("error"); expect(out.state).toBe(before);
  });

  it("清空后的新 generation 整体替换；搜索提交显式重置页范围", () => {
    const before = { ...initialListState(), summaries: [rec(9), rec(8)], generation: 1, cursor, hasLoadedPages: true };
    const out = applyQueryOutcome(before, ok({ generation: 2, records: [rec(10)], total: 1 }), false);
    if (out.kind !== "ok") throw new Error("generation");
    expect(out.generationChanged).toBe(true); expect(out.state.summaries).toEqual([rec(10)]);
    const reset = resetPaging(before);
    expect(reset.summaries).toEqual([]); expect(canLoadMore(reset)).toBe(false); expect(reset.generation).toBe(1);
  });
});

it("事件更新仅替换已有行，失配移除但新行不插入，旧版本和旧世代不复活", () => {
  const state = {
    ...initialListState(), generation: 1, version: 2, cursor,
    summaries: [{ id: 2, state: "pending" }, { id: 1, state: "pending" }],
  };
  const updated = applySummaryOutcome(state, ok({ version: 3, matched: [{ id: 3 }, { id: 1, state: "normal" }], removedIds: [2],
    counts: { all: 3, normal: 1, abnormal: 0, pending: 2 }, total: 3 }));
  expect(updated.summaries).toEqual([{ id: 1, state: "normal" }]);
  expect(updated.cursor).toBe(cursor); expect(updated.counts.all).toBe(3);
  expect(applySummaryOutcome(updated, ok({ version: 2, matched: [{ id: 2 }] }))).toBe(updated);
  const cleared = applySummaryOutcome(updated, ok({ generation: 2, version: 4, matched: [{ id: 9 }] }));
  expect(cleared.summaries).toEqual([]); expect(cleared.cursor).toBeNull();
  expect(applySummaryOutcome(cleared, ok({ generation: 1, version: 5 }))).toBe(cleared);
});

describe("scopeCount", () => {
  const state = {
    ...initialListState(),
    counts: { all: 9, normal: 6, abnormal: 3, pending: 1 },
    matchingCounts: { all: 2, normal: 1, abnormal: 1, pending: 0 },
  };

  it("无搜索时用全库分类计数，有搜索时用搜索下各类计数", () => {
    expect(scopeCount(state, "all", "")).toBe(9);
    expect(scopeCount(state, "abnormal", "  ")).toBe(3);
    expect(scopeCount(state, "abnormal", "netflix")).toBe(1);
    expect(scopeCount(state, "normal", "NETFLIX")).toBe(1);
  });

  it("计数未知返回 null，调用方不得当成 0 或成功", () => {
    expect(scopeCount(initialListState(), "all", "")).toBeNull();
    expect(scopeCount(state, "all", "netflix")).toBe(2);
  });
});

describe("scopeSummary", () => {
  it("匹配总数是当前分类与已提交搜索的真实数，已加载数只数已进入范围的条数", () => {
    const state = {
      ...initialListState(),
      summaries: Array.from({ length: 100 }, (_, index) => rec(index + 1)),
      counts: { all: 205, normal: 102, abnormal: 103, pending: 0 },
      matchingCounts: { all: 205, normal: 102, abnormal: 103, pending: 0 },
    };
    expect(scopeSummary(state, "all", "")).toEqual({ total: 205, loaded: 100 });
    expect(scopeSummary(state, "abnormal", "")).toEqual({ total: 103, loaded: 100 });
    expect(scopeSummary({ ...state, summaries: [rec(1), rec(1), rec(2)] }, "all", "")).toEqual({ total: 205, loaded: 2 });
    expect(scopeSummary(initialListState(), "all", "")).toEqual({ total: null, loaded: 0 });
  });

});
