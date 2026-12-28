<script setup lang="ts">
// [INPUT]: 字幕偏好、站点注册表和宿主授权状态。
// [OUTPUT]: 提供字幕设置和可选站点授权入口。
// [POS]: 设置页字幕分组。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useTranslation } from "i18next-vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlCard from "@/components/soft/BlCard.vue";
import BlSegmented from "@/components/soft/BlSegmented.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSettingRow from "@/components/soft/BlSettingRow.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlTag from "@/components/soft/BlTag.vue";
import GroupHeader from "../GroupHeader.vue";
import { AI_GROUP } from "../groups";
import type { TargetLanguage } from "../../../../extension/src/settingsTypes";
import { listSites } from "../../../../extension/src/siteRegistry";
import { useSettingsContext } from "../context";
import { languageLabelKey, targetLanguages } from "../ai/languages";
import {
  readFirstSubtitleStatus,
  readSiteAccess,
  reloadFirstSubtitle,
  requestSiteAccess,
  revokeSiteAccess,
  watchSiteAccess,
  syncSiteAccess,
  type FirstSubtitleOrigin,
  type PlaybackFirstSubtitleSnapshot,
  type SiteAccessResult,
} from "../settingsBridge";
import { previewLine } from "./subtitlePreview";
const { t } = useTranslation();
const { store, selectGroup } = useSettingsContext();

const settings = computed(() => store.settings.value);
const loaded = computed(() => settings.value !== null);

/* 逐项取值：模板槽位里不依赖 v-if 的类型收窄，缺省值即共享默认 */
const enabled = computed(() => settings.value?.enabled ?? true);
const myLanguage = computed(() => settings.value?.myLanguage ?? "en");
const myLanguageLabel = computed(() => t(languageLabelKey(myLanguage.value) ?? myLanguage.value, { defaultValue: myLanguage.value }));
const aiTargetLanguage = computed(() => settings.value?.aiTargetLanguage ?? "inherit");
const aiTargetOverridden = computed(() => aiTargetLanguage.value !== "inherit");
const aiTargetLabel = computed(() => {
  const code = aiTargetLanguage.value === "inherit" ? myLanguage.value : aiTargetLanguage.value;
  return t(languageLabelKey(code) ?? code, { defaultValue: code });
});
const secondDefault = computed(() => settings.value?.secondSubtitle.kind ?? "auto");
const firstOnTop = computed(() => settings.value?.firstSubtitleOnTop ?? true);
const translationOnly = computed(() => settings.value?.translationOnly ?? false);
const japaneseRuby = computed(() => settings.value?.aiJapaneseRuby ?? false);
const siteEnabled = (id: string): boolean => settings.value?.sites[id] !== false;
const languages = computed(() => targetLanguages().map((value) => ({
  value,
  label: t(languageLabelKey(value) ?? value, { defaultValue: value }),
})));
const secondOptions = computed(() => [
  { value: "auto", label: t("subtitlesSecondAuto", { defaultValue: "Auto" }) },
  { value: "native", label: t("subtitlesSecondNative", { defaultValue: "Native only" }) },
  { value: "ai", label: t("subtitlesSecondAi", { defaultValue: "AI translation" }) },
  { value: "off", label: t("subtitlesSecondOff", { defaultValue: "Off" }) },
]);
const orderOptions = computed(() => [
  { value: "top", label: t("subtitlesOrderTop") },
  { value: "bottom", label: t("subtitlesOrderBottom") },
]);

/* ---- 字幕画板：第一行始终使用不同于“我的语言”的外语原句，日语行随标注开关呈现真实 ruby ---- */
const previewLines = computed(() => {
  const first = { role: "upper" as const, ...previewLine("first", myLanguage.value, japaneseRuby.value) };
  if (secondDefault.value === "off") return translationOnly.value ? [] : [first];
  const second = { role: "lower" as const, ...previewLine("second", myLanguage.value, japaneseRuby.value) };
  if (translationOnly.value) return [second];
  return firstOnTop.value ? [first, second] : [second, first];
});

/* ---- 真实站点许可：逐站状态机，读取中 / 未知 / 已授权 / 未授权 / 读取失败 ---- */
type SiteStatus = "loading" | "unknown" | "allowed" | "denied" | "read-failure";

const sites = listSites({ registration: "static" }).map((site) => ({ id: site.id, label: site.name }));
const optionalSites = listSites({ registration: "optional" }).map((site) => ({
  id: site.id, label: site.name, hosts: site.matches.map((match) => new URL(match).hostname).join(", "),
}));
const allSites = [...sites, ...optionalSites];
const registrations = ref<Record<string, string>>({});
const pending = ref<string | null>(null);
let revision = 0;
const initialSiteStatus = (): Record<string, SiteStatus> =>
  Object.fromEntries(allSites.map((site) => [site.id, "loading" as SiteStatus]));

const SITE_STATUS: Record<SiteStatus, { key: string; variant: "success" | "warning" | "error" }> = {
  allowed: { key: "subtitlesSiteAllowed", variant: "success" },
  denied: { key: "subtitlesSiteDenied", variant: "warning" },
  unknown: { key: "subtitlesSiteUnknown", variant: "warning" },
  loading: { key: "subtitlesSiteLoading", variant: "warning" },
  "read-failure": { key: "subtitlesSiteReadFailure", variant: "error" },
};

const status = ref<Record<string, SiteStatus>>(initialSiteStatus());
const statusOf = (id: string): SiteStatus => status.value[id] ?? "unknown";
const granted = (id: string): boolean => statusOf(id) === "allowed";

/* 后台回包缺某站条目时是“未知”，读取整体失败时是“读取失败”，都不写成已授权 */
function statusFrom(result: SiteAccessResult): Record<string, SiteStatus> {
  const next: Record<string, SiteStatus> = {};
  for (const site of allSites) {
    const entry = result.ok ? result.sites[site.id] : undefined;
    registrations.value[site.id] = entry?.registration ?? "unknown";
    next[site.id] = !result.ok ? "read-failure" : !entry ? "unknown" : entry.granted ? "allowed" : "denied";
  }
  return next;
}

async function readAccess(sync = false): Promise<void> {
  const token = ++revision;
  const result = await (sync ? syncSiteAccess() : readSiteAccess());
  if (token === revision) status.value = statusFrom(result);
}

async function allow(id: string, optional = false): Promise<void> {
  if (pending.value) return;
  pending.value = id;
  revision++;
  status.value = { ...status.value, [id]: "loading" };
  try {
    const outcome = await requestSiteAccess(id);
    if (outcome !== "granted") {
      status.value = { ...status.value, [id]: "denied" };
      return;
    }
    if (optional) await setSite(id, true);
    await readAccess(true);
  } finally {
    pending.value = null;
  }
}

async function revoke(id: string): Promise<void> {
  if (pending.value) return;
  pending.value = id;
  revision++;
  try {
    await revokeSiteAccess(id);
    await setSite(id, false);
    await readAccess(true);
  } finally {
    pending.value = null;
  }
}

const stopWatching = watchSiteAccess(() => {
  if (!pending.value) void readAccess();
});
onUnmounted(stopWatching);

const firstSubtitle = ref<PlaybackFirstSubtitleSnapshot | null>(null);

async function readFirstSubtitle(): Promise<void> {
  try {
    firstSubtitle.value = await readFirstSubtitleStatus();
  } catch {
    firstSubtitle.value = null;
  }
}

async function rereadFirstSubtitle(): Promise<void> {
  const current = firstSubtitle.value;
  if (!current) return;
  firstSubtitle.value = { ...current, status: { state: "reading" } };
  try {
    firstSubtitle.value = await reloadFirstSubtitle(current.tabId, current.siteId);
  } catch {
    firstSubtitle.value = { ...current, status: { state: "failed" } };
  }
}

function firstSubtitleOriginLabel(source: FirstSubtitleOrigin): string {
  if (source === "asr") return t("playerMenuTrackAsr");
  if (source === "machine") return t("playerMenuTrackMachine");
  return t("playerMenuTrackHuman");
}

onMounted(() => {
  void readAccess();
  void readFirstSubtitle();
});
function setLanguage(value: string): void {
  void store.apply({ myLanguage: value as TargetLanguage });
}

function setSecondSubtitle(value: string): void {
  switch (value) {
    case "auto":
    case "native":
    case "ai":
    case "off":
      void store.apply({ secondSubtitle: { kind: value } });
  }
}

/* 原型的站点开关名称是「站点: 开启 / 关闭」，状态同时由 aria-checked 承担 */
function siteSwitchLabel(site: { id: string; label: string }): string {
  const state = siteEnabled(site.id)
    ? t("subtitlesSiteSwitchOn")
    : t("subtitlesSiteSwitchOff");
  return `${site.label}: ${state}`;
}

function setSite(id: string, value: boolean) {
  // 站点是整组字段：按执行时最新的 sites 合并，排队期间不提交旧快照。
  return store.apply((latest) => ({ sites: { ...latest.sites, [id]: value } }));
}
</script>

<template>
  <section v-if="loaded" class="group" aria-labelledby="group-subtitles-title">
    <GroupHeader
      id="group-subtitles-title"
      :title="t('groupSubtitlesTitle')"
      :lead="t('subtitlesPageLead')"
    />

    <section class="section" aria-labelledby="subtitles-display-title">
      <h2 id="subtitles-display-title" class="section-label">{{ t('subtitlesDisplayTitle') }}</h2>
      <BlCard>
        <BlSettingRow
          :label="t('subtitlesEnabled')"
          :hint="t('subtitlesEnabledHint')"
        >
          <template #control="{ describedBy }">
            <BlSwitch
              :model-value="enabled"
              :aria-label="t('subtitlesEnabled')"
              :aria-describedby="describedBy"
              @update:model-value="(value: boolean) => store.apply({ enabled: value })"
            />
          </template>
        </BlSettingRow>
        <BlSettingRow
          data-guide="my-language"
          :label="t('subtitlesMyLanguage')"
          :hint="t('subtitlesMyLanguageHint')"
        >
          <template #control="{ describedBy }">
            <BlSelect
              :model-value="myLanguage"
              :aria-label="t('subtitlesMyLanguage')"
              :aria-describedby="describedBy"
              :options="languages"
              @update:model-value="setLanguage"
            />
          </template>
        </BlSettingRow>
        <div class="lang-flow">
          <div class="lang-node">
            <span class="lang-node-label">{{ t('subtitlesMyLanguage') }}</span>
            <strong class="lang-node-value">{{ myLanguageLabel }}</strong>
          </div>
          <span class="lang-flow-arrow" aria-hidden="true">→</span>
          <div class="lang-node">
            <span class="lang-node-label">{{ t('aiTargetLanguage') }}</span>
            <div class="lang-node-row">
              <strong class="lang-node-value">{{ t(aiTargetOverridden ? 'aiTargetLanguageChip' : 'aiTargetLanguageInheritOption', { p1: aiTargetLabel }) }}</strong>
              <BlButton variant="text" size="sm" class="ai-link" data-guide="ai-link" @click="selectGroup('ai')">
                {{ t(AI_GROUP.titleKey) }}<span aria-hidden="true"> →</span>
              </BlButton>
            </div>
          </div>
        </div>
      </BlCard>
    </section>

    <section class="section" aria-labelledby="subtitles-second-title">
      <h2 id="subtitles-second-title" class="section-label">{{ t('subtitlesSecondTitle') }}</h2>
      <BlCard>
        <BlSettingRow
          data-guide="second-subtitle"
          :label="t('subtitlesSecondDefault')"
          :hint="t('subtitlesSecondDefaultHint', { defaultValue: 'Auto and Native only match subtitles to My language. Pick a specific track in the player for the current video.' })"
        >
          <template #control="{ describedBy }">
            <BlSegmented
              class="segments-natural"
              :model-value="secondDefault"
              :aria-label="t('subtitlesSecondDefault')"
              :aria-describedby="describedBy"
              :options="secondOptions"
              @update:model-value="setSecondSubtitle"
            />
          </template>
        </BlSettingRow>
        <BlSettingRow
          :class="{ 'is-row-disabled': secondDefault === 'off' }"
          :label="t('subtitlesOrder')"
        >
          <template #control>
            <BlSegmented
              class="segments-natural"
              :model-value="firstOnTop ? 'top' : 'bottom'"
              :aria-label="t('subtitlesOrder')"
              :options="orderOptions"
              :disabled="secondDefault === 'off'"
              @update:model-value="(value: string) => store.apply({ firstSubtitleOnTop: value === 'top' })"
            />
          </template>
        </BlSettingRow>
        <BlSettingRow
          :label="t('subtitlesTranslationOnly')"
          :hint="t('subtitlesTranslationOnlyHint')"
        >
          <template #control="{ describedBy }">
            <BlSwitch
              :model-value="translationOnly"
              :aria-label="t('subtitlesTranslationOnly')"
              :aria-describedby="describedBy"
              @update:model-value="(value: boolean) => store.apply({ translationOnly: value })"
            />
          </template>
        </BlSettingRow>
        <BlSettingRow
          :label="t('subtitlesRubyRow')"
          :hint="t('subtitlesJapaneseRubyHint')"
        >
          <template #control="{ describedBy }">
            <BlSwitch
              :model-value="japaneseRuby"
              :aria-label="t('subtitlesRubyRow')"
              :aria-describedby="describedBy"
              @update:model-value="(value: boolean) => store.apply({ aiJapaneseRuby: value })"
            />
          </template>
        </BlSettingRow>
        <p v-if="secondDefault === 'off' && translationOnly" class="off-conflict-banner" role="status">
          {{ t('subtitlesOffTranslationOnlyHint', { defaultValue: 'The second subtitle is off while only translation is enabled, so the preview is blank. Turn off “only show translation” or choose another second subtitle mode.' }) }}
        </p>
      </BlCard>
    </section>

    <section class="section" aria-labelledby="subtitles-preview-title">
      <h2 id="subtitles-preview-title" class="section-label">{{ t('subtitlesPreview') }}</h2>
      <div class="preview-box">
        <p
          v-for="line in previewLines"
          :key="line.role"
          :class="line.role === 'upper' ? 'bl2-subtitle-upper' : 'bl2-subtitle-lower'"
          :lang="line.lang"
        ><template v-for="(segment, index) in line.segments" :key="index"><ruby v-if="segment.kind === 'ruby'">{{ segment.base }}<rt>{{ segment.reading }}</rt></ruby><template v-else>{{ segment.text }}</template></template></p>
        <p v-if="previewLines.length === 0" class="preview-empty">
          {{ t("subtitlesPreviewEmpty") }}
        </p>
      </div>
    </section>

    <section class="section" aria-labelledby="subtitles-sites-title">
      <h2 id="subtitles-sites-title" class="section-label">{{ t('subtitlesSitesTitle') }}</h2>
      <BlCard>
        <BlSettingRow
          v-if="firstSubtitle"
          :label="t('subtitlesFirstSubtitle')"
          :hint="t('subtitlesFirstSubtitleHint')"
        >
          <template #control>
            <BlTag v-if="firstSubtitle.status.state === 'on'" variant="success">
              {{ t("subtitlesFirstSubtitleOn", { p1: firstSubtitleOriginLabel(firstSubtitle.status.source), p2: firstSubtitle.status.lang }) }}
            </BlTag>
            <BlTag v-else-if="firstSubtitle.status.state === 'off'" variant="warning">
              {{ t("subtitlesFirstSubtitleOff") }}
            </BlTag>
            <BlTag v-else-if="firstSubtitle.status.state === 'reading'" variant="neutral">
              {{ t("subtitlesFirstSubtitleReading") }}
            </BlTag>
            <BlButton v-else variant="text" size="sm" @click="rereadFirstSubtitle">
              {{ t("subtitlesFirstSubtitleFailed") }}
            </BlButton>
          </template>
        </BlSettingRow>
        <BlSettingRow v-for="site in sites" :key="site.id" :label="site.label">
          <template #badge>
            <BlTag :variant="SITE_STATUS[statusOf(site.id)].variant">
              {{ t(SITE_STATUS[statusOf(site.id)].key) }}
            </BlTag>
          </template>
          <template #control>
            <BlButton
              v-if="!granted(site.id) && statusOf(site.id) !== 'loading'"
              variant="secondary"
              size="sm"
              :disabled="!!pending"
              @click="allow(site.id)"
            >
              {{ t("subtitlesSiteAllow") }}
            </BlButton>
            <BlButton
              v-if="statusOf(site.id) === 'denied' || statusOf(site.id) === 'read-failure'"
              variant="text"
              size="sm"
              @click="readAccess()"
            >
              {{ t("subtitlesSiteReread") }}
            </BlButton>
            <BlSwitch
              :model-value="siteEnabled(site.id)"
              :aria-label="siteSwitchLabel(site)"
              @update:model-value="(value: boolean) => setSite(site.id, value)"
            />
          </template>
        </BlSettingRow>
      </BlCard>
      <p class="section-note">
        {{ t("subtitlesSiteFootnote") }}
      </p>
      <p class="section-note">
        {{ t("subtitlesTrackRule") }}
      </p>
    </section>

    <section v-if="optionalSites.length" class="section" aria-labelledby="optional-sites-title">
      <h2 id="optional-sites-title" class="section-label">{{ t("subtitlesOptionalSites") }}</h2>
      <BlCard>
        <BlSettingRow v-for="site in optionalSites" :key="site.id" :label="site.label" :hint="site.hosts">
          <template #badge>
            <BlTag v-if="granted(site.id) && registrations[site.id] === 'unavailable'" variant="error">
              {{ t("subtitlesSiteUnavailable") }}
            </BlTag>
            <BlTag v-else :variant="SITE_STATUS[statusOf(site.id)].variant">
              {{ t(SITE_STATUS[statusOf(site.id)].key) }}
            </BlTag>
          </template>
          <template #control>
            <BlButton v-if="!granted(site.id) || registrations[site.id] !== 'dynamic'"
              :disabled="!!pending || statusOf(site.id) === 'loading'" variant="secondary" size="sm"
              @click="allow(site.id, true)">
              {{ t(granted(site.id) ? "subtitlesSiteEnable" : "subtitlesSiteAllow") }}
            </BlButton>
            <BlButton v-if="granted(site.id)" :disabled="!!pending" variant="text" size="sm"
              @click="revoke(site.id)">
              {{ t("subtitlesSiteRevoke") }}
            </BlButton>
          </template>
        </BlSettingRow>
      </BlCard>
    </section>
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

.is-row-disabled :deep(.bl2-row-label) {
  color: var(--bl2-muted);
}

.section-note {
  color: var(--bl2-muted);
  font-size: var(--bl2-ref-body-sm-size);
  line-height: var(--bl2-ref-body-sm-leading);
}

/* 分段依标签自然宽度排列，避免四种默认模式换行。 */
.segments-natural :deep([data-bl2-part="segment"]) {
  flex: 0 0 auto;
}

/* DESIGN：下拉 168px，长语言名按内容继续增长 */
.section :deep([data-bl2-part="select"]) {
  min-width: 168px;
}

/* 语言流向条：内嵌首卡底部，窄容器纵排并将箭头旋转 90° */
.lang-flow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--bl2-rule);
  border-end-start-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  border-end-end-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  background-color: color-mix(in srgb, var(--bl2-inset) 36%, transparent);
  font-size: 12.5px;
}

.lang-flow-arrow {
  justify-self: center;
  color: var(--bl2-subtle);
  line-height: 1;
}

.lang-node {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--bl2-rule);
  border-radius: 8px;
  background-color: var(--bl2-secondary-control);
}

.lang-node-label {
  color: var(--bl2-subtle);
  font-size: 11px;
  line-height: 1.35;
}

.lang-node-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 6px;
  min-width: 0;
}

.lang-node-value {
  color: var(--bl2-fg);
  font-weight: 700;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.ai-link {
  margin-block: -10px;
  margin-inline-end: -6px;
}

.ai-link :deep(.bl2-button-face) {
  min-height: 24px;
  padding: 2px 6px;
}

/* 第二字幕关闭 + 只显示译文冲突色带：贯通卡片底部 */
.off-conflict-banner {
  padding: 10px 16px;
  border-top: 1px solid var(--bl2-rule);
  border-end-start-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  border-end-end-radius: calc(var(--bl2-ref-radius-lg) - 1px);
  background-color: var(--bl2-status-warning-soft);
  color: var(--bl2-status-warning-fg);
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* ---- 紧凑双语预览条：两行按设置顺序与“只显示译文”重排 ---- */
.preview-box {
  display: grid;
  gap: 3px;
  justify-items: center;
  align-content: center;
  min-height: 62px;
  padding: 14px 16px;
  border: 1px solid rgb(186 212 240 / 16%);
  border-radius: 10px;
  background: #0f1621;
  text-align: center;
}

.preview-box p {
  max-width: 100%;
  margin: 0;
  line-height: 1.35;
  text-shadow: none;
  overflow-wrap: anywhere;
}

.preview-box .bl2-subtitle-upper {
  color: #ffffff;
  font-size: 14px;
  font-weight: 700;
}

.preview-box .bl2-subtitle-lower {
  color: #ffd67c;
  font-size: 17px;
  font-weight: 700;
}

.preview-box ruby {
  ruby-position: over;
}

.preview-box rt {
  color: rgb(255 255 255 / 84%);
  font-size: 0.56em;
  font-weight: 500;
}

.preview-box .bl2-subtitle-lower rt {
  color: color-mix(in srgb, #ffd67c 84%, #ffffff);
}

.preview-empty {
  color: rgb(220 232 246 / 74%);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
}

@container (max-width: 520px) {
  .lang-flow {
    grid-template-columns: minmax(0, 1fr);
  }

  .lang-flow-arrow {
    transform: rotate(90deg);
  }
}
</style>
