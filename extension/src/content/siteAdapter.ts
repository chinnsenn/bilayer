import type { Cue, MediaContext, NativeSelectionEvent, NativeSelectionSnapshot, Track } from "../runtimeTypes";
import type { PlayerMenuAction } from "../../../ui/src/contracts/playerMenu";
import type { NetflixPlotMetadata } from "../episodePlotContext";
export interface GeometryFrame {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SubtitleResponse {
  text?: string;
  contentType?: string;
  format?: string;
  [key: string]: unknown;
}

export interface ReadDiagnostic {
  format?: string;
  parseError?: string;
  cueCount?: number;
  [key: string]: unknown;
}

export interface ColumnItem {
  id: string;
  label: string;
  selected: boolean;
  disabled: boolean;
  hint: string;
}

export interface ColumnModel {
  title: string;
  items: ColumnItem[];
}
export type Disposer = () => void;
// adapter 向 content 交付的页面轨道报告；playerApi 标记「这是播放器当前上下文的权威清单」。
export interface SiteTrackReport {
  payload?: unknown;
  tracks: Track[];
  contextChanged?: boolean;
  playerApi?: boolean;
  tracksComplete?: boolean;
  tracksUnread?: boolean;
  playerTrackKey?: string;
  readDiagnostic?: ReadDiagnostic | null;
  contextKey?: string;
  mediaId?: string;
  watchId?: string;
  page?: unknown;
}

export interface PlaybackHandlers {
  timeupdate?: () => void;
  seeked?: () => void;
  ratechange?: () => void;
  play?: () => void;
  pause?: () => void;
  fullscreenchange?: () => void;
}

export interface TranslationLanguageOption {
  languageCode: string;
  languageName: string;
}
export type NativeSelectionResult = { ok: true } | { ok: false; reason: "unavailable" | "context_changed" | "track_unavailable" | "not_text" | "aborted" | "superseded" | "confirmation_failed" };
export interface NativeSelection {
  /** unknown 与 off 分开；初读 / 显式刷新可 query，禁止周期性选轨查询。 */
  read(): Promise<NativeSelectionSnapshot>;
  /** 只接受当前 context 的文本轨，写后回读；signal、换片和更晚用户选择使事务失效，无持久化副作用。 */
  select(trackKey: string, options: { signal: AbortSignal }): Promise<NativeSelectionResult>;
  /** 初订阅交付当前已知快照；自有操作凭操作 ID / 下载事务判定，不发布临时 Off。外部 Off 必须上报供 R1 选回并隐藏。 */
  observe(listener: (event: NativeSelectionEvent) => void): Disposer;
}
export interface AdapterGeometrySnapshot {
  /** 覆盖层绘制框；使用 geometry.coordinateSpace 指定的挂载坐标系。 */
  frame: GeometryFrame | null;
  /** 播放器边界，始终为 getBoundingClientRect() 的视口坐标，不随 coordinateSpace 改变。 */
  playerBounds: GeometryFrame | null;
  /** 控制栏边界，始终为视口坐标。 */
  controlsBounds: GeometryFrame | null;
  controlsVisible: boolean;
  /** 原生菜单边界，始终为视口坐标。 */
  nativeMenuBounds?: GeometryFrame | null;
}
export interface AdapterGeometry {
  /** 只描述 frame 与覆盖层挂载的坐标系；不适用于任何 bounds 字段。 */
  readonly coordinateSpace: "viewport" | "player";
  getMountTarget(): Element | null;
  getFrame(): AdapterGeometrySnapshot;
  observe(listener: (snapshot: AdapterGeometrySnapshot) => void): Disposer;
}
export interface AdapterControlsBehavior {
  readonly displayToggleWithNativeMenu?: boolean;
  readonly keepButtonWithNativeMenu?: boolean;
  readonly pinBeforeAnchor?: boolean;
  readonly omitSlotMargin?: boolean;
  readonly hideNativeStyle?: string;
}
export interface AdapterControls {
  getMount(): { host: Element; before: Element | null } | null;
  getAnchor(): Element | null;
  /** 初订阅即通知；只观察局部 controls 根，根重建重绑，不永久观察全树。 */
  observe(listener: () => void): Disposer;
}
export interface SubtitleToggleState { active: boolean; visible: boolean; siteLanguage: string }
export interface SubtitleToggleController { update(state: SubtitleToggleState): void; dispose(): void }
/** YouTube 在构造时装早期门卫；仅 active 接管 CC / c，一次手势一次回调，排除编辑 / IME / 修饰键；不切原生轨。
 * 保留 button / 图标 / 焦点，pressed 表示 visible；退出恢复宿主最新属性。Bilibili 阶段四不绑定，阶段五菜单动作共用显示意愿。
 */
export interface SubtitleToggle {
  bind(options: { onToggleVisibility(): void }): SubtitleToggleController;
}
export interface NativeMenuController { update(): void; dispose(): void; readonly status: "mounted" | "unavailable" }
export interface NativeMenu {
  /** mounted 才隐藏 glyph；失败明确 unavailable / onUnsupported，返回具名 controller。 */
  observe(options: {
    render(): ColumnModel;
    onAction(action: PlayerMenuAction): void;
    onUnsupported(): void;
    onMore(): void;
    onOpenAppearance?(): void;
  }): NativeMenuController;
  /** 接管权限驱动菜单，字幕画面切换独立于菜单状态。 */
  setActive?(active: boolean): void;
  close(): void;
}
interface SiteAdapterBase {
  readonly siteId: string;
  mediaContext(url?: string): MediaContext | null;
  injectBridge(): Promise<boolean>;
  /** 初订阅交付当前已知快照；公共轨道元数据禁止携带 URL / cookie / headers。 */
  observePageData(subscriber: (report: SiteTrackReport) => void): Disposer;
  requestTracks(options?: { force?: boolean }): unknown;
  findVideo(): HTMLVideoElement | null;
  observeVideos(onVideo: (video: HTMLVideoElement | null) => void): Disposer;
  bindPlayback(video: HTMLVideoElement, handlers?: PlaybackHandlers): Disposer;
  setNativeSubtitlesHidden(hidden: boolean): void;
  geometry: AdapterGeometry;
  controls: AdapterControls;
  controlsBehavior?: AdapterControlsBehavior;
  subtitleToggle?: SubtitleToggle;
  getSubtitleCues?(track: Track, options?: { signal?: AbortSignal }): Promise<Cue[]>;
  loadTrack?(track: Track, options?: { signal?: AbortSignal }): Promise<SubtitleResponse>;
  normalizeSubtitleResponse?(response: SubtitleResponse, track: Track): Cue[];
  subtitleReadDiagnostic?(response: SubtitleResponse, cues: Cue[]): ReadDiagnostic | null;
  setTranslationLanguage?(value: string): boolean;
  getTranslationLanguages?(): TranslationLanguageOption[];
  /** 仅术语表开启后读取隔离侧当前 watch DOM；不扩展普通字幕桥的公开载荷。 */
  getWorkTitle?(): string;
  readEpisodePlot?(): Promise<NetflixPlotMetadata | undefined>;
  clearPlayerContext?(options?: { routeTransition?: boolean; previousContextKey?: string; preserveContextKey?: string }): void;
  getFullscreenTargetPredicate?(): ((element: Element) => boolean) | undefined;
  /** 幂等；撤销事件 / 局部 observers / geometry / bridge pending 与扩展样式，先解绑旧播放器再绑新对象。 */
  dispose(): void;
}
/** L1 必须具有完整选轨能力，L2 再增加完整菜单能力；CC 接管与 L2 无关。Netflix / YouTube=L2，Bilibili=L1。
 * setNativeSubtitlesHidden 只隐藏渲染，false 完整撤销样式，永不切 Off；接管门控归公共 session。
 */
export type SiteAdapter = SiteAdapterBase & (
  | { capabilities: "L0"; nativeSelection?: never; nativeMenu?: never }
  | { capabilities: "L1"; nativeSelection: NativeSelection; nativeMenu?: never }
  | { capabilities: "L2"; nativeSelection: NativeSelection; nativeMenu: NativeMenu }
);
