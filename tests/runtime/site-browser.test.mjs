// [INPUT]: 官网浏览器识别与各浏览器的 User-Agent 样本。
// [OUTPUT]: 校验突出的下载入口与当前浏览器对应，手机与未知浏览器不突出。
// [POS]: 运行时测试中的官网下载入口回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { test } from "vitest";
import { detectStore } from "../../site/src/lib/browser.ts";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit";
const CHROME = "/537.36 (KHTML, like Gecko) Chrome/143.0.0.0";
const MAC_SAFARI = `${MAC}/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15`;

function store(userAgent, maxTouchPoints = 0) {
  return detectStore({ userAgent, maxTouchPoints });
}

test("desktop browsers point to their own download", () => {
  assert.equal(store(`${WINDOWS}${CHROME} Safari/537.36`), "chrome");
  assert.equal(store(`${WINDOWS}${CHROME} Safari/537.36 Edg/143.0.0.0`), "edge");
  assert.equal(store("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0"), "firefox");
  assert.equal(store(MAC_SAFARI), "safari");
});

test("other Chromium browsers and touch laptops point to the matching store", () => {
  assert.equal(store(`${WINDOWS}${CHROME} Safari/537.36 OPR/127.0.0.0`), "chrome");
  assert.equal(store(`${WINDOWS}${CHROME} Safari/537.36`, 10), "chrome");
  assert.equal(store(`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit${CHROME} Safari/537.36`), "chrome");
});

test("phones and tablets highlight nothing", () => {
  assert.equal(store("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1", 5), null);
  assert.equal(store(`Mozilla/5.0 (Linux; Android 10; K) AppleWebKit${CHROME} Mobile Safari/537.36`, 5), null);
  assert.equal(store("Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0", 5), null);
  assert.equal(store(MAC_SAFARI, 5), null, "iPadOS reports itself as a Mac");
});

test("unrecognized browsers highlight nothing", () => {
  assert.equal(store(""), null);
  assert.equal(store("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"), null);
});
