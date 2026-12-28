<script setup lang="ts">
// [INPUT]: 引导环境、内置站点许可、可选站点访问状态、语言与完成标记。
// [OUTPUT]: 提供内置站点授权、可跳过的单站启用、语言选择和翻译服务入口。
// [POS]: 欢迎页根组件。所有浏览器在语言页发现可选站点。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, nextTick, onMounted, ref, watch, type ComponentPublicInstance } from "vue";
import { useTranslation } from "i18next-vue";
import BlThemeRoot from "../components/soft/BlThemeRoot.vue";
import BlBrandMark from "../components/soft/BlBrandMark.vue";
import BlButton from "../components/soft/BlButton.vue";
import BlCard from "../components/soft/BlCard.vue";
import BlDisclosure from "../components/soft/BlDisclosure.vue";
import BlSettingRow from "../components/soft/BlSettingRow.vue";
import BlSelect from "../components/soft/BlSelect.vue";
import BlTag from "../components/soft/BlTag.vue";
import { useSiteAccess } from "../settings/useSiteAccess";
import ServiceDialog from "../settings/services/ServiceDialog.vue";
import { writeSettings } from "../lib/storage";
import type { TargetLanguage } from "../../../extension/src/settingsTypes";
import { TARGET_LANGUAGE_CODES } from "../../../extension/src/settingsDefaults";
import { languageLabelKey } from "../settings/ai/languages";
import {
  SITES,
  hasSiteAccess,
  needsAuthorization,
  requestSiteAccess,
  readWelcomeLanguage,
} from "./environment";
import { returnToSettings } from "./exit";
import { completeWelcome, saveWelcomeLanguage, welcomeLanguage } from "./completion";
import "../styles/app-soft.css";
const { t, i18next } = useTranslation();

/* ---- 步骤与读取态：授权屏只在 Safari / Firefox 出现；读取未就绪前不渲染标题与卡片 ---- */
const authorized = needsAuthorization();
const step = ref<1 | 2>(authorized ? 1 : 2);
const progress = computed(() => t("welcomeProgress", { p1: String(step.value) }));
const loadState = ref<"loading" | "ready" | "failed">("loading");
const access = ref<Record<string, boolean>>({});
/* 已发起过授权：仍未获得的站点如实显示“未授权”，未发起前显示“待授权” */
const attempted = ref(false);
const busy = ref(false);
const {
  optionalSites, STATUS, statusOf, pending, authorize, toggle, error: siteError, readAccess: checkOptional,
} = useSiteAccess();
const optionalNames = optionalSites.map((site) => site.label).join(", ");
const inProgress = computed(() => busy.value || !!pending.value);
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
const languageChanged = ref(false);
function onLanguageChange(value: string): void {
  if (value !== language.value) {
    language.value = value as TargetLanguage;
    languageChanged.value = true;
  }
}
const languages = computed(() =>
  TARGET_LANGUAGE_CODES.map((value) => ({ value, label: t(languageLabelKey(value)!) })),
);
const WELCOME_PREVIEW_SECOND: Readonly<Record<string, string>> = {
  "zh-Hans": "火车六点半出发。",
  "zh-Hant": "火車六點半出發。",
  ja: "列車は六時半に出発します。",
  ko: "기차는 여섯 시 반에 출발합니다.",
  en: "The train leaves at half past six.",
  es: "El tren sale a las seis y media.",
  fr: "Le train part à six heures et demie.",
  de: "Der Zug fährt um halb sieben ab.",
  it: "Il treno parte alle sei e mezza.",
  "pt-BR": "O trem parte às seis e meia.",
  ru: "Поезд отправляется в половине седьмого.",
  ar: "يغادر القطار في السادسة والنصف.",
  hi: "ट्रेन साढ़े छह बजे रवाना होती है।",
};
const previewLines = computed(() => {
  const code = language.value;
  if (code === "en") {
    return {
      line1: WELCOME_PREVIEW_SECOND.ja,
      line2: WELCOME_PREVIEW_SECOND.en,
    };
  }
  return {
    line1: WELCOME_PREVIEW_SECOND.en,
    line2: WELCOME_PREVIEW_SECOND[code] ?? WELCOME_PREVIEW_SECOND["zh-Hans"],
  };
});
const allAllowed = computed(
  () => SITES.length > 0 && SITES.every((site) => access.value[site.id] === true),
);

function siteTag(id: string): { key: string; variant: "success" | "warning" | "error" } {
  if (access.value[id]) return { key: "subtitlesSiteAllowed", variant: "success" };
  if (attempted.value) return { key: "welcomeDenied", variant: "error" };
  return { key: "welcomeNeedsAccess", variant: "warning" };
}

async function readAccess(): Promise<Record<string, boolean>> {
  const permissions = await Promise.all(
    SITES.map(async (site) => [site.id, await hasSiteAccess(site.id)] as const),
  );
  return Object.fromEntries(permissions);
}

/* 重读只重跑真实读取；失败时收起正文，不把默认值冒充为已读取 */
async function read(): Promise<void> {
  loadState.value = "loading";
  notice.value = "";
  flowError.value = "";
  try {
    const [stored, permissions] = await Promise.all([
      readWelcomeLanguage(navigator.language),
      readAccess(),
    ]);
    language.value = stored;
    languageChanged.value = false;
    access.value = permissions;
    loadState.value = "ready";
  } catch {
    loadState.value = "failed";
  }
}
onMounted(read);
watch(step, async () => {
  await nextTick();
  stepHeading.value?.focus({ preventScroll: true });
});

/* 授权：真实请求后逐站重读；全部成功留在本屏显示“继续”，部分 / 全部失败如实说明 */
async function requestAccess(id?: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    await requestSiteAccess(id);
    attempted.value = true;
    access.value = await readAccess();
    const allowed = SITES.filter((site) => access.value[site.id] === true).length;
    notice.value = allowed === SITES.length ? "" : allowed > 0 ? "welcomePartialAccess" : "welcomeAccessFailed";
  } catch {
    attempted.value = true;
    notice.value = "welcomeAccessFailed";
  } finally {
    busy.value = false;
  }
}

function allowSiteLabel(siteName: string): string {
  return t("welcomeAllowSite", { p1: siteName, defaultValue: `Allow ${siteName}` });
}

function onPrimaryAction(): void {
  if (allAllowed.value) {
    step.value = 2;
    return;
  }
  void requestAccess();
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
          <span v-if="authorized && loadState === 'ready'" class="welcome-progress">{{ progress }}</span>
        </header>
        <!-- 读取状态始终跟随品牌页头，避免错误或加载提示先于品牌出现。 -->
        <BlCard v-if="loadState !== 'ready'" class="welcome-read-card">
          <div
            class="bl2-notice"
            data-bl2-part="notice"
            :data-state="loadState === 'failed' ? 'warning' : 'running'"
          >
            <p class="bl2-notice-message" role="status" aria-live="polite" :aria-atomic="true">
              {{ loadState === "loading" ? t("welcomeReadingAccess") : t("welcomeReadAccessFailed") }}
            </p>
            <div v-if="loadState === 'failed'" class="bl2-notice-action">
              <BlButton
                variant="secondary"
                size="sm"
                @click="read"
              >
                {{ t("welcomeRereadAccess") }}
              </BlButton>
            </div>
          </div>
        </BlCard>
        <template v-if="loadState === 'ready'">
          <h1 ref="stepHeading" tabindex="-1" class="welcome-headline">{{ t("welcomeHeadline") }}</h1>
          <section class="bl2-card welcome-card">
            <div v-if="authorized" class="welcome-steps" aria-hidden="true">
              <i v-for="index in 2" :key="index" :class="{ on: step >= index }" />
            </div>
            <template v-if="step === 1">
              <div class="welcome-step-head">
                <h2>{{ t("welcomeAccessTitle") }}</h2>
                <p class="welcome-hint">{{ t("welcomeAccessHint") }}</p>
              </div>
              <div :class="['bl2-well', 'permission-list', { 'has-actions': !allAllowed }]">
                <div v-for="site in SITES" :key="site.id" class="bl2-well-row static permission-row">
                  <b>{{ site.name }}</b>
                  <BlTag class="permission-status" :variant="siteTag(site.id).variant">{{ t(siteTag(site.id).key) }}</BlTag>
                  <BlButton
                    v-if="!access[site.id]"
                    class="permission-allow"
                    variant="secondary"
                    size="sm"
                    :disabled="busy"
                    :aria-label="allowSiteLabel(site.name)"
                    @click="requestAccess(site.id)"
                  >
                    {{ allowSiteLabel(site.name) }}
                  </BlButton>
                </div>
              </div>
              <p v-if="notice" class="bl2-notice welcome-notice" data-state="warning" role="status">{{ t(notice) }}</p>
              <footer class="welcome-actions">
                <BlButton v-if="!allAllowed" variant="quiet" :disabled="busy" @click="step = 2">
                  {{ t("welcomeSkipForNow") }}
                </BlButton>
                <BlButton
                  class="welcome-actions-primary"
                  variant="primary"
                  :busy="busy"
                  @click="onPrimaryAction"
                >
                  {{ allAllowed ? t("commonContinue") : busy ? t("welcomeChecking") : t("welcomeAllow") }}
                </BlButton>
              </footer>
            </template>
            <template v-else>
              <div class="welcome-step-head">
                <h2>{{ t("commonMyLanguage") }}</h2>
                <p class="welcome-hint">{{ t("welcomeLanguageHint") }}</p>
              </div>
              <div class="language-confirm">
                <BlSelect
                  :model-value="language"
                  :aria-label="t('commonMyLanguage')"
                  :options="languages"
                  welcome
                  :disabled="busy"
                  @update:model-value="onLanguageChange"
                />
                <span v-if="!languageChanged" class="welcome-prefilled">{{ t("welcomePrefilled") }}</span>
              </div>
              <div class="welcome-preview-box" aria-hidden="true">
                <span class="welcome-preview-line1">{{ previewLines.line1 }}</span>
                <span class="welcome-preview-line2">{{ previewLines.line2 }}</span>
              </div>
              <BlCard v-if="optionalSites.length">
                <BlDisclosure :label="t('subtitlesOptionalSites') + ' · ' + optionalNames" :hint="t('subtitlesOptionalHint')">
                  <BlSettingRow v-for="site in optionalSites" :key="site.id" :label="site.label" :hint="site.hosts">
                    <template #badge>
                      <BlTag :variant="STATUS[statusOf(site.id)].variant" role="status">
                        {{ t(STATUS[statusOf(site.id)].key) }}
                      </BlTag>
                    </template>
                    <template #control="{ describedBy }">
                      <BlButton v-if="statusOf(site.id) === 'denied'" size="sm" variant="secondary"
                        :aria-describedby="describedBy" :disabled="inProgress" @click="authorize(site.id)">
                        {{ t("subtitlesSiteAllowEnable") }}
                      </BlButton>
                      <BlButton v-else-if="statusOf(site.id) === 'disabled'" size="sm" variant="secondary"
                        :aria-describedby="describedBy" :disabled="inProgress" @click="toggle(site.id, true)">
                        {{ t("subtitlesSiteEnable") }}
                      </BlButton>
                      <BlButton v-else-if="statusOf(site.id) === 'unavailable'" size="sm" variant="secondary"
                        :aria-describedby="describedBy" :disabled="inProgress" @click="checkOptional(true)">
                        {{ t("popupRetry") }}
                      </BlButton>
                      <BlButton v-else-if="statusOf(site.id) === 'unknown' || statusOf(site.id) === 'read-failure'"
                        size="sm" variant="text" :disabled="inProgress" @click="checkOptional()">
                        {{ t("subtitlesSiteReread") }}
                      </BlButton>
                      <p v-if="siteError?.id === site.id" class="welcome-error" role="alert">{{ t(siteError.key) }}</p>
                    </template>
                  </BlSettingRow>
                </BlDisclosure>
              </BlCard>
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
                  :disabled="!!pending"
                  @click="connect"
                >
                  {{ t("welcomeConnect") }}
                </BlButton>
              </div>
              <p v-if="flowError" class="welcome-error" role="alert">{{ flowError }}</p>
              <footer class="welcome-actions">
                <BlButton v-if="authorized" class="welcome-back" variant="secondary" :disabled="inProgress" @click="step = 1">
                  {{ t('commonBack') }}
                </BlButton>
                <BlButton
                  v-if="finishRetry"
                  ref="retryFinishButton"
                  class="welcome-actions-primary"
                  variant="primary"
                  :busy="busy"
                  :disabled="!!pending"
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
      @update:open="dialogOpenChanged"
      @saved="saved"
    />
  </BlThemeRoot>
</template>
<style scoped>
/* DESIGN：560px 居中列，固定顶部留白以防步 1 → 步 2 切换时品牌行与标题垂直跳动 */
.welcome {
  display: grid;
  justify-items: center;
  align-content: start;
  min-height: 100vh;
  padding: 56px 20px 40px;
  color: var(--bl2-fg);
  font-family: var(--bl2-font-sans);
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
  max-width: 540px;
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
  gap: 4px;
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
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 10px;
  min-height: 44px;
  padding: 0 12px;
  background-color: color-mix(in srgb, var(--bl2-surface) 92%, transparent);
  border-bottom: 1px solid var(--bl2-rule);
  font-size: 14px;
  transition: background-color var(--bl2-duration) var(--bl2-ease);
}
.permission-list.has-actions .permission-row {
  grid-template-columns: minmax(0, 1fr) auto 8.5rem;
}
.permission-status,
.permission-allow {
  justify-self: end;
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
.language-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.language-confirm :deep([data-bl2-part="select"]) {
  min-width: 204px;
}
.welcome-prefilled {
  color: var(--bl2-subtle);
  font-size: 12px;
  line-height: 1.4;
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
  .permission-list.has-actions .permission-row {
    grid-template-columns: minmax(0, 1fr) auto auto;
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
  .language-confirm {
    flex-direction: column;
    align-items: stretch;
  }
  .language-confirm :deep([data-bl2-part="select"]) {
    min-width: 0;
    width: 100%;
  }
}
</style>
