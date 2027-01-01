
import type { Cue, RuntimeSettings, Track, TranslationCacheIdentity } from "../runtimeTypes";
import type { PlayerMenuAction, PlayerMenuState } from "../../../ui/src/contracts/playerMenu";
import type { DiagnosticContext } from "../diagnosticsTypes";
import type { ContentSettings } from "../settingsTypes";
import type { ProviderCostInfo } from "../providerPresets";
import type { ProviderHealthEntry } from "../providerHealth";
import type { GeometryFrame, SubtitleResponse, ReadDiagnostic, ColumnModel, SiteTrackReport } from "./siteAdapter";
import type { DispatchCapacity } from "./translation_dispatch_capacity";
export type {
  SiteAdapter, GeometryFrame, SubtitleResponse, ReadDiagnostic, ColumnItem, ColumnModel, SiteTrackReport,
  PlaybackHandlers, TranslationLanguageOption
} from "./siteAdapter";

export type { Cue, RuntimeSettings, Track };

// content 侧沿用轨道合同；站点 adapter 只扩展字段，不另立第二份轨道模型。
export type ContentTrack = Track;


// 站点注册表给出的媒体上下文；content 只读这些字段，站点可再补充私有键。
export interface MediaContext {
  siteId: string;
  siteName: string;
  active: boolean;
  isPlaybackPage: boolean;
  mediaId: string;
  watchId: string;
  contextKey: string;
  playbackUrl: string;
  url: string;
}



// 快捷菜单投影与动作直接复用 ui/src/contracts 的合同，避免第三份菜单形状。
export type QuickMenuState = PlayerMenuState;
export type QuickMenuAction = PlayerMenuAction;

export type CueWithId = Cue & { id?: string; [key: string]: unknown };
export type CueMap = Record<string, CueWithId[]>;
export type QuickMenuRole = "primary" | "secondary" | "aiSource";

// ---- 扩展 runtime（browser/chrome 兼容子集）----

// ---- 翻译渲染投影与失败视图（translation_render_model / translation_prefetch_scheduler）----

/** 失败分类：与块级责任一致，渲染与提示只看这三类。 */
export type TranslationFailureCategory = "transient" | "rate_limit" | "user_action";

/** 块失败的用户可见摘要：reason 是后台白名单错误码，classification 决定提示形状。 */
export interface TranslationFailureView {
  classification: TranslationFailureCategory;
  reason: string;
  /** 失败块的隐藏排障批次标识：只写入 DOM data-batch 与诊断导出，永不进入可见文案。 */
  batchId?: string;
  retryAt?: number;
}

/** 逐 cue 请求关联；只含非秘密批次/行身份，报文仍只在后台与设置页。 */
export interface CueRequestRef {
  task: "translation" | "annotation";
  batchId: string;
  cueId: string | null;
  /** 同一句同时存在注音请求时附带；只允许 annotation。 */
  related?: CueRequestRef;
}

/**
 * 渲染只读投影：第二行正文、失败留空与在途等待。
 * 呈现层只依赖这几条读取，不 import 调度器、端口或 runtime。
 */
export interface TranslationRenderProjection {
  secondLine(cueId: string): string;
  isFailed(cueId: string): boolean;
  isPending(cueId: string): boolean;
  /** 该 cue 的译文由哪次真实块请求产生；缓存命中或未知返回 null。 */
  request(cueId: string): CueRequestRef | null;
  /** 当前译文投影绑定的来源时间线版本摘要；无活动 AI 来源时返回空串。 */
  sourceVersion?: () => string;
  /** Called only after an accepted AI cue is rendered in a visible playback window. */
  observeDisplayed?: (cueId: string) => void;
  failure(): TranslationFailureView | null;
  consecutiveFailures(): number;
}

/** BILAYER_GET_STATE 的翻译段：真实执行中的块数、失败摘要与下一重试时间。 */
export interface TranslationPipelineStatus {
  phase: string;
  accepted: number;
  consecutiveFailures: number;
  inFlight: number;
  retryAt: number | null;
  failure: TranslationFailureView | null;
}

// ---- 独立日语注音调度（japaneseAnnotationScheduler）----

// 后台按正文版本确认的 UTF-16 span；未知词不产生 span，整条注音回退为正文。
export interface AnnotationReadingSpan {
  start: number;
  end: number;
  surface: string;
  reading: string;
}

export interface JapaneseAnnotationRowInput {
  key?: unknown;
  body?: unknown;
  bodyVersion?: unknown;
  contextBefore?: unknown;
  contextAfter?: unknown;
  active?: unknown;
}

export interface JapaneseAnnotationUpdate {
  enabled?: unknown;
  visible?: unknown;
  identity?: unknown;
  contextKey?: unknown;
  contextCount?: unknown;
  rows?: unknown;
}

export interface JapaneseAnnotationPrepareItem {
  id: string;
  bodyVersion: string;
  body: string;
  contextBefore: string[];
  contextAfter: string[];
}

export interface JapaneseAnnotationPrepareRequest {
  type: "BILAYER_PREPARE_JA_ANNOTATION";
  contextKey: string;
  contextCount: number;
  contextBefore: string[];
  contextAfter: string[];
  items: JapaneseAnnotationPrepareItem[];
}

// 候选选择：只回传 occurrence/candidate ID，正文与 span 仍由后台验证后重算。
export interface JapaneseAnnotationPrepareItemResult {
  id?: string;
  bodyVersion?: string;
  status?: string;
  reason?: string | null;
  selections?: unknown;
}

export interface JapaneseAnnotationDispatchPlan {
  nonce: string;
  cueIds?: string[];
  characters?: number;
  expiresAt?: number;
}

export interface JapaneseAnnotationPrepareResponse {
  ok?: boolean;
  errorCode?: string;
  requestCount?: number;
  items?: JapaneseAnnotationPrepareItemResult[];
  dispatches?: JapaneseAnnotationDispatchPlan[];
  dictionaryFingerprint?: string;
  annotationSemantics?: string;
}

export interface JapaneseAnnotationDispatchRequest {
  type: "BILAYER_DISPATCH_JA_ANNOTATION";
  nonce: string;
  contextKey: string;
}

export interface JapaneseAnnotationCancelRequest {
  type: "BILAYER_CANCEL_JA_ANNOTATION";
  nonce: string;
  contextKey: string;
}

export interface JapaneseAnnotationDispatchResponse {
  ok?: boolean;
  errorCode?: string;
  requestCount?: number;
  items?: JapaneseAnnotationPrepareItemResult[];
  /** 本次真实派生的诊断 batchId；缓存或未派发时缺失。 */
  batchId?: string;
}

export interface JapaneseAnnotationStatus {
  enabled: boolean;
  count: number;
  pending: number;
  failed: number;
  sessionEntries: number;
}

export interface JapaneseAnnotationSchedulerOptions {
  capacity: Pick<DispatchCapacity, "acquire">;
  prepare?: (request: JapaneseAnnotationPrepareRequest) =>
    JapaneseAnnotationPrepareResponse | undefined | Promise<JapaneseAnnotationPrepareResponse | undefined>;
  dispatch?: (request: JapaneseAnnotationDispatchRequest) =>
    JapaneseAnnotationDispatchResponse | undefined | Promise<JapaneseAnnotationDispatchResponse | undefined>;
  cancel?: (request: JapaneseAnnotationCancelRequest) => unknown;
  onUpdate?: () => void;
}

export interface JapaneseAnnotationScheduler {
  update(source?: JapaneseAnnotationUpdate): void;
  clear(options?: { clearSession?: boolean }): void;
  decorate<T extends Cue>(cues: readonly T[] | null | undefined, roleKey?: string | ((cue: T, index: number) => string | undefined)):
    Array<T & { annotations?: AnnotationReadingSpan[] }>;
  /** 该行注音由哪次真实派生产生；缓存或未派发返回 null。 */
  requestFor(key: string): CueRequestRef | null;
  status(): JapaneseAnnotationStatus;
}

// ---- 字幕解析与数据层（subtitleParser / subtitleStore）----

/** XML 计时元数据：tickRate 换算 `t` 单位，frameRate 换算 `f` 单位。 */
export interface SubtitleTiming {
  tickRate: number;
  frameRate: number;
}

/** 未校验的 JSON 节点：解析器只做字段探测，不做 schema 断言。 */
export type SubtitleJsonObject = Record<string, unknown>;

/** 后台字幕下载消息的响应；字段缺失表示读取失败，由调用方按 ok/error 判定。 */
export interface SubtitleFetchResponse {
  ok?: boolean;
  error?: string;
  status?: number;
  text?: string;
  contentType?: string;
  url?: string;
}

/** 在途后台下载的登记项：clear() 时统一拒绝并摘除 abort 监听。 */
export interface PendingSubtitleRequest {
  reject(error: Error): void;
  cleanup(): void;
}

/** 同轨合并的单飞任务：job 供并发调用方共享，controller 供 clear() 中止。 */
export interface LoadingSubtitleRequest {
  job: Promise<readonly Readonly<Cue>[]>;
  controller: AbortController;
}

// store 只读取缓存键、待解析地址与解析标记；站点私有字段仍由 adapter 持有。
export type SubtitleStoreTrack = ContentTrack & {
  url?: string;
  needsResolution?: boolean;
};

export interface SubtitleStore {
  load(track: SubtitleStoreTrack): Promise<readonly Readonly<Cue>[]>;
  clear(): void;
}

/** 解析 0 cue 时的错误载荷：adapter 只能附加受限诊断，正文仍留在 adapter。 */
export interface SubtitleParseError extends Error {
  readDiagnostic?: ReadDiagnostic;
}

/** content 侧读取的扩展 runtime 子集（browser/chrome 兼容）。 */
export interface SubtitleFetchRuntime {
  runtime?: {
    sendMessage?(message: unknown, callback: (response?: unknown) => void): void;
    lastError?: { message?: string };
  };
}

// ---- 原生字幕遮蔽策略（nativeSubtitleVisibility）----

/** 策略输入：全部来自已解析状态，不读播放器或 DOM。 */
export interface NativeSubtitleVisibilityInput {
  active: boolean;
  nativeOff: boolean;
  subtitlesVisible: boolean;
  hasActiveCue: boolean;
  /** Bilayer 已接管并持有当前已加载的文本轨时，句间空隙保持隐藏原生字幕防闪现。 */
  ownsRendering?: boolean;
}

// ---- overlay 挂载（fullscreenMount）----

/** overlay host 元素：fullscreen 管理器在自身记录挂载目标与监听安装状态。 */
export interface MountHost extends HTMLElement {
  __bilayer_mountedKey?: Element | null;
  __fullscreenInstalled?: boolean;
}

export type MountTargetResolver = () => Element | null;
export type FullscreenTargetPredicate = (element: Element) => boolean;

/** Safari 的 webkit 前缀全屏元素；标准 lib.dom 的 Document 未声明该成员。 */
export interface DocumentWithWebkitFullscreen extends Document {
  webkitFullscreenElement?: Element | null;
}

// ---- content 主协调器（content.ts）合同 ----
// 站点 adapter 返回的轨道比 UI 合同多出站点私有的下载/解析字段；这里只补 content 与 store 实际读取的成员。
export type AdapterTrack = ContentTrack & {
  url?: string;
  needsResolution?: boolean;
  mediaId?: string;
  nativeName?: string;
  format?: string;
  source?: string;
  priority?: number;
  trackId?: string;
};



export type SubtitleAvailability = "unknown" | "unread" | "none" | "available";

// 每行正文读取结果：错误与 Bilibili 受限诊断分开保存，诊断只在错误路径出现。
export interface SubtitleLoadStatus {
  cueCount: number;
  error: string;
  readDiagnostic?: NormalizedReadDiagnostic | null;
}

export type SubtitleLoadStatusMap = Record<QuickMenuRole, SubtitleLoadStatus>;

// background 的就绪度快照：含中性 / AI 无字幕提示，全部文案由后台本地化，content 只转述。
export interface AiReadiness {
  configured: boolean;
  providerName?: string | null;
  cacheIdentity: TranslationCacheIdentity | null;
  billing: ProviderCostInfo;
  notice: string | null;
  tracksNotice: string;
  noSubtitlesNotice: string;
  unreadNotice: string;
  health?: ProviderHealthEntry | null;
  healthBootId?: string;
}

// 播放设置合同不含 providers；时间偏移和播放覆盖只存在 PlaybackSession。
export type { ContentSettings };

// Bilibili 后台只透出白名单内的阶段/原因、可选 HTTP 状态与受限轨道查找结果。
export interface NormalizedReadDiagnostic {
  stage: string;
  reason: string;
  httpStatus?: number;
  trackLookup?: {
    source: "native-wbi";
    requestedTrackKey?: string;
    availableTrackCount: number;
    availableTrackKeys: string[];
  };
}

// ---- WebExtension runtime 的最小表面（content 只用到这些成员）----
// 浏览器 API 形状由宿主提供，这里只声明 content 实际调用到的部分，外部消息一律按 unknown 收窄。
export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface RuntimeMessageSender {
  id?: string;
  url?: string;
  tab?: { url?: string };
}

export type RuntimeMessageListener = (
  message: unknown,
  sender: RuntimeMessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | undefined;

export interface ExtensionRuntime {
  [key: string]: unknown;
  runtime: {
    id?: string;
    lastError?: { message?: string } | null;
    sendMessage(message: unknown, callback?: (response: unknown) => void): void;
    getURL(path: string): string;
    onMessage: { addListener(listener: RuntimeMessageListener): void };
  };
  storage: {
    local: {
      get(keys: string[], callback: (items: Record<string, unknown>) => void): void;
      set(items: Record<string, unknown>, callback?: () => void): unknown;
    };
    onChanged: {
      addListener(listener: (changes: Record<string, StorageChange>, areaName: string) => void): void;
    };
  };
}

// setTimeout 在 DOM 与 Node 类型下句柄不同；content 同时被两者检查，这里统一声明。
export type TimerHandle = number | NodeJS.Timeout;

// 渲染用的注音来源：时间线 + 轨道身份 + 当前可见 cue。
export interface AnnotationTimelineSource {
  timeline: ReadonlyArray<Cue & { sourceIndex?: number }>;
  trackKey: string;
  language?: string;
  visibleCues?: ReadonlyArray<Cue & { sourceIndex?: number }>;
}

export interface AnnotationViewSources {
  primarySources?: AnnotationTimelineSource[];
  secondarySources?: AnnotationTimelineSource[];
}

// 菜单/列投影返回的公开轨道元数据：不含 URL 与站点私有字段。
export interface PublicTrackMetadata {
  key: string;
  label: string;
  language: string;
  type: string;
  subtitleSource?: string;
  translationLanguageCode?: string;
}
