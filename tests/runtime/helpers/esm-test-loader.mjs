import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";

const VIRTUAL_ENTRY = "virtual:bilayer-test-entry";
const RESOLVED_ENTRY = `\0${VIRTUAL_ENTRY}`;
const STUB_PREFIX = "\0bilayer-test-stub:";
const MODULES_KEY = "__bilayerTestModules";

// 浏览器环境替身：只包含模块图在真实浏览器里必然会看到的标准全局。
// 刻意不含 window/document/location/fetch/runtime——这些必须由用例显式提供，避免默认桩掩盖真实依赖。
export const browserGlobals = Object.freeze({
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  AbortController,
  AbortSignal,
  DOMException,
  structuredClone,
  Response,
  Request,
  Headers,
  Blob,
  ReadableStream,
  DecompressionStream,
  performance,
  atob,
  btoa,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  crypto: globalThis.crypto
});

const bundleCache = new Map();

function toPath(specifier) {
  return specifier instanceof URL ? fileURLToPath(specifier) : specifier;
}

function createPlugins(entrySource, stubs) {
  const stubIds = new Map(stubs.map((stub, index) => [`${STUB_PREFIX}${index}`, stub.code]));
  return [
    {
      name: "bilayer-test-entry",
      enforce: "pre",
      resolveId(source) {
        return source === VIRTUAL_ENTRY ? RESOLVED_ENTRY : null;
      },
      load(id) {
        return id === RESOLVED_ENTRY ? entrySource : null;
      }
    },
    {
      name: "bilayer-test-stubs",
      enforce: "pre",
      resolveId(source) {
        for (const [id, code] of stubIds) {
          const { specifier } = stubs[Number(id.slice(STUB_PREFIX.length))];
          const matched = specifier instanceof RegExp ? specifier.test(source) : specifier === source;
          if (matched) return id;
        }
        return null;
      },
      load(id) {
        return stubIds.get(id) ?? null;
      }
    },
    {
      name: "bilayer-test-vue-comments",
      enforce: "post",
      transform(code, id) {
        if (!id.endsWith(".vue")) return null;
        const component = code.replace(/<!--[\s\S]*?-->/g, "").trim();
        return component ? null : "export default {};";
      }
    }
  ];
}

async function buildBundle({ modules, stubs, plugins = [] }) {
  const entries = Object.entries(modules).map(([name, specifier]) => [name, toPath(specifier)]);
  const cacheKey = JSON.stringify([
    entries,
    stubs.map((stub) => [String(stub.specifier), stub.code]),
    plugins.map((plugin) => plugin.name),
  ]);
  const cached = bundleCache.get(cacheKey);
  if (cached) return cached;
  const imports = entries.map(([, path], index) => `import * as module${index} from ${JSON.stringify(path)};`);
  const namespace = entries.map(([name], index) => `  ${JSON.stringify(name)}: module${index}`).join(",\n");
  const entrySource = `${imports.join("\n")}\nglobalThis.${MODULES_KEY} = Object.freeze({\n${namespace}\n});\n`;
  const result = await build({
    configFile: false,
    logLevel: "silent",
    publicDir: false,
    envFile: false,
    mode: "test",
    build: {
      write: false,
      minify: false,
      target: "esnext",
      copyPublicDir: false,
      reportCompressedSize: false,
      sourcemap: false,
      rollupOptions: {
        input: VIRTUAL_ENTRY,
        output: { format: "iife", name: "BilayerTestBundle", codeSplitting: false, entryFileNames: "bundle.js" }
      }
    },
    plugins: [...plugins, vue(), ...createPlugins(entrySource, stubs)]
  });
  const outputs = Array.isArray(result) ? result : [result];
  const code = outputs.flatMap((output) => output.output).filter((chunk) => chunk.type === "chunk").map((chunk) => chunk.code).join("\n");
  if (!code) throw new Error("bilayer_test_bundle_empty");
  bundleCache.set(cacheKey, code);
  return code;
}

/**
 * 预构建模块图，返回可同步多次执行的运行器。
 * 用于 harness 需要保持同步构造 API 的场景（每个实例仍拿到独立的浏览器环境替身）。
 * @param {object} options 与 loadModuleGraph 相同
 * @returns {Promise<{run: (globals?: object) => {modules: Record<string, object>, context: object}}>}
 */
export async function prepareModuleGraph({ modules, stubs = [], plugins = [] } = {}) {
  if (!modules || Object.keys(modules).length === 0) throw new Error("bilayer_test_modules_required");
  const code = await buildBundle({ modules, stubs, plugins });
  return {
    run(globals = {}) {
      const context = { ...browserGlobals, ...globals };
      context.globalThis = context;
      runInNewContext(code, context, { filename: "bilayer-test-bundle.js" });
      const namespaces = context[MODULES_KEY];
      delete context[MODULES_KEY];
      if (!namespaces) throw new Error("bilayer_test_bundle_missing_modules");
      // 真实 ESM 模块命名空间不可扩展且所有属性只读（Object.isFrozen 为 true）；
      // IIFE 载体产出的是普通对象，这里补齐同一语义，避免测试断言的是打包产物形状。
      for (const namespace of Object.values(namespaces)) Object.freeze(namespace);
      return { modules: Object.freeze(namespaces), context };
    }
  };
}

/**
 * 在独立 VM 上下文中执行一次真实模块图。
 * @param {object} options
 * @param {Record<string, string|URL>} options.modules 入口模块：键即返回命名空间的键
 * @param {{specifier: string|RegExp, code: string}[]} [options.stubs] 以替身模块替换指定 import 说明符（构建期注入的虚拟模块，或由其它测试域覆盖的依赖）
 * @param {object} [options.globals] 该用例的浏览器环境替身；覆盖 browserGlobals 中的同名项
 * @returns {Promise<{modules: Record<string, object>, context: object}>}
 */
export async function loadModuleGraph(options) {
  const runner = await prepareModuleGraph(options);
  return runner.run(options?.globals ?? {});
}
