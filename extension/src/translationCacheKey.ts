export interface TranslationCacheSourceKeyInput {
  mediaId: string;
  sourceTrackKey: string;
  sourceLanguage: string;
  trackKind: string;
  texts: readonly string[];
}

const encoder = new TextEncoder();

/** 来源键固定顺序：媒体、实际源轨、源语言、轨道类型、完整正文。 */
export function translationCacheSourceKey(input: TranslationCacheSourceKeyInput): string {
  return JSON.stringify([
    input.mediaId,
    input.sourceTrackKey,
    input.sourceLanguage,
    input.trackKind,
    input.texts,
  ]);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 同源同 id、不同源不同 id；会话与本地两种缓存模式拿到同一种紧凑标识。 */
export async function translationCacheSourceId(
  input: TranslationCacheSourceKeyInput,
): Promise<string> {
  return sha256Hex(translationCacheSourceKey(input));
}
export interface TranslationSourceCue {
  startMs: number;
  endMs: number;
  text: string;
}

/** 规范来源时间线摘要格式：64 位小写 SHA-256 十六进制字符串。 */
export const SOURCE_VERSION_PATTERN = /^[0-9a-f]{64}$/;

export function isTranslationSourceVersion(value: unknown): value is string {
  return typeof value === "string" && SOURCE_VERSION_PATTERN.test(value);
}

/** 规范来源时间线序列化：覆盖当前轨道全部 cue 的有序 [startMs, endMs, text]。 */
export function translationSourceTimelineKey(cues: readonly TranslationSourceCue[]): string {
  return JSON.stringify(cues.map((cue) => [cue.startMs, cue.endMs, cue.text]));
}

/** 同时间线正文同版本、任何改字/增删/位移/重组即换版本。 */
export async function translationSourceVersion(cues: readonly TranslationSourceCue[]): Promise<string> {
  return sha256Hex(translationSourceTimelineKey(cues));
}

export const DEFAULT_STYLE_GUIDE_KEY = "default";
export const LEGACY_DEFAULT_STYLE_GUIDE_HASHES: ReadonlySet<string> = new Set([
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "d1d788121f985edc4ff31ae6567fc9b453efde182a24e1252eed81bdd4492e5f",
  "238eaf3e1490605acd4b9940468560c08981cc0ea85c7a228cafe5bee6290592",
]);

export function normalizeCueText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

export interface CueContentDescriptor {
  id: string;
  textHash: string;
  occurrenceIndex: number;
  approxStartMs: number;
}

export function cueContentKey(textHash: string, occurrenceIndex: number): string {
  return `${textHash}#${occurrenceIndex}`;
}

export function computeCueOccurrenceIndices(texts: readonly string[]): number[] {
  const counts = new Map<string, number>();
  const indices: number[] = new Array(texts.length);
  for (let i = 0; i < texts.length; i++) {
    const normalized = normalizeCueText(texts[i] ?? "");
    const count = counts.get(normalized) ?? 0;
    indices[i] = count;
    counts.set(normalized, count + 1);
  }
  return indices;
}

export async function buildCueContentDescriptors(cues: readonly TranslationSourceCue[]): Promise<CueContentDescriptor[]> {
  const occurrences = computeCueOccurrenceIndices(cues.map((cue) => cue.text));
  const uniqueHashes = new Map<string, Promise<string>>();
  for (const cue of cues) {
    const normalized = normalizeCueText(cue.text);
    if (!uniqueHashes.has(normalized)) uniqueHashes.set(normalized, sha256Hex(normalized));
  }
  const resolvedHashes = new Map<string, string>();
  await Promise.all([...uniqueHashes.entries()].map(async ([text, promise]) => {
    resolvedHashes.set(text, await promise);
  }));
  return cues.map((cue, index) => ({
    id: String(index),
    textHash: resolvedHashes.get(normalizeCueText(cue.text))!,
    occurrenceIndex: occurrences[index]!,
    approxStartMs: Math.max(0, Math.round(cue.startMs)),
  }));
}

const MAX_SHIFTED_MATCH_DISTANCE_MS = 15_000;

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function matchContentAddressedCues<T extends { textHash: string; occurrenceIndex: number; approxStartMs: number }>(
  queries: readonly CueContentDescriptor[],
  entries: readonly T[],
): Array<{ id: string; entry: T }> {
  if (!queries.length || !entries.length) return [];
  const queryGroups = new Map<string, CueContentDescriptor[]>();
  for (const query of queries) {
    let list = queryGroups.get(query.textHash);
    if (!list) queryGroups.set(query.textHash, list = []);
    list.push(query);
  }
  const entryGroups = new Map<string, T[]>();
  for (const entry of entries) {
    let list = entryGroups.get(entry.textHash);
    if (!list) entryGroups.set(entry.textHash, list = []);
    list.push(entry);
  }
  const deltas: number[] = [];
  for (const [textHash, qList] of queryGroups) {
    const eList = entryGroups.get(textHash);
    if (eList && qList.length === 1 && eList.length === 1) {
      const q = qList[0]!, e = eList[0]!;
      if (q.approxStartMs > 0 || e.approxStartMs > 0) deltas.push(q.approxStartMs - e.approxStartMs);
    }
  }
  const deltaMs = median(deltas);
  const matchedById = new Map<string, T>();
  for (const [textHash, qList] of queryGroups) {
    const eList = entryGroups.get(textHash);
    if (!eList) continue;
    if (qList.length === eList.length) {
      const byOcc = new Map<number, T>();
      for (const e of eList) byOcc.set(e.occurrenceIndex, e);
      // 仅当按序号直连的每对时间戳都与整体位移一致时走快速路径，避免片头插句分配空槽后重看错配。
      const aligned = qList.every((q) => {
        const entry = byOcc.get(q.occurrenceIndex);
        if (!entry) return false;
        if (q.approxStartMs === 0 && entry.approxStartMs === 0) return true;
        return Math.abs(q.approxStartMs - (entry.approxStartMs + deltaMs)) <= MAX_SHIFTED_MATCH_DISTANCE_MS;
      });
      if (aligned) {
        for (const q of qList) matchedById.set(q.id, byOcc.get(q.occurrenceIndex)!);
        continue;
      }
    }
    const pairs: Array<{ q: CueContentDescriptor; e: T; distance: number; occDiff: number }> = [];
    for (const q of qList) {
      for (const e of eList) {
        const bothZero = q.approxStartMs === 0 && e.approxStartMs === 0;
        const distance = bothZero ? (q.occurrenceIndex === e.occurrenceIndex ? 0 : Infinity)
          : Math.abs(q.approxStartMs - (e.approxStartMs + deltaMs));
        if (distance <= MAX_SHIFTED_MATCH_DISTANCE_MS) {
          pairs.push({ q, e, distance, occDiff: Math.abs(q.occurrenceIndex - e.occurrenceIndex) });
        }
      }
    }
    pairs.sort((a, b) => a.distance - b.distance || a.occDiff - b.occDiff);
    const usedQ = new Set<string>();
    const usedE = new Set<T>();
    for (const pair of pairs) {
      if (usedQ.has(pair.q.id) || usedE.has(pair.e)) continue;
      usedQ.add(pair.q.id);
      usedE.add(pair.e);
      matchedById.set(pair.q.id, pair.e);
    }
  }
  const ordered: Array<{ id: string; entry: T }> = [];
  for (const query of queries) {
    const entry = matchedById.get(query.id);
    if (entry) ordered.push({ id: query.id, entry });
  }
  return ordered;
}
