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
