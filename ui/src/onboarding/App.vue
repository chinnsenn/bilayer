<script setup lang="ts">
// [INPUT]: 语言注册表、共享字幕样本、站点访问状态和设置存储。
// [OUTPUT]: 提供界面与字幕语言选择、统一站点列表与分站授权、翻译服务入口。
// [POS]: 欢迎页根组件。先选语言，再按站点授权。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type ComponentPublicInstance } from "vue";
import { useTranslation } from "i18next-vue";
import BlThemeRoot from "../components/soft/BlThemeRoot.vue";
import BlBrandMark from "../components/soft/BlBrandMark.vue";
import BlButton from "../components/soft/BlButton.vue";
import BlCard from "../components/soft/BlCard.vue";
import { interfaceLanguageOptions } from "../settings/about/aboutModel";
import { previewLine } from "../settings/groups/subtitlePreview";
import { translator } from "../../../extension/src/i18n";
import { normalizePreference } from "../../../extension/src/localeRegistry";
import BlSelect from "../components/soft/BlSelect.vue";
import BlTag from "../components/soft/BlTag.vue";
import { useSiteAccess } from "../settings/useSiteAccess";
import { setOptionalSiteEnabled } from "../settings/settingsBridge";
import ServiceDialog from "../settings/services/ServiceDialog.vue";
import { writeSettings, onSettingsChanged } from "../lib/storage";
import type { TargetLanguage } from "../../../extension/src/settingsTypes";
import { TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";
import { languageLabelKey } from "../settings/ai/languages";
import {
  SITES as batchSites,
  hasSiteAccess,
  requestSiteAccess,
  readWelcomeLanguage,
} from "./environment";
import { returnToSettings } from "./exit";
import { completeWelcome, saveWelcomeLanguage, welcomeLanguage } from "./completion";
import "../styles/app-soft.css";
const { t, i18next } = useTranslation();

const step = ref<1 | 2>(1);
const progress = computed(() => t("welcomeProgress", { p1: String(step.value) }));
const loadState = ref<"loading" | "ready" | "failed">("loading");
const access = ref<Record<string, boolean>>({});
const accessState = ref<"loading" | "ready" | "failed">("loading");
const attempted = ref(new Set<string>());
const requesting = ref(false);
const busy = ref(false);
const {
  sites, STATUS, statusOf, granted, pending, authorize, error: siteError, readAccess,
} = useSiteAccess();
const inProgress = computed(() => busy.value || requesting.value || !!pending.value);
/* 权限结果说明：部分站点缺失 / 全部缺失 */
const notice = ref<"" | "welcomePartialAccess" | "welcomeAccessFailed">("");
/* 保存语言与完成欢迎的失败说明 */
const flowError = ref("");
const dialog = ref(false);
const serviceSaved = ref(false);
const finishRetry = ref(false);
const stepHeading = ref<HTMLElement | null>(null);
const retryFinishButton = ref<ComponentPublicInstance>();

const language = ref<TargetLanguage>(welcomeLanguage(undefined, navigator.language));
const uiLanguage = ref(translator.preference);
const interfaces = computed(() => interfaceLanguageOptions(t));
const stopSettings = onSettingsChanged((changes) => {
  if (changes.uiLanguage) uiLanguage.value = normalizePreference(changes.uiLanguage.newValue);
});
onUnmounted(stopSettings);

async function onInterfaceLanguageChange(value: string): Promise<void> {
  const option = interfaces.value.find((item) => item.value === value);
  if (!option || option.value === uiLanguage.value || busy.value) return;
  busy.value = true;
  flowError.value = "";
  try {
    await writeSettings({ uiLanguage: option.value });
    uiLanguage.value = option.value;
    if (translator.preference !== option.value) await translator.changeLanguage(option.value);
  } catch {
    flowError.value = t("commonActionFailed");
  } finally {
    busy.value = false;
  }
}
function onLanguageChange(value: string): void {
  const code = TARGET_LANGUAGE_CODES.find((item) => item === value);
  if (code) language.value = code;
}
const languages = computed(() =>
  TARGET_LANGUAGE_CODES.map((value) => ({ value, label: t(languageLabelKey(value)!) })),
);
const firstLine = computed(() => previewLine("first", language.value, false));
const secondLine = computed(() => previewLine("second", language.value, false));
const allSitesAllowed = computed(
  () => accessState.value === "ready"
    && batchSites.every((site) => access.value[site.id] === true)
    && sites.filter((site) => site.registration === "optional").every((site) => granted(site.id)),
);

function siteTag({ id, registration }: (typeof sites)[number]) {
  if (registration === "static") {
    if (accessState.value !== "ready") return STATUS[accessState.value === "loading" ? "loading" : "read-failure"];
    if (access.value[id]) return STATUS.allowed;
  } else {
    const status = statusOf(id);
    if (status !== "denied") return STATUS[status];
  }
  if (attempted.value.has(id)) return { key: "welcomeDenied", variant: "error" } as const;
  return { key: "welcomeNeedsAccess", variant: "warning" } as const;
}

let accessRevision = 0;
async function refreshAccess(): Promise<void> {
  const revision = ++accessRevision;
  accessState.value = "loading";
  notice.value = "";
  try {
    const permissions = await Promise.all(
      batchSites.map(async (site) => [site.id, await hasSiteAccess(site.id)] as const),
    );
    if (revision !== accessRevision) return;
    access.value = Object.fromEntries(permissions);
    accessState.value = "ready";
  } catch {
    if (revision === accessRevision) accessState.value = "failed";
  }
}

async function read(): Promise<void> {
  loadState.value = "loading";
  try {
    language.value = await readWelcomeLanguage(navigator.language);
    loadState.value = "ready";
  } catch {
    loadState.value = "failed";
  }
}
onMounted(read);
async function enableGrantedOptionalSites(): Promise<void> {
  const optionalSites = sites.filter((site) => site.registration === "optional");
  let changed = false;
  for (const site of optionalSites) {
    if (statusOf(site.id) === "disabled") {
      if (await setOptionalSiteEnabled(site.id, true)) changed = true;
    }
  }
  if (changed) await readAccess(true);
}

watch(step, async () => {
  flowError.value = "";
  if (step.value === 2) {
    void refreshAccess();
    void readAccess().then(() => enableGrantedOptionalSites());
  }
  await nextTick();
  stepHeading.value?.focus({ preventScroll: true });
});

async function requestAccess(id?: string): Promise<void> {
  if (inProgress.value || accessState.value !== "ready") return;
  requesting.value = true;
  notice.value = "";
  try {
    await requestSiteAccess(id);
    if (id) {
      attempted.value.add(id);
      await refreshAccess();
      if (accessState.value === "ready" && !access.value[id]) {
        notice.value = batchSites.some((site) => access.value[site.id]) ? "welcomePartialAccess" : "welcomeAccessFailed";
      }
      return;
    }
    for (const site of sites) attempted.value.add(site.id);
    await refreshAccess();
    const optionalSites = sites.filter((site) => site.registration === "optional");
    let anyOptionalGranted = false;
    for (const site of optionalSites) {
      let allowed = false;
      try {
        allowed = await hasSiteAccess(site.id);
      } catch {
        allowed = false;
      }
      if (!allowed) continue;
      anyOptionalGranted = true;
      if (statusOf(site.id) !== "dynamic") {
        await setOptionalSiteEnabled(site.id, true);
      }
    }
    if (optionalSites.length > 0) await readAccess(true);
    if (accessState.value === "ready" && !allSitesAllowed.value) {
      const anyGranted = batchSites.some((site) => access.value[site.id])
        || anyOptionalGranted
        || optionalSites.some((site) => statusOf(site.id) === "dynamic");
      notice.value = anyGranted ? "welcomePartialAccess" : "welcomeAccessFailed";
    }
  } catch {
    notice.value = "welcomeAccessFailed";
  } finally {
    requesting.value = false;
  }
}

async function authorizeSite(id: string) {
  await authorize(id);
  attempted.value.add(id);
}

function allowSiteLabel(siteName: string): string {
  return t("welcomeAllowSite", { p1: siteName, defaultValue: `Allow ${siteName}` });
}

async function finish(skipped = false): Promise<void> {
  busy.value = true;
  flowError.value = "";
  finishRetry.value = false;
  const ok = await completeWelcome({ write: writeSettings }, { skipped, language: language.value });
  busy.value = false;
  if (!ok) {
    if (serviceSaved.value) {
      flowError.value = t("welcomeServiceSavedFinishFailed", {
        defaultValue: "The service was saved, but onboarding could not finish. Retry to complete setup without connecting again.",
      });
      finishRetry.value = true;
      await nextTick();
      (retryFinishButton.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true });
    } else {
      flowError.value = t("commonActionFailed");
    }
    return;
  }
  serviceSaved.value = false;
  await returnToSettings();
}

async function connect(): Promise<void> {
  busy.value = true;
  flowError.value = "";
  finishRetry.value = false;
  serviceSaved.value = false;
  const ok = await saveWelcomeLanguage({ write: writeSettings }, language.value);
  busy.value = false;
  if (ok) dialog.value = true;
  else flowError.value = t("commonActionFailed");
}

/* 取消关闭对话框后把焦点还给触发按钮；保存成功随后离开本页，归焦不影响导航 */
async function dialogOpenChanged(open: boolean): Promise<void> {
  dialog.value = open;
  if (open) return;
  await nextTick();
  document.querySelector<HTMLElement>(".welcome-connect")?.focus();
}

async function saved(): Promise<void> {
  dialog.value = false;
  serviceSaved.value = true;
  await finish();
}
</script>
<template>
  <BlThemeRoot :lang="i18next.language">
    <main class="welcome">
      <div class="welcome-column">
        <header class="welcome-brand-row">
          <span class="welcome-brand">
            <BlBrandMark tone="accent" :size="28" />
            <span>Bilayer</span>
          </span>
          <span v-if="loadState === 'ready'" class="welcome-progress">{{ progress }}</span>
        </header>
        <!-- 读取状态始终跟随品牌页头，避免错误或加载提示先于品牌出现。 -->
        <BlCard v-if="loadState !== 'ready'" class="welcome-read-card">
          <div
            class="bl2-notice"
            data-bl2-part="notice"
            :data-state="loadState === 'failed' ? 'warning' : 'running'"
          >
            <p class="bl2-notice-message" role="status" aria-live="polite" :aria-atomic="true">
              {{ loadState === "loading" ? t("commonLoading") : t("commonActionFailed") }}
            </p>
            <div v-if="loadState === 'failed'" class="bl2-notice-action">
              <BlButton
                variant="secondary"
                size="sm"
                @click="read"
              >
                {{ t("popupRetry") }}
              </BlButton>
            </div>
          </div>
        </BlCard>
        <template v-if="loadState === 'ready'">
          <h1 ref="stepHeading" tabindex="-1" class="welcome-headline">{{ step === 1 ? t("welcomeHeadline") : t("welcomeAccessTitle") }}</h1>
          <section class="bl2-card welcome-card">
            <div class="welcome-steps" aria-hidden="true">
              <i v-for="index in 2" :key="index" :class="{ on: step >= index }" />
            </div>
            <template v-if="step === 1">
              <div class="welcome-step-head">
                <h2>{{ t("uiLanguageLabel") }}</h2>
                <p id="interface-hint" class="welcome-hint">{{ t("aboutLanguageHint") }}</p>
                <BlSelect
                  :model-value="uiLanguage" :aria-label="t('uiLanguageAria')" aria-describedby="interface-hint"
                  :options="interfaces" welcome :disabled="busy" @update:model-value="onInterfaceLanguageChange"
                />
              </div>
              <div class="welcome-step-head">
                <h2>{{ t("commonMyLanguage") }}</h2>
                <p id="subtitle-hint" class="welcome-hint">{{ t("welcomeLanguageHint") }}</p>
                <BlSelect
                  :model-value="language" :aria-label="t('commonMyLanguage')" aria-describedby="subtitle-hint"
                  :options="languages" welcome :disabled="busy" @update:model-value="onLanguageChange"
                />
              </div>
              <div class="welcome-preview-box" aria-hidden="true">
                <span class="welcome-preview-line1" :lang="firstLine.lang" dir="auto">{{ firstLine.text }}</span>
                <span class="welcome-preview-line2" :lang="secondLine.lang" dir="auto">{{ secondLine.text }}</span>
              </div>
              <p v-if="flowError" class="welcome-error" role="alert">{{ flowError }}</p>
              <footer class="welcome-actions">
                <BlButton class="welcome-actions-primary" variant="primary" :disabled="busy" @click="step = 2">
                  {{ t("commonContinue") }}
                </BlButton>
              </footer>
            </template>
            <template v-else>
              <p class="welcome-hint">{{ t("welcomeAccessHint") }}</p>
              <div class="bl2-well permission-list">
                <div v-for="site in sites" :key="site.id" class="bl2-well-row static permission-row">
                  <b :id="'name-' + site.id">{{ site.label }}</b>
                  <BlTag :variant="siteTag(site).variant" role="status">{{ t(siteTag(site).key) }}</BlTag>
                  <template v-if="site.registration === 'static'">
                    <BlButton v-if="accessState === 'ready' && !access[site.id]" variant="secondary" size="sm"
                      :disabled="inProgress" @click="requestAccess(site.id)">
                      {{ allowSiteLabel(site.label) }}
                    </BlButton>
                  </template>
                  <BlButton v-else-if="statusOf(site.id) === 'denied'" size="sm" variant="secondary"
                    :aria-describedby="'name-' + site.id" :disabled="inProgress" @click="authorizeSite(site.id)">
                    {{ allowSiteLabel(site.label) }}
                  </BlButton>
                  <BlButton v-else-if="statusOf(site.id) === 'unavailable'" size="sm" variant="secondary"
                    :aria-describedby="'name-' + site.id" :disabled="inProgress" @click="readAccess(true)">
                    {{ t("popupRetry") }}
                  </BlButton>
                  <BlButton v-else-if="statusOf(site.id) === 'unknown' || statusOf(site.id) === 'read-failure'"
                    size="sm" variant="text" :disabled="inProgress" @click="readAccess()">
                    {{ t("subtitlesSiteReread") }}
                  </BlButton>
                  <p v-if="siteError?.id === site.id" class="welcome-error" role="alert">{{ t(siteError.key) }}</p>
                </div>
                <div v-if="accessState !== 'ready' || !allSitesAllowed" class="permission-row permission-batch">
                  <span v-if="accessState !== 'ready'" role="status" class="welcome-hint">
                    {{ accessState === 'failed' ? t("welcomeReadAccessFailed") : t("welcomeReadingAccess") }}
                  </span>
                  <BlButton v-if="accessState === 'failed'" size="sm" variant="secondary" @click="refreshAccess">
                    {{ t("welcomeRereadAccess") }}
                  </BlButton>
                  <BlButton v-else-if="accessState === 'ready'" variant="secondary" size="sm"
                    :busy="requesting" :disabled="inProgress" @click="requestAccess()">
                    {{ requesting ? t("welcomeChecking") : t("welcomeAllowAllSites", { defaultValue: "Allow all sites" }) }}
                  </BlButton>
                </div>
              </div>
              <p v-if="notice" class="bl2-notice welcome-notice" data-state="warning" role="status">{{ t(notice) }}</p>
              <div class="welcome-ai-card">
                <div class="welcome-ai-copy">
                  <p class="welcome-ai-title">{{ t("welcomeAiIntro") }}</p>
                  <p class="welcome-ai-note">{{ t("welcomeAiOptionalNote") }}</p>
                </div>
                <BlButton
                  v-if="!finishRetry"
                  class="welcome-connect"
                  variant="secondary"
                  size="sm"
                  :busy="busy"
                  :disabled="requesting || !!pending"
                  @click="connect"
                >
                  {{ t("welcomeConnect") }}
                </BlButton>
              </div>
              <p v-if="flowError" class="welcome-error" role="alert">{{ flowError }}</p>
              <footer class="welcome-actions">
                <BlButton class="welcome-back" variant="secondary" :disabled="inProgress" @click="step = 1">
                  {{ t('commonBack') }}
                </BlButton>
                <BlButton
                  v-if="finishRetry"
                  ref="retryFinishButton"
                  class="welcome-actions-primary"
                  variant="primary"
                  :busy="busy"
                  :disabled="requesting || !!pending"
                  @click="finish(false)"
                >
                  {{ t('welcomeRetryFinish', { defaultValue: 'Retry finish' }) }}
                </BlButton>
                <BlButton
                  v-else
                  class="welcome-actions-primary"
                  variant="primary"
                  :disabled="inProgress"
                  @click="finish(true)"
                >
                  {{ t("welcomeLater") }}
                </BlButton>
              </footer>
            </template>
          </section>
        </template>
      </div>
    </main>
    <ServiceDialog
      v-if="dialog"
      :open="dialog"
      :first-service="true"
      @update:open="dialogOpenChanged"
      @saved="saved"
    />
  </BlThemeRoot>
</template>
<style scoped>
/* DESIGN：560px 居中列，固定顶部留白以防步 1 → 步 2 切换时品牌行与标题垂直跳动 */
.welcome {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  align-content: start;
  min-height: 100vh;
  padding: 56px 20px 40px;
  color: var(--bl2-fg);
  font-family: var(--bl2-font-sans);
}
.welcome-column, .welcome-card, .welcome-step-head {
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.welcome-column {
  width: min(560px, 100%);
  display: grid;
  gap: 20px;
}
.welcome-read-card :deep(.bl2-card-body) {
  padding: 24px;
  gap: 14px;
}
.welcome-brand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.welcome-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--bl2-fg);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.2;
}
.welcome-progress {
  color: var(--bl2-muted);
  font-family: var(--bl2-font-mono);
  font-size: 12px;
  line-height: 1.4;
}
.welcome-headline {
  letter-spacing: -0.025em;
  margin: 0;
  text-wrap: balance;
  font-size: 32px;
  font-weight: var(--bl2-ref-display-weight);
  line-height: 1.15;
}
.welcome-headline:focus {
  outline: none;
}
.welcome-card {
  display: grid;
  gap: 18px;
  padding: 26px;
  border-radius: 12px;
  overflow: visible;
}
.welcome-steps {
  display: flex;
  gap: 6px;
  margin: 0;
}
.welcome-steps i {
  height: 3px;
  flex: 1;
  border-radius: 9999px;
  background-color: var(--bl2-inset);
  box-shadow: inset 0 1px 1px rgb(15 28 46 / 12%);
  transition: background-color var(--bl2-toggle) var(--bl2-ease), box-shadow var(--bl2-toggle) var(--bl2-ease);
}
.welcome-steps i.on {
  background-color: var(--bl2-ref-coral);
  background-image: linear-gradient(90deg, var(--bl2-ref-amber-bot), var(--bl2-ref-amber-top));
  box-shadow: none;
}
.welcome-step-head {
  display: grid;
  gap: 8px;
}
.welcome-card h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.3;
}
.welcome-hint {
  margin: 0;
  color: var(--bl2-fg-2);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
}
.permission-list {
  border-radius: 12px;
}
.permission-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-height: 44px;
  padding: 8px 12px;
  background-color: color-mix(in srgb, var(--bl2-surface) 92%, transparent);
  border-bottom: 1px solid var(--bl2-rule);
  font-size: 14px;
  transition: background-color var(--bl2-duration) var(--bl2-ease);
}
.permission-batch {
  justify-content: flex-end;
}
.permission-row b {
  flex: 1 0 auto;
}
.permission-batch :deep(.bl2-button-face) {
  white-space: normal;
  overflow-wrap: anywhere;
}
.permission-row .welcome-error {
  flex-basis: 100%;
}
.permission-row:last-child {
  border-bottom: 0;
}
@media (hover: hover) and (pointer: fine) {
  .permission-row:hover {
    background-color: color-mix(in srgb, var(--bl2-surface) 96%, transparent);
  }
}
.permission-row b {
  font-size: 14px;
  font-weight: 700;
}
.welcome-notice {
  margin: 0;
}
.welcome-error {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--bl2-ref-radius-md);
  border: 1px solid color-mix(in srgb, var(--bl2-status-error-fg) 45%, transparent);
  border-left: 3px solid var(--bl2-status-error-fg);
  color: var(--bl2-status-error-fg);
  background-color: var(--bl2-status-error-soft);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.45;
}
.welcome-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 16px;
  border-top: 1px solid var(--bl2-rule);
}
.welcome-actions-primary {
  margin-inline-start: auto;
}
.welcome-back :deep(.bl2-button-face)::before {
  content: "←";
}
.welcome-step-head :deep([data-bl2-part="select"]) {
  width: 100%;
  min-width: 0;
}
.welcome-preview-box {
  padding: 14px 16px;
  border-radius: 10px;
  background: #0f1621;
  color: #ffffff;
  border: 1px solid rgb(186 212 240 / 16%);
  display: grid;
  gap: 3px;
  justify-items: center;
  text-align: center;
}
.welcome-preview-line1 {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.35;
  color: #ffffff;
}
.welcome-preview-line2 {
  font-size: 16.5px;
  font-weight: 700;
  line-height: 1.35;
  color: #ffd67c;
}
.welcome-ai-card {
  padding: 14px 16px;
  border: 1px dashed var(--bl2-control-border);
  border-radius: 10px;
  background-color: color-mix(in srgb, var(--bl2-inset) 36%, transparent);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.welcome-ai-copy {
  min-width: 0;
  flex: 1 1 240px;
  display: grid;
  gap: 3px;
}
.welcome-ai-title {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--bl2-fg);
}
.welcome-ai-note {
  font-size: 12px;
  line-height: 1.45;
  color: var(--bl2-muted);
}
/* 桌面窄窗只重排，不横向溢出 */
@media (max-width: 520px) {
  .welcome {
    padding: 24px 16px 32px;
  }
  .permission-row :deep(button) {
    flex-basis: 100%;
  }
  .welcome-headline {
    font-size: var(--bl2-ref-headline-lg-size);
  }
  .welcome-card {
    padding: 20px 16px;
  }
  .welcome-actions {
    align-items: stretch;
    flex-direction: column;
  }
  .welcome-actions > * {
    width: 100%;
  }
  .welcome-actions-primary {
    margin-inline-start: 0;
  }
}
</style>
