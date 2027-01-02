/**
 * [INPUT]: Vue、设置存储事件与后台设置导入及服务操作。
 * [OUTPUT]: 提供设置页的读取、普通设置写入、服务选择与确认导入。
 * [POS]: 串行提交设置写入，同步外部变化，按导入范围核验回包丢失的更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { getCurrentInstance, onBeforeUnmount, onMounted, readonly, ref, shallowRef, type Ref } from "vue";
import { validateSettingsImportPatch, type ExportedProvider, type SettingsImportCommitResult, type SettingsImportPatch } from "../../../extension/src/settingsTransfer";
import type { ContentSettings } from "../../../extension/src/settingsTypes";
import { commitUpdate } from "../actions/apply";
import { commitSettingsImport, mutateProvider } from "../lib/runtime";
import {
  hasProviderSettings, loadSettings, onSettingsChanged, readStoredSettings, valuesFromChanges, writeSettings,
  type Provider, type SettingsPatch, type SettingsState, type StorageChanges,
} from "../lib/storage";

export type SettingsImportOutcome = SettingsImportCommitResult
  | { ok: true; verified: true }
  | { ok: false; unconfirmed: true };

// 导入合同中的对象值只有一层标量字段。存储往返可改变对象引用和键序。
function matchesImportedValue(field: string, actual: unknown, expected: unknown): boolean {
  if (typeof expected !== "object" || expected === null) return actual === expected;
  if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false;
  const entries = Object.entries(expected);
  // 后台逐站合并偏好、逐键合并 guidance。备份未包含的字段沿用本机设置。
  return (field === "sites" || field === "guidance" || Object.keys(actual).length === entries.length)
    && entries.every(([key, value]) => Object.hasOwn(actual, key) && Reflect.get(actual, key) === value);
}

export type SettingsUpdate = SettingsPatch;
/** 排队时按执行时最新设置解析的更新：整组字段用它避免覆盖排队期间的先前意图。 */
export type SettingsUpdateInput = SettingsUpdate | ((latest: SettingsState) => SettingsUpdate);
/** 读取三态：loading 显示骨架，failed 显示重读入口，只有 ready 才渲染分组内容 */
export type SettingsReadState = "loading" | "ready" | "failed";
/** 写入反馈；saving 覆盖排队期间，队列清空后报告 saved / unsaved；null 表示本次会话尚未写过 */
export type SettingsWriteState = "saving" | "saved" | "unsaved" | null;

/** 设置页与分组消费的唯一 store 合同；实现只在本文件 */
export interface SettingsStoreApi {
  settings: Readonly<Ref<SettingsState | null>>;
  providers: Readonly<Ref<Provider[]>>;
  readState: Readonly<Ref<SettingsReadState>>;
  writeState: Readonly<Ref<SettingsWriteState>>;
  /** 乐观写入共享默认；updater 在执行时读取最新设置。失败时按字段所有权回滚并保留这次更新等待重试。提交排队期间 writeState 为 saving */
  apply(input: SettingsUpdateInput): Promise<boolean>;
  selectProvider(id: string): Promise<boolean>;
  importSettings(settings: SettingsImportPatch, providers?: readonly ExportedProvider[], schemaVersion?: 1 | 2): Promise<SettingsImportOutcome>;
  /** 重放最后一次失败的更新 */
  retryPending(): Promise<boolean>;
  setSavedToastPaused(paused: boolean): void;
  reload(): Promise<void>;
  start(): void;
  stop(): void;
}

export function createSettingsStore(): SettingsStoreApi {
  // 整体替换而非深响应：settings 是扁平标量集合，浅引用 + 替换即可让下游精确更新
  const settings = shallowRef<SettingsState | null>(null);
  const providers = shallowRef<Provider[]>([]);
  const readState = ref<SettingsReadState>("loading");
  const writeState = ref<SettingsWriteState>(null);
  // 失败的那一次更新原样保留：重试即重放，用户不必回到原控件再操作一次
  const pending = shallowRef<Partial<Omit<SettingsState, "providers">> | null>(null);
  // 外部 storage 变化按字段计数：失败回滚不得覆盖提交期间到达的更新。
  const externalRevisions = new Map<string, number>();
  let stopStorage: (() => void) | undefined;
  let started = false;

  async function load(): Promise<void> {
    readState.value = "loading";
    try {
      const { providers: storedProviders, ...rest } = await loadSettings();
      settings.value = rest as SettingsState;
      providers.value = storedProviders;
      readState.value = "ready";
    } catch {
      // 读取失败保留同一错误面：不清空 providers，也不把默认值当作已读取
      settings.value = null;
      readState.value = "failed";
    }
  }

  /**
   * 乐观提交：先本地应用，写入失败则回滚 update 涉及的每个字段并保留待重试更新。
   * 串行化：连续调用按顺序提交，队列清空前保持 saving；成功逐键消除失败补丁中已确认的键，剩余键保留重试。
   */
  let chain: Promise<unknown> = Promise.resolve();
  let queuedWrites = 0;
  let stopped = false;
  const SAVED_DURATION = 2500;
  let savedRemaining = SAVED_DURATION;
  let savedDeadline = 0;
  let savedPaused = false;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  function clearSavedTimer(): void {
    if (savedTimer !== undefined) clearTimeout(savedTimer);
    savedTimer = undefined;
  }

  function scheduleSavedTimer(): void {
    if (stopped || savedPaused || writeState.value !== "saved") return;
    savedDeadline = performance.now() + savedRemaining;
    savedTimer = setTimeout(() => {
      savedTimer = undefined;
      writeState.value = null;
    }, savedRemaining);
  }

  function setSavedToastPaused(paused: boolean): void {
    if (savedPaused === paused) return;
    savedPaused = paused;
    if (!paused) {
      scheduleSavedTimer();
    } else if (savedTimer !== undefined) {
      savedRemaining = Math.max(0, savedDeadline - performance.now());
      clearSavedTimer();
    }
  }

  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(run);
    chain = next.catch(() => undefined);
    return next;
  }

  function revisionsFor(keys: string[]): Map<string, number | undefined> {
    const revisions = new Map<string, number | undefined>();
    for (const key of keys) revisions.set(key, externalRevisions.get(key));
    return revisions;
  }

  function clearPending(keys: string[]): void {
    if (!pending.value) return;
    const remaining = { ...pending.value };
    for (const key of keys) Reflect.deleteProperty(remaining, key);
    pending.value = Object.keys(remaining).length ? remaining : null;
  }

  function enqueue(input: SettingsUpdateInput, providerId?: string): Promise<boolean> {
    // 未完成读取时不提交，也不制造“正在保存”状态。
    if (stopped || readState.value !== "ready" || !settings.value) return Promise.resolve(false);
    clearSavedTimer();
    if (!queuedWrites) writeState.value = null;
    queuedWrites += 1;
    writeState.value = "saving";

    const run = async (): Promise<boolean> => {
      let resultOk: boolean | undefined;
      let supersededAll = false;
      try {
        const before = settings.value;
        if (!before) return false;
        // 按执行时最新设置解析，排队期间不会提交旧快照。
        const proposed = typeof input === "function" ? input(before) : input;
        if (hasProviderSettings(proposed)) return false;
        const patch = { ...proposed };
        if (hasProviderSettings(patch)) return false;
        const update = providerId === undefined ? patch : { ...patch, aiProviderId: providerId };
        const keys = Object.keys(update);
        const startRevisions = revisionsFor(keys);
        // 乐观显示
        settings.value = { ...before, ...update };
        const result = await commitUpdate(before, update, async () => {
          if (providerId === undefined) await writeSettings(patch);
          else {
            const selection = await mutateProvider({ kind: "select", id: providerId });
            if (!selection.ok) throw new Error(selection.errorCode);
          }
        });
        resultOk = result.ok;
        // commitUpdate 失败时返回已回滚的设置；成功时返回应用后的设置。统一用最新本地值叠加，避免覆盖期间到达的外部变化
        if (result.ok) {
          clearPending(keys);
        } else {
          const latest = settings.value ?? before;
          const revert: Record<string, unknown> = {};
          const keep: Record<string, unknown> = {};
          for (const key of keys) {
            // 本次提交期间被其他页面更新的键：外部事实优先，不回滚也不重试。
            if (externalRevisions.get(key) !== startRevisions.get(key)) continue;
            revert[key] = (result.settings as unknown as Record<string, unknown>)[key];
            keep[key] = (update as unknown as Record<string, unknown>)[key];
          }
          supersededAll = Object.keys(keep).length === 0;
          settings.value = { ...latest, ...revert } as SettingsState;
          if (Object.keys(keep).length) pending.value = { ...pending.value, ...keep };
        }
        return result.ok;
      } finally {
        queuedWrites -= 1;
        if (queuedWrites === 0 && !stopped) {
          // 失败字段全部被外部更新取代时，界面与存储已经一致，不再提示可重试。
          writeState.value = pending.value ? "unsaved" : resultOk || supersededAll ? "saved" : "unsaved";
          savedRemaining = SAVED_DURATION;
          scheduleSavedTimer();
        }
      }
    };
    return serialize(run);
  }

  async function verifyStoredImport(imported: SettingsImportPatch): Promise<SettingsImportOutcome> {
    // 非空服务 ID 仍是核对目标。读到目标服务已被删除，无法推断后台提交时是否跳过它。
    const checked = validateSettingsImportPatch(imported);
    if (!checked.ok) return { ok: false, unconfirmed: true };
    const entries = Object.entries(checked.settings).filter(([key, value]) => key !== "aiProviderId" || value !== "");
    if (!entries.length) return { ok: false, unconfirmed: true };
    const keys = entries.map(([key]) => key);
    const revisions = revisionsFor(keys);
    let stored: Record<string, unknown>;
    try {
      stored = await readStoredSettings(keys);
    } catch {
      return { ok: false, unconfirmed: true };
    }

    const observed: StorageChanges = {};
    let matches = true;
    for (const [key, expected] of entries) {
      const actual = stored[key];
      if (!Object.hasOwn(stored, key) || !matchesImportedValue(key, actual, expected)) matches = false;
      if (externalRevisions.get(key) === revisions.get(key)) {
        observed[key] = { newValue: actual };
      } else if (!matchesImportedValue(key, settings.value?.[key as keyof ContentSettings], expected)) {
        matches = false;
      }
    }
    if (settings.value && Object.keys(observed).length) {
      settings.value = { ...settings.value, ...valuesFromChanges(observed) };
    }
    if (!matches) return { ok: false, unconfirmed: true };
    clearPending(keys);
    if (!pending.value && writeState.value === "unsaved") writeState.value = null;
    return { ok: true, verified: true };
  }

  function importSettings(
    imported: SettingsImportPatch,
    importedProviders?: readonly ExportedProvider[],
    schemaVersion?: 1 | 2,
  ): Promise<SettingsImportOutcome> {
    return serialize(async () => {
      if (stopped || readState.value !== "ready" || !settings.value) return { ok: false, errorCode: "unavailable" };
      const revisions = revisionsFor(Object.keys(imported));
      const result = importedProviders !== undefined && importedProviders.length > 0
        ? await commitSettingsImport(imported, importedProviders, schemaVersion)
        : await commitSettingsImport(imported, undefined, schemaVersion);
      if (!result) return verifyStoredImport(imported);
      if (!result.ok) return result;

      // 确认框持有重试。UI 只合并已持久化且未被外部存储事件覆盖的字段。
      const keys = Object.keys(result.update);
      if (keys.length && settings.value) {
        const current = Object.fromEntries(Object.entries(result.update).filter(([key]) =>
          externalRevisions.get(key) === revisions.get(key),
        ));
        settings.value = { ...settings.value, ...current };
        clearPending(keys);
        if (!pending.value && writeState.value === "unsaved") writeState.value = null;
      }
      if ((result.addedProviders ?? 0) > 0) {
        try {
          const fresh = await readStoredSettings(["providers"]);
          if (Array.isArray(fresh.providers)) providers.value = fresh.providers as Provider[];
        } catch {
          // 后续 storage.onChanged 会补齐最新服务列表。
        }
      }
      return result;
    });
  }

  /** 重试普通写入与独立的服务选择，各自只提交自己的字段。 */
  function retryPending(): Promise<boolean> {
    const update = pending.value;
    if (!update) return Promise.resolve(false);
    const { aiProviderId, ...patch } = update;
    const writes = [];
    if (aiProviderId !== undefined) writes.push(enqueue({}, aiProviderId));
    if (Object.keys(patch).length) writes.push(enqueue(patch));
    return Promise.all(writes).then((results) => results.every(Boolean));
  }

  function start(): void {
    if (started) return;
    started = true;
    stopped = false;
    stopStorage = onSettingsChanged((changes) => {
      if (!settings.value) return;
      const patch = valuesFromChanges(changes);
      if (Object.keys(patch).length) {
        settings.value = { ...settings.value, ...patch };
        for (const key of Object.keys(patch)) externalRevisions.set(key, (externalRevisions.get(key) ?? 0) + 1);
      }
      if ("providers" in changes) {
        const next = changes.providers.newValue;
        providers.value = Array.isArray(next) ? (next as Provider[]) : [];
      }
    });
    void load();
  }

  function stop(): void {
    started = false;
    stopped = true;
    clearSavedTimer();
    savedPaused = false;
    writeState.value = null;
    stopStorage?.();
    stopStorage = undefined;
  }

  return {
    settings: settings as Readonly<Ref<SettingsState | null>>,
    providers: providers as Readonly<Ref<Provider[]>>,
    readState: readonly(readState),
    writeState: readonly(writeState),
    apply: (input) => enqueue(input),
    selectProvider: (id) => enqueue({}, id),
    importSettings,
    retryPending,
    setSavedToastPaused,
    reload: load,
    start,
    stop,
  };
}

export function useSettingsStore(): SettingsStoreApi {
  const store = createSettingsStore();
  if (getCurrentInstance()) {
    onMounted(store.start);
    onBeforeUnmount(store.stop);
  }
  return store;
}
