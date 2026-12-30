// [INPUT]: 浏览器运行时、站点适配器、共享设置与播放器事件。
// [OUTPUT]: 提供内容脚本启动、嵌入帧分流、站点撤权清理与幂等卸载。
// [POS]: content/ 的组合根，连接字幕、AI 门控术语表、菜单、窗口级抽屉与编辑暂停租约。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { isRegisteredLocale, resolveNativeCopyLocale, translator as uiTranslator, type Locale } from "../i18n";
import { systemClock } from "../systemClock";
// content 仅随包打入精简英文子集，非英文按需经后台读取包内子集，避免宿主策略阻断且不膨胀 content bundle。
import { contentEnglishFallback } from "../contentEnglishFallback";
import * as registry from "../siteRegistry";
import { createContentSettings } from "../settingsDefaults";
import { startVimeoEmbed } from "./vimeoEmbed";
import { startYouTubeEmbed } from "./youtubeEmbed";
import { createSiteAdapter } from "./siteAdapterRegistry";
import { createPlayerSettingsButton } from "./playerSettingsButton";
import { createSecondarySubtitleColumn } from "./secondarySubtitleColumn";
import { createPlayerPrompts } from "./playerPrompts";
import { createPromptArbiter } from "./promptArbiter";
import { createSubtitleOverlay } from "./overlay";
import { createSettingsDrawer } from "./settingsDrawer";
import { createSubtitleStore } from "./subtitleStore";
import { createPlaybackState } from "./playbackState";
import { createPlaybackView } from "./playbackView";
import { createPlaybackTranslation } from "./playbackTranslation";
import { createPlaybackGlossary } from "./playbackGlossary";
import { createBlockMessagePort } from "./translationBlockMessages";
import { createPlaybackCoordinator } from "./playbackCoordinator";
import { createSubtitleLoading } from "./subtitleLoading";
import { createPlaybackMessages } from "./playbackMessages";
import { createPlaybackSettings } from "./playbackSettings";
import { createContentContextMenu, type ContentContextMenuController } from "./contentContextMenu";
import { createContentPlaybackLoop } from "./contentPlaybackLoop";
import {
  createPlayerAppearanceEdit, type PlayerAppearanceEdit,
} from "./playerAppearanceEdit";
import { createPlayerEditPause, type EditMedia, type EditVideo } from "./playerEditPause";
import type { GlossaryDrawerSelection } from "../glossary";
import { createContentGuidance, createPlaybackGuides } from "./guidancePort";
import { createContextTransport, createGuardedRuntime } from "./extensionTransport";
import type { SiteAdapter } from "./siteAdapter";
import type { PlaybackView } from "./playbackView";
import type { ContentRuntime } from "./ports";
import type { PlayerMenuAction } from "../../../ui/src/contracts/playerMenu";
import type { RuntimeMessageListener, TimerHandle } from "./types";

export function startContent() {
  const runtime = globalThis.browser ?? globalThis.chrome;
  // 隐身 / 隐私窗口只认扩展自身上下文：storage.local 在隐身窗口是另一套快照，不能拿它判断。
  const privateWindow = (runtime as unknown as ContentRuntime).extension?.inIncognitoContext === true;
  if (registry.youtubeEmbedId(location.href)) {
    return privateWindow ? { dispose() {} } : startYouTubeEmbed(runtime as typeof chrome);
  }
  if (window.top && window.top !== window) {
    const frame = registry.siteForUrl(location.href);
    return !privateWindow && frame?.siteId === "vimeo" && frame.isPlaybackPage
      ? startVimeoEmbed(runtime as typeof chrome)
      : { dispose() {} };
  }
  const browserLanguage = navigator.language;
  const state = createPlaybackState(createContentSettings({}, browserLanguage));
  // 失效与卸载只认这两个事实：所有消息边界都经同一传输自检，卸载仍走下面的幂等 dispose。
  const transport = createContextTransport(runtime as unknown as ContentRuntime, {
    disposed: () => state.disposal.disposed,
    lost: () => dispose(),
  });
  // 适配器与字幕下载共用同一条传输：它们各自直接往返，也必须走同一条失效与卸载路径。
  const contentRuntime = createGuardedRuntime(runtime as unknown as ContentRuntime, {
    disposed: () => state.disposal.disposed,
    lost: () => dispose(),
  });
  const site = registry.siteForUrl(location.href);
  const optional = !!site && registry.getSite(site.siteId)?.registration === "optional";
  // 动态注册与已打开页面补装可并发到达。隔离世界中仅保留一份活动实例。
  const scope = globalThis as typeof globalThis & { bilayerOptionalDispose?: () => void };
  if (optional && scope.bilayerOptionalDispose) return { dispose: scope.bilayerOptionalDispose };
  const options = { runtime: contentRuntime, registry };
  const resolvedAdapter = createSiteAdapter(site?.siteId ?? "", options);
  if (!resolvedAdapter) return { dispose() {} };
  const adapter: SiteAdapter = resolvedAdapter;
  // 桥与 CC 早期门卫先安装，存储 / 本地化初始化不阻塞页面数据观察。
  if (optional) scope.bilayerOptionalDispose = dispose;
  else void adapter.injectBridge();
  const disposers: (() => void)[] = [];
  const store = createSubtitleStore(adapter, contentRuntime);
  const overlay = createSubtitleOverlay({
    coordinateSpace: adapter.geometry.coordinateSpace,
    getMountTarget: () => adapter.geometry.getMountTarget(),
    getMountFrame: () => adapter.geometry.getFrame().frame,
    onSubtitleLayout: () => prompts.refreshPosition(),
    onCueVisibilityChange: (visible) => view.setOverlayCueVisible(visible),
  });
  // 翻译初始化前先用英文包兜底，焦点行从首帧起就有可访问名；initialize 后按界面语言覆盖。
  overlay.setLineLabels({
    primary: contentEnglishFallback["playbackLineMenuPrimary"] ?? "",
    secondary: contentEnglishFallback["playbackLineMenuSecondary"] ?? "",
  });
  const prompts = createPlayerPrompts({ adapter, getSubtitleRects: overlay.getSubtitleRects });
  const arbiter = createPromptArbiter({
    prompts,
    isActive: () => view.active(),
    isDisposed: () => state.disposal.disposed,
    hasSession: () => state.session !== null,
    text: (key, values) => view.text(key, values),
    onTracksNoticeExpired: (mediaId) => {
      if (state.session?.mediaId === mediaId) view.render();
    },
    privateWindow,
  });

  let settingsDrawerUrl = runtime.runtime.getURL("settings.html");
  let settingsDrawerContextKey = "";
  let drawerFocusRestore: ((opener: HTMLElement | null) => boolean) | null = null;
  // 抽屉只发入口 / 角色动作；调整模式与持久化都留在 content，关闭抽屉不终止。
  let appearanceEdit: PlayerAppearanceEdit | null = null;
  let contextMenuController: ContentContextMenuController | null = null;
  // 媒体事件端口：只暴露播放 / 暂停事实与当前视频；程序化事件的消费仍由 playerAppearanceEdit 自己负责。
  type MediaEventTarget = {
    addEventListener(type: "play" | "pause", listener: () => void): void;
    removeEventListener(type: "play" | "pause", listener: () => void): void;
  };
  const appearanceMedia: EditMedia = {
    getVideo: () => state.video,
    observe: (video: EditVideo, listener) => {
      const target = video as EditVideo & MediaEventTarget;
      if (typeof target.addEventListener !== "function" || typeof target.removeEventListener !== "function") {
        return () => {};
      }
      const onPlay = () => listener("play");
      const onPause = () => listener("pause");
      target.addEventListener("play", onPlay);
      target.addEventListener("pause", onPause);
      return () => {
        target.removeEventListener("play", onPlay);
        target.removeEventListener("pause", onPause);
      };
    },
  };
  let compactMenuOpen = false;
  function syncPromptVisibility(): void {
    prompts.setSuppressed?.(compactMenuOpen || settingsDrawer.isOpen);
  }
  const settingsDrawer = createSettingsDrawer({
    getUrl: () => settingsDrawerUrl,
    restoreFocus: (opener) => {
      const restore = drawerFocusRestore;
      drawerFocusRestore = null;
      return restore?.(opener) ?? false;
    },
    getPlayerBounds: () => adapter.geometry.coordinateSpace === "viewport"
      ? { left: 0, top: 0, width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
      : adapter.geometry.getFrame().playerBounds,
    onInsetChange: (right) => overlay.setRightInset?.(right),
    onAppearanceEdit: (action) => appearanceEdit?.handle(action),
    onGlossaryEdit: (action) => {
      if (action === "enter") editPause.enter("glossary");
      else { editPause.exit("glossary"); glossary.refresh(); }
    },
    onOpen: syncPromptVisibility,
    onClose: () => {
      syncPromptVisibility();
      editPause.exit("glossary");
      if (!state.disposal.disposed) glossary.refresh();
      void send({ type: "BILAYER_REVOKE_SETTINGS_DRAWER", token: new URL(settingsDrawerUrl).hash.slice(1) }).catch(() => null);
    },
  });
  // Chrome 111 尚无 Promise.withResolvers，回调式传输只能用执行器形式。
  function send<T = unknown>(message: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      transport(message, (response, error) => {
        if (error) reject(error);
        else resolve(response as T);
      });
    });
  }
  async function openPlaybackReason({ mediaId, contextKey, batchId }: { mediaId: string; contextKey: string; batchId: string | null }): Promise<void> {
    const session = state.session;
    if (!session || session.mediaId !== mediaId || session.contextKey !== contextKey) throw new Error("context_changed");
    if (batchId) {
      const result = await send<{ ok?: boolean; errorCode?: string }>({ type: "BILAYER_OPEN_CUE_DIAGNOSTICS",
        mediaId, contextKey, task: "translation", batchId }).catch(() => null);
      if (result?.ok === true) return;
      if (result?.errorCode !== "not_found" && result?.errorCode !== "ambiguous") throw new Error("reason_unavailable");
    }
    const result = await send<{ ok?: boolean }>({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "data" }).catch(() => null);
    if (result?.ok !== true) throw new Error("status_unavailable");
  }
  // 引导 IO 与“本片去重”分开：端口只发消息，协调器按 mediaId 重置本片许可。
  const { guidance, port: guidancePort } = createContentGuidance(send);
  // 引导只读写已本地化的本片事实：入口提示、AI 需求卡与面板 coach 共用一份去重。
  const guides = createPlaybackGuides({
    state,
    arbiter,
    guidance,
    port: guidancePort,
    view: {
      active: () => view.active(),
      resolution: () => view.resolution(),
      text: (key, values) => view.text(key, values),
      controls: () => view.controls(),
      dismissPrompt: () => view.dismissPrompt(),
      coach: (steps) => prompts.coach(steps),
    },
    siteId: adapter.siteId,
    dispatch: (event) => coordinator.dispatch(event),
    openSettings: (tab) => {
      void send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab }).catch(() => null);
    },
    openReason: openPlaybackReason,
    viewport: () => {
      const bounds = adapter.geometry.getFrame().playerBounds;
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
      }
      return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    },
    isEntryReady: () => {
      const frame = adapter.geometry.getFrame();
      if ("playerBounds" in frame) {
        const bounds = frame.playerBounds;
        if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return false;
        const controls = frame.controlsBounds;
        const controlsReady = Boolean(controls && controls.width > 0 && controls.height > 0)
          || Boolean(adapter.controls.getAnchor()?.isConnected);
        if (!controlsReady) return false;
      }
      const video = state.video;
      if (video) {
        const loadingStream = Boolean(video.currentSrc || video.src)
          || (typeof video.networkState === "number" && video.networkState > 0);
        if (loadingStream && typeof video.readyState === "number" && video.readyState < 1) return false;
      }
      return true;
    },
    getSubtitleRects: () => overlay.getSubtitleRects(),
  });
  const glossary = createPlaybackGlossary({
    state,
    adapter,
    resolution: () => view.resolution(),
    send,
    update: () => view.controls(),
  });
  async function openGlossary(intent: GlossaryDrawerSelection["intent"], entityId?: string, sourceText?: string): Promise<boolean> {
    const value = state.glossary;
    if (!value || value.mediaId !== state.session?.mediaId || value.contextKey !== state.session?.contextKey) return false;
    if (intent === "add") editPause.enter("glossary");
    const target = { mediaId: value.mediaId, contextKey: value.contextKey,
      sourceLanguage: value.sourceLanguage, targetLanguage: value.targetLanguage,
      ...(value.workId ? { workId: value.workId } : {}),
      ...(value.title ? { title: value.title } : {}),
      ...(value.netflixId ? { netflixId: value.netflixId } : {}),
      ...(value.netflixKind ? { netflixKind: value.netflixKind } : {}),
      intent, ...(entityId ? { entityId } : {}), ...(sourceText !== undefined ? { sourceText } : {}) };
    const response = await send<{ ok?: boolean }>({ type: "BILAYER_OPEN_GLOSSARY", target }).catch(() => null);
    if (response?.ok !== true) { if (intent === "add") editPause.exit("glossary"); return false; }
    drawerFocusRestore = () => { overlay.restoreContextFocus(); return true; };
    return true;
  }
  const translation = createPlaybackTranslation({
    state,
    send,
    openPort: () => createBlockMessagePort({ send, onMessage: contentRuntime.runtime.onMessage, clock: systemClock }),
    guidance: guidancePort,
    isEditing: () => editPause.active(),
    getView: () => view,
    arbiter,
    refreshSubtitles: () => loading.refresh(),
    onGlossaryCueDisplayed: glossary.observeDisplayed,
  });
  const view: PlaybackView = createPlaybackView({
    state,
    adapter,
    overlay,
    prompts,
    arbiter,
    getTranslation: () => translation.render,
    getAnnotation: () => translation.annotation,
    getToggle: () => toggle ?? null,
    getColumn: () => column,
    getButton: () => button,
    refreshTranslator: () => translation.sync(),
    openSettings: () => { void send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "ai" }); },
    openReason: openPlaybackReason,
  });
  const loading = createSubtitleLoading({
    state,
    adapter,
    store,
    view,
    arbiter,
    translation: {
      sync: () => { glossary.sync(); translation.sync(); },
      clearSchedulers: () => translation.clearSchedulers(),
    },
    openSubtitlePicker: () => {
      adapter.nativeMenu?.close();
      // 与原生列 More 同样跨过当前点击，避免新面板被本次外点判定立即关闭。
      setTimeout(() => {
        if (!state.disposal.disposed && view.active()) button.openMenu("second");
      }, 0);
    },
    session: {
      dispatch: (event) => coordinator.dispatch(event),
      action: (value: PlayerMenuAction) => messages.action(value),
      syncContext: () => coordinator.syncContext(),
      readSelection: () => coordinator.readSelection(),
      evaluateMissing: () => coordinator.evaluateMissing(),
    },
  });
  let columnInitialized = false;
  const column = createSecondarySubtitleColumn({
    adapter,
    getState: () => view.menuState(),
    onAction: (value) => messages.action(value),
    openQuickMenu: () => button.openMenu(),
    openAppearance: () => {
      void send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "appearance" }).catch(() => null);
    },
    onUnsupported: () => {
      if (columnInitialized) button.enableGlyphFallback();
    },
  });
  columnInitialized = true;
  state.nativeMenuStatus = column.status;
  const button = createPlayerSettingsButton({
    adapter,
    iconUrl: runtime.runtime.getURL("icons/icon-128.png"),
    // 详细设置请求走同一条 send：失效时与其他往返一样立即卸载页面 UI，不再单独判断 runtime。
    openSettings: (tab) => {
      const opener = document.activeElement as HTMLElement | null;
      return send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", ...(tab ? { tab } : {}) }).then((result) => {
        if (typeof result === "object" && result !== null && "ok" in result && result.ok === true) {
          drawerFocusRestore = (target) => {
            if (button.focus()) return true;
            if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === "function") {
              opener.focus({ preventScroll: true });
              return true;
            }
            if (target?.isConnected) {
              target.focus({ preventScroll: true });
              return true;
            }
            return false;
          };
        }
        return result;
      });
    },
    getState: () => view.menuState(),
    onAction: (value) => messages.action(value),
    getNativeMenuStatus: () => column.status,
    onPanelCoach: (targets) => guides.panelCoach(targets),
    onMenuOpenChange: (opened) => {
      compactMenuOpen = opened;
      syncPromptVisibility();
    },
    getUnreadNoticeKey: () => state.readDiagnostic?.noticeKey ?? null,
    isTakeoverActive: () => view.active(),
  });
  const toggle = adapter.subtitleToggle?.bind({
    onToggleVisibility: () => {
      if (!view.active() || !state.session) return;
      coordinator.dispatch({ type: "toggleVisibility" });
      // 显示意愿只重画，不更改源、不 observe、不触发首句暂停。
      view.controls();
      view.render();
    },
  });
  const settings = createPlaybackSettings({
    state,
    runtime: contentRuntime,
    browserLanguage,
    applySettings: (value) => overlay.applySettings(value),
  });
  // 同页换媒体时 video 元素可能复用：按媒体身份退出外观调整并作废旧片首句等待，不恢复旧片暂停。
  let appearanceMediaId = "";
  const coordinator = createPlaybackCoordinator({
    state,
    adapter,
    view,
    loading,
    translation,
    onSessionChange: (session) => {
      glossary.sync();
      guides.setPlayback(session);
      const mediaId = session?.mediaId ?? "";
      if (mediaId !== appearanceMediaId) {
        editPause.invalidate();
        appearanceEdit?.mediaChanged();
        translation.cancelWait();
      }
      appearanceMediaId = mediaId;
    },
  });
  const messages = createPlaybackMessages({
    state,
    adapter,
    runtime: contentRuntime,
    view,
    coordinator,
    loading,
    translation,
    send,
    onGlossaryChanged: glossary.changed,
    onOpenGlossary: (action) => openGlossary(action.intent, action.entityId),
  });
  const editPause = createPlayerEditPause({
    media: appearanceMedia,
    adoptWaitPause: () => {
      if (!translation.isWaiting()) return false;
      translation.cancelWait();
      return true;
    },
    onUserPlay: () => appearanceEdit?.exit(),
  });
  appearanceEdit = createPlayerAppearanceEdit({
    overlay,
    pause: editPause,
    getSettings: () => state.settings,
    send,
    text: (key) => view.text(key),
    notify: (message) => {
      arbiter.present("appearance", {
        key: "appearance:save-failed",
        title: message,
        variant: "pill",
        tone: "error",
        close: () => arbiter.dismiss("appearance"),
      });
    },
    clearNotice: () => {
      arbiter.dismiss("appearance");
    },
    openSettings: () => {
      void send({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "appearance" }).catch(() => null);
    },
    publish: (value) => {
      settingsDrawer.setAppearanceState(value);
      contextMenuController?.onAppearanceEditState(value.active);
    },
  });
  contextMenuController = createContentContextMenu({
    adapter,
    overlay,
    getSession: () => state.session,
    getContextKey: () => registry.siteForUrl(location.href)?.contextKey ?? "",
    isDisposed: () => state.disposal.disposed,
    isAppearanceEditActive: () => appearanceEdit?.active() === true,
    enterAppearanceEdit: (role) => { appearanceEdit?.enter(role); },
    canAddGlossary: () => Boolean(state.glossary),
    addGlossary: (sourceText) => openGlossary("add", undefined, sourceText),
    send,
    text: (key) => view.text(key),
  });
  const playbackLoop = createContentPlaybackLoop({
    state,
    adapter,
    overlay,
    view,
    onVideoChanged: () => {
      editPause.invalidate();
      appearanceEdit?.videoChanged();
      contextMenuController?.hideHover();
      translation.cancelWait();
    },
    onObserveCurrent: (seek) => { if (!editPause.active()) translation.observeCurrent(seek); },
    onVideoPlay: () => translation.onVideoPlay(),
    onVideoPause: () => translation.onVideoPause(),
    onPlaybackInteraction: () => {
      contextMenuController?.closeMenu();
      contextMenuController?.hideHover();
    },
    onVideoBound: () => {
      loading.armReportTimer();
      coordinator.readSelection();
    },
  });
  // 焦点行可访问名随界面语言注入；overlay 不持有文案，也不把字幕正文塞进 aria-label。
  const syncLineLabels = (): void => {
    overlay.setLineLabels({
      primary: view.text("playbackLineMenuPrimary"),
      secondary: view.text("playbackLineMenuSecondary"),
    });
  };
  let routeTimer: TimerHandle | undefined;
  let privateWindowNoticeArmed = false;
  let privateWindowNoticeEnabled = false;
  let i18nReady = false;
  /** 告知卡要等界面语言可用且首次引导评估落地；两跳微任务让同一 tick 的入口链先显示。 */
  function enablePrivateWindowNoticeWhenReady(): void {
    if (!privateWindow || privateWindowNoticeEnabled || !privateWindowNoticeArmed || !i18nReady) return;
    privateWindowNoticeEnabled = true;
    void Promise.resolve().then(() => undefined).then(() => {
      if (!state.disposal.disposed) view.enablePrivateWindowNotice();
    });
  }
  let permissionRevision = 0;
  async function refreshPermission() {
    const revision = ++permissionRevision;
    const response = await send<{ ok: boolean; granted?: boolean }>({ type: "BILAYER_GET_CONTENT_SITE_ACCESS" })
      .catch(() => null);
    if (revision !== permissionRevision) return;
    const granted = response?.ok === true && response.granted === true;
    if (state.disposal.disposed) return;
    state.disposal.permissionGranted = granted;
    if (optional && !granted) {
      dispose();
      return;
    }
    if (!granted) {
      state.selectionController?.abort();
      translation.cancelWait();
    }
    glossary.sync();
    translation.sync();
    view.controls();
    view.render();
  }
  const onRuntimeMessage: RuntimeMessageListener = (message, sender, respond) => {
    if (state.disposal.disposed) return false;
    if (sender.id === contentRuntime.runtime.id && !sender.tab &&
        message && typeof message === "object" &&
        (message as Record<string, unknown>).type === "BILAYER_CONTENT_SITE_ACCESS_CHANGED") {
      void refreshPermission();
      return false;
    }
    if (sender.id === contentRuntime.runtime.id && !sender.tab && message && typeof message === "object"
      && "type" in message && message.type === "BILAYER_SHOW_SETTINGS_DRAWER") {
      const request = message as Record<string, unknown>;
      if (typeof request.url !== "string") { respond({ ok: false }); return false; }
      const url = new URL(request.url);
      const expected = new URL(runtime.runtime.getURL("settings.html"));
      if (url.protocol !== expected.protocol || url.host !== expected.host || url.pathname !== expected.pathname
        || url.searchParams.get("drawer") !== "1" || !url.hash) { respond({ ok: false }); return false; }
      settingsDrawerUrl = url.href;
      settingsDrawerContextKey = registry.siteForUrl(location.href)?.contextKey ?? "";
      settingsDrawer.open(typeof request.tab === "string" ? request.tab : undefined);
      appearanceEdit?.publish();
      respond({ ok: true });
      return false;
    }
    return messages.onMessage(message, sender, respond);
  };
  // 注入宿主原生 UI 的文案随宿主语言（BIL-011）：与界面语言不同才额外加载一套 bundle 并切换注入文案。
  let nativeCopyInjected: Locale | null = null;
  async function syncNativeCopy(): Promise<boolean> {
    if (state.disposal.disposed || !adapter.nativeMenu) return false;
    const ui = isRegisteredLocale(uiTranslator.instance.language) ? uiTranslator.instance.language : "en";
    const target = resolveNativeCopyLocale(document.documentElement.lang, ui);
    const inject = target === ui ? null : target;
    if (inject === nativeCopyInjected) return false;
    if (inject && !(await uiTranslator.ensureBundle(inject))) return false;
    if (state.disposal.disposed) return false;
    nativeCopyInjected = inject;
    uiTranslator.setNativeCopyLocale(inject);
    return true;
  }
  async function loadContentLocale(locale: Locale): Promise<Record<string, string> | null> {
    if (locale === "en") return { ...contentEnglishFallback };
    const response = await send<{ ok?: boolean; bundle?: Record<string, string> }>({
      type: "BILAYER_GET_CONTENT_LOCALE",
      locale,
    }).catch(() => null);
    return response?.ok === true && response.bundle ? response.bundle : null;
  }
  async function boot() {
    // 文案初始化与设置读取并行启动，首帧前最多等 150ms，减少中文用户闪现英文。
    uiTranslator.setFallback(contentEnglishFallback);
    const i18nInit = uiTranslator.initialize(runtime, { resources: loadContentLocale });
    const i18nCompletion = i18nInit.then(async () => {
      if (state.disposal.disposed) return;
      i18nReady = true;
      enablePrivateWindowNoticeWhenReady();
      await syncNativeCopy();
      if (state.disposal.disposed) return;
      syncLineLabels();
      button.refresh();
      view.controls();
      view.render();
    });
    await settings.load();
    if (state.disposal.disposed) return;
    await refreshPermission();
    if (state.disposal.disposed) return;
    if (optional) {
      if (!state.disposal.permissionGranted) await refreshPermission();
      if (state.disposal.disposed || !state.disposal.permissionGranted) return dispose();
      void adapter.injectBridge();
    }
    await Promise.race([i18nCompletion, new Promise<void>((resolve) => { setTimeout(resolve, 150); })]);
    if (state.disposal.disposed) return;
    coordinator.syncContext();
    disposers.push(
      adapter.observePageData((report) => loading.onReport(report)),
      adapter.observeVideos(playbackLoop.bindVideo),
      adapter.geometry.observe(() => {
        settingsDrawer.refreshLayout();
        overlay.refreshLayout();
        view.controls();
        guides.evaluate();
      }),
      contextMenuController!.attachListeners(),
    );
    if (adapter.capabilities !== "L0")
      disposers.push(adapter.nativeSelection.observe((event) => coordinator.onSelection(event)));
    adapter.setTranslationLanguage?.(state.settings.myLanguage);
    adapter.requestTracks();
    coordinator.readSelection();
    routeTimer = setInterval(() => {
      coordinator.syncContext();
      glossary.sync();
      const contextKey = registry.siteForUrl(location.href)?.contextKey ?? "";
      contextMenuController?.syncContext(contextKey);
      if (settingsDrawerContextKey && contextKey !== settingsDrawerContextKey) {
        settingsDrawer.close();
        settingsDrawerContextKey = "";
      }
      guides.evaluate();
      // 首次评估（入口 / AI 需求）先落地，再允许隐身告知卡作为兜底出场；它从不占用 PromptArbiter 活动槽。
      if (privateWindow && !privateWindowNoticeArmed) {
        privateWindowNoticeArmed = true;
        enablePrivateWindowNoticeWhenReady();
      }
    }, 500);
    disposers.push(settings.subscribe((providersChanged) => {
      if (optional && state.settings.sites[adapter.siteId] !== true) return dispose();
      adapter.setTranslationLanguage?.(state.session?.targetLanguageOverride ?? state.settings.myLanguage);
      glossary.sync();
      if (providersChanged) {
        state.generations.readinessToken++;
        state.readiness = { ...state.readiness, configured: false, cacheIdentity: null };
        translation.clearSchedulers();
        void translation.refreshReadiness();
      }
      void loading.refresh();
      view.controls();
      view.render();
    }));
  }
  const onLanguage = () => {
    if (!state.disposal.initialized) return;
    syncLineLabels();
    view.controls();
    view.render();
    void syncNativeCopy().then((changed) => {
      if (!changed || state.disposal.disposed) return;
      view.controls();
      view.render();
    });
  };
  uiTranslator.instance.on("languageChanged", onLanguage);
  function dispose() {
    if (state.disposal.disposed) return;
    state.disposal.disposed = true;
    if (optional && scope.bilayerOptionalDispose === dispose) delete scope.bilayerOptionalDispose;
    state.disposal.initialized = false;
    nativeCopyInjected = null;
    uiTranslator.setNativeCopyLocale(null);
    state.generations.readinessToken++;
    coordinator.clearMedia();
    translation.dispose();
    clearInterval(routeTimer);
    editPause.dispose();
    appearanceEdit?.dispose();
    settingsDrawer.dispose();
    playbackLoop.dispose();
    for (const unbind of disposers) unbind();
    toggle?.dispose();
    adapter.setNativeSubtitlesHidden(false);
    adapter.dispose();
    button.dispose();
    column.dispose();
    guides.dispose();
    arbiter.dispose();
    prompts.dispose();
    contextMenuController?.dispose();
    contentRuntime.runtime.onMessage.removeListener(onRuntimeMessage);
    uiTranslator.instance.off("languageChanged", onLanguage);
    // 终态卸载要撤掉页面上的每一处 Bilayer UI：glyph / 面板随 button.dispose，提示随 prompts.dispose，
    // 覆盖层在这里整层移除；render 只会清空字幕却把 host 留在页面里。
    overlay.unmount();
  }
  const lifecycle = new AbortController();
  disposers.push(() => lifecycle.abort());
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) dispose();
  }, { signal: lifecycle.signal });
  window.addEventListener("pageshow", async (event) => {
    if (event.persisted && !state.disposal.disposed) {
      await refreshPermission();
      if (state.disposal.disposed) return;
      coordinator.syncContext();
      button.refresh();
      coordinator.readSelection();
      guides.evaluate();
      playbackLoop.renderOnce();
    }
  }, { signal: lifecycle.signal });
  document.addEventListener("visibilitychange", () => {
    playbackLoop.renderOnce();
  }, { signal: lifecycle.signal });
  contentRuntime.runtime.onMessage.addListener(onRuntimeMessage);
  void boot();
  return { dispose };
}
