/**
 * [INPUT]: 服务协议、模型参数归一化与运行时诊断分类。
 * [OUTPUT]: 导出服务健康态合同、脱敏配置指纹、类型守卫与失败投影转换。
 * [POS]: 后台、播放页与设置页共享的 AI 服务健康单一契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { DiagnosticFailureClassification } from "./diagnosticsTypes";
import { modelParametersKey, normalizeModelParameters, normalizeProviderHeaders, normalizeProviderProtocol } from "./providerHeaders";
import { defaultEndpoint } from "./providerProtocol";
import type { ApiKind, StreamMode } from "./settingsTypes";

export type ProviderHealthStatus = "unknown" | "healthy" | "rate_limited" | "blocked";
export type ProviderHealthFailureClassification = Extract<DiagnosticFailureClassification, "rate_limit" | "user_action">;

export interface ProviderHealthEntry {
  providerId: string;
  fingerprint: string;
  status: ProviderHealthStatus;
  reason: string | null;
  retryAt: number | null;
  batchId: string | null;
  updatedAt: number;
  revision: number;
}

export interface ProviderHealthSnapshot {
  bootId: string;
  revision: number;
  entries: Record<string, ProviderHealthEntry>;
}

export interface ProviderHealthMessage {
  type: "BILAYER_PROVIDER_HEALTH_CHANGED";
  snapshot: ProviderHealthSnapshot;
}

export interface ProviderHealthFailure {
  classification: ProviderHealthFailureClassification;
  reason: string;
  batchId?: string;
  retryAt?: number;
}

export interface ProviderFingerprintInput {
  apiKind?: ApiKind | unknown;
  streamMode?: StreamMode | unknown;
  endpoint?: unknown;
  model?: unknown;
  credential?: unknown;
  headers?: unknown;
  modelParameters?: unknown;
}

export const PROVIDER_HEALTH_CHANGED = "BILAYER_PROVIDER_HEALTH_CHANGED" as const;

const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x050c5d1f;
const FNV_PRIME_A = 0x01000193;
const FNV_PRIME_B = 0x010001b3;

function hashString(input: string): string {
  let a = FNV_OFFSET_A;
  let b = FNV_OFFSET_B;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    a = Math.imul(a ^ code, FNV_PRIME_A);
    b = Math.imul(b ^ ((code << 1) | (i & 1)), FNV_PRIME_B);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

function normalizedHeadersDigest(input: unknown): string {
  const checked = normalizeProviderHeaders(input);
  if (!checked.ok) return "invalid";
  const canonical = checked.headers
    .map((header) => [header.name.toLowerCase(), header.value] as const)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return hashString(JSON.stringify(canonical));
}

function normalizedParametersKey(input: unknown): string {
  const checked = normalizeModelParameters(input);
  return checked.ok ? modelParametersKey(checked.requestParameters) : "invalid";
}

/** 同步生成不包含明文凭据与头值的稳定配置指纹。 */
export function providerConfigFingerprint(provider: ProviderFingerprintInput): string {
  const protocol = normalizeProviderProtocol(provider);
  const rawEndpoint = typeof provider.endpoint === "string" ? provider.endpoint.trim() : "";
  const endpoint = rawEndpoint || defaultEndpoint(protocol.apiKind);
  const model = typeof provider.model === "string" ? provider.model.trim() : "";
  const credentialHash = typeof provider.credential === "string" ? hashString(provider.credential) : "invalid";
  const headersHash = normalizedHeadersDigest(provider.headers);
  const parametersKey = normalizedParametersKey(provider.modelParameters);
  return hashString(JSON.stringify({
    endpoint,
    apiKind: protocol.apiKind,
    streamMode: protocol.streamMode,
    model,
    parametersKey,
    headersHash,
    credentialHash,
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isProviderHealthStatus(value: unknown): value is ProviderHealthStatus {
  return value === "unknown" || value === "healthy" || value === "rate_limited" || value === "blocked";
}

export function isProviderHealthEntry(value: unknown): value is ProviderHealthEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.providerId === "string" && value.providerId.length > 0 && value.providerId.length <= 48 &&
    typeof value.fingerprint === "string" && value.fingerprint.length > 0 &&
    isProviderHealthStatus(value.status) &&
    (value.reason === null || typeof value.reason === "string") &&
    (value.retryAt === null || (typeof value.retryAt === "number" && Number.isFinite(value.retryAt))) &&
    (value.batchId === null || typeof value.batchId === "string") &&
    typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) &&
    isNonNegativeInt(value.revision)
  );
}

export function isProviderHealthSnapshot(value: unknown): value is ProviderHealthSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.bootId !== "string" || !value.bootId || !isNonNegativeInt(value.revision)) return false;
  if (!isRecord(value.entries)) return false;
  for (const [providerId, entry] of Object.entries(value.entries)) {
    if (!isProviderHealthEntry(entry) || entry.providerId !== providerId) return false;
  }
  return true;
}

export function providerHealthToFailure(entry: ProviderHealthEntry | null | undefined, nowMs = Date.now()): ProviderHealthFailure | null {
  if (!entry) return null;
  if (entry.status === "blocked") {
    return {
      classification: "user_action",
      reason: entry.reason ?? "configuration",
      ...(entry.batchId ? { batchId: entry.batchId } : {}),
    };
  }
  if (entry.status === "rate_limited" && (entry.retryAt === null || entry.retryAt > nowMs)) {
    return {
      classification: "rate_limit",
      reason: entry.reason ?? "rate_limit",
      ...(entry.batchId ? { batchId: entry.batchId } : {}),
      ...(entry.retryAt !== null ? { retryAt: entry.retryAt } : {}),
    };
  }
  return null;
}

export function isNewerProviderHealthSnapshot(
  current: { bootId: string; revision: number } | null | undefined,
  incoming: { bootId: string; revision: number },
): boolean {
  if (!current || current.bootId !== incoming.bootId) return true;
  return incoming.revision > current.revision;
}
