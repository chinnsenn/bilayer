import { afterEach, describe, expect, it, vi } from "vitest";
import { collectSnapshot, exportFilename } from "./exportAll";
import { DIAGNOSTIC_EXPORT_CHUNK_CHARS, type DiagnosticExportChunk } from "../../../../extension/src/diagnosticsTypes";

const scope = { filter: "all" as const, search: "" };
function fixture(body = "原文 🌐", alter: Record<string, unknown> = {}) {
  const bundle = { schemaVersion: 2, exportedAt: "2026-10-20T00:00:00.000Z", generation: 2, version: 7,
    scope: { ...scope, count: 1 }, records: [{ id: 3, state: "pending", request: { body }, response: null }], ...alter };
  const text = JSON.stringify(bundle);
  const parts: DiagnosticExportChunk[] = [];
  // 第一块在 emoji 的两个 surrogate 之间结束；其余按最大传输大小分块。
  for (let offset = 0; offset < text.length;) {
    const end = offset === 0 && text.includes("🌐") ? text.indexOf("🌐") + 1 : Math.min(text.length, offset + DIAGNOSTIC_EXPORT_CHUNK_CHARS);
    const chunk = text.slice(offset, end);
    parts.push({ ok: true, schemaVersion: 2, snapshotId: "snapshot", generation: 2, version: 7, scope: { ...scope, count: 1 },
      offset, totalChars: text.length, chunk, nextCursor: end < text.length ? `cursor-${end}` : null });
    offset = end;
  }
  return { text, bundle, parts };
}
const collect = (parts: unknown[], mode: "shareable" | "raw" = "raw") => {
  let index = 0;
  return collectSnapshot(async () => parts[index++], scope, "client", mode);
};

describe("collectSnapshot", () => {
  it("导出 JSON 带构建期完整版本名并保留冻结记录", async () => {
    vi.stubEnv("BILAYER_VERSION_NAME", "0.1.0+20261101.0812.4c8a31f");
    try {
      const { bundle, parts } = fixture();
      expect(JSON.parse(await collect(parts))).toEqual({ ...bundle, versionName: "0.1.0+20261101.0812.4c8a31f" });
    } finally { vi.unstubAllEnvs(); }
  });
  it("超大单条与拆开的 emoji 完整往返，pending 的 null response 保留", async () => {
    const { text, bundle, parts } = fixture("原文 🌐" + "字幕".repeat(200_000));
    expect(parts.length).toBeGreaterThan(3);
    const result = await collect(parts);
    expect(result).toBe(text);
    expect(JSON.parse(result)).toEqual(bundle);
  });

  for (const at of [0, 1, 4]) it(`第 ${at + 1} 块失败时整次失败`, async () => {
    const { parts } = fixture("🌐" + "a".repeat(400_000));
    const replies: unknown[] = parts;
    replies.splice(at, 1, { ok: false, errorCode: "unavailable" });
    await expect(collect(replies)).rejects.toMatchObject({ code: "export" });
  });

  it("worker 回收或 TTL 到期提示从头重试，不重新查询活库", async () => {
    const { parts } = fixture();
    await expect(collect([parts[0], { ok: false, errorCode: "export_expired" }])).rejects.toMatchObject({ code: "expired" });
  });

  const changes: Array<[string, Partial<DiagnosticExportChunk>]> = [
    ["offset", { offset: 0 }], ["混 snapshot", { snapshotId: "another" }], ["generation", { generation: 3 }],
    ["version", { version: 8 }], ["长度", { totalChars: 9 }], ["空块", { chunk: "" }],
    ["范围", { scope: { filter: "normal", search: "", count: 1 } }], ["提前末块", { nextCursor: null, chunk: "}" }],
  ];
  for (const [name, change] of changes) it(`拒绝 ${name} 损坏`, async () => {
    const { parts } = fixture();
    await expect(collect([parts[0], { ...parts[1], ...change }])).rejects.toMatchObject({ code: "export" });
  });

  it("最终 JSON 无效、scope.count 错误或末块仍带游标都拒绝", async () => {
    const invalid = fixture();
    invalid.parts[1] = { ...invalid.parts[1]!, chunk: invalid.parts[1]!.chunk.slice(0, -1) + "!" };
    await expect(collect(invalid.parts)).rejects.toMatchObject({ code: "export" });
    const wrongCount = fixture("body", { records: [] });
    await expect(collect(wrongCount.parts)).rejects.toMatchObject({ code: "export" });
    const extraCursor = fixture();
    extraCursor.parts[1]!.nextCursor = "another";
    await expect(collect(extraCursor.parts)).rejects.toMatchObject({ code: "export" });
  });
});

describe("exportFilename", () => {
  it("默认 shareable 文件名明确区分且秒级对齐", () => {
    expect(exportFilename(new Date("2026-10-15T08:09:10Z")))
      .toBe("bilayer-diagnostics-shareable-2026-10-15-08-09-10.json");
    expect(exportFilename(new Date("2026-10-15T08:09:10.987Z"), "shareable"))
      .toBe("bilayer-diagnostics-shareable-2026-10-15-08-09-10.json");
    expect(exportFilename(new Date("2026-10-15T08:09:10Z"), "raw"))
      .toBe("bilayer-diagnostics-raw-2026-10-15-08-09-10.json");
  });

  it("两次导出不会互相覆盖，同一毫秒内仍按秒对齐", () => {
    const first = exportFilename(new Date("2026-10-15T08:09:10Z"));
    const later = exportFilename(new Date("2026-10-15T08:09:11Z"));
    expect(later).not.toBe(first);
    expect(later.endsWith(".json")).toBe(true);
    expect(later).toMatch(/^bilayer-diagnostics-shareable-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/);
  });
});

describe("downloadJson", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const SILENT = Symbol("silent");
  const defaultReply = (message: Record<string, unknown>) => {
    switch (message.op) {
      case "begin": return { ok: true, status: "ready" };
      case "append": return { ok: true, status: "appended" };
      default: return { ok: true, status: "handed_off" };
    }
  };
  /** 宿主替身：lastError 只在回调执行期间可见，与真实 runtime 的读取时机一致；返回 SILENT 表示永不回包。 */
  function nativeHost(reply: (message: Record<string, unknown>) => unknown = defaultReply, lastError?: string) {
    const state: { lastError?: { message: string } } = {};
    const calls: Array<{ host: string; message: Record<string, unknown> }> = [];
    const sendNativeMessage = vi.fn((host: string, message: Record<string, unknown>, callback: (reply?: unknown) => void) => {
      calls.push({ host, message });
      state.lastError = lastError ? { message: lastError } : undefined;
      const custom = reply(message);
      if (custom === SILENT) return;
      callback(custom);
    });
    vi.stubGlobal("chrome", { runtime: { sendNativeMessage, get lastError() { return state.lastError; } } });
    return { sendNativeMessage, calls };
  }
  const safari = async () => {
    vi.stubEnv("BROWSER", "safari");
    vi.resetModules();
    // 重新加载模块以读取 Safari 构建常量，静态导入会复用其他浏览器的值。
    return import("./exportAll");
  };

  it.each(["chrome", "firefox"])("%s 使用 Blob URL，点击后在 0ms 回收且不调用 sendNativeMessage", async (browser) => {
    vi.stubEnv("BROWSER", browser);
    vi.resetModules();
    const { sendNativeMessage } = nativeHost();
    const { downloadJson } = await import("./exportAll");
    vi.useFakeTimers();
    const click = vi.fn();
    const link = { href: "", download: "", hidden: false, click, remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");

    await expect(downloadJson("diagnostics.json", '{"records":[]}')).resolves.toBe("downloaded");
    const url = createObjectURL.mock.results[0]!.value;
    expect(link.href).toBe(url);
    expect(link.href).toMatch(/^blob:/);
    expect(await (await fetch(link.href)).text()).toBe('{"records":[]}');
    expect(click).toHaveBeenCalledTimes(1);
    expect(sendNativeMessage).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(url);
  });

  const filename = "bilayer-diagnostics-2026-10-15-08-09-10.json";
  const bodies: Array<[string, string]> = [
    ["中文与 emoji", JSON.stringify({ records: [{ body: "冻结字幕 🌐，标点 # & %" }] })],
    ["超过 200KB 的正文", JSON.stringify({ records: [{ body: "冻结字幕 🌐".repeat(30_000) }] })],
  ];

  it.each(bodies)("Safari 按 begin/append/commit 分片交给宿主，逐字复原正文：%s", async (_name, text) => {
    const { sendNativeMessage, calls } = nativeHost();
    const createElement = vi.fn(() => { throw new Error("Safari 分支不得创建 DOM 节点"); });
    vi.stubGlobal("document", { createElement, body: { append: vi.fn() } });
    const blob = vi.spyOn(globalThis, "Blob");
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const { downloadJson } = await safari();

    await expect(downloadJson(filename, text)).resolves.toBe("handed_off");
    expect(createElement).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
    // 第一条是 begin，最后一条是 commit，中间全是正文分片。
    expect(calls[0]!.message).toEqual({ action: "saveDiagnostics", filename, op: "begin", totalChars: text.length });
    expect(calls.at(-1)!.message).toEqual({
      action: "saveDiagnostics", filename, op: "commit", totalBytes: new TextEncoder().encode(text).length,
    });
    const chunks = calls.slice(1, -1).map(({ message }) => {
      expect(message.op).toBe("append");
      expect(message.filename).toBe(filename);
      expect(typeof message.chunk).toBe("string");
      const chunk = message.chunk as string;
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk.length).toBeLessThanOrEqual(256 * 1024);
      return chunk;
    });
    expect(chunks.join("")).toBe(text);
    // 分片边界不得把 emoji 的代理对切开，否则 .appex 会写出非法 UTF-8。
    for (const chunk of chunks.slice(1)) {
      const unit = chunk.charCodeAt(0);
      expect(unit >= 0xdc00 && unit <= 0xdfff).toBe(false);
    }
    expect(sendNativeMessage.mock.calls.every(([host]) => host === "com.chinnsenn.bilayer")).toBe(true);
  });

  it("单条消息超过分片上限时拆成多条，正文不超上限", async () => {
    const { calls } = nativeHost();
    vi.stubGlobal("document", { createElement: vi.fn(), body: { append: vi.fn() } });
    const { downloadJson } = await safari();
    const text = "汉".repeat(600_000);
    await downloadJson(filename, text);
    const chunks = calls.slice(1, -1).map(({ message }) => message.chunk as string);
    expect(chunks.length).toBe(3);
    expect(chunks.map((chunk) => chunk.length)).toEqual([256 * 1024, 256 * 1024, 600_000 - 512 * 1024]);
  });

  const failures: Array<[string, () => unknown, string, string]> = [
    ["宿主缺 App Group", () => ({ ok: false, errorCode: "no_app_group", error: "没有共享保存容器" }), "app_group", "没有共享保存容器"],
    ["宿主未安装", () => ({ ok: false, errorCode: "host_unavailable", error: "未找到宿主" }), "host", "未找到宿主"],
    ["超过交接上限", () => ({ ok: false, errorCode: "too_large", error: "超过上限" }), "too_large", "超过上限"],
    ["写入失败", () => ({ ok: false, errorCode: "unwritable", error: "无法写出" }), "rejected", "无法写出"],
    ["宿主未确认", () => ({ ok: true }), "rejected", "unknown"],
  ];
  for (const [name, reply, reason, detail] of failures) it(`Safari 交接失败可分类：${name}`, async () => {
    nativeHost(reply);
    vi.stubGlobal("document", { createElement: vi.fn(), body: { append: vi.fn() } });
    const { downloadJson } = await safari();
    await expect(downloadJson(filename, "{}")).rejects.toMatchObject({ code: "handoff", reason, detail });
  });

  it("Safari 的 lastError 转成带原因的失败；启动失败按宿主缺失归类", async () => {
    nativeHost(defaultReply, "The message was not delivered");
    vi.stubGlobal("document", { createElement: vi.fn(), body: { append: vi.fn() } });
    const { downloadJson } = await safari();
    await expect(downloadJson(filename, "{}"))
      .rejects.toMatchObject({ code: "handoff", detail: "The message was not delivered", reason: "rejected" });
    vi.unstubAllGlobals();
    nativeHost(defaultReply, "The application “Bilayer.app” could not be launched because it was not found.");
    await expect(downloadJson(filename, "{}")).rejects.toMatchObject({ code: "handoff", reason: "host" });
  });

  it("宿主不回包时按超时失败，界面不会永久忙碌", async () => {
    nativeHost(() => SILENT);
    vi.stubGlobal("document", { createElement: vi.fn(), body: { append: vi.fn() } });
    const { downloadJson } = await safari();
    vi.useFakeTimers();
    const pending = downloadJson(filename, "{}");
    const settled = expect(pending).rejects.toMatchObject({ code: "handoff", reason: "timeout", detail: "timeout" });
    await vi.advanceTimersByTimeAsync(20_000);
    await settled;
  });

  it("Safari 缺少 nativeMessaging 时明确失败，不静默截断", async () => {
    vi.stubGlobal("chrome", { runtime: {} });
    vi.stubGlobal("document", { createElement: vi.fn(), body: { append: vi.fn() } });
    const { downloadJson } = await safari();
    await expect(downloadJson(filename, "{}"))
      .rejects.toMatchObject({ code: "handoff", detail: "nativeMessaging unavailable", reason: "unavailable" });
  });

  it("downloadBlob 是不经原生交接的保底下载", async () => {
    vi.stubEnv("BROWSER", "chrome");
    vi.resetModules();
    const { downloadBlob } = await import("./exportAll");
    vi.useFakeTimers();
    const click = vi.fn();
    const link = { href: "", download: "", hidden: false, click, remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
    downloadBlob("bilayer-diagnostics-x.json", '{"ok":1}');
    const url = createObjectURL.mock.results[0]!.value;
    expect(link.download).toBe("bilayer-diagnostics-x.json");
    expect(link.click).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(0);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(url);
  });
});

describe("Safari blob fallback", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("downloads with octet-stream and keeps the download filename for 60s", async () => {
    vi.stubEnv("BROWSER", "safari");
    vi.resetModules();
    const { downloadBlob } = await import("./exportAll");
    vi.useFakeTimers();
    const click = vi.fn();
    const link = { href: "", download: "", hidden: false, click, remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");

    downloadBlob("bilayer-diagnostics-shareable-x.json", '{"records":[]}');
    const url = createObjectURL.mock.results[0]!.value;
    const blob = createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe("application/octet-stream");
    expect(link.href).toBe(url);
    expect(link.download).toBe("bilayer-diagnostics-shareable-x.json");
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(url);
  });
});
