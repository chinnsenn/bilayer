// [INPUT]: 依赖 i18n、contentEnglishFallback、siteAdapter、playerEditPause 与 ports 类型。
// [OUTPUT]: 导出 createAppearanceMediaPort、isEntryPromptReady、createNativeCopySync 与 createContentLocaleLoader。
// [POS]: content/content.ts 的纯运行时辅助子模块，减轻组合根体积与嵌套噪声。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { isRegisteredLocale, resolveNativeCopyLocale, translator as uiTranslator, type Locale } from "../i18n";
import { contentEnglishFallback } from "../contentEnglishFallback";
import type { EditMedia, EditVideo } from "./playerEditPause";
import type { SiteAdapter } from "./siteAdapter";
import type { RuntimeSend } from "./ports";

type MediaEventTarget = {
  addEventListener(type: "play" | "pause", listener: () => void): void;
  removeEventListener(type: "play" | "pause", listener: () => void): void;
};

/** 媒体事件端口：只暴露播放 / 暂停事实与当前视频；程序化事件的消费仍由 playerAppearanceEdit 自己负责。 */
export function createAppearanceMediaPort(getVideo: () => HTMLVideoElement | null): EditMedia {
  return {
    getVideo,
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
}

/** 入口卡就绪门控：播放器尺寸、控制栏挂载与视频元数据就绪后再消费 entrySeen。 */
export function isEntryPromptReady(adapter: SiteAdapter, getVideo: () => HTMLVideoElement | null): boolean {
  const frame = adapter.geometry.getFrame();
  if ("playerBounds" in frame) {
    const bounds = frame.playerBounds;
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return false;
    const controls = frame.controlsBounds;
    const controlsReady = Boolean(controls && controls.width > 0 && controls.height > 0)
      || Boolean(adapter.controls.getAnchor()?.isConnected);
    if (!controlsReady) return false;
  }
  const video = getVideo();
  if (video) {
    const loadingStream = Boolean(video.currentSrc || video.src)
      || (typeof video.networkState === "number" && video.networkState > 0);
    if (loadingStream && typeof video.readyState === "number" && video.readyState < 1) return false;
  }
  return true;
}

/** 注入宿主原生 UI 的文案随宿主语言（BIL-011）：与界面语言不同才额外加载一套 bundle 并切换注入文案。 */
export function createNativeCopySync(adapter: SiteAdapter, isDisposed: () => boolean) {
  let nativeCopyInjected: Locale | null = null;
  return {
    async sync(): Promise<boolean> {
      if (isDisposed() || !adapter.nativeMenu) return false;
      const ui = isRegisteredLocale(uiTranslator.instance.language) ? uiTranslator.instance.language : "en";
      const target = resolveNativeCopyLocale(document.documentElement.lang, ui);
      const inject = target === ui ? null : target;
      if (inject === nativeCopyInjected) return false;
      if (inject && !(await uiTranslator.ensureBundle(inject))) return false;
      if (isDisposed()) return false;
      nativeCopyInjected = inject;
      uiTranslator.setNativeCopyLocale(inject);
      return true;
    },
    reset(): void {
      nativeCopyInjected = null;
      uiTranslator.setNativeCopyLocale(null);
    },
  };
}

export function createContentLocaleLoader(send: RuntimeSend) {
  return async function loadContentLocale(locale: Locale): Promise<Record<string, string> | null> {
    if (locale === "en") return { ...contentEnglishFallback };
    const response = await send<{ ok?: boolean; bundle?: Record<string, string> }>({
      type: "BILAYER_GET_CONTENT_LOCALE",
      locale,
    }).catch(() => null);
    return response?.ok === true && response.bundle ? response.bundle : null;
  };
}
