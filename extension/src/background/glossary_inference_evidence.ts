// [INPUT]: 当前原轨的有界字幕批次、同作品桥接名和模型提出的证据位置。
// [OUTPUT]: 经实际文字、说话人格式和唯一性复核的名称建议。
// [POS]: 术语新名称推断的纯校验边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossaryEntry, GlossaryInferenceCandidate, GlossaryView } from "../glossary";
import { romanizeKana } from "./glossary_rank";
import { isRecord } from "./types";

export const GLOSSARY_INFERENCE_LIMITS = Object.freeze({ cues: 12, cueChars: 400, inputBytes: 6500, requestBytes: 12000, anchors: 16,
  proposals: 12, outputTokens: 1024, responseBytes: 16384, timeoutMs: 8000, cooldownMs: 60000,
  workDaily: 12, scopeBatches: 8, workScopes: 32, scopesGlobal: 512, digests: 96, candidates: 24, retentionMs: 30 * 86400000 });

export type InferenceScope = { mediaId: string; sourceTrackKey: string; sourceVersion: string; sourceLanguage: string; targetLanguage: string };
export type InferenceModelProvenance = { providerId: string; modelName: string; modelParametersKey: string; generation?: string };
export type InferenceProposal = Omit<GlossaryInferenceCandidate, "candidateId" | "sourceLanguage" | "targetLanguage"> &
  { witnesses?: string[]; modelProviderId?: string; modelName?: string; modelParametersKey?: string; generation?: string };
export type InferenceCue = { id: string; text: string };
export type InferenceAnchor = { id: string; names: string[] };
export const GLOSSARY_BRIDGE_ENTRIES = Symbol("glossaryBridgeEntries");
export const GLOSSARY_INFERENCE_EPOCH = Symbol("glossaryInferenceEpoch");
export const inferenceScopeKey = (scope: InferenceScope) => JSON.stringify([
  scope.mediaId, scope.sourceTrackKey, scope.sourceVersion, scope.sourceLanguage, scope.targetLanguage,
]);
export type InferenceView = GlossaryView & { [GLOSSARY_BRIDGE_ENTRIES]?: GlossaryEntry[]; [GLOSSARY_INFERENCE_EPOCH]?: AbortSignal };
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const COMMON = /^(?:unknown|narrator|speaker|someone|man|woman|boy|girl|child|children|he|she|they|you|mom|dad|mother|father|doctor|teacher|guard|sir|lady|friend|door|phone|school|home|city|station|music|laughs|voice|all|everyone|今日|明日|昨日|電話|会社|学校|学生|先生|皆さん|みんな|あなた|わたし|私たち|お母さん|お父さん|母さん|父さん|お姉さん|お兄さん|兄さん|姉さん|男の人|女の人|男性|女性|ナレーター|ニュース|音楽|拍手|笑い声|効果音|テレビ|部長|社長|会長|部长|社长|总裁|老师|爸爸|妈妈|地铁|车站|城市|旁白|众人|电话|聲音|声音|音乐|朋友|大家)$/iu;

export function isCommonGlossaryWord(value: string): boolean {
  return COMMON.test(value);
}

export function hasSpeakerMark(text: string, source: string): boolean {
  for (const line of text.split(/\r?\n/u)) {
    const start = line.trimStart().replace(/^[-–—]\s*/u, "");
    if (start.startsWith(source) && /^\s*[:：]/u.test(start.slice(source.length))) return true;
    for (const [opening, closing] of [["(", ")"], ["（", "）"], ["[", "]"], ["【", "】"]]) {
      if (start.startsWith(`${opening}${source}${closing}`)) return true;
    }
  }
  return false;
}

function hasExactMention(text: string, source: string): boolean {
  if (UNSPACED.test(source)) return text.includes(source);
  for (let at = text.indexOf(source); at !== -1; at = text.indexOf(source, at + 1)) {
    const before = Array.from(text.slice(0, at)).at(-1) ?? "", after = String.fromCodePoint(text.codePointAt(at + source.length) ?? 0);
    if (!WORD.test(before) && !WORD.test(after)) return true;
  }
  return false;
}

function normalizedReading(value: string): string {
  // 长元音记号和长音展开保留同一匹配形式，其他音节不做模糊合并。
  return value.normalize("NFKC").toLowerCase().replace(/[āīūēō]/gu, char => ({ ā: "aa", ī: "ii", ū: "uu", ē: "ee", ō: "oo" })[char]!)
    .normalize("NFKD").replace(/[\p{M}\p{P}\p{Zs}]/gu, "").replace(/ou/gu, "oo");
}

export function inferenceAnchors(view: GlossaryView, sourceLanguage: string, cues: readonly InferenceCue[]): InferenceAnchor[] {
  const likely: InferenceAnchor[] = [], remaining: InferenceAnchor[] = [];
  const speakers = new Set<string>();
  for (const { text } of cues) for (const line of text.split(/\r?\n/u)) {
    const match = line.trimStart().replace(/^[-–—]\s*/u, "").match(/^(?:[([（【]([^()[\]（）【】]{1,64})[)\]）】]|([^:：]{1,64})[:：])/u);
    const label = (match?.[1] ?? match?.[2])?.normalize("NFKC").trim();
    if (!label) continue;
    speakers.add(normalizedReading(romanizeKana(label) ?? label));
  }
  for (const entry of (view as InferenceView)[GLOSSARY_BRIDGE_ENTRIES] ?? view.entries) {
    const source = entry.names[sourceLanguage];
    if (entry.kind !== "character" || entry.deleted || source?.label || source?.aliases?.length || !entry.bridgeNames?.length) continue;
    const names = [...new Set(entry.bridgeNames.map(name => name.text).filter(text => text.length <= 96))].slice(0, 4);
    if (names.length) (names.some(value => speakers.has(normalizedReading(value))) ? likely : remaining).push({ id: entry.entityId, names });
  }
  const offset = remaining.length ? (Number(cues[0]?.id) || 0) % remaining.length : 0;
  return [...likely, ...remaining.slice(offset), ...remaining.slice(0, offset)].slice(0, GLOSSARY_INFERENCE_LIMITS.anchors);
}

export function parseInferenceProposals(raw: string, cues: readonly InferenceCue[], anchors: readonly InferenceAnchor[],
  view: GlossaryView, sourceLanguage: string, digests: ReadonlyMap<string, string>): InferenceProposal[] {
  let result: unknown;
  try { result = JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1")); }
  catch { return []; }
  if (!Array.isArray(result) || result.length > GLOSSARY_INFERENCE_LIMITS.proposals) return [];
  const cueTexts = new Map(cues.map(cue => [cue.id, cue.text]));
  const anchorMap = new Map(anchors.map(anchor => [anchor.id, anchor]));
  const known = new Set<string>(), readings = new Map<string, Set<string>>();
  for (const entry of view.entries) {
    const source = entry.names[sourceLanguage];
    for (const value of [source?.label, ...(source?.aliases ?? [])]) if (value) known.add(value.normalize("NFKC").toLowerCase());
  }
  for (const entry of (view as InferenceView)[GLOSSARY_BRIDGE_ENTRIES] ?? view.entries) {
    if (entry.kind === "character") for (const bridge of entry.bridgeNames ?? []) {
      const reading = normalizedReading(bridge.text), owners = readings.get(reading) ?? new Set<string>();
      owners.add(entry.entityId); readings.set(reading, owners);
    }
  }
  const proposals: InferenceProposal[] = [];
  for (const row of result) {
    if (!isRecord(row) || Object.keys(row).some(field => !["id", "source", "kind", "cueIds"].includes(field)) ||
      typeof row.source !== "string" || row.source.trim() !== row.source || row.source.length > 64 || !Array.isArray(row.cueIds) ||
      row.cueIds.length > GLOSSARY_INFERENCE_LIMITS.cues || row.cueIds.some(id => typeof id !== "string" || !cueTexts.has(id))) continue;
    const source = row.source;
    if (!/^\p{L}[\p{L}\p{M}\p{N}・'’ .-]*$/u.test(source) || !/\p{L}\p{M}*$/u.test(source) || COMMON.test(source) ||
      known.has(source.normalize("NFKC").toLowerCase())) continue;
    const kind = row.kind;
    if (kind !== "character" && kind !== "person" && kind !== "place" && kind !== "org" && kind !== "term") continue;
    const entityId = typeof row.id === "string" ? row.id : undefined;
    const anchor = entityId ? anchorMap.get(entityId) : undefined;
    if (row.id !== null && (!anchor || kind !== "character")) continue;
    const witnesses = new Map<string, string>();
    for (const id of row.cueIds) {
      const text = cueTexts.get(id)!, digest = digests.get(id);
      if (digest && hasExactMention(text, source)) witnesses.set(digest, text);
    }
    const evidence = [...witnesses.values()];
    const speakerCount = evidence.filter(text => hasSpeakerMark(text, source)).length;
    const letters = [...source].length;
    if (!evidence.length || letters === 1 && !speakerCount) continue;
    if (!anchor) {
      // 新术语先保留具名、明确引述或专名大小写证据，两个独立语境后才显示。
      const namedContext = speakerCount || evidence.some(text => [["「", "」"], ["『", "』"], ["“", "”"], ['"', '"']]
        .some(([left, right]) => text.includes(`${left}${source}${right}`)));
      const properCase = /^(?:\p{Lu}[\p{Ll}\p{M}]{2,})(?:[ -]\p{Lu}[\p{Ll}\p{M}]+)+$/u.test(source);
      if (letters < 2 || !namedContext && !properCase) continue;
    }
    const kana = /^ja(?:-|$)/i.test(sourceLanguage) ? romanizeKana(source.normalize("NFKC")) : undefined;
    const reading = normalizedReading(kana ?? source);
    const comparable = !!kana || /^[\p{Script=Latin}\p{M}\p{Zs}'’-]+$/u.test(source);
    const verified = !!anchor && letters > 1 && speakerCount > 0 && comparable && readings.get(reading)?.size === 1 &&
      anchor.names.some(bridge => normalizedReading(bridge) === reading);
    proposals.push({ source, kind, ...(entityId ? { entityId } : {}), confidence: verified ? "verified" : "candidate",
      evidence: speakerCount ? "speaker" : "mentions", occurrences: evidence.length, witnesses: [...witnesses.keys()] });
  }
  // 同一批中有互斥的映射时，只保留供用户确认的证据。
  for (const proposal of proposals) if (proposals.some(other => other !== proposal &&
    (other.entityId === proposal.entityId && other.source !== proposal.source && proposal.entityId ||
      other.source === proposal.source && other.entityId !== proposal.entityId))) proposal.confidence = "candidate";
  return proposals;
}
