import type { ApiKind, StreamMode, ModelParameters, NormalizedModelParameters, Provider, ProviderHeader, ProviderPendingSecrets } from "./settingsTypes";
import { DEFAULT_MODEL_PARAMETERS } from "./settingsDefaults";

export function normalizeProviderProtocol(value: { apiKind?: unknown; streamMode?: unknown }): { apiKind: ApiKind; streamMode: StreamMode } {
  return {
    apiKind: value.apiKind === "responses" ? "responses" : "chat_completions",
    streamMode: value.streamMode === "always" || value.streamMode === "never" ? value.streamMode : "auto",
  };
}

/** 仅保留显式 true 的待补秘密槽位标记；全部为空时返回 undefined。 */
export function normalizePendingSecrets(input: unknown): ProviderPendingSecrets | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const normalized: ProviderPendingSecrets = {};
  if (raw.credential === true) normalized.credential = true;
  if (raw.headers === true) normalized.headers = true;
  return normalized.credential || normalized.headers ? normalized : undefined;
}

/** storage 读入边界：补全协议、头、参数与待补秘密标记；UI 和后台写入前使用同一完整形状。 */
export function normalizeStoredProvider(stored: Provider): Provider {
  const headers = normalizeProviderHeaders(stored.headers);
  const parameters = normalizeModelParameters(stored.modelParameters);
  const pendingSecrets = normalizePendingSecrets(stored.pendingSecrets);
  const { pendingSecrets: _omitted, ...rest } = stored;
  return {
    ...rest,
    ...normalizeProviderProtocol(stored),
    headers: headers.ok ? headers.headers : [],
    modelParameters: parameters.ok ? parameters.parameters : { ...DEFAULT_MODEL_PARAMETERS },
    ...(pendingSecrets ? { pendingSecrets } : {}),
  };
}

export const HEADER_LIMITS = Object.freeze({ nameBytes: 128, valueBytes: 4096, rows: 16, totalBytes: 16 * 1024 });
export type HeaderErrorReason = "invalid_list" | "invalid_row" | "invalid_name" | "invalid_value" | "name_too_long" | "value_too_long"
  | "duplicate_name" | "forbidden_header" | "too_many_rows" | "total_too_large";
/** row 从 0 起，对应原输入行；null 表示整份列表错误。 */
export interface HeaderError { row: number | null; reason: HeaderErrorReason }
export type HeaderValidation = { ok: true; headers: ProviderHeader[] } | { ok: false; errors: HeaderError[] };
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const VALUE = /^[\x20-\x7e]*$/;
const FORBIDDEN: Readonly<Record<string, true>> = {
  host: true, cookie: true, cookie2: true, origin: true, "content-length": true, connection: true,
  "keep-alive": true, "transfer-encoding": true, te: true, trailer: true, upgrade: true, via: true,
  expect: true, date: true, dnt: true, "accept-charset": true, "accept-encoding": true, referer: true,
  "set-cookie": true, "x-http-method": true, "x-http-method-override": true, "x-method-override": true,
  authorization: true, "content-type": true,
};

export function normalizeProviderHeaders(input: unknown): HeaderValidation {
  if (input === undefined) return { ok: true, headers: [] };
  if (!Array.isArray(input)) return { ok: false, errors: [{ row: null, reason: "invalid_list" }] };
  const headers: ProviderHeader[] = [];
  const errors: HeaderError[] = [];
  const names = new Set<string>();
  let total = 0;
  let rows = 0;
  input.forEach((entry: unknown, row) => {
    if (typeof entry !== "object" || entry === null || !("name" in entry) || !("value" in entry)) {
      errors.push({ row, reason: "invalid_row" });
      return;
    }
    const { name, value } = entry;
    if (name === "" && value === "") return;
    rows++;
    if (typeof name !== "string" || !TOKEN.test(name)) {
      errors.push({ row, reason: "invalid_name" });
      return;
    }
    if (typeof value !== "string" || !VALUE.test(value)) {
      errors.push({ row, reason: "invalid_value" });
      return;
    }
    // 名称和值已经限定 ASCII；字节数等于字符串长度，合计不计 HTTP 序列化分隔符。
    if (name.length > HEADER_LIMITS.nameBytes) errors.push({ row, reason: "name_too_long" });
    if (value.length > HEADER_LIMITS.valueBytes) errors.push({ row, reason: "value_too_long" });
    const lower = name.toLowerCase();
    if (names.has(lower)) errors.push({ row, reason: "duplicate_name" });
    names.add(lower);
    if (Object.hasOwn(FORBIDDEN, lower) || lower.startsWith("access-control-request-") || lower.startsWith("proxy-") || lower.startsWith("sec-")) {
      errors.push({ row, reason: "forbidden_header" });
    }
    total += name.length + value.length;
    headers.push({ name: lower, value });
  });
  if (rows > HEADER_LIMITS.rows) errors.push({ row: null, reason: "too_many_rows" });
  if (total > HEADER_LIMITS.totalBytes) errors.push({ row: null, reason: "total_too_large" });
  return errors.length ? { ok: false, errors } : { ok: true, headers };
}

export type UserAgentTransport = "fetch" | "dnr" | "unsupported" | "unknown";
export type BuiltProviderHeaders =
  | { ok: true; headers: Record<string, string>; userAgent: string | null }
  | { ok: false; reason: "headers_unsupported" };
interface ProviderHeaderBuildOptions { method: "GET" | "POST"; credential: string; userAgentTransport: UserAgentTransport }
/** 只合成已校验快照；fetch 模式不会拒绝 UA，其他模式保持能力边界。GET 不加 JSON Content-Type。 */
export function buildProviderHeaders(custom: readonly ProviderHeader[], options: ProviderHeaderBuildOptions & { userAgentTransport: "fetch" }): Extract<BuiltProviderHeaders, { ok: true }>;
export function buildProviderHeaders(custom: readonly ProviderHeader[], options: ProviderHeaderBuildOptions): BuiltProviderHeaders;
export function buildProviderHeaders(custom: readonly ProviderHeader[], options: ProviderHeaderBuildOptions): BuiltProviderHeaders {
  const headers: Record<string, string> = {};
  let userAgent: string | null = null;
  for (const { name, value } of custom) {
    if (name === "user-agent") {
      if (options.userAgentTransport === "unsupported" || options.userAgentTransport === "unknown") return { ok: false, reason: "headers_unsupported" };
      if (options.userAgentTransport === "dnr") { userAgent = value; continue; }
    }
    // defineProperty 保留合法的 __proto__ token，避免对象原型 setter 吞掉请求头。
    Object.defineProperty(headers, name, { value, enumerable: true, writable: true, configurable: true });
  }
  const credential = options.credential.trim();
  if (credential) headers.authorization = `Bearer ${credential}`;
  if (options.method === "POST") headers["content-type"] = "application/json";
  return { ok: true, headers, userAgent };
}

export type ModelParameterName = keyof ModelParameters;
export interface ModelParameterError { field: ModelParameterName | null; reason: "invalid_parameters" | "unsupported_parameter" | "invalid_number" | "out_of_range" }
export type ModelParameterValidation =
  | { ok: true; parameters: ModelParameters; requestParameters: NormalizedModelParameters }
  | { ok: false; errors: ModelParameterError[] };
const PARAMETER_NAMES: readonly ModelParameterName[] = ["temperature", "top_p", "max_tokens"];
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** undefined 补缺省；null、空串或纯空白表示显式不发送。字符串只接受十进制数字，不接受 hex / 布尔值。 */
export function normalizeModelParameters(input: unknown): ModelParameterValidation {
  if (input === undefined) return { ok: true, parameters: { ...DEFAULT_MODEL_PARAMETERS }, requestParameters: { temperature: DEFAULT_MODEL_PARAMETERS.temperature } };
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, errors: [{ field: null, reason: "invalid_parameters" }] };
  const raw = input as Record<string, unknown>;
  const parameters: ModelParameters = { temperature: null, top_p: null, max_tokens: null };
  const requestParameters: NormalizedModelParameters = {};
  const errors: ModelParameterError[] = [];
  if (Object.keys(raw).some((key) => !PARAMETER_NAMES.includes(key as ModelParameterName))) errors.push({ field: null, reason: "unsupported_parameter" });
  for (const field of PARAMETER_NAMES) {
    const value = raw[field] === undefined ? DEFAULT_MODEL_PARAMETERS[field] : raw[field];
    if (value === null || (typeof value === "string" && value.trim() === "")) continue;
    if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !DECIMAL.test(value.trim()))) {
      errors.push({ field, reason: "invalid_number" });
      continue;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) { errors.push({ field, reason: "invalid_number" }); continue; }
    const valid = field === "temperature" ? number >= 0 && number <= 2
      : field === "top_p" ? number > 0 && number <= 1 : Number.isInteger(number) && number >= 1;
    if (!valid) { errors.push({ field, reason: "out_of_range" }); continue; }
    parameters[field] = number;
    requestParameters[field] = number;
  }
  return errors.length ? { ok: false, errors } : { ok: true, parameters, requestParameters };
}

/** 已规范化参数按固定字段顺序生成无碰撞 JSON 摘要；空值不发送也不入键，头从不参与。 */
export function modelParametersKey(parameters: NormalizedModelParameters): string {
  const ordered: NormalizedModelParameters = {};
  for (const field of PARAMETER_NAMES) if (parameters[field] !== undefined) ordered[field] = parameters[field];
  return JSON.stringify(ordered);
}
