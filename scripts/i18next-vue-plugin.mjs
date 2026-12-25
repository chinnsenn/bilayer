// [INPUT]: @vue/compiler-sfc 的 parse 与 compileTemplate。
// [OUTPUT]: 导出 i18next-cli 的 Vue SFC 插件（提取 script 与 template 中的 t 调用）。
// [POS]: scripts/ 中供 i18next.config.mjs 与 check-locales.mjs 使用的静态提取桥接器。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { compileTemplate, parse } from "@vue/compiler-sfc";

/** @returns {import("i18next-cli").Plugin} */
export default function i18nextVuePlugin() {
  return {
    name: "bilayer-vue-sfc",
    onLoad(code, filePath) {
      if (!filePath.endsWith(".vue")) return undefined;
      const { descriptor, errors } = parse(code, { filename: filePath });
      if (errors.length > 0) {
        const first = errors[0];
        throw new Error(`${filePath}: failed to parse Vue SFC: ${first instanceof Error ? first.message : String(first)}`);
      }
      const chunks = [];
      if (descriptor.script?.content) chunks.push(descriptor.script.content);
      if (descriptor.scriptSetup?.content) chunks.push(descriptor.scriptSetup.content);
      if (descriptor.template?.content) {
        const compiled = compileTemplate({
          source: descriptor.template.content,
          filename: filePath,
          id: filePath,
          compilerOptions: {
            mode: "module",
          },
        });
        if (compiled.errors.length > 0) {
          const first = compiled.errors[0];
          throw new Error(`${filePath}: failed to compile Vue template: ${first instanceof Error ? first.message : String(first)}`);
        }
        chunks.push(compiled.code);
      }
      return chunks.join("\n;\n");
    },
  };
}
