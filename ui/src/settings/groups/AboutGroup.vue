<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type ComponentPublicInstance } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlDialog from "@/components/soft/BlDialog.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import { translator } from "../../../../extension/src/i18n";
import GroupHeader from "../GroupHeader.vue";
import {
  LANGUAGE_OPTIONS,
  browserCompatParams,
  formatCompatSupported,
  openOnboarding,
  readLanguagePreference,
  readVersionLabel,
  readVersion,
  thirdPartyNoticesUrl,
} from "../about/aboutModel";
import { checkForUpdate, type UpdateResult } from "../about/updateCheck";
import GlossaryAttribution from '../ai/GlossaryAttribution.vue';
import { configuredSources } from '../ai/glossarySources';

import SettingsTransferCard from "./SettingsTransferCard.vue";
import { useSettingsContext } from "../context";
const { t, i18next } = useTranslation();
const { store } = useSettingsContext();
const language = ref<string>(readLanguagePreference());
watch(() => store.settings.value?.uiLanguage, (value) => {
  if (value === "auto" || value === "en" || value === "zh_CN") language.value = value;
}, { immediate: true });
const version = readVersionLabel();
const noticesUrl = thirdPartyNoticesUrl();
const currentVersion = readVersion();
const checking = ref(false);
const update = ref<UpdateResult | null>(null);
const noticesOpen = ref(false);
const closeButton = ref<ComponentPublicInstance>();

type NoticeBlock =
  | { kind: "h2" | "h3" | "h4" | "p" | "pre"; text: string }
  | { kind: "hr" };

const SETEXT_H1 = /^={3,}\s*$/;
const SETEXT_H2 = /^-{3,}\s*$/;

function parseNoticePre(raw: string): NoticeBlock[] {
  const lines = raw.split(/\r?\n/);
  const blocks: NoticeBlock[] = [];
  let buffer: string[] = [];

  const flush = () => {
    let start = 0;
    let end = buffer.length;
    while (start < end && buffer[start]!.trim() === "") start += 1;
    while (end > start && buffer[end - 1]!.trim() === "") end -= 1;
    if (start < end) {
      blocks.push({ kind: "pre", text: buffer.slice(start, end).join("\n") });
    }
    buffer = [];
  };

  for (let i = 0; i < lines.length;) {
    const current = lines[i]!;
    const next = i + 1 < lines.length ? lines[i + 1]! : undefined;
    const afterNext = i + 2 < lines.length ? lines[i + 2]! : undefined;
    if (SETEXT_H2.test(current) && next !== undefined && next.trim().length > 0 && afterNext !== undefined && SETEXT_H2.test(afterNext)) {
      flush();
      blocks.push({ kind: "h4", text: next.trim() });
      i += 3;
      continue;
    }
    if (current.trim().length > 0 && next !== undefined && SETEXT_H1.test(next)) {
      flush();
      blocks.push({ kind: "h3", text: current.trim() });
      i += 2;
      continue;
    }
    if (current.trim().length > 0 && next !== undefined && SETEXT_H2.test(next)) {
      flush();
      blocks.push({ kind: "h4", text: current.trim() });
      i += 2;
      continue;
    }
    if (SETEXT_H2.test(current)) {
      flush();
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }
    buffer.push(current);
    i += 1;
  }
  flush();
  return blocks;
}

function parseNoticeDocument(html: string): NoticeBlock[] | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const blocks: NoticeBlock[] = [];
  for (const child of Array.from(doc.body.children)) {
    const tag = child.tagName.toUpperCase();
    const content = child.textContent ?? "";
    if (tag === "H1" || tag === "H2") {
      const trimmed = content.trim();
      if (trimmed) blocks.push({ kind: "h2", text: trimmed });
    } else if (tag === "P") {
      const trimmed = content.trim();
      if (trimmed) blocks.push({ kind: "p", text: trimmed });
    } else if (tag === "PRE") {
      blocks.push(...parseNoticePre(content));
    }
  }
  return blocks.length > 0 ? blocks : null;
}

const noticeBlocks = ref<NoticeBlock[] | null>(null);
const noticesLoadTried = ref(false);

async function loadNotices(): Promise<void> {
  if (noticesLoadTried.value || typeof globalThis.fetch !== "function") return;
  noticesLoadTried.value = true;
  try {
    const res = await globalThis.fetch(noticesUrl);
    if (!res.ok) return;
    noticeBlocks.value = parseNoticeDocument(await res.text());
  } catch {
    noticeBlocks.value = null;
  }
}

function formatNoticesFrame(event: Event): void {
  const frame = event.currentTarget as HTMLIFrameElement | null;
  let doc: Document | null = null;
  try { doc = frame?.contentDocument ?? null; } catch { doc = null; }
  if (!doc) return;
  for (const pre of Array.from(doc.querySelectorAll("pre"))) {
    const blocks = parseNoticePre(pre.textContent ?? "");
    const fragment = doc.createDocumentFragment();
    for (const block of blocks) {
      if (block.kind === "hr") {
        fragment.appendChild(doc.createElement("hr"));
      } else {
        const el = doc.createElement(block.kind);
        el.textContent = block.text;
        fragment.appendChild(el);
      }
    }
    pre.replaceWith(fragment);
  }
}

watch(noticesOpen, (open) => {
  if (open) void loadNotices();
});

defineExpose({ parseNoticePre });
const availableLabel = computed(() => update.value?.status === "available"
  ? t("aboutUpdateAvailable", { defaultValue: "新版本 {{p1}} 可用", p1: update.value.version }) : "");
const compatParams = computed(() => browserCompatParams(i18next.language));
const languageOptions = computed(() => LANGUAGE_OPTIONS.map((option) => ({
  value: option.code,
  label: t(option.key, { defaultValue: option.fallback }),
})));

/* setLanguage 成功会整页重载；失败（非法码）把选择恢复到原值 */
function changeLanguage(code: string): void {
  const previous = language.value;
  language.value = code;
  if (!translator.setLanguage(code)) language.value = previous;
}

async function checkUpdate(force = false): Promise<void> {
  if (version === null || currentVersion === null || checking.value) return;
  checking.value = true;
  update.value = force
    ? await checkForUpdate(currentVersion, undefined, { force: true })
    : await checkForUpdate(currentVersion);
  checking.value = false;
}

/* 原型初焦点在对话框关闭动作，不落进 iframe；归焦由 Reka 交还触发器 */
function focusClose(event: Event): void {
  event.preventDefault();
  void nextTick(() => closeButton.value?.$el.focus({ preventScroll: true }));
}

onMounted(checkUpdate);
</script>

<template>
  <section class="group" aria-labelledby="group-about-title">
    <GroupHeader
      id="group-about-title"
      :title='t("groupAboutTitle", { defaultValue: "关于" })'
      :lead='t("groupAboutLead", { defaultValue: "重新打开引导、调整界面语言、导出非秘密备份与查看版本。" })'
    />

    <section class="section" aria-labelledby="about-welcome-label">
      <h2 id="about-welcome-label" class="section-label">{{ t("aboutWelcome", { defaultValue: "新手引导" }) }}</h2>
      <BlCard class="about-welcome">
        <div class="welcome-copy">
          <p class="welcome-hint">{{ t("aboutWelcomeHint", { defaultValue: "重新打开安装欢迎页，不会更改设置、字幕偏好或播放状态。" }) }}</p>
        </div>
        <BlButton variant="secondary" size="sm" @click="openOnboarding">
          {{ t("aboutOnboardingOpen", { defaultValue: "重新打开引导" }) }}
        </BlButton>
      </BlCard>
    </section>

    <section class="section" aria-labelledby="about-information-label">
      <h2 id="about-information-label" class="section-label">{{ t("aboutInformationTitle", { defaultValue: "应用信息" }) }}</h2>
      <BlCard class="about-information">
        <BlSettingRow
          :label='t("uiLanguageLabel", { defaultValue: "界面语言" })'
          :hint='t("aboutLanguageHint", { defaultValue: "只改变页面语言，不会改变我的语言或字幕行为。" })'
        >
          <template #control="{ describedBy }">
            <BlSelect
              :model-value="language"
              :options="languageOptions"
              :aria-label='t("uiLanguageAria", { defaultValue: "界面语言" })'
              :aria-describedby="describedBy"
              @update:model-value="changeLanguage"
            />
          </template>
        </BlSettingRow>
        <BlSettingRow :label='t("aboutVersion", { defaultValue: "当前版本" })'>
          <template #control>
            <span class="about-code">{{ version ?? t("aboutVersionUnavailable", { defaultValue: "版本元数据不可用" }) }}</span>
          </template>
        </BlSettingRow>
        <BlSettingRow :label='t("aboutUpdates", { defaultValue: "版本更新" })'>
          <template #control>
            <div class="update-control">
              <span
                class="about-status"
                :class="{ 'is-error': !checking && update?.status === 'unavailable' }"
                role="status"
                aria-live="polite"
              >
                <template v-if="checking">{{ t("aboutUpdateChecking", { defaultValue: "检查中…" }) }}</template>
                <a
                  v-else-if='update?.status === "available"'
                  class="about-link"
                  :href="update.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ availableLabel }}<span aria-hidden="true"> ↗</span></a>
                <template v-else-if='update?.status === "latest"'>{{ t("aboutUpdateLatest", { defaultValue: "已是最新版本" }) }}</template>
                <template v-else-if='update?.status === "unavailable"'>{{ t("aboutUpdateUnavailable", { defaultValue: "无法检查更新，请重试" }) }}</template>
              </span>
              <BlButton variant="secondary" size="sm" :disabled="version === null || checking" data-about="update-check" @click="checkUpdate(true)">
                {{ t("aboutUpdateCheck", { defaultValue: "检查更新" }) }}
              </BlButton>
            </div>
          </template>
        </BlSettingRow>
        <BlSettingRow :label='t("aboutLicense", { defaultValue: "开源许可" })'>
          <template #control>
            <a
              class="about-link"
              href="https://opensource.org/license/mit"
              target="_blank"
              rel="noopener noreferrer"
            >{{ t("aboutLicenseMit", { defaultValue: "MIT 许可证" }) }}<span aria-hidden="true"> ↗</span></a>
          </template>
        </BlSettingRow>
        <BlSettingRow :label='t("aboutDataSources", { defaultValue: "公开数据源" })'>
          <template #control>
            <GlossaryAttribution :sources="configuredSources(store.settings.value?.aiGlossarySources)" />
          </template>
        </BlSettingRow>
        <BlSettingRow :label='t("aboutThirdPartyNotices", { defaultValue: "第三方软件许可说明" })'>
          <template #control>
            <BlButton variant="secondary" size="sm" data-about="notices-open" @click="noticesOpen = true">
              {{ t("aboutNoticesOpen", { defaultValue: "查看说明" }) }}
            </BlButton>
          </template>
        </BlSettingRow>
      </BlCard>
    </section>

    <SettingsTransferCard />

    <section class="section" aria-labelledby="about-supported-label">
      <h2 id="about-supported-label" class="section-label">{{ t("aboutSupportedTitle", { defaultValue: "支持范围" }) }}</h2>
      <BlCard class="about-supported">
        <p class="supported-body">{{ t("aboutSupportedBody", { defaultValue: "Netflix、桌面版 YouTube /watch，以及普通 Bilibili BV/av 视频。" }) }}</p>
        <p class="supported-note">{{ t("aboutSupportedLimit", { defaultValue: "直播和 Bilibili 剧集不在支持范围内。" }) }}</p>
        <p class="supported-note">
          {{ t("aboutCompatSupported", {
            defaultValue: formatCompatSupported(i18next.language),
            ...compatParams,
          }) }}
        </p>
      </BlCard>
    </section>

    <BlDialog
      :open="noticesOpen"
      :title='t("aboutThirdPartyNotices", { defaultValue: "第三方软件许可说明" })'
      description=""
      :close-label='t("commonClose", { defaultValue: "关闭" })'
      hide-close
      class="about-notices"
      @update:open="noticesOpen = $event"
      @open-auto-focus="focusClose"
    >
      <p class="notices-summary">{{ t("aboutNoticesSummary", { defaultValue: "Bilayer · MIT · Copyright (c) 2026 Senn。第三方数据：mecab-ipadic-2.7.0-20070801；版本比较：semver（ISC）。下方为随包许可原文。" }) }}</p>
      <GlossaryAttribution :sources="configuredSources(store.settings.value?.aiGlossarySources)" />
      <div
        v-if="noticeBlocks"
        class="notices-document"
        tabindex="0"
        role="region"
        :aria-label='t("aboutThirdPartyNotices", { defaultValue: "第三方软件许可说明" })'
      >
        <template v-for="(block, index) in noticeBlocks" :key="index">
          <h2 v-if="block.kind === 'h2'" class="notices-h2">{{ block.text }}</h2>
          <h3 v-else-if="block.kind === 'h3'" class="notices-h3">{{ block.text }}</h3>
          <h4 v-else-if="block.kind === 'h4'" class="notices-h4">{{ block.text }}</h4>
          <p v-else-if="block.kind === 'p'" class="notices-p">{{ block.text }}</p>
          <hr v-else-if="block.kind === 'hr'" class="notices-hr">
          <pre v-else class="notices-pre">{{ block.text }}</pre>
        </template>
      </div>
      <iframe
        v-else
        class="notices-frame"
        :src="noticesUrl"
        :title='t("aboutThirdPartyNotices", { defaultValue: "第三方软件许可说明" })'
        @load="formatNoticesFrame"
      />
      <template #footer>
        <BlButton ref="closeButton" variant="primary" @click="noticesOpen = false">
          {{ t("commonClose", { defaultValue: "关闭" }) }}
        </BlButton>
      </template>
    </BlDialog>
  </section>
</template>

<style scoped>
.group {
  display: grid;
  gap: 24px;
}

/* 页头与首组保持 24px 统一间距 */
.group > :deep(.group-head) {
  margin-bottom: 0;
}

/* 卡片组：mono 分区标签 8px 后接卡片，组间 24px */
.section {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.section-label {
  color: var(--bl2-subtle);
  font: var(--bl2-ref-meta-weight) var(--bl2-ref-meta-size) / var(--bl2-ref-meta-leading) var(--bl2-font-mono);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

:lang(zh) .section-label,
:lang(ja) .section-label {
  letter-spacing: 0;
  text-transform: none;
}

/* 引导卡片：左说明、右动作，内边距 16px */
.about-welcome :deep(.bl2-card-body) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 16px;
}

.welcome-copy {
  display: grid;
  flex: 1 1 260px;
  gap: 4px;
  min-width: 0;
}

.welcome-hint {
  max-width: 500px;
  color: var(--bl2-muted);
  font-size: var(--bl2-ref-body-sm-size);
  line-height: var(--bl2-ref-body-sm-leading);
  overflow-wrap: anywhere;
}

.about-code {
  color: var(--bl2-subtle);
  font: 400 12.5px / 1.4 var(--bl2-font-mono);
}

.update-control {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

@container (max-width: 520px) {
  .update-control {
    justify-content: flex-start;
  }
}

.about-status {
  color: var(--bl2-muted);
  font-size: 12.5px;
  line-height: var(--bl2-ref-body-sm-leading);
  overflow-wrap: anywhere;
}

.about-status.is-error {
  color: var(--bl2-status-error-fg);
  font-weight: 600;
}

.about-link {
  color: var(--bl2-action-fg);
  font-size: 13px;
  font-weight: 700;
  text-underline-offset: 3px;
}

/* 支持范围：内边距 16px、段间 6px */
.about-supported :deep(.bl2-card-body) {
  gap: 6px;
  padding: 16px;
}

.supported-body {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.supported-note {
  color: var(--bl2-muted);
  font-size: var(--bl2-ref-body-sm-size);
  line-height: var(--bl2-ref-body-sm-leading);
  overflow-wrap: anywhere;
}

/* 对话框内容由 BlDialog 渲染，用唯一类名 :global 收口，默认沿用 560px 对话框宽 */
:global(.about-notices[data-bl2-part="dialog"]) {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  overflow: hidden;
}

:global(.about-notices .bl2-dialog-body) {
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  gap: 16px;
  overflow: hidden;
}

:global(.about-notices .notices-summary) {
  font-size: var(--bl2-ref-body-size);
  line-height: var(--bl2-ref-body-leading);
  overflow-wrap: anywhere;
}

/* 随包许可正文：单一滚动区，支持 Setext 标题化排版，无残留 ===/--- 下划线 */
:global(.about-notices .notices-document) {
  display: grid;
  gap: 10px;
  width: 100%;
  min-height: 0;
  height: min(340px, 50dvh);
  padding: 16px;
  overflow: auto;
  border: 1px solid var(--bl2-rule);
  border-radius: 8px;
  background-color: var(--bl2-inset);
  color: var(--bl2-fg);
  font-size: 13px;
  line-height: 1.55;
}

:global(.about-notices .notices-h2) {
  margin: 8px 0 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.35;
}

:global(.about-notices .notices-h2:first-child) {
  margin-top: 0;
}

:global(.about-notices .notices-h3) {
  margin: 6px 0 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.35;
}

:global(.about-notices .notices-h4) {
  margin: 4px 0 0;
  color: var(--bl2-fg-2);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
}

:global(.about-notices .notices-p) {
  margin: 0;
  color: var(--bl2-fg-2);
}

:global(.about-notices .notices-hr) {
  width: 100%;
  height: 1px;
  margin: 4px 0;
  border: 0;
  background-color: var(--bl2-rule);
}

:global(.about-notices .notices-pre) {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  color: var(--bl2-fg-2);
}

/* 回退 iframe：随包许可页固定浅色正文，带细边框圆角以在暗色主题下柔和收口 */
:global(.about-notices .notices-frame) {
  width: 100%;
  min-height: 0;
  height: min(320px, 50dvh);
  overflow: auto;
  border: 1px solid var(--bl2-rule);
  border-radius: 8px;
  background: #fff;
  color-scheme: light;
}
</style>
