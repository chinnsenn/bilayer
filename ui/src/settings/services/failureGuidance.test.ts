import { describe, expect, it } from "vitest";
import { describeFailureGuidance } from "./diagnostics";

describe("describeFailureGuidance", () => {
  it("maps HTTP 401 and auth codes to credential guidance with AI settings action", () => {
    expect(describeFailureGuidance({ errorCode: "http_error", status: 401 })).toEqual({
      titleKey: "providerErrorAuth",
      hintKey: "diagnosticsReason_credential_missing",
      action: "open-ai-settings",
    });
    expect(describeFailureGuidance({ errorCode: "auth" })?.action).toBe("open-ai-settings");
  });

  it("maps HTTP 403 and quota errors to AI settings action", () => {
    expect(describeFailureGuidance({ errorCode: "http_error", status: 403 })).toEqual({
      titleKey: "providerErrorAuth",
      hintKey: "diagnosticsReason_http_error",
      action: "open-ai-settings",
    });
    expect(describeFailureGuidance({ errorCode: "quota", status: 403 })?.titleKey).toBe("providerErrorQuota");
  });

  it("maps HTTP 404 and model_not_found to model guidance with change-model action", () => {
    expect(describeFailureGuidance({ errorCode: "http_error", status: 404 })).toEqual({
      titleKey: "providerErrorModelNotFound",
      hintKey: "diagnosticsReason_model_not_found",
      action: "change-model",
    });
    expect(describeFailureGuidance({ errorCode: "model_not_found" })?.action).toBe("change-model");
  });

  it("maps HTTP 429 and rate_limit to rate-limit guidance with change-model action", () => {
    expect(describeFailureGuidance({ errorCode: "http_error", status: 429 })).toEqual({
      titleKey: "providerErrorRateLimit",
      hintKey: "playbackStatusRateLimitDetail",
      action: "change-model",
    });
    expect(describeFailureGuidance({ errorCode: "rate_limit" })?.action).toBe("change-model");
  });

  it("maps HTTP 5xx and unavailable to unavailable guidance with change-model action", () => {
    expect(describeFailureGuidance({ errorCode: "http_error", status: 502 })).toEqual({
      titleKey: "providerErrorUnavailable",
      hintKey: "diagnosticsReason_network_error",
      action: "change-model",
    });
    expect(describeFailureGuidance({ errorCode: "unavailable" })?.action).toBe("change-model");
  });

  it("maps invalid_response with or without model output text", () => {
    expect(describeFailureGuidance({ errorCode: "invalid_response" })?.hintKey).toBe("serviceTestLogInvalidResponse");
    expect(describeFailureGuidance({ errorCode: "invalid_response", text: "raw reply" })?.hintKey)
      .toBe("serviceTestLogTextNotAccepted");
  });

  it("returns null for unclassified error codes without matching HTTP status", () => {
    expect(describeFailureGuidance({ errorCode: "unknown_custom_error", status: 418 })).toBeNull();
  });
});
