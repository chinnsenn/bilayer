<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Pause, Play } from "@lucide/vue";
import type { DemoId, SiteCopy } from "../content/copy";

const props = defineProps<{ copy: SiteCopy["demos"] }>();

const ids: DemoId[] = ["playerMenu", "appearance", "glossary", "liveStatus"];
const DEMO_ASSETS: Record<DemoId, { webp: string; png: string }> = {
  playerMenu: {
    webp: "./demos/demo-player-menu.webp",
    png: "./demos/demo-player-menu.png",
  },
  appearance: {
    webp: "./demos/demo-appearance-drawer.webp",
    png: "./demos/demo-appearance-drawer.png",
  },
  glossary: {
    webp: "./demos/demo-glossary.webp",
    png: "./demos/demo-glossary.png",
  },
  liveStatus: {
    webp: "./demos/demo-live-translation.webp",
    png: "./demos/demo-live-translation.png",
  },
};

const active = ref<DemoId>("playerMenu");
const playing = ref(true);
const mediaQuery = ref<MediaQueryList | null>(null);

const current = computed(() => props.copy.items[active.value]);
const asset = computed(() => DEMO_ASSETS[active.value]);

function selectTab(id: DemoId) {
  active.value = id;
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  let next = index;
  if (event.key === "ArrowRight") next = (index + 1) % ids.length;
  else if (event.key === "ArrowLeft") next = (index - 1 + ids.length) % ids.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = ids.length - 1;
  else return;
  event.preventDefault();
  const nextId = ids[next]!;
  selectTab(nextId);
  const el = document.getElementById(`demo-tab-${nextId}`);
  el?.focus();
}

function handleMotionChange(event: MediaQueryListEvent) {
  if (event.matches) playing.value = false;
}

onMounted(() => {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mediaQuery.value = mq;
  if (mq.matches) playing.value = false;
  mq.addEventListener("change", handleMotionChange);
});

onBeforeUnmount(() => {
  mediaQuery.value?.removeEventListener("change", handleMotionChange);
});
</script>

<template>
  <section id="demos" class="site-section">
    <div class="site-shell">
      <div class="demos-head">
        <header class="panel-group-head">
          <span class="panel-kicker">{{ copy.kicker }}</span>
          <h2 class="panel-heading">{{ copy.heading }}</h2>
          <p class="panel-lead">{{ copy.lead }}</p>
        </header>

        <button
          type="button"
          class="keycap-btn keycap-btn-lg"
          :aria-pressed="playing"
          :aria-label="playing ? copy.pauseLabel : copy.playLabel"
          @click="playing = !playing"
        >
          <Pause v-if="playing" :size="14" :stroke-width="2.2" aria-hidden="true" />
          <Play v-else :size="14" :stroke-width="2.2" class="play-icon-optical" aria-hidden="true" />
          <span>{{ playing ? copy.pauseLabel : copy.playLabel }}</span>
        </button>
      </div>

      <div class="panel-card">
        <div class="demos-card-top">
          <div class="panel-well demo-rail-well" role="tablist" :aria-label="copy.heading">
            <button
              v-for="(id, index) in ids"
              :id="`demo-tab-${id}`"
              :key="id"
              type="button"
              role="tab"
              class="demo-tab"
              :aria-selected="active === id"
              :aria-controls="`demo-panel-${id}`"
              :tabindex="active === id ? 0 : -1"
              @click="selectTab(id)"
              @keydown="handleTabKeydown($event, index)"
            >
              <span class="demo-tab-label">{{ copy.items[id].label }}</span>
              <span class="demo-tab-sub">{{ copy.items[id].tag }}</span>
            </button>
          </div>
        </div>

        <div
          :id="`demo-panel-${active}`"
          role="tabpanel"
          :aria-labelledby="`demo-tab-${active}`"
          class="demo-stage-grid"
        >
          <figure class="panel-video-surface demo-bezel">
            <div class="demo-viewport">
              <img
                :src="asset.png"
                :alt="playing ? '' : current.alt"
                :aria-hidden="playing ? 'true' : undefined"
                width="960"
                height="540"
                decoding="async"
                class="demo-media"
              />
              <img
                v-if="playing"
                :src="asset.webp"
                :alt="current.alt"
                width="960"
                height="540"
                decoding="async"
                class="demo-media demo-media-overlay"
              />
            </div>
            <figcaption class="demo-caption">
              <span class="panel-dot" :class="playing ? 'is-pulse' : 'is-paused'" aria-hidden="true" />
              <span>{{ playing ? copy.playingBadge : copy.pausedBadge }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ copy.recordedNote }}</span>
            </figcaption>
          </figure>

          <div class="demo-detail">
            <h3>{{ current.title }}</h3>
            <p class="demo-detail-copy">{{ current.detail }}</p>
            <ul class="demo-highlights">
              <li v-for="point in current.points" :key="point">{{ point }}</li>
            </ul>
            <div class="demo-tags">
              <span v-for="chip in current.chips" :key="chip" class="panel-tag">{{ chip }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
