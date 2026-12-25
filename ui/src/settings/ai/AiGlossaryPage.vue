<!--
[INPUT]: Settings navigation, stored work summaries and one-time authorized glossary drawer selections.
[OUTPUT]: Complete glossary library/work editor, spoiler-safe lists, persistent review recovery, undo and explicit work management.
[POS]: AI translation subpage shared by standalone settings and the authorized playback drawer.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import { ChevronDown, MoreHorizontal, Search } from '@lucide/vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlField from '@/components/soft/BlField.vue';
import BlInput from '@/components/soft/BlInput.vue';
import BlSelect from '@/components/soft/BlSelect.vue';
import BlDisclosure from '@/components/soft/BlDisclosure.vue';
import BlNotice from '@/components/soft/BlNotice.vue';
import BlSkeleton from '@/components/soft/BlSkeleton.vue';
import BlTag from '@/components/soft/BlTag.vue';
import BlConfirmDialog from '@/components/soft/BlConfirmDialog.vue';
import { DRAWER_GLOSSARY_EDIT, GLOSSARY_SOURCES, type GlossaryDrawerSelection, type GlossaryEntry, type GlossaryInferenceCandidate, type GlossaryMessage, type GlossaryResponse, type GlossaryView, type GlossaryWorkSummary } from '../../../../extension/src/glossary';
import { useSettingsContext } from '../context';
import { entryDisplaySource, entryMissingSource, entrySource, languageName, parseAliases, partitionEntries, requestGlossary, type TermValues } from './glossaryEditor';
import { configuredSources, lookupFailureText, sourceLabels, workLinks, type WorkSelection } from './glossarySources';
import { useGlossaryPermission } from './useGlossaryPermission';
import GlossaryEntryRow from './GlossaryEntryRow.vue';
import GlossaryTermForm from './GlossaryTermForm.vue';
import GlossaryWorkSelector from './GlossaryWorkSelector.vue';
import GlossaryInferenceRow from './GlossaryInferenceRow.vue';

const { t, i18next } = useTranslation();
const context = useSettingsContext();
const enabledSources = computed(() => configuredSources(context.store.settings.value?.aiGlossarySources));
const permission = useGlossaryPermission(() => enabledSources.value);
const unavailableSources = computed(() => GLOSSARY_SOURCES.filter((source) => !enabledSources.value.includes(source) || permission.unavailableSources.value.includes(source)));
const permissionText = computed(() => t(permission.partiallyGranted.value ? 'aiGlossaryPermissionPartial' : 'aiGlossaryPermissionRevoked', { p1: permission.unavailableSources.value.map((source) => t(sourceLabels[source])).join(' · ') }));
const tmdbPermissionMissing = computed(() => permission.unavailableSources.value.includes('tmdb'));
const lookup = ref<Pick<GlossaryResponse, 'queried' | 'failures'>>({});
const lookupText = computed(() => lookupFailureText(lookup.value, t));
const links = computed(() => workLinks(view.value ?? {}));
const fallbackWorkId = ref<string | null>(null);
const workId = context.glossaryWorkId ?? fallbackWorkId;
const root = ref<HTMLElement>();
const heading = ref<HTMLElement>();
const works = ref<GlossaryWorkSummary[]>([]);
const view = ref<GlossaryView | null>(null);
const selection = ref<GlossaryDrawerSelection | null>(workId.value ? context.glossaryPlayback?.value ?? null : null);
const sourceLanguage = ref(selection.value?.sourceLanguage ?? context.store.settings.value?.myLanguage ?? 'en');
const targetLanguage = ref(selection.value?.targetLanguage ?? context.store.settings.value?.myLanguage ?? 'en');
const loading = ref(false);
const pairLoading = ref(false);
const pairError = ref(false);
const busy = ref(false);
const errorCode = ref<GlossaryResponse['errorCode']>();
const status = ref('');
const search = ref('');
const kind = ref('all');
const sourceFilter = ref('all');
const order = ref('alphabetical');
const unseenOpen = ref(false);
const deletedOpen = ref(false);
const inferenceOpen = ref(false);
type ReviewDecision = { action: 'acceptInference' | 'rejectInference'; candidateId: string; target?: string };
type ReviewUndo = { action: 'undo'; candidateId: string; inferenceUndoToken: string };
type ReviewAction = ReviewDecision | ReviewUndo;
const inferenceUndo = ref<ReviewUndo>();
const reviewProblem = ref<{ key: string; retry?: ReviewAction }>();
const reviewStatus = ref('');
const changing = ref(false);
const selectedBinding = ref<{ mediaId: string; netflixId?: string } | null>(null);
const workBindings = computed(() => {
  const work = works.value.find((work) => work.workId === view.value?.workId);
  const bindings: { mediaId: string; netflixId?: string }[] = work?.bindings ?? work?.mediaIds.filter((mediaId) => !mediaId.startsWith('netflix-series:')).map((mediaId) => ({ mediaId })) ?? [];
  return bindings.filter((binding, index) => bindings.findIndex((item) => binding.netflixId ? item.netflixId === binding.netflixId : item.mediaId === binding.mediaId) === index);
});
const bindingOptions = computed(() => workBindings.value.map((binding, index) => ({ value: String(index), label: t(binding.netflixId ? 'glossarySeriesBinding' : 'glossaryVideoBinding', { p1: binding.netflixId ?? binding.mediaId }) })));
const bindingValue = computed(() => selectedBinding.value ? String(workBindings.value.findIndex((binding) => binding.mediaId === selectedBinding.value?.mediaId)) : undefined);
function changeWork() {
  retryMutation = null;
  clearEditor();
  changing.value = !changing.value;
  selectedBinding.value = !selection.value && workBindings.value.length === 1 ? workBindings.value[0]! : null;
  if (changing.value) {
    closeMenu();
    void nextTick(() => (root.value?.querySelector<HTMLElement>('[id="glossary-work-search"]') ?? root.value?.querySelector<HTMLElement>('[data-glossary-binding]') ?? heading.value)?.focus());
  } else closeMenu(true);
}
const editingId = ref<string | null>(null);
const adding = ref(false);
const prefill = ref('');
const menuOpen = ref(false);
const menuRoot = ref<HTMLElement>();
const menuButton = ref<{ $el?: HTMLElement }>();
const filtersOpen = ref(false);
/** 不常用的作品操作收在 ⋯ 里：打开时把焦点交给第一项，Esc 或焦点离开即收起。 */
function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value) void nextTick(() => menuRoot.value?.querySelector<HTMLElement>('#glossary-work-menu-items button:not([disabled])')?.focus());
}
function closeMenu(restoreFocus = false) {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  if (restoreFocus) void nextTick(() => menuButton.value?.$el?.focus());
}
function menuFocusOut(event: FocusEvent) {
  if (!menuRoot.value?.contains(event.relatedTarget as Node | null) && !confirmDelete.value) menuOpen.value = false;
}
const confirmDelete = ref(false);
const confirmTrigger = ref<HTMLElement>();
const offline = ref(globalThis.navigator?.onLine === false);
const remoteDisabled = computed(() => offline.value || !enabledSources.value.length || permission.granted.value === false || !(context.store.settings.value?.aiGlossaryEnabled ?? false));
const identity = computed(() => ({ mediaId: selection.value?.mediaId ?? selectedBinding.value?.mediaId ?? '', contextKey: selection.value?.contextKey, sourceLanguage: sourceLanguage.value, targetLanguage: targetLanguage.value, netflixId: selection.value?.netflixId ?? selectedBinding.value?.netflixId, netflixKind: selection.value?.netflixKind }));
const languages = computed(() => view.value?.languages ?? [...new Set((view.value?.entries ?? []).flatMap((entry) => Object.keys(entry.names)))]);
const languageOptions = computed(() => languages.value.map((value) => ({ value, label: languageName(value, t, i18next.language) })));
const pairLabel = computed(() => `${languageName(sourceLanguage.value, t, i18next.language)} → ${languageName(targetLanguage.value, t, i18next.language)}`);
const filteredWorks = computed(() => works.value.filter((work) => work.title.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())));
function workSources(work: GlossaryWorkSummary): string { return workLinks(work).map(link => t(sourceLabels[link.source])).join(' · ') || t('glossaryLocalSource'); }
const entries = computed(() => partitionEntries(pairLoading.value || pairError.value ? [] : view.value?.entries ?? [], { sourceLanguage: sourceLanguage.value, targetLanguage: targetLanguage.value, search: search.value, kind: kind.value, source: sourceFilter.value, order: order.value }));
/** 只有其他语言名字的词条：字幕里匹配不到，等用户补原名。它们没出现过，所以留在防剧透的分组里。 */
const missingEntries = computed(() => pairLoading.value || pairError.value ? [] : (view.value?.entries ?? []).filter((entry) => entryMissingSource(entry, sourceLanguage.value)));
function revealMissing() {
  const first = missingEntries.value[0];
  if (!first) return;
  search.value = ''; kind.value = 'all'; sourceFilter.value = 'all';
  if (first.seenAt === undefined && !first.custom) unseenOpen.value = true;
  startEdit(first);
}
const entryGroups = computed(() => [{ key: 'visible', entries: entries.value.visible }, ...(unseenOpen.value ? [{ key: 'unseen', entries: entries.value.unseen }] : []), ...(deletedOpen.value ? [{ key: 'deleted', entries: entries.value.deleted }] : [])]);
const inferenceCandidates = computed(() => {
  if (pairLoading.value || pairError.value) return [];
  return (view.value?.inferenceCandidates ?? []).filter((candidate) => {
    const candidateTarget = (candidate as GlossaryInferenceCandidate & { targetLanguage?: string }).targetLanguage;
    return candidate.sourceLanguage === sourceLanguage.value && (!candidateTarget || candidateTarget === targetLanguage.value);
  });
});
const inferenceEnabled = computed(() => context.store.settings.value?.aiGlossaryEnabled === true && context.store.settings.value?.aiGlossaryInferenceEnabled === true);
const inferenceCanReview = computed(() => inferenceEnabled.value || inferenceCandidates.value.length > 0);
const kinds = computed(() => ['all', 'character', 'person', 'place', 'org', 'term'].map((value) => ({ value, label: t(`glossaryKind${value[0]!.toUpperCase()}${value.slice(1)}`) })));
const sources = computed(() => [{ value: 'all', label: t('glossarySourceAll') }, ...[...new Set((view.value?.entries ?? []).map((entry) => entrySource(entry, sourceLanguage.value, targetLanguage.value)))].map((value) => ({ value, label: t(sourceLabels[value]) }))]);
const errorText = computed(() => errorCode.value ? t({ permission: 'glossaryPermissionFailure', network: 'glossaryNetworkFailure', storage: 'glossaryStorageFailure', disabled: 'glossaryDisabledFailure', stale: 'glossaryInferenceUnavailable' }[errorCode.value]) : '');
const displayLocale = computed(() => i18next.language.replace(/_/g, '-'));
const dateFormatter = computed(() => new Intl.DateTimeFormat(displayLocale.value, { dateStyle: 'medium' }));
const fetched = computed(() => view.value?.fetchedAt ? dateFormatter.value.format(view.value.fetchedAt) : '');
let version = 0;
let pairAttempt = 0;
let alive = true;
let pendingIntent: GlossaryDrawerSelection | null = null;
let editingLease = false;
function setEditing(active: boolean) {
  if (!selection.value || editingLease === active) return;
  editingLease = active;
  window.parent.postMessage({ type: DRAWER_GLOSSARY_EDIT, action: active ? 'enter' : 'exit' }, '*');
}
function focusHeading() { void nextTick(() => heading.value?.focus({ preventScroll: true })); }
function focusRow(id: string) {
  void nextTick(() => {
    const row = Array.from(root.value?.querySelectorAll<HTMLElement>('[data-glossary-entry]') ?? []).find((element) => element.dataset.glossaryEntry === id);
    (row?.querySelector<HTMLElement>('[data-glossary-edit]') ?? row ?? heading.value)?.focus({ preventScroll: true });
  });
}
function clearEditor() { editingId.value = null; adding.value = false; setEditing(false); }
function resetReview() {
  inferenceOpen.value = false;
  inferenceUndo.value = undefined;
  reviewProblem.value = undefined;
  reviewStatus.value = '';
}
function lookupResult(response: GlossaryResponse) { lookup.value = { queried: response.queried, failures: response.failures }; }
function failure(response: GlossaryResponse) { lookupResult(response); errorCode.value = response.errorCode ?? 'storage'; }
function goWork(id: string | null) {
  clearEditor();
  if (context.openGlossary) context.openGlossary(id ?? undefined);
  else workId.value = id;
}
function back() {
  if (view.value || workId.value || selection.value) { selection.value = null; goWork(null); }
  else context.closeGlossary?.();
}
async function load() {
  retryMutation = null;
  const current = ++version;
  pairAttempt++;
  pairLoading.value = false;
  pairError.value = false;
  loading.value = true;
  busy.value = false;
  errorCode.value = undefined;
  lookup.value = {};
  clearEditor();
  unseenOpen.value = false; deletedOpen.value = false; menuOpen.value = false;
  resetReview();
  changing.value = false; search.value = ''; selectedBinding.value = null;
  stopUndoTimer(); undoEntry.value = null;
  const id = workId.value;
  const requestedIdentity = identity.value;
  const response = await requestGlossary({ ...requestedIdentity, action: id ? 'readWork' : selection.value ? 'read' : 'list', ...(id ? { workId: id } : {}) });
  if (!alive || current !== version) return;
  lookupResult(response);
  if (!response.ok) { loading.value = false; view.value = null; failure(response); return; }
  view.value = response.view ?? null;
  works.value = response.works ?? works.value;
  if (view.value && !selection.value) {
    const summaries = await requestGlossary({ ...identity.value, action: 'list' });
    if (!alive || current !== version) return;
    if (summaries.ok) works.value = summaries.works ?? works.value;
    const stored = languages.value;
    const preferred = context.store.settings.value?.aiTargetLanguage;
    targetLanguage.value = preferred && preferred !== 'inherit' && stored.includes(preferred) ? preferred : stored.includes(context.store.settings.value?.myLanguage ?? '') ? context.store.settings.value!.myLanguage : stored[1] ?? stored[0] ?? targetLanguage.value;
    sourceLanguage.value = stored.find((language) => language !== targetLanguage.value) ?? stored[0] ?? sourceLanguage.value;
    if (requestedIdentity.sourceLanguage !== sourceLanguage.value || requestedIdentity.targetLanguage !== targetLanguage.value) {
      const pairResponse = await requestGlossary({ ...identity.value, action: 'readWork', workId: view.value.workId });
      if (!alive || current !== version) return;
      if (!pairResponse.ok || !pairResponse.view) { loading.value = false; view.value = null; failure(pairResponse); return; }
      view.value = pairResponse.view;
    }
  }
  loading.value = false;
  const request = pendingIntent;
  pendingIntent = null;
  if (request?.intent === 'add') { prefill.value = (request.sourceText ?? '').slice(0, 4096); adding.value = true; setEditing(true); }
  else if (request?.intent === 'edit' && request.entityId) {
    const entry = view.value?.entries.find((entry) => entry.entityId === request.entityId);
    if (entry) { unseenOpen.value = !entry.seenAt && !entry.custom; deletedOpen.value = Boolean(entry.deleted); editingId.value = entry.deleted ? null : entry.entityId; }
  } else if (request?.intent === 'select') changing.value = true;
  if (!view.value?.workId) view.value = null;
  focusHeading();
}
async function reloadPair() {
  clearEditor(); unseenOpen.value = false; deletedOpen.value = false;
  resetReview();
  if (loading.value || !view.value?.workId) return;
  const current = ++pairAttempt;
  const currentWork = version;
  pairLoading.value = true;
  pairError.value = false;
  errorCode.value = undefined;
  const response = await requestGlossary({ ...identity.value, action: 'readWork', workId: view.value.workId });
  if (!alive || current !== pairAttempt || currentWork !== version) return;
  pairLoading.value = false;
  if (!response.ok || !response.view) { pairError.value = true; failure(response); return; }
  view.value = response.view;
}
let retryMutation: { action: GlossaryMessage['action']; extra: Partial<GlossaryMessage> } | null = null;
async function mutate(action: GlossaryMessage['action'], extra: Partial<GlossaryMessage> = {}): Promise<GlossaryView | null> {
  if (busy.value) return null;
  const current = version;
  busy.value = true; errorCode.value = undefined; status.value = '';
  const response = await requestGlossary({ ...identity.value, ...(view.value ? { workId: view.value.workId } : {}), ...extra, action });
  if (!alive || current !== version) return null;
  busy.value = false;
  if (response.view) view.value = response.view;
  if (response.queried || response.failures) lookupResult(response);
  if (!response.ok) { retryMutation = { action, extra }; failure(response); return null; }
  retryMutation = null;
  if (response.works) works.value = response.works;
  return response.view ?? null;
}
async function reviewInference(operation: ReviewAction) {
  const id = view.value?.workId;
  const undo = operation.action === 'undo';
  const index = inferenceCandidates.value.findIndex((candidate) => candidate.candidateId === operation.candidateId);
  if (!id || busy.value || pairLoading.value || pairError.value || (!undo && index < 0)) return;
  const current = version;
  const currentPair = pairAttempt;
  busy.value = true;
  reviewProblem.value = undefined;
  reviewStatus.value = '';
  const response = await requestGlossary({ ...identity.value, workId: id, action: operation.action, ...(undo
    ? { inferenceUndoToken: operation.inferenceUndoToken }
    : { candidateId: operation.candidateId, ...(operation.target ? { target: operation.target } : {}) }) });
  if (!alive || current !== version) return;
  busy.value = false;
  if (currentPair !== pairAttempt) return;
  if (response.view) view.value = response.view;
  if (response.ok) {
    if (undo) {
      inferenceUndo.value = undefined;
      reviewStatus.value = 'glossaryInferenceUndone';
    } else {
      inferenceOpen.value = true;
      inferenceUndo.value = response.inferenceUndoToken
        ? { action: 'undo', candidateId: operation.candidateId, inferenceUndoToken: response.inferenceUndoToken }
        : undefined;
      reviewStatus.value = operation.action === 'acceptInference' ? 'glossaryInferenceAccepted' : 'glossaryInferenceDismissed';
    }
  } else if (response.errorCode === 'stale' || (response.view && !response.errorCode)) {
    if (undo) inferenceUndo.value = undefined;
    reviewProblem.value = { key: undo ? 'glossaryInferenceUndoExpired' : 'glossaryInferenceUnavailable' };
  } else {
    reviewProblem.value = { key: 'glossaryInferenceReviewFailed', retry: operation };
  }
  setEditing(false);
  await nextTick();
  if (!alive || current !== version || currentPair !== pairAttempt) return;
  const region = root.value?.querySelector<HTMLElement>('[data-glossary-inference-review]');
  const buttons = Array.from(region?.querySelectorAll<HTMLElement>('[data-glossary-inference-action]') ?? []);
  const restored = undo && response.ok ? buttons.find((button) => button.getAttribute('data-glossary-inference-action') === operation.candidateId) : undefined;
  const destination = region?.querySelector<HTMLElement>('[data-glossary-inference-retry]') ?? restored
    ?? buttons[index] ?? buttons[index - 1] ?? region?.querySelector<HTMLElement>('[data-glossary-inference-undo]')
    ?? region?.querySelector<HTMLElement>('button') ?? heading.value;
  destination?.focus({ preventScroll: true });
  destination?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}

async function selectWork(value: WorkSelection) {
  const previousWorkId = view.value?.workId;
  const response = await mutate('select', value);
  const result = response ?? (view.value?.workId && view.value.workId !== previousWorkId ? view.value : null);
  if (!result) return;
  clearEditor(); changing.value = false; unseenOpen.value = false; deletedOpen.value = false;
  status.value = t('glossaryBound', { p1: result.title });
  // Keep authorized playback context; standalone URLs can safely contain the work ID, not subtitle text.
  if (!selection.value) {
    selectedBinding.value = null;
    if (context.openGlossary) context.openGlossary(result.workId);
    else workId.value = result.workId;
  }
  if (prefill.value) { adding.value = true; setEditing(true); }
  focusHeading();
}
function startAdd() { editingId.value = null; prefill.value = ''; adding.value = true; setEditing(true); }
function cancelAdd() { adding.value = false; prefill.value = ''; setEditing(false); void nextTick(() => (root.value?.querySelector<HTMLElement>('[data-glossary-add]') ?? heading.value)?.focus()); }
function startEdit(entry: GlossaryEntry) { adding.value = false; editingId.value = entry.entityId; setEditing(true); }
function cancelEdit(id: string) { editingId.value = null; setEditing(false); focusRow(id); }
async function saveTerm(values: TermValues, entry?: GlossaryEntry) {
  const patch: Partial<GlossaryMessage> = {};
  if (entry) {
    patch.entityId = entry.entityId;
    const originalSource = entry.names[sourceLanguage.value];
    if (values.source.trim() !== (originalSource?.label ?? '')) patch.source = values.source.trim();
    if (values.target.trim() !== (entry.names[targetLanguage.value]?.label ?? '')) patch.target = values.target.trim();
    if (values.reading.trim() !== (originalSource?.reading ?? '')) patch.reading = values.reading.trim();
    const aliases = parseAliases(values.aliases);
    const originalAliases = originalSource?.aliases ?? [];
    if (aliases.length !== originalAliases.length || aliases.some((alias, index) => alias !== originalAliases[index])) patch.aliases = aliases;
    if (Object.keys(patch).length === 1) { cancelEdit(entry.entityId); status.value = t('glossarySaved'); return; }
  } else {
    Object.assign(patch, { source: values.source.trim(), reading: values.reading.trim(), aliases: parseAliases(values.aliases) });
    if (values.target.trim()) patch.target = values.target.trim();
    if (!view.value && selection.value) patch.title = selection.value.title?.trim() || t('glossaryLocalVideoTitle');
  }
  const previousEntries = view.value?.entries;
  const result = await mutate('upsert', patch);
  if (!result) return;
  clearEditor(); prefill.value = ''; status.value = t('glossarySaved');
  const id = entry?.entityId ?? result.entries.find((item) => !previousEntries?.some((previous) => previous.entityId === item.entityId))?.entityId;
  if (id) focusRow(id); else focusHeading();
}
const undoEntry = ref<{ id: string; text: string } | null>(null);
let cancelUndoTimer: (() => void) | undefined;
let undoRemaining = 8000;
let undoStarted = 0;
let undoHovered = false;
let undoFocused = false;
function stopUndoTimer() { if (cancelUndoTimer) { cancelUndoTimer(); cancelUndoTimer = undefined; undoRemaining = Math.max(0, undoRemaining - (Date.now() - undoStarted)); } }
function runUndoTimer() {
  if (!undoEntry.value || undoHovered || undoFocused || cancelUndoTimer) return;
  undoStarted = Date.now();
  const timer = setTimeout(() => { cancelUndoTimer = undefined; undoEntry.value = null; }, undoRemaining);
  cancelUndoTimer = () => clearTimeout(timer);
}
function pauseUndo(event: PointerEvent | FocusEvent) {
  if (event.type.startsWith('pointer')) { if ((event as PointerEvent).pointerType === 'touch') return; undoHovered = event.type === 'pointerenter'; }
  else undoFocused = event.type === 'focusin' || Boolean((event.currentTarget as HTMLElement).contains((event as FocusEvent).relatedTarget as Node | null));
  if (undoHovered || undoFocused) stopUndoTimer(); else runUndoTimer();
}
async function deleteEntry(entry: GlossaryEntry) {
  const visible = entryGroups.value.flatMap((group) => group.entries).filter((item) => !item.deleted);
  const index = visible.findIndex((item) => item.entityId === entry.entityId);
  const next = visible[index + 1] ?? visible[index - 1];
  const result = await mutate('delete', { entityId: entry.entityId });
  if (!result) return;
  clearEditor(); stopUndoTimer(); undoRemaining = 8000; undoHovered = false; undoFocused = false;
  undoEntry.value = { id: entry.entityId, text: t('glossaryDeletedWithNames', { p1: entryDisplaySource(entry, sourceLanguage.value), p2: entry.names[targetLanguage.value]?.label ?? '—' }) };
  runUndoTimer(); if (next) focusRow(next.entityId); else focusHeading();
}
async function restoreEntry(entry: GlossaryEntry, undo = false) {
  const result = await mutate(undo || entry.deleted ? 'undo' : 'restore', { entityId: entry.entityId });
  if (!result) return;
  if (undo || undoEntry.value?.id === entry.entityId) { stopUndoTimer(); undoEntry.value = null; }
  status.value = t(entry.deleted ? 'glossaryUndeleted' : 'glossaryRestored');
  if (!entry.seenAt && !entry.custom) unseenOpen.value = true;
  focusRow(entry.entityId);
}
async function undo() { const entry = view.value?.entries.find((entry) => entry.entityId === undoEntry.value?.id); if (entry) await restoreEntry(entry, true); }
async function refresh() { if (remoteDisabled.value) return; if (await mutate('refresh')) { menuOpen.value = false; status.value = t('glossaryRefreshed'); focusHeading(); } }
async function unbind() {
  selectedBinding.value = null;
  if (!await mutate('unbind')) return;
  status.value = t('glossaryUnbound'); menuOpen.value = false; clearEditor();
  if (selection.value) { view.value = null; changing.value = true; }
  focusHeading();
}
function askDelete(event: MouseEvent) { confirmTrigger.value = menuButton.value?.$el ?? event.currentTarget as HTMLElement; confirmDelete.value = true; menuOpen.value = false; }
async function deleteWork() {
  await mutate('deleteWork');
  if (errorCode.value) return;
  confirmDelete.value = false; stopUndoTimer(); undoEntry.value = null;
  selection.value = null; view.value = null; goWork(null); status.value = t('glossaryWorkDeleted');
}
async function reauthorize() {
  const sources = enabledSources.value.filter((source) => source !== 'tmdb');
  if (!sources.length) { context.closeGlossary?.(); return; }
  if (await permission.authorize(sources)) { errorCode.value = undefined; if (pairError.value) await reloadPair(); else if (!view.value) await load(); }
  else errorCode.value = 'permission';
}
function retry() {
  if (retryMutation?.action === 'refresh') void refresh();
  else if (pairError.value) void reloadPair();
  else void load();
}
function onlineChanged() { offline.value = navigator.onLine === false; }
watch(workId, () => { void load(); }, { immediate: true });
watch(() => context.drawerGlossary?.value, (request) => {
  if (!request) return;
  const accepted = context.consumeDrawerGlossary?.() ?? request;
  clearEditor(); selection.value = accepted; pendingIntent = accepted;
  sourceLanguage.value = accepted.sourceLanguage; targetLanguage.value = accepted.targetLanguage;
  prefill.value = '';
  if (workId.value !== (accepted.workId ?? null)) workId.value = accepted.workId ?? null;
  else void load();
}, { immediate: true });
watch([sourceLanguage, targetLanguage], () => { void reloadPair(); });
globalThis.addEventListener('online', onlineChanged); globalThis.addEventListener('offline', onlineChanged);
onBeforeUnmount(() => { alive = false; version++; setEditing(false); stopUndoTimer(); globalThis.removeEventListener('online', onlineChanged); globalThis.removeEventListener('offline', onlineChanged); });
</script>

<template>
  <section ref="root" class="glossary-page" aria-labelledby="glossary-page-title" :aria-busy="loading || pairLoading || busy || undefined">
    <header class="glossary-page-heading">
      <BlButton variant="text" :disabled="busy" @click="back">‹ {{ t(view || selection ? 'glossaryLibraryTitle' : 'groupAiTitle') }}</BlButton>
      <h1 id="glossary-page-title" ref="heading" tabindex="-1">{{ view?.title ?? t('glossaryLibraryTitle') }}</h1>
      <div v-if="view" ref="menuRoot" class="glossary-work-menu" @keydown.esc.stop="closeMenu(true)" @focusout="menuFocusOut">
        <BlButton ref="menuButton" data-glossary-work-menu variant="icon" :aria-label="t('glossaryWorkMenu')" :title="t('glossaryWorkMenu')" :aria-expanded="menuOpen" aria-controls="glossary-work-menu-items" @click="toggleMenu"><MoreHorizontal :size="16" :stroke-width="2" aria-hidden="true" /></BlButton>
        <div v-if="menuOpen" id="glossary-work-menu-items" class="glossary-work-menu-items" role="group" :aria-label="t('glossaryWorkMenu')" @pointerdown.prevent @mousedown.prevent>
          <BlButton variant="quiet" :disabled="busy || pairLoading" :aria-expanded="changing" @click="changeWork">{{ t('glossaryChangeWork') }}</BlButton>
          <BlButton variant="quiet" :disabled="busy || pairLoading || remoteDisabled || !links.length" @click="refresh">{{ t('glossaryRefreshAction') }}</BlButton>
          <BlButton variant="quiet" :disabled="busy || pairLoading" @click="unbind">{{ t(selection ? 'glossaryUnbindAction' : 'glossaryUnbindAllAction') }}</BlButton>
          <BlButton variant="danger-text" :disabled="busy || pairLoading" @click="askDelete">{{ t('glossaryDeleteWorkAction') }}</BlButton>
        </div>
      </div>
    </header>
    <BlNotice v-if="offline" state="warning" :message="t('glossaryOfflineHint')" />
    <BlNotice v-if="!context.store.settings.value?.aiGlossaryEnabled" state="warning" :message="t('glossaryDisabledHint')"><template #action><BlButton @click="context.closeGlossary?.()">{{ t('groupAiTitle') }}</BlButton></template></BlNotice>
    <BlNotice v-if="permission.unavailableSources.value.length && context.store.settings.value?.aiGlossaryEnabled" state="warning" :message="permissionText">
      <template #action><BlButton v-if="tmdbPermissionMissing" @click="context.closeGlossary?.()">{{ t('aiTmdbOpenSettings') }}</BlButton><BlButton v-else :busy="permission.requesting.value" @click="reauthorize">{{ t('glossaryReauthorize') }}</BlButton></template>
    </BlNotice>
    <BlNotice v-if="lookupText && !changing" state="warning" :message="lookupText">
      <template v-if="lookup.failures?.tmdb === 'invalid_key' || lookup.failures?.tmdb === 'permission'" #action><BlButton @click="context.closeGlossary?.()">{{ t('aiTmdbOpenSettings') }}</BlButton></template>
    </BlNotice>
    <div v-if="errorText" class="glossary-failure">
      <p role="alert">{{ errorText }}</p>
      <BlButton v-if="errorCode === 'permission'" :busy="permission.requesting.value" @click="reauthorize">{{ t('glossaryReauthorize') }}</BlButton>
      <BlButton v-else-if="errorCode === 'storage'" @click="context.selectGroup('data')">{{ t('glossaryOpenTranslationStatus') }}</BlButton>
      <BlButton v-else-if="errorCode === 'disabled'" @click="context.closeGlossary?.()">{{ t('groupAiTitle') }}</BlButton>
      <BlButton v-else :disabled="offline" @click="retry">{{ t('settingsRetry') }}</BlButton>
    </div>
    <BlNotice v-if="status" state="success" :message="status" />
    <div v-if="undoEntry" @pointerenter="pauseUndo" @pointerleave="pauseUndo" @focusin="pauseUndo" @focusout="pauseUndo">
      <BlNotice state="success" :message="undoEntry.text"><template #action><BlButton :disabled="busy" @click="undo">{{ t('glossaryUndoAction') }}</BlButton></template></BlNotice>
    </div>
    <div v-if="loading" aria-busy="true"><BlSkeleton :lines="3" :label="t('glossaryLoading')" /></div>
    <template v-else>
      <template v-if="view">
        <div class="glossary-language-line">
          <span v-if="selection" class="glossary-pair">{{ pairLabel }}</span>
          <template v-else>
            <BlSelect v-model="sourceLanguage" :options="languageOptions" :aria-label="t('glossarySourceLanguage')" :disabled="busy || !languageOptions.length" />
            <span aria-hidden="true">→</span>
            <BlSelect v-model="targetLanguage" :options="languageOptions" :aria-label="t('glossaryTargetLanguage')" :disabled="busy || !languageOptions.length" />
          </template>
        </div>
        <div class="glossary-source-line">
          <a v-for="link in links" :key="link.source" :href="link.url" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" :aria-label="t('glossarySourceWorkLink', { p1: t(sourceLabels[link.source]), p2: link.id })">{{ t(sourceLabels[link.source]) }} {{ link.id }} ↗</a>
          <BlTag v-if="!links.length">{{ t('glossaryLocalSource') }}</BlTag>
          <span v-if="fetched">{{ t('glossaryFetchedAt', { p1: fetched }) }}</span>
        </div>
        <BlNotice v-if="missingEntries.length && !changing" state="warning" :message="t('glossaryMissingSourceCount', { count: missingEntries.length, p1: missingEntries.length })"><template #action><BlButton :disabled="busy || pairLoading" @click="revealMissing">{{ t('glossaryMissingSourceGo') }}</BlButton></template></BlNotice>
        <BlNotice v-else-if="view.missingSourceNames && !changing" state="warning" :message="t('glossaryMissingSourceNames')"><template #action><BlButton :disabled="busy" @click="startAdd">{{ t('glossaryAddEntryTitle') }}</BlButton></template></BlNotice>
      </template>
      <template v-if="changing && !selection">
        <BlField v-if="workBindings.length > 1" :label="t('glossaryChooseBinding')"><template #default="{ control }"><BlSelect data-glossary-binding v-bind="control" :model-value="bindingValue" :options="bindingOptions" :placeholder="t('glossaryChooseBinding')" @update:model-value="selectedBinding = workBindings[Number($event)] ?? null" /></template></BlField>
        <BlNotice v-else-if="!workBindings.length" state="empty" :message="t('glossaryNoBindings')"><template #action><BlButton @click="goWork(null)">{{ t('glossaryLibraryTitle') }}</BlButton></template></BlNotice>
      </template>
      <GlossaryWorkSelector v-if="(changing && (selection || selectedBinding)) || (!view && selection)" :key="`${selection?.token ?? workId ?? 'local'}:${identity.mediaId}`" :identity="identity" :title="view?.title ?? selection?.title" :busy="busy" :remote-disabled="remoteDisabled" :unavailable-sources="unavailableSources" @select="selectWork" @lookup="lookupResult" @failure="failure" @editing="setEditing" />
      <BlButton v-if="!view && selection && !adding" data-glossary-add :disabled="busy" @click="startAdd">{{ t('glossaryAddEntryTitle') }}</BlButton>
      <template v-if="view && !changing">
        <div class="glossary-toolbar">
          <label class="glossary-search"><span class="bl2-sr-only">{{ t('glossarySearchEntries') }}</span><Search class="glossary-search-icon" :size="15" :stroke-width="2" aria-hidden="true" /><BlInput id="glossary-term-search" v-model="search" type="search" :placeholder="t('glossarySearchEntriesPlaceholder')" /></label>
          <BlButton data-glossary-filters :aria-expanded="filtersOpen" aria-controls="glossary-filter-row" @click="filtersOpen = !filtersOpen">{{ t('glossaryFilterAction') }}<ChevronDown :size="14" :stroke-width="2" aria-hidden="true" /></BlButton>
          <BlButton data-glossary-add :disabled="busy || pairLoading || pairError" :aria-expanded="adding" @click="startAdd">{{ t('glossaryAddEntryTitle') }}</BlButton>
        </div>
        <div v-if="filtersOpen" id="glossary-filter-row" class="glossary-filters">
          <BlSelect v-model="kind" :options="kinds" :aria-label="t('glossaryKindFilter')" />
          <BlSelect v-model="sourceFilter" :options="sources" :aria-label="t('glossarySourceFilter')" />
          <BlSelect v-model="order" :options="[{ value: 'alphabetical', label: t('glossaryOrderAlphabetical') }, { value: 'seen', label: t('glossaryOrderSeen') }]" :aria-label="t('glossaryOrderLabel')" />
        </div>
        <GlossaryTermForm v-if="adding" :initial="{ source: prefill, target: '', aliases: '', reading: '' }" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" autofocus @save="saveTerm($event)" @cancel="cancelAdd" @editing="setEditing" />
        <BlSkeleton v-if="pairLoading" :lines="3" :label="t('glossaryLoading')" />
        <BlNotice v-else-if="!view.entries.some(entry => !entry.deleted)" state="empty" :message="t(links.length ? 'glossaryEmptyWikidata' : 'glossaryEmptyLocal')" />
        <p v-else-if="!errorText && !entries.visible.length && !entries.unseen.length && !entries.deleted.length" class="glossary-help" role="status">{{ t('glossaryNoMatchingEntries') }}</p>
        <div v-if="view.entries.some(entry => !entry.deleted) && !pairLoading" class="glossary-group-heading"><h2>{{ t('glossaryVisibleHeading') }}</h2><span>{{ entries.visible.length }}</span></div>
        <p v-if="view.entries.some(entry => !entry.deleted) && !pairLoading && !entries.visible.length && !search.trim() && kind === 'all' && sourceFilter === 'all'" class="glossary-group-empty">{{ t('glossaryVisibleEmpty') }}</p>
        <template v-for="group in entryGroups" :key="group.key">
          <template v-if="group.key === 'visible'">
            <GlossaryEntryRow v-for="entry in group.entries" :key="entry.entityId" :entry="entry" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" :editing="editingId === entry.entityId" @edit="startEdit(entry)" @cancel="cancelEdit(entry.entityId)" @save="saveTerm($event, entry)" @delete="deleteEntry(entry)" @restore="restoreEntry(entry)" @editing="setEditing" />
          </template>
        </template>
        <BlNotice v-if="!inferenceEnabled && !inferenceCandidates.length" data-glossary-inference-off state="idle" :message="t('glossaryInferenceOffNotice')" />
        <BlDisclosure v-if="inferenceCanReview || !inferenceEnabled" v-model:open="inferenceOpen" data-glossary-inference-review :label="t('glossaryInferenceCount', { p1: inferenceCandidates.length })" :hint="t('glossaryInferenceReviewHint')">
          <template #summary><span class="glossary-inference-summary-pair">{{ pairLabel }}</span></template>
          <template v-if="inferenceOpen">
            <p class="glossary-inference-pair" :aria-label="pairLabel">{{ pairLabel }}</p>
            <BlNotice v-if="!inferenceCandidates.length && !inferenceEnabled" state="idle" :message="t('glossaryInferenceOffNotice')" />
            <BlNotice v-else-if="!inferenceEnabled && inferenceCandidates.length" state="idle" :message="t('glossaryInferenceOffNotice')" />
            <BlNotice v-else-if="inferenceEnabled" state="idle" :message="t('glossaryInferenceNetworkNotice')" />
            <BlSkeleton v-if="pairLoading" :lines="2" :label="t('glossaryInferenceLoading')" />
            <p v-else-if="pairError" class="glossary-failure" role="alert">{{ t('glossaryInferenceLoadFailed') }}</p>
            <p v-else-if="!inferenceCandidates.length && !reviewProblem && !reviewStatus" class="glossary-help" role="status">{{ t('glossaryInferenceEmpty') }}</p>
            <ul v-else-if="inferenceCandidates.length" role="list" class="glossary-inference-list">
              <GlossaryInferenceRow v-for="candidate in inferenceCandidates" :key="candidate.candidateId" :candidate="candidate" :target-language="targetLanguage" :busy="busy" @accept="reviewInference({ action: 'acceptInference', candidateId: candidate.candidateId, target: $event })" @dismiss="reviewInference({ action: 'rejectInference', candidateId: candidate.candidateId })" @editing="setEditing" />
            </ul>
            <div v-if="reviewProblem" class="glossary-failure">
              <p role="alert">{{ t(reviewProblem.key) }}</p>
              <BlButton v-if="reviewProblem.retry" data-glossary-inference-retry size="sm" :disabled="busy" @click="reviewInference(reviewProblem.retry!)">{{ t('settingsRetry') }}</BlButton>
            </div>
            <BlNotice v-if="reviewStatus || inferenceUndo" state="success" :message="t(reviewStatus || 'glossaryInferenceUndoAvailable')" compact>
              <template v-if="inferenceUndo" #action><BlButton data-glossary-inference-undo size="sm" :disabled="busy" @click="reviewInference(inferenceUndo!)">{{ t('glossaryUndoAction') }}</BlButton></template>
            </BlNotice>
          </template>
        </BlDisclosure>
        <BlDisclosure v-if="entries.unseen.length" v-model:open="unseenOpen" data-glossary-unseen :label="t('glossaryUnseenCount', { p1: entries.unseen.length })">
          <template v-if="unseenOpen"><GlossaryEntryRow v-for="entry in entries.unseen" :key="entry.entityId" :entry="entry" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" :editing="editingId === entry.entityId" @edit="startEdit(entry)" @cancel="cancelEdit(entry.entityId)" @save="saveTerm($event, entry)" @delete="deleteEntry(entry)" @restore="restoreEntry(entry)" @editing="setEditing" /></template>
        </BlDisclosure>
        <BlDisclosure v-if="entries.deleted.length" v-model:open="deletedOpen" :label="t('glossaryDeletedCount', { p1: entries.deleted.length })">
          <template v-if="deletedOpen"><GlossaryEntryRow v-for="entry in entries.deleted" :key="entry.entityId" :entry="entry" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" @restore="restoreEntry(entry)" /></template>
        </BlDisclosure>
      </template>
      <GlossaryTermForm v-if="adding && selection && !view" :initial="{ source: prefill, target: '', aliases: '', reading: '' }" :source-language="sourceLanguage" :target-language="targetLanguage" :busy="busy" autofocus @save="saveTerm($event)" @cancel="cancelAdd" @editing="setEditing" />
      <p v-if="view && !changing" class="glossary-help glossary-footer">{{ t('glossaryFooterHelp') }}</p>
      <template v-if="!view && !selection">
        <label class="glossary-search"><span class="bl2-sr-only">{{ t('glossarySearchLibrary') }}</span><Search class="glossary-search-icon" :size="15" :stroke-width="2" aria-hidden="true" /><BlInput id="glossary-library-search" v-model="search" type="search" :placeholder="t('glossarySearchLibraryPlaceholder')" /></label>
        <BlNotice v-if="!works.length && !errorText" state="empty" :message="t('glossaryLibraryEmpty')" />
        <p v-else-if="!filteredWorks.length && !errorText" class="glossary-help" role="status">{{ t('glossaryNoMatchingWorks') }}</p>
        <ul v-if="filteredWorks.length" class="glossary-library" role="list">
          <li v-for="work in filteredWorks" :key="work.workId">
            <button type="button" class="glossary-library-work" @click="goWork(work.workId)">
              <span class="glossary-library-title" dir="auto">{{ work.title }}</span>
              <span class="glossary-library-count">{{ t('glossaryEntryCount', { count: work.entryCount, p1: work.entryCount }) }} <b aria-hidden="true">›</b></span>
              <span class="glossary-library-meta">{{ workSources(work) }}<template v-if="work.fetchedAt"> · {{ dateFormatter.format(work.fetchedAt) }}</template></span>
            </button>
          </li>
        </ul>
      </template>
    </template>
    <BlConfirmDialog :open="confirmDelete" :title="t('glossaryDeleteWorkAction')" :description="t('glossaryDeleteWorkWarning')" :confirm-label="t('glossaryDeleteWorkAction')" confirm-variant="danger" :cancel-label="t('glossaryCancelAction')" :busy="busy" :error="errorText" :trigger="confirmTrigger" :fallback-focus="heading" @update:open="confirmDelete = $event" @confirm="deleteWork" />
  </section>
</template>
<style scoped>
.glossary-page { display: grid; gap: 16px; min-width: 0; }
.glossary-page-heading { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 4px 12px; }
.glossary-page-heading > :first-child { grid-column: 1; justify-self: start; margin-inline-start: -8px; }
.glossary-page-heading h1 { grid-column: 1; margin: 0; font-size: 24px; line-height: 1.25; letter-spacing: -.01em; overflow-wrap: anywhere; color: var(--bl2-fg); }
.glossary-page-heading h1:focus-visible { outline: 2px solid var(--bl2-focus); outline-offset: 4px; }
.glossary-work-menu { position: relative; grid-column: 2; grid-row: 1; }
.glossary-work-menu-items { position: absolute; inset-inline-end: 0; top: calc(100% + 4px); z-index: 5; display: grid; min-width: 200px; padding: 5px; border: 1px solid var(--bl2-rule-2); border-radius: 11px; background-color: var(--bl2-surface); background-image: var(--bl2-surface-grad); box-shadow: var(--bl2-float-shadow); }
.glossary-work-menu-items :deep([data-bl2-part='button']) { width: 100%; }
.glossary-work-menu-items :deep(.bl2-button-face) { justify-content: flex-start; }
.glossary-language-line, .glossary-source-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; color: var(--bl2-muted); font-size: 13px; }
.glossary-source-line { margin-top: -8px; font-size: 12px; }
.glossary-pair { color: var(--bl2-fg); font-weight: 700; }
.glossary-source-line a { color: var(--bl2-action-fg); font-weight: 700; min-height: 24px; }
.glossary-language-line :deep([data-bl2-part='select']) { flex: 0 1 160px; max-width: 100%; }
.glossary-help { margin: 0; color: var(--bl2-muted); font-size: 13px; line-height: 1.5; }
.glossary-footer { font-size: 12px; }
.glossary-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.glossary-search { position: relative; display: flex; flex: 1 1 220px; min-width: 0; }
.glossary-search-icon { position: absolute; inset-inline-start: 11px; top: 50%; translate: 0 -50%; color: var(--bl2-muted); pointer-events: none; z-index: 1; }
.glossary-search :deep(input) { padding-inline-start: 32px; }
.glossary-search :deep([data-bl2-part='input-wrap']), .glossary-search :deep(.bl2-input-face) { flex: 1; }
.glossary-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: -8px; }
.glossary-filters :deep([data-bl2-part='select']) { flex: 1 1 140px; }
.glossary-group-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: -10px; color: var(--bl2-fg); }
.glossary-group-heading h2 { margin: 0; font-size: 13px; font-weight: 700; }
.glossary-group-heading span { color: var(--bl2-muted); font-size: 13px; font-weight: 700; }
.glossary-group-empty { margin: 0; padding: 11px 14px; border: 1px dashed var(--bl2-rule-2); border-radius: 10px; color: var(--bl2-muted); font-size: 13px; line-height: 1.45; }
.glossary-inference-list { margin: 0; padding: 0; list-style: none; }
.glossary-inference-summary-pair { color: var(--bl2-muted); font-size: 12px; white-space: nowrap; }
.glossary-inference-pair { margin: 0; color: var(--bl2-fg); font-size: 13px; font-weight: 700; }
.glossary-page :deep([data-glossary-inference-review] button) { scroll-margin-block: 12px; }
.glossary-failure { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; color: var(--bl2-status-error-fg); }
.glossary-failure p { flex: 1 1 240px; margin: 0; font-size: 13px; line-height: 1.5; }
.glossary-library { margin: 0; padding: 0; list-style: none; overflow: hidden; border: 1px solid var(--bl2-rule-2); border-radius: 14px; background-color: var(--bl2-surface); background-image: var(--bl2-surface-grad); }
.glossary-library li + li { border-top: 1px solid var(--bl2-rule); }
.glossary-library-work { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 12px; width: 100%; min-height: 56px; padding: 12px 16px; border: 0; background: transparent; color: var(--bl2-fg); font: inherit; text-align: start; cursor: pointer; }
.glossary-library-work:focus-visible { outline: 2px solid var(--bl2-focus); outline-offset: -2px; }
@media (hover: hover) and (pointer: fine) { .glossary-library-work:hover { background-color: var(--bl2-inset); } }
.glossary-library-title { font-size: 15px; font-weight: 700; overflow-wrap: anywhere; }
.glossary-library-count { font-size: 13px; font-weight: 700; white-space: nowrap; }
.glossary-library-count b { color: var(--bl2-action-fg); }
.glossary-library-meta { color: var(--bl2-muted); font-size: 12px; overflow-wrap: anywhere; }
</style>
