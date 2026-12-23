import type { TFunction } from "i18next";
import * as providerPresets from "../../../../extension/src/providerPresets";


/** providerPresets.ts 的窄接口：预设对象按有限键定义，按界面实际使用的字段收口一次 */
interface PresetModule {
  PRESETS: Readonly<Record<string, BilayerProviderPreset>>;
  PRESET_ORDER: readonly string[];
  CUSTOM_PRESET: BilayerProviderPreset;
  LOCAL_ENDPOINT: string;
  presetName(preset: BilayerProviderPreset, t?: (key: string) => string): string;
  isLocalCostEndpoint(endpoint: unknown): boolean;
  providerEndpointLabel(endpoint: unknown, templateId: unknown): string;
}
interface BilayerProviderPreset {
  id: string;
  /** 有值时名称随界面语言变化，由使用方经 i18n 翻译；null 表示品牌专名 */
  nameKey: string | null;
  name: string;
  endpoint: string;
  model: string;
  models: readonly string[];
}

const presets = providerPresets as unknown as PresetModule;


export interface TemplateEntry {
  id: string;
  /** 已翻译的展示名；自定义没有预填名，展示用 presetCustom */
  label: string;
  endpoint: string;
  model: string;
  models: readonly string[];
  isCustom: boolean;
}


/** 六个预设按固定顺序，自定义永远最后 */
export function templateList(t?: TFunction): TemplateEntry[] {
  const entries = presets.PRESET_ORDER.map((id) => ({ preset: presets.PRESETS[id], isCustom: false }));
  entries.push({ preset: presets.CUSTOM_PRESET, isCustom: true });
  return entries.map(({ preset, isCustom }) => ({
    id: preset.id,
    label: isCustom ? (t?.(preset.nameKey ?? "presetCustom", { defaultValue: "自定义" }) ?? "自定义") : presets.presetName(preset, t),
    endpoint: preset.endpoint,
    model: preset.model,
    models: preset.models,
    isCustom,
  }));
}

/** 模板 -> 草稿字段（不含 id 与凭证）。自定义不预填 */
export function draftFromTemplate(entry: TemplateEntry): { name: string; endpoint: string; model: string; templateId: string } {
  return {
    name: entry.isCustom ? "" : entry.label,
    endpoint: entry.endpoint,
    model: entry.model,
    templateId: entry.id,
  };
}


/** 本地服务（Ollama 精确端点）无需凭证；其余端点必须有凭证才能列模型/测试 */
export function isKeylessEndpoint(endpoint: string): boolean {
  return endpoint === presets.LOCAL_ENDPOINT;
}
export const isLocalCostEndpoint = presets.isLocalCostEndpoint;
/** 卡片上的端点：空端点按模板默认地址显示，界面不自己拼官方地址 */
export const providerEndpointLabel = presets.providerEndpointLabel;

export const providerCostInfo = providerPresets.providerCostInfo;
