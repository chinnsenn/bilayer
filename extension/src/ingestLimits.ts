
/** 页面桥一次消息提取允许访问的对象节点数；与桥内既有深度限制共存，超预算即放弃该条提取。 */
export const MAX_BRIDGE_SCAN_NODES = 10000;

/** 页面桥一次正文扫描的 UTF-8 字节上限；超预算不解析、不发布，宿主 fetch/XHR/JSON 行为与异常语义不变。 */
export const MAX_BRIDGE_BODY_BYTES = 2 * 1024 * 1024;

/** 单块一次能力响应累计的 UTF-8 字节硬上限；超出按 response_oversize 瞬态失败收口，不把半份正文当正常结果，也不重试同一份响应。 */
export const MAX_TRANSLATION_RESPONSE_BYTES = 2 * 1024 * 1024;

/** 纯 JS 的 UTF-8 字节计数；页面主世界不保证 TextEncoder 可用，代理对按 4 字节计。 */
function countUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

/** 正文是否超出 MAX_BRIDGE_BODY_BYTES：UTF-8 字节数 ≥ 码元数、≤ 3 × 码元数，先按码元数廉价排除，再对可疑区间精确计数。 */
export function oversizeBodyText(text: unknown): boolean {
  if (typeof text !== "string") return false;
  if (text.length > MAX_BRIDGE_BODY_BYTES) return true;
  if (text.length * 3 <= MAX_BRIDGE_BODY_BYTES) return false;
  return countUtf8Bytes(text) > MAX_BRIDGE_BODY_BYTES;
}
