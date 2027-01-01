// [INPUT]: 播放会话、提示投影和后台引导消息。
// [OUTPUT]: 提供引导传输与播放提示协调器，只有可见需求卡确认曝光。
// [POS]: 内容层引导仲裁。费用与入口提示保留独立优先级和标记。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createPlaybackGuidance, type GuidancePort } from "../../../ui/src/player-menu/guidance";
import { languageMatches } from "../subtitleSourcePolicy";
import { languageLabelKey } from "../../../ui/src/settings/ai/languages";
import type { AiPromptContext, GuidanceMark } from "../onboardingPolicy";
import { shouldShowGuidance } from "../onboardingPolicy";
import { mapPlaybackStatus } from "../playbackStatusCopy";
import type { GuidanceState, PlaybackSession, SettingsTab } from "../settingsTypes";
import type { SubtitleResolution } from "../subtitleSourcePolicy";
import type { PlaybackSessionEvent } from "./playbackSession";
import type { PlayerCoachRequest } from "./playerPrompts";
import type { PanelGuideStep, PromptView } from "../../../ui/src/player-menu/promptView";
import type { SubtitleRect } from "../../../ui/src/contracts/playerMenu";
import type { PlaybackState } from "./playbackState";
import type { PromptArbiter } from "./promptArbiter";
import type { RuntimeSend } from "./ports";
import { createDeferred } from "./deferred";

type PlaybackIdentity = Pick<PlaybackSession, "mediaId" | "contextKey">;
interface Reservation { id: string; displayUntil: number; expiresAt: number }
interface GuidanceResponse {
  ok?: boolean;
  allowed?: boolean;
  retryable?: boolean;
  reservation?: Reservation;
  guidance?: unknown;
}
export interface ContentGuidancePort extends GuidancePort {
  claim(context: AiPromptContext, identity: PlaybackIdentity): Promise<{
    ok: boolean; retryable: boolean; reservation?: Reservation;
  }>;
  settle(identity: PlaybackIdentity, reservationId: string, exposed: boolean): Promise<{ ok: boolean }>;
}

const FAILED: { ok: false } = { ok: false };
const CLAIM_RESPONSE_MS = 15_000;
const SETTLE_RESPONSE_MS = 2_000;

/** 后台是引导状态唯一权威：这里只转发，不伪造默认值。 */
export function createGuidancePort(send: RuntimeSend): ContentGuidancePort {
  async function post(message: Record<string, unknown>, deadlineMs?: number): Promise<GuidanceResponse> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = send<GuidanceResponse>(message);
      if (deadlineMs === undefined) return (await reply) ?? FAILED;
      const deadline = createDeferred<GuidanceResponse>();
      timer = setTimeout(() => deadline.resolve(FAILED), deadlineMs);
      return (await Promise.race([reply, deadline.promise])) ?? FAILED;
    } catch {
      return FAILED;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async read(): Promise<GuidanceState> {
      const response = await post({ type: "BILAYER_READ_GUIDANCE" });
      // 读取失败抛错：调用方按“未知”保留可重试，不拿默认值冒充后台事实。
      if (response.ok !== true || typeof response.guidance !== "object" || !response.guidance)
        throw new Error("guidance_unavailable");
      return response.guidance as GuidanceState;
    },
    async mark(mark: GuidanceMark): Promise<{ ok: boolean }> {
      const response = await post({ type: "BILAYER_MARK_GUIDANCE", mark });
      return { ok: response.ok === true };
    },
    async claim(context, identity) {
      const response = await post({
        type: "BILAYER_CLAIM_AI_PROMPT",
        context,
        mediaId: identity.mediaId,
        contextKey: identity.contextKey,
      }, CLAIM_RESPONSE_MS);
      const receipt = response.reservation;
      const reservation = response.ok === true && response.allowed === true && typeof receipt?.id === "string"
        && receipt.id && Number.isSafeInteger(receipt.displayUntil) && Number.isSafeInteger(receipt.expiresAt)
        && receipt.displayUntil < receipt.expiresAt ? receipt : undefined;
      return { ok: response.ok === true, retryable: response.retryable === true, reservation };
    },
    async settle(identity, reservationId, exposed) {
      const response = await post({
        type: exposed ? "BILAYER_RECORD_AI_PROMPT_EXPOSURE" : "BILAYER_RELEASE_AI_PROMPT",
        ...identity,
        reservationId,
      }, SETTLE_RESPONSE_MS);
      return { ok: response.ok === true };
    },
    async dismissAi(): Promise<{ ok: boolean }> {
      const response = await post({ type: "BILAYER_DISMISS_AI_PROMPT" });
      return { ok: response.ok === true };
    },
  };
}

/** 本片引导协调器：与 player-menu/guidance 的返回结构一致，供 content 各处具名引用。 */
export interface PlaybackGuidance {
  showOnce(mark: GuidanceMark): Promise<boolean>;
  dismissAi(): Promise<{ ok: boolean }>;
}

export interface ContentGuidance {
  guidance: PlaybackGuidance;
  port: ContentGuidancePort;
}

/** content 侧唯一引导协调器实例：本片去重由它按 mediaId 重置。 */
export function createContentGuidance(send: RuntimeSend): ContentGuidance {
  const port = createGuidancePort(send);
  return { guidance: createPlaybackGuidance(port), port };
}

/** 引导只经这些已本地化 / 已投影的端口读写，不直接依赖 view 实现。 */
export interface GuideViewPort {
  active(): boolean;
  resolution(): SubtitleResolution;
  text(key: string, values?: Record<string, unknown>): string;
  /** 重新推送提示视图（controls 同时刷新入口 / 列 / 按钮）。 */
  controls(): void;
  dismissPrompt(): void;
  /** 传视口坐标；playerPrompts 负责换算到播放器局部坐标。 */
  coach(steps: PlayerCoachRequest[]): void;
}

export interface PlaybackGuidesDeps {
  state: PlaybackState;
  arbiter: PromptArbiter;
  guidance: PlaybackGuidance;
  port: ContentGuidancePort;
  view: GuideViewPort;
  siteId: string;
  dispatch(event: PlaybackSessionEvent): void;
  openSettings(tab: SettingsTab): void;
  openReason(request: { mediaId: string; contextKey: string; batchId: string | null }): Promise<void>;
  viewport(): { left?: number; top?: number; width: number; height: number };
  /** 入口卡就绪门控：播放器尺寸与控制栏挂载完成前延迟消费 entrySeen。 */
  isEntryReady?(): boolean;
  /** 当前渲染中的字幕行视口矩形，供面板引导避让字幕。 */
  getSubtitleRects?(): SubtitleRect[];
}

export interface PlaybackGuides {
  /** 会话进入 / 换片 / 离开：身份变化才作废旧许可，同一媒体重建保留本片去重。 */
  setPlayback(session: PlaybackSession | null): void;
  /** 每次复核 AI / 第二字幕缺失卡的相关性；其他已开提示保留，不抢占。 */
  evaluate(): void;
  /** 面板实测几何：null 表示面板关闭，只收起面板引导。 */
  panelCoach(targets: PanelGuideStep[] | null): void;
  dispose(): void;
}

const COACH_MESSAGE_KEYS: Record<PanelGuideStep["id"], string> = {
  second: "promptTourPanel",
  ai: "promptTourAi",
  options: "promptTourOptions",
};

const TIP_WIDTH = 310;
const TIP_HEIGHT = 156;
const GAP = 12;
const MARGIN = 16;
const EXPOSURE_RETRY_MS = 500;

export function createPlaybackGuides({
  state,
  arbiter,
  guidance,
  port,
  view,
  siteId,
  dispatch,
  openSettings,
  openReason,
  viewport,
  isEntryReady,
  getSubtitleRects,
}: PlaybackGuidesDeps): PlaybackGuides {
  let identity = { mediaId: "", contextKey: "" };
  /** 播放身份代际：A→B→A 的旧回包必须被拒绝，不能只比 mediaId。 */
  let generation = 0;
  let evaluating = false;
  let entryRequested = false;
  let aiRequested = false;
  let aiClaimPending = false;
  let unshown: { prompt: PromptView; release(): void } | null = null;
  let panelCoachRequested = false;
  /** 面板请求代际：关闭或换一组目标即递增，迟到的 panelSeen 不再显示 coach。 */
  let panelEpoch = 0;

  function languageLabel(language: string): string {
    const key = languageLabelKey(language);
    return key ? view.text(key) : language;
  }
  function targetLanguage(): string {
    return state.session?.targetLanguageOverride ?? state.settings.myLanguage;
  }
  function hasBlockingPrompt(): boolean {
    return arbiter.hasBlocking();
  }
  function dismiss(): void {
    if (unshown && arbiter.isShowingPrompt(unshown.prompt)) unshown.release();
    view.dismissPrompt();
    view.controls();
  }
  function offerEntry(session: PlaybackSession): void {
    const mediaId = session.mediaId;
    const token = generation;
    const stale = () =>
      token !== generation ||
      state.disposal.disposed ||
      state.session?.mediaId !== mediaId ||
      state.session?.contextKey !== session.contextKey;
    entryRequested = true;
    void port
      .read()
      .then((current) => {
        if (stale()) return;
        // 已看过：不显示也不再写，只把“本片入口已处理”记到会话上，让 AI 需求评估继续。
        if (!shouldShowGuidance(current, "entrySeen")) {
          dispatch({ type: "promptShown", prompt: "entry" });
          return;
        }
        // 有同级或更高优先级卡片在场时不抢先；低优先级胶囊允许被一次性卡片替换。
        if (hasBlockingPrompt()) {
          entryRequested = false;
          return;
        }
        return port.mark("entrySeen").then((result) => {
          // 保存失败：不宣称已记住，也不显示；下一次评估重试。
          if (!result.ok) {
            entryRequested = false;
            return;
          }
          if (stale()) return;
          dispatch({ type: "promptShown", prompt: "entry" });
          // 入口提示按站点说明真实入口；语言只出现在黄铜标签里，中文用全角冒号。
          const chip = `${view.text("commonMyLanguage")}${view.text("commonValueSeparator")}${languageLabel(targetLanguage())}`;
          const hint = view.text(siteId === "youtube" ? "promptHintYouTube"
            : siteId === "netflix" ? "promptHintNetflix"
            : siteId === "ted" ? "promptHintTED"
            : siteId === "vimeo" ? "promptHintVimeo" : "promptHintBilibili");
          arbiter.present("entry", {
            key: `entry:${mediaId}`,
            title: view.text("promptEntry"),
            message: hint,
            chip,
            variant: "first-run",
            primary: {
              label: view.text("promptChange"),
              run: () => {
                dismiss();
                openSettings("subtitles");
              },
            },
            close: dismiss,
          }, { flush: false });
          view.controls();
        });
      })
      .catch(() => {
        // 读取失败按“未知”处理：不显示、不写入，保留重试。
        entryRequested = false;
      });
  }
  function aiDemandContext(resolved: SubtitleResolution): Omit<AiPromptContext, "shownThisPlayback"> | null {
    if (resolved.secondChoice.kind !== "auto" || resolved.secondTrack !== null
      || resolved.second.source.kind !== "ai" || resolved.second.reason !== "providerMissing"
      || state.availability !== "available") return null;
    const context: Omit<AiPromptContext, "shownThisPlayback"> = {
      eligiblePlayback: view.active(),
      hasHumanSubtitleInMyLanguage: state.tracks.some(
        (track) =>
          track.format === "text" &&
          track.origin === "human" &&
          languageMatches(track.language, resolved.targetLanguage),
      ),
      providerConnected: state.readiness.configured,
    };
    return context.eligiblePlayback && !context.hasHumanSubtitleInMyLanguage && !context.providerConnected ? context : null;
  }
  function offerAiDemand(session: PlaybackSession): void {
    const context = aiDemandContext(view.resolution());
    if (!context) return;
    const { mediaId, contextKey } = session;
    const playback = { mediaId, contextKey };
    aiRequested = true;
    aiClaimPending = true;
    const token = generation;
    // 未展示的过时许可或被其他卡阻挡的许可不封死后续需求；在途时仍保持单飞。
    void port
      .claim({ ...context, shownThisPlayback: false }, playback)
      .then(({ ok, reservation, retryable }) => {
        if (token === generation) aiClaimPending = false;
        if (token !== generation || state.disposal.disposed || state.session?.mediaId !== mediaId
          || state.session.contextKey !== contextKey) {
          if (reservation) void port.settle(playback, reservation.id, false);
          return;
        }
        const resolved = view.resolution();
        if (!ok || retryable || !aiDemandContext(resolved) || hasBlockingPrompt()
          || (reservation && Date.now() >= reservation.displayUntil)) {
          aiRequested = false;
          if (reservation) void port.settle(playback, reservation.id, false);
          return;
        }
        if (!reservation) return;
        const { id, displayUntil, expiresAt } = reservation;
        const copy = mapPlaybackStatus({ source: "ai", cue: null, inFlight: 0,
          failure: { classification: "user_action", reason: "provider_missing" }, retryAt: null }, view.text);
        function release() {
          unshown = null;
          aiRequested = false;
          clearTimeout(expiry);
          void port.settle(playback, id, false);
        }
        async function record() {
          const result = await port.settle(playback, id, true);
          if (!result.ok && !state.disposal.disposed && Date.now() + EXPOSURE_RETRY_MS < expiresAt) {
            setTimeout(() => {
              if (!state.disposal.disposed && Date.now() < expiresAt) void record();
            }, EXPOSURE_RETRY_MS);
          }
        }
        const prompt: PromptView = {
          key: `aiDemand:${mediaId}`,
          title: copy.title,
          shortTitle: copy.shortTitle,
          message: view.text("promptAiDemandHint", { p1: languageLabel(resolved.aiTargetLanguage) }),
          shortMessage: copy.shortDetail,
          exposure: {
            expiresAt: displayUntil,
            observe() {
              if (unshown?.prompt !== prompt || !arbiter.isShowingPrompt(prompt)
                || token !== generation || state.disposal.disposed || Date.now() >= displayUntil
                || !aiDemandContext(view.resolution())) return;
              unshown = null;
              clearTimeout(expiry);
              dispatch({ type: "promptShown", prompt: "aiDemand" });
              void record();
            },
          },
          primary: {
            label: copy.primaryAction!.label,
            shortLabel: copy.primaryAction!.shortLabel,
            run: () => {
              dismiss();
              openSettings("ai");
            },
          },
          ...(copy.secondaryAction ? {
            secondary: {
              label: copy.secondaryAction.label,
              shortLabel: copy.secondaryAction.shortLabel,
              run: () => openReason({ mediaId, contextKey: session.contextKey, batchId: null }),
            },
          } : {}),
          errorLabel: view.text("playbackViewReasonFailed"),
          dismiss: {
            label: view.text("promptNoThanks"),
            run: () => {
              dismiss();
              void guidance.dismissAi();
            },
          },
          close: dismiss,
        };
        const expiry = setTimeout(() => {
          release();
          if (arbiter.isShowingPrompt(prompt)) dismiss();
        }, Math.max(0, displayUntil - Date.now()));
        unshown = { prompt, release };
        arbiter.present("aiDemand", prompt, { flush: false });
        view.controls();
      });
  }
  function coachSteps(targets: PanelGuideStep[]): PlayerCoachRequest[] {
    const bounds = viewport();
    const minX = (bounds.left ?? 0) + MARGIN;
    const maxX = (bounds.left ?? 0) + bounds.width - MARGIN;
    const minY = (bounds.top ?? 0) + MARGIN;
    const maxY = (bounds.top ?? 0) + bounds.height - MARGIN;
    const tipWidth = Math.min(TIP_WIDTH, Math.max(0, bounds.width - MARGIN * 2));
    const maxTipX = Math.max(minX, maxX - tipWidth);
    const maxTipY = Math.max(minY, maxY - TIP_HEIGHT);
    const subtitleTop = (getSubtitleRects?.() ?? []).reduce(
      (minTop, box) => (box.height > 0 ? Math.min(minTop, box.top) : minTop),
      Infinity,
    );
    return targets.slice(0, 3).map((target) => {
      const rect = target.rect;
      const right = rect.x + rect.width + GAP;
      const left = rect.x - tipWidth - GAP;
      const fitsRight = right + tipWidth <= maxX;
      const fitsLeft = left >= minX;
      let tipX: number;
      let tipY: number;
      if (fitsRight) {
        tipX = right;
        const centered = rect.y + rect.height / 2 - TIP_HEIGHT / 2;
        tipY = Math.max(minY, Math.min(centered, maxTipY));
      } else if (fitsLeft) {
        tipX = left;
        const centered = rect.y + rect.height / 2 - TIP_HEIGHT / 2;
        tipY = Math.max(minY, Math.min(centered, maxTipY));
      } else {
        tipX = Math.max(minX, Math.min(rect.x, maxTipX));
        const above = rect.y - TIP_HEIGHT - GAP;
        tipY = above >= minY ? above : Math.max(minY, Math.min(rect.y + rect.height + GAP, maxTipY));
      }
      tipX = Math.max(minX, Math.min(tipX, maxTipX));
      if (Number.isFinite(subtitleTop) && tipY + TIP_HEIGHT > subtitleTop - GAP) {
        tipY = Math.max(minY, subtitleTop - TIP_HEIGHT - GAP);
      }
      return {
        message: view.text(COACH_MESSAGE_KEYS[target.id]),
        target: rect,
        tip: { x: tipX, y: tipY },
      };
    });
  }
  return {
    setPlayback(session) {
      const next = session
        ? { mediaId: session.mediaId, contextKey: session.contextKey }
        : { mediaId: "", contextKey: "" };
      if (next.mediaId === identity.mediaId && next.contextKey === identity.contextKey) return;
      unshown?.release();
      identity = next;
      // 身份代际递增：A→B→A 的迟到回包同样被拒绝。
      generation++;
      panelEpoch++;
      entryRequested = false;
      aiRequested = false;
      aiClaimPending = false;
      panelCoachRequested = false;
      view.coach([]);
    },
    evaluate() {
      if (evaluating || state.disposal.disposed) return;
      const session = state.session;
      if (!session) return;
      if (unshown && !arbiter.isShowingPrompt(unshown.prompt)) unshown.release();
      if (hasBlockingPrompt() && !arbiter.isShowing("aiDemand", `aiDemand:${session.mediaId}`)
        && !arbiter.isShowing("secondMissing", `secondMissing:${session.mediaId}`)) return;
      const resolved = view.resolution();
      const demand = aiDemandContext(resolved);
      if (!aiClaimPending && !demand) aiRequested = false;
      // 只按当前业务事实撤下本模块负责的缺失卡，入口 / 费用 / 来源消失等其他卡不动。
      if (arbiter.isShowing("aiDemand", `aiDemand:${session.mediaId}`) && !demand) {
        dismiss();
      } else if (arbiter.isShowing("secondMissing", `secondMissing:${session.mediaId}`) && !resolved.secondMissing) dismiss();
      if (hasBlockingPrompt() || !view.active()) return;
      const pendingSecondMissing = arbiter.takePendingSecondMissing();
      if (pendingSecondMissing) {
        if (view.resolution().secondMissing && !session.promptsShown.secondMissing) {
          dispatch({ type: "promptShown", prompt: "secondMissing" });
          arbiter.present("secondMissing", pendingSecondMissing, { flush: false });
          view.controls();
          return;
        }
      }
      evaluating = true;
      try {
        // 入口与 AI 需求是两条独立的一次性曝光：入口已看过 / 已处理时仍要继续评估 AI。
        if (!session.promptsShown.entry && !entryRequested && (!isEntryReady || isEntryReady())) offerEntry(session);
        const live = state.session;
        if (!live || arbiter.current() || live.promptsShown.aiDemand || aiRequested) return;
        // 入口请求在途时先等它落地，避免同一时刻抢同一张卡片。
        if (!live.promptsShown.entry && entryRequested) return;
        offerAiDemand(live);
      } finally {
        evaluating = false;
      }
    },
    panelCoach(targets) {
      // 每次面板打开 / 关闭 / 换一组目标都递增代际：迟到的 panelSeen 不得在面板关闭后显示。
      const epoch = ++panelEpoch;
      if (!targets || !targets.length) {
        view.coach([]);
        return;
      }
      const session = state.session;
      if (!session || panelCoachRequested || state.disposal.disposed) return;
      panelCoachRequested = true;
      const token = generation;
      void guidance.showOnce("panelSeen").then((show) => {
        // 保存失败不算“已看过”：下一次面板打开可再试。
        if (!show) panelCoachRequested = false;
        if (!show || epoch !== panelEpoch || token !== generation || state.disposal.disposed) return;
        view.coach(coachSteps(targets));
      });
    },
    dispose() {
      panelEpoch++;
      view.coach([]);
      unshown?.release();
      arbiter.dispose();
    },
  };
}
