<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { liveScenes, parseLiveScene } from "./translationLiveFixture";

const query = new URLSearchParams(location.search);
const language = query.get("language") === "en" ? "en" : "zh_CN";
const scene = ref(parseLiveScene(query.get("state")));
const initialScene = scene.value;
const theme = ref(query.get("theme") === "dark" ? "dark" : "light");
const width = ref(query.get("width") === "405" ? "405" : "720");
const motion = ref(query.get("motion") === "reduce" ? "reduce" : "system");
const frame = ref<HTMLIFrameElement>();
const frameSrc = computed(() => `/surface-frame.html?${new URLSearchParams({
  surface: "translation-live", language, theme: theme.value, width: width.value, motion: motion.value, state: initialScene,
})}`);
const labels = {
  streaming: ["两批流式翻译", "Two streaming requests"],
  waiting: ["等待首句", "Waiting for first line"],
  repairing: ["漏句补译", "Repairing missing lines"],
  cached: ["缓存复用", "Cache reuse"],
  idle: ["预译充足", "Buffer ready"],
} as const;
const text = (zh: string, en: string) => language === "en" ? en : zh;

function send(action: "select" | "next" | "cache" | "repair") {
  frame.value?.contentWindow?.postMessage({ type: "BILAYER_PREVIEW_TRANSLATION", action, scene: scene.value }, location.origin);
}

watch([scene, theme, width, motion], () => {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries({ state: scene.value, theme: theme.value, width: width.value, motion: motion.value })) {
    url.searchParams.set(key, value);
  }
  history.replaceState(null, "", url);
});
document.documentElement.lang = language.replace("_", "-");
</script>

<template>
  <main>
    <header class="toolbar" :data-bl2-theme="theme" data-bl2-root data-bl2-surface="page">
      <div class="control"><label for="live-preview-state">{{ text("场景", "State") }}</label>
        <select id="live-preview-state" v-model="scene" @change="send('select')">
          <option v-for="choice in liveScenes" :key="choice" :value="choice">{{ text(labels[choice][0], labels[choice][1]) }}</option>
        </select>
      </div>
      <div class="control"><label for="live-preview-theme">{{ text("主题", "Theme") }}</label>
        <select id="live-preview-theme" v-model="theme">
          <option value="light">{{ text("浅色", "Light") }}</option>
          <option value="dark">{{ text("深色", "Dark") }}</option>
        </select>
      </div>
      <div class="control"><label for="live-preview-width">{{ text("宽度", "Width") }}</label>
        <select id="live-preview-width" v-model="width">
          <option value="720">{{ text("设置页 · 720px", "Settings · 720px") }}</option>
          <option value="405">{{ text("抽屉 · 405px", "Drawer · 405px") }}</option>
        </select>
      </div>
      <div class="control"><label for="live-preview-motion">{{ text("动态效果", "Motion") }}</label>
        <select id="live-preview-motion" v-model="motion">
          <option value="system">{{ text("跟随系统", "System") }}</option>
          <option value="reduce">{{ text("减弱动态", "Reduced") }}</option>
        </select>
      </div>
      <button type="button" @click="send('next')">{{ text("推进下一句", "Next cue") }}</button>
      <button type="button" @click="send('cache')">{{ text("演示缓存复用", "Simulate cache reuse") }}</button>
      <button type="button" @click="send('repair')">{{ text("演示漏句补译", "Simulate repair") }}</button>
    </header>
    <iframe ref="frame" :src="frameSrc" :title="text('翻译实况卡片', 'Translation live card')" @load="send('select')" />
  </main>
</template>

<style scoped>
main { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100dvh; overflow: hidden; }
.toolbar {
  display: flex; flex-wrap: wrap; align-items: end; justify-content: center; gap: 10px;
  padding: 12px 16px; background: var(--bl2-surface); color: var(--bl2-fg);
  border-bottom: 1px solid var(--bl2-rule); font: 500 13px var(--bl2-font-sans);
}
.control { display: grid; gap: 4px; }
select, button {
  min-height: 34px; padding: 0 9px; border: 1px solid var(--bl2-rule-2);
  border-radius: 8px; color: inherit; background: var(--bl2-raised);
}
iframe { display: block; width: 100%; height: 100%; min-height: 0; border: 0; }
@media (max-width: 520px) {
  .toolbar {
    flex-wrap: nowrap;
    justify-content: flex-start;
    overflow-x: auto;
    padding: 8px 10px;
    gap: 8px;
  }
  .control { flex: 0 0 auto; }
  button { flex: 0 0 auto; white-space: nowrap; }
}
</style>
