<!--
[INPUT]: 当前标签、后台选定的播放帧、站点授权与持久偏好。
[OUTPUT]: 提供总开关、本站开关、播放状态和设置入口。
[POS]: 扩展工具栏入口，按标签和媒体身份校验异步响应。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from "vue";
import { useTranslation } from "i18next-vue";
import BlThemeRoot from "../components/soft/BlThemeRoot.vue";
import BlBrandMark from "../components/soft/BlBrandMark.vue";
import BlSwitch from "../components/soft/BlSwitch.vue";
import BlButton from "../components/soft/BlButton.vue";
import { loadSettings, writeSettings, onSettingsChanged, type SettingsPatch } from "../lib/storage";
import { callExtension } from "../lib/runtime";
import { getSite, siteForUrl, youtubeEmbedId } from "../../../extension/src/siteRegistry";
import { authorizeAndEnableSite, siteOrigins } from "../settings/settingsBridge";
import type { StoredSettings } from "../../../extension/src/settingsTypes";
import { mapPlaybackStatus } from "../../../extension/src/playbackStatusCopy";
import { activeEmbedUrl, buildPopupModel, siteToggleUpdate, type PopupStatus } from "./model";
const { t, i18next } = useTranslation();
const settings = ref<StoredSettings | null>(null);
const url = ref("");
const tabId = ref<number | null>(null);
const authorized = ref(false);
const response = ref<unknown>(null);
const reading = ref(true);
const busy = ref(false);
const authBusy = ref(false);
const readFailed = ref(false);
const actionFailure = ref<{ key: string; retry: () => void } | null>(null);
const model = computed(() =>
  settings.value && !reading.value
    ? buildPopupModel(url.value, settings.value, authorized.value, response.value)
    : null,
);
// 第二行的站点名称只依赖当前 URL：设置读失败时仍要说出这是哪个站点。
const site = computed(() => siteForUrl(url.value));
const embedded = computed(() => Boolean(youtubeEmbedId(url.value)));
const optionalSite = computed(() => Boolean(site.value && getSite(site.value.siteId)?.registration === "optional"));
const siteLabel = computed(() => {
  if (embedded.value) return t("popupYouTubeEmbed");
  return site.value ? t("popupEnableSite", { p1: site.value.siteName }) : t("popupUnsupportedSite");
});
const playbackStatus = computed(() => {
  const value = model.value;
  const playback = value?.playbackDiagnostics;
  if (!playback || !(value.status === "ready" || value.status === "secondUnavailable"
    || (value.status === "unavailable" && playback.source === "none"))) return null;
  return mapPlaybackStatus(playback, t, { nowMs: Date.now() });
});
const statusTone = computed(() =>
  readFailed.value || actionFailure.value ? "error" : playbackStatus.value?.tone ?? (model.value ? model.value.style.tone : "pending"),
);
const isMultilineStatus = computed(() =>
  readFailed.value
  || Boolean(actionFailure.value)
  || Boolean(model.value?.canAuthorize)
  || model.value?.status === "unsupported"
  || model.value?.status === "embedOff"
  || model.value?.status === "disabled",
);
const canOpenStatus = computed(() =>
  Boolean(playbackStatus.value && !readFailed.value && !actionFailure.value && !authBusy.value),
);
const statusSymbol = computed(() => {
  if (readFailed.value || actionFailure.value) return "×";
  if (playbackStatus.value) return ({ success: "✓", warning: "!", error: "×", pending: "…", neutral: "i" } as const)[playbackStatus.value.tone];
  return model.value ? model.value.style.symbol : "…";
});
const statusKeys: Record<PopupStatus, string> = {
  unsupported: "popupStatusUnsupported",
  notVideo: "popupStatusNotVideo",
  unauthorized: "popupStatusUnauthorized",
  disabled: "popupStatusDisabled",
  embedOff: "popupEmbedOff",
  disconnected: "popupStatusUnavailable",
  unsupportedEpisode: "popupStatusUnsupportedEpisode",
  reading: "popupStatusReading",
  unavailable: "popupStatusSubtitlesUnavailable",
  firstOnly: "popupStatusFirstOnly",
  secondUnavailable: "popupStatusSecondUnavailable",
  ready: "popupStatusReady",
};
/** 失败、授权忙与加载文案优先于页面状态；成功操作清掉失败，状态回到当前页事实。 */
function statusLabel(): string {
  if (readFailed.value) return t("popupReadFailed");
  if (actionFailure.value) return t(actionFailure.value.key);
  if (authBusy.value) return t("popupAuthBusy");
  if (!model.value) return t("commonLoading");
  if (model.value.status === "disabled" && model.value.siteOff) return t("popupStatusSiteOff");
  if (playbackStatus.value) return playbackStatus.value.title;
  return model.value.waitingForAi ? t("popupStatusWaitingAi") : t(statusKeys[model.value.status]);
}
let unsubscribe: (() => void) | undefined;
let disposed = false;
let readEpoch = 0;
function origins() {
  if (embedded.value) return [new URL(url.value).origin + "/*"];
  return site.value ? siteOrigins(site.value.siteId) : [];
}
async function currentTab(): Promise<chrome.tabs.Tab | undefined> {
  const query = { active: true, currentWindow: true };
  const tabs = await callExtension<chrome.tabs.Tab[]>(
    rt => rt.tabs.query(query),
    (rt, done) => rt.tabs.query(query, done),
  );
  return tabs[0];
}

function permission(): Promise<boolean> {
  const permissions = { origins: origins() };
  return callExtension<boolean>(
    rt => rt.permissions.contains(permissions),
    (rt, done) => rt.permissions.contains(permissions, done),
  );
}
function readPlayer(id: number, type: "BILAYER_GET_STATE" | "BILAYER_GET_YOUTUBE_EMBED_STATE") {
  return callExtension<unknown>(
    rt => rt.tabs.sendMessage(id, { type }),
    (rt, done) => rt.tabs.sendMessage(id, { type }, done),
  ).catch(() => null);
}
async function read(): Promise<void> {
  const epoch = ++readEpoch;
  const isCurrent = () => !disposed && epoch === readEpoch;
  reading.value = true;
  readFailed.value = false;
  actionFailure.value = null;
  try {
    const tab = await currentTab();
    if (!isCurrent()) return;
    // 设置读失败时第二行仍保留浏览器提供的站点名称。
    url.value = tab?.url ?? "";
    tabId.value = tab?.id ?? null;
    const top = site.value;
    const stored = await loadSettings();
    if (!isCurrent()) return;
    settings.value = stored;
    let state: unknown = null;
    const id = tab?.id;
    // 第三方文章可能隐藏顶层 URL。仅当前标签里经后台核验的活动嵌入帧会应答。
    const probe = !top?.isPlaybackPage || embedded.value;
    if (id !== undefined && probe) {
      state = await readPlayer(id, "BILAYER_GET_YOUTUBE_EMBED_STATE");
      if (!isCurrent()) return;
      const frameUrl = activeEmbedUrl(state);
      if (frameUrl && (!top?.isPlaybackPage || top.contextKey === siteForUrl(frameUrl)?.contextKey)) url.value = frameUrl;
      else state = null;
    }
    const route = site.value;
    const access = Boolean(stored.enabled && route?.isPlaybackPage && await permission());
    if (!isCurrent()) return;
    if (id !== undefined && !probe && access && route && stored.sites[route.siteId] === true) {
      state = await readPlayer(id, "BILAYER_GET_STATE");
      if (!isCurrent()) return;
    }
    if (id !== undefined && (probe || access)) {
      const latest = await currentTab();
      if (!isCurrent()) return;
      if (latest?.id !== id || (probe ? latest.url !== tab?.url : siteForUrl(latest.url ?? "")?.contextKey !== top?.contextKey)) {
        await read();
        return;
      }
      if (probe && state) {
        state = await readPlayer(id, "BILAYER_GET_YOUTUBE_EMBED_STATE");
        if (!isCurrent()) return;
        if (activeEmbedUrl(state) !== url.value) {
          await read();
          return;
        }
      }
    }
    authorized.value = access;
    response.value = state;
  } catch {
    if (isCurrent()) {
      settings.value = null;
      readFailed.value = true;
    }
  } finally {
    if (isCurrent()) reading.value = false;
  }
}
onMounted(() => {
  void read();
  unsubscribe = onSettingsChanged(() => void read());
});
onBeforeUnmount(() => {
  disposed = true;
  unsubscribe?.();
});
async function update(patch: SettingsPatch) {
  busy.value = true;
  actionFailure.value = null;
  try {
    if (patch.sites && embedded.value && response.value) {
      // 弹窗打开后，文章仍可切换或移除视频。写入共享站点开关前再次确认操作目标。
      const id = tabId.value;
      const expected = url.value;
      const epoch = readEpoch;
      const tab = await currentTab();
      const state = tab?.id === id && id !== null ? await readPlayer(id, "BILAYER_GET_YOUTUBE_EMBED_STATE") : null;
      if (disposed || epoch !== readEpoch) return;
      if (activeEmbedUrl(state) !== expected) {
        await read();
        return;
      }
    }
    await writeSettings(patch);
    await read();
  } catch {
    actionFailure.value = { key: "popupSaveFailed", retry: () => void update(patch) };
  } finally {
    busy.value = false;
  }
}
function updateSite(enabled: boolean) {
  if (busy.value || !model.value?.canToggleSite || !model.value.siteId || !settings.value) return;
  void update(siteToggleUpdate(model.value.siteId, settings.value.sites, enabled));
}
async function allow() {
  authBusy.value = true;
  actionFailure.value = null;
  try {
    if (optionalSite.value && site.value) {
      const id = site.value.siteId;
      const result = await authorizeAndEnableSite(id);
      await read();
      if (result !== "granted" && site.value?.siteId === id) {
        actionFailure.value = {
          key: result === "failed" ? "subtitlesSiteUnavailable" : "popupAllowFailed",
          retry: () => void allow(),
        };
      }
      return;
    }
    const permissions = { origins: origins() };
    const granted = await callExtension<boolean>(
      rt => rt.permissions.request(permissions),
      (rt, done) => rt.permissions.request(permissions, done),
    );
    if (granted) {
      await read();
    } else {
      actionFailure.value = { key: "popupAllowFailed", retry: () => void allow() };
    }
  } catch {
    actionFailure.value = { key: "popupAllowFailed", retry: () => void allow() };
  } finally {
    authBusy.value = false;
  }
}
async function openSettings(tab: "subtitles" | "data" = "subtitles") {
  const route = site.value;
  const playback = route?.active && route.isPlaybackPage && !embedded.value
    && (!optionalSite.value || (authorized.value && model.value?.siteEnabled));
  if (playback && (tabId.value === null || !Number.isSafeInteger(tabId.value))) {
    actionFailure.value = { key: "popupSettingsFailed", retry: () => void openSettings(tab) };
    return;
  }
  const target = playback ? { tabId: tabId.value, contextKey: route.contextKey } : undefined;
  const message = { type: "BILAYER_OPEN_SETTINGS_DRAWER", tab, ...(target ? { target } : {}) };
  const result = await callExtension<unknown>(
    rt => rt.runtime.sendMessage(message),
    (rt, done) => rt.runtime.sendMessage(message, done),
  ).catch(() => null);
  if (result && typeof result === "object" && "ok" in result && result.ok === true) {
    window.close();
  } else {
    actionFailure.value = { key: "popupSettingsFailed", retry: () => void openSettings(tab) };
  }
}
</script>
<template>
  <BlThemeRoot :lang="i18next.language">
    <main class="popup">
      <header class="popup-row">
        <span class="popup-brand">
          <BlBrandMark :size="20" />
          <span class="popup-label">Bilayer</span>
        </span>
        <BlSwitch
          :aria-label="t('subtitlesEnabled')"
          :model-value="settings?.enabled ?? false"
          :disabled="!model || busy"
          @update:model-value="update({ enabled: $event })"
        />
      </header>
      <div class="popup-row">
        <span :class="['popup-label', { 'is-unsupported': !site, 'is-dimmed': Boolean(site && settings && !settings.enabled) }]">
          {{ siteLabel }}
        </span>
        <BlSwitch
          v-if="site"
          :aria-label="siteLabel"
          :model-value="settings?.sites[site.siteId] === true"
          :disabled="!model?.canToggleSite || busy"
          @update:model-value="updateSite"
        />
        <span v-else class="bl2-tag">{{ t("popupNotApplicable") }}</span>
      </div>
      <div v-if="canOpenStatus" class="popup-row popup-status" data-interactive="true">
        <button
          type="button"
          class="popup-status-link"
          :aria-label='t("popupOpenTranslationStatus", { p1: playbackStatus!.title })'
          @click="openSettings('data')"
        >
          <span class="popup-status-main">
            <span
              class="popup-indicator"
              :data-tone="statusTone"
              :data-status="model?.status"
              aria-hidden="true"
            >{{ statusSymbol }}</span>
            <span class="popup-status-text">{{ playbackStatus!.title }}</span>
          </span>
          <span class="popup-chevron" aria-hidden="true">›</span>
        </button>
      </div>
      <div v-else class="popup-row popup-status">
        <span class="popup-status-main">
          <span
            class="popup-indicator"
            :data-tone="statusTone"
            :data-status="readFailed || actionFailure ? 'error' : model?.status"
            aria-hidden="true"
          >{{ statusSymbol }}</span>
          <span
            :class="['popup-status-text', { 'is-wrap': isMultilineStatus }]"
            role="status"
            :aria-busy="reading ? 'true' : undefined"
          >{{ statusLabel() }}</span>
        </span>
        <BlButton
          v-if="readFailed"
          variant="primary"
          size="sm"
          @click="read"
        >
          {{ t("popupReread") }}
        </BlButton>
        <BlButton
          v-else-if="actionFailure"
          variant="primary"
          size="sm"
          @click="actionFailure.retry"
        >
          {{ t("popupRetry") }}
        </BlButton>
        <BlButton
          v-else-if="model?.canAuthorize"
          variant="primary"
          size="sm"
          :busy="authBusy"
          @click="allow"
        >
          {{ optionalSite ? t("subtitlesSiteAllowEnable") : t("commonAllow") }}
        </BlButton>
      </div>
      <button
        type="button"
        class="popup-row settings-link"
        :disabled="reading"
        @click="openSettings()"
      >
        <span>{{ t("playerMenuSettings") }}</span>
        <span aria-hidden="true">›</span>
      </button>
    </main>
  </BlThemeRoot>
</template>
<style scoped>
.popup {
  min-width: 300px;
  width: 100%;
  min-height: 100vh;
  margin: 0;
  box-sizing: border-box;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  color: var(--bl2-fg);
  background-color: var(--bl2-surface);
  background-image: var(--bl2-dots), var(--bl2-surface-grad);
  background-size: 14px 14px, 100% 100%;
  font-family: var(--bl2-font-sans);
  box-shadow: none;
  font-size: 14px;
}
.popup-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 52px;
  padding: 4px 14px;
  border-bottom: 1px solid var(--bl2-rule);
}
.popup > :last-child {
  border-bottom: 0;
}
.popup-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.popup-label {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.35;
  min-width: 0;
}
.popup-label.is-unsupported {
  font-weight: 500;
  color: var(--bl2-subtle);
}
.popup-label.is-dimmed {
  color: var(--bl2-muted);
}
.popup-status {
  min-height: 52px;
}
.popup-status[data-interactive="true"] {
  padding: 0;
}
.popup-status-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  padding-block: 4px;
}
.popup-indicator {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: var(--bl2-ref-radius-full);
  flex-shrink: 0;
  background-color: var(--bl2-muted);
  font-size: 0;
  line-height: 0;
  color: transparent;
  overflow: hidden;
  user-select: none;
}
.popup-indicator[data-tone="success"] {
  background-color: var(--bl2-status-success-dot);
}
.popup-indicator[data-tone="warning"],
.popup-indicator[data-tone="pending"] {
  background-color: var(--bl2-status-warning-dot);
}
.popup-indicator[data-tone="error"] {
  background-color: var(--bl2-status-error-dot);
}
.popup-status-text {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.popup-status-text.is-wrap {
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: anywhere;
}
.settings-link {
  width: 100%;
  min-height: 52px;
  padding: 10px 14px;
  color: inherit;
  background-color: transparent;
  border: 0;
  text-align: start;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  transition: background-color var(--bl2-duration) var(--bl2-ease), color var(--bl2-duration) var(--bl2-ease);
}
@media (hover: hover) and (pointer: fine) {
  .settings-link:hover {
    background-color: color-mix(in srgb, var(--bl2-inset) 60%, var(--bl2-surface));
    color: var(--bl2-action-fg);
  }
}
.settings-link:focus-visible {
  outline: 2px solid var(--bl2-focus);
  outline-offset: -3px;
  border-radius: 10px;
}
.popup-status-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
  min-height: 52px;
  padding: 4px 14px;
  border: 0;
  color: inherit;
  background-color: transparent;
  text-align: start;
  font: inherit;
  cursor: pointer;
  transition: background-color var(--bl2-duration) var(--bl2-ease), color var(--bl2-duration) var(--bl2-ease);
}
.popup-status-link .popup-status-text {
  font-weight: 700;
}
.popup-chevron {
  flex-shrink: 0;
  color: var(--bl2-muted);
  transition: color var(--bl2-duration) var(--bl2-ease);
}
@media (hover: hover) and (pointer: fine) {
  .popup-status-link:hover {
    background-color: color-mix(in srgb, var(--bl2-inset) 60%, var(--bl2-surface));
    color: var(--bl2-action-fg);
  }
  .popup-status-link:hover .popup-chevron {
    color: var(--bl2-action-fg);
  }
}
.popup-status-link:focus-visible {
  outline: 2px solid var(--bl2-focus);
  outline-offset: -3px;
  border-radius: 10px;
}
</style>
