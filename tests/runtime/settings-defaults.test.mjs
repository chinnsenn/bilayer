// [INPUT]: 依赖共享默认值与后台设置。
// [OUTPUT]: 验证初始设置与服务选择。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  CACHE_DEFAULTS,
  CACHE_RANGES,
  DEFAULT_GUIDANCE,
  DEFAULT_MODEL_PARAMETERS,
  DEFAULT_SETTINGS,
  DEFAULT_TRANSLATION_PROMPT,
  INSTALL_SEED,
  NUMBER_RANGES,
  STYLE_ROLE_SUFFIXES,
  TARGET_LANGUAGE_CODES,
  createDefaultSettings,
  createContentSettings,
  normalizeAiTargetLanguage,
  normalizeStoredStyleGuide,
  resolveTranslationStyleGuide,
  withDefaults
} from "../../extension/src/settingsDefaults";
import { createBackgroundSettings } from "../../extension/src/background/background_settings";
test("fresh settings contain no AI service or current selection", () => {
  const settings = createDefaultSettings("en");
  assert.deepEqual(settings.providers, []);
  assert.equal(settings.aiProviderId, "");
});
test("unconfigured and legacy stored styles resolve to the same default instruction", () => {
  const legacy = "你是一位专业的影视字幕翻译员，也是目标语言的母语使用者。保留人名、专有名词和既有译名；结合上下文处理代词、时态、人物关系和语气。使用自然、简洁、适合屏幕阅读的字幕表达，不添加解释、注释或额外说明。";
  for (const saved of [undefined, null, "", "  ", DEFAULT_TRANSLATION_PROMPT, ` ${legacy} `]) {
    assert.equal(normalizeStoredStyleGuide(saved), "");
    assert.equal(resolveTranslationStyleGuide(saved), DEFAULT_TRANSLATION_PROMPT);
  }
  const custom = `${legacy} 保持口语化。`;
  assert.equal(resolveTranslationStyleGuide(custom), custom);
});

test("installation keeps missing and explicitly empty provider lists empty", async () => {
  for (const stored of [{}, { providers: [], aiProviderId: "" }]) {
    const writes = [];
    const settings = createBackgroundSettings({ runtime: {
      i18n: { getUILanguage: () => "ja-JP" },
      runtime: { getURL: (path) => `extension://${path}` },
      storage: { local: {
        // Chrome 的 get(keys) 只回已存在的键；替身回默认值会掩盖整包回写。
        get: (keys, reply) => reply(Object.fromEntries(keys
          .filter((key) => Object.hasOwn(stored, key))
          .map((key) => [key, stored[key]]))),
        set: (value, callback) => { writes.push(value); callback?.(); },
      } },
    } });
    await settings.onInstalled({ reason: "install" });
    assert.equal(writes.length, 2);
    // schema 标记与用户设置补缺是两个独立写入。
    const settingWrite = writes.find((value) => !Object.hasOwn(value, "storageSchemaVersion"));
    const merged = { ...stored, ...settingWrite };
    assert.deepEqual(merged.providers, []);
    assert.equal(merged.aiProviderId, "");
    assert.equal(merged.myLanguage, "ja");
  }
});
test("installation only fills missing defaults and never rewrites saved values", async () => {
  // Chrome 的 get(keys) 只回已存在的键；替身必须同样只回已存在项，否则掩盖整包回写。
  const saved = {
    myLanguage: "de",
    onboardingCompleted: true,
    providers: [{ id: "openai", credential: "saved-secret" }],
    guidance: { ...DEFAULT_GUIDANCE, entrySeen: true },
  };
  const writes = [];
  const settings = createBackgroundSettings({ runtime: {
    i18n: { getUILanguage: () => "ja-JP" },
    runtime: { getURL: (path) => `extension://${path}` },
    tabs: { create: (options) => writes.push(options) },
    storage: { local: {
      get: (keys, callback) => callback(Object.fromEntries(keys
        .filter((key) => Object.hasOwn(saved, key))
        .map((key) => [key, saved[key]]))),
      set: (value, callback) => { writes.push(value); callback?.(); },
    } },
  } });
  const pending = settings.onInstalled({ reason: "update" });
  saved.guidance = { ...DEFAULT_GUIDANCE, entrySeen: true, settingsSeen: true };
  saved.providers = [{ id: "openai", credential: "newer-secret" }];
  await pending;
  const write = writes.find((entry) => entry && typeof entry === "object" && !("url" in entry) && !Object.hasOwn(entry, "storageSchemaVersion"));
  assert.equal(Object.hasOwn(write, "guidance"), false, "an installation write must never resurrect stale guidance");
  assert.equal(Object.hasOwn(write, "providers"), false, "an installation write must never resurrect stale credentials");
  assert.equal(Object.hasOwn(write, "myLanguage"), false, "saved values are never rewritten");
  assert.equal(write.onboardingCompleted, undefined);
  assert.equal(write.enabled, true, "only genuinely missing defaults are filled");
  assert.equal(write.myLanguage, undefined);
});

test("installation opens onboarding only on a real first install", async () => {
  const opened = [];
  const settings = createBackgroundSettings({ runtime: {
    i18n: { getUILanguage: () => "en-US" },
    runtime: { getURL: (path) => `extension://${path}` },
    tabs: { create: (options) => opened.push(options) },
    storage: { local: { get: (keys, callback) => callback({}), set: (_value, callback) => callback?.() } },
  } });
  await settings.onInstalled({ reason: "update" });
  assert.equal(opened.length, 0, "an update must not reopen onboarding");
  await settings.onInstalled({ reason: "install" });
  assert.deepEqual(opened, [{ url: "extension://onboarding.html" }]);
});

test("browser interface language chooses the initial subtitle language",()=>{
  for(const [input,wanted] of [["zh-TW","zh-Hant"],["zh-HK","zh-Hant"],["zh-MO","zh-Hant"],["zh-Hans-TW","zh-Hans"],["zh-CN","zh-Hans"],["pt-PT","pt-BR"],["ja-JP","ja"],["de-DE","de"],["xx-XX","en"]]) {
    assert.equal(createDefaultSettings(input).myLanguage,wanted);
    assert.equal(withDefaults({},input).myLanguage,wanted);
  }
});
test("persisted language remains stable when browser or interface language changes",()=>{
  assert.equal(withDefaults({myLanguage:"ja",uiLanguage:"en"},"zh-CN").myLanguage,"ja");
  assert.equal(withDefaults({myLanguage:"zh-Hant",uiLanguage:"zh_CN"},"en-US").myLanguage,"zh-Hant");
});
test("known false and zero values survive reads; unknown old settings are ignored",()=>{
  const input={enabled:false,translationOnly:false,aiContextCount:0,aiRole:"primary",aiSourceMode:"independent",fontSize:80,episodeId:"42",custom:1};
  const result=withDefaults(input,"ja-JP");
  assert.equal(result.enabled,false);assert.equal(result.aiContextCount,0);
  for(const key of ["aiRole","aiSourceMode","fontSize","episodeId","custom"]) assert.equal(Object.hasOwn(result,key),false);
  assert.equal(input.fontSize,80);
});
test("module and every exported table are frozen",()=>{
  // 0.8.1 settings-defaults.test.mjs:19
  const tables = {
    DEFAULT_SETTINGS, INSTALL_SEED, CACHE_DEFAULTS, CACHE_RANGES, NUMBER_RANGES,
    STYLE_ROLE_SUFFIXES, TARGET_LANGUAGE_CODES, DEFAULT_MODEL_PARAMETERS,
    DEFAULT_GUIDANCE
  };
  for(const [name, table] of Object.entries(tables)) assert.ok(Object.isFrozen(table), `${name} must be frozen`);
  // 旧表是扁平标量，顶层冻结即深度冻结；新默认值含嵌套对象，逐层保持同一不变量。
  for(const key of ["providers", "sites", "guidance", "aiSource", "secondSubtitle"]){
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS[key]), `DEFAULT_SETTINGS.${key} must be frozen`);
  }
  assert.throws(()=>{ DEFAULT_SETTINGS.enabled = false; }, TypeError);
  assert.throws(() => { DEFAULT_SETTINGS.providers.push({ id: "custom" }); }, TypeError);
  assert.throws(()=>{ DEFAULT_SETTINGS.guidance.entrySeen = true; }, TypeError);
});
test("the default prompt stays identical to the translation contract",()=>{
  // 0.8.1 settings-defaults.test.mjs:59
  // 新合同里空串即“跟随当前默认提示词”，因此持久默认值不必复制提示正文。
  assert.equal(createDefaultSettings("en").aiStyleGuide, "");
  assert.equal(withDefaults({}, "en").aiStyleGuide, "");
});
test("independent default instances do not share mutable provider, guidance or source objects",()=>{
  const first=createDefaultSettings("en"),next=createDefaultSettings("en");
  first.providers.push({ id: "custom" });
  first.sites.netflix=false;first.guidance.entrySeen=true;first.secondSubtitle.kind="off";
  assert.deepEqual(next.providers, []);
  assert.equal(next.sites.netflix,true);assert.equal(next.guidance.entrySeen,false);assert.equal(next.secondSubtitle.kind,"auto");
});

test("root storage normalization removes legacy native fields without rewriting language or credentials", () => {
  const input = { myLanguage: "zh-Hans", secondSubtitle: { kind: "native", language: "zh-Hant", preference: "legacy" }, providers: [{ credential: "synthetic-secret" }] };
  const complete = withDefaults(input, "en");
  assert.deepEqual(complete.secondSubtitle, { kind: "native" });
  assert.equal(complete.myLanguage, "zh-Hans");
  assert.equal(complete.providers, input.providers);
  const safe = createContentSettings(input, "en");
  assert.deepEqual(safe.secondSubtitle, { kind: "native" });
  assert.equal(safe.myLanguage, "zh-Hans");
  assert.equal(Object.hasOwn(safe, "providers"), false);
  assert.equal(input.secondSubtitle.language, "zh-Hant", "归一不能修改输入存储对象");
});

test.each(["auto", "native", "ai", "off"])("both root readers return only the %s mode", (kind) => {
  const input = { secondSubtitle: { kind, unwanted: true } };
  assert.deepEqual(withDefaults(input).secondSubtitle, { kind });
  assert.deepEqual(createContentSettings(input, "en").secondSubtitle, { kind });
});

test("both root readers reject a per-video canonical track as a global default", () => {
  const input = { secondSubtitle: { kind: "track", trackKey: "fr" }, myLanguage: "ja" };
  assert.deepEqual(withDefaults(input).secondSubtitle, { kind: "auto" });
  assert.deepEqual(createContentSettings(input, "en").secondSubtitle, { kind: "auto" });
  assert.equal(withDefaults(input).myLanguage, "ja");
});

test("aiTargetLanguage defaults to inherit, normalizes invalid values, and backfills without touching myLanguage", async () => {
  assert.equal(DEFAULT_SETTINGS.aiTargetLanguage, "inherit");
  assert.equal(createDefaultSettings("zh-CN").aiTargetLanguage, "inherit");
  assert.equal(normalizeAiTargetLanguage(undefined), "inherit");
  assert.equal(normalizeAiTargetLanguage("inherit"), "inherit");
  assert.equal(normalizeAiTargetLanguage("  en  "), "en");
  assert.equal(normalizeAiTargetLanguage("zh-Hant"), "zh-Hant");
  assert.equal(normalizeAiTargetLanguage("not valid!"), "inherit");
  assert.equal(withDefaults({ myLanguage: "ja" }).aiTargetLanguage, "inherit");
  assert.equal(createContentSettings({ myLanguage: "ja", aiTargetLanguage: "en" }, "zh-CN").aiTargetLanguage, "en");
  assert.equal(createContentSettings({ myLanguage: "ja", aiTargetLanguage: "bad value" }, "zh-CN").aiTargetLanguage, "inherit");

  const stored = { storageSchemaVersion: 2, myLanguage: "ja" };
  const runtime = {
    i18n: { getUILanguage: () => "zh-CN" },
    runtime: { lastError: null, getURL: (path) => `chrome-extension://id/${path}` },
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : Object.keys(keys);
          cb(Object.fromEntries(list.filter((k) => k in stored).map((k) => [k, stored[k]])));
        },
        set(values, cb) {
          Object.assign(stored, values);
          cb();
        },
      },
    },
  };
  await createBackgroundSettings({ runtime }).onInstalled({ reason: "update" });
  assert.equal(stored.aiTargetLanguage, "inherit");
  assert.equal(stored.myLanguage, "ja", "补缺 aiTargetLanguage 不得改写既有 myLanguage");
});
