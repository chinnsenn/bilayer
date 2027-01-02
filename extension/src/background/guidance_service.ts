// [INPUT]: 引导策略、扩展本地存储与已鉴权的播放发送方。
// [OUTPUT]: 读取与写入引导标记，预约、释放和确认 AI 需求曝光。
// [POS]: 后台引导的串行存储边界。计数与曝光回执在同一次写入完成。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { DEFAULT_GUIDANCE } from "../settingsDefaults";
import {
  AI_DEMAND_PROMPT_LIMIT,
  aiDemandPromptEligible,
  dismissAiDemandPrompts,
  markGuidanceSeen,
  type AiPromptContext,
  type GuidanceMark,
} from "../onboardingPolicy";
import type { GuidancePromptCount, GuidanceState } from "../settingsTypes";
import type { Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";

const MARKS: Readonly<Record<GuidanceMark, true>> = Object.freeze({
  entrySeen: true,
  settingsSeen: true,
  panelSeen: true,
  aiCostAcknowledged: true,
});

const BOOLEAN_FLAGS = ["entrySeen", "settingsSeen", "panelSeen", "aiPromptDismissed", "aiCostAcknowledged", "localCachePromptPending"] as const;

const RESERVATION_MS = 60_000;
const EXPOSURE_RECEIPT_WINDOW_MS = 10_000;

interface PromptReceipt {
  id: string;
  owner: string;
  expiresAt: number;
}
interface PromptAccounting {
  pending: PromptReceipt[];
  exposed: PromptReceipt[];
}
interface StoredGuidance {
  guidance: GuidanceState;
  aiPromptAccounting: PromptAccounting;
}
export interface GuidanceService {
  handle(message: JsonObject, sender?: Sender): Promise<JsonObject>;
}

function readReceipts(raw: unknown, activeAfter = 0): PromptReceipt[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value): value is PromptReceipt => isRecord(value)
    && typeof value.id === "string" && typeof value.owner === "string"
    && typeof value.expiresAt === "number" && Number.isSafeInteger(value.expiresAt)
    && value.expiresAt > activeAfter).slice(-AI_DEMAND_PROMPT_LIMIT);
}

function promptOwner(message: JsonObject, sender: Sender | undefined): string {
  return JSON.stringify([sender?.id, sender?.tab?.id, message.mediaId, message.contextKey]);
}

/** 存储边界收窄：缺字段或类型不符回落到默认；计数只接受 0–3 的整数。 */
function normalizeGuidance(raw: unknown): GuidanceState {
  const value = isRecord(raw) ? raw : {};
  const count = value.aiPromptCount;
  const promptCount: GuidancePromptCount =
    typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= AI_DEMAND_PROMPT_LIMIT
      ? (count as GuidancePromptCount)
      : DEFAULT_GUIDANCE.aiPromptCount;
  const flags = Object.fromEntries(BOOLEAN_FLAGS.map((key) => [key, value[key] === true]));
  return {
    entrySeen: flags.entrySeen,
    settingsSeen: flags.settingsSeen,
    panelSeen: flags.panelSeen,
    aiPromptCount: promptCount,
    aiPromptDismissed: flags.aiPromptDismissed,
    aiCostAcknowledged: flags.aiCostAcknowledged,
    localCachePromptPending: flags.localCachePromptPending,
  };
}

/**
 * 领取事实来自 content 的本片状态，是消息信任边界上的不可信输入。
 * 四项必须都是 boolean：缺失或非法一律整条拒绝，不把 "unknown" 猜成 false 而放行计数。
 */
function promptContext(raw: unknown): AiPromptContext | null {
  const value = isRecord(raw) ? raw : {};
  const facts = ["eligiblePlayback", "hasHumanSubtitleInMyLanguage", "providerConnected", "shownThisPlayback"] as const;
  for (const key of facts) {
    if (typeof value[key] !== "boolean") return null;
  }
  return {
    eligiblePlayback: value.eligiblePlayback as boolean,
    hasHumanSubtitleInMyLanguage: value.hasHumanSubtitleInMyLanguage as boolean,
    providerConnected: value.providerConnected as boolean,
    shownThisPlayback: value.shownThisPlayback as boolean,
  };
}

export function createGuidanceService({ runtime }: { runtime: typeof chrome }): GuidanceService {
  let queue: Promise<unknown> = Promise.resolve();

  function readState(validAt = Date.now()): Promise<StoredGuidance> {
    return new Promise((resolve, reject) => {
      runtime.storage.local.get({ guidance: DEFAULT_GUIDANCE, aiPromptAccounting: null }, (stored: JsonObject) => {
        if (runtime.runtime.lastError) {
          reject(new Error("storage_unavailable"));
          return;
        }
        const accounting = isRecord(stored.aiPromptAccounting) ? stored.aiPromptAccounting : {};
        resolve({
          guidance: normalizeGuidance(stored.guidance),
          aiPromptAccounting: { pending: readReceipts(accounting.pending, validAt), exposed: readReceipts(accounting.exposed) },
        });
      });
    });
  }

  function writeState(patch: Partial<StoredGuidance>): Promise<void> {
    return new Promise((resolve, reject) => {
      runtime.storage.local.set(patch, () => {
        if (runtime.runtime.lastError) reject(new Error("storage_unavailable"));
        else resolve();
      });
    });
  }

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.catch(() => undefined).then(operation);
    queue = run.catch(() => undefined);
    return run;
  }

  async function update(change: (current: GuidanceState) => GuidanceState): Promise<GuidanceState> {
    const { guidance } = await readState();
    const next = change(guidance);
    if (next !== guidance) await writeState({ guidance: next });
    return next;
  }

  async function reserve(message: JsonObject, sender: Sender | undefined, context: AiPromptContext, receivedAt: number): Promise<JsonObject> {
    const { guidance, aiPromptAccounting } = await readState(receivedAt);
    if (!aiDemandPromptEligible(guidance, context)) return { ok: true, allowed: false };
    const { pending, exposed } = aiPromptAccounting;
    const owner = promptOwner(message, sender);
    if (guidance.aiPromptCount + pending.length >= AI_DEMAND_PROMPT_LIMIT || pending.some((receipt) => receipt.owner === owner)) {
      return { ok: true, allowed: false, retryable: true };
    }
    const id = crypto.randomUUID();
    const expiresAt = Date.now() + RESERVATION_MS;
    await writeState({ aiPromptAccounting: { pending: [...pending, { id, owner, expiresAt }], exposed } });
    return { ok: true, allowed: true, reservation: { id, expiresAt, displayUntil: expiresAt - EXPOSURE_RECEIPT_WINDOW_MS } };
  }

  async function settle(message: JsonObject, sender: Sender | undefined, receivedAt: number): Promise<JsonObject> {
    if (sender?.id !== runtime.runtime.id || typeof message.reservationId !== "string" || !message.reservationId) {
      return { ok: false, errorCode: "configuration" };
    }
    const { guidance, aiPromptAccounting: { pending, exposed } } = await readState(receivedAt);
    const owner = promptOwner(message, sender);
    const matches = (receipt: PromptReceipt) => receipt.id === message.reservationId && receipt.owner === owner;
    if (exposed.some(matches)) return { ok: true, recorded: true };
    const receipt = pending.find(matches);
    if (!receipt) return { ok: true, recorded: false };
    const remaining = pending.filter((entry) => entry !== receipt);
    if (message.type === "BILAYER_RELEASE_AI_PROMPT") {
      await writeState({ aiPromptAccounting: { pending: remaining, exposed } });
      return { ok: true, recorded: false };
    }
    // 预约已占用一个名额。计数与回执一起写入，回包丢失后重试仍只计一次。
    const aiPromptCount = Math.min(AI_DEMAND_PROMPT_LIMIT, guidance.aiPromptCount + 1) as GuidancePromptCount;
    await writeState({
      guidance: { ...guidance, aiPromptCount },
      aiPromptAccounting: { pending: remaining, exposed: [...exposed, receipt].slice(-AI_DEMAND_PROMPT_LIMIT) },
    });
    return { ok: true, recorded: true };
  }

  async function handle(message: JsonObject, sender?: Sender): Promise<JsonObject> {
    switch (message.type) {
      case "BILAYER_READ_GUIDANCE": {
        const { guidance } = await serialize(readState);
        return { ok: true, guidance };
      }
      case "BILAYER_MARK_GUIDANCE": {
        const mark = message.mark;
        if (typeof mark !== "string" || !Object.hasOwn(MARKS, mark)) return { ok: false, errorCode: "configuration" };
        const guidance = await serialize(() => update((current) => markGuidanceSeen(current, mark as GuidanceMark)));
        return { ok: true, guidance };
      }
      case "BILAYER_CLAIM_AI_PROMPT": {
        const context = promptContext(message.context);
        if (!context) return { ok: false, errorCode: "configuration" };
        const receivedAt = Date.now();
        return serialize(() => reserve(message, sender, context, receivedAt));
      }
      case "BILAYER_RECORD_AI_PROMPT_EXPOSURE":
      case "BILAYER_RELEASE_AI_PROMPT": {
        // 排队等存储不能让准时送达的曝光回执过期。
        const receivedAt = Date.now();
        return serialize(() => settle(message, sender, receivedAt));
      }
      case "BILAYER_DISMISS_AI_PROMPT": {
        const guidance = await serialize(() => update(dismissAiDemandPrompts));
        return { ok: true, guidance };
      }
      case "BILAYER_DISMISS_LOCAL_CACHE_PROMPT": {
        const guidance = await serialize(() => update((current) =>
          current.localCachePromptPending ? { ...current, localCachePromptPending: false } : current));
        return { ok: true, guidance };
      }
      default:
        return { ok: false, errorCode: "configuration" };
    }
  }

  return { handle };
}
