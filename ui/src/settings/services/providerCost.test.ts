import { describe, expect, it } from "vitest";
import { createProviderMutations } from "../../../../extension/src/background/provider_mutations";
import { draftFromTemplate, isLocalCostEndpoint, providerCostInfo, templateList } from "./presets";
import type { ProviderConfiguration } from "../../../../extension/src/settingsTypes";

const pricingUrl = "https://modelpricing.ai/compare";

describe("provider cost model", () => {
  it("keeps template source independent from provider instance IDs through draft and save", async () => {
    const deepseek = templateList().find((template) => template.id === "deepseek")!;
    const draft = draftFromTemplate(deepseek);
    const fields: Pick<ProviderConfiguration, "credential" | "headers" | "modelParameters" | "apiKind" | "streamMode"> = {
      credential: "k", headers: [], modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
      apiKind: "chat_completions", streamMode: "auto",
    };
    const first = { id: crypto.randomUUID(), ...draft, ...fields };
    const second = { id: crypto.randomUUID(), ...draft, ...fields };
    expect(first.id).not.toBe(second.id);
    expect(first.templateId).toBe("deepseek");
    expect(providerCostInfo(first).pricingUrl).toBe(pricingUrl);
    expect(providerCostInfo(second).pricingUrl).toBe(pricingUrl);
    const stored = { providers: [first], aiProviderId: first.id };
    const mutations = createProviderMutations({
      runtime: {
        runtime: {},
        storage: { local: {
          get: (_keys: unknown, reply: (value: unknown) => void) => reply(stored),
          set: (update: typeof stored, reply: () => void) => { Object.assign(stored, update); reply(); },
        } },
      } as unknown as typeof chrome,
      isAllowedSender: () => true,
    });
    const result = await mutations.handle({ operation: { kind: "patch", id: first.id, patch: { name: "Renamed" } } }, {});
    expect(result.ok).toBe(true);
    const edited = stored.providers[0];
    expect(edited.templateId).toBe("deepseek");
    expect(providerCostInfo(edited).pricingUrl).toBe(pricingUrl);
  });
  it("offers the same reference link before selection and for third-party services", () => {
    expect(providerCostInfo(null)).toEqual({ kind: "none", pricingUrl });
    const remote = { endpoint: "https://custom.example/v1/chat/completions", model: "custom/model", templateId: "deepseek" };
    expect(providerCostInfo(remote)).toEqual({ kind: "provider", pricingUrl });
    expect(providerCostInfo({ endpoint: "" })).toEqual({ kind: "provider", pricingUrl });
  });

  it("classifies arbitrary ports and paths on exact loopback hosts, case insensitively", () => {
    for (const endpoint of ["http://localhost:9000/custom", "https://LOCALHOST/", "http://127.0.0.1:11435/v1", "http://127.10.20.30/v1", "http://[::1]:8080/a"]) {
      expect(isLocalCostEndpoint(endpoint), endpoint).toBe(true);
      expect(providerCostInfo({ endpoint })).toEqual({ kind: "local", pricingUrl });
    }
    for (const endpoint of ["http://localhost.example/a", "http://127.0.0.1.example/a", "http://128.0.0.2/a", "ftp://localhost/a", "file://localhost/a", "invalid"]) {
      expect(isLocalCostEndpoint(endpoint), endpoint).toBe(false);
    }
  });


});
