
import { normalizeAsrCues, parseSubtitle, stripSrtMetadata } from "./subtitleParser";
import { CueEndIndex } from "./subtitleTimelineIndex";
import { TARGET_LANGUAGE_CODES } from "../settingsDefaults";
import type { Cue, Track } from "../runtimeTypes";
import type { SubtitleResponse } from "./siteAdapter";

const MAX_TRACKS = 128;
const MAX_TRANSLATION_LANGUAGES = 256;
const MAX_JSON3_EVENTS = 20_000;

/** 只派生共享目标语言表内的机器翻译轨，避免把页面提供的任意语言变成公共轨道。 */
const YOUTUBE_NATIVE_TRANSLATION_LANGUAGES: ReadonlySet<string> = new Set(TARGET_LANGUAGE_CODES);

/** 主世界字幕轨道的单条候选；所有字段来自页面，读取时逐个校验。 */
export interface YouTubeCaptionTrackPayload {
  languageCode?: unknown;
  name?: unknown;
  vssId?: unknown;
  kind?: unknown;
  isTranslatable?: unknown;
}

/** native cue 身份：languageCode 必填，其余字段只参与精确匹配。 */
export interface YouTubeTrackIdentity {
  languageCode: string;
  vssId: string;
  kind: string;
  translationLanguageCode: string;
  name: string;
}

/** 轨道私有记录：公共 Track 不再携带站点字段，身份与下载细节只留在此处。 */
export interface YouTubeTrackRecord {
  key: string;
  identity: YouTubeTrackIdentity;
  baseKey: string;
  asr: boolean;
  translatable: boolean;
  track: Track;
}

export interface YouTubeTrackList {
  tracks: Track[];
  /** 原始 captionTracks 下标 → 基础轨 key；被过滤的候选为 null。 */
  indexKeys: Array<string | null>;
  records: Map<string, YouTubeTrackRecord>;
  /** 按 ASR 路径整理的 key（含其站内翻译变体）。 */
  asrKeys: Set<string>;
}

export interface YouTubeTrackListInput {
  videoId: string;
  translationTarget: string;
}

/** JSON3 事件解析结果：endMs 可为 null，交给 append 或后续事件推断。 */
interface YouTubeJson3Event {
  index: number;
  startMs: number;
  durationMs: number | null;
  text: string;
  windowId: string;
  append: boolean;
  inferredEnd?: number;
}

/** 时间线内部 cue：保留 sourceText/windowId 供 append 合并，交付前裁剪。 */
interface YouTubeJson3Cue {
  startMs: number;
  endMs: number | null;
  text: string;
  sourceText: string;
  removed?: true;
}

interface YouTubeJson3Window {
  events: YouTubeJson3Event[];
  sorted: boolean;
  needsEnd: boolean;
  active?: YouTubeJson3Cue[];
}

interface YouTubeTranslationLanguage {
  languageCode: string;
  languageName: string;
}

/** 归一化中的轨道草稿：isTranslatable 决定是否派生翻译轨道。 */
interface YouTubeTrackDraft {
  key: string;
  baseKey: string;
  label: string;
  language: string;
  identity: YouTubeTrackIdentity;
  type: string;
  asr: boolean;
  isTranslatable: boolean;
}

export function normalizeYouTubeTrackList(payload: unknown, input: YouTubeTrackListInput): YouTubeTrackList {
  const empty: YouTubeTrackList = { tracks: [], indexKeys: [], records: new Map(), asrKeys: new Set() };
  const data = asObject(payload);
  if (!data || data.videoId !== input.videoId || !Array.isArray(data.captionTracks)) return empty;

  const translationOptions = normalizeTranslationLanguages(data.translationLanguages);
  const targetMatches = translationOptions.filter((option) => option.languageCode === input.translationTarget);
  const targetLanguage = targetMatches.length === 1 ? targetMatches[0] : null;
  const drafts = new Map<string, YouTubeTrackDraft>();
  const order: YouTubeTrackDraft[] = [];
  const indexKeys: Array<string | null> = [];
  const sourceTracks = data.captionTracks.slice(0, MAX_TRACKS);

  for (const rawCandidate of sourceTracks) {
    const candidate = asObject(rawCandidate) as YouTubeCaptionTrackPayload | null;
    if (!candidate) {
      indexKeys.push(null);
      continue;
    }
    const language = safeIdentityText(candidate.languageCode, 32);
    const label = captionName(candidate.name) || language;
    const rawId = safeIdentityText(candidate.vssId, 120);
    const isAutomatic = candidate.kind === "asr";
    const kind = isAutomatic ? "asr" : "";
    if (!language || !/^[\w-]{2,32}$/.test(language) || (rawId && !/^[\w.-]{1,120}$/.test(rawId))) {
      indexKeys.push(null);
      continue;
    }
    const baseIdentity = rawId || `${language}:${kind || "manual"}:${label.toLowerCase()}`;
    const baseKey = `youtube:${baseIdentity}:${kind || "manual"}`;
    if (!drafts.has(baseKey)) {
      const draft: YouTubeTrackDraft = {
        key: baseKey,
        baseKey,
        label,
        language,
        identity: { languageCode: language, vssId: rawId, kind, translationLanguageCode: "", name: label },
        type: isAutomatic ? "asr" : "manual",
        asr: isAutomatic,
        isTranslatable: candidate.isTranslatable === true
      };
      drafts.set(baseKey, draft);
      order.push(draft);
    }
    indexKeys.push(baseKey);

    const baseDraft = drafts.get(baseKey);
    if (!baseDraft?.isTranslatable || !targetLanguage) continue;
    const translatedKey = `${baseKey}:tlang:${targetLanguage.languageCode}`;
    if (drafts.has(translatedKey)) continue;
    const translated: YouTubeTrackDraft = {
      key: translatedKey,
      baseKey,
      label: `${baseDraft.label} → ${targetLanguage.languageName}`,
      language: targetLanguage.languageCode,
      identity: { ...baseDraft.identity, translationLanguageCode: targetLanguage.languageCode },
      type: "translated",
      asr: baseDraft.asr,
      isTranslatable: false
    };
    drafts.set(translatedKey, translated);
    order.push(translated);
  }

  const records = new Map<string, YouTubeTrackRecord>();
  const asrKeys = new Set<string>();
  const tracks = order
    .sort((left, right) => left.label.localeCompare(right.label))
    .map((draft) => {
      const track = publicTrack(draft);
      records.set(draft.key, {
        key: draft.key, identity: draft.identity, baseKey: draft.baseKey,
        asr: draft.asr, translatable: draft.isTranslatable, track
      });
      if (draft.asr) asrKeys.add(draft.key);
      return track;
    });
  return { tracks, indexKeys, records, asrKeys };
}

function publicTrack(draft: YouTubeTrackDraft): Track {
  if (draft.type === "translated") {
    return {
      key: draft.key, label: draft.label, language: draft.language, type: draft.type,
      format: "text", origin: "site-translation", baseTrackKey: draft.baseKey
    };
  }
  return {
    key: draft.key, label: draft.label, language: draft.language, type: draft.type,
    format: "text", origin: draft.asr ? "asr" : "human"
  };
}

/**
 * R8：优先采用平台推荐索引（defaultCaptionTrackIndex / 当前音轨），缺失时按
 * asr 原文语言 → 唯一 human 轨 → 第一条 human 轨推断，语言内 human 先于 asr。
 */
export function recommendedYouTubeTrackKey(
  list: YouTubeTrackList,
  recommendedCaptionIndex: unknown
): string | null {
  const index = safeIndex(recommendedCaptionIndex);
  if (index !== null) {
    const key = list.indexKeys[index] ?? null;
    if (key) return key;
  }
  const bases = list.tracks.filter((track) => track.origin !== "site-translation");
  const humans = bases.filter((track) => track.origin === "human");
  const asrLanguages = new Set(bases.filter((track) => track.origin === "asr").map((track) => track.language));
  const language = asrLanguages.size === 1 ? [...asrLanguages][0] ?? null : humans[0]?.language ?? null;
  if (!language) return null;
  const human = humans.find((track) => track.language === language);
  if (human) return human.key;
  return bases.find((track) => track.origin === "asr" && track.language === language)?.key ?? null;
}

/** 把原生身份映射到当前清单里的轨道 key；无法映射时返回 null（不把未知音轨误当 Off）。 */
export function selectionTrackKeyFor(
  list: YouTubeTrackList,
  identity: YouTubeTrackIdentity | null
): string | null {
  if (!identity) return null;
  for (const record of list.records.values()) {
    if (sameTrackIdentity(record.identity, identity)) return record.key;
  }
  return null;
}

/** 与页面桥一致的身份比较：tlang 必须严格相等，缺 vssId 时才比较名称。 */
export function sameTrackIdentity(left: YouTubeTrackIdentity, right: YouTubeTrackIdentity): boolean {
  return left.languageCode === right.languageCode && left.vssId === right.vssId &&
    left.kind === right.kind && left.translationLanguageCode === right.translationLanguageCode &&
    Boolean(right.vssId || !right.name || !left.name || left.name === right.name);
}

export function trackIdentityForRecord(record: YouTubeTrackRecord): YouTubeTrackIdentity {
  return { ...record.identity };
}

/** ASR 路径（含其站内翻译变体）交付前整理；人工轨原样保留。 */
export function normalizeYouTubeCueResponse(
  response: SubtitleResponse,
  track: Track,
  asrKeys: ReadonlySet<string>
): Cue[] {
  const cues = normalizeCueBody(response);
  let count = 0;
  for (const cue of cues) {
    if (cue.text.includes("-->")) cue.text = stripSrtMetadata(cue.text);
    if (cue.text) cues[count++] = cue;
  }
  cues.length = count;
  return track.type === "asr" || asrKeys.has(track.key) ? normalizeAsrCues(cues) : cues;
}

export function youtubeTracksFingerprint(
  tracks: readonly Track[],
  tracksUnread: boolean,
  reportedTrackCount: unknown,
  recommendedCaptionIndex: unknown
): string {
  return JSON.stringify({
    tracks: tracks.map((track) => [track.key, track.label, track.language, track.type, track.origin, track.format]),
    tracksUnread,
    reportedTrackCount: Number.isSafeInteger(reportedTrackCount) ? reportedTrackCount : null,
    recommendedCaptionIndex: safeIndex(recommendedCaptionIndex)
  });
}

export function normalizeTranslationLanguages(value: unknown): YouTubeTranslationLanguage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.slice(0, MAX_TRANSLATION_LANGUAGES).flatMap((rawCandidate) => {
    const candidate = asObject(rawCandidate);
    const languageCode = safeIdentityText(candidate?.languageCode, 32);
    const languageName = boundedText(candidate?.languageName, 120);
    if (!languageCode || !YOUTUBE_NATIVE_TRANSLATION_LANGUAGES.has(languageCode) || !languageName ||
        seen.has(languageCode)) return [];
    seen.add(languageCode);
    return [{ languageCode, languageName }];
  });
}

function normalizeCueBody(response: SubtitleResponse = {}): Cue[] {
  const text = String(response.text ?? "").trim();
  if (!text) return [];
  if (text.startsWith("{")) {
    try {
      const payload = asObject(JSON.parse(text));
      if (Array.isArray(payload?.events)) return normalizeJson3Events(payload.events);
    } catch { return []; }
  }
  if (/^\s*</.test(text)) {
    const xmlCues = normalizeTimedTextXml(text);
    if (xmlCues.length) return xmlCues;
  }
  return parseSubtitle(text, typeof response.contentType === "string" ? response.contentType : "");
}

function normalizeJson3Events(events: unknown[]): Cue[] {
  if (!Array.isArray(events) || events.length > MAX_JSON3_EVENTS) return [];
  // 字幕窗口只在缺时长或 append 时参与。完整显式轨直接生成交付 cue。
  const needsWindowData = events.some((value) => {
    const event = asObject(value);
    if (!event) return false;
    const duration = event.dDurationMs;
    // 预扫只识别字面数字。所有转换留给下面按起点、时长顺序校验的主循环。
    return event.aAppend === 1 || event.aAppend === true || typeof duration !== "number" ||
      !Number.isSafeInteger(duration) || duration <= 0;
  });
  const direct: Cue[] = [];
  const parsed: YouTubeJson3Event[] = [];
  let needsWindows = false;
  let hasAppend = false;
  for (let index = 0; index < events.length; index++) {
    const event = asObject(events[index]);
    const startMs = finiteNonNegative(event?.tStartMs);
    if (startMs == null) continue;
    const durationMs = finiteNonNegative(event?.dDurationMs);
    const append = event?.aAppend === 1 || event?.aAppend === true;
    const segments = Array.isArray(event?.segs) ? event.segs : [];
    let text = "";
    const segmentCount = Math.min(segments.length, 256);
    for (let segment = 0; segment < segmentCount; segment++) {
      const utf8 = asObject(segments[segment])?.utf8;
      if (typeof utf8 === "string") text += utf8;
    }
    const trimmed = text.trim();
    if (!trimmed && !append) continue;
    if (!needsWindowData) {
      const endMs = startMs + durationMs!;
      if (endMs > startMs) direct.push({ startMs, endMs, text: trimmed });
      continue;
    }
    const rawWindow = event?.wWinId;
    const windowId = Number.isSafeInteger(rawWindow) || (typeof rawWindow === "string" && rawWindow.length <= 32)
      ? String(rawWindow) : "0";
    parsed.push({ index, startMs, durationMs, text, windowId, append });
    needsWindows ||= append || !durationMs;
    hasAppend ||= append;
  }
  if (!needsWindowData) return direct.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const windows = needsWindows ? indexJson3Windows(parsed) : null;
  if (!hasAppend) {
    const result: Cue[] = [];
    for (const event of parsed) {
      const endMs = event.durationMs ? event.startMs + event.durationMs : event.inferredEnd;
      if (endMs !== undefined && endMs > event.startMs) {
        result.push({ startMs: event.startMs, endMs, text: event.text.trim() });
      }
    }
    return result.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  }
  const cues: YouTubeJson3Cue[] = [];
  for (const event of parsed) {
    const explicit = event.durationMs;
    const endMs = explicit !== null && explicit > 0 ? event.startMs + explicit : event.inferredEnd ?? null;
    const next: YouTubeJson3Cue = { startMs: event.startMs, endMs, text: event.text.trim(), sourceText: event.text };
    const window = windows?.get(event.windowId);
    if (event.append && window?.active) {
      const previous = findAppendTarget(window.active, window.sorted, event.startMs);
      if (previous) {
        // 缺少自身/后续事件时，append 只继承该活动窗口明确存在的结束时码。
        if (next.endMs == null) next.endMs = previous.endMs;
        if (next.endMs == null || next.endMs <= next.startMs) continue;
        const combinedSource = appendJson3Text(previous.sourceText, event.text);
        const combined = combinedSource.trim();
        if (previous.endMs !== null && combined === previous.text && event.startMs <= previous.endMs) {
          previous.sourceText = combinedSource;
          previous.endMs = Math.max(previous.endMs, next.endMs);
          continue;
        }
        if (previous.endMs !== null && event.startMs > previous.startMs) previous.endMs = Math.min(previous.endMs, event.startMs);
        else previous.removed = true;
        if (previous.endMs !== null && previous.endMs <= previous.startMs) previous.removed = true;
        next.text = combined;
        next.sourceText = combinedSource;
        if (!next.text) continue;
      }
    }
    if (next.endMs == null || next.endMs <= next.startMs) continue;
    cues.push(next);
    window?.active?.push(next);
  }
  cues.sort((left, right) => left.startMs - right.startMs || (left.endMs ?? 0) - (right.endMs ?? 0));
  const result: Cue[] = [];
  for (const { startMs, endMs, text, removed } of cues) {
    if (!removed) result.push({ startMs, endMs: endMs ?? startMs, text });
  }
  return result;
}

function indexJson3Windows(events: readonly YouTubeJson3Event[]): Map<string, YouTubeJson3Window> {
  const windows = new Map<string, YouTubeJson3Window>();
  for (const event of events) {
    let window = windows.get(event.windowId);
    if (!window) {
      window = { events: [], sorted: true, needsEnd: false };
      windows.set(event.windowId, window);
    }
    const previous = window.events.at(-1);
    if (previous && previous.startMs > event.startMs) window.sorted = false;
    window.events.push(event);
    window.needsEnd ||= !event.durationMs;
    if (event.append) window.active ??= [];
  }
  for (const window of windows.values()) {
    if (window.needsEnd) inferJson3Ends(window.events, window.sorted);
    window.events.length = 0;
  }
  return windows;
}

function inferJson3Ends(events: YouTubeJson3Event[], sorted: boolean): void {
  if (sorted) {
    let previous: number | undefined;
    let greater: number | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (previous !== event.startMs) greater = previous;
      if (!event.durationMs && greater !== undefined) event.inferredEnd = greater;
      previous = event.startMs;
    }
    return;
  }
  // 乱序窗口在起点有序视图中查后继。区间最大原序号排除原输入中更早的事件。
  events.sort((a, b) => a.startMs - b.startMs);
  const ordinals = new CueEndIndex(events.length, (i) => events[i]!.index);
  for (let i = 0, groupEnd = 0; i < events.length; i++) {
    const event = events[i]!;
    if (i === groupEnd) {
      do { groupEnd++; } while (events[groupEnd]?.startMs === event.startMs);
    }
    if (event.durationMs) continue;
    const next = ordinals.first(groupEnd, events.length, event.index);
    if (next >= 0) event.inferredEnd = events[next]!.startMs;
  }
}

function findAppendTarget(cues: YouTubeJson3Cue[], sorted: boolean, startMs: number): YouTubeJson3Cue | null {
  for (let index = cues.length - 1; index >= 0; index--) {
    const cue = cues[index]!;
    if (!cue.removed && cue.startMs <= startMs && cue.endMs !== null && startMs <= cue.endMs) return cue;
    // 按起点递增时，已过期的窗口尾部不会再成为后续 append 的目标。
    if (sorted) cues.pop();
  }
  return null;
}

function appendJson3Text(previous: string, appended: string): string {
  const previousText = previous.trim();
  const appendedText = appended.trim();
  if (appendedText.startsWith(previousText) && previousText) return appended;
  if (!appendedText) return previous + appended;
  const previousSpace = previous.match(/\s*$/u)?.[0] ?? "";
  const appendedSpace = appended.match(/^\s*/u)?.[0] ?? "";
  return previous.trimEnd() + (previousSpace || appendedSpace) + appended.trimStart();
}

function normalizeTimedTextXml(xml: string): Cue[] {
  const paragraphs = [...xml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)];
  const elements = paragraphs.length ? paragraphs
    : [...xml.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)];
  return elements.flatMap(([, rawAttributes, rawText]) => {
    const attributes = readXmlAttributes(rawAttributes ?? "");
    const paragraphFormat = paragraphs.length > 0;
    const startMs = parseXmlTime(attributes.t ?? attributes.start ?? attributes.begin, paragraphFormat && attributes.t != null);
    const durationMs = parseXmlTime(attributes.d ?? attributes.dur, paragraphFormat && attributes.d != null);
    const explicitEndMs = parseXmlTime(attributes.end, false);
    const endMs = explicitEndMs ?? (startMs != null && durationMs != null ? startMs + durationMs : null);
    const text = decodeXmlText((rawText ?? "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]*>/g, "")).trim();
    if (startMs == null || endMs == null || endMs <= startMs || !text) return [];
    return [{ startMs, endMs, text }];
  });
}

function readXmlAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)) {
    const [, name, , value] = match;
    if (name) attributes[name] = value ?? "";
  }
  return attributes;
}

function parseXmlTime(value: string | undefined, milliseconds = false): number | null {
  if (value == null || value === "") return null;
  const input = String(value).trim();
  if (milliseconds) return finiteNonNegative(input);
  if (/^\d+(?:\.\d+)?s$/i.test(input)) return Math.round(Number(input.slice(0, -1)) * 1000);
  if (/^\d+(?:\.\d+)?ms$/i.test(input)) return Math.round(Number(input.slice(0, -2)));
  if (/^\d+(?:\.\d+)?$/.test(input)) return Math.round(Number(input) * 1000);
  return null;
}

function decodeXmlText(text: string): string {
  return String(text ?? "")
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
      const normalized = entity.toLowerCase();
      if (normalized === "amp") return "&";
      if (normalized === "lt") return "<";
      if (normalized === "gt") return ">";
      if (normalized === "quot") return '"';
      if (normalized === "apos") return "'";
      const number = normalized.startsWith("#x") ? Number.parseInt(normalized.slice(2), 16) : Number(normalized.slice(1));
      try { return Number.isInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : whole; }
      catch { return whole; }
    })
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n");
}

function captionName(value: unknown): string {
  if (typeof value === "string") return boundedText(value, 160);
  const candidate = asObject(value);
  if (typeof candidate?.simpleText === "string") return boundedText(candidate.simpleText, 160);
  if (Array.isArray(candidate?.runs)) return boundedText(candidate.runs.slice(0, 16)
    .map((run) => {
      const text = asObject(run)?.text;
      return typeof text === "string" ? text : "";
    }).join(""), 160);
  return "";
}

function boundedText(value: unknown, maximum: number): string {
  const candidate = asObject(value);
  const text = typeof value === "string" ? value : candidate?.simpleText;
  return typeof text === "string" ? text.trim().slice(0, maximum) : "";
}

function safeIdentityText(value: unknown, maximum: number): string {
  return typeof value === "string" && value.length <= maximum && value === value.trim() ? value : "";
}

function safeIndex(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

/** 外部消息一律先按对象收窄；数组与 null 都不算载荷。 */
function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function finiteNonNegative(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
