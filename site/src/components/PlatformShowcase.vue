<script setup lang="ts">
import { computed, ref } from "vue";
import { Check } from "@lucide/vue";
import type { PlatformId, SiteCopy } from "../content/copy";

const props = defineProps<{ copy: SiteCopy["platforms"] }>();

const active = ref<PlatformId>("netflix");
const ids: PlatformId[] = ["netflix", "youtube", "bilibili"];
const current = computed(() => props.copy.items[active.value]);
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
          <div class="segmented" role="tablist" :aria-label="copy.heading">
            <button
              v-for="id in ids"
              :key="id"
              type="button"
              class="segmented-item"
              role="tab"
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
