<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlInput from "@/components/soft/BlInput.vue";
import { useTranslation } from "i18next-vue";
import {
  buildTree, defaultExpanded, expandToDepth, findMatches, revealPaths, TREE_KEYS, treeKeyNav, visibleRows,
  type TreeKey, type TreeNode,
} from "./jsonTree";

const props = defineProps<{ value: unknown }>();
const { t } = useTranslation();

const root = computed(() => buildTree(props.value));
const expanded = ref<Set<string>>(defaultExpanded(root.value));
const focusPath = ref("$");
const query = ref("");
const matchIndex = ref(0);
const longOpen = ref<Set<string>>(new Set());
const container = ref<HTMLElement | null>(null);

watch(root, (next) => {
  expanded.value = defaultExpanded(next);
  focusPath.value = "$";
  matchIndex.value = 0;
  longOpen.value = new Set();
});

const rows = computed(() => visibleRows(root.value, expanded.value));
/* roving tabindex：焦点行被折叠掉时退回根行，保证树始终可 Tab 进入 */
const tabPath = computed(() => (rows.value.some((row) => row.path === focusPath.value) ? focusPath.value : "$"));
const matches = computed(() => findMatches(root.value, query.value));
const matchPaths = computed(() => new Set(matches.value.map((node) => node.path)));
const currentMatch = computed<TreeNode | null>(() => matches.value[matchIndex.value] ?? null);

const SHORT_LIMIT = 160;
const isLong = (node: TreeNode): boolean => typeof node.value === "string" && node.value.length > SHORT_LIMIT;
const scalarText = (node: TreeNode): string => JSON.stringify(node.value);

function rowEl(path: string): HTMLElement | null {
  return container.value?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`) ?? null;
}
async function focusRow(path: string): Promise<void> {
  focusPath.value = path;
  await nextTick();
  const el = rowEl(path);
  el?.focus();
  el?.scrollIntoView({ block: "nearest" });
}

function onKeydown(event: KeyboardEvent): void {
  if (!TREE_KEYS.includes(event.key)) return;
  event.preventDefault();
  const result = treeKeyNav(root.value, expanded.value, focusPath.value, event.key as TreeKey);
  expanded.value = result.expanded;
  void focusRow(result.focusPath);
}

function toggle(node: TreeNode): void {
  if (node.kind === "scalar") return;
  const next = new Set(expanded.value);
  if (next.has(node.path)) next.delete(node.path); else next.add(node.path);
  expanded.value = next;
  focusPath.value = node.path;
}

function branchMark(node: TreeNode): string {
  if (node.kind === "scalar") return "";
  return expanded.value.has(node.path) ? "▾" : "▸";
}
function longLabel(path: string): string {
  return longOpen.value.has(path)
    ? t("diagnosticsCollapseValue", { defaultValue: "收起" })
    : t("diagnosticsExpandValue", { defaultValue: "展开" });
}
function toggleLong(path: string): void {
  const next = new Set(longOpen.value);
  if (next.has(path)) next.delete(path); else next.add(path);
  longOpen.value = next;
}

/* ===== 搜索：输入即定位第一个匹配；Enter / 上下按钮循环 ===== */
function reveal(): void {
  const match = currentMatch.value;
  if (!match) return;
  expanded.value = revealPaths(expanded.value, match);
  void nextTick(() => {
    const el = rowEl(match.path);
    el?.scrollIntoView({ block: "nearest" });
  });
}
watch(query, () => { matchIndex.value = 0; reveal(); });

function moveMatch(step: number): void {
  const total = matches.value.length;
  if (!total) return;
  matchIndex.value = (matchIndex.value + step + total) % total;
  reveal();
}

function setDepth(limit: number): void {
  expanded.value = expandToDepth(root.value, limit);
  if (currentMatch.value) reveal();
}
</script>

<template>
  <div>
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <BlInput
        :model-value="query"
        type="search"
        class="min-w-40 flex-1"
        @update:model-value="(value) => (query = String(value))"
        :placeholder="t('diagnosticsSearchJson', { defaultValue: '搜索键、值或路径' })"
        :aria-label="t('diagnosticsSearchJson', { defaultValue: '搜索键、值或路径' })"
        @keydown.enter.prevent="moveMatch($event.shiftKey ? -1 : 1)"
      />
      <span v-if="query" class="data-hint" role="status" aria-live="polite" aria-atomic="true">
        {{ matches.length ? matchIndex + 1 : 0 }} / {{ matches.length }}
      </span>
      <BlButton v-if="query" variant="secondary" :disabled="matches.length === 0" :aria-label="t('diagnosticsPreviousMatch', { defaultValue: 'Previous match' })" @click="moveMatch(-1)">
        {{ t("diagnosticsPreviousMatch", { defaultValue: "Previous match" }) }}
      </BlButton>
      <BlButton v-if="query" variant="secondary" :disabled="matches.length === 0" :aria-label="t('diagnosticsNextMatch', { defaultValue: 'Next match' })" @click="moveMatch(1)">
        {{ t("diagnosticsNextMatch", { defaultValue: "Next match" }) }}
      </BlButton>
      <BlButton @click="setDepth(Infinity)">{{ t("diagnosticsExpand", { defaultValue: "全部展开" }) }}</BlButton>
      <BlButton @click="setDepth(0)">{{ t("diagnosticsCollapse", { defaultValue: "全部折叠" }) }}</BlButton>
    </div>
    <div ref="container" role="tree" class="font-bl2-mono text-sm" :aria-label="t('diagnosticsTree')" @keydown="onKeydown">
      <div
        v-for="node in rows"
        :key="node.path"
        role="treeitem"
        :data-path="node.path"
        :aria-level="node.depth + 1"
        :aria-expanded="node.kind === 'scalar' ? undefined : expanded.has(node.path)"
        :tabindex="tabPath === node.path ? 0 : -1"
        class="focus-visible:outline-bl2-focus hover:bg-bl2-raised flex min-h-6 items-baseline gap-1.5 px-1 py-0.5
          focus-visible:outline-1 focus-visible:-outline-offset-1"
        :class="[
          matchPaths.has(node.path) && 'bg-bl2-warning/15',
          currentMatch?.path === node.path && 'outline-bl2-warning outline-1 -outline-offset-1',
        ]"
        :style="{ paddingLeft: `${node.depth * 14 + 4}px` }"
        @click="focusPath = node.path; toggle(node)"
        @focus="focusPath = node.path"
      >
        <span class="text-bl2-muted w-3 shrink-0 text-center" aria-hidden="true">{{ branchMark(node) }}</span>
        <span class="text-bl2-action-fg shrink-0">{{ node.label }}:</span>
        <span v-if="node.kind === 'array'" class="text-bl2-muted">[{{ node.children.length }}]</span>
        <span v-else-if="node.kind === 'object'" class="text-bl2-muted">{ {{ node.children.length }} }</span>
        <template v-else>
          <span
            class="text-bl2-fg break-words"
            :class="isLong(node) && !longOpen.has(node.path) && 'line-clamp-3'"
          >{{ scalarText(node) }}</span>
          <BlButton
            v-if="isLong(node)"
            variant="text"
            :aria-expanded="longOpen.has(node.path)"
            @click.stop="toggleLong(node.path)"
          >{{ longLabel(node.path) }}</BlButton>
        </template>
      </div>
    </div>
  </div>
</template>
