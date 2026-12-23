import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref, type ShallowRef } from "vue";
import {
  clearDiagnostics, exportDiagnostics, getDiagnostic, onDiagnosticsChanged, queryDiagnostics, setDiagnosticsCapture,
  type DiagnosticsFilter,
} from "@/lib/runtime";
import type { DiagnosticExportMode } from "../../../../extension/src/diagnosticsTypes";
import { collectSnapshot, downloadBlob, downloadJson, ExportError, exportFilename, type HandoffReason } from "./exportAll";
import {
  applyQueryOutcome, applySummaryOutcome, initialListState, PAGE_SIZE, resetPaging, scopeCount, type ListState, type QueryResult,
} from "./paging";
import type { DiagnosticRecord } from "./reasons";

export type NoticeKind = "error" | "info";
/** 详情四态：loading 只在请求未完成且尚无内容时出现；error 是传输失败（可重读）；unavailable 是记录已删或过期 */
export type DetailState = "idle" | "loading" | "success" | "unavailable" | "error";
export interface ExportScope { filter: DiagnosticsFilter; search: string }
export interface Notice { kind: NoticeKind; key: string; /** 宿主或传输给出的原始失败原因，界面作为 p1 显示 */ detail?: string }
/** 宿主交接失败的分类 → 界面文案键；文案都带"已改为普通下载"，因此这里只负责说清为什么。 */
const HANDOFF_NOTICE: Record<HandoffReason, string> = {
  unavailable: "diagnosticsExportHandoffUnavailable",
  app_group: "diagnosticsExportHandoffNoAppGroup",
  host: "diagnosticsExportHostMissing",
  too_large: "diagnosticsExportHandoffTooLarge",
  timeout: "diagnosticsExportHandoffTimeout",
  rejected: "diagnosticsExportHandoffFailed",
};

export interface DiagnosticsController {
  filter: Ref<DiagnosticsFilter>;
  draftSearch: Ref<string>;
  submittedSearch: Ref<string>;
  list: ShallowRef<ListState>;
  selectedId: Ref<string | null>;
  detail: ShallowRef<DiagnosticRecord | null>;
  /** 详情附带的同批其他尝试（includeBatch），按时间倒序；空数组表示无同批记录 */
  relatedAttempts: ShallowRef<DiagnosticRecord[]>;
  detailUnavailable: Ref<boolean>;
  /** 详情视图状态；只有请求未完成且尚无正文时才是 loading，传输失败为 error，记录已删/过期才 unavailable */
  detailState: Ref<DetailState>;
  hasUpdates: Ref<boolean>;
  enabled: Ref<boolean>;
  preferenceKnown: Ref<boolean>;
  storageError: Ref<string | null>;
  notice: Ref<Notice | null>;
  exporting: Ref<boolean>;
  /** 列表查询进行中；只用于首次读取与重读的空态，不当成“无记录” */
  loading: Ref<boolean>;
  /** 哪个列表动作在跑：刷新与加载更多各自显示忙碌态；空闲为 null */
  loadingKind: Ref<"refresh" | "loadMore" | null>;
  historyStarted: Ref<boolean>;
  /** Safari 构建：导出交给宿主保存面板，界面据此说明"确认后才写盘"；其他构建为 false */
  nativeSavePanel: boolean;
  /** 抽屉定位可带授权时的 generation；普通选择沿用当前列表代际。 */
  selectRecord(id: string | number, generation?: number): Promise<void>;
  /** 重读当前选中详情：只在已选中时动作，失败后恢复 loading→success/error */
  retryDetail(): Promise<void>;
  clearDetail(): void;
  loadMore(): Promise<void>;
  refreshNow(): Promise<void>;
  startHistory(): void;
  submitSearch(): void;
  setCapture(value: boolean): Promise<void>;
  /** 导出指定范围到下载；缺省跟随当前分类与已提交搜索、默认 shareable 模式，范围无匹配时不请求 */
  exportScope(scope?: ExportScope, mode?: DiagnosticExportMode): Promise<void>;
  clearAll(): Promise<void>;
}

export function useDiagnostics(options: { autoStartHistory?: boolean } = {}): DiagnosticsController {
  const filter = ref<DiagnosticsFilter>("all");
  const draftSearch = ref("");
  const submittedSearch = ref("");
  const list = shallowRef<ListState>(initialListState());
  const selectedId = ref<string | null>(null);
  const detail = shallowRef<DiagnosticRecord | null>(null);
  const relatedAttempts = shallowRef<DiagnosticRecord[]>([]);
  const detailUnavailable = ref(false);
  const detailFailed = ref(false);
  const detailState = computed<DetailState>(() => {
    if (selectedId.value === null) return "idle";
    if (detail.value) return "success";
    if (detailUnavailable.value) return "unavailable";
    return detailFailed.value ? "error" : "loading";
  });
  const hasUpdates = ref(false);
  const enabled = ref(false);
  const preferenceKnown = ref(true);
  const storageError = ref<string | null>(null);
  const notice = ref<Notice | null>(null);
  const exporting = ref(false);
  const loading = ref(false);
  const loadingKind = ref<"refresh" | "loadMore" | null>(null);
  const historyStarted = ref(options.autoStartHistory !== false);
  // 构建常量只在模块加载时求值；视图层不读 import.meta，SFC 单测以经典脚本求值编译结果。
  const nativeSavePanel = import.meta.env.BROWSER === "safari";

  let epoch = 0, clearEpoch = 0, detailEpoch = 0;
  let busy = false, alive = false, pendingSync = false, pendingDetail = false;
  let detailGeneration: number | null = null;
  let reconcileAll = false;
  const changedLoadedIds = new Set<number>();
  let notifiedVersion = -1;
  let timer: number | undefined;
  let nextExpiryAt: number | null = null;
  let unsubscribe = () => {};
  const exportClientId = crypto.randomUUID();
  const visible = (): boolean => alive && !document.hidden;
  const setNotice = (kind: NoticeKind, key: string, detail?: string): void => {
    notice.value = detail ? { kind, key, detail } : { kind, key };
  };
  const current = (mine: number, clearing: number): boolean => visible() && mine === epoch && clearing === clearEpoch;

  /* ===== 详情 ===== */
  function unavailable(): void {
    detailEpoch++; detail.value = null; relatedAttempts.value = []; detailFailed.value = false;
    detailUnavailable.value = selectedId.value !== null;
    detailGeneration = null;
  }
  /** 返回列表：清空详情与选择，分类与已提交搜索原样保留，列表不重取 */
  function clearDetail(): void {
    detailEpoch++; selectedId.value = null; detail.value = null; relatedAttempts.value = [];
    detailUnavailable.value = false; detailFailed.value = false; detailGeneration = null;
  }
  async function selectRecord(id: string | number, requestedGeneration?: number): Promise<void> {
    if (!visible()) return;
    if (selectedId.value !== String(id)) { detail.value = null; relatedAttempts.value = []; detailUnavailable.value = false; }
    selectedId.value = String(id);
    detailFailed.value = false;
    const mine = ++detailEpoch;
    const generation = typeof requestedGeneration === "number" && Number.isSafeInteger(requestedGeneration)
      ? requestedGeneration : list.value.generation;
    detailGeneration = generation;
    const numeric = Number(id);
    const result = await getDiagnostic(Number.isSafeInteger(numeric) ? numeric : id, generation, true);
    if (!visible() || mine !== detailEpoch) return;
    if (!result?.ok || result.generation !== generation) {
      const stale = result.generation !== undefined && result.generation !== generation;
      if (result.errorCode === "not_found" || result.errorCode === "stale_cursor" || stale) unavailable();
      else detailFailed.value = true;
      return;
    }
    if (typeof result.version === "number" && result.version < list.value.version) { queueSync(true); return; }
    detail.value = result.record as DiagnosticRecord;
    relatedAttempts.value = Array.isArray(result.relatedAttempts) ? result.relatedAttempts as DiagnosticRecord[] : [];
    detailUnavailable.value = false;
  }
  /** 重读详情：沿用当前选择，重新走 loading/error/success；清空或返回后不再触发 */
  async function retryDetail(): Promise<void> {
    const id = selectedId.value;
    if (id === null) return;
    await selectRecord(id, detailGeneration ?? undefined);
  }

  /* ===== 单次保留期与提交事件 ===== */
  function armExpiry(): void {
    clearTimeout(timer);
    if (visible() && nextExpiryAt !== null) timer = window.setTimeout(() => queueSync(true), Math.max(0, nextExpiryAt - Date.now()));
  }
  function acceptStatus(result: QueryResult): void {
    enabled.value = Boolean(result.enabled);
    preferenceKnown.value = result.preferenceKnown !== false;
    storageError.value = result.storageError?.reason ?? null;
    nextExpiryAt = typeof result.nextExpiryAt === "number" ? result.nextExpiryAt : null;
    armExpiry();
  }
  function queueSync(withDetail: boolean, changedIds?: number[]): void {
    if (!visible()) return;
    pendingSync = true; pendingDetail ||= withDetail;
    if (changedIds) { for (const id of changedIds) changedLoadedIds.add(id); } else reconcileAll = true;
    void Promise.resolve().then(drainChanges);
  }
  async function drainChanges(): Promise<void> {
    if (!visible() || busy || !pendingSync) return;
    pendingSync = false;
    let readDetail = pendingDetail; pendingDetail = false;
    const all = reconcileAll, changedIds = new Set(changedLoadedIds);
    reconcileAll = false; changedLoadedIds.clear();
    const mine = epoch, clearing = clearEpoch;
    busy = true;
    try {
      let result = await queryDiagnostics({ view: "status", filter: filter.value, search: submittedSearch.value }) as QueryResult;
      if (!current(mine, clearing)) return;
      const statusVersion = result.version;
      const missed = typeof statusVersion === "number" && statusVersion > notifiedVersion;
      readDetail ||= missed;
      const ids = list.value.summaries.map(row => Number(row.id)).filter(id => all || missed || changedIds.has(id));
      if (result.ok && ids.length && result.generation === list.value.generation) {
        result = await queryDiagnostics({ view: "summaries", ids, filter: filter.value, search: submittedSearch.value }) as QueryResult;
        if (!current(mine, clearing)) return;
        if (result.ok && result.version !== statusVersion) queueSync(true);
      }
      if (!result.ok) { setNotice("error", "diagnosticsQueryFailed"); return; }
      const previousGeneration = list.value.generation;
      const resultGeneration = typeof result.generation === "number" ? result.generation : null;
      const generationChanged = resultGeneration !== null && (
        (previousGeneration !== null && resultGeneration !== previousGeneration)
        || (detailGeneration !== null && resultGeneration !== detailGeneration)
      );
      list.value = applySummaryOutcome(list.value, result);
      acceptStatus(result);
      if (notice.value?.key === "diagnosticsQueryFailed") notice.value = null;
      if (generationChanged && selectedId.value) unavailable();
      else if (readDetail && selectedId.value && !detailUnavailable.value) await selectRecord(selectedId.value, detailGeneration ?? undefined);
    } catch { if (current(mine, clearing)) setNotice("error", "diagnosticsQueryFailed"); }
    finally { if (mine === epoch) { busy = false; if (pendingSync) void Promise.resolve().then(drainChanges); } }
  }

  /* ===== 完整列表：仅自动启动或用户明确展开 / 搜索 / 刷新时读取 ===== */
  function startHistory(): void {
    if (historyStarted.value) return;
    historyStarted.value = true;
    void refreshNow();
  }
  function restart(): void {
    historyStarted.value = true;
    list.value = resetPaging(list.value);
    selectedId.value = null; detail.value = null; detailUnavailable.value = false; detailFailed.value = false; detailGeneration = null; detailEpoch++;
    epoch++; busy = false; loading.value = false; loadingKind.value = null;
    void refresh();
  }
  async function refresh(nextPage = false): Promise<void> {
    if (!visible() || busy) return;
    const mine = epoch, clearing = clearEpoch, cursor = nextPage ? list.value.cursor : null;
    if (nextPage && !cursor) return;
    const append = nextPage && cursor?.version === list.value.version;
    const pages = append ? 1 : Math.max(1, Math.ceil(list.value.summaries.length / PAGE_SIZE) + (nextPage ? 1 : 0));
    busy = true;
    loading.value = true;
    loadingKind.value = nextPage ? "loadMore" : "refresh";
    try {
      let result = await queryDiagnostics({ filter: filter.value, search: submittedSearch.value, limit: PAGE_SIZE,
        ...(append && cursor ? { cursor } : {}) }) as QueryResult;
      if (!current(mine, clearing)) return;
      for (let page = 1; result.ok && result.nextCursor && page < pages; page++) {
        const part = await queryDiagnostics({
          filter: filter.value, search: submittedSearch.value, limit: PAGE_SIZE, cursor: result.nextCursor,
        }) as QueryResult;
        if (!current(mine, clearing)) return;
        if (!part.ok) { result = part; break; }
        if (part.version !== result.version || part.generation !== result.generation) {
          result = { ok: false, errorCode: "stale_cursor" };
          break;
        }
        result = { ...part, records: [...(result.records ?? []), ...(part.records ?? [])] };
      }
      let outcome = applyQueryOutcome(list.value, result, append);
      if (outcome.kind === "stale") {
        list.value = outcome.state;
        result = await queryDiagnostics({ filter: filter.value, search: submittedSearch.value, limit: PAGE_SIZE }) as QueryResult;
        if (!current(mine, clearing)) return;
        outcome = applyQueryOutcome(list.value, result, false);
      }
      if (outcome.kind !== "ok") {
        if (result.storageError) {
          storageError.value = result.storageError.reason ?? "storage_unavailable";
          preferenceKnown.value = result.preferenceKnown !== false;
        }
        setNotice("error", "diagnosticsQueryFailed"); return;
      }
      list.value = outcome.state;
      hasUpdates.value = notifiedVersion > outcome.state.version;
      acceptStatus(result);
      if (notice.value?.key === "diagnosticsQueryFailed") notice.value = null;
      const detailStale = detailGeneration !== null && typeof result.generation === "number" && result.generation !== detailGeneration;
      if ((outcome.generationChanged || detailStale) && selectedId.value) unavailable();
      else if (selectedId.value && !detailUnavailable.value) await selectRecord(selectedId.value, detailGeneration ?? undefined);
    } catch { if (current(mine, clearing)) setNotice("error", "diagnosticsQueryFailed"); }
    finally {
      if (mine === epoch) {
        busy = false; loading.value = false; loadingKind.value = null;
        if (pendingSync) void Promise.resolve().then(drainChanges);
      }
    }
  }
  const loadMore = (): Promise<void> => refresh(true);
  const refreshNow = (): Promise<void> => { historyStarted.value = true; epoch++; detailEpoch++; busy = false; return refresh(); };
  function submitSearch(): void {
    historyStarted.value = true;
    const term = draftSearch.value.trim().toLowerCase();
    if (term === submittedSearch.value) refreshNow(); else submittedSearch.value = term;
  }

  /* ===== 采集与冻结导出 ===== */
  let capturePreferenceAttempt = 0;
  async function setCapture(value: boolean): Promise<void> {
    const attempt = ++capturePreferenceAttempt;
    const result = await setDiagnosticsCapture(value);
    if (!alive || attempt !== capturePreferenceAttempt) return;
    if (typeof result?.enabled === "boolean") enabled.value = result.enabled;
    if (!result?.ok || result.persisted !== true) { setNotice("error", "diagnosticsPreferenceSaveFailed"); return; }
    preferenceKnown.value = true; storageError.value = null;
    if (notice.value?.key === "diagnosticsPreferenceSaveFailed") notice.value = null;
  }
  async function exportScope(target?: ExportScope, mode: DiagnosticExportMode = "shareable"): Promise<void> {
    const scope = target ?? { filter: filter.value, search: submittedSearch.value };
    const count = scopeCount(list.value, scope.filter, scope.search);
    if (exporting.value || !alive || count === null || count === 0) return;
    exporting.value = true;
    if (notice.value?.key.startsWith("diagnosticsExport")) notice.value = null;
    const filename = exportFilename(new Date(), mode);
    let text: string | null = null;
    try {
      text = await collectSnapshot(async request => {
        if (!alive) throw new ExportError("export");
        return exportDiagnostics(request);
      }, scope, exportClientId, mode);
      if (!alive) return;
      // Safari 只承诺"已交给保存面板"；宿主写盘结果不回传，界面不得冒充已保存。
      const outcome = await downloadJson(filename, text);
      if (!alive) return;
      setNotice("info", outcome === "handed_off" ? "diagnosticsExportHandedOff" : "diagnosticsExportComplete");
    } catch (error) {
      if (!alive) return;
      if (error instanceof ExportError && error.code === "handoff") {
        // 交接失败不能吞掉这次导出：先如实说明原因，再把正文按普通下载交给浏览器保底。
        if (text !== null) downloadBlob(filename, text);
        setNotice("error", HANDOFF_NOTICE[error.reason ?? "rejected"], error.detail);
        return;
      }
      const expired = error instanceof ExportError && error.code === "expired";
      setNotice("error", expired ? "diagnosticsExportExpired" : "diagnosticsExportFailed");
    } finally { exporting.value = false; }
  }

  /* ===== 清理：成功前保留画面，迟到回包不得复活 ===== */
  async function clearAll(): Promise<void> {
    clearEpoch++; epoch++; detailEpoch++; busy = true; loading.value = false; loadingKind.value = null;
    clearTimeout(timer);
    const mine = clearEpoch;
    const result = await clearDiagnostics();
    if (!alive || mine !== clearEpoch) return;
    busy = false;
    if (!result?.ok) {
      setNotice("error", "diagnosticsClearFailed");
      armExpiry();
      if (pendingSync) void drainChanges();
      return;
    }
    unavailable();
    list.value = { ...initialListState(), generation: Number(result.generation), version: Number(result.version), total: 0,
      counts: { all: 0, normal: 0, abnormal: 0, pending: 0 }, matchingCounts: { all: 0, normal: 0, abnormal: 0, pending: 0 } };
    nextExpiryAt = null;
    hasUpdates.value = notifiedVersion > Number(result.version); notice.value = null;
    if (pendingSync) void drainChanges();
  }
  /* ===== 生命周期：先订阅再读取偏好；隐藏停止，历史按需恢复 ===== */
  function onVisibility(): void {
    epoch++; detailEpoch++; busy = false; loading.value = false; loadingKind.value = null; clearTimeout(timer);
    pendingSync = false; pendingDetail = false; reconcileAll = false; changedLoadedIds.clear();
    if (!visible()) return;
    if (historyStarted.value) void refresh();
    else queueSync(false);
  }
  function onFocus(): void {
    if (!visible()) return;
    if (historyStarted.value) void refreshNow();
    else queueSync(false);
  }
  onMounted(() => {
    alive = true;
    unsubscribe = onDiagnosticsChanged(change => {
      if (!visible() || change.version <= Math.max(list.value.version, notifiedVersion)) return;
      const gap = list.value.version >= 0 && change.version > Math.max(list.value.version, notifiedVersion) + 1;
      notifiedVersion = change.version;
      if (change.kind === "start" || gap) hasUpdates.value = true;
      queueSync(gap || change.changedIds.some(id => String(id) === selectedId.value), gap ? undefined : change.changedIds);
    });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    if (historyStarted.value) void refresh();
    else queueSync(false);
  });
  onBeforeUnmount(() => {
    alive = false; epoch++; detailEpoch++; clearTimeout(timer); unsubscribe();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", onFocus);
  });
  watch(filter, restart);
  watch(submittedSearch, restart);

  return { filter, draftSearch, submittedSearch, list, selectedId, detail, relatedAttempts, detailUnavailable, detailState, hasUpdates, enabled,
    preferenceKnown, storageError, notice, exporting, loading, loadingKind, historyStarted, nativeSavePanel, selectRecord, retryDetail, clearDetail,
    loadMore, refreshNow, startHistory, submitSearch, setCapture, exportScope, clearAll };
}
