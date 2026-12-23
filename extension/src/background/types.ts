export type JsonObject = Record<string, unknown>;

/** 非 null 对象（数组同样通过，与历史 `typeof === "object"` 判定保持一致） */
export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null;
}

/** 仅当值本身是字符串时返回，否则回落到 fallback */
export function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
