<!--
[INPUT]: 播放器术语表身份、后台本地管理视图与菜单动作。
[OUTPUT]: 分开呈现本次播放命中与作品历史，确认作品并打开完整编辑抽屉。
[POS]: player-menu/ 的本片术语表摘要；不持有输入框或编辑草稿。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { GlossaryCandidate, GlossaryEntry, GlossaryMessage, GlossaryResponse, GlossaryView } from "../../../extension/src/glossary";
import type { PlayerMenuAction, PlayerMenuGlossary } from "../contracts/playerMenu";
import { entryMissingSource, entrySourceKey, languageName, requestGlossary } from "../settings/ai/glossaryEditor";
import { candidateKey, candidateLinks, candidateSelection, candidateSource, lookupStatusText, sourceLabels, workLinks } from '../settings/ai/glossarySources';
import BlButton from "../components/soft/BlButton.vue";
import BlSkeleton from "../components/soft/BlSkeleton.vue";
import BlTag from "../components/soft/BlTag.vue";
import { glossaryPlaybackHitText, glossarySourceCountText } from "./glossaryStatus";
const props = defineProps<{ glossary: PlayerMenuGlossary; run: (action: PlayerMenuAction) => Promise<boolean>; openAiSettings?: () => void; compact?: boolean; minimal?: boolean }>();
const emit = defineEmits<{ changed: [title: string] }>();
const { t, i18next } = useTranslation();
const view = ref<GlossaryView | null>(null);
const loading = ref(false);
const busy = ref(false);
const online = ref(globalThis.navigator?.onLine !== false);
function onlineChanged() { online.value = navigator.onLine !== false; }
onMounted(() => { window.addEventListener("online", onlineChanged); window.addEventListener("offline", onlineChanged); });
onBeforeUnmount(() => { revision++; window.removeEventListener("online", onlineChanged); window.removeEventListener("offline", onlineChanged); });
const error = ref("");
const lookup = ref<Pick<GlossaryResponse, 'queried' | 'failures'>>({});
const tmdbUnavailable = computed(() => {
  const failure = (lookup.value.failures ?? props.glossary.failures)?.tmdb;
  return failure === 'invalid_key' || failure === 'permission';
});
const links = computed(() => workLinks(view.value ?? props.glossary));
const lookupText = computed(() => lookupStatusText({ ...props.glossary, ...lookup.value,
  failures: lookup.value.failures ?? props.glossary.failures,
  activeTitle: view.value?.title ?? props.glossary.activeTitle,
  missingSourceNames: missingCount.value > 0 ? false : view.value?.missingSourceNames ?? props.glossary.missingSourceNames }, t));
function unavailable(candidate: GlossaryCandidate): boolean {
  const source = candidateSource(candidate);
  return !online.value || props.glossary.ai === false || (source ? (lookup.value.failures ?? props.glossary.failures)?.[source] === 'permission' : false);
}
function candidateDetail(candidate: GlossaryCandidate): string {
  return [candidate.year, candidate.kind ? t(candidate.kind === 'series' ? 'glossaryWorkSeries' : 'glossaryWorkStandalone') : '',
    candidateSource(candidate) ? t(sourceLabels[candidateSource(candidate)!]) : '', candidate.description].filter(Boolean).join(' · ');
}
let revision = 0;
const identity = computed(() => JSON.stringify([props.glossary.mediaId, props.glossary.contextKey,
  props.glossary.sourceLanguage, props.glossary.targetLanguage, props.glossary.workId]));
const seen = computed(() => (view.value?.entries ?? []).filter((entry) => !entry.deleted && entry.seenAt !== undefined)
  .sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0)).slice(0, 5));
/** 只有其他语言名字的词条：字幕里匹配不到，需要用户在完整术语表里补原名。 */
const missingCount = computed(() => (view.value?.entries ?? []).filter((entry) => !entry.deleted && entryMissingSource(entry, props.glossary.sourceLanguage)).length);
const count = computed(() => view.value?.entries.filter((entry) => !entry.deleted).length ?? props.glossary.entryCount ?? 0);
interface StatusNotice {
  key: string;
  text: string;
  role: 'status' | 'alert';
  tone?: 'warning' | 'error';
  actions: Array<{ label: string; onClick: () => void | Promise<void> }>;
}
const statusNotices = computed<StatusNotice[]>(() => {
  const notices: StatusNotice[] = [];
  if (missingCount.value > 0) notices.push({ key: 'missing-source',
    text: t('glossaryMissingSourceCount', { count: missingCount.value, p1: String(missingCount.value) }), role: 'status', tone: 'warning',
    actions: [{ label: t('glossaryMissingSourceAction'), onClick: () => open('view') }] });
  const failed = Boolean(error.value || props.glossary.errorCode);
  if (failed || lookupText.value) {
    const actions: StatusNotice['actions'] = [];
    if (failed) actions.push({ label: t('glossaryOpenFull'), onClick: () => open('view') });
    if (tmdbUnavailable.value && props.openAiSettings) actions.push({ label: t('aiTmdbOpenSettings'), onClick: props.openAiSettings });
    notices.push({ key: failed ? 'error' : 'lookup', text: error.value || lookupText.value,
      role: failed ? 'alert' : 'status', ...(failed ? { tone: 'error' as const } : {}), actions });
  }
  if (!online.value) {
    const notice: StatusNotice = { key: 'offline', text: t('glossaryOfflineHint'), role: 'status', actions: [] };
    if (view.value?.workId) notices.push(notice);
    else notices.unshift(notice);
  }
  return notices;
});
const sourceCountText = computed(() => glossarySourceCountText(props.glossary, t, i18next.language));
const playbackHitsText = computed(() => glossaryPlaybackHitText(props.glossary, t, i18next.language));
function localizedLanguage(code: string): string { return languageName(code, t, i18next.language); }
const pair = computed(() => `${localizedLanguage(props.glossary.sourceLanguage)} → ${localizedLanguage(props.glossary.targetLanguage)}`);
function message(action: GlossaryMessage["action"]): GlossaryMessage {
  const value = props.glossary;
  return { type: "glossary", action, mediaId: value.mediaId, contextKey: value.contextKey,
    sourceLanguage: value.sourceLanguage, targetLanguage: value.targetLanguage,
    ...(value.title ? { title: value.title } : {}), ...(value.netflixId ? { netflixId: value.netflixId } : {}),
    ...(value.netflixKind ? { netflixKind: value.netflixKind } : {}) };
}
async function read(): Promise<void> {
  const token = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const response = await requestGlossary(message("read"));
    if (token !== revision) return;
    view.value = response.view ?? null;
    if (response.queried || response.failures) lookup.value = { queried: response.queried, failures: response.failures };
    if (!response.ok) error.value = t("glossaryLoadFailed");
  } catch { if (token === revision) error.value = t("glossaryLoadFailed"); }
  finally { if (token === revision) loading.value = false; }
}
async function select(candidate: GlossaryCandidate): Promise<void> {
  if (busy.value || unavailable(candidate)) return;
  busy.value = true;
  const token = revision;
  try {
    const response = await requestGlossary({ ...message("select"), ...candidateSelection(candidate) });
    if (token !== revision) return;
    if (response.view?.workId) { view.value = response.view; emit("changed", response.view.title); }
    else error.value = t("glossaryLoadFailed");
  } catch { if (token === revision) error.value = t("glossaryLoadFailed"); }
  finally { busy.value = false; }
}
async function open(intent: "view" | "edit" | "add" | "select", entityId?: string): Promise<void> {
  if (!await props.run({ type: "openGlossary", intent, ...(entityId ? { entityId } : {}) })) error.value = t("glossaryOpenFailed");
}
function sourceLabel(entry: GlossaryEntry): string { return t(entrySourceKey(entry, props.glossary.sourceLanguage, props.glossary.targetLanguage)); }
watch(identity, () => { view.value = null; lookup.value = {}; void read(); }, { immediate: true });
</script>
<template>
  <section class="glossary-quick" :class="{ 'is-compact': compact }" :aria-label="t('glossaryEditorTitle')" :aria-busy="loading" @keydown.stop @keyup.stop @keypress.stop>
    <BlSkeleton v-if="loading" :lines="3" :label="t('glossaryLoading')" />
    <template v-else-if="view?.workId">
      <div class="glossary-quick-head">
        <div v-if="!compact" class="glossary-quick-work">
          <strong dir="auto">{{ view.title }}</strong>
          <BlButton size="sm" @click="open('select')">{{ t('glossaryChangeWork') }}</BlButton>
        </div>
        <p class="glossary-quick-pair">{{ [pair, t('glossaryEntryCount', { count, p1: String(count) }), glossary.recognition === 'automatic' ? t('glossaryRecognizedAutomatically') : ''].filter(Boolean).join(' · ') }}</p>
      </div>
      <div v-if="statusNotices.length && !compact" class="glossary-quick-status">
        <p v-for="notice in statusNotices" :key="notice.key" class="glossary-quick-notice" :class="{ 'is-warning': notice.tone === 'warning', 'is-error': notice.tone === 'error' }" :role="notice.role">
          <span>{{ notice.text }}</span><BlButton v-for="action in notice.actions" :key="action.label" size="sm" @click="action.onClick">{{ action.label }}</BlButton>
        </p>
      </div>
      <h3>{{ t('glossarySeenHeading') }}</h3>
      <ul v-if="seen.length" class="glossary-quick-entries">
        <li v-for="entry in seen" :key="entry.entityId">
          <span class="glossary-quick-name" :lang="glossary.sourceLanguage" dir="auto">{{ entry.names[glossary.sourceLanguage]?.label || '—' }}</span>
          <span aria-hidden="true">→</span>
          <span class="glossary-quick-name" :lang="glossary.targetLanguage" dir="auto">{{ entry.names[glossary.targetLanguage]?.label || '—' }}</span>
          <BlTag>{{ sourceLabel(entry) }}</BlTag>
          <BlButton size="sm" variant="text" :aria-label="t('glossaryEditNamed', { p1: entry.names[glossary.sourceLanguage]?.label || entry.entityId })" @click="open('edit', entry.entityId)">{{ t('glossaryEditAction') }}</BlButton>
        </li>
      </ul>
      <p v-else class="glossary-quick-hint">{{ t('glossarySeenEmpty') }}</p>
      <!-- Compact and minimal regions are 220/180px tall: keep the first seen term in view and put notices after it. -->
      <div v-if="statusNotices.length && compact" class="glossary-quick-status">
        <p v-for="notice in statusNotices" :key="notice.key" class="glossary-quick-notice" :class="{ 'is-warning': notice.tone === 'warning', 'is-error': notice.tone === 'error' }" :role="notice.role">
          <span>{{ notice.text }}</span><BlButton v-for="action in notice.actions" :key="action.label" size="sm" @click="action.onClick">{{ action.label }}</BlButton>
        </p>
      </div>
      <p v-if="sourceCountText" class="glossary-quick-source-count">{{ sourceCountText }}</p>
      <p v-if="playbackHitsText" class="glossary-quick-playback-hits" role="status">{{ playbackHitsText }}</p>
      <p v-if="!minimal && links.length" class="glossary-quick-links"><a v-for="link in links" :key="link.source" :href="link.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" :aria-label="t('glossarySourceWorkLink', { p1: t(sourceLabels[link.source]), p2: link.id })">{{ t(sourceLabels[link.source]) }} ↗</a></p>
      <p class="glossary-quick-hint">{{ t('glossaryChangesFutureOnly') }}</p>
      <div class="glossary-quick-actions">
        <BlButton size="sm" variant="primary" @click="open('add')">{{ t('glossaryAddEntryTitle') }}</BlButton>
        <BlButton size="sm" @click="open('view')">{{ t('glossaryOpenFull') }}</BlButton>
        <BlButton v-if="compact" size="sm" variant="text" @click="open('select')">{{ t('glossaryChangeWork') }}</BlButton>
      </div>
    </template>
    <template v-else>
      <p class="glossary-quick-pair">{{ pair }}</p>
      <p v-for="notice in statusNotices" :key="notice.key" class="glossary-quick-notice" :class="{ 'is-warning': notice.tone === 'warning', 'is-error': notice.tone === 'error' }" :role="notice.role">
        <span>{{ notice.text }}</span><BlButton v-for="action in notice.actions" :key="action.label" size="sm" @click="action.onClick">{{ action.label }}</BlButton>
      </p>
      <p>{{ t(glossary.candidateCount ? 'glossaryConfirmCandidates' : 'glossarySpecify') }}</p>
      <ul v-if="glossary.candidates?.length" class="glossary-quick-candidates">
        <li v-for="candidate in glossary.candidates" :key="candidateKey(candidate)">
          <div><strong dir="auto">{{ candidate.title }}</strong><p>{{ candidateDetail(candidate) }}</p><a v-for="link in candidateLinks(candidate)" :key="link.source" :href="link.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" :aria-label="t('glossarySourceWorkLink', { p1: t(sourceLabels[link.source]), p2: link.id })">{{ t(sourceLabels[link.source]) }} {{ link.id }} ↗</a></div>
          <BlButton size="sm" :disabled="busy || unavailable(candidate)" :aria-label="t('glossarySelectCandidate', { p1: candidate.title, p2: candidateDetail(candidate) })" @click="select(candidate)">{{ t('glossarySelectAction') }}</BlButton>
        </li>
      </ul>
      <div class="glossary-quick-actions">
        <BlButton size="sm" :variant="glossary.candidates?.length ? 'secondary' : 'primary'" @click="open('add')">{{ t('glossaryAddEntryTitle') }}</BlButton>
        <BlButton size="sm" @click="open('select')">{{ t('glossarySearchWork') }}</BlButton>
      </div>
    </template>
  </section>
</template>
