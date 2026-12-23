import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref, type WatchSource } from "vue";

export function useSegmentedIndicator(
  groupRef: Ref<HTMLElement | null>,
  watchSources: WatchSource[],
) {
  const indicatorStyle = ref<Record<string, string>>({ opacity: "0" });
  const indicatorReady = ref(false);
  const hasIndicator = ref(false);
  let ro: ResizeObserver | null = null;
  let rafId = 0;

  function measure() {
    const group = groupRef.value;
    if (!group) {
      hasIndicator.value = false;
      indicatorReady.value = false;
      indicatorStyle.value = { opacity: "0" };
      return;
    }
    const active = group.querySelector<HTMLElement>('[aria-pressed="true"], [aria-selected="true"]');
    if (!active) {
      hasIndicator.value = false;
      indicatorStyle.value = { opacity: "0" };
      return;
    }
    indicatorStyle.value = {
      transform: `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`,
      width: `${active.offsetWidth}px`,
      height: `${active.offsetHeight}px`,
      opacity: "1",
    };
    hasIndicator.value = true;
    if (!indicatorReady.value && typeof requestAnimationFrame !== "undefined") {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        indicatorReady.value = true;
      });
    }
  }

  function refreshIndicator() {
    void nextTick(() => {
      measure();
    });
  }

  function attachObserver() {
    ro?.disconnect();
    const group = groupRef.value;
    if (group && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => measure());
      ro.observe(group);
    }
  }

  watch(groupRef, () => {
    indicatorReady.value = false;
    attachObserver();
    refreshIndicator();
  });

  watch(watchSources, () => {
    refreshIndicator();
  }, { deep: false });

  onMounted(() => {
    attachObserver();
    refreshIndicator();
    if (typeof document !== "undefined" && "fonts" in document) {
      void document.fonts.ready.then(() => {
        measure();
      });
    }
  });

  onBeforeUnmount(() => {
    ro?.disconnect();
    if (rafId) cancelAnimationFrame(rafId);
  });

  return {
    indicatorStyle,
    indicatorReady,
    hasIndicator,
    refreshIndicator,
  };
}
