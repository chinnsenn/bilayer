import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import ts from "typescript";
import { parse as parseVue } from "vue/compiler-sfc";

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_EXTENSIONS = [".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"];
const CODE_EXTENSIONS = [...SCRIPT_EXTENSIONS, ".vue"];
const CODE_EXT = /\.(?:[cm]?[jt]s|[jt]sx|vue)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CONTENT = "extension/src/content";
const BACKGROUND = "extension/src/background";
const GROUPS = "ui/src/settings/groups";
const SOFT = "ui/src/components/soft";
const PAGE_NAMES = ["settings", "onboarding", "popup"];
const PAGE_DIRS = PAGE_NAMES.map((name) => `ui/src/${name}`);
const PAGE_ENTRIES = PAGE_NAMES.map((name) => `entrypoints/${name}/main.ts`);
const PLAYER_ENTRY = "entrypoints/bilayer.content.ts";
const PLAYER_UI = "ui/src/player-menu";
const APP_CSS = "ui/src/styles/app-soft.css";
const PLAYER_CSS = "ui/src/styles/player-soft.css";
const PREVIEW = "dev/ui-preview";
const DYNAMIC_DEPENDENCY = "dynamic dependency with no static import path";
const UI_IO = new Set([
  "ui/src/lib/runtime", "ui/src/lib/storage", "ui/src/actions/apply",
  "ui/src/settings/settingsBridge", "ui/src/settings/about/updateCheck",
]);
const PROJECTION_OWNERS = new Set([
  "extension/src/providerHeaders", "extension/src/providerPresets", "extension/src/systemClock",
  ...[
    "extensionTransport", "playbackSettings", "playbackTranslation", "subtitleStore",
    "translationBlockMessages", "translation_dispatch_capacity", "translation_prefetch_scheduler",
    "first_cue_wait", "japaneseAnnotationScheduler",
  ].map((name) => `${CONTENT}/${name}`),
]);
const AMBIENT_IO = new Set([
  "browser", "chrome", "fetch", "XMLHttpRequest", "WebSocket", "EventSource",
  "indexedDB", "localStorage", "sessionStorage", "caches",
]);
const PROJECTION_IO = new Set([...AMBIENT_IO, "setTimeout", "setInterval"]);
const BROWSER_PACKAGES = new Set(["wxt/browser", "webextension-polyfill"]);

const SAFARI_BUNDLE_ID = "com.chinnsenn.bilayer";
const SAFARI_APP_GROUP = `8QJCGXA7JR.${SAFARI_BUNDLE_ID}`;

function listFiles(dir, predicate = () => true) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".output" || entry.name === ".git") continue;
      results.push(...listFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function rel(root, file) {
  return relative(root, file).replace(/\\/g, "/");
}

function within(path, dir) {
  return path === dir || path.startsWith(`${dir}/`);
}

function moduleName(path) {
  return path.replace(CODE_EXT, "").replace(/\/index$/, "");
}

function walkSyntax(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walkSyntax(child, visit));
}

function scriptAst(file, source) {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
}

function staticText(node) {
  while (node && ts.isParenthesizedExpression(node)) node = node.expression;
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function objectProperty(object, name) {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  return object.properties.find((prop) =>
    ts.isPropertyAssignment(prop) && (prop.name.text === name))?.initializer;
}

function sourceAliases(root, read) {
  const config = read("wxt.config.ts");
  const exported = config && scriptAst("wxt.config.ts", config).statements.find(ts.isExportAssignment);
  const expression = exported?.expression;
  const options = expression && ts.isCallExpression(expression) ? expression.arguments[0] : expression;
  const src = staticText(objectProperty(options, "srcDir")) ?? (config ? "." : "ui/src");
  const aliases = new Map();
  const configured = objectProperty(options, "alias");
  if (configured && ts.isObjectLiteralExpression(configured)) {
    for (const prop of configured.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const target = staticText(prop.initializer);
      if (prop.name.text && target !== undefined) aliases.set(prop.name.text, resolve(root, target));
    }
  }
  // WXT installs these four aliases after applying the user aliases.
  for (const [alias, target] of [["@", src], ["~", src], ["@@", "."], ["~~", "."]]) {
    aliases.set(alias, resolve(root, target));
  }
  return aliases;
}

function scriptDependencies(ast, add) {
  walkSyntax(ast, (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = staticText(node.moduleSpecifier);
      if (spec !== undefined) add(spec, "module", !!(node.importClause?.isTypeOnly || node.isTypeOnly));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = staticText(node.moduleReference.expression);
      if (spec !== undefined) add(spec, "module", node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const spec = staticText(node.argument.literal);
      if (spec !== undefined) add(spec, "module", true);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        add(staticText(node.arguments[0]), "module");
      } else if (ts.isPropertyAccessExpression(callee) && callee.name.text === "glob" &&
                 ts.isMetaProperty(callee.expression) && callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword) {
        add(undefined, "module");
      }
    }
  });
}

// Read the leading URL/string from a parsed at-rule, leaving Tailwind's modifiers intact.
function cssPath(params) {
  const match = /^(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)|"([^"]+)"|'([^']+)')/i.exec(params);
  if (!match) return undefined;
  return { spec: match.slice(1).find(Boolean), modifiers: params.slice(match[0].length) };
}

function cssDependencies(source, file, add) {
  let utilities = false;
  let automaticSources = false;
  postcss.parse(source, { from: file }).walkAtRules((rule) => {
    const name = rule.name.toLowerCase();
    if (name === "source") {
      const path = cssPath(rule.params);
      if (path) add(path.spec, "source");
      return;
    }
    if (!["import", "reference"].includes(name)) return;
    const path = cssPath(rule.params);
    if (!path) return;
    add(path.spec, name === "reference" ? "reference" : "style");
    const sourceModifier = /\bsource\(\s*([^)]*?)\s*\)/.exec(path.modifiers)?.[1];
    const scanPath = sourceModifier && cssPath(sourceModifier);
    if (scanPath) add(scanPath.spec, "source");
    if (name === "import" && ["tailwindcss", "tailwindcss/utilities.css"].includes(path.spec)) {
      if (sourceModifier !== "none") automaticSources = true;
      if (path.spec === "tailwindcss/utilities.css" && sourceModifier === "none") utilities = true;
    }
  });
  return { utilities, automaticSources };
}

function createGraph(root, push) {
  const sources = new Map();
  const nodes = new Map();
  const files = new Map();
  const read = (path) => {
    if (!sources.has(path)) {
      const file = join(root, path);
      sources.set(path, statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8") : undefined);
    }
    return sources.get(path);
  };
  const aliases = sourceAliases(root, read);

  function resolvePath(file, spec, kind) {
    if (spec === undefined || /^(?:[\w+.-]+:|\/\/|#)/.test(spec)) return undefined;
    const clean = kind === "source" ? spec : spec.split(/[?#]/, 1)[0];
    if (!clean) return undefined;
    if (clean.startsWith(".")) return rel(root, resolve(root, dirname(file), clean));
    if (clean.startsWith("/")) return rel(root, resolve(root, `.${clean}`));
    for (const [alias, base] of aliases) {
      if (within(clean, alias)) return rel(root, resolve(base, clean === alias ? "" : clean.slice(alias.length + 1)));
    }
    if (kind === "source") return rel(root, resolve(root, dirname(file), clean));
    if (kind === "style" || kind === "reference") {
      const local = rel(root, resolve(root, dirname(file), clean));
      if (extname(local) && findFile(local)) return local;
    }
    return undefined;
  }

  function findFile(path) {
    if (path === undefined || path === ".." || path.startsWith("../") || within(path, "node_modules")) return undefined;
    if (!files.has(path)) {
      const extension = extname(path);
      const candidates = [
        path,
      ];
      if ([".js", ".mjs", ".cjs", ".jsx"].includes(extension)) {
        candidates.push(path.slice(0, -extension.length) + extension.replace("j", "t"));
      } else if (!extension) {
        candidates.push(...CODE_EXTENSIONS.map((suffix) => path + suffix));
        candidates.push(...CODE_EXTENSIONS.map((suffix) => `${path}/index${suffix}`));
      }
      files.set(path, candidates.find((file) => statSync(join(root, file), { throwIfNoEntry: false })?.isFile()));
    }
    return files.get(path);
  }

  function node(file) {
    if (nodes.has(file)) return nodes.get(file);
    const deps = [];
    const add = (spec, kind, typeOnly = false) => {
      const path = resolvePath(file, spec, kind);
      const target = kind === "source" ? path : findFile(path) ?? path;
      deps.push({ spec, target, kind, typeOnly });
    };
    const source = read(file) ?? "";
    let ast;
    let utilities = false;
    let automaticSources = false;
    const parseStyle = (text) => {
      try {
        const scan = cssDependencies(text, file, add);
        utilities ||= scan.utilities;
        automaticSources ||= scan.automaticSources;
      } catch (error) {
        if (error.name !== "CssSyntaxError") throw error;
        push("css-parse", `${file}:${error.line} ${error.reason}`);
      }
    };
    if (file.endsWith(".css")) {
      parseStyle(source);
    } else if (file.endsWith(".vue")) {
      const { descriptor } = parseVue(source, { filename: file });
      const scripts = [descriptor.script, descriptor.scriptSetup].filter(Boolean);
      for (const script of scripts) if (script.src) add(script.src, "module");
      ast = scriptAst(`${file}.${scripts.some((script) => script.lang === "tsx") ? "tsx" : "ts"}`,
        scripts.map((script) => script.content).join("\n"));
      for (const style of descriptor.styles) {
        if (style.src) add(style.src, "style");
        else if (!style.lang || style.lang === "css") parseStyle(style.content);
      }
    } else if (CODE_EXT.test(file)) {
      ast = scriptAst(file, source);
    }
    if (ast) scriptDependencies(ast, add);
    const result = { deps, ast, utilities, automaticSources };
    nodes.set(file, result);
    return result;
  }

  // Each root set shares one traversal, with a shortest diagnostic path retained per file.
  function walk(starts, visit) {
    const parents = new Map(starts.map((file) => [file, undefined]));
    const queue = [...parents.keys()];
    const chain = (file, last) => {
      const result = last === undefined ? [] : [last];
      for (let path = file; path !== undefined; path = parents.get(path)) result.push(path);
      return result.reverse().join(" -> ");
    };
    for (const file of queue) {
      const record = node(file);
      for (const edge of record.deps) {
        if (visit(file, edge, chain) === false || edge.typeOnly || edge.kind === "source") continue;
        const { target } = edge;
        if (!target || parents.has(target) || TEST_FILE.test(target) || !findFile(target)) continue;
        if (!CODE_EXT.test(target) && !target.endsWith(".css")) continue;
        parents.set(target, file);
        queue.push(target);
      }
    }
    return parents;
  }

  return { node, read, walk };
}

function ambientEffects(ast, capabilities) {
  if (!ast) return [];
  const effects = new Set();
  let checker;
  const isLocal = (name, node) => {
    // Bind this source only. Resolving project types or loading ambient declarations is unnecessary.
    checker ??= ts.createProgram([ast.fileName], { noLib: true, noResolve: true, types: [], allowJs: true }, {
      ...ts.createCompilerHost({}),
      getSourceFile: (name) => name === ast.fileName ? ast : undefined,
    }).getTypeChecker();
    return !!checker.resolveName(name, node, ts.SymbolFlags.Value, false)?.declarations?.length;
  };
  const isAmbientGlobal = (node) => node && ts.isIdentifier(node) &&
    ["globalThis", "window", "self"].includes(node.text) && !isLocal(node.text, node);
  walkSyntax(ast, (node) => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : staticText(node.argumentExpression);
      if (capabilities.has(name) && isAmbientGlobal(node.expression)) effects.add(name);
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && isAmbientGlobal(node.initializer)) {
      for (const binding of node.name.elements) {
        const key = binding.propertyName ?? binding.name;
        const name = ts.isIdentifier(key) ? key.text : staticText(key);
        if (capabilities.has(name)) effects.add(name);
      }
    }
    if (!ts.isIdentifier(node) || !capabilities.has(node.text)) return;
    if (node.parent.propertyName === node ||
        (node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent)) || ts.isPartOfTypeNode(node)) return;
    if (!isLocal(node.text, node)) effects.add(node.text);
  });
  return effects;
}

function checkLayers(graph, production, push) {
  for (const [from, banned, entry] of [
    [CONTENT, BACKGROUND, PLAYER_ENTRY],
    [BACKGROUND, CONTENT, "entrypoints/background.ts"],
  ]) {
    graph.walk(production.filter((file) => within(file, from) || file === entry), (file, edge, chain) => {
      const { target, spec, typeOnly } = edge;
      if (spec === undefined) {
        push("layer-isolation", chain(file, DYNAMIC_DEPENDENCY));
        return false;
      }
      if (!target || (typeOnly && !within(file, from) && file !== entry)) return;
      if (within(target, banned)) {
        push("layer-isolation", chain(file, `${target} (${spec})`));
        return false;
      }
      if (from === BACKGROUND && moduleName(target) === "extension/src/englishFallback") {
        push("background-no-fallback", chain(file, target));
        return false;
      }
    });
  }
}

function checkProjection(graph, production, push) {
  const roots = production.filter((file) => file === `${CONTENT}/translation_render_model.ts` ||
    file === `${CONTENT}/playbackRendering.ts`);
  const visited = graph.walk(roots, (file, { target, spec, typeOnly, kind }, chain) => {
    if (typeOnly) return;
    if (!target || kind !== "module" || !CODE_EXT.test(target) ||
        [BACKGROUND, "extension/src/page", "extension/src/settings", "ui/src"].some((dir) => within(target, dir)) ||
        PROJECTION_OWNERS.has(moduleName(target))) {
      push("render-projection-purity", chain(file, target ?? spec ?? DYNAMIC_DEPENDENCY));
      return false;
    }
  });
  for (const [file] of visited) {
    for (const capability of ambientEffects(graph.node(file).ast, PROJECTION_IO)) {
      push("render-projection-purity", `${file} accesses ambient ${capability}`);
    }
  }
}

function isPageStyle(path) {
  return path === APP_CSS || path === "ui/src/styles/settings-data.css" ||
    (path.endsWith(".css") && PAGE_DIRS.some((dir) => within(path, dir)));
}

function checkUI(graph, production, push) {
  for (const file of production) {
    const soft = within(file, SOFT);
    const group = dirname(file) === GROUPS && file.endsWith("Group.vue");
    const composable = within(file, "ui/src/composables");
    const intentView = file.endsWith(".vue") && (
      within(file, "ui/src/settings/cache") || within(file, "ui/src/settings/appearance") ||
      file === `${GROUPS}/AppearanceGroup.vue`
    );
    if (!soft && !group && !composable && !intentView) continue;
    const { ast, deps } = graph.node(file);
    for (const { target, spec, typeOnly } of deps) {
      if (typeOnly) continue;
      if (spec === undefined) {
        push("ui-import-boundary", `${file} has a ${DYNAMIC_DEPENDENCY}`);
        continue;
      }
      const directIO = BROWSER_PACKAGES.has(spec) || (target && (
        UI_IO.has(moduleName(target)) || [CONTENT, BACKGROUND, "extension/src/page", "extension/src/settings"]
          .some((dir) => within(target, dir))
      ));
      if ((soft && (directIO || (target && (isPageStyle(target) ||
          PAGE_DIRS.some((dir) => within(target, dir)) || within(target, "ui/src/composables"))))) ||
          (intentView && directIO) ||
          (group && target !== file && target?.endsWith("Group.vue") && dirname(target) === GROUPS) ||
          (composable && target?.endsWith(".vue") && within(target, PAGE_DIRS[0]))) {
        push("ui-import-boundary", `${file} imports ${target ?? spec}`);
      }
    }
    if (soft || intentView) {
      for (const capability of ambientEffects(ast, AMBIENT_IO)) {
        push("ui-import-boundary", `${file} accesses ambient ${capability}`);
      }
    }
  }
}

function scansDirectory(path, dir) {
  const glob = path.search(/[*?\[{]/);
  const base = glob < 0 ? path : dirname(path.slice(0, glob) + "_");
  return within(base, dir) || within(dir, base) || base === "." || base === "";
}

function cssQuery(spec) {
  return new URLSearchParams(spec?.split("#", 1)[0].split("?", 2)[1]);
}

function loadsCss({ target, kind, spec }, allowInline) {
  if (kind === "reference") return false;
  if (!target?.endsWith(".css")) return true;
  const query = cssQuery(spec);
  return !query.has("raw") && !query.has("url") && (allowInline || !query.has("inline"));
}

function checkSurfaceStyles(graph, production, push) {
  const entries = [APP_CSS, PLAYER_CSS].filter((file) => graph.read(file) !== undefined);
  for (const file of entries) {
    if (!graph.node(file).utilities) {
      push("css-source-none", `${file} must import tailwindcss/utilities.css with source(none)`);
    }
  }
  const visitedStyles = new Set();
  const playerStyles = new Map();
  function loadsPlayerStyle(target) {
    if (!playerStyles.has(target)) {
      playerStyles.set(target, graph.walk([target], (_, edge) => loadsCss(edge, true)).has(PLAYER_CSS));
    }
    return playerStyles.get(target);
  }
  for (const [surface, expected, entrypoints, consumers, foreignStyle, foreignSources] of [
    ["page", APP_CSS, PAGE_ENTRIES, PAGE_DIRS, (path) => path === PLAYER_CSS ||
      (path.endsWith(".css") && within(path, PLAYER_UI)), [CONTENT, PLAYER_UI]],
    ["player", PLAYER_CSS, [PLAYER_ENTRY], [CONTENT, PLAYER_UI], isPageStyle, PAGE_DIRS],
  ]) {
    const visit = (file, { target, kind, spec, typeOnly }, chain) => {
      if (spec === undefined) {
        push("css-surface-isolation", `${surface}: ${chain(file, DYNAMIC_DEPENDENCY)}`);
        return false;
      }
      if (typeOnly || !target) return;
      if ((kind === "source" && scansDirectory(target, PREVIEW)) || within(target, PREVIEW)) {
        push("css-preview-isolation", chain(file, target));
        return false;
      }
      if (foreignStyle(target) || (kind === "source" && foreignSources.some((dir) => scansDirectory(target, dir)))) {
        push("css-surface-isolation", `${surface}: ${chain(file, target)}`);
        return false;
      }
      if (surface === "player" && target.endsWith(".css") && kind !== "source" && CODE_EXT.test(file) &&
          loadsCss({ target, kind, spec }, true) && !cssQuery(spec).has("inline") && loadsPlayerStyle(target)) {
        push("css-entrypoint", `${file} must load ${target} with ?inline`);
      }
    };
    const seen = new Set();
    for (const entry of entrypoints) {
      if (graph.read(entry) === undefined) continue;
      // Check each deployed entry independently, even when several share their Vue tree.
      const reached = graph.walk([entry], visit);
      const loaded = graph.walk([entry], (_, edge) => loadsCss(edge, surface === "player"));
      if (!loaded.has(expected)) {
        push("css-entrypoint", `${entry} must load ${expected}`);
      }
      for (const [file] of reached) seen.add(file);
    }
    const remaining = production.filter((file) => !seen.has(file) && consumers.some((dir) => within(file, dir)));
    if (entries.includes(expected) && !seen.has(expected)) remaining.push(expected);
    for (const [file] of graph.walk(remaining, visit)) seen.add(file);
    for (const file of seen) visitedStyles.add(file);
  }
  for (const file of visitedStyles) {
    if (graph.node(file).automaticSources) {
      push("css-source-none", `${file} imports Tailwind utilities with automatic source detection`);
    }
  }
}

function checkBuildConfig(root, push) {
  const isConfig = (file) => /^(?:wxt|vite)\.config\.[cm]?[jt]s$/.test(file);
  const configs = readdirSync(root).filter(isConfig);
  for (const dir of ["ui", "extension", "entrypoints"]) {
    configs.push(...listFiles(join(root, dir), (file) => isConfig(basename(file))).map((file) => rel(root, file)));
  }
  for (const file of configs) {
    if (file !== "wxt.config.ts") push("production-build-config", `${file} competes with the root WXT config`);
  }
  if (existsSync(join(root, "ui/node_modules"))) {
    push("nested-node-modules", "ui/node_modules duplicates root dependencies and shadows lockfile packages");
  }
}

function checkCaseLayout(root, push) {
  const cases = join(root, "cases");
  for (const file of listFiles(cases, (file) => file.endsWith(".json"))) {
    const path = rel(root, file);
    const atRoot = dirname(path) === "cases";
    const inInvalid = within(path, "cases/invalid-output");
    const inBenchmark = within(path, "cases/model-benchmark");
    if (inBenchmark) continue;

    let fixture;
    try {
      fixture = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (atRoot || inInvalid) push("case-layout", `${path} must contain valid JSON`);
      continue;
    }
    if (Array.isArray(fixture?.cases) && Array.isArray(fixture.contractGuards)) {
      push("case-layout", `${path} is a benchmark fixture and belongs in cases/model-benchmark`);
    } else if (atRoot && fixture?.response &&
        (Array.isArray(fixture.expectedUntranslatedIds) ||
          (Array.isArray(fixture.expectedIds) && !Array.isArray(fixture.expectedItems)))) {
      push("case-layout", `${path} is a rejection fixture and belongs in cases/invalid-output`);
    } else if (inInvalid && fixture?.response && Array.isArray(fixture.expectedItems)) {
      push("case-layout", `${path} is an acceptance fixture and belongs at the top level of cases`);
    }
  }
}

function stripCommentsAndStringsForLint(source) {
  // Remove block comments and line comments so prose mentions do not trigger code-pattern checks.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

export function checkArchitecture(root = defaultRoot) {
  const errors = new Set();
  const push = (rule, detail) => errors.add(`[${rule}] ${detail}`);
  const production = ["extension/src", "ui/src", "entrypoints"].flatMap((dir) =>
    listFiles(join(root, dir), (file) => CODE_EXT.test(file) && !TEST_FILE.test(file)).map((file) => rel(root, file)));
  const graph = createGraph(root, push);
  checkLayers(graph, production, push);
  checkProjection(graph, production, push);
  checkUI(graph, production, push);
  checkSurfaceStyles(graph, production, push);
  checkBuildConfig(root, push);
  checkCaseLayout(root, push);

  // 3. Credential single-writer & content read isolation.
  for (const file of production) {
    if (within(file, "ui/src") || within(file, CONTENT)) {
      const stripped = stripCommentsAndStringsForLint(graph.read(file));
      if (/storage\.local\.set\s*\([\s\S]{0,200}\b(?:providers|aiProviderId)\b/.test(stripped)) {
        push("provider-single-writer", `${file} writes providers/aiProviderId directly to storage.local`);
      }
      if (within(file, CONTENT) &&
          /storage\.local\.get\s*\([\s\S]{0,200}["'](?:providers|aiProviderId)["']/.test(stripped)) {
        push("content-no-credentials", `${file} requests providers/aiProviderId from storage.local`);
      }
    }
  }

  // 5. Safari persistent bundle ID & App Group anchors.
  const safariAnchorChecks = [
    { file: "scripts/create-safari-project.sh", needle: SAFARI_BUNDLE_ID },
    { file: "scripts/audit-safari-app.mjs", needle: SAFARI_BUNDLE_ID },
    { file: "scripts/safari-native/DiagnosticsSaveContract.swift", needle: SAFARI_APP_GROUP },
    { file: "scripts/safari-native/SafariWebExtensionHandler.swift", needle: SAFARI_BUNDLE_ID },
  ];
  for (const { file, needle } of safariAnchorChecks) {
    const full = join(root, file);
    if (!existsSync(full)) continue;
    if (!readFileSync(full, "utf8").includes(needle)) {
      push("safari-identity-anchor", `${file} is missing persistent identifier "${needle}"`);
    }
  }

  // 6. GitHub Actions must pin full 40-hex commit SHAs.
  const workflowsDir = join(root, ".github/workflows");
  for (const file of listFiles(workflowsDir, (f) => /\.ya?ml$/.test(f))) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      const m = line.match(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/);
      if (!m) return;
      const ref = m[1];
      if (ref.startsWith("./")) return;
      const atIdx = ref.lastIndexOf("@");
      const pin = atIdx >= 0 ? ref.slice(atIdx + 1) : "";
      if (!/^[0-9a-f]{40}$/.test(pin)) {
        push("workflow-sha-pin", `${rel(root, file)}:${index + 1} uses unpinned action "${ref}"`);
      }
    });
  }

  // 7. Production code hygiene: no console.log, no @ts-ignore / @ts-expect-error.
  for (const file of production) {
    const raw = graph.read(file);
    if (/@ts-(?:ignore|expect-error)\b/.test(raw)) {
      push("no-ts-suppression", `${file} contains @ts-ignore or @ts-expect-error`);
    }
    if (/\bconsole\.log\s*\(/.test(stripCommentsAndStringsForLint(raw))) {
      push("no-console-log", `${file} contains console.log()`);
    }
  }

  // 8. Root agent-facing markdown links & @include directives must resolve to existing files.
  for (const docRel of ["AGENTS.md", "CLAUDE.md"]) {
    const docPath = join(root, docRel);
    if (!existsSync(docPath)) continue;
    const text = readFileSync(docPath, "utf8");
    for (const line of text.split("\n")) {
      const inc = line.trim().match(/^@([A-Za-z0-9._/-]+)$/);
      if (inc && !existsSync(resolve(dirname(docPath), inc[1]))) {
        push("doc-dead-link", `${docRel} includes missing file "${inc[1]}"`);
      }
      for (const m of line.matchAll(/\[[^\]]+\]\(([^)#\s]+)\)/g)) {
        const target = m[1];
        if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
        if (!existsSync(resolve(dirname(docPath), target))) {
          push("doc-dead-link", `${docRel} links to missing file "${target}"`);
        }
      }
    }
  }

  // 9. Glossary & translation block modules stay under 800 lines.
  const backgroundDir = join(root, "extension/src/background");
  const glossaryModulePattern = /^(?:glossary_|translation_block_|translation_glossary_).*\.ts$/;
  for (const file of listFiles(backgroundDir, (f) => glossaryModulePattern.test(basename(f)))) {
    const content = readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/).length;
    if (lines > 800) {
      push("glossary-module-line-cap", `${rel(root, file)} has ${lines} lines (max 800)`);
    }
  }

  // 10. Diagnostics layer must never persist or project glossaryHits.
  const diagFiles = [
    "extension/src/background/translation_block_record.ts",
    "extension/src/background/diagnostics_service.ts",
    "extension/src/diagnosticsTypes.ts",
    "ui/src/settings/usage/glossaryDiagnostics.ts",
  ];
  for (const file of diagFiles) {
    const full = join(root, file);
    if (!existsSync(full)) continue;
    const stripped = stripCommentsAndStringsForLint(readFileSync(full, "utf8"));
    if (/\bglossaryHits\b/.test(stripped)) {
      push("diagnostics-no-glossary-hits", `${file} must not reference glossaryHits`);
    }
  }
  const executorPath = join(root, "extension/src/background/translation_block_executor.ts");
  if (existsSync(executorPath)) {
    const stripped = stripCommentsAndStringsForLint(readFileSync(executorPath, "utf8"));
    if (/(?:record|finalRecord)[\s\S]{0,80}\bglossaryHits\b/.test(stripped)) {
      push("diagnostics-no-glossary-hits", "extension/src/background/translation_block_executor.ts must not attach glossaryHits to diagnostic records");
    }
  }

  // 11. Site manifest single source of truth across build, entry, audit, and runtime registry.
  const siteManifestPath = join(root, "extension/src/siteManifest.json");
  if (existsSync(siteManifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(siteManifestPath, "utf8"));
      if (!Array.isArray(parsed?.staticSites) || parsed.staticSites.length === 0) {
        push("site-manifest-single-source", "extension/src/siteManifest.json must declare a non-empty staticSites array");
      }
    } catch {
      push("site-manifest-single-source", "extension/src/siteManifest.json must contain valid JSON");
    }
    for (const consumer of [
      "wxt.config.ts",
      "entrypoints/bilayer.content.ts",
      "scripts/check.mjs",
      "extension/src/siteRegistry.ts",
    ]) {
      const full = join(root, consumer);
      if (existsSync(full) && !readFileSync(full, "utf8").includes("siteManifest.json")) {
        push("site-manifest-single-source", `${consumer} must read site metadata from siteManifest.json`);
      }
    }
  }

  // 12. PromptArbiter is the single writer for playback prompts in extension/src/content/.
  const contentDir = join(root, "extension/src/content");
  if (existsSync(contentDir)) {
    for (const file of listFiles(contentDir, (f) => f.endsWith(".ts"))) {
      const relativePath = rel(root, file);
      if (relativePath === "extension/src/content/promptArbiter.ts") continue;
      const stripped = stripCommentsAndStringsForLint(readFileSync(file, "utf8"));
      if (/\bstate\.prompt\b|\bpendingSecondMissingPrompt\b|\bpresentedError\b|\bisLowerPriorityPrompt\b/.test(stripped)) {
        push("prompt-arbiter-single-writer", `${relativePath} must route playback prompts through promptArbiter.ts`);
      }
      if (/\.prompts\.update\s*\(/.test(stripped)) {
        push("prompt-arbiter-single-writer", `${relativePath} must not call .prompts.update() outside promptArbiter.ts`);
      }
    }
  }

  // 13. Zero circular dependencies across extension/src, ui/src, and entrypoints (non-test .ts/.vue).
  const cycleRoots = ["extension/src", "ui/src", "entrypoints"].map((d) => join(root, d)).filter((d) => existsSync(d));
  const cycleFiles = [];
  for (const dir of cycleRoots) {
    cycleFiles.push(...listFiles(dir, (f) => (f.endsWith(".ts") || f.endsWith(".vue")) && !f.includes(".test.")));
  }
  const cycleFileSet = new Set(cycleFiles.map((f) => resolve(f)));
  const relImpRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?from\s+)?["'](\.[^"']+)["']/g;
  const relDynRe = /import\(\s*["'](\.[^"']+)["']\s*\)/g;
  const resolveRel = (fromFile, spec) => {
    const base = resolve(dirname(fromFile), spec);
    const candidates = [base, `${base}.ts`, `${base}.vue`, join(base, "index.ts")];
    if (base.endsWith(".js")) candidates.push(`${base.slice(0, -3)}.ts`);
    return candidates.find((c) => cycleFileSet.has(c)) ?? null;
  };
  const adj = new Map();
  for (const file of cycleFiles) {
    const full = resolve(file);
    const raw = readFileSync(full, "utf8");
    const src = (full.endsWith(".vue")
      ? [...raw.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n")
      : raw
    ).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    const deps = new Set();
    for (const re of [relImpRe, relDynRe]) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(src)) !== null) {
        const target = resolveRel(full, match[1]);
        if (target && target !== full) deps.add(target);
      }
    }
    adj.set(full, deps);
  }
  let sccIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const strongConnect = (v) => {
    indices.set(v, sccIndex);
    lowlink.set(v, sccIndex);
    sccIndex += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        push("no-circular-dependencies", `Circular dependency: ${scc.map((f) => rel(root, f)).sort().join(" <-> ")}`);
      }
    }
  };
  for (const file of adj.keys()) {
    if (!indices.has(file)) strongConnect(file);
  }

  return [...errors];
}

export function assertArchitecture(root = defaultRoot) {
  const errors = checkArchitecture(root);
  if (errors.length > 0) {
    throw new Error(`Architecture invariants failed (${errors.length}):\n- ${errors.join("\n- ")}`);
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    assertArchitecture(defaultRoot);
    console.log("Architecture invariants passed.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
