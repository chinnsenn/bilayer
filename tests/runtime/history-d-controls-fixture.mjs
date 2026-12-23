import { createApp, h, ref } from "vue";
import BlSegmented from "../../ui/src/components/soft/BlSegmented.vue";
import BlThemeRoot from "../../ui/src/components/soft/BlThemeRoot.vue";
import "../../dev/ui-preview/preview.css";

const app = createApp({
  setup() {
    const long = ref(false);
    const scale = ref(1);
    return () => h("main", [
      h("button", { onClick: () => { long.value = !long.value; } }, "Change selected label"),
      h("button", { onClick: () => { scale.value = scale.value === 1 ? 1.35 : 1; } }, "Change control zoom"),
      h(BlThemeRoot, { surface: "page", theme: "dark" }, () => h("div", { style: { zoom: scale.value, width: "max-content" } }, [h(BlSegmented, {
        modelValue: "auto",
        options: [{ value: "auto", label: long.value ? "Automatic translation for this language" : "Auto" },
          { value: "off", label: "Off" }, { value: "disabled", label: "Unavailable", disabled: true }],
      })])),
    ]);
  },
});
app.mount("#history-d-controls");
