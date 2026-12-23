import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { DiagnosticsChanged } from "../../../../extension/src/diagnosticsTypes";

const hooks = vi.hoisted(() => ({ mounted: [] as Array<() => void>, unmount: [] as Array<() => void> }));
vi.mock("vue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue")>()),
  onMounted: (fn: () => void) => { hooks.mounted.push(fn); },
  onBeforeUnmount: (fn: () => void) => { hooks.unmount.push(fn); },
}));

const rt = vi.hoisted(() => ({
  queryDiagnostics: vi.fn(), getDiagnostic: vi.fn(),
  clearDiagnostics: vi.fn(), setDiagnosticsCapture: vi.fn(), exportDiagnostics: vi.fn(), onDiagnosticsChanged: vi.fn(),
}));
vi.mock("@/lib/runtime", () => rt);
vi.mock("./exportAll", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./exportAll")>()), downloadJson: vi.fn(), downloadBlob: vi.fn(),
}));

import { useDiagnostics } from "./useDiagnostics";
import { downloadBlob, downloadJson, ExportError, type HandoffReason } from "./exportAll";

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const page = (ids: number[], generation = 1, extra: Record<string, unknown> = {}) => ({
  ok: true, generation, version: 1, total: ids.length, enabled: true,
  records: ids.map((id) => ({ id })), nextCursor: null,
  counts: { all: ids.length, normal: ids.length, abnormal: 0, pending: 0 }, ...extra,
});
const deferred = <T>() => Promise.withResolvers<T>();

let doc: { hidden: boolean; listeners: Set<() => void> };
let notify: (change: DiagnosticsChanged) => void;
let off: () => void;
const emit = (version: number, kind: DiagnosticsChanged["kind"] = "finish", generation = 1, changedIds = [1]) =>
  notify({ type: "BILAYER_DIAGNOSTICS_CHANGED", generation, version, kind, changedIds });
function mount() {
  const controller = useDiagnostics();
  hooks.mounted.forEach((fn) => fn());
  return controller;
}
const fireVisibility = () => doc.listeners.forEach((l) => l());

beforeEach(() => {
  vi.useFakeTimers();
  hooks.mounted.length = 0; hooks.unmount.length = 0;
  for (const mock of Object.values(rt)) mock.mockReset();
  vi.mocked(downloadJson).mockClear();
  vi.mocked(downloadBlob).mockClear();
  rt.getDiagnostic.mockImplementation(async (id: number, generation: number) => (
    { ok: true, generation, record: { id, state: "done", validated: true } }
  ));
  off = vi.fn();
  rt.onDiagnosticsChanged.mockImplementation(handler => { notify = handler; return off; });
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout: globalThis.setTimeout });
  doc = { hidden: false, listeners: new Set() };
  vi.stubGlobal("document", {
    get hidden() { return doc.hidden; },
    addEventListener: (_t: string, l: () => void) => doc.listeners.add(l),
    removeEventListener: (_t: string, l: () => void) => doc.listeners.delete(l),
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("事件与生命周期", () => {
  it("先订阅再初查；有记录也不自动选中；空闲一分钟零额外查询", async () => {
    rt.queryDiagnostics.mockImplementation(async () => {
      expect(rt.onDiagnosticsChanged).toHaveBeenCalledTimes(1);
      return page([2, 1]);
    });
    const d = useDiagnostics();
    await flush(); expect(rt.queryDiagnostics).not.toHaveBeenCalled();
    hooks.mounted.forEach(fn => fn()); await flush();
    expect(d.selectedId.value).toBeNull(); expect(d.detail.value).toBeNull();
    expect(rt.getDiagnostic).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(1);
  });
  it("defers the full request list until history is explicitly opened", async () => {
    rt.queryDiagnostics.mockImplementation(async request => request.view === "status" ? page([]) : page([1]));
    const d = useDiagnostics({ autoStartHistory: false });
    hooks.mounted.forEach(fn => fn());
    await flush();
    expect(d.historyStarted.value).toBe(false);
    expect(rt.queryDiagnostics.mock.calls.every(([request]) => request.view === "status")).toBe(true);
    d.startHistory();
    await flush();
    expect(d.historyStarted.value).toBe(true);
    expect(rt.queryDiagnostics.mock.calls.some(([request]) => request.view !== "status")).toBe(true);
    hooks.unmount.forEach(fn => fn());
  });

  it("连续新请求合并状态读取、只提示更新，保留列表顺序与当前选择", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    const d = mount(); await flush(); await d.selectRecord(1);
    rt.queryDiagnostics.mockImplementation(async request => request.view === "status"
      ? page([], 1, { version: 3, total: 4 })
      : { ...page([], 1, { version: 3, total: 4 }), matched: [{ id: 2 }, { id: 1 }], removedIds: [] });
    emit(2, "start", 1, [3]); emit(3, "start", 1, [4]); await flush();
    expect(d.hasUpdates.value).toBe(true);
    expect(d.list.value.summaries.map(row => row.id)).toEqual([2, 1]);
    expect(d.selectedId.value).toBe("1"); expect(d.detail.value?.id).toBe(1);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(2);
    expect(rt.getDiagnostic).toHaveBeenCalledTimes(1);
  });

  it("finish 更新已加载摘要和当前正文，旧事件不再读取；无选择时零正文读取", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1], 1, { records: [{ id: 2 }, { id: 1, state: "pending" }] }));
    rt.getDiagnostic.mockResolvedValueOnce({ ok: true, generation: 1, record: { id: 1, state: "pending" } })
      .mockResolvedValue({ ok: true, generation: 1, version: 2, record: { id: 1, state: "normal", response: { body: "完整响应" } } });
    const d = mount(); await flush(); await d.selectRecord(1);
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 2 }), matched: [{ id: 1, state: "normal" }], removedIds: [] });
    emit(2); await flush();
    expect(d.detail.value?.response).toMatchObject({ body: "完整响应" });
    expect(d.list.value.summaries.map(row => row.id)).toEqual([2, 1]);
    expect(d.list.value.summaries[1]?.state).toBe("normal");
    emit(1); emit(2); await flush();
    expect(rt.getDiagnostic).toHaveBeenCalledTimes(2);
  });

  it("其他行完成不读取所选正文；start 同事务淘汰选中项则立刻失效", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    const d = mount(); await flush(); await d.selectRecord(2);
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 2 }), matched: [{ id: 1, state: "normal" }], removedIds: [] });
    emit(2, "finish", 1, [1]); await flush();
    expect(d.list.value.summaries[1]?.state).toBe("normal"); expect(rt.getDiagnostic).toHaveBeenCalledTimes(1);
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 3 }), matched: [], removedIds: [2] });
    rt.getDiagnostic.mockResolvedValue({ ok: false, errorCode: "not_found" });
    emit(3, "start", 1, [2, 3]); await flush();
    expect(d.list.value.summaries.map(row => row.id)).toEqual([1]);
    expect(d.selectedId.value).toBe("2"); expect(d.detailUnavailable.value).toBe(true); expect(d.detail.value).toBeNull();
  });

  it("未选择详情时完成只更新已读摘要；挂载查询中收到通知不读取任何正文", async () => {
    const gate = deferred<unknown>(); rt.queryDiagnostics.mockReturnValueOnce(gate.promise)
      .mockResolvedValue({ ...page([], 1, { version: 3 }), matched: [{ id: 1, state: "normal" }], removedIds: [] });
    const d = mount(); emit(3, "finish", 1, [1]); gate.resolve(page([1], 1, { version: 2 })); await flush();
    expect(d.list.value.summaries).toEqual([{ id: 1, state: "normal" }]);
    expect(rt.getDiagnostic).not.toHaveBeenCalled(); expect(d.selectedId.value).toBeNull();
  });

  it("查询期间更高版本通知不会丢失，补轻量读取与所选 GET", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush(); await d.selectRecord(1);
    const gate = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(gate.promise)
      .mockResolvedValue({ ...page([], 1, { version: 3 }), matched: [{ id: 1, state: "normal" }], removedIds: [] });
    d.refreshNow(); await flush(); emit(3, "finish");
    gate.resolve(page([1], 1, { version: 2 })); await flush();
    expect(d.list.value.version).toBe(3);
    expect(rt.getDiagnostic).toHaveBeenCalledTimes(3);
  });

  it("摘要读取比 status 更新时补齐全部已读范围，晚到通知不能遗漏另一行变化", async () => {
    rt.queryDiagnostics.mockResolvedValueOnce(page([2, 1]))
      .mockResolvedValueOnce(page([], 1, { version: 2 }))
      .mockResolvedValueOnce({ ...page([], 1, { version: 3 }), matched: [{ id: 1, state: "normal" }], removedIds: [] })
      .mockResolvedValue({
        ...page([], 1, { version: 3 }), matched: [{ id: 2, state: "abnormal" }, { id: 1, state: "normal" }], removedIds: [],
      });
    const d = mount(); await flush(); emit(2, "finish", 1, [1]); await flush();
    expect(d.list.value.summaries).toEqual([{ id: 2, state: "abnormal" }, { id: 1, state: "normal" }]);
    emit(3, "finish", 1, [2]); await flush();
    expect(d.list.value.version).toBe(3); expect(rt.getDiagnostic).not.toHaveBeenCalled();
  });

  it("满七天只触发一次淘汰；选中项不可用，保留编号且不改选其他项", async () => {
    const expiry = Date.now() + 7 * 24 * 60 * 60 * 1000;
    rt.queryDiagnostics.mockResolvedValueOnce(page([2, 1], 1, { nextExpiryAt: expiry }));
    const d = mount(); await flush(); await d.selectRecord(1);
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 2, nextExpiryAt: null }), matched: [{ id: 2 }], removedIds: [1] });
    rt.getDiagnostic.mockResolvedValue({ ok: false, errorCode: "not_found" });
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 - 1);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(d.selectedId.value).toBe("1"); expect(d.detail.value).toBeNull(); expect(d.detailUnavailable.value).toBe(true);
    expect(d.list.value.summaries.map(row => row.id)).toEqual([2]);
    const count = rt.queryDiagnostics.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(count);
  });

  it("隐藏停止事件和到期处理，恢复完整补齐丢失的 finish", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1], 1, { nextExpiryAt: Date.now() + 1000 }));
    const d = mount(); await flush(); await d.selectRecord(1);
    doc.hidden = true; fireVisibility(); emit(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(1);
    rt.queryDiagnostics.mockResolvedValue(page([2, 1], 1, { version: 2, nextExpiryAt: null }));
    rt.getDiagnostic.mockResolvedValue({ ok: true, generation: 1, record: { id: 1, state: "normal" } });
    doc.hidden = false; fireVisibility(); await flush();
    expect(d.selectedId.value).toBe("1"); expect(d.detail.value?.state).toBe("normal");
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(2);
  });

  it("卸载取消订阅和计时器，迟到列表/详情与通知都不能渲染", async () => {
    rt.queryDiagnostics.mockResolvedValueOnce(page([1]));
    const d = mount(); await flush();
    const detailGate = deferred<unknown>(), listGate = deferred<unknown>();
    rt.getDiagnostic.mockReturnValue(detailGate.promise); void d.selectRecord(1);
    rt.queryDiagnostics.mockReturnValue(listGate.promise); d.refreshNow(); await flush();
    hooks.unmount.forEach(fn => fn()); expect(off).toHaveBeenCalled(); expect(doc.listeners.size).toBe(0);
    detailGate.resolve({ ok: true, generation: 1, record: { id: 1 } }); listGate.resolve(page([3])); emit(3);
    await flush(); await vi.advanceTimersByTimeAsync(60_000);
    expect(d.detail.value).toBeNull(); expect(d.list.value.summaries.map(row => row.id)).toEqual([1]);
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(2);
  });
});

describe("详情与同批尝试", () => {
  it("选中详情时同批读取（includeBatch），同批其他尝试进入 relatedAttempts", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.getDiagnostic.mockResolvedValue({
      ok: true, generation: 1, record: { id: 1, attempt: 1 },
      relatedAttempts: [{ id: 3, attempt: 2 }, { id: 4, attempt: 1 }],
    });
    const d = mount(); await flush(); await d.selectRecord(1);
    expect(rt.getDiagnostic.mock.calls[0]?.[2]).toBe(true);
    expect(d.relatedAttempts.value.map(row => row.id)).toEqual([3, 4]);
    expect(d.detailUnavailable.value).toBe(false);
  });

  it("读取失败或不可用时清空同批尝试，不残留上一次详情", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.getDiagnostic
      .mockResolvedValueOnce({ ok: true, generation: 1, record: { id: 1 }, relatedAttempts: [{ id: 3 }] })
      .mockResolvedValue({ ok: false, errorCode: "not_found" });
    const d = mount(); await flush(); await d.selectRecord(1);
    expect(d.relatedAttempts.value).toHaveLength(1);
    await d.selectRecord(2);
    expect(d.relatedAttempts.value).toEqual([]);
    expect(d.detailUnavailable.value).toBe(true);
  });

  it("详情传输失败进入错误态并可重读；loading 只在请求未完成时出现", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush();
    expect(d.detailState.value).toBe("idle");
    const gate = deferred<unknown>();
    rt.getDiagnostic.mockReturnValueOnce(gate.promise);
    const selecting = d.selectRecord(1);
    await flush();
    expect(d.detailState.value).toBe("loading");
    expect(d.detailState.value).not.toBe("error");
    gate.resolve({ ok: false, errorCode: "unavailable" });
    await selecting;
    expect(d.detailState.value).toBe("error");
    expect(d.detailUnavailable.value).toBe(false);
    expect(d.notice.value).toBeNull();
    const retryGate = deferred<unknown>();
    rt.getDiagnostic.mockReturnValueOnce(retryGate.promise);
    const retrying = d.retryDetail();
    await flush();
    expect(d.detailState.value).toBe("loading");
    retryGate.resolve({ ok: true, generation: 1, record: { id: 1, state: "normal", validated: true } });
    await retrying;
    expect(d.detailState.value).toBe("success");
    expect(d.detail.value?.id).toBe(1);
  });

  it("not_found 与 stale_cursor 仍是记录不可用态，不是传输错误", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush();
    rt.getDiagnostic.mockResolvedValue({ ok: false, errorCode: "not_found" });
    await d.selectRecord(1);
    expect(d.detailState.value).toBe("unavailable");
    rt.getDiagnostic.mockResolvedValue({ ok: false, generation: 1, errorCode: "stale_cursor" });
    await d.selectRecord(1);
    expect(d.detailState.value).toBe("unavailable");
    expect(d.detailUnavailable.value).toBe(true);
  });

  it("已有正文时刷新不清空选择，状态保持 success 而不是 loading", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush(); await d.selectRecord(1);
    const gate = deferred<unknown>();
    rt.getDiagnostic.mockReturnValueOnce(gate.promise);
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 2 }), matched: [{ id: 1 }], removedIds: [] });
    emit(2); await flush();
    expect(d.detailState.value).toBe("success");
    gate.resolve({ ok: true, generation: 1, version: 2, record: { id: 1, state: "normal" } });
    await flush();
    expect(d.detailState.value).toBe("success");
  });

  it("返回列表清空详情与选择，保留分类与已提交搜索", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    const d = mount(); await flush();
    d.filter.value = "abnormal"; d.draftSearch.value = "netflix"; d.submitSearch(); await flush();
    await d.selectRecord(2);
    const before = rt.queryDiagnostics.mock.calls.length;
    d.clearDetail();
    expect(d.selectedId.value).toBeNull(); expect(d.detail.value).toBeNull(); expect(d.relatedAttempts.value).toEqual([]);
    expect(d.detailUnavailable.value).toBe(false);
    expect(d.filter.value).toBe("abnormal"); expect(d.submittedSearch.value).toBe("netflix");
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(before);
  });

  it("清空详情后迟到的详情回包不能重新打开", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush();
    const gate = deferred<unknown>();
    rt.getDiagnostic.mockReturnValue(gate.promise);
    void d.selectRecord(1);
    d.clearDetail();
    gate.resolve({ ok: true, generation: 1, record: { id: 1 }, relatedAttempts: [{ id: 2 }] });
    await flush();
    expect(d.detail.value).toBeNull(); expect(d.selectedId.value).toBeNull(); expect(d.relatedAttempts.value).toEqual([]);
  });
});

describe("清空、generation 与偏好", () => {
  it("清空失败保留列表/详情与错误，不启动定时重试", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1])); rt.clearDiagnostics.mockResolvedValue({ ok: false });
    const d = mount(); await flush(); await d.selectRecord(1); const original = d.detail.value;
    await d.clearAll(); await flush();
    expect(d.list.value.summaries.map(row => row.id)).toEqual([1]); expect(d.detail.value).toBe(original);
    expect(d.notice.value?.key).toBe("diagnosticsClearFailed");
    await vi.advanceTimersByTimeAsync(60_000); expect(rt.queryDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("清空失败仍保留原到期时间，届时淘汰而不反复重试清空", async () => {
    rt.queryDiagnostics.mockResolvedValueOnce(page([1], 1, { nextExpiryAt: Date.now() + 1000 }));
    rt.clearDiagnostics.mockResolvedValue({ ok: false });
    const d = mount(); await flush(); await d.selectRecord(1); await d.clearAll();
    rt.queryDiagnostics.mockResolvedValue({ ...page([], 1, { version: 2, nextExpiryAt: null }), matched: [], removedIds: [1] });
    rt.getDiagnostic.mockResolvedValue({ ok: false, errorCode: "not_found" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(d.detailUnavailable.value).toBe(true); expect(d.list.value.summaries).toEqual([]);
    expect(rt.clearDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("清空成功和迟到旧详情/通知不会复活记录", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1])); rt.clearDiagnostics.mockResolvedValue({ ok: true, generation: 2, version: 3 });
    const d = mount(); await flush();
    const gate = deferred<unknown>(); rt.getDiagnostic.mockReturnValue(gate.promise); void d.selectRecord(1);
    await d.clearAll(); gate.resolve({ ok: true, generation: 1, record: { id: 1 } }); emit(2); await flush();
    expect(d.detail.value).toBeNull(); expect(d.selectedId.value).toBe("1"); expect(d.detailUnavailable.value).toBe(true);
    expect(d.list.value.summaries).toEqual([]);
  });

  it("外页 clear 的 generation 使详情不可用，不自动选择新记录", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1])); const d = mount(); await flush(); await d.selectRecord(1);
    rt.queryDiagnostics.mockResolvedValue(page([], 2, { version: 2 })); emit(2, "clear", 2, []); await flush();
    expect(d.detailUnavailable.value).toBe(true); expect(d.selectedId.value).toBe("1"); expect(d.list.value.summaries).toEqual([]);
  });

  it("历史延迟启动时，首次状态水合（null -> N）不误判已选抽屉详情过期", async () => {
    const statusGate = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(statusGate.promise);
    rt.getDiagnostic.mockResolvedValue({ ok: true, generation: 1, version: 5, record: { id: 3, state: "normal", validated: true } });
    const d = useDiagnostics({ autoStartHistory: false });
    hooks.mounted.forEach((fn) => fn());
    await d.selectRecord(3, 1);
    expect(d.detailState.value).toBe("success");
    statusGate.resolve(page([], 1, { version: 5 }));
    await flush();
    expect(d.list.value.generation).toBe(1);
    expect(d.detailUnavailable.value).toBe(false);
    expect(d.detailState.value).toBe("success");
    expect(d.detail.value?.id).toBe(3);
    hooks.unmount.forEach((fn) => fn());
  });

  it("历史延迟启动时，抽屉授权的旧 generation 仍在新世代水合时标记不可用", async () => {
    const statusGate = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(statusGate.promise);
    rt.getDiagnostic.mockResolvedValue({ ok: true, generation: 0, version: 1, record: { id: 3, state: "normal", validated: true } });
    const d = useDiagnostics({ autoStartHistory: false });
    hooks.mounted.forEach((fn) => fn());
    await d.selectRecord(3, 0);
    statusGate.resolve(page([], 1, { version: 2 }));
    await flush();
    expect(d.detailUnavailable.value).toBe(true);
    expect(d.detailState.value).toBe("unavailable");
    expect(d.detail.value).toBeNull();
    hooks.unmount.forEach((fn) => fn());
  });

  it("采集保存错误保留直到再次成功，查询错误由手动刷新恢复", async () => {
    rt.queryDiagnostics.mockResolvedValueOnce({ ok: false }).mockResolvedValue(page([1]));
    const d = mount(); await flush(); expect(d.notice.value?.key).toBe("diagnosticsQueryFailed");
    d.refreshNow(); await flush(); expect(d.notice.value).toBeNull();
    rt.setDiagnosticsCapture.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, persisted: true, enabled: false });
    await d.setCapture(false);
    // 保存失败不回写开关：显示值仍是原值，错误如实保留
    expect(d.enabled.value).toBe(true);
    d.refreshNow(); await flush();
    expect(d.notice.value?.key).toBe("diagnosticsPreferenceSaveFailed");
    await d.setCapture(false); expect(d.notice.value).toBeNull(); expect(d.enabled.value).toBe(false);
  });
});

describe("提交搜索与阅读范围刷新", () => {
  it("草稿输入与无事件空闲不触发查询；提交后才切换搜索", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([1]));
    const d = mount(); await flush();
    d.draftSearch.value = "  model-new  "; await flush();
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(rt.queryDiagnostics.mock.lastCall?.[0].search).toBe("");
    d.submitSearch(); await flush();
    expect(d.submittedSearch.value).toBe("model-new");
    expect(rt.queryDiagnostics.mock.lastCall?.[0].search).toBe("model-new");
  });

  it("刷新重取两页并一次替换，失配或淘汰的已加载行消失", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => 200 - i);
    const cursor = { generation: 1, version: 1, beforeAt: 100, beforeId: 101, filter: "all", search: "", limit: 100 };
    rt.queryDiagnostics.mockResolvedValueOnce(page(ids.slice(0, 100), 1, { total: 200, nextCursor: cursor }))
      .mockResolvedValueOnce(page(ids.slice(100), 1, { total: 200 }));
    const d = mount(); await flush();
    await d.loadMore();
    expect(d.list.value.summaries).toHaveLength(200);
    const kept = ids.filter(id => id !== 199 && id !== 99);
    const gate = deferred<unknown>();
    rt.queryDiagnostics.mockResolvedValueOnce(page(kept.slice(0, 100), 1, {
      version: 2, total: 198, nextCursor: { ...cursor, version: 2 },
    }))
      .mockReturnValueOnce(gate.promise);
    d.refreshNow(); await flush();
    expect(d.list.value.summaries).toHaveLength(200);
    gate.resolve(page(kept.slice(100), 1, { version: 2, total: 198 })); await flush();
    expect(d.list.value.summaries.map(row => row.id)).toEqual(kept);
    expect(d.list.value.total).toBe(198);
    expect(d.list.value.cursor).toBeNull();
  });

  it.each(["loadMore", "refresh"])("%s 收到 stale_cursor 自动清游标并重新读取首页", async (action) => {
    const cursor = { generation: 1, version: 1, beforeAt: 100, beforeId: 101, filter: "all", search: "", limit: 100 };
    rt.queryDiagnostics.mockResolvedValueOnce(page([2, 1], 1, { total: 3, nextCursor: cursor }));
    const d = mount(); await flush();
    const gate = deferred<unknown>();
    rt.queryDiagnostics.mockResolvedValueOnce({ ok: false, errorCode: "stale_cursor" }).mockReturnValueOnce(gate.promise);
    if (action === "loadMore") void d.loadMore(); else d.refreshNow();
    await flush();
    expect(d.list.value.cursor, "失效游标必须立即丢弃").toBeNull();
    expect(d.list.value.summaries).toEqual([]);
    expect(rt.queryDiagnostics.mock.lastCall?.[0]).not.toHaveProperty("cursor");
    gate.resolve(page([3, 2], 1, { version: 2 })); await flush();
    expect(d.list.value.summaries.map(row => row.id)).toEqual([3, 2]);
    expect(d.list.value.version).toBe(2); expect(d.notice.value).toBeNull();
  });

  it("首页恢复再次失败时停止，不重复使用旧游标", async () => {
    const cursor = { generation: 1, version: 1, beforeAt: 100, beforeId: 101, filter: "all", search: "", limit: 100 };
    rt.queryDiagnostics.mockResolvedValueOnce(page([1], 1, { total: 2, nextCursor: cursor }))
      .mockResolvedValue({ ok: false, errorCode: "stale_cursor" });
    const d = mount(); await flush(); await d.loadMore();
    expect(d.list.value.cursor).toBeNull();
    expect(rt.queryDiagnostics).toHaveBeenCalledTimes(3);
    expect(d.notice.value?.key).toBe("diagnosticsQueryFailed");
  });

  it("刷新与加载更多分别标记进行中，失败也在结束后清空", async () => {
    const cursor = { generation: 1, version: 1, beforeAt: 100, beforeId: 101, filter: "all", search: "", limit: 100 };
    rt.queryDiagnostics.mockResolvedValueOnce(page([2, 1], 1, { total: 3, nextCursor: cursor }));
    const d = mount(); await flush();
    const more = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(more.promise);
    const loadingMore = d.loadMore(); await flush();
    expect(d.loadingKind.value).toBe("loadMore");
    more.resolve(page([4, 3], 1)); await loadingMore;
    expect(d.loadingKind.value).toBeNull();
    const refreshing = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(refreshing.promise);
    const refreshingNow = d.refreshNow(); await flush();
    expect(d.loadingKind.value).toBe("refresh");
    refreshing.resolve({ ok: false, errorCode: "unavailable" }); await refreshingNow;
    expect(d.loadingKind.value).toBeNull();
    expect(d.notice.value?.key).toBe("diagnosticsQueryFailed");
  });

  it("新一轮搜索作废此前第二页的迟到回包", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => 200 - i);
    const cursor = { generation: 1, version: 1, beforeAt: 100, beforeId: 101, filter: "all", search: "", limit: 100 };
    rt.queryDiagnostics.mockResolvedValueOnce(page(ids, 1, { total: 200, nextCursor: cursor }));
    const d = mount(); await flush();
    const gate = deferred<unknown>();
    rt.queryDiagnostics.mockReturnValueOnce(gate.promise);
    const loading = d.loadMore(); await flush();
    rt.queryDiagnostics.mockResolvedValue(page([9], 1, { version: 2 }));
    d.draftSearch.value = "new-query"; d.submitSearch(); await flush();
    gate.resolve(page([8], 1)); await loading;
    expect(d.list.value.summaries.map(row => row.id)).toEqual([9]);
    expect(d.submittedSearch.value).toBe("new-query");
  });
});

describe("冻结下载", () => {
  const bundle = { exportMode: "shareable", schemaVersion: 2, exportedAt: "2026-10-20T00:00:00Z", generation: 1, version: 1,
    scope: { filter: "all", hasSearch: false, count: 2 }, records: [
      { id: 2, status: "pending", note: "🌐" }, { id: 1, status: "normal" },
    ] };
  const text = JSON.stringify(bundle), split = text.indexOf("🌐") + 1;
  const first = { ok: true, ...bundle, records: undefined, snapshotId: "frozen", totalChars: text.length,
    offset: 0, chunk: text.slice(0, split), nextCursor: "next" };
  const last = { ...first, offset: split, chunk: text.slice(split), nextCursor: null };

  it("导出跟随当前分类与已提交搜索；最终校验前无下载", async () => {
    const scoped = { exportMode: "shareable", schemaVersion: 2, exportedAt: "2026-10-20T00:00:00Z", generation: 1, version: 1,
      scope: { filter: "abnormal", hasSearch: true, count: 1 }, records: [{ id: 2, status: "abnormal" }] };
    const scopedText = JSON.stringify(scoped);
    const scopedFirst = { ok: true, ...scoped, records: undefined, snapshotId: "scoped", totalChars: scopedText.length,
      offset: 0, chunk: scopedText.slice(0, 10), nextCursor: "next" };
    const scopedLast = { ...scopedFirst, offset: 10, chunk: scopedText.slice(10), nextCursor: null };
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    const gate = deferred<unknown>();
    rt.exportDiagnostics.mockResolvedValueOnce(scopedFirst).mockReturnValueOnce(gate.promise);
    const d = mount(); await flush();
    d.filter.value = "abnormal"; d.draftSearch.value = "netflix"; d.submitSearch(); await flush();
    rt.queryDiagnostics.mockResolvedValue(page([2], 1, {
      counts: { all: 2, normal: 1, abnormal: 1, pending: 0 },
      matchingCounts: { all: 1, normal: 0, abnormal: 1, pending: 0 },
    }));
    d.refreshNow(); await flush();
    const exporting = d.exportScope(); await flush();
    expect(rt.exportDiagnostics.mock.calls[0]?.[0]).toMatchObject({ filter: "abnormal", search: "netflix" });
    expect(downloadJson).not.toHaveBeenCalled();
    gate.resolve(scopedLast); await exporting;
    expect(downloadJson).toHaveBeenCalledTimes(1);
    expect(vi.mocked(downloadJson).mock.lastCall?.[1]).toBe(scopedText);
    expect(d.exporting.value).toBe(false);
    expect(d.notice.value).toEqual({ kind: "info", key: "diagnosticsExportComplete" });
  });

  it("基础档显式导出全部范围，不受当前分类与搜索影响", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    const d = mount(); await flush();
    d.filter.value = "normal"; d.draftSearch.value = "no-match"; d.submitSearch(); await flush();
    await d.exportScope({ filter: "all", search: "" });
    expect(rt.exportDiagnostics.mock.calls[0]?.[0]).toMatchObject({ filter: "all", search: "" });
    expect(downloadJson).toHaveBeenCalledTimes(1);
  });

  it("当前分类与搜索无匹配时不开始导出，也不提示成功", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([], 1, {
      counts: { all: 2, normal: 2, abnormal: 0, pending: 0 },
      matchingCounts: { all: 0, normal: 0, abnormal: 0, pending: 0 },
    }));
    const d = mount(); await flush();
    d.draftSearch.value = "no-match"; d.submitSearch(); await flush();
    await d.exportScope();
    expect(rt.exportDiagnostics).not.toHaveBeenCalled();
    expect(downloadJson).not.toHaveBeenCalled();
    expect(d.notice.value).toBeNull();
  });

  for (const errorCode of ["export_expired", "unavailable"]) it(`断块 ${errorCode} 保留历史且不下载部分文件`, async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce({ ok: false, errorCode });
    const d = mount(); await flush(); await d.exportScope();
    expect(downloadJson).not.toHaveBeenCalled();
    expect(d.list.value.summaries.map(row => row.id)).toEqual([2, 1]);
    expect(d.notice.value?.key).toBe(errorCode === "export_expired" ? "diagnosticsExportExpired" : "diagnosticsExportFailed");
  });

  it("Safari 交接成功后显示已交给保存面板，不冒充已写盘", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    vi.mocked(downloadJson).mockResolvedValueOnce("handed_off");
    const d = mount(); await flush(); await d.exportScope();
    expect(downloadJson).toHaveBeenCalledTimes(1);
    expect(vi.mocked(downloadJson).mock.lastCall?.[1]).toBe(text);
    expect(d.notice.value).toEqual({ kind: "info", key: "diagnosticsExportHandedOff" });
    expect(d.exporting.value).toBe(false);
  });

  for (const settle of ["成功", "失败"] as const) it(`交接 Promise 未决时卸载，之后交接${settle}都不得写 notice`, async () => {
    const gate = deferred<"handed_off">();
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    vi.mocked(downloadJson).mockReturnValueOnce(gate.promise);
    const d = mount(); await flush();
    const exporting = d.exportScope(); await flush();
    expect(downloadJson).toHaveBeenCalledTimes(1);
    expect(d.exporting.value).toBe(true);
    expect(d.notice.value).toBeNull();
    // 卸载发生在本片交接仍在飞的时候：宿主的保存面板与视觉提示都已脱离页面。
    hooks.unmount.forEach((fn) => fn());
    if (settle === "成功") gate.resolve("handed_off");
    else gate.reject(new ExportError("handoff", "宿主未响应"));
    await exporting;
    expect(d.notice.value).toBeNull();
    expect(d.exporting.value).toBe(false);
  });

  it("只有 Safari 构建声明导出交给宿主保存面板", async () => {
    expect(useDiagnostics().nativeSavePanel).toBe(false);
    vi.stubEnv("BROWSER", "safari");
    vi.resetModules();
    // 构建常量在模块加载时求值，界面文案的显示条件只能重新加载模块来覆盖。
    const { useDiagnostics: safariDiagnostics } = await import("./useDiagnostics");
    expect(safariDiagnostics().nativeSavePanel).toBe(true);
    vi.unstubAllEnvs();
  });

  it("宿主交接失败时显示错误与原因，并把正文按普通下载保底", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    vi.mocked(downloadJson).mockRejectedValueOnce(new ExportError("handoff", "宿主未响应"));
    const d = mount(); await flush(); await d.exportScope();
    expect(d.notice.value).toEqual({ kind: "error", key: "diagnosticsExportHandoffFailed", detail: "宿主未响应" });
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(vi.mocked(downloadBlob).mock.lastCall?.[1]).toBe(text);
    expect(d.exporting.value).toBe(false);
  });

  const handoffNotices: Array<[HandoffReason, string]> = [
    ["unavailable", "diagnosticsExportHandoffUnavailable"],
    ["app_group", "diagnosticsExportHandoffNoAppGroup"],
    ["host", "diagnosticsExportHostMissing"],
    ["too_large", "diagnosticsExportHandoffTooLarge"],
    ["timeout", "diagnosticsExportHandoffTimeout"],
  ];
  for (const [reason, key] of handoffNotices) it(`交接失败按原因 ${reason} 给出可操作提示`, async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    vi.mocked(downloadJson).mockRejectedValueOnce(new ExportError("handoff", "细节", reason));
    const d = mount(); await flush(); await d.exportScope();
    expect(d.notice.value).toEqual({ kind: "error", key, detail: "细节" });
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(d.exporting.value).toBe(false);
  });

  it("收集阶段失败不触发保底下载", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([2, 1]));
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockResolvedValueOnce({ ok: false, errorCode: "unavailable" });
    const d = mount(); await flush(); await d.exportScope();
    expect(d.notice.value).toEqual({ kind: "error", key: "diagnosticsExportFailed" });
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("空库不开始导出；卸载后的迟到末块不下载", async () => {
    rt.queryDiagnostics.mockResolvedValue(page([]));
    const d = mount(); await flush(); await d.exportScope();
    expect(rt.exportDiagnostics).not.toHaveBeenCalled();
    rt.queryDiagnostics.mockResolvedValue(page([1])); d.refreshNow(); await flush();
    const gate = deferred<unknown>();
    rt.exportDiagnostics.mockResolvedValueOnce(first).mockReturnValueOnce(gate.promise);
    const exporting = d.exportScope(); await flush(); hooks.unmount.forEach(fn => fn());
    gate.resolve(last); await exporting;
    expect(downloadJson).not.toHaveBeenCalled();
  });
});
