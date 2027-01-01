// [INPUT]: 依赖 siteRegistry、diagnosticsTypes、glossary 与 background/types。
// [OUTPUT]: 导出 GlossaryDrawerTarget、SettingsSource、PLAYBACK_TAB_READ_DEADLINE_MS 及边界校验函数。
// [POS]: background/settings_navigation.ts 的纯边界校验与类型子模块，无 chrome API 与闭包状态依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as siteRegistry from "../siteRegistry";
import { isRecord } from "./types";
import type { DiagnosticDrawerSelection, DiagnosticRecordRef } from "../diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../glossary";

export type GlossaryDrawerTarget = Omit<GlossaryDrawerSelection, "token">;
export interface SettingsSource {
  tabId: number;
  siteId: string;
  contextKey: string;
}

// 沿用历史站点探测的标签页枚举与 BILAYER_GET_STATE 握手期限。
export const PLAYBACK_TAB_READ_DEADLINE_MS = 600;

const GLOSSARY_TARGET_KEYS: Readonly<Record<string, true | undefined>> = {
  mediaId: true,
  contextKey: true,
  sourceLanguage: true,
  targetLanguage: true,
  workId: true,
  entityId: true,
  title: true,
  netflixId: true,
  netflixKind: true,
  intent: true,
  sourceText: true,
};

export function readGlossaryTarget(value: unknown): GlossaryDrawerTarget | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !Object.hasOwn(GLOSSARY_TARGET_KEYS, key))) return null;
  if (typeof value.mediaId !== "string" || (value.mediaId !== "" && !siteRegistry.isValidMediaId(value.mediaId))
    || typeof value.contextKey !== "string" || value.contextKey.length > 1024
    || /[\u0000-\u001f\u007f]/.test(value.contextKey)
    || Boolean(value.mediaId) !== Boolean(value.contextKey)
    || typeof value.intent !== "string" || !["view", "edit", "add", "select"].includes(value.intent)) return null;
  for (const key of ["sourceLanguage", "targetLanguage"]) {
    const language = value[key];
    if (typeof language !== "string" || language.length > 64 || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language)) return null;
    try { new Intl.Locale(language); } catch { return null; }
  }
  if (value.workId !== undefined && (typeof value.workId !== "string" || value.workId.length > 4608
    || !/^(?:wikidata:Q[1-9]\d{0,15}|(?:tvmaze|anilist):[1-9]\d{0,14}|tmdb:(?:tv|movie):[1-9]\d{0,14}|local:(?:[A-Za-z0-9_.!~*'()-]|%[0-9a-fA-F]{2})+)$/.test(value.workId))) return null;
  if (typeof value.workId === "string" && value.workId.startsWith("local:")) {
    try {
      const title = decodeURIComponent(value.workId.slice(6));
      if (!title.trim() || /[\u0000-\u001f\u007f]/.test(title)) return null;
    } catch { return null; }
  }
  if (value.entityId !== undefined && (typeof value.entityId !== "string"
    || !/^(?:Q[1-9]\d{0,15}|(?:tvmaze|anilist):[cp]:[1-9]\d{0,14}|tmdb:p:[1-9]\d{0,14}|tmdb:(?:tv|movie):[1-9]\d{0,14}:c:[0-9a-f]{64}|user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(value.entityId))) return null;
  if (value.title !== undefined && (typeof value.title !== "string" || !value.title.trim()
    || value.title.length > 500 || /[\u0000-\u001f\u007f]/.test(value.title))) return null;
  if (value.netflixId !== undefined && (typeof value.netflixId !== "string" || !/^\d{1,20}$/.test(value.netflixId)
    || !value.mediaId.startsWith("netflix:"))) return null;
  if (value.netflixKind !== undefined && (!value.netflixId || !["standalone", "series"].includes(String(value.netflixKind)))) return null;
  if (value.netflixId && (value.netflixKind === "standalone") !== (value.mediaId === `netflix:${value.netflixId}`)) return null;
  if (value.sourceText !== undefined && (value.intent !== "add" || !value.mediaId || typeof value.sourceText !== "string"
    || !value.sourceText.trim() || value.sourceText.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.sourceText))) return null;
  if (value.intent === "edit" && (!value.workId || !value.entityId)) return null;
  return value as GlossaryDrawerTarget;
}

export function readGlossarySelection(value: unknown): GlossaryDrawerSelection | null {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token || value.token.length > 200) return null;
  const { token, ...raw } = value;
  const target = readGlossaryTarget(raw);
  return target ? { token, ...target } : null;
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value.then === "function";
}

export function readRecordRef(value: unknown): DiagnosticRecordRef | null {
  if (!isRecord(value)) return null;
  const id = Number(value.id), generation = Number(value.generation), task = value.task;
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(generation) || generation < 0
      || (task !== "translation" && task !== "annotation")) return null;
  return { id, generation, task };
}

export function readDrawerSelection(value: unknown): DiagnosticDrawerSelection | null {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token) return null;
  const primary = readRecordRef(value.primary);
  if (!primary) return null;
  const related = readRecordRef(value.related);
  const cueId = typeof value.cueId === "string" && value.cueId.length > 0 && value.cueId.length <= 200 ? value.cueId : undefined;
  return { token: value.token, primary, ...(related ? { related } : {}), ...(cueId ? { cueId } : {}) };
}
