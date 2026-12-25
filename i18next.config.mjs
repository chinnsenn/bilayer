// [INPUT]: 依赖 scripts/i18next-vue-plugin.mjs 提供的 Vue SFC 解析插件。
// [OUTPUT]: 导出 i18next-cli 配置对象。
// [POS]: 仓库根目录的文案提取与校验配置，供 i18next-cli 与 scripts/check-locales.mjs 共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import vuePlugin from "./scripts/i18next-vue-plugin.mjs";

export default {
  locales: ["en", "zh_CN"],
  plugins: [vuePlugin()],
  extract: {
    input: [
      "extension/src/**/*.{ts,js}",
      "ui/src/**/*.{ts,vue}",
      "entrypoints/**/*.{ts,vue}",
    ],
    ignore: [
      "**/*.test.*",
      "extension/src/ui/**",
    ],
    output: "extension/locales/{{language}}.json",
    primaryLanguage: "en",
    defaultNS: "translation",
    keySeparator: false,
    nsSeparator: false,
    functions: ["t", "*.t", "nativeCopyT"],
  },
};
