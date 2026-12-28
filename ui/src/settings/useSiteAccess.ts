// [INPUT]: 站点注册表、宿主授权、动态注册结果与站点偏好写入器。
// [OUTPUT]: 提供站点列表、真实授权与启用状态、单站操作及失败提示。
// [POS]: 引导和字幕设置共用站点状态。后台回包决定状态标签。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { onMounted, onUnmounted, ref, shallowRef } from "vue";
import { listSites } from "../../../extension/src/siteRegistry";
import {
  authorizeAndEnableSite, readSiteAccess, requestSiteAccess, revokeSiteAccess,
  setOptionalSiteEnabled, syncSiteAccess, watchSiteAccess, type SiteAccessResult,
} from "./settingsBridge";

const STATUS = {
  allowed: { key: "subtitlesSiteAllowed", variant: "success" },
  denied: { key: "subtitlesSiteDenied", variant: "warning" },
  unknown: { key: "subtitlesSiteUnknown", variant: "warning" },
  loading: { key: "subtitlesSiteLoading", variant: "neutral" },
  "read-failure": { key: "subtitlesSiteReadFailure", variant: "error" },
  dynamic: { key: "subtitlesSiteEnabled", variant: "success" },
  disabled: { key: "subtitlesSiteDisabled", variant: "neutral" },
  unavailable: { key: "subtitlesSiteUnavailable", variant: "error" },
} as const;

export function useSiteAccess(setEnabled = setOptionalSiteEnabled) {
  const sites = listSites({ registration: "static" }).map(({ id, name }) => ({ id, label: name }));
  const optionalSites = listSites({ registration: "optional" }).map(({ id, name, matches }) => ({
    id, label: name, hosts: matches.map((match) => new URL(match).hostname).join(", "),
  }));
  const snapshot = shallowRef<SiteAccessResult>();
  const pending = ref<string | null>(null);
  const error = ref<{ id: string; key: string } | null>(null);
  let revision = 0;
  function statusOf(id: string): keyof typeof STATUS {
    if (!snapshot.value) return "loading";
    if (!snapshot.value.ok) return "read-failure";
    const entry = snapshot.value.sites[id];
    if (!entry) return "unknown";
    if (!entry.granted) return "denied";
    if (sites.some((site) => site.id === id)) return "allowed";
    if (entry.registration === "dynamic" || entry.registration === "disabled") return entry.registration;
    return "unavailable";
  }
  function granted(id: string): boolean {
    return snapshot.value?.ok === true && snapshot.value.sites[id]?.granted === true;
  }
  async function readAccess(sync = false): Promise<SiteAccessResult> {
    const token = ++revision;
    const result = await (sync ? syncSiteAccess() : readSiteAccess());
    if (token === revision) {
      snapshot.value = result;
      if (result.ok && error.value?.key === "subtitlesSiteRevokeFailed" && result.sites[error.value.id]?.granted === false) {
        error.value = null;
      }
    }
    return result;
  }

  async function change(id: string, operation: () => Promise<void>): Promise<void> {
    if (pending.value) return;
    pending.value = id;
    error.value = null;
    try {
      await operation();
    } catch {
      error.value = { id, key: "commonActionFailed" };
      await readAccess();
    } finally {
      pending.value = null;
    }
  }
  function allow(id: string) {
    return change(id, async () => {
      const result = await requestSiteAccess(id);
      await readAccess(result === "granted");
    });
  }
  function authorize(id: string) {
    return change(id, async () => {
      let synced = false;
      const result = await authorizeAndEnableSite(id, setEnabled, () => {
        synced = true;
        return readAccess(true);
      });
      if (!synced) await readAccess();
      if (result === "unsupported" || (result === "failed" && statusOf(id) === "disabled")) {
        error.value = { id, key: "commonActionFailed" };
      }
    });
  }
  function toggle(id: string, enabled: boolean) {
    return change(id, async () => {
      if (!await setEnabled(id, enabled)) error.value = { id, key: "commonActionFailed" };
      await readAccess(true);
    });
  }
  function revoke(id: string) {
    return change(id, async () => {
      const removed = await revokeSiteAccess(id);
      const result = await readAccess(true);
      // 更宽的站点授权仍可覆盖刚移除的域名。先核对实际许可再更新偏好。
      if (!removed || !result.ok || result.sites[id]?.granted !== false) {
        error.value = { id, key: "subtitlesSiteRevokeFailed" };
      } else if (!await setEnabled(id, false)) {
        error.value = { id, key: "commonActionFailed" };
      }
    });
  }
  let stopWatching: (() => void) | undefined;
  onMounted(() => {
    stopWatching = watchSiteAccess(() => { void readAccess(); });
    void readAccess();
  });
  onUnmounted(() => {
    stopWatching?.();
    revision++;
  });
  return { sites, optionalSites, pending, error, STATUS, statusOf, granted, readAccess, allow, authorize, toggle, revoke };
}
