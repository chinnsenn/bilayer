/**
 * [INPUT]: Shared provider presets and the settings translator.
 * [OUTPUT]: Localized template picker and blank model drafts.
 * [POS]: Projects provider template identity into the service wizard.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { TFunction } from "i18next";
import {
  CUSTOM_PRESET, LOCAL_ENDPOINT, PRESETS, PRESET_ORDER, presetName, type ProviderPreset,
} from "../../../../extension/src/providerPresets";
export { isLocalCostEndpoint, providerCostInfo, providerEndpointLabel } from "../../../../extension/src/providerPresets";


export interface TemplateEntry {
  id: string;
  /** 已翻译的展示名；自定义没有预填名，展示用 presetCustom */
  label: string;
  endpoint: string;
  isCustom: boolean;
}


/** 六个预设按固定顺序，自定义永远最后 */
export function templateList(t?: TFunction): TemplateEntry[] {
  const entries: { preset: ProviderPreset; isCustom: boolean }[] =
    PRESET_ORDER.map((id) => ({ preset: PRESETS[id], isCustom: false }));
  entries.push({ preset: CUSTOM_PRESET, isCustom: true });
  return entries.map(({ preset, isCustom }) => ({
    id: preset.id,
    label: isCustom ? (t?.(preset.nameKey ?? "presetCustom") ?? "Custom") : presetName(preset, t),
    endpoint: preset.endpoint,
    isCustom,
  }));
}

/** 模板 -> 草稿字段（不含 id 与凭证）。自定义不预填 */
export function draftFromTemplate(entry: TemplateEntry): { name: string; endpoint: string; model: string; templateId: string } {
  return {
    name: entry.isCustom ? "" : entry.label,
    endpoint: entry.endpoint,
    model: "",
    templateId: entry.id,
  };
}


/** 本地服务（Ollama 精确端点）无需凭证；其余端点必须有凭证才能列模型/测试 */
export function isKeylessEndpoint(endpoint: string): boolean {
  return endpoint === LOCAL_ENDPOINT;
}
