// [INPUT]: 共享字幕语言合同与设置写入器。
// [OUTPUT]: 返回字幕目标语言及保存、完成结果。
// [POS]: 引导页的字幕语言回退与完成标记写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { canonicalizeMyLanguage } from "../../../extension/src/settingsDefaults";
import type { StoredSettings, TargetLanguage } from "../../../extension/src/settingsTypes";

export interface WelcomeStorage {
  write(update: Partial<StoredSettings>): Promise<void>;
}

export function welcomeLanguage(
  stored: TargetLanguage | undefined,
  browserLanguage: string,
): TargetLanguage {
  return stored ?? canonicalizeMyLanguage(browserLanguage);
}

export async function saveWelcomeLanguage(
  storage: WelcomeStorage,
  language: TargetLanguage,
): Promise<boolean> {
  try {
    await storage.write({ myLanguage: language });
    return true;
  } catch {
    return false;
  }
}

export async function completeWelcome(
  storage: WelcomeStorage,
  options: { skipped: boolean; language: TargetLanguage; serviceSaved?: Promise<boolean> },
): Promise<boolean> {
  try {
    if (options.serviceSaved && !(await options.serviceSaved)) return false;
    await storage.write({ myLanguage: options.language, onboardingCompleted: true });
    return true;
  } catch {
    return false;
  }
}
