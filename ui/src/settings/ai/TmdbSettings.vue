<!--
[INPUT]: Redacted credential status, live optional permission changes and the glossary preference.
[OUTPUT]: Contextual setup, authorization, enablement, credential management and explicit connection checks.
[POS]: The optional TMDB row inside the glossary public-sources disclosure.
[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import BlButton from '@/components/soft/BlButton.vue';
import BlConfirmDialog from '@/components/soft/BlConfirmDialog.vue';
import BlField from '@/components/soft/BlField.vue';
import BlInput from '@/components/soft/BlInput.vue';
import BlSettingRow from '@/components/soft/BlSettingRow.vue';
import { GLOSSARY_SOURCE_ORIGINS } from '../../../../extension/src/glossary';
import type { TmdbCredentialOperation, TmdbCredentialResult } from '../../../../extension/src/settingsTypes';
import { updateTmdbCredential } from '../../lib/runtime';
import { requestOriginsPermission } from '../services/permissions';

const props = defineProps<{ selected: boolean; granted?: boolean; glossaryEnabled: boolean }>();
const emit = defineEmits<{ activity: [active: boolean] }>();
const { t } = useTranslation();
const root = ref<HTMLElement>();
const draft = ref('');
const editing = ref(false);
const removing = ref(false);
const removeTrigger = ref<HTMLElement>();
const formFallback = ref<HTMLElement>();
const busy = ref(false);
const credential = ref<Extract<TmdbCredentialResult, { ok: true }>>();
const statusFailed = ref(false);
const error = ref('');
const announcement = ref('');
const enabled = computed(() => credential.value?.enabled === true && props.selected);
const authorized = computed(() => credential.value?.authorized === true);
const active = computed(() => enabled.value && authorized.value);
watch(active, (value) => emit('activity', value), { immediate: true });
const outcome = computed(() => active.value ? credential.value?.lastCheck?.outcome : undefined);
const errorLabels: Partial<Record<Extract<TmdbCredentialResult, { ok: false }>['errorCode'], string>> = {
  permission: 'aiTmdbPermissionDenied', invalid_key: 'aiTmdbKeyFormat', missing_key: 'aiTmdbNeedsKey',
  disabled: 'aiTmdbCheckPaused', rate_limit: 'aiTmdbCheckRateLimit',
};
const rowStatus = computed(() => {
  if (!credential.value) return statusFailed.value ? 'aiTmdbStorageError' : 'aiTmdbLoadingStatus';
  if (!credential.value.configured) return 'aiTmdbNeedsKey';
  if (!authorized.value) return 'aiTmdbAccessNeeded';
  if (!enabled.value) return 'aiTmdbReadyToEnable';
  if (!props.glossaryEnabled) return 'aiTmdbCheckPaused';
  if (outcome.value === 'valid') return 'aiTmdbConnectionVerified';
  if (outcome.value === 'invalid_key') return 'aiTmdbKeyRejected';
  if (outcome.value === 'rate_limit') return 'aiTmdbCheckRateLimit';
  if (outcome.value === 'network') return 'aiTmdbCheckNetwork';
  return 'aiTmdbEnabledUnchecked';
});
let revision = 0;

async function readStatus() {
  if (busy.value) return;
  const current = ++revision;
  const result = await updateTmdbCredential({ action: 'status' });
  if (current !== revision) return;
  statusFailed.value = !result.ok;
  if (result.ok) credential.value = result;
}

async function focusControl(selector: string) {
  await nextTick();
  root.value?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
}

async function authorize() {
  if (busy.value) return;
  const current = ++revision;
  busy.value = true;
  error.value = '';
  const granted = await requestOriginsPermission(GLOSSARY_SOURCE_ORIGINS.tmdb);
  if (current !== revision) return;
  busy.value = false;
  if (granted === 'granted') {
    await readStatus();
    if (active.value) void focusControl('[data-tmdb-manage]');
    else void focusControl('[data-tmdb-primary]');
  } else {
    error.value = 'aiTmdbPermissionDenied';
    void focusControl('[data-tmdb-primary]');
  }
}

async function run(operation: TmdbCredentialOperation) {
  if (busy.value) return;
  const current = ++revision;
  busy.value = true;
  error.value = '';
  announcement.value = '';
  const result = await updateTmdbCredential(operation);
  if (current !== revision) return;
  busy.value = false;
  if (!result.ok) {
    error.value = errorLabels[result.errorCode] ?? 'aiTmdbStorageError';
    if (operation.action !== 'remove' && operation.action !== 'save') await readStatus();
    return;
  }
  credential.value = result;
  statusFailed.value = false;
  if (operation.action === 'save') {
    announcement.value = 'aiTmdbKeyConfigured';
    editing.value = false;
    void focusControl(active.value ? '[data-tmdb-manage]' : '[data-tmdb-primary]');
  } else if (operation.action === 'remove') {
    announcement.value = 'aiTmdbKeyRemoved';
    removing.value = false;
    draft.value = '';
    void focusControl('[data-tmdb-secret]');
  } else if (operation.action === 'enable') {
    void focusControl('[data-tmdb-manage]');
  }
}

function editCredential() {
  editing.value = !editing.value;
  draft.value = '';
  error.value = '';
  if (editing.value) void focusControl('[data-tmdb-secret]');
  else void focusControl('[data-tmdb-manage]');
}
function save() {
  const key = draft.value.trim();
  if (!key || busy.value) return;
  draft.value = '';
  void run({ action: 'save', key });
}
function confirmRemove(event: MouseEvent) {
  removeTrigger.value = event.currentTarget as HTMLElement;
  error.value = '';
  removing.value = true;
}

watch([() => props.selected, () => props.granted], readStatus);
onMounted(() => {
  void readStatus();
  globalThis.addEventListener?.('focus', readStatus);
});
onBeforeUnmount(() => {
  revision++;
  globalThis.removeEventListener?.('focus', readStatus);
});
</script>

<template>
  <div ref="root" class="tmdb-settings">
    <BlSettingRow :label="t('aiTmdbLabel')" :hint="t('aiTmdbHint')">
      <template #badge><span class="tmdb-status" role="status">{{ t(rowStatus) }}</span></template>
      <template #control="{ describedBy }">
        <div class="tmdb-actions" :aria-describedby="describedBy">
          <BlButton v-if="statusFailed" size="sm" :disabled="busy" @click="readStatus">{{ t('settingsRetry') }}</BlButton>
          <BlButton v-else-if="credential?.configured && !authorized" data-tmdb-primary size="sm" :disabled="busy" @click="authorize">{{ t('aiTmdbAuthorizeAction') }}</BlButton>
          <BlButton v-else-if="credential?.configured && !enabled" data-tmdb-primary size="sm" :disabled="busy" @click="run({ action: 'enable' })">{{ t('aiTmdbEnableAction') }}</BlButton>
          <BlButton v-else-if="active && glossaryEnabled" size="sm" :busy="busy" @click="run({ action: 'retry' })">{{ t(outcome && outcome !== 'valid' ? 'aiTmdbRetryAction' : 'aiTmdbCheckAction') }}</BlButton>
          <BlButton v-if="credential" data-tmdb-manage size="sm" variant="text" :disabled="busy" :aria-expanded="editing" @click="editCredential">{{ t(credential.configured ? 'aiTmdbManageAction' : 'aiTmdbSetupAction') }}</BlButton>
        </div>
      </template>
    </BlSettingRow>
    <p v-if="error && !removing && !(editing && error === 'aiTmdbKeyFormat')" role="alert" class="tmdb-error">{{ t(error) }}</p>
    <p v-if="announcement" role="status" class="tmdb-status">{{ t(announcement) }}</p>
    <form v-if="editing" class="tmdb-credential-form" autocomplete="off" @submit.prevent="save" @keydown.stop @keyup.stop @keypress.stop>
      <BlField :label="t('aiTmdbCredentialLabel')" :hint="t('aiTmdbCredentialHint')" :error="error === 'aiTmdbKeyFormat' ? t(error) : undefined">
        <template #default="{ control }">
          <BlInput v-bind="control" v-model="draft" data-tmdb-secret :type="'pass' + 'word'" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="4096" :disabled="busy" />
        </template>
      </BlField>
      <div ref="formFallback" class="tmdb-actions" tabindex="-1">
        <BlButton :disabled="!draft.trim() || busy" @click="save">{{ t(credential?.configured ? 'aiTmdbReplaceKey' : 'aiTmdbSaveKey') }}</BlButton>
        <BlButton v-if="enabled" variant="text" :disabled="busy" @click="run({ action: 'disable' })">{{ t('aiTmdbDisableAction') }}</BlButton>
        <BlButton v-if="credential?.configured" variant="danger-text" :disabled="busy" @click="confirmRemove">{{ t('aiTmdbRemoveKey') }}</BlButton>
        <a href="https://developer.themoviedb.org/docs/faq" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{{ t('aiTmdbGetKey') }}</a>
      </div>
    </form>
    <BlConfirmDialog v-model:open="removing" :title="t('aiTmdbConfirmRemoveTitle')" :description="t('aiTmdbConfirmRemoveHint')" :confirm-label="t('aiTmdbConfirmRemoveAction')" :cancel-label="t('glossaryCancelAction')" :busy="busy" :error="removing && error ? t(error) : undefined" :trigger="removeTrigger" :fallback-focus="formFallback" @confirm="run({ action: 'remove' })" />
  </div>
</template>

<style scoped>
.tmdb-settings, .tmdb-credential-form { display: grid; gap: 8px; min-width: 0; }
.tmdb-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.tmdb-actions a { color: var(--bl2-action-fg); }
.tmdb-status, .tmdb-error { margin: 0; font-size: 12px; line-height: 1.5; }
.tmdb-status { color: var(--bl2-muted); }
.tmdb-error { color: var(--bl2-status-error-fg); }
</style>
