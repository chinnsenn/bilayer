<script setup lang="ts">
import { createApp, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, Teleport, watch, type App } from "vue";
import BlThemeRoot from "@/components/soft/BlThemeRoot.vue";
import BlButton from "@/components/soft/BlButton.vue";
import BlSelect from "@/components/soft/BlSelect.vue";
import BlSwitch from "@/components/soft/BlSwitch.vue";
import BlTooltip from "@/components/soft/BlTooltip.vue";
import BlPill from "@/components/soft/BlPill.vue";
import { useSoftTheme, type ThemePreference } from "@/components/soft/theme";
import playerCss from "@/styles/player-soft.css?inline";
import { words, controlWords, surfaceWords, type Language } from "./fixtures";
const props = defineProps<{ language: Language; theme: ThemePreference; disabled: boolean; long: boolean }>();
const host = ref<HTMLElement>();
const count = ref(0);
const readout = ref("{}");
const apps: App[] = [];
const observers: MutationObserver[] = [];
const sizes: ResizeObserver[] = [];
const roots: { holder: HTMLElement; shadow: ShadowRoot }[] = [];
function inspect(root: HTMLElement | null) {
  if (!root) return null;
  const surface = root.querySelector<HTMLElement>("[data-sample]");
  if (!surface) return null;
  const css = getComputedStyle(surface);
  const meta = root.querySelector<HTMLElement>(".bl2-meta");
  const portal = root.querySelector("[data-bl2-portal]");
  return {
    theme: root.dataset.bl2Theme, lang: root.lang, color: css.color, background: css.backgroundColor,
    font: css.fontFamily, lineHeight: css.lineHeight, shadow: css.boxShadow,
    width: css.width, height: css.height, tracking: meta ? getComputedStyle(meta).letterSpacing : null,
    monoFont: meta ? getComputedStyle(meta).fontFamily : null,
    portalInRoot: !!portal?.querySelector("[data-portal-sample]"),
  };
}
function audit() {
  const report = roots.map(({ holder, shadow }) => {
    const real = shadow.querySelector<HTMLElement>("[data-instance=real] [data-bl2-root]");
    const probe = shadow.querySelector<HTMLElement>("[data-instance=probe] [data-bl2-root]");
    const measurement = shadow.querySelector<HTMLElement>("[data-instance=probe]");
    holder.dataset.active = String(shadow.activeElement?.tagName === "BUTTON");
    return { mode: holder.dataset.mode, real: inspect(real), probe: inspect(probe), active: holder.dataset.active,
      selectOpen: !!shadow.querySelector('[data-instance="real"] [data-bl2-portal] [role="listbox"]'),
      selectInRoot: !!real?.querySelector('[data-bl2-portal] [role="listbox"]'),
      selected: real?.querySelector('[role="combobox"]')?.textContent,
      tooltipInRoot: !!real?.querySelector('[data-bl2-portal] [role="tooltip"]'),
      uniqueIds: new Set(Array.from(shadow.querySelectorAll('[id]'), (element) => element.id)).size === shadow.querySelectorAll('[id]').length,
      activeRole: shadow.activeElement?.getAttribute("role"), activeText: shadow.activeElement?.textContent,
      probeInert: measurement?.inert, probeHidden: measurement?.getAttribute("aria-hidden"),
      closed: holder.shadowRoot === null };
  });
  readout.value = JSON.stringify(report);
}
const Sample = defineComponent({
  setup() {
    const environment = useSoftTheme();
    const selected = ref("en");
    const enabled = ref(false);
    return () => {
      const text = words[props.language];
      return h("section", { "data-sample": "", style: { background: "var(--bl2-surface)", color: "var(--bl2-fg)", boxShadow: "var(--bl2-video-shadow)", borderRadius: "var(--bl2-ref-radius-xl)", padding: "12px", border: "1px solid var(--bl2-rule)", display: "grid", gap: "8px", overflowWrap: "anywhere" }, "aria-label": text.shadow }, [
        h("p", { class: "text-bl2-meta bl2-meta", "data-bl2-type": "meta" }, text.meta),
        h("p", { class: "text-bl2-body" }, props.long ? text.long : text.sample),
        h(BlButton, { disabled: props.disabled, onClick: () => { count.value++; void nextTick(audit); }, onFocus: () => { void nextTick(audit); }, onBlur: () => { void nextTick(audit); } }, () => text.action),
        h(BlSelect, { modelValue: selected.value, options: [{ value: "en", label: controlWords[props.language].english }, { value: "zh", label: controlWords[props.language].chinese }], "aria-label": controlWords[props.language].language, disabled: props.disabled, "onUpdate:modelValue": (value) => { selected.value = value; void nextTick(audit); }, "onUpdate:open": () => { setTimeout(audit); } }),
        h(BlSwitch, { modelValue: enabled.value, disabled: props.disabled, "aria-label": controlWords[props.language].enabled, "onUpdate:modelValue": (value) => { enabled.value = value; void nextTick(audit); } }),
        h(BlTooltip, { text: surfaceWords[props.language].tooltip }, { trigger: () => h(BlButton, { disabled: props.disabled, "data-shadow-tooltip": "" }, () => surfaceWords[props.language].hint) }),
        environment.portalTarget.value ? h(Teleport, { to: environment.portalTarget.value }, h("p", { "data-portal-sample": "", style: { background: "var(--bl2-surface)", color: "var(--bl2-fg)", borderRadius: "var(--bl2-ref-radius-md)", fontFamily: "var(--bl2-font-mono)", padding: "8px", marginTop: "8px" } }, text.portal)) : null,
        /* 播放器窄层：胶囊按生产 640px 以下的两行网格收口，避免 nowrap 文本把影子宿主撑出网格轨道 */
        h("div", { class: "bl2-prompt-layer", "data-narrow": "true", style: { position: "relative", inset: "auto", pointerEvents: "auto" } }, h(BlPill, { text: "Shadow video notice", actionLabel: "Recover shadow video", announce: true, onAction: () => { count.value++; void nextTick(audit); } })),
      ]);
    };
  },
});
function mount(holder: HTMLElement, mode: "open" | "closed") {
  const shadow = holder.attachShadow({ mode });
  const style = document.createElement("style");
  style.textContent = playerCss;
  shadow.append(style);
  for (const instance of ["real", "probe"]) {
    const stage = document.createElement("div");
    stage.dataset.instance = instance;
    stage.style.width = "min(100%, 320px)";
    if (instance === "probe") {
      stage.inert = true;
      stage.setAttribute("aria-hidden", "true");
      Object.assign(stage.style, { position: "absolute", visibility: "hidden", pointerEvents: "none", top: "0", left: "0" });
    }
    for (const event of ["click", "keydown", "keyup", "pointerdown", "pointerup"]) stage.addEventListener(event, (event) => event.stopPropagation());
    stage.addEventListener("focusin", () => { void nextTick(audit); });
    shadow.append(stage);
    const app = createApp({ setup: () => () => h(BlThemeRoot, { surface: "video", theme: props.theme, lang: props.language }, () => h(Sample)) });
    app.config.idPrefix = `bl2-${mode}-${instance}`;
    const observer = new MutationObserver(audit);
    observer.observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded", "data-state"] });
    observers.push(observer);
    app.mount(stage);
    const size = new ResizeObserver(audit);
    size.observe(stage); sizes.push(size);
    apps.push(app);
  }
  roots.push({ holder, shadow });
}
onMounted(async () => {
  for (const mode of ["closed", "open"] as const) {
    const holder = document.createElement("div");
    holder.dataset.mode = mode;
    holder.style.position = "relative";
    host.value!.append(holder);
    mount(holder, mode);
  }
  await nextTick(); audit();
});
watch(() => [props.language, props.theme, props.long, props.disabled], async () => { await nextTick(); audit(); });
onBeforeUnmount(() => { observers.forEach((observer) => observer.disconnect()); sizes.forEach((size) => size.disconnect()); apps.forEach((app) => app.unmount()); });
</script>
<template>
  <section :aria-label="words[language].shadow">
    <div ref="host" class="shadow-hosts" />
    <output data-testid="shadow-count">{{ count }}</output>
    <output data-testid="shadow-report" class="readout">{{ readout }}</output>
  </section>
</template>
<style scoped>
.shadow-hosts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 24px; }
.readout { display: block; min-width: 0; max-width: 100%; font: 11px/1.4 var(--bl2-font-mono); overflow-wrap: anywhere; }
</style>
