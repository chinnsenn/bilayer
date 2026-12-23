import { normalizeAppearanceEdit } from "../appearanceEdit";
import type { JsonObject } from "./types";

export interface AppearanceService {
  apply(message: JsonObject): Promise<JsonObject>;
}

export function createAppearanceService({ runtime }: { runtime: typeof chrome }): AppearanceService {
  function apply(message: JsonObject): Promise<JsonObject> {
    const edit = normalizeAppearanceEdit(message.edit);
    if (!edit) return Promise.resolve({ ok: false, errorCode: "invalid_edit" });
    return new Promise((resolve) => {
      try {
        runtime.storage.local.set({ [edit.key]: edit.value }, () => {
          if (runtime.runtime.lastError) resolve({ ok: false, errorCode: "storage_unavailable" });
          else resolve({ ok: true });
        });
      } catch {
        resolve({ ok: false, errorCode: "storage_unavailable" });
      }
    });
  }
  return { apply };
}
