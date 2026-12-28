// [INPUT]: 依赖字幕来源策略、设置和播放会话。
// [OUTPUT]: 验证第一轨、第二轨、站点译文与 AI 来源选择。
// [POS]: 播放字幕来源的策略测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { resolveSubtitles, languageMatches, effectiveAiTarget } from "../../extension/src/subtitleSourcePolicy";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { createPlaybackSession, reducePlaybackSession } from "../../extension/src/content/playbackSession";
const track = (key, language, origin = "human") => ({ key, language, origin, format:"text", type:origin, label:key });
function resolve(tracks, overrides = {}, sessionOverrides = {}, configured = true) {
  const settings = {...createDefaultSettings("zh-CN"),...overrides};
  const session = {...createPlaybackSession({mediaId:"netflix:42",contextKey:"ctx"},settings),...sessionOverrides};
  session.nativeSelection={...session.nativeSelection,state:"selected",trackKey:"first",recommendedTrackKey:null};
  return resolveSubtitles(settings,session,tracks,configured);
}
const first=track("first","ja"), human=track("human","zh-Hans"), asr=track("asr","zh-Hans","asr");
const translated={...track("machine","zh-Hans","site-translation"),baseTrackKey:"first"};
test("auto ranks target human, target ASR, site translation, then AI",()=>{
  assert.equal(resolve([first,human,asr,translated]).secondTrack.key,"human");
  assert.equal(resolve([first,asr,translated]).secondTrack.key,"asr");
  const ai=resolve([first,translated],{secondSubtitle:{kind:"ai"}});assert.equal(ai.second.source.kind,"ai");assert.equal(ai.placeholder.key,"machine");
  assert.equal(resolve([first,asr,translated],{},{},false).secondTrack.key,"asr");
  assert.equal(resolve([first,translated],{},{},false).secondTrack.key,"machine");
});
test("platform translations follow the first source unless a different track is explicitly selected", () => {
  const other = { ...translated, key: "other-zh", baseTrackKey: "other" };
  const tracks = [track("other", "pt-BR"), other, first, translated];
  for (const kind of ["auto", "native"]) {
    assert.equal(resolve(tracks, { secondSubtitle: { kind } }).secondTrack.key, translated.key);
    assert.equal(resolve([...tracks, human], { secondSubtitle: { kind } }).secondTrack.key, human.key);
  }
  assert.equal(resolve(tracks, { secondSubtitle: { kind: "track", trackKey: other.key } }).secondTrack.key, other.key);
  const fromTranslated = [{...first, origin: "site-translation", language: "en", baseTrackKey: "ja"},
    track("ja", "ja"), other, { ...translated, baseTrackKey: "ja" }];
  assert.equal(resolve(fromTranslated).secondTrack.key, translated.key);
});
test("explicit AI remains selectable alongside a target human track and missing provider",()=>{
  const value=resolve([first,human],{secondSubtitle:{kind:"ai"}},{},false);
  assert.equal(value.second.source.kind,"ai");assert.equal(value.second.reason,"providerMissing");
});
test("actual AI source uses language human then ASR then first, and machine first resolves base",()=>{
  const en=track("en","en");
  assert.equal(resolve([first,en],{aiSource:{kind:"language",language:"en"}}).aiSource.key,"en");
  const missing=resolve([first],{aiSource:{kind:"language",language:"en"}});assert.equal(missing.aiSource.key,"first");assert.equal(missing.aiSourceFallsBackToFirst,true);
  const machineFirst={...translated,key:"first",baseTrackKey:"base"};
  assert.equal(resolve([machineFirst,track("base","en")],{secondSubtitle:{kind:"ai"}}).aiSource.key,"base");
});
test("only image source is unavailable; image targets never compete with text",()=>{
  const value=resolve([{...first,format:"image"},human],{secondSubtitle:{kind:"ai"}});
  assert.equal(value.aiSource,null);assert.equal(value.second.reason,"sourceNotText");
  assert.equal(resolve([first,{...human,format:"image"},asr],{},{},false).secondTrack.key,"asr");
});
test("missing explicit canonical track stays selected and does not alter defaults",()=>{
  const settings={secondSubtitle:{kind:"auto"}};
  const choice={kind:"track",trackKey:"gone"};
  const value=resolve([first,human],settings,{secondOverride:choice});
  assert.equal(value.secondMissing,true);assert.equal(value.secondTrack,null);
  assert.deepEqual(value.second,{source:{kind:"none"},status:"unavailable",reason:"secondMissing"});
  assert.deepEqual(value.secondChoice,choice);assert.deepEqual(settings.secondSubtitle,{kind:"auto"});
});
test("same language auto is one row; simplified/traditional Chinese remain distinct",()=>{
  assert.equal(resolve([track("first","zh-Hans")]).second.source.kind,"none");
  assert.equal(languageMatches("zh-TW","zh-Hans"),false);assert.equal(languageMatches("zh-Hant","zh-HK"),true);assert.equal(languageMatches("en-GB","en-US"),true);
});
test.each([["zh-Hans-TW", "zh-Hans", "zh-Hant"], ["zh-Hant-CN", "zh-Hant", "zh-Hans"]])(
  "explicit Chinese script selects the matching native track ahead of region: %s",
  (language, target, otherScript) => {
    const nativeTrack = track("native", language);
    const value = resolve([first, nativeTrack], { myLanguage: target });
    assert.deepEqual(value.second.source, { kind: "track", key: "native", language });
    assert.equal(languageMatches(language, otherScript), false);
    assert.equal(resolve([first, nativeTrack], { myLanguage: otherScript }).second.source.kind, "ai");
  },
);
test("session exact AI source and second override do not change defaults",()=>{
  const value=resolve([first,human,track("en","en")],{secondSubtitle:{kind:"ai"}},{aiSourceOverride:{kind:"track",trackKey:"en"},secondOverride:{kind:"off"}});
  assert.equal(value.aiSource.key,"en");assert.equal(value.second.source.kind,"none");
});
test("explicit per-video AI source loss leaves the second row blank and does not fall back", () => {
  const value = resolve([first], { secondSubtitle: { kind: "ai" } }, { aiSourceOverride: { kind: "track", trackKey: "gone" } });
  assert.equal(value.aiSource, null);
  assert.equal(value.aiSourceFallsBackToFirst, false);
  assert.deepEqual(value.second, { source: { kind: "ai", language: "zh-Hans" }, status: "unavailable", reason: "sourceUnavailable" });
  assert.equal(value.secondTrack, null);
});

test("native default prefers human over ASR in the common target language", () => {
  const french = track("fr-human", "fr");
  const frenchAsr = track("fr-asr", "fr", "asr");
  const settings = { myLanguage: "fr", secondSubtitle: { kind: "native" } };
  const value = resolve([first, human, frenchAsr, french], settings);
  assert.equal(value.secondTrack?.key, "fr-human");
  assert.equal(value.secondMissing, false);
  assert.equal(value.targetLanguage, "fr");
  assert.deepEqual(settings.secondSubtitle, { kind: "native" });
});

test("native default uses target ASR before configured AI", () => {
  const frenchAsr = track("fr-asr", "fr", "asr");
  const value = resolve([first, human, frenchAsr], {
    myLanguage: "fr", secondSubtitle: { kind: "native" },
  });
  assert.equal(value.secondTrack?.key, "fr-asr");
  assert.equal(value.secondMissing, false);
});

test("native default includes matching site translation without invoking AI", () => {
  const frenchTranslation = { ...track("fr-machine", "fr", "site-translation"), baseTrackKey: "first" };
  const value = resolve([first, human, frenchTranslation], { myLanguage: "fr", secondSubtitle: { kind: "native" } });
  assert.equal(value.secondMissing, false);
  assert.deepEqual(value.second.source, { kind: "track", key: "fr-machine", language: "fr" });
  assert.equal(value.secondTrack?.key, "fr-machine");
});

test.each([asr, translated])("approved second modes: Auto uses matching platform %s before configured AI", (platform) => {
  const value = resolve([first, platform]);
  assert.deepEqual(value.second.source, { kind: "track", key: platform.key, language: "zh-Hans" });
});

test("approved second modes: Auto without platform captions or provider exposes AI service need", () => {
  const value = resolve([first], {}, {}, false);
  assert.deepEqual(value.second, { source: { kind: "ai", language: "zh-Hans" }, status: "unavailable", reason: "providerMissing" });
});

test("approved second modes: Native uses My language", () => {
  const french = track("fr", "fr");
  const value = resolve([first, human, french], { secondSubtitle: { kind: "native" } });
  assert.deepEqual(value.second.source, { kind: "track", key: "human", language: "zh-Hans" });
});

test("approved second modes: missing Native stays unavailable rather than invoking Auto or AI", () => {
  const value = resolve([first], { secondSubtitle: { kind: "native" } });
  assert.deepEqual(value.second, { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" });
  assert.equal(value.secondMissing, true);
});

test("approved second modes: inherited session observes the latest global mode", () => {
  const settings = { ...createDefaultSettings("zh-CN"), secondSubtitle: { kind: "off" } };
  const session = createPlaybackSession({ mediaId: "netflix:42", contextKey: "ctx" }, settings);
  session.nativeSelection = { ...session.nativeSelection, state: "selected", trackKey: "first" };
  settings.secondSubtitle = { kind: "auto" };
  assert.deepEqual(resolveSubtitles(settings, session, [first, human], true).second.source,
    { kind: "track", key: "human", language: "zh-Hans" });
});

test.each(["auto", "native", "ai"])("common target override is honored by %s without changing My language", (kind) => {
  const french = track("fr", "fr");
  const value = resolve([first, human, french], { secondSubtitle: { kind } }, { targetLanguageOverride: "fr" });
  assert.equal(value.targetLanguage, "fr");
  assert.deepEqual(value.secondChoice, { kind });
  assert.deepEqual(value.second.source, kind === "ai" ? { kind: "ai", language: "fr" } : { kind: "track", key: "fr", language: "fr" });
});

test("canonical track pins survive changed metadata and reject a replacement key", () => {
  const choice = { kind: "track", trackKey: "pinned" };
  const original = { ...track("pinned", "fr"), label: "original" };
  const changed = { ...original, language: "en", label: "changed", type: "asr", origin: "asr" };
  assert.equal(resolve([first, changed], {}, { secondOverride: choice }).secondTrack?.key, "pinned");
  const replacement = { ...original, key: "replacement" };
  const missing = resolve([first, replacement], {}, { secondOverride: choice });
  assert.deepEqual(missing.secondChoice, choice);
  assert.equal(missing.secondTrack, null);
  assert.equal(missing.second.reason, "secondMissing");
});

test("first subtitle loss preserves the chosen mode or pin without supplying AI input", () => {
  const choice = { kind: "track", trackKey: "pinned" };
  const settings = createDefaultSettings("zh-CN");
  const session = { ...createPlaybackSession({ mediaId: "netflix:42", contextKey: "ctx" }, settings), secondOverride: choice };
  const value = resolveSubtitles(settings, session, [human], true);
  assert.deepEqual(value.secondChoice, choice);
  assert.equal(value.second.reason, "firstMissing");
  assert.equal(value.aiSource, null);
});

test("one override survives same-media rebuild but leaving playback resets inheritance", () => {
  const settings = createDefaultSettings("zh-CN");
  let session = createPlaybackSession({ mediaId: "netflix:42", contextKey: "ctx" }, settings);
  session = reducePlaybackSession(session, { type: "secondSubtitle", value: { kind: "track", trackKey: "pinned" } });
  settings.secondSubtitle = { kind: "off" };
  session = reducePlaybackSession(session, { type: "enter", identity: { mediaId: "netflix:42", contextKey: "rebuilt" }, defaults: settings });
  assert.deepEqual(resolveSubtitles(settings, session, [], true).secondChoice, { kind: "track", trackKey: "pinned" });
  session = reducePlaybackSession(session, { type: "leave" });
  session = reducePlaybackSession(session, { type: "enter", identity: { mediaId: "netflix:42", contextKey: "new" }, defaults: settings });
  assert.deepEqual(resolveSubtitles(settings, session, [], true).secondChoice, { kind: "off" });
});

test("effectiveAiTarget inherits myLanguage by default and overrides only AI output", () => {
  assert.equal(effectiveAiTarget("zh-Hans", "inherit"), "zh-Hans");
  assert.equal(effectiveAiTarget("zh-Hans", undefined), "zh-Hans");
  assert.equal(effectiveAiTarget("zh-Hans", "en"), "en");

  const autoWithNative = resolve([first, human], { myLanguage: "zh-Hans", aiTargetLanguage: "en" });
  assert.equal(autoWithNative.targetLanguage, "zh-Hans");
  assert.equal(autoWithNative.secondTrack?.key, "human", "aiTargetLanguage 覆盖不得改变平台轨匹配");
  assert.equal(autoWithNative.aiTargetLanguage, "en");

  const autoNeedsAi = resolve([first], { myLanguage: "zh-Hans", aiTargetLanguage: "en" });
  assert.equal(autoNeedsAi.targetLanguage, "zh-Hans");
  assert.equal(autoNeedsAi.aiTargetLanguage, "en");
  assert.deepEqual(autoNeedsAi.second.source, { kind: "ai", language: "en" });
});

test("changing myLanguage updates AI target when inheriting and leaves explicit override intact", () => {
  const inheritedZh = resolve([first], { myLanguage: "zh-Hans", aiTargetLanguage: "inherit", secondSubtitle: { kind: "ai" } });
  const inheritedFr = resolve([first], { myLanguage: "fr", aiTargetLanguage: "inherit", secondSubtitle: { kind: "ai" } });
  assert.equal(inheritedZh.second.source.language, "zh-Hans");
  assert.equal(inheritedFr.second.source.language, "fr");

  const overriddenZh = resolve([first], { myLanguage: "zh-Hans", aiTargetLanguage: "en", secondSubtitle: { kind: "ai" } });
  const overriddenFr = resolve([first], { myLanguage: "fr", aiTargetLanguage: "en", secondSubtitle: { kind: "ai" } });
  assert.equal(overriddenZh.second.source.language, "en");
  assert.equal(overriddenFr.second.source.language, "en");
  assert.equal(overriddenFr.targetLanguage, "fr");
});
