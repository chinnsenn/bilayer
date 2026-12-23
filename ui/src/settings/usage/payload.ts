export interface DiagnosticBodies {
  request?: { body?: string; kind?: string } | null;
  response?: { body?: string; block?: unknown } | null;
}

export type PayloadFormat = "raw" | "json" | "tree";
export interface ResolvedPayload {
  parsed: unknown;
  /** 原文文本；JSON/树成功时为格式化文本 */
  text: string;
  /** JSON.parse 失败：调用方必须停原文并说明，不得把畸形正文当成树 */
  failed: boolean;
  effective: PayloadFormat;
}

/** 报文原文 + 目标视图 -> 实际视图、文本与解析失败标记 */
export function resolvePayload(body: unknown, format: PayloadFormat): ResolvedPayload {
  const raw = String(body ?? "");
  if (!raw) return { parsed: null, text: "", failed: false, effective: "raw" };
  try {
    const parsed: unknown = JSON.parse(raw);
    return { parsed, text: format === "raw" ? raw : JSON.stringify(parsed, null, 2), failed: false, effective: format };
  } catch {
    return { parsed: null, text: raw, failed: true, effective: "raw" };
  }
}

export function parseEmbeddedJson(content: unknown): unknown {
  if (typeof content !== "string") return content;
  const candidate = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(candidate); } catch {
    const match = candidate.match(/\[[\s\S]*\]|\{[\s\S]*\}/);
    if (!match) return content;
    try { return JSON.parse(match[0].replace(/,\s*([}\]])/g, "$1")); } catch { return content; }
  }
}

/** 解析整段报文并展开嵌套 content；不是 JSON 返回 null */
export function parseFormattedJson(text: unknown): any {
  try {
    const value = JSON.parse(String(text ?? ""));
    for (const message of value?.messages ?? []) if (typeof message.content === "string") message.content = parseEmbeddedJson(message.content);
    for (const choice of value?.choices ?? []) if (typeof choice.message?.content === "string") choice.message.content = parseEmbeddedJson(choice.message.content);
    return value;
  } catch { return null; }
}

/** 块诊断把完整记录放在 response.block；request 只是 {kind} 标记。 */
function blockRecord(record: DiagnosticBodies): any | null {
  const block = record.response?.block;
  return block && typeof block === "object" ? block : null;
}

/** 详情报文区：块记录显示 input / 完整块，普通记录仍读 request/response.body。 */
export function recordPayloadText(record: DiagnosticBodies, area: "request" | "response"): string {
  const block = blockRecord(record);
  if (block) {
    const value = area === "request" ? block.input ?? { kind: "translation_block" } : block;
    try { return JSON.stringify(value, null, 2); } catch { return ""; }
  }
  return String(area === "request" ? record.request?.body ?? "" : record.response?.body ?? "");
}

export function requestPayload(record: DiagnosticBodies): any {
  const block = blockRecord(record);
  if (block) return block.input ?? {};
  const body = parseFormattedJson(record.request?.body ?? "");
  const user = body?.messages?.find((message: { role?: string }) => message.role === "user");
  return typeof user?.content === "string" ? parseEmbeddedJson(user.content) : user?.content;
}

export function responsePayload(record: DiagnosticBodies): any {
  const block = blockRecord(record);
  if (block) return { items: Array.isArray(block.accepted) ? block.accepted : [] };
  const response = parseFormattedJson(record.response?.body ?? "")?.choices?.[0]?.message?.content;
  return typeof response === "string" ? parseEmbeddedJson(response) : response;
}

export interface NormalizedItem { id?: string; text?: string; ruby?: string; [field: string]: unknown }

function normalizeItem(item: unknown): NormalizedItem {
  const normalized: NormalizedItem = {};
  for (const [key, value] of Object.entries((item ?? {}) as Record<string, unknown>)) {
    const clean = key.replace(/[\W_]+/g, "").toLowerCase();
    if (clean === "id") normalized.id = String(value ?? "").trim();
    else if (["text", "translation", "content"].includes(clean)) normalized.text = String(value ?? "");
    else if (["ruby", "furigana"].includes(clean)) normalized.ruby = String(value ?? "");
    else normalized[key] = value;
  }
  return normalized;
}

export function normalizeItems(value: any): NormalizedItem[] {
  if (Array.isArray(value)) return value.map(normalizeItem);
  if (Array.isArray(value?.items)) return value.items.map(normalizeItem);
  if (value && typeof value === "object" && ("id" in value || "id/" in value)) return [normalizeItem(value)];
  return [];
}

export function normalizeReadings(value: any): Map<string, string> {
  const entries = value?.readings ?? value;
  if (Array.isArray(entries)) {
    return new Map(entries.filter((item) => item && typeof item.surface === "string" && typeof item.reading === "string")
      .map((item) => [item.surface as string, item.reading as string]));
  }
  if (entries && typeof entries === "object") {
    return new Map(Object.entries(entries).filter(([, reading]) => typeof reading === "string") as Array<[string, string]>);
  }
  return new Map();
}
