// [INPUT]: 设置读模型与备份转移合同。
// [OUTPUT]: 验证站点偏好补缺、导入白名单与非秘密设置往返。
// [POS]: 持久设置转移回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createContentSettings, createDefaultSettings, withDefaults } from "../../extension/src/settingsDefaults.ts";
import * as transfer from "../../extension/src/settingsTransfer.ts";

it("settings and content fill missing built-in sites and retain only explicit optional preferences", () => {
  for (const read of [withDefaults, createContentSettings]) {
    const stored = { sites: { youtube: false, ted: true, unknown: true, netflix: "false" } };
    assert.deepEqual(read(stored, "en").sites, { netflix: true, youtube: false, bilibili: true, ted: true });
    assert.deepEqual(read({ sites: { ted: false } }, "en").sites, { netflix: true, youtube: true, bilibili: true, ted: false });
    assert.deepEqual(read({ sites: {} }, "en").sites, { netflix: true, youtube: true, bilibili: true });
  }
});

function sampleSettingsWithSecrets() {
  return {
    ...createDefaultSettings("zh-CN"),
    enabled: false,
    myLanguage: "ja",
    aiTargetLanguage: "zh-Hans",
    aiSource: { kind: "language", language: "en" },
    secondSubtitle: { kind: "ai" },
    firstSubtitleOnTop: false,
    translationOnly: true,
    aiJapaneseRuby: true,
    sites: { netflix: true, youtube: false, bilibili: true },
    advancedDiagnostics: true,
    aiProviderId: "prov-main",
    providers: [
      {
        id: "prov-main",
        name: "OpenAI",
        templateId: "openai",
        endpoint: "https://api.openai.com/v1/chat/completions",
        apiKind: "chat_completions",
        streamMode: "auto",
        credential: "sk-live-secret-999999",
        model: "gpt-4.1-mini",
        headers: [{ name: "X-Custom-Token", value: "header-secret-value-888" }],
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      },
    ],
    aiContextCount: 3,
    aiStyleGuide: "Keep tone natural.",
    aiWaitForFirstSubtitle: false,
    aiCacheMode: "local",
    aiCacheRetentionDays: 90,
    aiCacheMaxMiB: 512,
    primaryFontSize: 30,
    secondaryFontSize: 32,
    primaryCenterY: 60,
    secondaryCenterY: 82,
    primaryFontFamily: "serif",
    secondaryFontFamily: "rounded",
    primaryFontWeight: 600,
    secondaryFontWeight: 800,
    primaryTextColor: "#F5F5F5",
    secondaryTextColor: "#FFD166",
    primaryTextOpacity: 95,
    secondaryTextOpacity: 90,
    primaryStrokeWidth: 2,
    secondaryStrokeWidth: 1.5,
    primaryStrokeColor: "#111111",
    secondaryStrokeColor: "#222222",
    primaryBackgroundColor: "#000000",
    secondaryBackgroundColor: "#101820",
    primaryBackgroundOpacity: 70,
    secondaryBackgroundOpacity: 50,
    primaryLineHeight: 1.35,
    secondaryLineHeight: 1.25,
    primaryMaxWidth: 80,
    secondaryMaxWidth: 90,
    uiLanguage: "en",
    onboardingCompleted: true,
    guidance: {
      entrySeen: true,
      settingsSeen: true,
      panelSeen: false,
      aiPromptCount: 2,
      aiPromptDismissed: false,
      aiCostAcknowledged: true,
    },
  };
}

describe("settingsTransfer", () => {
  it("exports all non-secret settings with schemaVersion 1 and never leaks providers, credentials, or headers", () => {
    const source = sampleSettingsWithSecrets();
    const text = transfer.serializeNonSecretSettings(source, new Date("2026-12-06T12:34:56.000Z"));
    assert.equal(text.includes("sk-live-secret-999999"), false);
    assert.equal(text.includes("header-secret-value-888"), false);
    assert.equal(text.includes("X-Custom-Token"), false);
    assert.equal(text.includes("\"providers\""), false);

    const parsed = JSON.parse(text);
    assert.equal(parsed.format, "bilayer-settings");
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.exportedAt, "2026-12-06T12:34:56.000Z");
    assert.equal(Object.hasOwn(parsed.settings, "providers"), false);

    const imported = transfer.parseAndValidateSettingsImport(text);
    assert.equal(imported.ok, true);
    const { providers: _omitted, ...expectedNonSecret } = source;
    assert.deepEqual(imported.settings, expectedNonSecret);
  });

  it.each([false, true])("roundtrips glossary enabled=%s but never backs up per-work terms", (enabled) => {
    const source = {
      ...sampleSettingsWithSecrets(), aiGlossaryEnabled: enabled,
      glossary: { workId: "wikidata:Q45", entries: [{ entityId: "Q17", names: { ko: { label: "PRIVATE_GLOSSARY_LABEL", source: "user" } } }] },
    };
    const serialized = transfer.serializeNonSecretSettings(source, new Date("2026-12-06T12:34:56.000Z"));
    const exported = JSON.parse(serialized);
    assert.equal(exported.settings.aiGlossaryEnabled, enabled);
    assert.equal(Object.hasOwn(exported.settings, "glossary"), false);
    assert.equal(serialized.includes("PRIVATE_GLOSSARY_LABEL"), false);
    const imported = transfer.parseAndValidateSettingsImport(serialized);
    assert.equal(imported.ok, true);
    assert.equal(imported.settings.aiGlossaryEnabled, enabled);
    const prepared = transfer.prepareImportedSettingsUpdate(imported.settings, []);
    assert.equal(prepared.update.aiGlossaryEnabled, enabled);
    assert.equal(Object.hasOwn(prepared.update, "glossary"), false);
  });

  it("formats deterministic export filenames", () => {
    const filename = transfer.settingsExportFilename(new Date("2026-12-06T09:08:07.000Z"));
    assert.equal(filename, "bilayer-settings-2026-12-06-09-08-07.json");
  });

  it("rejects malformed JSON, unsupported versions, secret fields, unknown keys, and invalid values without partial output", () => {
    const valid = transfer.exportNonSecretSettings(sampleSettingsWithSecrets());

    assert.deepEqual(transfer.parseAndValidateSettingsImport("{not json"), {
      ok: false,
      errorCode: "invalid_json",
    });

    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({ ...valid, schemaVersion: 2 })).errorCode,
      "unsupported_version",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({ ...valid, format: "other" })).errorCode,
      "invalid_structure",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({ ...valid, providers: [] })).errorCode,
      "contains_secrets",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, providers: [] },
      })).errorCode,
      "contains_secrets",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, unknownSetting: true },
      })).errorCode,
      "unknown_key",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        extraRootField: 123,
      })).errorCode,
      "unknown_key",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, secondSubtitle: { kind: "track", trackKey: "en:1" } },
      })).errorCode,
      "invalid_value",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, primaryFontSize: 999 },
      })).errorCode,
      "invalid_value",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, primaryTextColor: "red" },
      })).errorCode,
      "invalid_value",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, sites: { netflix: true, hulu: true } },
      })).errorCode,
      "invalid_value",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, aiStyleGuide: "a".repeat(2001) },
      })).errorCode,
      "invalid_value",
    );
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        settings: { ...valid.settings, guidance: { ...valid.settings.guidance, aiPromptCount: 5 } },
      })).errorCode,
      "invalid_value",
    );
  });

  it("handles aiProviderId safely when preparing storage updates", () => {
    const imported = { enabled: true, aiProviderId: "prov-main", primaryFontSize: 26 };

    const matched = transfer.prepareImportedSettingsUpdate(imported, [{ id: "prov-main" }]);
    assert.equal(matched.skippedProviderId, false);
    assert.equal(matched.update.aiProviderId, "prov-main");
    assert.equal(Object.hasOwn(matched.update, "providers"), false);

    const missing = transfer.prepareImportedSettingsUpdate(imported, [{ id: "other-prov" }]);
    assert.equal(missing.skippedProviderId, true);
    assert.equal(Object.hasOwn(missing.update, "aiProviderId"), false);
    assert.equal(missing.update.primaryFontSize, 26);

    const empty = transfer.prepareImportedSettingsUpdate({ enabled: true, aiProviderId: "" }, []);
    assert.equal(empty.skippedProviderId, false);
    assert.equal(Object.hasOwn(empty.update, "aiProviderId"), false);
  });
});
