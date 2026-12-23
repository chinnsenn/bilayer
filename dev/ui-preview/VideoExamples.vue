<script setup lang="ts">
import { computed, ref } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import { RadioGroupRoot } from 'reka-ui';
import BlThemeRoot from '@/components/soft/BlThemeRoot.vue';
import BlCoachMark from '@/components/soft/BlCoachMark.vue';
import BlMenuRow from '@/components/soft/BlMenuRow.vue';
import BlPill from '@/components/soft/BlPill.vue';
import BlPrompt from '@/components/soft/BlPrompt.vue';
import BlSkeleton from '@/components/soft/BlSkeleton.vue';
import BlSubtitleSample from '@/components/soft/BlSubtitleSample.vue';
import BlVideoPanel from '@/components/soft/BlVideoPanel.vue';
import BlSwitch from '@/components/soft/BlSwitch.vue';
import BlStepper from '@/components/soft/BlStepper.vue';
import BlButton from '@/components/soft/BlButton.vue';
import { videoWords, type Language } from './fixtures';
const props = defineProps<{ language: Language; long: boolean }>();
const copy = computed(() => videoWords[props.language]);
const selected = ref('ai');
const first = ref('ja');
const only = ref(false);
const timing = ref(0);
const event = ref('');
const closed = ref<string[]>([]);
const coachClosed = ref<number[]>([]);
const menu = ref('main');
const narrow = useMediaQuery('(max-width: 639px)');
const compact = computed(() => short.value || narrow.value);
const background = ref('dark');
const short = ref(false);
const disabled = ref(false);
function act(value: string) { event.value = value; }
function dismiss(value: string) { closed.value.push(value); act(value); }
function advance(index: number) { coachClosed.value.push(index); act(`K${index + 1}:next`); }
</script>
<template>
  <section class="video-examples" data-testid="video-examples" :aria-label="copy.title">
    <h2>{{ copy.title }}</h2>
    <div class="video-demo-controls"><label>Background <select v-model="background" data-testid="video-background"><option>dark</option><option>bright</option></select></label><label>Short <input v-model="short" type="checkbox" data-testid="video-short" /></label><label>Disabled <input v-model="disabled" type="checkbox" data-testid="video-disabled" /></label></div>
    <BlButton data-testid="video-reset-prompts" @click="closed = []">{{ copy.restore }}</BlButton>
    <output data-testid="video-event">{{ event }}</output>
    <div class="video-example-grid" :data-background="background" :data-short="short">
      <BlThemeRoot v-for="scene in ['C3','C4','C5','C6','H1']" :key="scene" surface="video" :lang="language" class="video-scene" :data-scene="scene">
        <span class="scene-label">{{ scene }}</span>
        <BlPrompt v-if="scene === 'C3' && !closed.includes(scene)" :title="copy.missing" :message="long ? copy.connectHint + ' ' + copy.long : copy.connectHint" :primary-label="copy.connect" :dismiss-label="copy.notNow" :disabled="disabled" @primary="act('C3:connect')" @dismiss="dismiss(scene)" />
        <BlPrompt v-if="scene === 'C4' && !closed.includes(scene)" :title="copy.missingTrack" :primary-label="copy.ok" :secondary-label="copy.useAI" :dismiss-label="copy.hide" :disabled="disabled" @primary="act('C4:ok')" @secondary="act('C4:ai')" @dismiss="dismiss(scene)" />
        <BlPill v-if="scene === 'C5'" :text="long ? copy.error + ' ' + copy.long : copy.error" state="error" :action-label="copy.retry" :disabled="disabled" @action="act('C5:retry')" />
        <BlPill v-if="scene === 'C6'" :text="copy.collapsed" :action-label="copy.select" :disabled="disabled" @action="act('C6:expand')" />
        <BlPrompt v-if="scene === 'H1' && !closed.includes(scene)" variant="first-run" :title="copy.here" :message="copy.myLanguage" :close-label="copy.close" :secondary-label="copy.change" :disabled="disabled" @secondary="act('H1:change')" @close="dismiss(scene)" />
      </BlThemeRoot>
      <BlThemeRoot surface="video" :lang="language" class="video-scene video-panel-scene" data-scene="V5">
        <span class="scene-label">V5</span>
        <BlVideoPanel :title="menu === 'main' ? 'Bilayer' : copy.more" :compact="compact" :settings-label="menu === 'main' ? copy.settings : undefined" :back-label="menu !== 'main' ? copy.back : undefined" @settings="act('V5:settings')" @back="menu = 'main'">
          <template v-if="menu === 'main' && !compact">
            <div class="bl2-video-group"><p class="bl2-video-group-label">{{ copy.first }}</p><RadioGroupRoot v-model="first" :aria-label="copy.first"><BlMenuRow kind="radio" value="ja" :label="copy.native" :disabled="disabled" /></RadioGroupRoot></div>
            <div class="bl2-video-group"><p class="bl2-video-group-label">{{ copy.second }}</p><RadioGroupRoot v-model="selected" orientation="vertical" :aria-label="copy.second"><BlMenuRow kind="radio" value="off" :label="copy.off" :disabled="disabled" /><BlMenuRow kind="radio" value="auto" :label="copy.auto" :disabled="disabled" /><BlMenuRow kind="radio" value="ai" :label="copy.ai" :disabled="disabled" /></RadioGroupRoot></div>
            <div v-if="selected === 'ai'" class="bl2-video-inset"><BlMenuRow :label="copy.target" :hint="copy.language" :badge="copy.current" @activate="act('V5:target')" /><BlMenuRow :label="copy.source" :hint="copy.native" :badge="copy.current" @activate="act('V5:source')" /><div class="bl2-video-control-row"><span>{{ copy.only }}</span><BlSwitch v-model="only" :aria-label="copy.only" :disabled="disabled" /></div></div>
            <BlMenuRow :label="copy.swap" :disabled="disabled" @activate="act('V5:swap')" /><div class="bl2-video-control-row"><span>{{ copy.timing }}</span><BlStepper v-model="timing" :min="-1" :max="1" :step="0.1" :decrease-label="copy.decrease" :increase-label="copy.increase" :disabled="disabled" /></div><BlMenuRow :label="copy.more" :action-label="copy.more" :disabled="disabled" @activate="menu = 'more'" />
          </template>
          <template v-else-if="menu === 'main'">
            <BlMenuRow :label="copy.first" :action-label="copy.native" :disabled="disabled" @activate="menu = 'first'" />
            <BlMenuRow :label="copy.second" :action-label="selected === 'off' ? copy.off : selected === 'auto' ? copy.auto : copy.ai" :disabled="disabled" @activate="menu = 'second'" />
            <BlMenuRow :label="copy.swap" :disabled="disabled" @activate="act('V5:swap')" />
            <div class="bl2-video-control-row"><span>{{ copy.timing }}</span><BlStepper v-model="timing" :min="-1" :max="1" :step="0.1" :decrease-label="copy.decrease" :increase-label="copy.increase" :disabled="disabled" /></div>
            <BlMenuRow :label="copy.more" :disabled="disabled" @activate="menu = 'more'" />
          </template>
          <RadioGroupRoot v-else-if="menu === 'second'" v-model="selected" orientation="vertical" :aria-label="copy.second"><BlMenuRow kind="radio" value="off" :label="copy.off" /><BlMenuRow kind="radio" value="auto" :label="copy.auto" /><BlMenuRow kind="radio" value="ai" :label="copy.ai" /></RadioGroupRoot>
          <RadioGroupRoot v-else-if="menu === 'first'" v-model="first" :aria-label="copy.first"><BlMenuRow kind="radio" value="ja" :label="copy.native" /></RadioGroupRoot>
          <template v-else><BlMenuRow :label="copy.target" :hint="copy.language" @activate="act('V5:target')" /><BlMenuRow :label="copy.source" :hint="copy.native" @activate="act('V5:source')" /><BlMenuRow :label="copy.swap" @activate="act('V5:swap')" /></template>
        </BlVideoPanel>
      </BlThemeRoot>
      <BlThemeRoot surface="video" :lang="language" class="video-scene" data-scene="AI">
        <BlVideoPanel :title="copy.second" compact><BlMenuRow :label="copy.ai" availability="needs-service" :badge="copy.needs" :action-label="copy.connect" :disabled="disabled" @activate="act('AI:connect')" /><BlMenuRow :label="copy.ai" availability="unavailable" :hint="copy.unavailable" @activate="act('AI:unavailable')" /></BlVideoPanel>
      </BlThemeRoot>
      <BlThemeRoot v-for="(message, index) in copy.coaches" :key="index" surface="video" :lang="language" class="video-scene video-coach-scene" :data-scene="`K${index + 1}`">
        <BlButton class="coach-target" @click="act(`K${index + 1}:target`)">{{ index < 3 ? copy.target : copy.second }}</BlButton>
        <BlCoachMark v-if="!coachClosed.includes(index)" :message="long ? message + ' ' + copy.long : message" :step="index < 3 ? `${index + 1} / 3` : `${index - 2} / 2`" :next-label="index === 2 || index === 4 ? copy.done : copy.next" :skip-label="copy.skip" :disabled="disabled" :target="{ x: 12, y: 12, width: 160, height: 40 }" :tip="{ x: 16, y: 64 }" @next="advance(index)" @skip="coachClosed.push(index); act(`K${index + 1}:skip`)" />
      </BlThemeRoot>
      <BlThemeRoot surface="video" :lang="language" class="video-scene" data-scene="loading"><BlSubtitleSample upper="まだ三日ある。諦めるわけにはいかない。" :lower="copy.lower" :lower-lang="language.replace('_', '-')" :loading-label="copy.loading" loading /><BlSkeleton :label="copy.loading" /></BlThemeRoot>
    </div>
  </section>
</template>
<style scoped>
.video-examples { display: grid; gap: 16px; min-width: 0; }
.video-demo-controls { display: flex; flex-wrap: wrap; gap: 16px; }
.video-example-grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
.video-scene { position: relative; padding: 16px; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-content: start; border-radius: 12px; background: #081521; container-type: inline-size; }
[data-background="bright"] .video-scene { background: #fff; }
.scene-label { color: var(--bl2-muted); background: var(--bl2-surface); width: fit-content; padding: 4px; border-radius: 6px; }
.video-coach-scene { min-height: 350px; }
.video-coach-scene:has(.bl2-coach) { min-height: 380px; }
.video-panel-scene .bl2-video-panel { width: 320px; }
.video-panel-scene .bl2-video-panel.is-compact { width: 240px; }
@media (max-width: 639px) { .video-panel-scene .bl2-video-panel { width: 240px; padding: 8px; --bl2-menu-row-height: 32px; } }
[data-short="true"] .video-panel-scene { min-height: 210px; }
</style>
