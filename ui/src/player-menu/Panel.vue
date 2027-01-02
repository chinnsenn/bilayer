<!--
[INPUT]: 播放器菜单模型、密度与已核验本片动作。
[OUTPUT]: 导出原生双轨控制及完整模式下的翻译和术语表入口。
[POS]: player-menu/ 的精简面板，完整术语表编辑交给设置抽屉。
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import { Settings } from "@lucide/vue";
import type { PlayerMenuAction } from "../contracts/playerMenu";
import type { SettingsTab, TargetLanguage } from "../../../extension/src/settingsTypes";
import type { PanelModel, Choice } from "./model";
import type { Density } from "./fit";
import BlVideoPanel from "../components/soft/BlVideoPanel.vue";
import BlButton from "../components/soft/BlButton.vue";
import BlSwitch from "../components/soft/BlSwitch.vue";
import GlossaryQuickView from "./GlossaryQuickView.vue";
import GlossaryMenuRow from "./GlossaryMenuRow.vue";
import { lookupStatusText, sourceLabels, workLinks } from '../settings/ai/glossarySources';
import BlTooltip from "../components/soft/BlTooltip.vue";
import { glossaryPlaybackHitText, glossarySourceCountText } from "./glossaryStatus";
const props = defineProps<{
  model: PanelModel;
  density: Density;
  pending: boolean;
  failed: boolean;
  run: (action: PlayerMenuAction) => Promise<boolean>;
  openSettings: (tab: SettingsTab) => void;
  close?: () => void;
}>();
const { t, i18next } = useTranslation();
const lastAction = ref<PlayerMenuAction | null>(null);
const resultNotice = ref("");
const compact = computed(() => props.density !== "std");
const controls = computed(() => props.model.nativeOnly || props.density !== "min");
const collapsed = computed(() => props.density === "bar" || props.density === "tiny");
const glossaryOpen = ref(false);
const glossaryAnnouncement = ref("");
const glossaryTrigger = ref<InstanceType<typeof GlossaryMenuRow> | null>(null);
/** 设置列表可见时，术语表作为其中一行；窄密度或阻断态没有列表，就放在面板顶部。 */
const glossaryInline = computed(() => !collapsed.value && !props.model.blocking);
const glossaryRegion = ref<HTMLElement | null>(null);
const glossaryIdentity = computed(() => props.model.glossary
  ? JSON.stringify([props.model.glossary.mediaId, props.model.glossary.contextKey, props.model.glossary.sourceLanguage, props.model.glossary.targetLanguage])
  : "");
const glossaryLabel = computed(() => {
  const value = props.model.glossary;
  if (!value) return "";
  if (value.status === "loading") return t("glossaryRecognizing");
  if (value.activeTitle) return t(value.ai === false ? "glossaryNativeActive" : "glossaryActive", { p1: value.activeTitle });
  if (value.candidateCount) return t("glossaryCandidatesFound", { count: value.candidateCount, p1: String(value.candidateCount) });
  return t(value.ai === false ? "glossaryNativeUnbound" : "glossarySpecify");
});
const glossaryShortLabel = computed(() => {
  const value = props.model.glossary;
  return value?.activeTitle && value.status !== "loading" ? value.activeTitle : glossaryLabel.value;
});
const glossaryWarning = computed(() => {
  const value = props.model.glossary;
  return Boolean(value?.errorCode || value?.missingSourceNames || Object.keys(value?.failures ?? {}).length);
});
const glossaryWarningText = computed(() => props.model.glossary ? lookupStatusText(props.model.glossary, t) : "");
const glossaryDetail = computed(() => {
  const value = props.model.glossary;
  if (!value) return "";
  const lookup = lookupStatusText(value, t);
  if (value.ai === false || value.errorCode || value.status === 'loading' || !value.activeTitle) return lookup || (value.candidateCount ? t("glossaryConfirmCandidates") : "");
  return [glossarySourceCountText(value, t, i18next.language) || t("glossaryEntryCount", { count: value.entryCount ?? 0, p1: String(value.entryCount ?? 0) }),
    glossaryPlaybackHitText(value, t, i18next.language),
    value.recognition === "automatic" ? t("glossaryRecognizedAutomatically") : "",
    workLinks(value).map(link => t(sourceLabels[link.source])).join(' · '), lookup].filter(Boolean).join(" · ");
});
/** 收起时只露一行：有问题时显示问题，否则显示可匹配的原文词条数。完整信息仍在 aria-label 与提示里。 */
const glossaryVisibleDetail = computed(() => {
  const value = props.model.glossary;
  if (!value) return "";
  if (glossaryWarning.value) return glossaryWarningText.value || glossaryDetail.value;
  if (compact.value || value.ai === false || value.status === "loading" || !value.activeTitle) return compact.value ? "" : glossaryDetail.value;
  return glossarySourceCountText(value, t, i18next.language) || t("glossaryEntryCount", { count: value.entryCount ?? 0, p1: String(value.entryCount ?? 0) });
});
watch(glossaryIdentity, () => { glossaryOpen.value = false; });
watch(() => props.density, (value) => { if (value === "bar" || value === "tiny") glossaryOpen.value = false; });
async function closeGlossary(): Promise<void> {
  glossaryOpen.value = false;
  await nextTick();
  glossaryTrigger.value?.focus({ preventScroll: true });
}
async function toggleGlossary(): Promise<void> {
  if (props.density === "bar" || props.density === "tiny") {
    await perform({ type: "openGlossary", intent: "view" });
    return;
  }
  if (glossaryOpen.value) { await closeGlossary(); return; }
  glossaryOpen.value = true;
  await nextTick();
  glossaryRegion.value?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}
function glossaryChanged(title: string): void {
  glossaryAnnouncement.value = t("glossaryBound", { p1: title });
  const value = props.model.glossary;
  if (!value) return;
  void props.run({ type: "glossaryChanged", mediaId: value.mediaId, contextKey: value.contextKey,
    sourceLanguage: value.sourceLanguage, targetLanguage: value.targetLanguage, title });
  void closeGlossary();
}
/** 选择行的可读文本：当前值与不可用原因都在同一选项里。 */
function choiceText(choice: Choice): string {
  return [choice.label, choice.badge].filter(Boolean).join(" · ");
}
function hasChoice(choices: Choice[], value: string): boolean {
  return choices.some((choice) => choice.value === value);
}
/** 当前精确轨不在表里时显示占位，不让浏览器把第一条当成当前值。 */
function selectValue(choices: Choice[], value: string): string {
  return hasChoice(choices, value) ? value : "";
}
async function perform(action: PlayerMenuAction): Promise<boolean> {
  lastAction.value = action;
  resultNotice.value = "";
  const ok = await props.run(action);
  if (ok && action.type === "swap") resultNotice.value = t("playerMenuSwapped");
  return ok;
}
function choose(choices: Choice[], event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  const choice = choices.find((item) => item.value === value);
  if (choice) void perform(choice.action);
}
function runMessage(): void {
  message.value?.action?.run();
}
interface MenuMessage {
  text: string;
  tone: "muted" | "warning" | "error";
  action?: { label: string; run: () => void };
}
const message = computed<MenuMessage | null>(() => {
  if (props.failed) {
    return {
      text: t("playerMenuActionFailed"),
      tone: "error",
      ...(lastAction.value
        ? { action: { label: t("playerMenuTryAgain"), run: () => void props.run(lastAction.value!) } }
        : {}),
    };
  }
  if (resultNotice.value) return { text: resultNotice.value, tone: "muted" };
  const notice = props.model.notice;
  if (!notice) return null;
  return {
    text: notice.text,
    tone: notice.tone,
    ...(notice.action
      ? { action: { label: notice.actionLabel, run: () => void perform(notice.action!) } }
      : {}),
  };
});
</script>
<template>
  <BlVideoPanel
    title="Bilayer"
    role="dialog"
    aria-modal="true"
    :compact="compact"
    :class="{ 'is-native-only': model.nativeOnly }"
    :disabled="pending"
    :close-label="close ? t('commonClose') : undefined"
    @close="close?.()"
  >
    <template v-if="!model.nativeOnly" #header>
      <BlButton
        data-fid="settings"
        variant="quiet"
        size="sm"
        class="bl2-video-header-btn"
        :aria-label="t('playerMenuSettings')"
        :title="t('playerMenuSettings')"
        :disabled="pending"
        @click="openSettings('subtitles')"
      >
        <Settings :size="15" :stroke-width="1.75" aria-hidden="true" />
      </BlButton>
    </template>
    <template v-if="model.glossary">
      <p class="bl2-sr-only" role="status" aria-live="polite">{{ glossaryAnnouncement }}</p>
      <GlossaryMenuRow
        v-if="glossaryOpen || !glossaryInline"
        ref="glossaryTrigger"
        :title="glossaryShortLabel"
        :accessible-name="[glossaryLabel, glossaryDetail].filter(Boolean).join(' · ')"
        :detail="glossaryVisibleDetail"
        :warning="glossaryWarning"
        :expanded="glossaryOpen"
        :compact="compact"
        :controls="glossaryOpen ? 'bilayer-glossary-editor' : undefined"
        @toggle="toggleGlossary"
      />
      <div
        v-if="glossaryOpen && !collapsed"
        id="bilayer-glossary-editor"
        ref="glossaryRegion"
        class="glossary-region"
        :style="{ '--glossary-quick-height': density === 'min' ? '180px' : density === 'compact' ? '220px' : '320px' }"
      >
        <BlButton size="sm" variant="text" @click="closeGlossary">{{ t('commonBack') }}</BlButton>
        <GlossaryQuickView :glossary="model.glossary" :run="run" :open-ai-settings="() => openSettings('ai')" :compact="compact" :minimal="density === 'min'" @changed="glossaryChanged" />
      </div>
    </template>
    <template v-if="!glossaryOpen && (model.nativeOnly || !collapsed)">
      <fieldset
        v-if="!model.blocking"
        class="menu-fields"
        :disabled="pending"
      >
        <label
          class="bl2-quick-row bl2-quick-select"
          :data-guide="model.nativeOnly ? undefined : 'first'"
        >
          <span class="bl2-quick-label">{{ t("playerMenuFirst") }}</span>
          <span class="bl2-quick-value">
            <select
              data-fid="first"
              :value="selectValue(model.first, model.firstValue)"
              @change="choose(model.first, $event)"
            >
              <option
                v-if="!hasChoice(model.first, model.firstValue)"
                value=""
                disabled
              >
                —
              </option>
              <option
                v-for="choice in model.first"
                :key="choice.value"
                :value="choice.value"
                :disabled="choice.disabled"
              >
                {{ choiceText(choice) }}
              </option>
            </select>
            <b aria-hidden="true">›</b>
          </span>
        </label>
        <label
          class="bl2-quick-row bl2-quick-select"
          :data-guide="model.nativeOnly ? undefined : 'second'"
        >
          <span class="bl2-quick-label">{{ t("playerMenuSecond") }}</span>
          <span class="bl2-quick-value">
            <select
              data-fid="second"
              :value="selectValue(model.second, model.secondValue)"
              @change="choose(model.second, $event)"
            >
              <option
                v-if="!hasChoice(model.second, model.secondValue)"
                value=""
                disabled
              >
                —
              </option>
              <option
                v-for="choice in model.second"
                :key="choice.value"
                :value="choice.value"
                :disabled="choice.disabled"
              >
                {{ choiceText(choice) }}
              </option>
            </select>
            <b aria-hidden="true">›</b>
          </span>
        </label>
        <label
          v-if="model.targetVisible && controls"
          class="bl2-quick-row bl2-quick-select"
          data-guide="ai"
        >
          <span class="bl2-quick-label">{{ t("playerMenuTarget") }}</span>
          <span class="bl2-quick-value">
            <select
              data-fid="target"
              :value="model.target"
              @change="perform({ type: 'targetLanguage', language: ($event.target as HTMLSelectElement).value as TargetLanguage })"
            >
              <option
                v-for="choice in model.languages"
                :key="choice.value"
                :value="choice.value"
              >
                {{ choice.label }}
              </option>
            </select>
            <b aria-hidden="true">›</b>
          </span>
        </label>
        <template v-if="model.ai && controls">
          <div v-if="model.connectService" class="bl2-quick-message" role="status">
            <span>{{ t("playerColumnAiConnect") }}</span>
            <BlButton data-fid="connect" @click="perform({ type: 'connectProvider' })">
              {{ t("commonConnect") }}
            </BlButton>
          </div>
          <template v-else>
            <button
              v-if="model.providerBlocked"
              type="button"
              class="bl2-quick-row bl2-quick-action"
              data-fid="retry-provider"
              @click="perform({ type: 'retryProvider' })"
            >
              <span class="bl2-quick-label">{{ t("settingsRetry") }}</span>
              <span class="bl2-quick-pill" aria-hidden="true">↻</span>
            </button>
            <button
              type="button"
              class="bl2-quick-row bl2-quick-action"
              data-fid="change-model"
              @click="perform({ type: 'changeModel' })"
            >
              <span class="bl2-quick-label">{{ t("serviceChangeModel") }}</span>
              <span class="bl2-quick-pill" aria-hidden="true">›</span>
            </button>
          </template>
          <label
            class="bl2-quick-row bl2-quick-select"
          >
            <span class="bl2-quick-label">{{ t("playerMenuSource") }}</span>
            <span class="bl2-quick-value">
              <select
                data-fid="source"
                :value="selectValue(model.sources, model.sourceValue)"
                @change="choose(model.sources, $event)"
              >
                <option
                  v-if="!hasChoice(model.sources, model.sourceValue)"
                  value=""
                  disabled
                >
                  —
                </option>
                <option
                  v-for="choice in model.sources"
                  :key="choice.value"
                  :value="choice.value"
                  :disabled="choice.disabled"
                >
                  {{ choiceText(choice) }}
                </option>
              </select>
              <b aria-hidden="true">›</b>
            </span>
          </label>
        </template>
        <div v-if="(model.ai || model.nativeOnly) && controls" class="bl2-quick-row bl2-quick-toggle">
          <span class="bl2-quick-label">{{ t("playerMenuTranslationOnly") }}</span>
          <BlSwitch
            data-fid="translation"
            :aria-label="t('playerMenuTranslationOnly')"
            :model-value="model.translationOnly"
            :disabled="pending"
            @update:model-value="perform({ type: 'translationOnly', value: $event })"
          />
        </div>
        <GlossaryMenuRow
          v-if="model.glossary"
          ref="glossaryTrigger"
          :title="glossaryShortLabel"
          :accessible-name="[glossaryLabel, glossaryDetail].filter(Boolean).join(' · ')"
          :detail="glossaryVisibleDetail"
          :warning="glossaryWarning"
          :expanded="glossaryOpen"
          :compact="compact"
          :controls="glossaryOpen ? 'bilayer-glossary-editor' : undefined"
          @toggle="toggleGlossary"
        />
        <div
          v-if="model.showVisibility && controls"
          class="bl2-quick-row bl2-quick-toggle"
          :data-guide="model.nativeOnly ? undefined : 'visibility'"
        >
          <span class="bl2-quick-label">{{ t("playerMenuVisibility") }}</span>
          <BlSwitch
            data-fid="visibility"
            :aria-label="t('playerMenuVisibility')"
            :model-value="model.visible"
            :disabled="pending"
            @update:model-value="perform({ type: 'visibility', value: $event })"
          />
        </div>
        <button
          v-if="controls"
          type="button"
          class="bl2-quick-row bl2-quick-action"
          data-fid="swap"
          @click="perform({ type: 'swap' })"
        >
          <span class="bl2-quick-label">{{ t("playerMenuSwap") }}</span>
          <span class="bl2-quick-pill" aria-hidden="true">⇅</span>
        </button>
        <div
          v-if="controls"
          class="bl2-quick-row bl2-quick-timing"
          :data-guide="model.nativeOnly ? undefined : 'timing'"
        >
          <span class="bl2-quick-label">{{ t("playerMenuTiming") }}</span>
          <div>
            <BlButton
              data-fid="timing-decrease"
              size="sm"
              :aria-label="t('playerMenuDecrease')"
              @click="perform({ type: 'timingOffset', value: model.offset - 100 })"
            >
              −
            </BlButton>
            <output>{{ (model.offset / 1000).toFixed(1) }}s</output>
            <BlButton
              data-fid="timing-reset"
              size="sm"
              :disabled="pending || model.offset === 0"
              :aria-label="t('playerMenuResetTiming')"
              @click="perform({ type: 'timingOffset', value: 0 })"
            >
              ↺
            </BlButton>
            <BlButton
              data-fid="timing-increase"
              size="sm"
              :aria-label="t('playerMenuIncrease')"
              @click="perform({ type: 'timingOffset', value: model.offset + 100 })"
            >
              +
            </BlButton>
          </div>
        </div>
      </fieldset>
      <div
        v-if="message && (controls || model.blocking || message.tone === 'error' || message.tone === 'warning' || message.action)"
        class="bl2-quick-message"
        :class="message ? `is-${message.tone}` : undefined"
        :role="message?.tone === 'error' ? 'alert' : 'status'"
      >
        <span>{{ message?.text }}</span>
        <BlButton
          v-if="message?.action"
          data-fid="notice-action"
          variant="quiet"
          :disabled="pending"
          @click="runMessage()"
        >
          {{ message?.action?.label }}
        </BlButton>
      </div>
    </template>
  </BlVideoPanel>
</template>

