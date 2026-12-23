import type { StoredSettings } from "../../../extension/src/settingsTypes";

export function applyUpdate(settings: StoredSettings, update: Partial<StoredSettings>): StoredSettings {
  return { ...settings, ...update };
}

/** 保存失败时：返回把 update 涉及的每个字段还原为 before 值的完整回滚集合 */
export function revertOnFailure(
  before: StoredSettings, update: Partial<StoredSettings>,
): Partial<StoredSettings> {
  const revert: Record<string, unknown> = {};
  for (const key of Object.keys(update)) revert[key] = before[key as keyof StoredSettings];
  return revert as Partial<StoredSettings>;
}

/** 保存；失败则返回原设置，不留半次交换 */
export async function commitUpdate(
  settings: StoredSettings,
  update: Partial<StoredSettings>,
  save: (update: Partial<StoredSettings>) => Promise<void>,
): Promise<{ ok: boolean; settings: StoredSettings }> {
  try {
    await save(update);
    return { ok: true, settings: applyUpdate(settings, update) };
  } catch {
    return { ok: false, settings: applyUpdate(applyUpdate(settings, update), revertOnFailure(settings, update)) };
  }
}

export interface GenerationFence {
  issue(): number;
  isCurrent(token: number): boolean;
}

/** 每次 issue 使此前的 token 失效，用于丢弃过时回包 */
export function createGenerationFence(): GenerationFence {
  let current = 0;
  return { issue: () => ++current, isCurrent: (token) => token === current };
}
