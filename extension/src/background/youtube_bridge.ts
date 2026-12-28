// [INPUT]: 浏览器发送方身份、固定桥文件与当前媒体路由。
// [OUTPUT]: 提供按文档隔离的桥安装和嵌入帧焦点切换。
// [POS]: 后台核验标签与子帧的实时路由，焦点广播仅携带随机标识。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { siteForUrl, youtubeEmbedId } from "../siteRegistry";
import { isRecord } from "./types";

interface ExtensionApi {
  runtime: { id?: string };
  tabs?: {
    get?(tabId: number): Promise<{ url?: string }>;
    sendMessage?(tabId: number, message: unknown, options?: { frameId: number }): Promise<unknown>;
  };
  scripting?: {
    executeScript?(injection: {
      target: chrome.scripting.InjectionTarget;
      world: "MAIN";
      files: string[];
    }): Promise<unknown>;
  };
}

interface Intent {
  tabId: number;
  frameId: number;
  documentId?: string;
  embedOrigin?: string;
  videoId: string;
  mediaId: string;
}

type InstallResult = { ok: true; videoId: string } |
  { ok: false; errorCode: "configuration" | "context_changed" | "unavailable" };

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const BRIDGE_FILE = "/youtube-page-bridge.js";

export function createInstaller({ runtime }: { runtime: ExtensionApi }) {
  const pendingByFrame = new Map<string, { videoId: string; promise: Promise<InstallResult> }>();

  async function install(message: unknown, sender: unknown): Promise<InstallResult> {
    const focus = isRecord(message) && message.type === "BILAYER_FOCUS_YOUTUBE_EMBED";
    const intent = validateIntent(message, sender, runtime);
    if (!intent) return { ok: false, errorCode: "configuration" };

    if (focus && isRecord(message)) {
      if (!intent.embedOrigin || !runtime.tabs?.sendMessage || typeof message.token !== "string") {
        return { ok: false, errorCode: "configuration" };
      }
      const current = await currentContext(intent, runtime, message.token);
      if (current?.mediaId !== intent.mediaId) return { ok: false, errorCode: "context_changed" };
      try {
        await runtime.tabs.sendMessage(intent.tabId, { type: "BILAYER_YOUTUBE_EMBED_TARGET", token: message.token });
        return { ok: true, videoId: intent.videoId };
      } catch { return { ok: false, errorCode: "unavailable" }; }
    }
    const key = JSON.stringify([intent.tabId, intent.frameId, intent.documentId]);
    const pending = pendingByFrame.get(key);
    if (pending) {
      if (pending.videoId === intent.videoId) return pending.promise;
      await pending.promise;
      return install(message, sender);
    }

    const promise = installForCurrentTab(intent, runtime);
    pendingByFrame.set(key, { videoId: intent.videoId, promise });
    try { return await promise; }
    finally {
      if (pendingByFrame.get(key)?.promise === promise) pendingByFrame.delete(key);
    }
  }

  return Object.freeze({ install });
}

function validateIntent(message: unknown, sender: unknown, runtime: ExtensionApi): Intent | null {
  if (!isRecord(message) || !isRecord(sender) || typeof sender.id !== "string" || sender.id !== runtime.runtime.id ||
      !isRecord(sender.tab) || typeof sender.tab.id !== "number" || !Number.isSafeInteger(sender.tab.id) || sender.tab.id < 0 ||
      typeof sender.frameId !== "number" || !Number.isSafeInteger(sender.frameId) || sender.frameId < 0 ||
      typeof sender.url !== "string" || typeof message.videoId !== "string" || !VIDEO_ID_PATTERN.test(message.videoId)) return null;
  const focus = message.type === "BILAYER_FOCUS_YOUTUBE_EMBED";
  if (focus ? (Object.keys(message).length !== 3 || typeof message.token !== "string" || !/^[a-f0-9]{32}$/.test(message.token))
    : (message.type !== "BILAYER_INSTALL_YOUTUBE_BRIDGE" || Object.keys(message).length !== 2)) return null;
  const intent = { tabId: sender.tab.id, frameId: sender.frameId, videoId: message.videoId, mediaId: `youtube:${message.videoId}` };
  // Chrome 在帧内 pushState 后仍可报告初始地址。由发送方限定来源，再向原帧核验当前片号。
  if (youtubeEmbedId(sender.url)) {
    const embedOrigin = new URL(sender.url).origin;
    if (sender.origin !== undefined && sender.origin !== embedOrigin) return null;
    return { ...intent, embedOrigin, ...(typeof sender.documentId === "string" ? { documentId: sender.documentId } : {}) };
  }
  if (focus || sender.frameId !== 0 || typeof sender.tab.url !== "string" ||
      youtubeContext(sender.url)?.mediaId !== intent.mediaId || youtubeContext(sender.tab.url)?.mediaId !== intent.mediaId) return null;
  return intent;
}

async function currentContext(intent: Intent, runtime: ExtensionApi, token?: string) {
  if (!intent.embedOrigin) return youtubeContext(await currentTabUrl(runtime, intent.tabId));
  try {
    const probe = { type: "BILAYER_YOUTUBE_EMBED_PROBE", ...(token ? { token } : {}) };
    const url = await runtime.tabs?.sendMessage?.(intent.tabId, probe, { frameId: intent.frameId });
    if (typeof url !== "string" || youtubeEmbedId(url) !== intent.videoId || new URL(url).origin !== intent.embedOrigin) return null;
    return youtubeContext(url);
  } catch { return null; }
}

async function installForCurrentTab(intent: Intent, runtime: ExtensionApi): Promise<InstallResult> {
  const before = await currentContext(intent, runtime);
  if (before?.mediaId !== intent.mediaId) return { ok: false, errorCode: "context_changed" };
  if (typeof runtime.scripting?.executeScript !== "function") return { ok: false, errorCode: "unavailable" };

  try {
    await runtime.scripting.executeScript({
      target: { tabId: intent.tabId, ...(intent.documentId ? { documentIds: [intent.documentId] } :
        intent.embedOrigin ? { frameIds: [intent.frameId] } : {}) }, world: "MAIN", files: [BRIDGE_FILE]
    });
  } catch { return { ok: false, errorCode: "unavailable" }; }

  const after = await currentContext(intent, runtime);
  if (after?.mediaId !== intent.mediaId) return { ok: false, errorCode: "context_changed" };
  return { ok: true, videoId: intent.videoId };
}

async function currentTabUrl(runtime: ExtensionApi, tabId: number): Promise<string> {
  try {
    const tab = await runtime.tabs?.get?.(tabId);
    return typeof tab?.url === "string" ? tab.url : "";
  } catch { return ""; }
}

function youtubeContext(url: string) {
  const context = siteForUrl(url);
  return context?.siteId === "youtube" && context.active && VIDEO_ID_PATTERN.test(context.watchId)
    ? context : null;
}
