import { openBackgroundDb } from "./background_db";
import type { DailyUsageRow } from "../diagnosticsTypes";

const STORE = "dailyUsage";
const MAX_COUNT = Number.MAX_SAFE_INTEGER;
const TOKEN_FIELDS = ["inputTokens", "outputTokens", "totalTokens"] as const;
const REPORTED_FIELDS: Record<TokenField, "inputReportedCalls" | "outputReportedCalls" | "totalReportedCalls"> = {
  inputTokens: "inputReportedCalls", outputTokens: "outputReportedCalls", totalTokens: "totalReportedCalls",
};

type TokenField = typeof TOKEN_FIELDS[number];
type UsageInput = { inputTokens?: number; outputTokens?: number; totalTokens?: number };
export interface DailyUsageInput {
  providerId: string;
  providerName: string | null;
  model: string;
  at: number;
}
export interface DailyUsageRecorder {
  recordDispatch(input: DailyUsageInput): Promise<void>;
  recordUsage(input: DailyUsageInput & { usage: UsageInput }): Promise<void>;
  recordTranslatedCues(input: DailyUsageInput & { count: number }): Promise<void>;
  recordCacheHits(input: DailyUsageInput & { count: number }): Promise<void>;
}

interface BucketIdentity extends DailyUsageInput { day: string }
interface MutableUsageRow extends DailyUsageRow {}

let clearedBefore = -Infinity;
let pendingClear: Promise<void> | null = null;

const transactionDone = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("storage_idb_transaction"));
});

function localDay(timestamp: number): string | null {
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  const year = date.getFullYear();
  if (!Number.isFinite(date.getTime()) || year < 0 || year > 9999) return null;
  return `${String(year).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function retentionStart(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new RangeError("invalid_daily_usage_date");
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - 6);
  const day = localDay(date.getTime());
  if (!day) throw new RangeError("invalid_daily_usage_date");
  return day;
}

function bucketIdentity(input: DailyUsageInput): BucketIdentity | null {
  if (!input || typeof input.providerId !== "string" || typeof input.model !== "string") return null;
  const day = localDay(input.at);
  if (!day) return null;
  return {
    day,
    providerId: input.providerId,
    providerName: typeof input.providerName === "string" ? input.providerName : null,
    model: input.model,
    at: input.at
  };
}

function count(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function addSaturated(current: unknown, amount: number): number {
  const normalized = count(current);
  return normalized >= MAX_COUNT - amount ? MAX_COUNT : normalized + amount;
}

function projectRow(value: unknown, identity?: BucketIdentity): DailyUsageRow | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<DailyUsageRow>;
  const day = identity?.day ?? raw.day;
  const providerId = identity?.providerId ?? raw.providerId;
  const model = identity?.model ?? raw.model;
  if (typeof day !== "string" || typeof providerId !== "string" || typeof model !== "string") return null;
  return {
    day,
    providerId,
    providerName: identity ? identity.providerName : typeof raw.providerName === "string" ? raw.providerName : null,
    model,
    upstreamCalls: count(raw.upstreamCalls),
    translatedCues: count(raw.translatedCues),
    cacheHits: count(raw.cacheHits),
    reportedCalls: count(raw.reportedCalls),
    inputTokens: count(raw.inputTokens),
    outputTokens: count(raw.outputTokens),
    totalTokens: count(raw.totalTokens),
    inputReportedCalls: count(raw.inputReportedCalls),
    outputReportedCalls: count(raw.outputReportedCalls),
    totalReportedCalls: count(raw.totalReportedCalls),
  };
}

function pruneExpired(store: IDBObjectStore, cutoffDay: string, complete: () => void): void {
  const cursorRequest = store.index("byDay").openCursor(IDBKeyRange.upperBound(cutoffDay, true));
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result;
    if (!cursor) { complete(); return; }
    cursor.delete();
    cursor.continue();
  };
}

async function updateBucket(input: DailyUsageInput, update: (row: MutableUsageRow) => void): Promise<void> {
  const identity = bucketIdentity(input);
  if (!identity) return;
  // 清除失败时保留旧计数；成功后拒绝清除前请求迟到的 token / 译句。
  while (pendingClear) await pendingClear.catch(() => {});
  if (identity.at < clearedBefore) return;
  const cutoffDay = retentionStart(Date.now());
  const db = await openBackgroundDb();
  const tx = db.transaction([STORE], "readwrite");
  const complete = transactionDone(tx);
  const store = tx.objectStore(STORE);
  pruneExpired(store, cutoffDay, () => {
    if (identity.day < cutoffDay) return;
    const request = store.get([identity.day, identity.providerId, identity.model]);
    request.onsuccess = () => {
      const row = projectRow(request.result, identity) ?? {
        day: identity.day,
        providerId: identity.providerId,
        providerName: identity.providerName,
        model: identity.model,
        upstreamCalls: 0,
        translatedCues: 0,
        cacheHits: 0,
        reportedCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        inputReportedCalls: 0,
        outputReportedCalls: 0,
        totalReportedCalls: 0,
      };
      update(row);
      store.put(row);
    };
  });
  await complete;
}

function validToken(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}

export function recordDispatch(input: DailyUsageInput): Promise<void> {
  return updateBucket(input, (row) => { row.upstreamCalls = addSaturated(row.upstreamCalls, 1); });
}

export function recordUsage(input: DailyUsageInput & { usage: UsageInput }): Promise<void> {
  if (!input?.usage || typeof input.usage !== "object") return Promise.resolve();
  const values = {} as Partial<Record<TokenField, number>>;
  for (const field of TOKEN_FIELDS) {
    const value = validToken(Object.prototype.hasOwnProperty.call(input.usage, field) ? input.usage[field] : undefined);
    if (value !== undefined) values[field] = value;
  }
  if (TOKEN_FIELDS.every((field) => values[field] === undefined)) return Promise.resolve();
  return updateBucket(input, (row) => {
    row.reportedCalls = addSaturated(row.reportedCalls, 1);
    for (const field of TOKEN_FIELDS) {
      const value = values[field];
      if (value !== undefined) {
        row[field] = addSaturated(row[field], value);
        const reportedField = REPORTED_FIELDS[field];
        row[reportedField] = addSaturated(row[reportedField], 1);
      }
    }
  });
}

export function recordTranslatedCues(input: DailyUsageInput & { count: number }): Promise<void> {
  const amount = validToken(input?.count);
  if (amount === undefined || amount === 0) return Promise.resolve();
  return updateBucket(input, (row) => { row.translatedCues = addSaturated(row.translatedCues, amount); });
}

export function recordCacheHits(input: DailyUsageInput & { count: number }): Promise<void> {
  const amount = validToken(input?.count);
  if (amount === undefined || amount === 0) return Promise.resolve();
  return updateBucket(input, (row) => { row.cacheHits = addSaturated(row.cacheHits, amount); });
}

function compareText(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

export async function queryDailyUsage(now = Date.now()): Promise<DailyUsageRow[]> {
  const cutoffDay = retentionStart(now);
  const db = await openBackgroundDb();
  const tx = db.transaction([STORE], "readwrite");
  const complete = transactionDone(tx);
  const store = tx.objectStore(STORE);
  let rows: DailyUsageRow[] = [];
  pruneExpired(store, cutoffDay, () => {
    const request = store.getAll();
    request.onsuccess = () => {
      rows = (request.result as unknown[]).map((value) => projectRow(value)).filter((value): value is DailyUsageRow => value !== null);
    };
  });
  await complete;
  return rows.sort((left, right) => compareText(right.day, left.day) || compareText(left.providerId, right.providerId) || compareText(left.model, right.model));
}

export function clearDailyUsage(now = Date.now()): Promise<void> {
  if (pendingClear) return pendingClear;
  pendingClear = openBackgroundDb().then(async (db) => {
    const tx = db.transaction([STORE], "readwrite");
    const complete = transactionDone(tx);
    tx.objectStore(STORE).clear();
    await complete;
    clearedBefore = now;
  }).finally(() => { pendingClear = null; });
  return pendingClear;
}
