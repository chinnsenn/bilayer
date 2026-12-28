<script setup lang="ts">
// [INPUT]: 依赖平台展示顺序、当前语言文案和分段指示器。
// [OUTPUT]: 提供平台切换栏、适用范围与字幕菜单预览。
// [POS]: 官网平台展示区，读取当前平台的本地化文案。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, ref } from "vue";
import { Check } from "@lucide/vue";
import { useSegmentedIndicator } from "../lib/useSegmentedIndicator";
import { PLATFORM_IDS, type PlatformId, type SiteCopy } from "../content/copy";

const props = defineProps<{ copy: SiteCopy["platforms"] }>();

const active = ref<PlatformId>(PLATFORM_IDS[0]);
const platformGroupRef = ref<HTMLElement | null>(null);
const current = computed(() => props.copy.items[active.value]);

const {
  indicatorStyle: platformIndicatorStyle,
  indicatorReady: platformIndicatorReady,
  hasIndicator: platformHasIndicator,
} = useSegmentedIndicator(platformGroupRef, [active, () => props.copy]);
</script>

<template>
  <section id="platforms" class="site-section">
    <div class="site-shell">
      <header class="panel-group-head">
        <span class="panel-kicker">{{ copy.kicker }}</span>
        <h2 class="panel-heading">{{ copy.heading }}</h2>
        <p class="panel-lead">{{ copy.lead }}</p>
      </header>

      <div class="panel-card">
        <div class="platform-card-top">
          <div
            ref="platformGroupRef"
            class="segmented"
            :class="{ 'has-indicator': platformHasIndicator, 'is-indicator-ready': platformIndicatorReady }"
            role="tablist"
            :aria-label="copy.heading"
          >
            <span class="segmented-indicator" aria-hidden="true" :style="platformIndicatorStyle" />
            <button
              v-for="id in PLATFORM_IDS"
              :key="id"
              type="button"
              class="segmented-item"
              role="tab"
              :data-label="copy.items[id].label"
              :aria-selected="active === id"
              @click="active = id"
            >
              {{ copy.items[id].label }}
            </button>
          </div>
          <span class="panel-tag" data-variant="mono">{{ current.footerNote }}</span>
        </div>

        <div class="platform-split">
          <div class="platform-copy">
            <h3>{{ current.title }}</h3>
            <p>{{ current.summary }}</p>
            <ul class="platform-points">
              <li v-for="point in current.points" :key="point">{{ point }}</li>
            </ul>
          </div>

          <div class="panel-video-surface platform-preview" role="region" :aria-label="`${current.label} menu preview`">
            <div class="mock-columns">
              <div>
                <div class="mock-col-title">{{ current.panelTitleLeft }}</div>
                <div
                  v-for="(row, index) in current.leftRows"
                  :key="row"
                  class="mock-row"
                  :class="{ 'is-active': index === 0 }"
                >
                  <span>{{ row }}</span>
                  <Check v-if="index === 0" :size="14" :stroke-width="2.4" aria-hidden="true" />
                </div>
              </div>
              <div>
                <div class="mock-col-title">{{ current.panelTitleRight }}</div>
                <div
                  v-for="(row, index) in current.rightRows"
                  :key="row"
                  class="mock-row"
                  :class="{ 'is-active': index === current.activeRight }"
                >
                  <span>{{ row }}</span>
                  <Check v-if="index === current.activeRight" :size="14" :stroke-width="2.4" aria-hidden="true" />
                </div>
              </div>
            </div>
            <div class="mock-footer">{{ current.footerNote }}</div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
