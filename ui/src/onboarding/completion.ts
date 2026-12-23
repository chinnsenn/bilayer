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
