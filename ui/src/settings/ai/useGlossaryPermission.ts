// [INPUT]: Enabled glossary sources, optional permissions and browser permission change events.
// [OUTPUT]: Per-source authorization, partial availability and batched user-gesture permission requests.
// [POS]: Shared permission boundary for the AI setting and full glossary page; saved terms stay usable.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { GLOSSARY_SOURCE_ORIGINS, GLOSSARY_DEFAULT_SOURCES, GLOSSARY_SOURCES, type GlossarySource } from '../../../../extension/src/glossary';
import { callExtension } from '../../lib/runtime';
import { requestOriginsPermission } from '../services/permissions';

export function useGlossaryPermission(sources: () => readonly GlossarySource[] = () => GLOSSARY_DEFAULT_SOURCES) {
  const bySource = ref<Partial<Record<GlossarySource, boolean>>>({});
  const requesting = ref(false);
  const denied = ref(false);
  const unavailableSources = computed(() => sources().filter((source) => bySource.value[source] === false));
  const granted = computed<boolean | null>(() => !sources().length ? false : sources().some((source) => bySource.value[source] === true)
    ? true : sources().every((source) => bySource.value[source] === false) ? false : null);
  const partiallyGranted = computed(() => granted.value === true && unavailableSources.value.length > 0);
  let alive = true;
  let attempt = 0;
  const runtime = globalThis.browser ?? globalThis.chrome;
  async function check() {
    if (!runtime?.permissions?.contains) return;
    const current = ++attempt;
    const values = await Promise.all(GLOSSARY_SOURCES.map(async (source) => {
      try {
        const value = await callExtension<boolean>(
          (rt) => rt.permissions.contains({ origins: GLOSSARY_SOURCE_ORIGINS[source] }),
          (rt, done) => rt.permissions.contains({ origins: GLOSSARY_SOURCE_ORIGINS[source] }, done),
        );
        return [source, value] as const;
      } catch { return [source, false] as const; }
    }));
    if (alive && current === attempt) bySource.value = Object.fromEntries(values);
  }
  async function authorize(selected: readonly GlossarySource[] = sources()): Promise<boolean> {
    if (requesting.value) return false;
    if (!selected.length) return true;
    attempt++;
    requesting.value = true;
    try {
      // Start the single combined request before the first await, preserving the click gesture in Safari.
      const outcome = await requestOriginsPermission(selected.flatMap((source) => GLOSSARY_SOURCE_ORIGINS[source]));
      if (!alive) return false;
      denied.value = outcome !== 'granted';
      if (outcome === 'granted') bySource.value = { ...bySource.value, ...Object.fromEntries(selected.map((source) => [source, true])) };
      else await check();
      return outcome === 'granted';
    } finally { requesting.value = false; }
  }
  const changed = () => { void check(); };
  onMounted(() => {
    void check();
    runtime?.permissions?.onAdded?.addListener(changed);
    runtime?.permissions?.onRemoved?.addListener(changed);
  });
  watch(sources, changed);
  onBeforeUnmount(() => {
    alive = false;
    attempt++;
    runtime?.permissions?.onAdded?.removeListener(changed);
    runtime?.permissions?.onRemoved?.removeListener(changed);
  });
  return { granted, bySource, unavailableSources, partiallyGranted, requesting, denied, authorize };
}
