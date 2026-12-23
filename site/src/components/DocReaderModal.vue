<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ArrowUpRight, X } from "@lucide/vue";
import type { Locale, SiteCopy } from "../content/copy";
import { isDocKey, renderSafeMarkdown, resolveDocMeta, type DocKey } from "../lib/docs";
import { observeScrollFade } from "../lib/scrollFade";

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
const modalRef = ref<HTMLElement | null>(null);
const closeBtnRef = ref<HTMLButtonElement | null>(null);
const loading = ref(false);
const error = ref(false);
const renderedHtml = ref("");
const bodyScrolled = ref(false);

let loadSeq = 0;
let previousOverflow = "";
let previousPaddingRight = "";
let previousFocusedEl: HTMLElement | null = null;
const tableFadeCleanups: Array<() => void> = [];

function clearTableFades() {
  while (tableFadeCleanups.length > 0) tableFadeCleanups.pop()?.();
}

async function attachTableFades() {
  clearTableFades();
  await nextTick();
  const tables = bodyRef.value?.querySelectorAll<HTMLElement>(".doc-table-wrap") ?? [];
  for (const el of tables) {
    tableFadeCleanups.push(observeScrollFade(el));
  }
}

function onBodyScroll() {
  bodyScrolled.value = (bodyRef.value?.scrollTop ?? 0) > 4;
}

const meta = computed(() => (props.docKey ? resolveDocMeta(props.docKey, props.locale) : null));

function getFocusableElements(): HTMLElement[] {
  const container = modalRef.value;
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.getClientRects().length > 0);
}

function onKeyDown(event: KeyboardEvent) {
  if (!props.docKey) return;
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
    return;
  }
  if (event.key === "Tab") {
    const focusables = getFocusableElements();
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (!active || !modalRef.value?.contains(active)) {
      event.preventDefault();
      first.focus({ preventScroll: true });
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
}

function setBodyLock(locked: boolean) {
  if (typeof document === "undefined") return;
  if (locked) {
    previousOverflow = document.body.style.overflow;
    previousPaddingRight = document.body.style.paddingRight;
    const scrollbarGap = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarGap > 0) {
      const currentPadding = Number.parseFloat(getComputedStyle(document.body).paddingRight) || 0;
      document.body.style.paddingRight = `${currentPadding + scrollbarGap}px`;
    }
    window.addEventListener("keydown", onKeyDown);
  } else {
    document.body.style.overflow = previousOverflow;
    document.body.style.paddingRight = previousPaddingRight;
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
      if (key) {
        previousFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setBodyLock(true);
        void nextTick(() => {
          closeBtnRef.value?.focus({ preventScroll: true });
        });
      } else {
        setBodyLock(false);
        const restoreEl = previousFocusedEl;
        previousFocusedEl = null;
        void nextTick(() => {
          restoreEl?.focus({ preventScroll: true });
        });
      }
    }
    if (!key) {
      loadSeq++;
      loading.value = false;
      error.value = false;
      renderedHtml.value = "";
      bodyScrolled.value = false;
      clearTableFades();
      return;
    }
    if (key === prevKey && locale === prevLocale && renderedHtml.value) {
      await scrollToAnchor(anchor);
      onBodyScroll();
      return;
    }

    const seq = ++loadSeq;
    const activeMeta = resolveDocMeta(key, locale);
    loading.value = true;
    error.value = false;
    renderedHtml.value = "";
    bodyScrolled.value = false;
    clearTableFades();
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
      onBodyScroll();
      await attachTableFades();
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
  clearTableFades();
  if (props.docKey) setBodyLock(false);
});
</script>

<template>
  <Transition name="doc-modal">
    <div v-if="docKey && meta" class="doc-overlay" @click.self="emit('close')">
      <div
        ref="modalRef"
        class="panel-card doc-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="doc-modal-title"
      >
        <header class="doc-modal-head" :class="{ 'is-scrolled': bodyScrolled }">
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
              ref="closeBtnRef"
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

        <div ref="bodyRef" class="doc-modal-body" @scroll.passive="onBodyScroll" @click="handleBodyClick">
          <p v-if="loading" class="doc-state">{{ copy.loading }}</p>
          <p v-else-if="error" class="doc-state is-error">{{ copy.failed }}</p>
          <article v-else class="doc-prose" v-html="renderedHtml" />
        </div>
      </div>
    </div>
  </Transition>
</template>
