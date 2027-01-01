// [INPUT]: 依赖源码、三端 WXT 构建目录、语言包与后台冷启动探针。
// [OUTPUT]: 导出产物审计函数，提供 npm run check 入口。
// [POS]: scripts/ 的构建后审计入口。按清单执行产物与后台生命周期检查。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve, sep } from "node:path";
import { checkLocales, checkLocaleUsage, checkNoChineseFallbacks, locales, logGaps, readLocales } from "./check-locales.mjs";
import { assertChangelogVersion } from "./versioning.mjs";
import { parse } from "acorn";
import { manifestKeys } from "./generate-locales.mjs";
import { assertNoPreviewArtifacts } from "./check-preview.mjs";
import { auditPackagedFonts, auditPackagedThirdPartyAssets } from "./notice-html.mjs";

// fileURLToPath 而非 URL.pathname：后者保留 %20 等转义，路径含空格时 readFileSync 直接失败
const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const outputRoot = join(root, ".output");
// 三端产物目录与 WXT 的 browser 名一一对应；Firefox 走 event page，其余走 service worker
const targets = [
  { browser: "chrome", dir: join(outputRoot, "chrome-mv3") },
  { browser: "firefox", dir: join(outputRoot, "firefox-mv3") },
  { browser: "safari", dir: join(outputRoot, "safari-mv3") },
];
const siteManifest = JSON.parse(readFileSync(join(root, "extension/src/siteManifest.json"), "utf8"));
// Netflix/Bilibili 从页面 DOM 加载，YouTube 由后台 executeScript 直接执行独立 IIFE。
const pageBridges = siteManifest.staticSites
  .map((site) => site.pageBridge)
  .filter((bridge) => typeof bridge === "string" && bridge.length > 0);
const youtubeBridge = "youtube-page-bridge.js";
const youtubeMatch = "https://www.youtube.com/*";
const playbackMatches = new Set(
  siteManifest.staticSites.flatMap((site) => site.hosts.map((host) => `https://${host}/*`)),
);
// 增强隐私嵌入域名按需授权，不得进入必需权限或静态脚本，否则 Chrome / Edge 升级时会停用扩展。
const embedMatches = new Set(siteManifest.youtubeEmbedHosts
  .filter(host => playbackMatches.has(`https://${host}/*`)).map(host => `https://${host}/embed/*`));
const requiredHostPermissions = new Set([
  ...siteManifest.staticSites.flatMap((site) => [
    ...site.hosts.map((host) => `https://${host}/*`),
    ...site.subtitleHostPermissions,
  ]),
  ...siteManifest.defaultAiHostPermissions,
]);
const optionalHostPermissions = new Set(siteManifest.optionalHostPermissions);
const playbackScript = "content-scripts/bilayer.js";
const playbackStylesheet = "content-scripts/bilayer.css";
const warResources = new Set(["settings.html", ...pageBridges, "icons/icon-128.png", "assets/*.woff2"]);
// 与 en.json 条目同名、但播放页只当数据用的字符串：设置字段名，以及随服务预设带入的展示名键。
const contentNonCopyLiterals = new Set(["aiContextCount", "aiTargetLanguage", "aiWaitForFirstSubtitle", "presetCustom"]);
const warFields = new Set(["resources", "matches", "extension_ids", "use_dynamic_url"]);
const forbiddenTelemetryHosts = [
  "vibefriends.com",
  "vibecafe.ai",
  "vibecafe.cn",
  "google-analytics.com",
  "googletagmanager.com",
  "analytics.google.com",
  "plausible.io",
  "umami.is",
  "posthog.com",
  "mixpanel.com",
  "segment.com",
  "sentry.io",
  "cloudflareinsights.com",
  "clarity.ms",
  "hm.baidu.com",
];
const forbiddenTelemetryPattern = new RegExp(
  `(?:^|[^a-z0-9-])(${forbiddenTelemetryHosts.map((host) => host.replace(/\./g, "\\.")).join("|")})(?=$|[^a-z0-9-])`,
  "i",
);
const telemetryScanExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".vue", ".html", ".json", ".css"]);
const telemetrySkipDirs = new Set(["node_modules", "dist"]);

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

async function main() {
  const { probeBackgroundStartup } = await import("../tests/runtime/background-startup.probe.mjs");
  const allowNonStrictGaps = process.env.BILAYER_ALLOW_LOCALE_GAPS === "1";
  const localeResult = checkLocales(undefined, { allowNonStrictGaps });
  await checkLocaleUsage({ allowNonStrictGaps });
  checkNoChineseFallbacks();
  logGaps(localeResult.gaps);
  assertChangelogVersion(readFileSync(join(root, "CHANGELOG.md"), "utf8"), pkg.version);
  auditNoExtensionTelemetry([join(root, "extension"), join(root, "ui")], { label: "extension-source", baseDir: root });
  for (const target of targets) {
    if (!statSync(target.dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`.output/${target.browser}-mv3 is missing; run "wxt build -b ${target.browser}" before npm run check`);
    }
    auditBuildOutput(target);
    await probeBackgroundStartup(target);
  }
  const csp = spawnSync(process.execPath, [join(root, "scripts/check-csp.mjs")], { stdio: "inherit" });
  if (csp.status !== 0) process.exit(csp.status ?? 1);

  // 若 extension/src 下仍存在非遗留 .js 运行时源码，保留 node --check 语法兜底（跳过忽略目录 extension/src/ui/）
  const legacyUiPrefix = join(root, "extension/src/ui") + sep;
  for (const file of listFiles(join(root, "extension/src")).filter(
    (path) => path.endsWith(".js") && !path.startsWith(legacyUiPrefix)
  )) {
    const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }

  console.log(`Project check passed (version ${pkg.version}).`);
}

function auditBuildOutput({ browser, dir }) {
  assertNoPreviewArtifacts(dir);
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const fail = (message) => {
    throw new Error(`${browser}: ${message}`);
  };

  const lexiconRelativeDir = "src/background/japanese_lexicon";
  const lexiconManifestPath = `${lexiconRelativeDir}/index.json`;
  assertFile(dir, lexiconManifestPath, fail, "Japanese lexicon manifest");
  const lexiconManifest = JSON.parse(readFileSync(join(dir, lexiconManifestPath), "utf8"));
  if (lexiconManifest.schemaVersion !== 2) fail(`Japanese lexicon schemaVersion must be 2, found ${lexiconManifest.schemaVersion}`);
  if (lexiconManifest.encoding !== "json") fail(`Japanese lexicon encoding must be json, found ${lexiconManifest.encoding}`);
  if (!lexiconManifest.pages || typeof lexiconManifest.pages !== "object" || Object.keys(lexiconManifest.pages).length === 0) {
    fail("Japanese lexicon manifest pages must be a non-empty object");
  }
  for (const descriptor of Object.values(lexiconManifest.pages)) {
    assertFile(dir, `${lexiconRelativeDir}/${descriptor.file}`, fail, "Japanese lexicon shard");
  }
  const lexiconDir = join(dir, lexiconRelativeDir);
  if (readdirSync(lexiconDir, { withFileTypes: true }).some((entry) =>
    entry.isFile() && /^page-[0-9a-f]{2,4}\.json\.gz$/.test(entry.name))) {
    fail("Japanese lexicon must not contain gzipped page-*.json.gz shards");
  }

  if (manifest.manifest_version !== 3) fail(`manifest_version must be 3, found ${manifest.manifest_version}`);
  if (manifest.version !== pkg.version) {
    fail(`version ${manifest.version} does not match package.json ${pkg.version}; rebuild the extension`);
  }
  auditDistribution(manifest, { browser, dir });
  if (!manifest.permissions?.includes("scripting")) fail("permissions must include scripting for YouTube MAIN injection");
  auditHostPermissions(manifest, { browser });
  assertFile(dir, youtubeBridge, fail, "YouTube MAIN bridge");
  const program = parse(readFileSync(join(dir, youtubeBridge), "utf8"), { ecmaVersion: "latest", sourceType: "script" });
  const expression = program.body.length === 1 && program.body[0].type === "ExpressionStatement"
    ? program.body[0].expression : null;
  if (expression?.type !== "CallExpression" ||
      !["FunctionExpression", "ArrowFunctionExpression"].includes(expression.callee.type)) {
    fail("YouTube MAIN bridge must be a directly executable IIFE");
  }

  // 静态资源引用：默认语言报文、设置/引导页
  const locale = manifest.default_locale;
  if (typeof locale !== "string" || locale === "") fail("default_locale must be set");
  assertFile(dir, `_locales/${locale}/messages.json`, fail, "default locale messages");
  const sourceLocales = readLocales();
  for (const code of locales) {
    assertFile(dir, `locales/${code}.json`, fail, "runtime locale");
    const bundle = JSON.parse(readFileSync(join(dir, `locales/${code}.json`), "utf8"));
    if (JSON.stringify(bundle) !== JSON.stringify(sourceLocales[code])) fail(`${code}: runtime locale differs from source`);
    assertFile(dir, `locales/content/${code}.json`, fail, "content locale subset");
    const contentSource = JSON.parse(readFileSync(join(root, `extension/locales/content/${code}.json`), "utf8"));
    const contentBuilt = JSON.parse(readFileSync(join(dir, `locales/content/${code}.json`), "utf8"));
    if (JSON.stringify(contentBuilt) !== JSON.stringify(contentSource)) fail(`${code}: content locale subset differs from source`);
    const messages = JSON.parse(readFileSync(join(dir, `_locales/${code}/messages.json`), "utf8"));
    const manifestOnly = JSON.stringify(Object.keys(messages).sort()) === JSON.stringify([...manifestKeys].sort());
    if (!manifestOnly) fail(`${code}: manifest locale must contain exactly three keys`);
    for (const key of manifestKeys) if (messages[key]?.message !== bundle[key]) fail(`${code}.${key}: manifest locale differs from source`);
  }
  // content bundle 不得打包完整中文语言包，也不得把 locales/content/* 暴露为 web_accessible_resources
  const contentScriptText = readFileSync(join(dir, playbackScript), "utf8");
  const contentEnglish = JSON.parse(readFileSync(join(dir, "locales/content/en.json"), "utf8"));
  auditContentLocaleKeys(contentScriptText, sourceLocales.en, contentEnglish, { browser });
  const settingsOnlyMarker = sourceLocales.zh_CN?.settingsTransferTitle;
  if (settingsOnlyMarker && contentScriptText.includes(settingsOnlyMarker)) {
    fail("content-scripts/bilayer.js must not embed the full zh_CN settings locale bundle");
  }
  for (const entry of manifest.web_accessible_resources ?? []) {
    if (entry.resources?.some((resource) => resource.includes("locales/"))) {
      fail("locales/* must not be exposed in web_accessible_resources");
    }
  }
  for (const page of ["settings.html", "onboarding.html", "popup.html"]) {
    assertFile(dir, page, fail, "extension page");
  }

  // 工具栏只打开 popup；Chrome 的 UA 头依赖 declarativeNetRequestWithHostAccess，不得扩到 all_urls。
  if (manifest.action?.default_popup !== "popup.html") fail("action.default_popup must be popup.html");
  if (manifest.action?.onClicked === true) fail("action.onClicked must not be declared alongside the popup");
  if (browser === "chrome") {
    if (!manifest.permissions?.includes("declarativeNetRequestWithHostAccess")) {
      fail("Chrome permissions must include declarativeNetRequestWithHostAccess for the UA header");
    }
  } else if (manifest.permissions?.includes("declarativeNetRequestWithHostAccess")) {
    fail(`${browser}: declarativeNetRequestWithHostAccess is Chrome-only`);
  }
  // 诊断保存面板只存在于 Safari 宿主 App，nativeMessaging 不得进入 Chrome/Firefox 清单。
  if (browser === "safari") {
    if (!manifest.permissions?.includes("nativeMessaging")) {
      fail("Safari permissions must include nativeMessaging for the host save panel");
    }
  } else if (manifest.permissions?.includes("nativeMessaging")) {
    fail(`${browser}: nativeMessaging is Safari-only`);
  }
  for (const forbidden of ["webRequestBlocking", "cookies", "declarativeNetRequest"]) {
    if (manifest.permissions?.includes(forbidden)) fail(`permissions must not include ${forbidden}`);
  }

  // 背景：Chrome/Safari 是 service worker，Firefox 必须是非持久 event page
  const background = manifest.background ?? {};
  if (browser === "firefox") {
    if (!Array.isArray(background.scripts) || background.scripts.length === 0) {
      fail("background.scripts must list the event page scripts");
    }
    if (background.persistent === true) fail("Firefox background must be a non-persistent event page");
    if (background.service_worker) fail("Firefox must not declare a service worker");
    for (const script of background.scripts) assertFile(dir, script, fail, "background script");
  } else {
    if (typeof background.service_worker !== "string" || background.service_worker === "") {
      fail("background.service_worker must be set");
    }
    assertFile(dir, background.service_worker, fail, "service worker");
  }

  auditPlaybackAccess(manifest, { browser, dir, requireEmbed: true, requireOptionalSites: true });
  auditNoExtensionTelemetry([dir], { label: browser, baseDir: dir });
  auditPackagedFonts(root, dir, listFiles(dir).map((file) => relative(dir, file).split(sep).join("/")));
  auditPackagedThirdPartyAssets(root, dir);

  // 页面里的相对 src/href 必须落在产物内
  for (const page of ["settings.html", "onboarding.html", "popup.html"]) {
    const pagePath = join(dir, page);
    const html = readFileSync(pagePath, "utf8");
    for (const [, , , ref] of html.matchAll(/\b(src|href)=(["'])(.*?)\2/g)) {
      // 只校验相对资源：跳过绝对 URL、协议相对、锚点与 data URI
      if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue;
      const target = ref.startsWith("/")
        ? resolve(dir, ref.slice(1).split(/[?#]/)[0])
        : resolve(dirname(pagePath), ref.split(/[?#]/)[0]);
      if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
        fail(`${page} references a missing file: ${ref}`);
      }
    }
  }
}

export function auditHostPermissions(manifest, { browser }) {
  const fail = (message) => {
    throw new Error(`${browser}: ${message}`);
  };

  const required = manifest.host_permissions;
  if (Array.isArray(required)) {
    if (!required.includes(youtubeMatch)) fail("host_permissions must include YouTube");
    const broad = required.find((origin) => origin === "<all_urls>" || origin === "https://*/*");
    if (broad !== undefined) fail(`host_permissions must stay scoped, found ${broad}`);
  }
  for (const [field, expected] of [
    ["host_permissions", requiredHostPermissions],
    ["optional_host_permissions", optionalHostPermissions],
  ]) {
    const values = manifest[field];
    assertAllowedValues(values, expected, field, fail);
    const missing = new Set(expected);
    for (const origin of values) {
      if (!missing.delete(origin)) fail(`${field} contains a duplicate origin: ${origin}`);
    }
    if (missing.size > 0) fail(`${field} missing origins: ${[...missing].join(", ")}`);
  }
  for (const field of ["permissions", "optional_permissions"]) {
    if (!Array.isArray(manifest[field])) continue;
    const host = manifest[field].find((value) => typeof value === "string" &&
      (value === "<all_urls>" || value.includes("://")));
    if (host !== undefined) fail(`${field} must declare host origins in the host permission fields: ${host}`);
  }
}

export function auditPlaybackAccess(manifest, { browser, dir, requireEmbed = false, requireOptionalSites = false }) {
  const fail = (message, code) => {
    const error = new Error(`${browser}: ${message}`);
    if (code !== undefined) error.code = code;
    throw error;
  };

  const { content_scripts: contentScripts, web_accessible_resources: warEntries } = manifest;
  assertManifestEntries(contentScripts, "content_scripts", fail);
  const missingSites = new Set(playbackMatches);
  let embeds = 0;
  let exclusion = false;
  for (const [index, entry] of contentScripts.entries()) {
    const field = `content_scripts[${index}]`;
    if (entry.world === "MAIN") fail(`${field} must not run in the MAIN world`, "STATIC_MAIN_WORLD");
    if (entry.world !== undefined && entry.world !== "ISOLATED") fail(`${field}.world must be ISOLATED when present`);
    const embed = entry.all_frames === true && Array.isArray(entry.matches) &&
      entry.matches.length === embedMatches.size && [...embedMatches].every(match => entry.matches.includes(match));
    if (embed) embeds++;
    assertAllowedValues(entry.matches, embed ? embedMatches : playbackMatches, `${field}.matches`, fail);
    if (entry.run_at !== "document_start") fail(`${field}.run_at must be document_start`);
    for (const flag of ["all_frames", "match_about_blank", "match_origin_as_fallback"]) {
      if (embed && flag === "all_frames") continue;
      if (entry[flag] !== undefined && entry[flag] !== false) fail(`${field}.${flag} must be omitted or false`);
    }
    for (const filter of ["exclude_matches", "include_globs", "exclude_globs"]) {
      const value = entry[filter];
      if (!embed && filter === "exclude_matches" && entry.matches.includes(youtubeMatch) &&
          Array.isArray(value) && value.length === 1 && value[0] === "https://www.youtube.com/embed/*") {
        exclusion = true;
        continue;
      }
      if (value !== undefined && (!Array.isArray(value) || value.length !== 0)) {
        fail(`${field}.${filter} must be omitted or empty`);
      }
    }
    if (!Array.isArray(entry.js) || entry.js.length === 0) fail(`${field} must list scripts`);
    if (entry.css !== undefined && !Array.isArray(entry.css)) fail(`${field}.css must be an array`);
    for (const script of [...entry.js, ...(entry.css ?? [])]) {
      assertFile(dir, script, fail, `${field} resource`);
    }
    if (entry.js.length !== 1 || entry.js[0] !== playbackScript) fail(`${field}.js must list exactly ${playbackScript}`);
    if (entry.css?.length !== 1 || entry.css[0] !== playbackStylesheet) fail(`${field}.css must list exactly ${playbackStylesheet}`);
    if (embed) continue;
    for (const match of new Set(entry.matches)) {
      if (!missingSites.delete(match)) fail(`${field}.matches would inject the playback script more than once on ${match}`);
    }
  }
  if ((requireEmbed || embeds || exclusion) && (embeds !== 1 || !exclusion)) {
    fail("YouTube embeds require one restricted all_frames entry and a matching top-frame exclusion");
  }
  if (missingSites.size > 0) {
    const field = contentScripts.length === 1 ? "content_scripts[0].matches" : "content_scripts matches";
    fail(`${field} missing playback sites: ${[...missingSites].join(", ")}`);
  }

  assertManifestEntries(warEntries, "web_accessible_resources", fail);
  const optionalMatches = [...siteManifest.tedHosts, ...siteManifest.vimeoHosts].map(host => `https://${host}/*`);
  const sharedResources = new Set(["settings.html", "icons/icon-128.png", "assets/*.woff2"]);
  const uiMatches = new Set([...playbackMatches, ...optionalMatches]);
  const missingGrants = new Map([...warResources].map((resource) =>
    [resource, new Set(requireOptionalSites && sharedResources.has(resource) ? uiMatches : playbackMatches)]));
  for (const [index, entry] of warEntries.entries()) {
    const field = `web_accessible_resources[${index}]`;
    const unknownField = Object.keys(entry).find((key) => !warFields.has(key));
    if (unknownField !== undefined) fail(`${field} has an unexpected field: ${JSON.stringify(unknownField)}`);
    if (entry.extension_ids !== undefined) {
      const message = `${field}.extension_ids must be omitted or empty; extension-ID grants are forbidden`;
      if (!Array.isArray(entry.extension_ids)) fail(message);
      if (entry.extension_ids.length > 0) fail(message, "WAR_EXTENSION_ID_GRANT");
    }
    if (entry.use_dynamic_url !== undefined && typeof entry.use_dynamic_url !== "boolean") {
      fail(`${field}.use_dynamic_url must be a boolean`);
    }
    assertAllowedValues(entry.resources, warResources, `${field}.resources`, fail);
    const uiOnly = entry.resources.every(resource => sharedResources.has(resource));
    assertAllowedValues(entry.matches, uiOnly ? uiMatches : playbackMatches, `${field}.matches`, fail);
    for (const resource of entry.resources) {
      for (const match of entry.matches) missingGrants.get(resource).delete(match);
    }
  }
  for (const [resource, matches] of missingGrants) {
    if (matches.size > 0) fail(`web_accessible_resources missing grant for ${resource} on ${[...matches].join(", ")}`);
  }
  for (const bridge of pageBridges) assertFile(dir, bridge, fail, "web accessible resource");
}

/**
 * 播放页只带 locales/content 子集，英文兜底也是同一份子集：脚本里出现、子集里没有的条目会把键名显示给用户。
 * 从构建产物反查，不依赖源码用哪个函数取文案。
 */
export function auditContentLocaleKeys(scriptText, enBundle, contentBundle, { browser }) {
  const known = (bundle, key) => Object.hasOwn(bundle, key) || Object.hasOwn(bundle, `${key}_other`);
  const missing = [...stringLiterals(parse(scriptText, { ecmaVersion: "latest", sourceType: "script" }))]
    .filter((key) => known(enBundle, key) && !known(contentBundle, key) && !contentNonCopyLiterals.has(key))
    .sort();
  if (missing.length > 0) {
    throw new Error(`${browser}: ${playbackScript} uses ${missing.length} locale keys missing from locales/content: ${missing.join(", ")}`);
  }
}

/** 收集字符串值；对象键与成员名只是属性名，不会作为文案条目传给翻译函数。 */
function stringLiterals(program) {
  const values = new Set();
  const pending = [program];
  while (pending.length > 0) {
    const node = pending.pop();
    if (Array.isArray(node)) { pending.push(...node); continue; }
    if (!node || typeof node !== "object") continue;
    if (node.type === "Literal" && typeof node.value === "string") values.add(node.value);
    if (node.type === "TemplateElement" && typeof node.value.cooked === "string") values.add(node.value.cooked);
    for (const [field, child] of Object.entries(node)) {
      if (!child || typeof child !== "object") continue;
      if (field === "key" && node.computed === false) continue;
      pending.push(child);
    }
  }
  return values;
}

function assertManifestEntries(entries, field, fail) {
  if (!Array.isArray(entries) || entries.length === 0) fail(`${field} must be a non-empty array`);
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${field}[${index}] must be an object`);
  }
}

function assertAllowedValues(values, allowed, field, fail) {
  if (!Array.isArray(values) || values.length === 0) fail(`${field} must be a non-empty array`);
  for (const [index, value] of values.entries()) {
    if (typeof value !== "string" || value === "") fail(`${field}[${index}] must be a non-empty string`);
    if (!allowed.has(value)) fail(`${field}[${index}] has an unapproved value: ${JSON.stringify(value)}`);
  }
}

export function auditDistribution(manifest, { browser, dir }) {
  const fail = (message) => {
    throw new Error(`${browser}: ${message}`);
  };

  if (browser === "chrome") {
    if (manifest.minimum_chrome_version !== "111") {
      fail('minimum_chrome_version must be "111"');
    }
  } else if (manifest.minimum_chrome_version !== undefined) {
    fail("minimum_chrome_version must be omitted");
  }
  if (browser === "firefox") {
    const gecko = manifest.browser_specific_settings?.gecko;
    if (gecko?.id !== "bilayer@chinnsenn.com") {
      fail('browser_specific_settings.gecko.id must be "bilayer@chinnsenn.com"');
    }
    if (gecko.strict_min_version !== "140.0") {
      fail('browser_specific_settings.gecko.strict_min_version must be "140.0"');
    }
    const { required, optional } = gecko.data_collection_permissions ?? {};
    const consentCategories = ["authenticationInfo", "websiteContent"];
    if (!Array.isArray(required) || required.length !== consentCategories.length ||
        !consentCategories.every((category) => required.includes(category))) {
      fail("Gecko data_collection_permissions.required must contain exactly authenticationInfo and websiteContent");
    }
    if (optional !== undefined && (!Array.isArray(optional) || optional.length !== 0)) {
      fail("Gecko data_collection_permissions.optional must be omitted or empty");
    }
  } else {
    for (const field of ["browser_specific_settings", "applications"]) {
      if (manifest[field]?.gecko !== undefined || manifest[field]?.gecko_android !== undefined) {
        fail(`${field} must omit Gecko settings`);
      }
    }
  }

  const forbiddenArchivePattern = /\.(?:gz|tgz|zip|bz2|xz|7z|rar|tar|zst|br)$/i;
  for (const file of listFiles(dir)) {
    const relPath = relative(dir, file).split(sep).join("/");
    if (relPath !== "manifest.json" && relPath.endsWith("/manifest.json")) {
      fail(`nested manifest.json is not allowed in extension packages: ${relPath}`);
    }
    if (forbiddenArchivePattern.test(relPath)) {
      fail(`nested compressed file is not allowed in extension packages: ${relPath}`);
    }
  }

  const sourceIcon = "icons/icon-source.png";
  const expectedIcons = Object.fromEntries([16, 32, 48, 96, 128, 256, 512].map((size) => [size, `icons/icon-${size}.png`]));
  if (browser === "safari") {
    expectedIcons[1024] = sourceIcon;
  } else if (statSync(join(dir, sourceIcon), { throwIfNoEntry: false })) {
    fail(`${sourceIcon} must not be included in the build output`);
  }

  const icons = manifest.icons ?? {};
  for (const size of Object.keys(icons)) {
    if (!Object.hasOwn(expectedIcons, size)) fail(`manifest.icons["${size}"] must be omitted`);
  }
  for (const [size, resource] of Object.entries(expectedIcons)) {
    if (icons[size] !== resource) fail(`manifest.icons["${size}"] must reference ${resource}`);
    assertFile(dir, resource, fail, `manifest icon ${size}`);
    const canonicalPath = join("extension", resource);
    if (!readFileSync(join(dir, resource)).equals(readFileSync(join(root, canonicalPath)))) {
      fail(`${resource} bytes differ from ${canonicalPath}`);
    }
  }
}

function assertFile(dir, resource, fail, label) {
  if (typeof resource !== "string" || resource === "" || resource.includes("..") || resource.includes("\0")) {
    fail(`${label} has an invalid path: ${JSON.stringify(resource)}`);
  }
  if (!statSync(join(dir, resource), { throwIfNoEntry: false })?.isFile()) {
    fail(`${label} points at a missing file: ${resource}`);
  }
}

export function auditNoExtensionTelemetry(directories, { label = "extension-source", baseDir = root } = {}) {
  for (const directory of directories) {
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of listTextFiles(directory)) {
      const content = readFileSync(file, "utf8");
      const match = forbiddenTelemetryPattern.exec(content);
      if (match) {
        const relPath = relative(baseDir, file).split(sep).join("/");
        throw new Error(`${label}: forbidden telemetry host ${match[1]} referenced in ${relPath}`);
      }
    }
  }
}

function listTextFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return telemetrySkipDirs.has(entry.name) ? [] : listTextFiles(path);
    const dot = entry.name.lastIndexOf(".");
    const ext = dot === -1 ? "" : entry.name.slice(dot).toLowerCase();
    return telemetryScanExtensions.has(ext) ? [path] : [];
  });
}

function listFiles(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}
