import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { modules } = await loadModuleGraph({
  modules: {
    urlSafety: new URL("../../extension/src/urlSafety.ts", import.meta.url),
  },
});

const { hasUrlCredentials, isCredentialFreeHttpsUrl } = modules.urlSafety;

function makeUrl(raw, { username = "", password = "" } = {}) {
  const url = new URL(raw);
  if (username) url.username = username;
  if (password) url.password = password;
  return url;
}

test("hasUrlCredentials detects username, password, or both", () => {
  assert.equal(hasUrlCredentials(makeUrl("https://example.com/path")), false);
  assert.equal(hasUrlCredentials(makeUrl("https://example.com/path", { username: "alice" })), true);
  assert.equal(hasUrlCredentials(makeUrl("https://example.com/path", { password: "secret" })), true);
  assert.equal(hasUrlCredentials(makeUrl("https://example.com/path", { username: "alice", password: "secret" })), true);
});

test("isCredentialFreeHttpsUrl requires https, no credentials, and default port", () => {
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com/path")), true);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com:443/path")), true);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("http://example.com/path")), false);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com:8443/path")), false);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com/path", { username: "alice" })), false);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com/path", { password: "secret" })), false);
  assert.equal(isCredentialFreeHttpsUrl(makeUrl("https://example.com/path", { username: "alice", password: "secret" })), false);
});
