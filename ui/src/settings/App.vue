<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, type Component } from "vue";
import { useTranslation } from "i18next-vue";
import { Maximize2, X } from "@lucide/vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlBrandMark from "@/components/soft/BlBrandMark.vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import { useSettingsStore } from "@/composables/useSettingsStore";
import { authorizeSettingsDrawer, getProviderHealth, onGlossaryDrawer, onProviderHealthChanged, onSelectSettingsTab, openSettingsPage, retryProvider as sendRetryProvider } from "@/lib/runtime";
import type { DiagnosticDrawerSelection } from "../../../extension/src/diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../../../extension/src/glossary";
import { isNewerProviderHealthSnapshot, type ProviderHealthSnapshot } from "../../../extension/src/providerHealth";
import { readVersion } from "./about/aboutModel";
import { SETTINGS_CONTEXT } from "./context";
import { createDrawerAppearanceBridge } from "./drawerAppearance";
import { GROUPS, resolveGroupId, type GroupId } from "./groups";
import AboutGroup from "./groups/AboutGroup.vue";
import AiGroup from "./groups/AiGroup.vue";
import AppearanceGroup from "./groups/AppearanceGroup.vue";
import DataGroup from "./groups/DataGroup.vue";
import SubtitlesGroup from "./groups/SubtitlesGroup.vue";
import SettingsGuide from "./SettingsGuide.vue";
import { initialGroup, tabUrl } from "./shell";
import "../styles/app-soft.css";

const { t, i18next } = useTranslation();

/* 分组 ID 与组件映射保持一一对应。 */
const COMPONENTS: Record<GroupId, Component> = {
  subtitles: SubtitlesGroup, appearance: AppearanceGroup, ai: AiGroup, data: DataGroup, about: AboutGroup,
};

/* ---- 导航：?tab= 决定初始组，默认“字幕” ---- */
const initialSearch = globalThis.location?.search ?? "";
const query = new URLSearchParams(initialSearch);
const activeGroup = ref<GroupId>(query.get("page") === "glossary" ? "ai" : initialGroup(initialSearch));
const glossaryPage = ref(query.get("page") === "glossary");
const glossaryWorkId = ref<string | null>(glossaryPage.value ? query.get("work") : null);
const ActiveComponent = computed(() => COMPONENTS[activeGroup.value]);
const providerHealth = shallowRef<ProviderHealthSnapshot | null>(null);
const playbackAttention = ref(false);
const isDrawer = query.get("drawer") === "1";
const showSettingsGuide = !isDrawer && !query.has("tab");
/* 抽屉只同步模式与选中行；任何持久化都必须回到 content → 后台。 */
const drawerAppearance = isDrawer
  ? createDrawerAppearanceBridge((message) => window.parent.postMessage(message, "*"))
  : undefined;
const drawerDiagnostic = shallowRef<DiagnosticDrawerSelection | null>(null);
const drawerAction = ref<"change-model" | null>(query.get("action") === "change-model" ? "change-model" : null);
if (drawerAction.value) {
  const cleaned = new URL(globalThis.location.href);
  cleaned.searchParams.delete("action");
  globalThis.history.replaceState(null, "", cleaned);
}
function consumeDrawerAction(): "change-model" | null {
  const value = drawerAction.value;
  drawerAction.value = null;
  return value;
}
function requestChangeModel(): void {
  drawerAction.value = "change-model";
  selectGroup("ai");
}
const drawerGlossary = shallowRef<GlossaryDrawerSelection | null>(null);
const glossaryPlayback = shallowRef<GlossaryDrawerSelection | null>(null);
const appliedDrawerRequests = new Set<string>();

function consumeDrawerGlossary(): GlossaryDrawerSelection | null {
  const value = drawerGlossary.value;
  drawerGlossary.value = null;
  return value;
}
function applyGlossarySelection(request: GlossaryDrawerSelection): void {
  if (appliedDrawerRequests.has(request.token)) return;
  appliedDrawerRequests.add(request.token);
  drawerDiagnostic.value = null;
  const { sourceText: _sourceText, ...playback } = request;
  glossaryPlayback.value = { ...playback, intent: "view" };
  drawerGlossary.value = request;
  openGlossary(request.workId, "replace");
}

function consumeDrawerDiagnostic(): DiagnosticDrawerSelection | null {
  const value = drawerDiagnostic.value;
  drawerDiagnostic.value = null;
  return value;
}

/** 授权响应只带非秘密 selection；同一个 requestToken 只应用一次，且只接受最后一次请求的结果。 */
let drawerAuthorizeAttempt = 0;
async function refreshDrawerDiagnostic(): Promise<void> {
  if (!isDrawer) return;
  const attempt = ++drawerAuthorizeAttempt;
  const result = await authorizeSettingsDrawer();
  // 旧授权响应晚到：不得覆盖后来请求已应用的详情。
  if (attempt !== drawerAuthorizeAttempt) return;
  if (result?.ok !== true) return;
  if (result.glossary) { applyGlossarySelection(result.glossary); return; }
  const request = result.request ?? null;
  if (!request || appliedDrawerRequests.has(request.token)) return;
  appliedDrawerRequests.add(request.token);
  drawerGlossary.value = null;
  glossaryPlayback.value = null;
  drawerDiagnostic.value = request;
  selectGroup("data", "replace");
}

function onDrawerAppearanceMessage(event: MessageEvent<unknown>): void {
  if (!drawerAppearance || event.source !== window.parent) return;
  drawerAppearance.handleMessage(event.data);
}

function closeDrawer(event?: MouseEvent): void {
  if (isDrawer) window.parent.postMessage({
    type: "BILAYER_SETTINGS_DRAWER_CLOSE",
    inputMode: !event || event.detail === 0 ? "keyboard" : "pointer",
  }, "*");
}

const expanding = ref(false);
const expandFailed = ref(false);
let drawerAlive = true;
onBeforeUnmount(() => { drawerAlive = false; });
async function expandDrawer(event?: MouseEvent): Promise<void> {
  if (!isDrawer || expanding.value) return;
  expanding.value = true;
  expandFailed.value = false;
  const result = await openSettingsPage(activeGroup.value);
  if (!drawerAlive) return;
  expanding.value = false;
  if (result.ok) closeDrawer(event);
  else expandFailed.value = true;
}

function onDrawerMessage(event: MessageEvent<unknown>): void {
  if (!isDrawer || event.source !== window.parent || typeof event.data !== "object" || event.data === null) return;
  const data = event.data;
  if (!("type" in data) || data.type !== "BILAYER_SETTINGS_DRAWER_SELECT" || !("tab" in data)) return;
  const group = resolveGroupId(data.tab);
  if (!group) return;
  if ("url" in data && typeof data.url === "string") {
    let url: URL;
    try { url = new URL(data.url); } catch { return; }
    const current = new URL(location.href);
    if (url.protocol !== current.protocol || url.host !== current.host || url.pathname !== current.pathname
      || url.searchParams.get("drawer") !== "1") return;
    if (url.searchParams.get("action") === "change-model") {
      drawerAction.value = "change-model";
      url.searchParams.delete("action");
    }
    history.replaceState(null, "", url);
  }
  selectGroup(group, "replace");
  void refreshDrawerDiagnostic();
}

function onDrawerKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  // 在捕获阶段识别仍打开的弹层，让本次 Escape 只关闭服务编辑/下拉菜单。
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]')) return;
  // Inline glossary forms own Escape; capture must not close the surrounding drawer first.
  if (event.target instanceof Element && event.target.closest('[data-glossary-form], [data-glossary-work-form]')) return;
  event.preventDefault();
  event.stopPropagation();
  closeDrawer();
}

function selectGroup(id: GroupId, mode: "push" | "replace" = "push"): void {
  activeGroup.value = id;
  glossaryPage.value = false;
  glossaryWorkId.value = null;
  const value = tabUrl(globalThis.location?.href ?? "", id);
  if (!value) return;
  const url = new URL(value);
  url.searchParams.delete("page");
  url.searchParams.delete("work");
  if (mode === "push") globalThis.history.pushState(null, "", url);
  else globalThis.history.replaceState(null, "", url);
  if (isDrawer) window.scrollTo(0, 0);
}
function openGlossary(workId?: string, mode: "push" | "replace" = "push"): void {
  activeGroup.value = "ai";
  glossaryPage.value = true;
  glossaryWorkId.value = workId ?? null;
  const value = tabUrl(globalThis.location?.href ?? "", "ai");
  if (!value) return;
  const url = new URL(value);
  url.searchParams.set("page", "glossary");
  if (workId) url.searchParams.set("work", workId);
  else url.searchParams.delete("work");
  if (mode === "push") globalThis.history.pushState(null, "", url);
  else globalThis.history.replaceState(null, "", url);
  if (isDrawer) window.scrollTo(0, 0);
}
function closeGlossary(): void {
  selectGroup("ai");
  void nextTick(() => document.querySelector<HTMLElement>('[data-glossary-manage]')?.focus());
}

/* 浏览器后退/前进回到上一组，并把焦点还给当前导航项；没有 ?tab= 时回落默认组 */
function restoreFromLocation(): void {
  const params = new URLSearchParams(globalThis.location?.search ?? "");
  glossaryPage.value = params.get("page") === "glossary";
  glossaryWorkId.value = glossaryPage.value ? params.get("work") : null;
  activeGroup.value = glossaryPage.value ? "ai" : initialGroup(globalThis.location?.search ?? "");
  void nextTick(() => {
    document.querySelector<HTMLElement>(".nav-item[aria-current='page']")?.focus();
  });
}

let stopSelectTab: (() => void) | undefined;
let stopGlossaryDrawer: (() => void) | undefined;
let stopProviderHealth: (() => void) | undefined;
function applyHealthSnapshot(snapshot: ProviderHealthSnapshot): void {
  if (isNewerProviderHealthSnapshot(providerHealth.value, snapshot)) {
    providerHealth.value = snapshot;
  }
}
async function retryProviderById(providerId?: string): Promise<void> {
  const snapshot = await sendRetryProvider(providerId);
  if (snapshot) applyHealthSnapshot(snapshot);
}
onMounted(() => {
  stopProviderHealth = onProviderHealthChanged(applyHealthSnapshot);
  void getProviderHealth().then((snapshot) => {
    if (snapshot) applyHealthSnapshot(snapshot);
  });
  stopGlossaryDrawer = onGlossaryDrawer(applyGlossarySelection);
  // 后台复用窗口时切组；非法分组名由 runtime 层回 {ok:false, errorCode:"configuration"}
  stopSelectTab = onSelectSettingsTab((tab) => {
    const id = resolveGroupId(tab);
    if (!id) return false;
    selectGroup(id, "replace");
    return true;
  });
  globalThis.addEventListener("popstate", restoreFromLocation);
  if (isDrawer) {
    window.addEventListener("message", onDrawerMessage);
    window.addEventListener("message", onDrawerAppearanceMessage);
    window.addEventListener("keydown", onDrawerKeydown, true);
    window.parent.postMessage({ type: "BILAYER_SETTINGS_DRAWER_READY" }, "*");
    void refreshDrawerDiagnostic();
  }
});
onBeforeUnmount(() => {
  stopSelectTab?.();
  stopGlossaryDrawer?.();
  stopProviderHealth?.();
  globalThis.removeEventListener("popstate", restoreFromLocation);
  window.removeEventListener("message", onDrawerMessage);
  window.removeEventListener("message", onDrawerAppearanceMessage);
  window.removeEventListener("keydown", onDrawerKeydown, true);
});

/* ---- 状态：只向设置组提供三站共用设置 store ---- */
const store = useSettingsStore();
const activeProviderBlocked = computed(() => {
  const activeId = store.settings.value?.aiProviderId ?? "";
  if (!activeId) return false;
  return providerHealth.value?.entries[activeId]?.status === "blocked";
});
const statusAttention = computed(() => activeProviderBlocked.value || (activeGroup.value === "data" && playbackAttention.value));
provide(SETTINGS_CONTEXT, {
  store,
  providerHealth,
  retryProvider: retryProviderById,
  selectGroup: (id: GroupId) => selectGroup(id),
  drawerDiagnostic,
  consumeDrawerDiagnostic,
  drawerAction,
  consumeDrawerAction,
  requestChangeModel,
  glossaryPage,
  glossaryWorkId,
  openGlossary,
  closeGlossary,
  drawerGlossary,
  glossaryPlayback,
  consumeDrawerGlossary,
  ...(drawerAppearance ? { drawerAppearance } : {}),
});

const reading = computed(() => store.readState.value === "loading");
const readFailed = computed(() => store.readState.value === "failed");
const readFallback = computed(() => store.readState.value !== "ready");
const writeState = computed(() => store.writeState.value);
let saveToastHovered = false;
let saveToastFocused = false;

function setSaveToastHover(event: PointerEvent): void {
  if (event.pointerType === "touch") return;
  saveToastHovered = event.type === "pointerenter";
  store.setSavedToastPaused(saveToastHovered || saveToastFocused);
}

function setSaveToastFocus(event: FocusEvent): void {
  const toast = event.currentTarget as HTMLElement;
  saveToastFocused = event.type === "focusin" || toast.contains(event.relatedTarget as Node | null);
  store.setSavedToastPaused(saveToastHovered || saveToastFocused);
}

function retrySave(event: MouseEvent): void {
  const button = event.currentTarget as HTMLElement;
  if (button === document.activeElement) button.parentElement?.focus({ preventScroll: true });
  void store.retryPending();
}

/* 侧栏只放版本号；完整构建名留在关于页 */
type GroupNavigationItem = (typeof GROUPS)[number];
const COMPACT_NAV_LABELS: Partial<Record<GroupId, { key: string; fallback: string }>> = {
  appearance: { key: "settingsNavCompactAppearance", fallback: "Style" },
  ai: { key: "settingsNavCompactAi", fallback: "AI" },
  data: { key: "settingsNavCompactData", fallback: "Status" },
};
function groupTitle(group: GroupNavigationItem): string {
  return t(group.titleKey);
}
function compactGroupTitle(group: GroupNavigationItem): string {
  const compact = COMPACT_NAV_LABELS[group.id];
  return t(compact?.key ?? group.titleKey);
}
const version = readVersion();
</script>

<template>
  <BlThemeRoot :lang="i18next.language">
    <div class="shell" :class="{ 'is-drawer': isDrawer }">
      <aside class="sidebar">
        <p class="brand">
          <BlBrandMark :size="isDrawer ? 22 : 26" />
          <span>{{ t("settingsBrand", { defaultValue: "Bilayer" }) }}</span>
          <span v-if="isDrawer" class="drawer-actions">
            <button type="button" class="drawer-expand" :title="t('settingsExpandFullLabel')" :aria-label="t('settingsExpandFullLabel')" :aria-busy="expanding" :aria-disabled="expanding" @click="expandDrawer">
              <Maximize2 :size="14" :stroke-width="1.75" aria-hidden="true" />
              <span>{{ expanding ? t('settingsExpandFullBusy') : t('settingsExpandFull') }}</span>
            </button>
            <button type="button" class="drawer-close" :aria-label="t('commonClose')" @click="closeDrawer">
              <X :size="16" :stroke-width="1.75" aria-hidden="true" />
            </button>
          </span>
        </p>
        <div v-if="expandFailed" class="drawer-navigation-error">
          <p role="alert">{{ t('settingsExpandFullFailed') }}</p>
          <BlButton variant="text" @click="expandDrawer">{{ t('settingsRetry') }}</BlButton>
        </div>
        <nav class="nav" :aria-label="t('settingsNavAria')">
          <button
            v-for="group in GROUPS"
            :key="group.id"
            type="button"
            class="nav-item"
            :aria-current="activeGroup === group.id ? 'page' : undefined"
            :aria-label="group.id === 'data' && statusAttention ? `${groupTitle(group)} · ${t('diagnosticsStatusNeedsAttention')}` : groupTitle(group)"
            :title="groupTitle(group)"
            @click="selectGroup(group.id)"
          >
            <span class="nav-label" aria-hidden="true">{{ groupTitle(group) }}</span>
            <span class="nav-label-compact" aria-hidden="true">{{ compactGroupTitle(group) }}</span>
            <span v-if="group.id === 'data' && statusAttention" class="nav-status-dot" aria-hidden="true" />
          </button>
        </nav>
        <span v-if="version" class="version">{{ version }}</span>
      </aside>

      <main class="main">
        <div class="column">
          <!-- 读取中 / 读取失败：整块替换分组内容，不把默认值冒充为已读取 -->
          <section
            v-if="readFallback"
            class="read-fallback"
            role="status"
            aria-live="polite"
          >
            <div class="read-skeleton" aria-hidden="true"><span /><span /><span /><span /></div>
            <div class="read-copy">
              <h1 class="read-title">
                {{ reading
                  ? t("settingsReading")
                  : t("settingsReadFailedTitle") }}
              </h1>
              <template v-if="readFailed">
                <p class="read-body">
                  {{ t("settingsReadFailedBody") }}
                </p>
                <BlButton variant="secondary" @click="store.reload()">
                  {{ t("settingsReread") }}
                </BlButton>
              </template>
            </div>
          </section>
          <div v-else class="page">
            <div :key="activeGroup" class="page-body">
              <DataGroup v-if="activeGroup === 'data'" @attention="playbackAttention = $event" />
              <component :is="ActiveComponent" v-else />
            </div>
          </div>
        </div>
      </main>

      <SettingsGuide v-if="showSettingsGuide && !readFallback && activeGroup === 'subtitles'" />

      <!-- 保存状态：提交等待不冒充成功；失败保留“重试”重放那一次更新 -->
      <div
        v-if="writeState"
        class="save-toast settings-toast"
        :class="{ 'is-unsaved': writeState === 'unsaved', 'is-saving': writeState === 'saving' }"
        :tabindex="writeState === 'saved' ? 0 : -1"
        @pointerenter="setSaveToastHover"
        @pointerleave="setSaveToastHover"
        @focusin="setSaveToastFocus"
        @focusout="setSaveToastFocus"
      >
        <p class="settings-toast-message" role="status" aria-live="polite">
          {{ writeState === "saving"
            ? t("settingsSaving")
            : writeState === "saved"
              ? t("settingsSaved")
              : t("settingsUnsaved") }}
        </p>
        <BlButton
          v-if="writeState === 'unsaved'"
          class="settings-toast-action"
          variant="text"
          @click="retrySave"
        >
          {{ t("settingsRetry") }}
        </BlButton>
      </div>
    </div>
  </BlThemeRoot>
</template>

<style scoped src="./settings-shell.css"></style>
