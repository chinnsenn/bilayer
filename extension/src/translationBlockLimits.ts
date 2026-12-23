
export const MAX_BLOCK_ITEMS = 100;
export const MAX_BLOCK_SOURCE_CHARS = 4000;
export const MAX_BLOCK_REQUEST_BYTES = 40000;
export const FIRST_BLOCK_MAX_ITEMS = 20;
/** 同一播放上下文可同时在途的翻译块与同端点翻译请求上限。 */
export const TRANSLATION_MAX_IN_FLIGHT = 2;
export const TRANSLATION_PREFETCH_WINDOW_MS = 120_000;
export const TRANSLATION_PREFETCH_REFILL_MS = 60_000;

/** 按 Unicode 码点计数：四字节字符与组合序列都算一个源文字。 */
export function countSourceCharacters(text: string): number {
  let count = 0;
  for (const _character of text) count++;
  return count;
}
