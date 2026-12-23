import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { clearDailyUsageSummary, getDailyUsageSummary } from "@/lib/runtime";
import type { DailyUsageRow } from "../../../../extension/src/diagnosticsTypes";

export function useDailyUsage() {
  const rows = shallowRef<DailyUsageRow[]>([]);
  const loading = ref(false);
  const readFailed = ref(false);
  const clearing = ref(false);
  let alive = false;
  let epoch = 0;

  function invalidateRead(): void {
    epoch++;
    loading.value = false;
  }

  async function refresh(): Promise<void> {
    if (!alive || document.hidden || loading.value || clearing.value) return;
    const mine = ++epoch;
    loading.value = true;
    try {
      const result = await getDailyUsageSummary();
      if (mine !== epoch || document.hidden) return;
      if (result.ok && Array.isArray(result.rows)) {
        rows.value = result.rows;
        readFailed.value = false;
      } else {
        readFailed.value = true;
      }
    } catch {
      if (mine === epoch && !document.hidden) readFailed.value = true;
    } finally {
      if (mine === epoch) loading.value = false;
    }
  }

  async function clearAll(): Promise<boolean> {
    if (!alive || document.hidden || clearing.value) return false;
    invalidateRead();
    clearing.value = true;
    let cleared = false;
    try {
      const result = await clearDailyUsageSummary();
      if (!alive || !result.ok) return false;
      cleared = true;
      rows.value = [];
      readFailed.value = false;
      return true;
    } catch {
      return false;
    } finally {
      clearing.value = false;
      if (cleared) void refresh();
    }
  }

  function onVisibility(): void {
    if (document.hidden) invalidateRead();
    else void refresh();
  }

  onMounted(() => {
    alive = true;
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refresh);
    void refresh();
  });
  onBeforeUnmount(() => {
    alive = false;
    invalidateRead();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", refresh);
  });

  return { rows, loading, readFailed, clearing, refresh, clearAll };
}
