import type { ApiKind, StreamMode } from "../settingsTypes";
import { apiKindEndpointSuffix, endpointMatchesApiKind } from "../providerProtocol";
import { normalizeModelParameters } from "../providerHeaders";
import { isRecord } from "./types";

export function modelsUrl(endpoint: string, apiKind: ApiKind = "chat_completions"): string {
  if (!endpointMatchesApiKind(endpoint, apiKind)) throw new Error("endpoint_mismatch");
  const url = new URL(endpoint);
  url.pathname = url.pathname.slice(0, -apiKindEndpointSuffix(apiKind).length) + "/models";
  return url.href;
}

/** OpenAI 推理与 GPT-5 系列在 Chat Completions 端点要求 max_completion_tokens（含 OpenRouter 等 `openai/` 前缀）。 */
export function usesMaxCompletionTokens(model: string): boolean {
  const bare = model.trim().replace(/^openai\//i, "");
  return /^(?:o1|o3|o4|gpt-5)(?:[-.]|$)/i.test(bare);
}

export function buildProviderRequestBody({ apiKind, model, systemInstruction, userPayload, stream, parameters, includeUsage = false }: {
  apiKind: ApiKind; model: string; systemInstruction: string; userPayload: unknown; stream: boolean; parameters?: unknown; includeUsage?: boolean;
}): string {
  const normalized = normalizeModelParameters(parameters);
  if (!normalized.ok) throw new Error("invalid_model_parameters");
  const { temperature, top_p, max_tokens } = normalized.requestParameters;
  const input = JSON.stringify(userPayload);
  return JSON.stringify({
    model,
    ...(apiKind === "responses" ? { instructions: systemInstruction, input } : {
      messages: [{ role: "system", content: systemInstruction }, { role: "user", content: input }],
    }),
    ...(stream ? { stream: true } : {}),
    ...(apiKind === "chat_completions" && stream && includeUsage ? { stream_options: { include_usage: true } } : {}),
    temperature, top_p,
    ...(apiKind === "responses"
      ? { max_output_tokens: max_tokens }
      : usesMaxCompletionTokens(model)
        ? { max_completion_tokens: max_tokens }
        : { max_tokens }),
  });
}

export function requestsStream(streamMode: StreamMode): boolean {
  return streamMode !== "never";
}
export function shouldFallbackToNonStreaming({ streamMode, status, body, receivedDelta }: {
  streamMode: StreamMode; status: number; body: string; receivedDelta: boolean;
}): boolean {
  return streamMode === "auto" && (status === 400 || status === 422) && !receivedDelta &&
    /stream/i.test(body) && /(unsupported|not support|invalid|unknown|not allowed)/i.test(body);
}
/** Only retry a Chat stream without usage when a 400/422 explicitly rejects that parameter. */
export function rejectsChatUsageOption({ apiKind, status, body, stream, included }: {
  apiKind: ApiKind; status: number; body: string; stream: boolean; included: boolean;
}): boolean {
  return apiKind === "chat_completions" && stream && included && (status === 400 || status === 422) &&
    /stream_options|include_usage/i.test(body) &&
    /unsupported|not support|unrecognized|unknown|not allowed|unexpected/i.test(body);
}

export type CompletionText = { ok: true; text: string; usage?: TokenUsage } | { ok: false; reason: "invalid_json" | "missing_text"; usage?: TokenUsage };
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}
/** Only provider-reported non-negative safe integer token counters are retained. */
export function normalizeTokenUsage(apiKind: ApiKind, value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null;
  const input = value[apiKind === "responses" ? "input_tokens" : "prompt_tokens"];
  const output = value[apiKind === "responses" ? "output_tokens" : "completion_tokens"];
  const total = value.total_tokens;
  const usage: TokenUsage = {};
  if (Number.isSafeInteger(input) && Number(input) >= 0) usage.inputTokens = Number(input);
  if (Number.isSafeInteger(output) && Number(output) >= 0) usage.outputTokens = Number(output);
  if (Number.isSafeInteger(total) && Number(total) >= 0) usage.totalTokens = Number(total);
  return Object.keys(usage).length ? usage : null;
}
export function extractCompletionText(apiKind: ApiKind, body: string): CompletionText {
  let value: unknown;
  try { value = JSON.parse(body); }
  catch { return { ok: false, reason: "invalid_json" }; }
  if (!isRecord(value)) return { ok: false, reason: "missing_text" };
  const usage = normalizeTokenUsage(apiKind, value.usage);
  let text: unknown;
  if (apiKind === "chat_completions") {
    const choice: unknown = Array.isArray(value.choices) ? value.choices[0] : undefined;
    text = isRecord(choice) && isRecord(choice.message) ? choice.message.content : undefined;
  } else {
    text = value.output_text;
    if (text === undefined && Array.isArray(value.output)) {
      const parts: string[] = [];
      for (const output of value.output) {
        if (!isRecord(output) || !Array.isArray(output.content)) continue;
        for (const content of output.content) {
          if (isRecord(content) && content.type === "output_text" && typeof content.text === "string") parts.push(content.text);
        }
      }
      if (parts.length) text = parts.join("");
    }
  }
  return typeof text === "string" && text.length > 0
    ? { ok: true, text, ...(usage ? { usage } : {}) }
    : { ok: false, reason: "missing_text", ...(usage ? { usage } : {}) };
}
