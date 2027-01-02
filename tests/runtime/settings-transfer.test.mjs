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
      localCachePromptPending: false,
    },
  };
}

describe("settingsTransfer", () => {
  it("exports schemaVersion 2 with sanitized services inside settings.providers and never leaks secrets", () => {
    const source = sampleSettingsWithSecrets();
    const text = transfer.serializeNonSecretSettings(source, new Date("2026-12-06T12:34:56.000Z"));
    assert.equal(text.includes("sk-live-secret-999999"), false);
    assert.equal(text.includes("header-secret-value-888"), false);
    assert.equal(text.includes("X-Custom-Token"), false);

    const parsed = JSON.parse(text);
    assert.equal(parsed.format, "bilayer-settings");
    assert.equal(parsed.schemaVersion, 2);
    assert.equal(parsed.exportedAt, "2026-12-06T12:34:56.000Z");
    assert.equal(Object.hasOwn(parsed, "providers"), false, "providers must live inside settings so v0.4.0 reports unsupported_version");
    assert.deepEqual(parsed.settings.providers, [
      {
        id: "prov-main",
        name: "OpenAI",
        templateId: "openai",
        endpoint: "https://api.openai.com/v1/chat/completions",
        apiKind: "chat_completions",
        streamMode: "auto",
        model: "gpt-4.1-mini",
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
        credentialRedacted: true,
        hadCustomHeaders: true,
      },
    ]);

    const imported = transfer.parseAndValidateSettingsImport(text);
    assert.equal(imported.ok, true);
    const { providers: _omitted, ...expectedNonSecret } = source;
    assert.deepEqual(imported.settings, expectedNonSecret);
    assert.deepEqual(imported.providers, parsed.settings.providers);
    assert.deepEqual(imported.skippedSites, []);
  });

  it("imports v1 backups, skips unknown sites and fills missing guidance fields", () => {
    const v1 = {
      format: "bilayer-settings",
      schemaVersion: 1,
      settings: {
        enabled: true,
        sites: { netflix: true, futureVideoSite: true },
        guidance: { entrySeen: true },
      },
    };
    const parsed = transfer.parseAndValidateSettingsImport(JSON.stringify(v1));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.schemaVersion, 1);
    assert.deepEqual(parsed.settings.sites, { netflix: true });
    assert.deepEqual(parsed.skippedSites, ["futureVideoSite"]);
    assert.deepEqual(parsed.settings.guidance, { entrySeen: true });
    const plan = transfer.planSettingsImport(parsed, [], "", undefined, undefined, {
      entrySeen: false,
      settingsSeen: true,
      panelSeen: false,
      aiPromptCount: 0,
      aiPromptDismissed: false,
      aiCostAcknowledged: false,
      localCachePromptPending: false,
    });
    assert.deepEqual(plan.settingsPatch.guidance, {
      entrySeen: true,
      settingsSeen: true,
      panelSeen: false,
      aiPromptCount: 0,
      aiPromptDismissed: false,
      aiCostAcknowledged: false,
      localCachePromptPending: false,
    });
  });

  it("ignores legacy aiCacheRetentionDays and prevents v1 session from overwriting local mode", () => {
    const v1 = {
      format: "bilayer-settings",
      schemaVersion: 1,
      settings: {
        aiCacheMode: "session",
        aiCacheRetentionDays: 30,
        aiCacheMaxMiB: 128,
      },
    };
    const parsed = transfer.parseAndValidateSettingsImport(JSON.stringify(v1));
    assert.equal(parsed.ok, true);
    assert.equal(Object.hasOwn(parsed.settings, "aiCacheRetentionDays"), false);
    const planLocal = transfer.planSettingsImport(parsed, [], "", undefined, "local");
    assert.equal(Object.hasOwn(planLocal.settingsPatch, "aiCacheMode"), false);
    assert.equal(planLocal.settingsPatch.aiCacheMaxMiB, 128);

    const v2 = {
      format: "bilayer-settings",
      schemaVersion: 2,
      settings: { aiCacheMode: "session" },
    };
    const parsedV2 = transfer.parseAndValidateSettingsImport(JSON.stringify(v2));
    assert.equal(parsedV2.ok, true);
    const planV2 = transfer.planSettingsImport(parsedV2, [], "", undefined, "local");
    assert.equal(planV2.settingsPatch.aiCacheMode, "session");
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

  it("rejects malformed JSON, unsupported versions, nested secret fields, unknown keys, and invalid values without partial output", () => {
    const valid = transfer.exportNonSecretSettings(sampleSettingsWithSecrets());

    assert.deepEqual(transfer.parseAndValidateSettingsImport("{not json"), {
      ok: false,
      errorCode: "invalid_json",
    });

    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({ ...valid, schemaVersion: 3 })).errorCode,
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
    // v1 backups still reject settings.providers as contains_secrets
    assert.equal(
      transfer.parseAndValidateSettingsImport(JSON.stringify({
        ...valid,
        schemaVersion: 1,
        settings: { ...valid.settings, providers: [] },
      })).errorCode,
      "contains_secrets",
    );
    // Deep secret detection rejects credential/apiKey/headers/tmdb* anywhere inside providers
    for (const secretPatch of [
      { credential: "sk-leak" },
      { apiKey: "sk-leak" },
      { headers: [{ name: "x-test", value: "v" }] },
      { tmdbApiKey: "tmdb-leak" },
    ]) {
      assert.equal(
        transfer.parseAndValidateSettingsImport(JSON.stringify({
          ...valid,
          settings: {
            ...valid.settings,
            providers: [{ ...valid.settings.providers[0], ...secretPatch }],
          },
        })).errorCode,
        "contains_secrets",
      );
    }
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
    // Unknown site is skipped instead of rejecting the entire file
    const withUnknownSite = transfer.parseAndValidateSettingsImport(JSON.stringify({
      ...valid,
      settings: { ...valid.settings, sites: { netflix: true, hulu: true } },
    }));
    assert.equal(withUnknownSite.ok, true);
    assert.deepEqual(withUnknownSite.settings.sites, { netflix: true });
    assert.deepEqual(withUnknownSite.skippedSites, ["hulu"]);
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

  it("plans idempotent deduplication, distinguishes keyless vs pending-secret, allows same-backup multi-key services, and protects usable current selection", () => {
    const existingLocal = {
      id: "local-active",
      name: "Local Active",
      endpoint: "http://127.0.0.1:8001/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "",
      model: "Index-Translate-9B",
      headers: [],
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    const backupProviders = [
      // Duplicate by serviceKey (different random id) -> skipped
      {
        id: "dup-id",
        name: "Same Local",
        endpoint: "http://127.0.0.1:8001/v1/chat/completions",
        apiKind: "chat_completions",
        streamMode: "never",
        model: "Index-Translate-9B",
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
        credentialRedacted: false,
        hadCustomHeaders: false,
      },
      // Keyless service -> ready to use without pendingSecrets
      {
        id: "ollama-new",
        name: "Ollama",
        endpoint: "http://localhost:11434/v1/chat/completions",
        apiKind: "chat_completions",
        streamMode: "auto",
        model: "qwen2.5:7b",
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
        credentialRedacted: false,
        hadCustomHeaders: false,
      },
      // Same serviceKey multi-key pair inside ONE backup -> both must be added!
      {
        id: "openai-work",
        name: "OpenAI Work",
        endpoint: "",
        apiKind: "chat_completions",
        streamMode: "auto",
        model: "gpt-4.1-mini",
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
        credentialRedacted: true,
        hadCustomHeaders: true,
      },
      {
        id: "openai-personal",
        name: "OpenAI Personal",
        endpoint: "",
        apiKind: "chat_completions",
        streamMode: "auto",
        model: "gpt-4.1-mini",
        modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
        credentialRedacted: true,
        hadCustomHeaders: false,
      },
    ];
    const plan = transfer.planSettingsImport(
      { settings: { aiProviderId: "openai-work", enabled: true }, providers: backupProviders },
      [existingLocal],
      "local-active",
    );
    assert.deepEqual(plan.providersSkipped, [{ id: "dup-id", name: "Same Local", reason: "serviceKey" }]);
    assert.deepEqual(plan.providersToAdd.map((p) => p.id), ["ollama-new", "openai-work", "openai-personal"]);
    assert.equal(plan.providersToAdd[0].pendingSecrets, undefined);
    assert.deepEqual(plan.providersToAdd[1].pendingSecrets, { credential: true, headers: true });
    assert.deepEqual(plan.providersToAdd[2].pendingSecrets, { credential: true });
    // Local active service is usable -> must NOT switch to pending-secret openai-work
    assert.equal(plan.keptCurrentProvider, true);
    assert.equal(Object.hasOwn(plan.settingsPatch, "aiProviderId"), false);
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

  it("treats header-only pending services as unusable and never displaces a usable current selection", () => {
    const current = {
      id: "local-usable",
      name: "Usable",
      endpoint: "http://localhost:11434/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "",
      model: "qwen2.5:7b",
      headers: [],
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    const headerOnlyBackup = {
      id: "backup-header-only",
      name: "Header Only",
      endpoint: "https://proxy.example/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      model: "m1",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      credentialRedacted: false,
      hadCustomHeaders: true,
    };
    const plan = transfer.planSettingsImport(
      { settings: { aiProviderId: "backup-header-only" }, providers: [headerOnlyBackup] },
      [current],
      "local-usable",
    );
    assert.equal(plan.keptCurrentProvider, true);
    assert.equal(Object.hasOwn(plan.settingsPatch, "aiProviderId"), false);
    assert.deepEqual(plan.providersToAdd[0].pendingSecrets, { headers: true });
  });

  it("remaps aiProviderId when skipped by serviceKey only when unique on both local and backup sides", () => {
    const localOne = {
      id: "local-1",
      name: "OpenAI Local",
      endpoint: "",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "sk-local",
      model: "gpt-4.1-mini",
      headers: [],
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    const backupOne = {
      id: "backup-1",
      name: "OpenAI Backup",
      endpoint: "",
      apiKind: "chat_completions",
      streamMode: "auto",
      model: "gpt-4.1-mini",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      credentialRedacted: true,
      hadCustomHeaders: false,
    };
    const uniquePlan = transfer.planSettingsImport(
      { settings: { aiProviderId: "backup-1" }, providers: [backupOne] },
      [localOne],
      "other-local",
    );
    assert.equal(uniquePlan.skippedProviderId, false);
    assert.equal(uniquePlan.settingsPatch.aiProviderId, "local-1");

    // Local has multiple matching serviceKey -> keep current
    const localTwo = { ...localOne, id: "local-2", name: "OpenAI Local 2" };
    const localAmbiguous = transfer.planSettingsImport(
      { settings: { aiProviderId: "backup-1" }, providers: [backupOne] },
      [localOne, localTwo],
      "local-2",
    );
    assert.equal(localAmbiguous.skippedProviderId, false);
    assert.equal(localAmbiguous.keptCurrentProvider, true);
    assert.equal(Object.hasOwn(localAmbiguous.settingsPatch, "aiProviderId"), false);

    // Backup has multiple matching serviceKey -> keep current
    const backupTwo = { ...backupOne, id: "backup-2", name: "OpenAI Backup 2" };
    const backupAmbiguous = transfer.planSettingsImport(
      { settings: { aiProviderId: "backup-1" }, providers: [backupOne, backupTwo] },
      [localOne],
      "local-1",
    );
    assert.equal(backupAmbiguous.skippedProviderId, false);
    assert.equal(backupAmbiguous.keptCurrentProvider, true);
    assert.equal(Object.hasOwn(backupAmbiguous.settingsPatch, "aiProviderId"), false);
  });

  it("validates providers on export, skips invalid ones, and clears dangling aiProviderId", () => {
    const validProvider = {
      id: "valid-p",
      name: "Valid",
      endpoint: "https://api.openai.com/v1/chat/completions",
      apiKind: "chat_completions",
      streamMode: "auto",
      credential: "sk-1",
      model: "gpt-4.1-mini",
      headers: [],
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    const invalidProvider = {
      ...validProvider,
      id: "bad-p",
      name: "Bad Endpoint",
      endpoint: "http://remote.example/v1/chat/completions",
    };
    const report = transfer.exportNonSecretSettingsWithReport({
      ...sampleSettingsWithSecrets(),
      aiProviderId: "bad-p",
      providers: [validProvider, invalidProvider],
    });
    assert.deepEqual(report.payload.settings.providers.map((p) => p.id), ["valid-p"]);
    assert.deepEqual(report.skippedProviders, [{ id: "bad-p", name: "Bad Endpoint" }]);
    assert.equal(report.payload.settings.aiProviderId, "");
    const reimported = transfer.parseAndValidateSettingsImport(JSON.stringify(report.payload));
    assert.equal(reimported.ok, true);
  });

  it("merges partial guidance flags with existing local guidance instead of resetting missing keys", () => {
    const parsed = transfer.parseAndValidateSettingsImport(JSON.stringify({
      format: "bilayer-settings",
      schemaVersion: 2,
      settings: { guidance: { entrySeen: true } },
    }));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.settings.guidance, { entrySeen: true });
    const plan = transfer.planSettingsImport(
      parsed,
      [],
      "",
      undefined,
      undefined,
      { entrySeen: false, settingsSeen: true, panelSeen: true, aiPromptDismissed: true, aiCostAcknowledged: true, aiPromptCount: 2, localCachePromptPending: false },
    );
    assert.deepEqual(plan.settingsPatch.guidance, {
      entrySeen: true,
      settingsSeen: true,
      panelSeen: true,
      aiPromptDismissed: true,
      aiCostAcknowledged: true,
      aiPromptCount: 2,
      localCachePromptPending: false,
    });
  });
});
