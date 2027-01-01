// [INPUT]: 站点与语言注册表、诊断记录、字幕预览。
// [OUTPUT]: 诊断详情行、上下文字段与状态格式化。
// [POS]: 用量详情的只读视图模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { TFunction } from "i18next";
import { getSite } from "../../../../extension/src/siteRegistry";
import { localeBcp47 } from "../../../../extension/src/localeRegistry";
import { requestPayload } from "./payload";
import { recordBadge, recordBadgeLabel, type DiagnosticRecord } from "./reasons";
import type { FailureTrace } from "../services/diagnostics";
import type { SubtitleCard } from "./subtitlePreview";

export type RowState = "ok" | "missing" | "pending" | "unparsed";

export interface SubtitleRow {
  id: string;
  state: RowState;
  card: SubtitleCard;
}

export interface RowInput {
  cards: SubtitleCard[];
  task?: string;
  state?: string;
}

/** 单行状态：未完成优先于缺译文；注音任务看自身结果，翻译任务看译文 */
export function rowState(card: SubtitleCard, task: string | undefined, state: string | undefined): RowState {
  if (state === "pending") return "pending";
  const result = task === "annotation" ? card.annotation : card.target;
  if (!result) return "missing";
  if (result.every((seg) => seg.text.trim() === "")) return "unparsed";
  return "ok";
}

export function subtitleRows(input: RowInput): SubtitleRow[] {
  return input.cards.map((card) => ({ id: card.id, card, state: rowState(card, input.task, input.state) }));
}

/** 指定定位句优先置顶，其次异常行（缺失、未解析、未完成），其余保持原顺序 */
export function orderedRows(rows: SubtitleRow[], highlightCueId?: string | null): SubtitleRow[] {
  const highlighted = highlightCueId ? rows.filter((row) => row.id === highlightCueId) : [];
  const rest = highlightCueId ? rows.filter((row) => row.id !== highlightCueId) : rows;
  const abnormal = rest.filter((row) => row.state !== "ok");
  const normal = rest.filter((row) => row.state === "ok");
  return [...highlighted, ...abnormal, ...normal];
}

export interface ContextEntry { key: string; labelKey: string; value: string }

const scalar = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");

/** 站点规范显示名：已知站点返回正式拼写，未知原样返回 */
export function formatSiteName(siteId: unknown): string {
  const raw = scalar(siteId).trim();
  if (!raw) return "";
  return getSite(raw.toLowerCase())?.name ?? raw;
}

/** 与站点名并列展示时去掉重复的 youtube:/netflix:/bilibili: 前缀 */
export function formatMediaId(mediaId: unknown, siteId?: unknown): string {
  const raw = scalar(mediaId).trim();
  if (!raw) return "";
  const site = scalar(siteId).trim().toLowerCase();
  if (site && raw.toLowerCase().startsWith(`${site}:`)) return raw.slice(site.length + 1);
  return raw;
}

/** 只输出记录里确知的字段；空值整条省略，不做推测 */
export function sourceContext(record: Record<string, unknown>): ContextEntry[] {
  const entries: ContextEntry[] = [
    { key: "siteId", labelKey: "diagnosticsSite", value: formatSiteName(record.siteId) },
    { key: "mediaId", labelKey: "diagnosticsVideo", value: formatMediaId(record.mediaId, record.siteId) },
    {
      key: "languages",
      labelKey: "diagnosticsLanguages",
      value: [scalar(record.sourceLanguage), scalar(record.targetLanguage)].filter(Boolean).join(" → "),
    },
    {
      key: "providerName",
      labelKey: "diagnosticsProvider",
      value: scalar(record.providerName) || scalar(record.providerId),
    },
    { key: "model", labelKey: "diagnosticsModel", value: scalar(record.model) },
    { key: "range", labelKey: "diagnosticsSubtitleRange", value: rangeText(record.subtitleRange) },
  ];
  return entries.filter((entry) => entry.value !== "");
}

function rangeText(value: unknown): string {
  const range = value as { firstIndex?: unknown; lastIndex?: unknown; startMs?: unknown; endMs?: unknown } | null | undefined;
  if (!range || typeof range.firstIndex !== "number" || typeof range.lastIndex !== "number") return "";
  const time = typeof range.startMs === "number" && typeof range.endMs === "number"
    ? ` · ${Math.round(range.startMs / 1000)}s–${Math.round(range.endMs / 1000)}s` : "";
  return `#${range.firstIndex}–#${range.lastIndex}${time}`;
}

export interface ContextLine { key: number; source: string; translation: string }

/** 请求里确实带上的上文：source 必须是非空字符串；不做语言猜测或补齐 */
export function knownContext(record: Record<string, unknown>): ContextLine[] {
  const payload = requestPayload(record as { request?: { body?: string } | null });
  const entries: unknown = payload?.contextBefore;
  if (!Array.isArray(entries)) return [];
  const lines: ContextLine[] = [];
  entries.forEach((entry, index) => {
    if (!entry || typeof entry !== "object") return;
    const { source, translation } = entry as { source?: unknown; translation?: unknown };
    if (typeof source !== "string" || source === "") return;
    lines.push({ key: index, source, translation: typeof translation === "string" ? translation : "" });
  });
  return lines;
}

export interface AttemptInfo { attempt: number | null; split: boolean; at: number | null }

/** 同批尝试的展示信息：尝试序号缺失时给 null，由调用方标注“首次/未知” */
export function attemptInfo(record: Record<string, unknown>): AttemptInfo {
  const attempt = typeof record.attempt === "number" && Number.isFinite(record.attempt) ? record.attempt : null;
  return { attempt, split: record.split === true, at: typeof record.at === "number" ? record.at : null };
}

/** 同批尝试的按钮文案：请求编号 + 尝试序号，模板只调用本函数，不在插值里再嵌套 {{p1}}。 */
export function relatedAttemptLabel(record: Record<string, unknown>, t: TFunction): string {
  const id = t("diagnosticsRequestNumber", { p1: String(record.id ?? "") });
  return `${id} · ${attemptText(record, t)}`;
}
export function attemptText(record: Record<string, unknown>, t: TFunction): string {
  const current = attemptInfo(record);
  const base = current.attempt === null
    ? t("diagnosticsAttemptFirst")
    : t("diagnosticsAttemptNumber", { p1: String(current.attempt) });
  return current.split ? t("diagnosticsAttemptSplit", { p1: base }) : base;
}

const TASK_LABELS: Record<string, string> = {
  translation: "diagnosticsTaskTranslation",
  annotation: "diagnosticsTaskAnnotation",
  connectivity: "diagnosticsTaskConnectivity",
};

/** 处理类型文案：列表与详情共用一张表；未知任务返回空串，由调用方整段省略 */
export function taskText(record: Record<string, unknown>, t: TFunction): string {
  const key = TASK_LABELS[String(record.task ?? "")];
  return key ? t(key) : "";
}

/** 服务显示名：优先显示名，缺失回落 id，两者都没有才给破折号 */
export function providerText(record: Record<string, unknown>): string {
  return String(record.providerName || record.providerId || "–");
}

/**
 * 列表行按钮的可访问名：结果、服务、处理类型/模型与编号全部进名称。
 * 只用可见摘要的同一批字段，同结果不同服务的行不会得到同一个名字。
 */
export function recordAccessibleName(record: DiagnosticRecord, t: TFunction): string {
  const parts = [
    recordBadgeLabel(recordBadge(record), t),
    providerText(record),
    [taskText(record, t), String(record.model ?? ""), String(record.mediaId ?? "")].filter(Boolean).join(" · "),
    `#${String(record.id)}`,
  ].filter(Boolean);
  return `${t("diagnosticsOpenRecord")}: ${parts.join(" · ")}`;
}

/**
 * 同批全部尝试（含当前记录）：按 attempt 递增，序号缺失排最后；同一序号按开始时间与编号稳定排序。
 * 失败记录照原样保留，后续成功不会覆盖前次失败。
 */
export function attemptRows(
  record: Record<string, unknown>, related: ReadonlyArray<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const rank = (row: Record<string, unknown>): number => attemptInfo(row).attempt ?? Number.POSITIVE_INFINITY;
  return [record, ...related].sort((left, right) =>
    rank(left) - rank(right)
    || (attemptInfo(left).at ?? 0) - (attemptInfo(right).at ?? 0)
    || String(left.id ?? "").localeCompare(String(right.id ?? "")),
  );
}
export interface ProviderCallRow {
  index: number;
  kind: string;
  outcome: string;
  status: number | null;
  itemCount: number | null;
  durationMs: number | null;
  usageStatus: "pending" | "missing" | "reported" | "unknown";
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

function recordObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function providerCallRows(record: Record<string, unknown>): ProviderCallRow[] {
  const response = recordObject(record.response);
  const block = response ? recordObject(response.block) : null;
  const attempts = Array.isArray(block?.upstreamAttempts) ? block.upstreamAttempts : [];
  return attempts.flatMap((candidate, index) => {
    const attempt = recordObject(candidate);
    if (!attempt || attempt.dispatched !== true) return [];
    const usage = recordObject(attempt.usage);
    const usageStatus = usage?.status === "pending" || usage?.status === "missing" || usage?.status === "reported"
      ? usage.status : "unknown";
    const dispatchedAt = nonNegativeInteger(attempt.dispatchedAt);
    const finishedAt = nonNegativeInteger(attempt.finishedAt);
    return [{
      index: index + 1,
      kind: typeof attempt.kind === "string" ? attempt.kind : "unknown",
      outcome: typeof attempt.outcome === "string" ? attempt.outcome : "unknown",
      status: nonNegativeInteger(attempt.status),
      itemCount: nonNegativeInteger(attempt.itemCount),
      durationMs: dispatchedAt !== null && finishedAt !== null && finishedAt >= dispatchedAt ? finishedAt - dispatchedAt : null,
      usageStatus,
      inputTokens: usageStatus === "reported" ? nonNegativeInteger(usage?.inputTokens) : null,
      outputTokens: usageStatus === "reported" ? nonNegativeInteger(usage?.outputTokens) : null,
      totalTokens: usageStatus === "reported" ? nonNegativeInteger(usage?.totalTokens) : null,
    }];
  });
}

/** 报文区复制当前视图文本：写入器由调用方注入，失败如实返回 false */
export async function copyCurrent(text: string, write: (text: string) => Promise<unknown>): Promise<boolean> {
  if (!text) return false;
  try {
    await write(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 记录时间跟随界面语言：列表只要 24 小时制时分秒，详情在非当天时再带日期。
 * 未知语言回落英文，不用浏览器语言；无效时间给破折号而不是编造。
 */
export function formatRecordTime(
  at: unknown, language: string, withDate: boolean, now: number = Date.now(),
): string {
  const value = Number(at);
  if (!Number.isFinite(value) || Math.abs(value) > 8.64e15) return "–";
  const moment = new Date(value), current = new Date(now);
  const sameDay = moment.getFullYear() === current.getFullYear()
    && moment.getMonth() === current.getMonth()
    && moment.getDate() === current.getDate();
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  };
  if (withDate && !sameDay) Object.assign(options, { year: "numeric", month: "short", day: "numeric" });
  return new Intl.DateTimeFormat(localeBcp47(language), options).format(moment);
}

function traceStrings(value: unknown, limit: number): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, limit)
    : [];
}

/** 诊断记录里的可解释失败形状：只有状态、正文、事件或字段真正存在时才生成日志，不把原因键重复成日志。 */
export function recordFailureTrace(record: DiagnosticRecord): FailureTrace | undefined {
  const failure: Record<string, unknown> = record.failure && typeof record.failure === "object"
    ? record.failure as Record<string, unknown> : {};
  const errorCode = typeof failure.errorCode === "string" ? failure.errorCode
    : typeof record.errorCode === "string" ? record.errorCode : "";
  const status = typeof record.httpStatus === "number" ? record.httpStatus
    : typeof failure.status === "number" ? failure.status : undefined;
  const detail = typeof failure.detail === "string" ? failure.detail.trim() : "";
  const detailTotal = typeof failure.detailTotal === "number" ? failure.detailTotal : undefined;
  const text = typeof failure.text === "string" ? failure.text.trim() : "";
  const textLength = typeof failure.textLength === "number" ? failure.textLength : undefined;
  const events = traceStrings(failure.events, 8);
  const jsonKeys = traceStrings(failure.jsonKeys, 12);
  const contentType = typeof failure.contentType === "string" ? failure.contentType : "";
  const message = typeof failure.message === "string" ? failure.message.trim() : "";
  const providerErrorCode = typeof failure.providerErrorCode === "string" ? failure.providerErrorCode.trim() : "";
  const providerErrorType = typeof failure.providerErrorType === "string" ? failure.providerErrorType.trim() : "";
  if (status === undefined && detail === "" && events.length === 0 && jsonKeys.length === 0
    && contentType === "" && message === "" && providerErrorCode === "" && providerErrorType === "") return undefined;
  return {
    errorCode,
    ...(status !== undefined ? { status } : {}),
    ...(detail !== "" ? { detail } : {}),
    ...(detailTotal !== undefined ? { detailTotal } : {}),
    ...(text !== "" ? { text } : {}),
    ...(textLength !== undefined ? { textLength } : {}),
    ...(contentType !== "" ? { contentType } : {}),
    ...(typeof failure.stream === "boolean" ? { stream: failure.stream } : {}),
    ...(typeof failure.fallback === "boolean" ? { fallback: failure.fallback } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(jsonKeys.length > 0 ? { jsonKeys } : {}),
    ...(message !== "" ? { message } : {}),
    ...(providerErrorCode !== "" ? { providerErrorCode } : {}),
    ...(providerErrorType !== "" ? { providerErrorType } : {}),
  };
}
