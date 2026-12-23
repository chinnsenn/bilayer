import { TAB_DEADLINE_MS, withDeadline } from "./deadline";

/** 设置页相对扩展根的路径：WXT unlisted page，产物为 settings.html */
export const SETTINGS_PATH = "settings.html";

type Api = any;
const api = (): Api | undefined => (globalThis as { browser?: Api; chrome?: Api }).browser ?? (globalThis as { chrome?: Api }).chrome;

export function settingsUrl(): string {
  return api()?.runtime?.getURL?.(SETTINGS_PATH) ?? "settings.html";
}

export async function returnToSettings(): Promise<void> {
  const url = settingsUrl();
  const rt = api();
  const navigated = new Promise<boolean>((resolve) => {
    if (!rt?.tabs?.getCurrent || !rt.tabs.update) { resolve(false); return; }
    const fail = () => resolve(false);
    try {
      let handled = false; // 回调与 Promise 两种形态先到先得，避免重复 update
      const onCurrent = (tab: { id?: number } | undefined) => {
        if (handled) return;
        handled = true;
        if (!tab || !Number.isInteger(tab.id)) { fail(); return; }
        try {
          const updated = rt.tabs.update(tab.id, { url }, () => resolve(!rt.runtime?.lastError));
          if (updated && typeof updated.then === "function") updated.then(() => resolve(true), fail);
        } catch { fail(); }
      };
      const pending = rt.tabs.getCurrent(onCurrent);
      if (pending && typeof pending.then === "function") pending.then(onCurrent, fail);
    } catch { fail(); }
  });
  if (!(await withDeadline(navigated, TAB_DEADLINE_MS, false))) globalThis.location?.assign(url);
}
