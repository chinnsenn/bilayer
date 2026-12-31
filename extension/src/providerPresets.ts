/**
 * [INPUT]: Provider protocol paths and built-in service addresses.
 * [OUTPUT]: Endpoint-only presets, blank drafts, endpoint display and pricing helpers.
 * [POS]: Shared service template identity for settings and the background runtime.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { API_KINDS, apiKindEndpointSuffix } from "./providerProtocol";
import { hasUrlCredentials } from "./urlSafety";

export interface ProviderPreset {
  id: string;
  nameKey: string | null;
  name: string;
  endpoint: string;
}

export interface ProviderDraft {
  name: string;
  endpoint: string;
  model: string;
  credential: string;
  templateId: string;
}


// name 与 nameKey 二选一：有 nameKey 的预设名称随界面语言变化，其余为品牌专名
const PRESETS = Object.freeze({
  openai: Object.freeze({
    id: "openai",
    nameKey: null,
    name: "OpenAI",
    endpoint: "",
  }),
  deepseek: Object.freeze({
    id: "deepseek",
    nameKey: null,
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/v1/chat/completions",
  }),
  openrouter: Object.freeze({
    id: "openrouter",
    nameKey: null,
    name: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
  }),
  groq: Object.freeze({
    id: "groq",
    nameKey: null,
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
  }),
  siliconflow: Object.freeze({
    id: "siliconflow",
    nameKey: null,
    name: "SiliconFlow",
    endpoint: "https://api.siliconflow.cn/v1/chat/completions",
  }),
  ollama: Object.freeze({
    id: "ollama",
    nameKey: null,
    name: "Ollama",
    endpoint: "http://localhost:11434/v1/chat/completions",
  })
});

// 模板选择器的展示顺序；自定义永远排在最后
const PRESET_ORDER = Object.freeze(["openai", "deepseek", "openrouter", "groq", "siliconflow", "ollama"] as const);

// 自定义不预填任何内容：名称由用户填，端点必填
const CUSTOM_PRESET = Object.freeze({
  id: "custom",
  nameKey: "presetCustom",
  name: "",
  endpoint: "",
});

const OPENAI_DEFAULT_ENDPOINT = "https://api.openai.com/v1/chat/completions";

export const MODEL_PRICING_COMPARE_URL = "https://modelpricing.ai/compare";

export interface ProviderCostInfo {
  kind: "none" | "local" | "provider";
  pricingUrl: typeof MODEL_PRICING_COMPARE_URL;
}

export function isLocalCostEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== "string") return false;
  try {
    const url = new URL(endpoint.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (hasUrlCredentials(url)) return false;
    const hostname = url.hostname.toLowerCase();
    return hostname === "localhost" || /^127(?:\.\d+){3}$/.test(hostname) || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function providerCostInfo(provider: { endpoint?: unknown } | null): ProviderCostInfo {
  const kind = !provider ? "none" : isLocalCostEndpoint(provider.endpoint) ? "local" : "provider";
  return { kind, pricingUrl: MODEL_PRICING_COMPARE_URL };
}

// 卡片显示基础地址：已存端点去掉所选协议的请求路径后缀，空端点回落到模板默认；界面不拼请求路径
function providerEndpointLabel(endpoint: unknown, templateId: unknown): string {
  const value = typeof endpoint === "string" ? endpoint.trim() : "";
  const base = value || (templateId === "openai" ? OPENAI_DEFAULT_ENDPOINT : "");
  if (!base) return "";
  const suffix = API_KINDS.map(apiKindEndpointSuffix).find((candidate) => base.endsWith(candidate));
  return suffix ? base.slice(0, -suffix.length) : base;
}

// 本地服务（Ollama）免密钥的判定依据：只认这个精确端点，与后台就绪规则一致
const LOCAL_ENDPOINT = PRESETS.ollama.endpoint;

// translate 缺省时退回 name，保证无 i18n 环境（测试、后台）也得到可读名称
function presetName(preset: ProviderPreset, translate?: (key: string) => string): string {
  if (preset.nameKey && typeof translate === "function") {
    const text = translate(preset.nameKey);
    if (text && text !== preset.nameKey) return text;
  }
  return preset.name;
}

// 模板 -> 服务草稿（不含 id 与凭证；调用方补 id，凭证单独走保存流程）
function createProviderFromPreset(preset: ProviderPreset, translate?: (key: string) => string): ProviderDraft {
  return {
    name: presetName(preset, translate),
    endpoint: preset.endpoint,
    model: "",
    credential: "",
    templateId: preset.id
  };
}


export {
  PRESETS,
  PRESET_ORDER,
  CUSTOM_PRESET,
  LOCAL_ENDPOINT,
  presetName,
  providerEndpointLabel,
  createProviderFromPreset
};
