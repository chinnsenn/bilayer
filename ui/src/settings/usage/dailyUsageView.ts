import type { DailyUsageRow } from "../../../../extension/src/diagnosticsTypes";
import { localeBcp47 } from "../../../../extension/src/localeRegistry";

const MAX_COUNT = Number.MAX_SAFE_INTEGER;
export interface DailyUsageCounters {
  upstreamCalls: number;
  translatedCues: number;
  cacheHits: number;
  reportedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputReportedCalls: number;
  outputReportedCalls: number;
  totalReportedCalls: number;
}
const ZERO: DailyUsageCounters = {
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
export interface DailyUsageGroup extends DailyUsageCounters {
  key: string;
  providerId: string;
  providerName: string | null;
  model: string;
}
export interface DailyUsageView {
  totals: DailyUsageCounters;
  groups: DailyUsageGroup[];
}

function add(left: number, right: unknown): number {
  const amount = typeof right === "number" && Number.isSafeInteger(right) && right >= 0 ? right : 0;
  return left >= MAX_COUNT - amount ? MAX_COUNT : left + amount;
}
function addRow(target: DailyUsageCounters, row: DailyUsageRow): void {
  for (const key of Object.keys(ZERO) as Array<keyof DailyUsageCounters>) target[key] = add(target[key], row[key]);
}

export function aggregateDailyUsage(rows: readonly DailyUsageRow[]): DailyUsageView {
  const totals = { ...ZERO };
  const groups = new Map<string, DailyUsageGroup>();
  for (const row of rows) {
    addRow(totals, row);
    const key = JSON.stringify([row.providerId, row.model]);
    let group = groups.get(key);
    if (!group) {
      group = { key, providerId: row.providerId, providerName: row.providerName, model: row.model, ...ZERO };
      groups.set(key, group);
    } else if (!group.providerName && row.providerName) {
      group.providerName = row.providerName;
    }
    addRow(group, row);
  }
  return {
    totals,
    groups: [...groups.values()].sort((left, right) =>
      (left.providerName ?? left.providerId).localeCompare(right.providerName ?? right.providerId)
      || left.model.localeCompare(right.model)),
  };
}

export function formatUsageCount(value: number, language: string): string {
  const safeValue = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  return safeValue.toLocaleString(localeBcp47(language));
}

export function formatTokenValue(value: number, reports: number, calls: number, language: string): string {
  if (reports <= 0) return "–";
  const formatted = formatUsageCount(value, language);
  return reports < calls ? `${formatted} (${formatUsageCount(reports, language)}/${formatUsageCount(calls, language)})` : formatted;
}
