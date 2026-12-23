import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isValidModel } from "./providerOps";
import { useModelDiscovery } from "./useModelDiscovery";
import type { ProviderConfiguration } from "../../../../extension/src/settingsTypes";

type Pending = { message: Record<string, unknown>; reply: (response: unknown) => void };
let pending: Pending[] = [];

beforeEach(() => {
  pending = [];
  delete (globalThis as Record<string, unknown>).browser;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      sendMessage(message: Record<string, unknown>, cb: (r: unknown) => void) { pending.push({ message, reply: cb }); },
    },
  };
});
afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });

describe("useModelDiscovery", () => {
  it("sends the saved-provider shape and stores deduplicated string models", async () => {
    const d = useModelDiscovery();
    const done = d.run({ target: { kind: "saved", providerId: "p1" } });
    expect(d.fetching.value).toBe(true);
    expect(pending[0].message).toEqual({ type: "BILAYER_LIST_MODELS", target: { kind: "saved", providerId: "p1" } });
    pending[0].reply({ ok: true, models: ["a", "a", "b"] });
    expect(await done).toBe(true);
    expect(d.models.value).toEqual(["a", "b"]);
    expect(d.fetching.value).toBe(false);
  });

  it("sends a complete private draft and presents authentication failure", async () => {
    const d = useModelDiscovery();
    const provider: ProviderConfiguration = {
      name: "draft", credential: "k", endpoint: "https://x/v1/chat/completions", model: "m", headers: [],
      apiKind: "chat_completions", streamMode: "auto",
      modelParameters: { temperature: 0.2, top_p: null, max_tokens: null },
    };
    const done = d.run({ target: { kind: "draft", provider } });
    expect(pending[0].message).toEqual({ type: "BILAYER_LIST_MODELS", target: { kind: "draft", provider } });
    pending[0].reply({ ok: false, errorCode: "auth", requestCount: 1, status: 401, detail: "bad key" });
    expect(await done).toBe(false);
    expect(d.failureKey.value).toBe("providerErrorAuth");
    expect(d.failureTrace.value).toEqual({ errorCode: "auth", status: 401, detail: "bad key", requestCount: 1 });
    expect(d.models.value).toEqual([]);
  });

  it("drops a late reply that was superseded by a newer run or a reset", async () => {
    const d = useModelDiscovery();
    const first = d.run({ target: { kind: "saved", providerId: "p1" } });
    const second = d.run({ target: { kind: "saved", providerId: "p2" } });
    pending[1].reply({ ok: true, models: ["new"] });
    pending[0].reply({ ok: true, models: ["old"] });
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(d.models.value).toEqual(["new"]);

    const third = d.run({ target: { kind: "saved", providerId: "p3" } });
    d.reset();
    pending[2].reply({ ok: true, models: ["stale"] });
    expect(await third).toBe(false);
    expect(d.models.value).toEqual([]);
    expect(d.fetching.value).toBe(false);
  });

  it("a background failure without a response degrades to the generic failure key", async () => {
    const d = useModelDiscovery();
    const done = d.run({ target: { kind: "saved", providerId: "p1" } });
    pending[0].reply(undefined);
    await done;
    expect(d.failureKey.value).toBe("providerModelsFailedShort");
    expect(d.failureTrace.value).toBeNull();
  });
});

describe("isValidModel", () => {
  it("matches the background pattern", () => {
    expect(isValidModel("gpt-4o-mini")).toBe(true);
    expect(isValidModel("deepseek-ai/DeepSeek-V3")).toBe(true);
    expect(isValidModel("")).toBe(false);
    expect(isValidModel("has space")).toBe(false);
    expect(isValidModel("tab\there")).toBe(false);
    expect(isValidModel("x".repeat(121))).toBe(false);
    expect(isValidModel("x".repeat(120))).toBe(true);
  });
});
