<!--
[INPUT]: 当前播放状态、诊断记录和扩展消息。
[OUTPUT]: 当前视频的字幕状态与快捷操作。
[POS]: 用量页的播放诊断入口。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlConfirmDialog from "@/components/soft/BlConfirmDialog.vue";
import BlNotice from "@/components/soft/BlNotice.vue";
import {
  activatePlaybackTab, cacheAction, clearCache, getSettingsSource, getTabState, onDiagnosticsChanged,
  onPlaybackDiagnosticsChanged, onProviderHealthChanged, queryActiveTabs, retryProvider,
  type CacheActionName, type PageState, type PlaybackDiagnosticsState, type TabRef,
} from "@/lib/runtime";
import { siteForUrl } from "../../../../extension/src/siteRegistry";
import { isPlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { localeBcp47 } from "../../../../extension/src/localeRegistry";
import { mapPlaybackStatus } from "../../../../extension/src/playbackStatusCopy";
import { mediaIdOf } from "@/lib/pageState";
import { resolveCurrentPlayback, type CurrentPlaybackView } from "./currentPlayback";
import TranslationLiveStrip from "./TranslationLiveStrip.vue";
import TranslationLiveModal from "./TranslationLiveModal.vue";
import { liveTone } from "./translationLive";

const props = withDefaults(defineProps<{ drawer?: boolean; providerName?: string; providerModel?: string; active?: boolean }>(), {
  active: true,
  drawer: false,
  providerName: "",
  providerModel: "",
});
const emit = defineEmits<{
  navigate: [group: "ai"];
  status: [diagnostics: PlaybackDiagnosticsState | null, mediaId: string | null];
  "open-reason": [];
  "change-model": [];
}>();

interface PlaybackTarget { tabId: number; mediaId: string }
interface PlaybackDisplay extends PlaybackTarget {
  siteName: string;
  title: string | null;
  source: PlaybackDiagnosticsState["source"] | null;
  tone: "error" | "warning" | "success" | "neutral";
}
interface PlaybackSnapshot { view: CurrentPlaybackView; current: PlaybackDisplay | null; candidates: PlaybackDisplay[] }
const unavailablePlayback: PlaybackSnapshot = { view: { kind: "unavailable" }, current: null, candidates: [] };
type PlaybackAction = Exclude<CacheActionName, "clear-all">;
const actionMessages = {
  changed: ["diagnosticsPlaybackTargetChanged", "Could not verify the current video. Choose the action again for the current video."],
  "retranslate-started": ["diagnosticsPlaybackRetranslateStarted", "Retranslation requested for this video."],
  "retranslate-failed": ["diagnosticsPlaybackRetranslateFailed", "Could not start retranslation. Try again."],
  cleared: ["diagnosticsPlaybackClearSucceeded", "This video’s cache was cleared."],
  "clear-failed": ["diagnosticsPlaybackClearFailed", "Could not clear this video’s cache. Try again."],
  "clear-playback-unavailable": ["diagnosticsPlaybackClearPlaybackUnavailable", "This video’s saved cache was cleared, but its playback tab could not be refreshed."],
} as const;
type ActionOutcome = keyof typeof actionMessages;

const { t, i18next } = useTranslation();
const view = shallowRef<CurrentPlaybackView>({ kind: "none" });
const loaded = ref(false);
const currentDisplay = shallowRef<PlaybackDisplay | null>(null);
const playbackChoices = shallowRef<PlaybackDisplay[]>([]);
const switchingTab = ref<number | null>(null);
const switchFailed = ref(false);
const now = ref(Date.now());
const heading = ref<HTMLElement>();
const actionTrigger = shallowRef<HTMLElement>();
const confirmation = shallowRef<{ action: PlaybackAction; target: PlaybackTarget } | null>(null);
const actionBusy = ref(false);
const actionOutcome = ref<ActionOutcome | null>(null);
let selectedPlayback: PlaybackTarget | null = null;
let alive = false;
let refreshing = false;
let queued = false;
let pollTimer: number | undefined;
let refreshScope = 0;
let offDiagnostics: (() => void) | undefined;
let offPlaybackDiagnostics: (() => void) | undefined;
let offProviderHealth: (() => void) | undefined;
const retryingProvider = ref(false);
const liveModalOpen = ref(false);
const liveTrigger = shallowRef<HTMLElement>();

function playbackTarget(playback: CurrentPlaybackView): PlaybackTarget | null {
  if (playback.kind !== "playback") return null;
  const mediaId = mediaIdOf(playback.state);
  return mediaId ? { tabId: playback.tabId, mediaId } : null;
}
function samePlayback(a: PlaybackTarget | null, b: PlaybackTarget): boolean {
  return a !== null && a.tabId === b.tabId && a.mediaId === b.mediaId;
}
const target = computed(() => playbackTarget(view.value));
const diagnostics = computed(() => view.value.kind === "playback" ? view.value.diagnostics : null);
const liveCues = computed(() => view.value.kind === "playback" ? view.value.state.liveTranslationPreview ?? [] : []);
watch([() => target.value?.tabId, () => target.value?.mediaId], () => {
  liveModalOpen.value = false;
  if (!confirmation.value && actionOutcome.value !== "changed") actionOutcome.value = null;
});
// Polls return new objects even when the public snapshot has the same values.
watch([() => target.value?.mediaId, () => JSON.stringify(diagnostics.value)], () => {
  emit("status", diagnostics.value, target.value?.mediaId ?? null);
});

function hasLiveMetrics(state: PlaybackDiagnosticsState | null): state is PlaybackDiagnosticsState {
  return (state?.source === "ai" || state?.source === "cached") && !state.failure;
}
const isAiSource = computed(() => diagnostics.value?.source === "ai" || diagnostics.value?.source === "cached");
const canRetryProvider = computed(() => diagnostics.value?.failure?.classification === "user_action"
  && diagnostics.value.failure.reason !== "provider_missing");
const canRunActions = computed(() => isAiSource.value && !diagnostics.value?.failure && target.value !== null);
const statusCopy = computed(() => {
  const state = diagnostics.value;
  if (!state) return null;
  return mapPlaybackStatus(state, t, typeof state.retryAt === "number" && state.retryAt > now.value ? { nowMs: now.value } : {});
});
const statusTone = computed(() => {
  switch (statusCopy.value?.tone) {
    case "success": return "success";
    case "warning": return "warning";
    case "error": return "danger";
    case "pending": return "accent";
    default: return "neutral";
  }
});
const dotTone = computed(() => statusCopy.value?.tone === "pending" ? "neutral" : statusCopy.value?.tone);
const isPlatform = computed(() => diagnostics.value?.source === "site" && !diagnostics.value.failure);
const showBand = computed(() => !isAiSource.value || statusCopy.value?.tone !== "success");
const liveState = computed(() => hasLiveMetrics(diagnostics.value) ? diagnostics.value : null);
const showAiMetrics = computed(() => liveState.value !== null);
const expandLabel = computed(() => t("translationLiveExpand"));
watch(showAiMetrics, (show) => { if (!show) liveModalOpen.value = false; });
const currentProvider = computed(() => {
  if (!showAiMetrics.value) return "";
  const liveName = diagnostics.value?.providerName?.trim() ?? "";
  const selectedName = props.providerName.trim();
  const selectedModel = props.providerModel.trim();
  const name = liveName || selectedName;
  const model = !liveName || liveName === selectedName ? selectedModel : "";
  return [name, model].filter(Boolean).join(" · ");
});
const cueLabel = computed(() => {
  switch (diagnostics.value?.cue?.status) {
    case "ready": return t("diagnosticsPlaybackCueReady", { defaultValue: "Active subtitle ready" });
    case "waiting": return t("diagnosticsPlaybackCueWaiting", { defaultValue: "Active subtitle waiting" });
    default: return t("diagnosticsPlaybackNoActiveCue", { defaultValue: "No active subtitle cue" });
  }
});
const inFlightCount = computed(() => diagnostics.value?.inFlight ?? 0);
const ambiguousText = computed(() => view.value.kind === "ambiguous" ? t("diagnosticsPlaybackAmbiguous", {
  defaultValue: "{{p1}} video tabs detected", p1: numberText(view.value.count),
}) : "");
const numberText = (value: number) => value.toLocaleString(localeBcp47(i18next.language));
function sentenceCount(count: number): string {
  return t("diagnosticsPlaybackSentenceCount", {
    defaultValue_one: "{{p1}} line", defaultValue_other: "{{p1}} lines", count, p1: numberText(count),
  });
}
const videoMeta = computed(() => {
  const current = currentDisplay.value;
  return current ? [current.siteName, current.title].filter(Boolean).join(" · ") : "";
});
const modalSubtitle = computed(() => [videoMeta.value, currentProvider.value].filter(Boolean).join(" · "));
const playbackMeta = computed(() => {
  const current = currentDisplay.value;
  if (!current?.siteName) return "";
  return t("diagnosticsPlaybackMeta", {
    defaultValue: "Current video · {{p1}}{{p2}}", p1: current.siteName, p2: current.title ? ` · ${current.title}` : "",
  });
});
const actionMessage = computed(() => {
  if (!actionOutcome.value) return "";
  const [key, defaultValue] = actionMessages[actionOutcome.value];
  return t(key, { defaultValue });
});
const actionNoticeTone = computed(() => {
  switch (actionOutcome.value) {
    case "retranslate-started":
    case "cleared": return "success";
    case "clear-playback-unavailable": return "warning";
    default: return "error";
  }
});
const retranslateLabel = computed(() => t("diagnosticsPlaybackRetranslate", { defaultValue: "Retranslate this video" }));
const clearLabel = computed(() => t("diagnosticsPlaybackClearCurrent", { defaultValue: "Clear this video’s cache" }));

function playbackTitle(raw: string | undefined, siteName: string): string | null {
  let title = raw?.trim() ?? "";
  if (!title || title.toLowerCase() === siteName.toLowerCase()) return null;
  for (const separator of [" - ", " | ", " — "]) {
    const suffix = `${separator}${siteName}`;
    if (title.toLowerCase().endsWith(suffix.toLowerCase())) {
      title = title.slice(0, -suffix.length).trim();
      break;
    }
  }
  return title || null;
}
function displayForTab(tabId: number, mediaId: string, state: PageState, tab?: TabRef): PlaybackDisplay {
  const route = siteForUrl(state.url);
  const siteName = route?.siteName ?? "";
  const tabRoute = tab?.url ? siteForUrl(tab.url) : null;
  const title = tabRoute && tabRoute.contextKey === route?.contextKey ? playbackTitle(tab?.title, siteName) : null;
  const status = isPlaybackDiagnosticsState(state.playbackDiagnostics) ? state.playbackDiagnostics : null;
  const tone = status?.failure?.classification === "user_action" ? "error"
    : status?.failure ? "warning"
    : status && status.source !== "none" ? "success" : "neutral";
  return { tabId, mediaId, siteName, title, source: status?.source ?? null, tone };
}
function sourceLabel(source: PlaybackDisplay["source"]): string {
  switch (source) {
    case "site": return t("diagnosticsPlaybackSourceSite", { defaultValue: "Platform subtitles" });
    case "cached": return t("diagnosticsPlaybackSourceCached", { defaultValue: "Cached translation" });
    case "ai": return t("diagnosticsPlaybackSourceAi", { defaultValue: "AI translation" });
    case "none": return t("diagnosticsPlaybackSourceNone", { defaultValue: "No second subtitle source" });
    default: return "";
  }
}
function playbackSwitchLabel(choice: PlaybackDisplay): string {
  return t("diagnosticsPlaybackSwitchLabel", {
    defaultValue: "Switch to {{p1}}{{p2}}", p1: choice.siteName, p2: choice.title ? ` · ${choice.title}` : "",
  });
}

async function readDrawerSource(includeLivePreview = false): Promise<PlaybackSnapshot> {
  const scope = refreshScope;
  const result = await getSettingsSource();
  if (!result?.ok || (includeLivePreview && !isCurrentRefresh(scope))) return unavailablePlayback;
  const source = result.source;
  if (!source || !Number.isSafeInteger(source.tabId)) return { view: { kind: "none" }, current: null, candidates: [] };
  const state = await getTabState(source.tabId, includeLivePreview);
  if (!state) return unavailablePlayback;
  if (state.siteId !== source.siteId || state.contextKey !== source.contextKey) {
    return { view: { kind: "none" }, current: null, candidates: [] };
  }
  const view = resolveCurrentPlayback([{ tabId: source.tabId, state }]);
  return {
    view,
    current: view.kind === "playback" ? displayForTab(view.tabId, mediaIdOf(view.state), view.state,
      { id: source.tabId, url: state.url, title: source.title }) : null,
    candidates: [],
  };
}

async function readActiveSource(): Promise<PlaybackSnapshot> {
  const scope = refreshScope;
  const pinned = selectedPlayback;
  const tabs = await queryActiveTabs({ throwOnFailure: true });
  if (!isCurrentRefresh(scope)) return unavailablePlayback;
  const candidates = tabs.filter((tab) => {
    if (!tab.url) return true;
    const route = siteForUrl(tab.url);
    return route?.active === true && route.isPlaybackPage;
  });
  const liveTabId = showAiMetrics.value && candidates.length === 1 ? target.value?.tabId : undefined;
  const snapshots = await Promise.all(candidates.map(async (tab) => ({ tab, state: await getTabState(tab.id, tab.id === liveTabId) })));
  if (!isCurrentRefresh(scope) || pinned !== selectedPlayback) return unavailablePlayback;
  const pinnedTab = pinned && snapshots.find(({ tab }) => tab.id === pinned.tabId);
  const selected = pinnedTab && pinnedTab.state && mediaIdOf(pinnedTab.state, pinnedTab.tab.url) === pinned?.mediaId ? pinnedTab : null;
  if (!pinnedTab || (pinnedTab.state && !selected)) selectedPlayback = null;
  const playback = resolveCurrentPlayback((selected ? [selected] : snapshots).map(({ tab, state }) => ({
    tabId: tab.id, url: tab.url, state,
  })));
  if (playback.kind === "playback") {
    const { tabId, state } = playback;
    const mediaId = mediaIdOf(state);
    const tab = snapshots.find(({ tab }) => tab.id === tabId)?.tab;
    if (tabId !== liveTabId && hasLiveMetrics(playback.diagnostics)) {
      const latest = resolveCurrentPlayback([{ tabId, url: tab?.url ?? state.url, state: await getTabState(tabId, true) }]);
      if (latest.kind !== "playback" || mediaIdOf(latest.state) !== mediaId) return unavailablePlayback;
      return { view: latest, current: displayForTab(tabId, mediaId, latest.state, tab), candidates: [] };
    }
    return { view: playback, current: displayForTab(tabId, mediaId, state, tab), candidates: [] };
  }
  if (playback.kind === "ambiguous") {
    const choices = snapshots.flatMap(({ tab, state }) => {
      const mediaId = mediaIdOf(state, tab.url);
      return state && mediaId ? [displayForTab(tab.id, mediaId, state, tab)] : [];
    });
    return { view: playback, current: null, candidates: choices };
  }
  if (playback.kind === "none" && snapshots.some(({ tab, state }) => typeof tab.url === "string" && state === null)) {
    return unavailablePlayback;
  }
  return { view: playback, current: null, candidates: [] };
}

function canRefresh(): boolean { return alive && props.active && !document.hidden; }
function isCurrentRefresh(scope: number): boolean { return scope === refreshScope && canRefresh(); }
function stopPolling(): void {
  if (pollTimer === undefined) return;
  window.clearTimeout(pollTimer);
  pollTimer = undefined;
}
function schedulePoll(): void {
  stopPolling();
  if (canRefresh() && !refreshing) {
    pollTimer = window.setTimeout(() => void refresh(), inFlightCount.value > 0 || liveModalOpen.value ? 450 : 2000);
  }
}
async function refresh(): Promise<void> {
  if (!canRefresh()) return;
  if (refreshing) { queued = true; return; }
  stopPolling();
  refreshing = true;
  do {
    queued = false;
    const scope = refreshScope;
    const next = await (props.drawer ? readDrawerSource(true) : readActiveSource()).catch(() => unavailablePlayback);
    if (!isCurrentRefresh(scope)) continue;
    now.value = Date.now();
    view.value = next.view;
    currentDisplay.value = next.current;
    playbackChoices.value = next.candidates;
    if (next.view.kind !== "ambiguous") switchFailed.value = false;
    loaded.value = true;
  } while (queued && canRefresh());
  refreshing = false;
  schedulePoll();
}
async function switchToPlayback(choice: PlaybackDisplay): Promise<void> {
  if (switchingTab.value !== null) return;
  switchingTab.value = choice.tabId;
  switchFailed.value = false;
  try {
    const result = await activatePlaybackTab(choice.tabId);
    if (!alive) return;
    if (result.ok) {
      refreshScope++;
      selectedPlayback = choice;
      await refresh();
    } else switchFailed.value = true;
  } catch {
    if (alive) switchFailed.value = true;
  } finally {
    if (alive) switchingTab.value = null;
  }
}

function requestAction(action: PlaybackAction, event: MouseEvent): void {
  if (!canRunActions.value || !target.value || actionBusy.value || confirmation.value) return;
  actionOutcome.value = null;
  actionTrigger.value = event.currentTarget as HTMLElement;
  confirmation.value = { action, target: target.value };
}
function cancelAction(open: boolean): void {
  if (!open && !actionBusy.value) {
    confirmation.value = null;
    actionOutcome.value = null;
  }
}
async function runAction(action: PlaybackAction, chosen: PlaybackTarget): Promise<ActionOutcome> {
  if (!samePlayback(target.value, chosen)) return "changed";
  const drawer = props.drawer;
  const latest = drawer ? (await readDrawerSource()).view
    : resolveCurrentPlayback([{ tabId: chosen.tabId, state: await getTabState(chosen.tabId) }]);
  if (!alive || drawer !== props.drawer || !samePlayback(target.value, chosen) || !samePlayback(playbackTarget(latest), chosen)
    || latest.kind !== "playback" || latest.diagnostics.failure
    || (latest.diagnostics.source !== "ai" && latest.diagnostics.source !== "cached")) return "changed";

  const clearing = action === "clear-current";
  if (clearing && !(await clearCache(chosen.mediaId)).ok) return "clear-failed";
  // The content handler checks the same media ID again before resetting its session projection.
  const response = await cacheAction(chosen.tabId, action, chosen.mediaId).catch(() => null);
  if (!response?.ok || response.mediaId !== chosen.mediaId) {
    return clearing ? "clear-playback-unavailable" : "retranslate-failed";
  }
  return clearing ? "cleared" : "retranslate-started";
}
async function confirmAction(): Promise<void> {
  const pending = confirmation.value;
  if (!pending || actionBusy.value) return;
  actionBusy.value = true;
  actionOutcome.value = null;
  const outcome = await runAction(pending.action, pending.target).catch(() => (
    pending.action === "clear-current" ? "clear-failed" as const : "retranslate-failed" as const
  ));
  if (!alive) return;
  actionBusy.value = false;
  actionOutcome.value = outcome;
  if (outcome !== "clear-failed" && outcome !== "retranslate-failed") confirmation.value = null;
  void refresh();
}
function runPrimaryAction(): void {
  const kind = statusCopy.value?.primaryAction?.kind;
  if (kind === "open-ai-settings") emit("navigate", "ai");
  else if (kind === "change-model") emit("change-model");
}
async function runRetryProvider(): Promise<void> {
  if (retryingProvider.value) return;
  retryingProvider.value = true;
  try {
    await retryProvider();
    if (alive) void refresh();
  } finally {
    if (alive) retryingProvider.value = false;
  }
}
function openLiveModal(event: MouseEvent): void {
  liveTrigger.value = event.currentTarget as HTMLElement;
  liveModalOpen.value = true;
}
function onVisibility(): void {
  refreshScope++;
  if (document.hidden) stopPolling();
  else void refresh();
}
function onFocus(): void { void refresh(); }

watch(liveModalOpen, schedulePoll);
watch(() => props.active, (active) => {
  refreshScope++;
  if (active) void refresh();
  else {
    liveModalOpen.value = false;
    stopPolling();
  }
});
watch(() => props.drawer, () => {
  refreshScope++;
  liveModalOpen.value = false;
  selectedPlayback = null;
  loaded.value = false;
  view.value = { kind: "none" };
  void refresh();
});
onMounted(() => {
  alive = true;
  offDiagnostics = onDiagnosticsChanged(({ kind }) => {
    if (kind === "start" || kind === "finish") void refresh();
  });
  offPlaybackDiagnostics = onPlaybackDiagnosticsChanged((tabId) => {
    if (!target.value || target.value.tabId === tabId) void refresh();
  });
  offProviderHealth = onProviderHealthChanged(() => { void refresh(); });
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);
  void refresh();
});
onBeforeUnmount(() => {
  alive = false;
  stopPolling();
  offDiagnostics?.();
  offPlaybackDiagnostics?.();
  offProviderHealth?.();
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("focus", onFocus);
});
</script>

<template>
  <section class="data-section playback-section" :class="{ 'playback-drawer': drawer }" aria-labelledby="diagnostics-playback-heading">
    <h2 id="diagnostics-playback-heading" ref="heading" class="data-label" tabindex="-1">
      {{ t("diagnosticsPlaybackHeading", { defaultValue: "Current playback" }) }}
    </h2>
    <BlCard class="pb-card" :class="{ 'pb-live': showAiMetrics }">
      <p v-if="!loaded" class="pb-message pb-meta" role="status" aria-live="polite" aria-busy="true">
        {{ t("diagnosticsLoading") }}
      </p>
      <template v-else-if="view.kind === 'playback' && statusCopy">
        <div class="pb-head">
          <div class="pb-head-main">
            <span v-if="liveState" class="live-dot" :class="{ 'is-active': inFlightCount > 0 }"
              :data-tone="liveTone(liveState)" aria-hidden="true" />
            <span v-else class="bl2-dot pb-dot" :data-tone="dotTone" aria-hidden="true" />
            <strong class="pb-title">{{ statusCopy.title }}</strong>
          </div>
          <span v-if="statusTone === 'danger'" class="bl2-tag pb-tag" data-variant="error">
            {{ t("playbackStatusNeedsActionShortTitle", { defaultValue: "Action needed" }) }}
          </span>
          <span v-else-if="isPlatform && videoMeta" class="bl2-tag pb-tag">{{ videoMeta }}</span>
          <div v-else-if="currentProvider || (!drawer && showAiMetrics)" class="pb-head-right">
            <span v-if="currentProvider" class="bl2-tag pb-tag" data-variant="mono"
              :title='t("diagnosticsPlaybackProvider", { defaultValue: "AI service" })'>{{ currentProvider }}</span>
            <BlButton v-if="!drawer && showAiMetrics" class="pb-expand" size="sm" :aria-label="expandLabel"
              aria-haspopup="dialog" :aria-expanded="liveModalOpen" @click="openLiveModal">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5l4.5-4.5" />
              </svg>
              {{ expandLabel }}
            </BlButton>
          </div>
        </div>
        <div v-if="showBand" class="pb-band playback-status" :data-tone="statusTone">
          <span>{{ statusCopy.detail }}</span>
          <span v-if="isPlatform" class="bl2-tag pb-tag" :data-variant="diagnostics?.cue?.status === 'ready' ? 'success' : undefined">
            {{ cueLabel }}
          </span>
          <span v-else-if="!diagnostics?.failure && !isAiSource && videoMeta" class="pb-meta">{{ videoMeta }}</span>
        </div>
        <template v-if="liveState">
          <TranslationLiveStrip :state="liveState" :cues="liveCues" :video-label="playbackMeta" />
          <dl class="pb-metrics">
            <div v-if="diagnostics?.newTranslatedCues !== undefined" class="pb-metric">
              <dt>{{ t("diagnosticsPlaybackVideoNewCues", { defaultValue: "New AI translations" }) }}</dt>
              <dd class="pb-number">{{ sentenceCount(diagnostics.newTranslatedCues) }}</dd>
            </div>
            <div v-if="diagnostics?.cacheHits !== undefined" class="pb-metric">
              <dt>{{ t("diagnosticsPlaybackVideoCacheHits", { defaultValue: "Cached translations reused" }) }}</dt>
              <dd class="pb-number">{{ sentenceCount(diagnostics.cacheHits) }}</dd>
            </div>
            <div class="pb-metric">
              <dt>{{ t("diagnosticsPlaybackCueLabel", { defaultValue: "Active cue" }) }}</dt>
              <dd>{{ cueLabel }}</dd>
            </div>
          </dl>
        </template>
        <div v-if="statusCopy.primaryAction || statusCopy.secondaryAction || canRetryProvider || canRunActions" class="pb-footer">
          <div class="pb-actions">
            <BlButton v-if="statusCopy.primaryAction?.kind === 'open-ai-settings' || statusCopy.primaryAction?.kind === 'change-model'" variant="primary" size="sm" @click="runPrimaryAction">
              {{ statusCopy.primaryAction.kind === 'change-model'
                ? statusCopy.primaryAction.label
                : statusTone === 'danger' ? t('diagnosticsPlaybackOpenAiSettings', { defaultValue: 'Open AI settings' }) : statusCopy.primaryAction.label }}
            </BlButton>
            <BlButton v-if="statusCopy.secondaryAction?.kind === 'view-reason'" size="sm" @click="emit('open-reason')">
              {{ statusCopy.secondaryAction.label }}
            </BlButton>
            <BlButton v-if="canRetryProvider" size="sm" :disabled="retryingProvider" @click="runRetryProvider">
              {{ t("settingsRetry", { defaultValue: "Retry" }) }}
            </BlButton>
            <template v-if="canRunActions">
              <BlButton size="sm" :disabled="actionBusy" @click="requestAction('retranslate', $event)">{{ retranslateLabel }}</BlButton>
              <BlButton size="sm" :disabled="actionBusy" @click="requestAction('clear-current', $event)">{{ clearLabel }}</BlButton>
            </template>
          </div>
          <BlButton v-if="canRunActions" variant="text" size="sm" @click="emit('navigate', 'ai')">
            {{ t("diagnosticsPlaybackAiSettings", { defaultValue: "AI settings" }) }} <span aria-hidden="true">→</span>
          </BlButton>
          <span v-else-if="videoMeta" class="pb-meta">{{ videoMeta }}</span>
        </div>
      </template>
      <div v-else-if="view.kind === 'none'" class="pb-message">
        <div class="pb-head-main">
          <span class="bl2-dot" aria-hidden="true" />
          <strong>{{ t("diagnosticsPlaybackNoneTitle", { defaultValue: "No supported video detected" }) }}</strong>
        </div>
        <p class="pb-meta">
          {{ t("diagnosticsPlaybackNone", { defaultValue: "Open a supported video to see subtitle status and quick actions." }) }}
        </p>
      </div>
      <div v-else-if="view.kind === 'ambiguous'" class="pb-choice-panel">
        <div class="pb-head-main">
          <span class="bl2-dot pb-dot" data-tone="warning" aria-hidden="true" />
          <strong>{{ ambiguousText }}</strong>
        </div>
        <ul v-if="playbackChoices.length" class="bl2-well pb-choices"
          :aria-label='t("diagnosticsPlaybackChoices", { defaultValue: "Choose a video to view" })'>
          <li v-for="choice in playbackChoices" :key="choice.tabId">
            <button type="button" class="pb-choice" :aria-label="playbackSwitchLabel(choice)"
              :aria-busy="switchingTab === choice.tabId || undefined" :disabled="switchingTab !== null" @click="switchToPlayback(choice)">
              <span class="bl2-dot pb-dot" :data-tone="choice.tone" aria-hidden="true" />
              <span class="pb-choice-copy">
                <strong>{{ choice.siteName }}</strong>
                <span v-if="choice.title || choice.source" class="pb-meta">
                  {{ [choice.title, sourceLabel(choice.source)].filter(Boolean).join(" · ") }}
                </span>
              </span>
              <span class="pb-choice-action">{{ t("diagnosticsPlaybackSwitch", { defaultValue: "Switch to this video" }) }} <span aria-hidden="true">→</span></span>
            </button>
          </li>
        </ul>
        <p v-if="switchFailed" class="pb-switch-error" role="status">
          {{ t("diagnosticsPlaybackSwitchFailed", { defaultValue: "Could not switch to this video. Try again." }) }}
        </p>
      </div>
      <div v-else class="pb-message">
        <BlNotice state="error" :message='t("diagnosticsPlaybackUnavailable", { defaultValue: "Could not read the current playback status." })'>
          <template #action>
            <BlButton variant="text" size="sm" @click="refresh">
              {{ t("diagnosticsPlaybackRefresh", { defaultValue: "Read again" }) }}
            </BlButton>
          </template>
        </BlNotice>
      </div>
      <div v-if="actionOutcome && !confirmation" class="pb-feedback">
        <BlNotice :state="actionNoticeTone" :message="actionMessage" />
      </div>
    </BlCard>
    <TranslationLiveModal v-if="!drawer && active && liveState" v-model:open="liveModalOpen"
      :state="liveState" :cues="liveCues" :subtitle="modalSubtitle" :return-focus="liveTrigger" :fallback-focus="heading" />
    <BlConfirmDialog
      :open="confirmation !== null"
      :title="confirmation?.action === 'clear-current' ? clearLabel : retranslateLabel"
      :description="confirmation?.action === 'clear-current'
        ? t('diagnosticsPlaybackClearConfirm', { defaultValue: 'This removes saved subtitles for this video. New AI requests during playback may incur charges.' })
        : t('diagnosticsPlaybackRetranslateConfirm', { defaultValue: 'This starts a new translation for this video using your AI service. Your provider may charge for these requests.' })"
      :confirm-label="confirmation?.action === 'clear-current' ? clearLabel : retranslateLabel"
      :confirm-variant="confirmation?.action === 'clear-current' ? 'danger' : 'primary'"
      :cancel-label='t("commonCancel", { defaultValue: "Cancel" })'
      :busy-label="confirmation?.action === 'clear-current'
        ? t('commonClearing', { defaultValue: 'Clearing…' })
        : t('diagnosticsPlaybackRetranslating', { defaultValue: 'Starting translation…' })"
      :busy="actionBusy"
      :error="confirmation && actionOutcome ? actionMessage : undefined"
      :trigger="actionTrigger"
      :fallback-focus="heading"
      @update:open="cancelAction"
      @confirm="confirmAction"
    />
  </section>
</template>

<style scoped>
.playback-section { --pb-inline-padding: 18px; }
.playback-drawer { --pb-inline-padding: 14px; }
.pb-card :deep(.bl2-card-body) { gap: 0; padding: 0; }
.pb-head,
.pb-band,
.pb-footer,
.pb-head-right,
.pb-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.pb-head,
.pb-band,
.pb-footer { justify-content: space-between; }
.pb-head { padding: 14px var(--pb-inline-padding); }
.pb-live .pb-head { gap: 10px; padding-block: 15px; }
.pb-head-main { display: flex; align-items: center; gap: 9px; min-width: 0; overflow-wrap: anywhere; }
.pb-title { font-size: 15px; line-height: 1.5; }
.pb-tag { min-height: unset; padding: 3px 8px; border: 0; font-weight: 600; }
.pb-tag[data-variant="mono"] { font-size: 11px; }
.pb-dot[data-tone="success"] { box-shadow: 0 0 0 3px var(--bl2-status-success-soft); }
.pb-dot[data-tone="warning"] { box-shadow: 0 0 0 3px var(--bl2-status-warning-soft); }
.pb-dot[data-tone="error"] { box-shadow: 0 0 0 3px var(--bl2-status-error-soft); }
.pb-band {
  padding: 10px var(--pb-inline-padding);
  border-top: 1px solid var(--bl2-rule);
  color: var(--bl2-fg-2);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.pb-band[data-tone="warning"] { background: var(--bl2-status-warning-soft); color: var(--bl2-status-warning-fg); }
.pb-band[data-tone="danger"] { background: var(--bl2-status-error-soft); color: var(--bl2-status-error-fg); }
.pb-band[data-tone="accent"] { background: color-mix(in srgb, var(--bl2-ref-coral) 10%, transparent); }
.pb-band:last-child {
  border-end-start-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  border-end-end-radius: calc(var(--bl2-ref-radius-lg) - 1px);
}
.pb-meta { color: var(--bl2-muted); font-size: 12.5px; overflow-wrap: anywhere; }
.pb-metrics {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  margin: 0;
  border-top: 1px solid var(--bl2-rule);
}
.pb-metric { display: grid; gap: 3px; padding: 12px var(--pb-inline-padding); overflow-wrap: anywhere; }
.pb-metric + .pb-metric { border-inline-start: 1px solid var(--bl2-rule); }
.pb-metric dt { color: var(--bl2-muted); font-size: 11.5px; }
.pb-metric dd { margin: 0; font-size: 13.5px; font-weight: 700; }
.pb-metric .pb-number { font: 700 15px / 1.5 var(--bl2-font-mono); font-variant-numeric: tabular-nums; }
.playback-drawer .pb-metrics:has(.pb-metric + .pb-metric) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-flow: row;
}
.playback-drawer .pb-metric { padding-block: 10px; }
.playback-drawer .pb-metric:nth-child(3) {
  grid-column: 1 / -1;
  border-inline-start: 0;
  border-top: 1px solid var(--bl2-rule);
}
.pb-footer {
  padding: 11px var(--pb-inline-padding);
  border-top: 1px solid var(--bl2-rule);
  background: color-mix(in srgb, var(--bl2-muted) 5%, transparent);
  border-end-start-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  border-end-end-radius: calc(var(--bl2-ref-radius-lg) - 1px);
}
.pb-footer:has(+ .pb-feedback) { border-end-start-radius: 0; border-end-end-radius: 0; }
.pb-feedback { padding: 10px var(--pb-inline-padding); border-top: 1px solid var(--bl2-rule); }
.pb-message { display: grid; gap: 3px; padding: 14px var(--pb-inline-padding); }
.pb-choice-panel { display: grid; gap: 12px; padding: 16px var(--pb-inline-padding); }
.pb-choices { list-style: none; margin: 0; padding: 6px; gap: 4px; border: 0; }
.pb-choice {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: var(--bl2-surface);
  color: var(--bl2-fg);
  text-align: left;
  cursor: pointer;
}
.pb-choice:not(:disabled):hover { border-color: var(--bl2-rule-2); }
.pb-choice:focus-visible { outline-offset: -2px; }
.pb-choice:disabled { opacity: .6; cursor: not-allowed; }
.pb-choice-copy { display: grid; gap: 2px; flex: 1; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.pb-choice-copy .pb-meta { font-size: 12px; }
.pb-choice-action { color: var(--bl2-action-fg); font-size: 12.5px; font-weight: 700; }
.pb-switch-error { color: var(--bl2-status-error-fg); font-size: 12.5px; }
</style>
