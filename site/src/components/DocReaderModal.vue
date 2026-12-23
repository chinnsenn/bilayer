<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ArrowUpRight, X } from "@lucide/vue";
import type { Locale, SiteCopy } from "../content/copy";
import { isDocKey, renderSafeMarkdown, resolveDocMeta, type DocKey } from "../lib/docs";

const props = defineProps<{
  docKey: DocKey | null;
  anchor?: string;
  title: string;
  locale: Locale;
  copy: SiteCopy["docModal"];
}>();

const emit = defineEmits<{
  close: [];
  navigate: [key: DocKey, anchor?: string];
}>();

const bodyRef = ref<HTMLElement | null>(null);
const loading = ref(false);
const error = ref(false);
const renderedHtml = ref("");

let loadSeq = 0;
let previousOverflow = "";

const meta = computed(() => (props.docKey ? resolveDocMeta(props.docKey, props.locale) : null));

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.docKey) {
    event.preventDefault();
    emit("close");
  }
}

function setBodyLock(locked: boolean) {
  if (typeof document === "undefined") return;
  if (locked) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
  } else {
    document.body.style.overflow = previousOverflow;
    window.removeEventListener("keydown", onKeyDown);
  }
}

function normalizeAnchor(value: string): string {
  return value.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/[\s-]+/g, "");
}

async function scrollToAnchor(anchor?: string) {
  await nextTick();
  const container = bodyRef.value;
  if (!container) return;
  if (!anchor) {
    container.scrollTop = 0;
    return;
  }
  const targetNorm = normalizeAnchor(anchor);
  const headings = container.querySelectorAll<HTMLElement>("[data-heading]");
  for (const el of headings) {
    const raw = el.dataset.heading ?? el.textContent ?? "";
    if (normalizeAnchor(raw) === targetNorm) {
      el.scrollIntoView({ block: "start" });
      return;
    }
  }
  container.scrollTop = 0;
}

watch(
  [() => props.docKey, () => props.locale, () => props.anchor],
  async ([key, locale, anchor], oldVals) => {
    const prevKey = oldVals?.[0] ?? null;
    const prevLocale = oldVals?.[1];
    if (Boolean(key) !== Boolean(prevKey)) {
      setBodyLock(Boolean(key));
    }
    if (!key) {
      loadSeq++;
      loading.value = false;
      error.value = false;
      renderedHtml.value = "";
      return;
    }
    if (key === prevKey && locale === prevLocale && renderedHtml.value) {
      await scrollToAnchor(anchor);
      return;
    }

    const seq = ++loadSeq;
    const activeMeta = resolveDocMeta(key, locale);
    loading.value = true;
    error.value = false;
    renderedHtml.value = "";
    try {
      const raw = await activeMeta.load();
      if (seq !== loadSeq) return;
      renderedHtml.value = renderSafeMarkdown(raw, {
        isPlainText: activeMeta.isPlainText,
        isReadme: activeMeta.isReadme,
        filePath: activeMeta.filePath,
      });
      loading.value = false;
      await scrollToAnchor(anchor);
    } catch {
      if (seq !== loadSeq) return;
      error.value = true;
      loading.value = false;
    }
  },
  { immediate: true },
);

function handleBodyClick(event: MouseEvent) {
  const target = (event.target as HTMLElement | null)?.closest("a[data-doc-link]") as HTMLAnchorElement | null;
  if (!target) return;
  const nextKey = target.dataset.docLink ?? "";
  if (!isDocKey(nextKey)) return;
  event.preventDefault();
  emit("navigate", nextKey, target.dataset.docAnchor || undefined);
}

onBeforeUnmount(() => {
  if (props.docKey) setBodyLock(false);
});
</script>

<template>
  <div v-if="docKey && meta" class="doc-overlay" @click.self="emit('close')">
    <div
      class="panel-card doc-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-modal-title"
    >
      <header class="doc-modal-head">
        <div class="doc-modal-title-wrap">
          <h2 id="doc-modal-title">{{ title }}</h2>
          <span class="panel-tag" data-variant="mono">{{ meta.filePath }}</span>
        </div>

        <div class="doc-modal-actions">
          <a
            class="text-link"
            :href="meta.githubUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>{{ copy.viewOnGithub }}</span>
            <ArrowUpRight :size="13" :stroke-width="2.2" aria-hidden="true" />
          </a>

          <button
            type="button"
            class="keycap-btn doc-close-btn"
            :aria-label="copy.close"
            @click="emit('close')"
          >
            <X :size="15" :stroke-width="2.2" aria-hidden="true" />
            <span class="doc-close-text">{{ copy.close }}</span>
          </button>
        </div>
      </header>

      <div ref="bodyRef" class="doc-modal-body" @click="handleBodyClick">
        <p v-if="loading" class="doc-state">{{ copy.loading }}</p>
        <p v-else-if="error" class="doc-state is-error">{{ copy.failed }}</p>
        <article v-else class="doc-prose" v-html="renderedHtml" />
      </div>
    </div>
  </div>
</template>
