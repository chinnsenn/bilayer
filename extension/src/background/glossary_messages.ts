// [INPUT]: 浏览器真实发送方、当前播放身份与不可信术语表消息。
// [OUTPUT]: 校验完整载荷与独立作品库权限后返回术语表管理响应。
// [POS]: 术语表运行时安全入口，不允许其它扩展或失效播放页操作本片数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_LABEL_LENGTH, isGlossarySource, type GlossaryMessage, type GlossaryResponse } from "../glossary";
import type { GlossaryService } from "./glossary_service";
import type { Sender } from "./sender_context";
import { isRecord } from "./types";
import { isValidMediaId } from "../siteRegistry";
import { parseTmdbWorkId } from "./glossary_tmdb";

export function createGlossaryMessages({ runtime, service, isOwnUiSender, isContentSender, verifyPlaybackMediaId }: {
  runtime: typeof chrome;
  service: GlossaryService;
  isOwnUiSender(sender: Sender): boolean;
  isContentSender(sender: Sender): boolean;
  verifyPlaybackMediaId(sender: Sender, mediaId: unknown, contextKey: unknown): Promise<string>;
}) {
  async function handle(raw: unknown, sender: Sender): Promise<GlossaryResponse> {
    if (!sender || sender.id !== runtime.runtime.id || sender.tab?.incognito === true ||
      !isRecord(raw) || Array.isArray(raw) || raw.type !== "glossary") return { ok: false };
    const ownUi = isOwnUiSender(sender);
    const inferenceDecision = raw.action === "acceptInference" || raw.action === "rejectInference";
    const inferenceUndo = raw.inferenceUndoToken !== undefined;
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if (inferenceDecision && (!ownUi || typeof raw.workId !== "string" || typeof raw.candidateId !== "string" ||
      !uuid.test(raw.candidateId) || raw.target !== undefined && (raw.action !== "acceptInference" || typeof raw.target !== "string" || !raw.target.trim()))) return { ok: false };
    if (inferenceUndo && (!ownUi || raw.action !== "undo" || typeof raw.workId !== "string" || raw.entityId !== undefined ||
      raw.candidateId !== undefined || typeof raw.inferenceUndoToken !== "string" || !uuid.test(raw.inferenceUndoToken))) return { ok: false };
    if ((!isValidMediaId(raw.mediaId) && !(ownUi && raw.mediaId === "")) ||
      !["resolve", "read", "search", "select", "upsert", "delete", "restore", "list", "readWork", "refresh", "unbind", "deleteWork", "undo", "acceptInference", "rejectInference"].includes(String(raw.action)) ||
      (!ownUi && (raw.workId !== undefined || raw.action === "list" || raw.action === "readWork"))) return { ok: false };
    if (raw.workId !== undefined && (typeof raw.workId !== "string" || raw.workId.length > 1600 ||
      !/^(?:wikidata:Q[1-9]\d{0,15}|(?:tvmaze|anilist):[1-9]\d{0,14}|tmdb:(?:tv|movie):[1-9]\d{0,14}|local:.+)$/.test(raw.workId) ||
      /[\u0000-\u001f\u007f]/.test(raw.workId))) return { ok: false };
    if ((raw.action === "readWork" || raw.mediaId === "" && !["list", "search"].includes(String(raw.action))) && raw.workId === undefined) return { ok: false };
    for (const key of ["sourceLanguage", "targetLanguage"]) {
      const value = raw[key];
      if (typeof value !== "string" || value.length > 64 || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(value)) return { ok: false };
      try { new Intl.Locale(value); } catch { return { ok: false }; }
    }
    for (const key of ["title", "query", "entityId", "source", "target", "reading", "contextKey"]) {
      const value = raw[key];
      const maximum = key === "contextKey" ? 1024 : key === "entityId" ? 128 : ["source", "target", "reading"].includes(key) ? GLOSSARY_MAX_LABEL_LENGTH : 500;
      if (value !== undefined && (typeof value !== "string" || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value))) return { ok: false };
    }
    if (raw.qid !== undefined && (typeof raw.qid !== "string" || !/^Q[1-9]\d{0,15}$/.test(raw.qid))) return { ok: false };
    if (raw.netflixId !== undefined && (typeof raw.netflixId !== "string" || !/^\d{1,20}$/.test(raw.netflixId) ||
      !String(raw.mediaId).startsWith("netflix:"))) return { ok: false };
    if (raw.aliases !== undefined && (!Array.isArray(raw.aliases) || raw.aliases.length > GLOSSARY_MAX_ALIASES || raw.aliases.some((alias) =>
      typeof alias !== "string" || !alias.trim() || alias.length > GLOSSARY_MAX_LABEL_LENGTH || /[\u0000-\u001f\u007f]/.test(alias)))) return { ok: false };
    if (raw.action === "search" && (typeof raw.query !== "string" || !raw.query.trim())) return { ok: false };
    const clues: Partial<GlossaryMessage> = {};
    if (raw.provider !== undefined || raw.sourceId !== undefined) {
      if (raw.action !== "select" || !isGlossarySource(raw.provider) || typeof raw.sourceId !== "string" ||
        (raw.qid !== undefined && raw.qid !== raw.sourceId)) return { ok: false };
      const validId = raw.provider === "tmdb" ? parseTmdbWorkId(raw.sourceId)
        : (raw.provider === "wikidata" ? /^Q[1-9]\d{0,15}$/ : /^[1-9]\d{0,14}$/).test(raw.sourceId);
      if (!validId) return { ok: false };
      clues.provider = raw.provider;
      clues.sourceId = raw.sourceId;
    }
    if (raw.action === "select" && !clues.sourceId && raw.qid === undefined && (typeof raw.title !== "string" || !raw.title.trim())) return { ok: false };
    if (raw.netflixKind !== undefined) {
      if (!raw.netflixId || (raw.netflixKind !== "series" && raw.netflixKind !== "standalone") ||
        (raw.netflixKind === "standalone") !== (raw.mediaId === `netflix:${raw.netflixId}`)) return { ok: false };
      clues.netflixKind = raw.netflixKind;
    }
    if (raw.titles !== undefined) {
      if (!Array.isArray(raw.titles) || raw.titles.length > 4 || raw.titles.some(t => typeof t !== "string" || !t.trim() || t.length > 500 || /[\x00-\x1f\x7f]/.test(t))) return { ok: false };
      clues.titles = raw.titles;
    }
    if (typeof raw.originalLanguage === "string" && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(raw.originalLanguage) && raw.originalLanguage.length <= 64)
      clues.originalLanguage = raw.originalLanguage;
    for (const key of ["year", "seasonCount", "episodeCount"] as const) {
      const n = raw[key];
      if (n === undefined) continue;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > 100000) return { ok: false };
      clues[key] = n;
    }
    if (!inferenceUndo && ["delete", "restore", "undo"].includes(String(raw.action)) &&
      (typeof raw.entityId !== "string" || !raw.entityId.trim())) return { ok: false };
    if (raw.action === "upsert" && ((raw.source !== undefined && !String(raw.source).trim()) ||
      (raw.target !== undefined && !String(raw.target).trim()) ||
      (raw.source === undefined && raw.target === undefined && raw.aliases === undefined && raw.reading === undefined) ||
      (raw.entityId === undefined && (typeof raw.source !== "string" || !raw.source.trim())))) return { ok: false };
    if (!ownUi && (sender.frameId !== 0 || !Number.isSafeInteger(sender.tab?.id) || !isContentSender(sender) ||
      await verifyPlaybackMediaId(sender, raw.mediaId, raw.contextKey) !== raw.mediaId)) return { ok: false };
    // 只投影合同中的字段；字幕/凭证等其它字段不能穿过数据源边界。
    const message: GlossaryMessage = { type: "glossary", action: raw.action as GlossaryMessage["action"], mediaId: String(raw.mediaId),
      sourceLanguage: String(raw.sourceLanguage), targetLanguage: String(raw.targetLanguage),
      ...clues,
      ...(typeof raw.contextKey === "string" ? { contextKey: raw.contextKey } : {}),
      ...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title.trim() } : {}),
      ...(typeof raw.netflixId === "string" ? { netflixId: raw.netflixId } : {}),
      ...(typeof raw.query === "string" ? { query: raw.query.trim() } : {}),
      ...(typeof raw.qid === "string" ? { qid: raw.qid } : {}),
      ...(typeof raw.entityId === "string" ? { entityId: raw.entityId } : {}),
      ...(inferenceDecision ? { candidateId: String(raw.candidateId) } : {}),
      ...(inferenceUndo ? { inferenceUndoToken: String(raw.inferenceUndoToken) } : {}),
      ...(typeof raw.workId === "string" ? { workId: raw.workId } : {}),
      ...(typeof raw.reading === "string" ? { reading: raw.reading.trim() } : {}),
      ...(typeof raw.source === "string" ? { source: raw.source.trim() } : {}),
      ...(typeof raw.target === "string" ? { target: raw.target.trim() } : {}),
      ...(Array.isArray(raw.aliases) ? { aliases: raw.aliases.map((alias) => String(alias).trim()) } : {}),
    };
    try {
      const response = await service.handle(message, ownUi);
      return ownUi || await verifyPlaybackMediaId(sender, message.mediaId, message.contextKey) === message.mediaId ? response : { ok: false };
    } catch { return { ok: false, errorCode: "storage" }; }
  }
  return { handle };
}
