
import { normalizeAsrCues } from "./subtitleParser";
import { isCredentialFreeHttpsUrl } from "../urlSafety";
import type { Cue, Track } from "../runtimeTypes";
import type { ReadDiagnostic } from "./siteAdapter";

/** 后台与页面桥共用的轨道键形状；语言段是未归一的原始 lan（含 ai- 前缀）。 */
export const TRACK_KEY_PATTERN = /^bilibili:[\w.-]{1,80}:[\w-]{1,32}:[\w.-]{1,65}$/;
export const READ_DIAGNOSTIC_STAGES: Readonly<Record<string, true>> = Object.freeze({
  context: true, pagelist: true, player: true, tracks: true, subtitle: true, background: true
});
/**
 * 读取失败原因的文案键。键与原因一一对应，不做「未知原因→通用文案」的回退：
 * 未登记的原因会被归一器整条丢弃，调用方据此知道没有可展示的具体文案。
 */
export const BILIBILI_READ_NOTICE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  bridge_unavailable: "bilibiliUnreadBridgeUnavailable",
  native_unobserved: "bilibiliUnreadNativeUnobserved",
  identity_mismatch: "bilibiliUnreadIdentityMismatch",
  login_required: "bilibiliUnreadLoginRequired"
});

/** 读取原因白名单：新增 reason 必须同时登记在后台 sender_context 与 content 的归一器。 */
export const READ_DIAGNOSTIC_REASONS: Readonly<Record<string, true>> = Object.freeze({
  route_mismatch: true, page_changed: true, request_failed: true, http_error: true, response_unreadable: true,
  api_rejected: true, page_unavailable: true, identity_mismatch: true, login_required: true,
  list_unreadable: true, login_state_unreadable: true, tracks_unrecognized: true, track_unavailable: true,
  subtitle_url_untrusted: true, subtitle_too_large: true, no_cues: true, none: true, available: true,
  bridge_unavailable: true, native_unobserved: true
});
/** 页面桥失败原因同样进入 player 阶段的受限 reason。 */
export const PAGE_FAILURE_REASONS: Readonly<Record<string, true>> = Object.freeze({
  http_error: true, response_unreadable: true, request_failed: true, page_changed: true,
  native_unobserved: true, bridge_unavailable: true
});

/** 轨道不可用的受限查找证据：只保留计数与最多 8 条已校验轨道键。 */
export interface TrackLookupDiagnostic {
  source: "native-wbi";
  requestedTrackKey?: string;
  availableTrackCount: number;
  availableTrackKeys: string[];
}

/** 页面桥清洗后的单条字幕轨道；URL 与文本都已按白名单截断。 */
export interface SanitizedSubtitleTrack {
  id?: number;
  id_str?: string;
  lan: string;
  lan_doc: string;
  type?: number | string;
  ai_type?: number | string;
  ai_status?: number;
  is_lock?: boolean;
  subtitle_url: string;
}

/** 页面桥清洗后的播放器快照；subtitles 为 null 表示轨道列表不可读。 */
export interface SanitizedPlayer {
  bvid: string;
  aid: number | null;
  cid: number | null;
  needLogin: boolean | null;
  subtitles: SanitizedSubtitleTrack[] | null;
  reportedTrackCount: number | null;
  trackListComplete: boolean;
}

/** 页面读取的失败结果：reason 只来自受限集合。 */
export interface PagePlayerFailure {
  ok: false;
  reason: string;
  status: number | null;
}

/** 页面读取的成功结果：apiCode 非 0 时没有 player。 */
export interface PagePlayerSuccess {
  ok: true;
  status: number | null;
  apiCode: number | null;
  player?: SanitizedPlayer | null;
}

export type PagePlayerResult = PagePlayerFailure | PagePlayerSuccess;


/** 外部消息一律先按对象收窄；数组与 null 都不算载荷。 */
export function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

export function safeText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.slice(0, maxLength).replace(/[\u0000-\u001f\u007f]/g, "") : "";
}

/** 只接受真正的安全整数；字符串数字不参与播放器身份。 */
export function safeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export function safeHttpStatus(value: unknown): number | null {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

export function safeScalar(value: unknown): number | string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^[\w.-]{1,32}$/.test(value)) return value;
  return null;
}

export function normalizeTrackId(value: unknown): string {
  if (typeof value === "string") return /^[\w.-]{1,80}$/.test(value) ? value : "";
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : "";
}

/** 只允许 https、无凭证、无端口的 aisubtitle 专用主机。 */
export function safeSubtitleUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 8192) return "";
  try {
    const url = new URL(value, "https://aisubtitle.hdslb.com/");
    return isCredentialFreeHttpsUrl(url) && url.hostname === "aisubtitle.hdslb.com" ? url.href : "";
  } catch { return ""; }
}

/** 轨道键的第三段是未归一的原始 lan；解码失败视为不可识别。 */
export function rawLanguageFromKey(key: string): string {
  if (!TRACK_KEY_PATTERN.test(key)) return "";
  const segment = key.split(":")[2] ?? "";
  try { return decodeURIComponent(segment); } catch { return ""; }
}

/** origin 由原始 lan 判定：ai- 前缀是平台自动生成，其余是上传/人工轨。 */
export function originForLanguage(rawLanguage: string): "human" | "asr" {
  return /^ai[-_]/i.test(rawLanguage) ? "asr" : "human";
}

/**
 * 公开投影：只保留键、语言、名称、类型与 origin/format，绝不携带 URL、id 或站点私有字段。
 * 旧后台回包只给出 key/label/language/type，origin 由键内原始 lan 复原。
 */
export function normalizePublicTrack(rawTrack: unknown): Track | null {
  const track = asObject(rawTrack);
  if (!track || typeof track.key !== "string" || typeof track.label !== "string" ||
      typeof track.language !== "string" || !TRACK_KEY_PATTERN.test(track.key)) return null;
  return {
    key: track.key,
    label: track.label,
    language: track.language,
    type: "native",
    origin: originForLanguage(rawLanguageFromKey(track.key)),
    format: "text"
  };
}

/** 语言族：宿主用 zh / zh-CN / zh-Hans 混写同一语言，比较时只取主语言段。 */
function languageFamily(language: string): string {
  return language.toLowerCase().split("-")[0] ?? "";
}

/**
 * R8：先取 asr 轨的语言族，其次唯一 human 轨，再退第一条 human 轨；
 * 同族内 human 优先于 asr。不评估人工字幕质量，顺序即宿主清单顺序。
 */
export function recommendTrackKey(tracks: readonly Track[]): string {
  const readable = tracks.filter((track) => track.format === "text");
  const asr = readable.find((track) => track.origin === "asr");
  const humans = readable.filter((track) => track.origin === "human");
  const anchor = asr ?? humans[0];
  if (!anchor) return "";
  const family = languageFamily(anchor.language);
  const sameFamily = readable.filter((track) => languageFamily(track.language) === family);
  return (sameFamily.find((track) => track.origin === "human") ?? sameFamily[0])?.key ?? "";
}

/** 页面桥回包收窄：字段逐个校验，越界或缺失一律按不可读处理。 */
export function sanitizePagePlayerResult(value: Record<string, unknown>): PagePlayerResult {
  const status = safeHttpStatus(value.status);
  if (value.ok !== true) {
    const reason = typeof value.reason === "string" && PAGE_FAILURE_REASONS[value.reason]
      ? value.reason : "response_unreadable";
    return { ok: false, reason, status };
  }
  const apiCode = safeInteger(value.apiCode);
  if (apiCode !== 0) return { ok: true, status, apiCode };
  const source = asObject(value.player);
  if (!source) return { ok: true, status, apiCode, player: null };
  const subtitles = Array.isArray(source.subtitles) ? source.subtitles.slice(0, 128).flatMap((rawTrack) => {
    const track = asObject(rawTrack);
    if (!track) return [];
    const id = normalizeTrackId(track.id_str) || normalizeTrackId(track.id);
    const language = safeText(track.lan, 32);
    const subtitleUrl = safeSubtitleUrl(track.subtitle_url);
    if (!id || !/^[\w-]{1,32}$/.test(language) || !subtitleUrl) return [];
    const sanitized: SanitizedSubtitleTrack = {
      lan: language,
      lan_doc: safeText(track.lan_doc, 160),
      subtitle_url: subtitleUrl
    };
    if (typeof track.id === "number" && Number.isSafeInteger(track.id) && track.id > 0) sanitized.id = track.id;
    if (typeof track.id_str === "string" && /^[\w.-]{1,80}$/.test(track.id_str)) sanitized.id_str = track.id_str;
    const type = safeScalar(track.type);
    if (type !== null) sanitized.type = type;
    const aiType = safeScalar(track.ai_type);
    if (aiType !== null) sanitized.ai_type = aiType;
    const aiStatus = safeInteger(track.ai_status);
    if (aiStatus !== null) sanitized.ai_status = aiStatus;
    if (typeof track.is_lock === "boolean") sanitized.is_lock = track.is_lock;
    return [sanitized];
  }) : null;
  const aid = safeInteger(source.aid);
  const sourceCid = safeInteger(source.cid);
  const reportedTrackCount = safeInteger(source.reportedTrackCount);
  return {
    ok: true,
    status,
    apiCode,
    player: {
      bvid: safeText(source.bvid, 32),
      aid: aid !== null && aid > 0 ? aid : null,
      cid: sourceCid !== null && sourceCid > 0 ? sourceCid : null,
      needLogin: typeof source.needLogin === "boolean" ? source.needLogin : null,
      subtitles,
      reportedTrackCount: reportedTrackCount !== null && reportedTrackCount >= 0 ? reportedTrackCount : null,
      trackListComplete: source.trackListComplete === true
    }
  };
}

/** 后台与页面桥的读取诊断白名单；未知阶段/原因一律丢弃，不伪造通用原因。 */
export function normalizeReadDiagnostic(value: unknown): ReadDiagnostic | null {
  const diagnostic = asObject(value);
  if (!diagnostic || typeof diagnostic.stage !== "string" || !READ_DIAGNOSTIC_STAGES[diagnostic.stage] ||
      typeof diagnostic.reason !== "string" || !READ_DIAGNOSTIC_REASONS[diagnostic.reason]) return null;
  const status = Number(diagnostic.httpStatus);
  const trackLookup = diagnostic.stage === "tracks" && diagnostic.reason === "track_unavailable"
    ? normalizeTrackLookup(diagnostic.trackLookup) : null;
  const noticeKey = BILIBILI_READ_NOTICE_KEYS[diagnostic.reason];
  return {
    stage: diagnostic.stage,
    reason: diagnostic.reason,
    ...(noticeKey ? { noticeKey } : {}),
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { httpStatus: status } : {}),
    ...(trackLookup ? { trackLookup } : {})
  };
}

function normalizeTrackLookup(value: unknown): TrackLookupDiagnostic | null {
  const lookup = asObject(value);
  if (!lookup || lookup.source !== "native-wbi") return null;
  const availableTrackCount = Number(lookup.availableTrackCount);
  if (!Number.isInteger(availableTrackCount) || availableTrackCount < 0 || availableTrackCount > 128 ||
      !Array.isArray(lookup.availableTrackKeys)) return null;
  const availableTrackKeys = lookup.availableTrackKeys.slice(0, 8)
    .filter((key): key is string => typeof key === "string" && TRACK_KEY_PATTERN.test(key));
  const requestedTrackKey = typeof lookup.requestedTrackKey === "string" && TRACK_KEY_PATTERN.test(lookup.requestedTrackKey)
    ? lookup.requestedTrackKey : "";
  return {
    source: "native-wbi",
    ...(requestedTrackKey ? { requestedTrackKey } : {}),
    availableTrackCount,
    availableTrackKeys
  };
}

/** 原生字幕 JSON 的 body 可能是顶层或 data 内；秒制时间戳统一转为整数毫秒。 */
export function parseBilibiliCues(text: string): Cue[] {
  let payload: Record<string, unknown> | null;
  try { payload = asObject(JSON.parse(String(text ?? ""))); } catch { return []; }
  const data = asObject(payload?.data);
  const body = Array.isArray(payload?.body) ? payload.body
    : Array.isArray(data?.body) ? data.body : [];
  return body.flatMap((rawCue) => {
    const cue = asObject(rawCue);
    const from = finiteNonNegative(cue?.from);
    const to = finiteNonNegative(cue?.to);
    const text = typeof cue?.content === "string" ? cue.content.trim() : "";
    if (from == null || to == null || to <= from || !text) return [];
    return [{ startMs: Math.round(from * 1000), endMs: Math.round(to * 1000), text }];
  });
}

/**
 * ASR 轨做句组整理；人工轨按起点稳定排序，保留原始 cue 边界和同起点顺序。
 */
export function normalizeCuesForTrack(cues: Cue[], track?: { origin?: string } | null): Cue[] {
  if (track?.origin === "asr") return normalizeAsrCues(cues);
  if (cues.some((cue, index) => index > 0 && cue.startMs < cues[index - 1]!.startMs)) {
    cues.sort((left, right) => left.startMs - right.startMs);
  }
  return cues;
}

/** 解析 0 cue 时只区分「正文不可读」与「正文可读但没有 cue」。 */
export function readDiagnosticForCues(text: string, status: number | null): ReadDiagnostic {
  let payload: Record<string, unknown> | null = null;
  let readable = true;
  try { payload = asObject(JSON.parse(String(text ?? ""))); } catch { readable = false; }
  const body = Array.isArray(payload?.body) ? payload?.body : asObject(payload?.data)?.body;
  const reason = !readable ? "response_unreadable" : Array.isArray(body) ? "no_cues" : "response_unreadable";
  const httpStatus = safeHttpStatus(status);
  return { stage: "subtitle", reason, ...(httpStatus ? { httpStatus } : {}) };
}

function finiteNonNegative(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
