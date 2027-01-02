/**
 * [INPUT]: 共享服务健康契约、错误码分类与时钟。
 * [OUTPUT]: 后台唯一的 AI 服务健康注册表、门禁判断与错误归类函数。
 * [POS]: 后台运行时健康状态单一真相；不落盘、不起定时探测请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  ProviderHealthEntry,
  ProviderHealthFailureClassification,
  ProviderHealthSnapshot,
} from "../providerHealth";

export type ProviderHealthGateResult =
  | { allowed: true }
  | {
    allowed: false;
    classification: ProviderHealthFailureClassification;
    reason: string;
    retryAt: number | null;
    batchId: string | null;
  };

export interface ProviderHealthFailureInput {
  classification: ProviderHealthFailureClassification;
  reason: string;
  retryAt?: number | null;
  batchId?: string | null;
}

export interface ProviderHealthStore {
  snapshot(): ProviderHealthSnapshot;
  entryOf(providerId: string, fingerprint?: string): ProviderHealthEntry | null;
  gate(providerId: string, fingerprint: string, now?: number): ProviderHealthGateResult;
  recordSuccess(providerId: string, fingerprint: string): boolean;
  recordFailure(providerId: string, fingerprint: string, input: ProviderHealthFailureInput): boolean;
  reset(providerId: string): boolean;
  /** 用户明确重试：没有记录也推进修订并通知，播放页据此解除只有自己知道的失败。 */
  retry(providerId: string): void;
  prune(validIds: ReadonlySet<string>): boolean;
  onChange(listener: (snapshot: ProviderHealthSnapshot) => void): () => void;
}

const USER_ACTION_ERROR_CODES: ReadonlySet<string> = new Set([
  "auth",
  "quota",
  "configuration",
  "model_not_found",
  "permission_denied",
  "endpoint_invalid",
  "headers_unsupported",
  "provider_configuration_invalid",
  "credential_missing",
  "model_invalid",
  "provider_missing",
  "style_invalid",
]);

/** 将服务端或配置错误码归类为服务级健康迁移；瞬态或上下文取消返回 null。 */
export function classifyHealthFailure(errorCode: string, retryAt?: number | null): ProviderHealthFailureInput | null {
  if (errorCode === "rate_limit") {
    return { classification: "rate_limit", reason: "rate_limit", retryAt: retryAt ?? null };
  }
  if (USER_ACTION_ERROR_CODES.has(errorCode)) {
    return { classification: "user_action", reason: errorCode };
  }
  return null;
}

/**
 * 术语与注音这类附加请求的正文和传输方式都与主翻译不同，400 一类的 configuration 只说明这一次请求不被接受。
 * 密钥、额度、限流和模型不存在对整个服务都成立，照常上报。
 */
export function classifyOptionalHealthFailure(errorCode: string, retryAt?: number | null): ProviderHealthFailureInput | null {
  return errorCode === "configuration" ? null : classifyHealthFailure(errorCode, retryAt);
}

function cloneEntry(entry: ProviderHealthEntry): ProviderHealthEntry {
  return { ...entry };
}

export function createProviderHealthStore({
  clock = () => Date.now(),
  bootId = crypto.randomUUID(),
}: {
  clock?: () => number;
  bootId?: string;
} = {}): ProviderHealthStore {
  const entries = new Map<string, ProviderHealthEntry>();
  const listeners = new Set<(snapshot: ProviderHealthSnapshot) => void>();
  let revision = 0;

  function buildSnapshot(): ProviderHealthSnapshot {
    const out: Record<string, ProviderHealthEntry> = {};
    for (const [id, entry] of entries) out[id] = cloneEntry(entry);
    return { bootId, revision, entries: out };
  }

  function emit(): void {
    const snap = buildSnapshot();
    for (const listener of listeners) listener(snap);
  }

  function entryOf(providerId: string, fingerprint?: string): ProviderHealthEntry | null {
    const entry = entries.get(providerId);
    if (!entry) return null;
    if (fingerprint !== undefined && entry.fingerprint !== fingerprint) return null;
    return cloneEntry(entry);
  }

  function gate(providerId: string, fingerprint: string, now = clock()): ProviderHealthGateResult {
    const entry = entries.get(providerId);
    if (!entry || entry.fingerprint !== fingerprint) return { allowed: true };
    if (entry.status === "blocked") {
      return {
        allowed: false,
        classification: "user_action",
        reason: entry.reason ?? "configuration",
        retryAt: null,
        batchId: entry.batchId,
      };
    }
    if (entry.status === "rate_limited" && entry.retryAt !== null && entry.retryAt > now) {
      return {
        allowed: false,
        classification: "rate_limit",
        reason: entry.reason ?? "rate_limit",
        retryAt: entry.retryAt,
        batchId: entry.batchId,
      };
    }
    return { allowed: true };
  }

  function recordSuccess(providerId: string, fingerprint: string): boolean {
    if (!providerId || !fingerprint) return false;
    const prev = entries.get(providerId);
    if (prev && prev.fingerprint === fingerprint && prev.status === "healthy" && prev.reason === null && prev.retryAt === null && prev.batchId === null) {
      return false;
    }
    revision++;
    entries.set(providerId, {
      providerId,
      fingerprint,
      status: "healthy",
      reason: null,
      retryAt: null,
      batchId: null,
      updatedAt: clock(),
      revision,
    });
    emit();
    return true;
  }

  function recordFailure(providerId: string, fingerprint: string, input: ProviderHealthFailureInput): boolean {
    if (!providerId || !fingerprint) return false;
    const nextStatus = input.classification === "rate_limit" ? "rate_limited" : "blocked";
    const nextRetryAt = nextStatus === "rate_limited" ? (input.retryAt ?? null) : null;
    const nextBatchId = input.batchId ?? null;
    const prev = entries.get(providerId);
    if (
      prev &&
      prev.fingerprint === fingerprint &&
      prev.status === nextStatus &&
      prev.reason === input.reason &&
      prev.retryAt === nextRetryAt &&
      prev.batchId === nextBatchId
    ) {
      return false;
    }
    revision++;
    entries.set(providerId, {
      providerId,
      fingerprint,
      status: nextStatus,
      reason: input.reason,
      retryAt: nextRetryAt,
      batchId: nextBatchId,
      updatedAt: clock(),
      revision,
    });
    emit();
    return true;
  }

  function reset(providerId: string): boolean {
    if (!entries.delete(providerId)) return false;
    revision++;
    emit();
    return true;
  }

  function retry(providerId: string): void {
    entries.delete(providerId);
    revision++;
    emit();
  }

  function prune(validIds: ReadonlySet<string>): boolean {
    let changed = false;
    for (const id of [...entries.keys()]) {
      if (!validIds.has(id)) {
        entries.delete(id);
        changed = true;
      }
    }
    if (!changed) return false;
    revision++;
    emit();
    return true;
  }

  function onChange(listener: (snapshot: ProviderHealthSnapshot) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  return { snapshot: buildSnapshot, entryOf, gate, recordSuccess, recordFailure, reset, retry, prune, onChange };
}
