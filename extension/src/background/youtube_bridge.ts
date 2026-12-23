import { siteForUrl } from "../siteRegistry";
import { isRecord } from "./types";

interface ExtensionApi {
  runtime: { id?: string };
  tabs?: { get?(tabId: number): Promise<{ url?: string }> };
  scripting?: {
    executeScript?(injection: {
      target: { tabId: number };
      world: "MAIN";
      files: string[];
    }): Promise<unknown>;
  };
}

interface Intent {
  tabId: number;
  videoId: string;
  mediaId: string;
}

type InstallResult = { ok: true; videoId: string } |
  { ok: false; errorCode: "configuration" | "context_changed" | "unavailable" };

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const BRIDGE_FILE = "/youtube-page-bridge.js";

export function createInstaller({ runtime }: { runtime: ExtensionApi }) {
  const pendingByTab = new Map<number, { videoId: string; promise: Promise<InstallResult> }>();

  async function install(message: unknown, sender: unknown): Promise<InstallResult> {
    const intent = validateIntent(message, sender, runtime);
    if (!intent) return { ok: false, errorCode: "configuration" };

    const pending = pendingByTab.get(intent.tabId);
    if (pending) {
      if (pending.videoId === intent.videoId) return pending.promise;
      await pending.promise;
      return install(message, sender);
    }

    const promise = installForCurrentTab(intent, runtime);
    pendingByTab.set(intent.tabId, { videoId: intent.videoId, promise });
    try { return await promise; }
    finally {
      if (pendingByTab.get(intent.tabId)?.promise === promise) pendingByTab.delete(intent.tabId);
    }
  }

  return Object.freeze({ install });
}

function validateIntent(message: unknown, sender: unknown, runtime: ExtensionApi): Intent | null {
  if (!isRecord(message) || Object.keys(message).length !== 2 ||
      message.type !== "BILAYER_INSTALL_YOUTUBE_BRIDGE" || typeof message.videoId !== "string" ||
      !VIDEO_ID_PATTERN.test(message.videoId) || !isRecord(sender) ||
      typeof sender.id !== "string" || sender.id !== runtime.runtime.id || sender.frameId !== 0 ||
      !isRecord(sender.tab) || typeof sender.tab.id !== "number" || !Number.isSafeInteger(sender.tab.id) ||
      typeof sender.url !== "string" || typeof sender.tab.url !== "string") return null;

  const senderContext = youtubeContext(sender.url);
  const tabContext = youtubeContext(sender.tab.url);
  if (senderContext?.mediaId !== `youtube:${message.videoId}` || tabContext?.mediaId !== senderContext.mediaId) return null;
  return { tabId: sender.tab.id, videoId: message.videoId, mediaId: senderContext.mediaId };
}

async function installForCurrentTab(intent: Intent, runtime: ExtensionApi): Promise<InstallResult> {
  const before = youtubeContext(await currentTabUrl(runtime, intent.tabId));
  if (before?.mediaId !== intent.mediaId) return { ok: false, errorCode: "context_changed" };
  if (typeof runtime.scripting?.executeScript !== "function") return { ok: false, errorCode: "unavailable" };

  try {
    await runtime.scripting.executeScript({
      target: { tabId: intent.tabId }, world: "MAIN", files: [BRIDGE_FILE]
    });
  } catch { return { ok: false, errorCode: "unavailable" }; }

  const after = youtubeContext(await currentTabUrl(runtime, intent.tabId));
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
