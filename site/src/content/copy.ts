// [INPUT]: 依赖 locales/ 下各语言文案。
// [OUTPUT]: 导出官网语言、平台顺序、演示标识、文案合同和 COPY。
// [POS]: 官网文案汇总入口。语言与 extension/locales/index.json 一一对应，由测试核对。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { de } from "./locales/de";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { ja } from "./locales/ja";
import { ko } from "./locales/ko";
import { pt_BR } from "./locales/pt_BR";
import { zh_CN } from "./locales/zh_CN";
import { zh_TW } from "./locales/zh_TW";

/** 与扩展语言注册表同名，新增语言时两处一起加。 */
export type Locale = "en" | "zh_CN" | "ja" | "zh_TW" | "ko" | "es" | "pt_BR" | "fr" | "de";
export const PLATFORM_IDS = ["netflix", "youtube", "bilibili", "ted", "vimeo"] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];
export type DemoId = "playerMenu" | "appearance" | "glossary" | "liveStatus";

export interface SiteCopy {
  nav: {
    demos: string;
    how: string;
    platforms: string;
    privacy: string;
    install: string;
    github: string;
    language: string;
    /** 机器翻译语言的提示，措辞与扩展的 uiLanguageMachineTranslated 一致。 */
    machineTranslated: string;
    themeToDark: string;
    themeToLight: string;
    menuOpen: string;
    menuClose: string;
  };
  hero: {
    title: string;
    copy: string;
    safariCta: string;
    license: string;
    githubLink: string;
    ariaStoreStrip: string;
  };
  theater: {
    ariaLabel: string;
    modeBilingual: string;
    modeFurigana: string;
    modeGlossary: string;
    swapLines: string;
    contextCasual: string;
    contextFormal: string;
    sizeLabel: string;
    reset: string;
    dragHint: string;
    positionLabel: string;
    glossaryCardTitle: string;
    glossaryCardSource: string;
    glossaryCardFold: string;
    glossaryClose: string;
    glossaryHint: string;
    primaryEn: string;
    secondaryZh: string;
    jaCasualPrefix: string;
    jaCasualSuffix: string;
    jaCasualZh: string;
    jaFormalPrefix: string;
    jaFormalSuffix: string;
    jaFormalZh: string;
    glossaryLineBefore: string;
    glossaryTerm: string;
    glossaryTermTranslated: string;
    glossaryLineAfter: string;
    glossaryTranslated: string;
  };
  fallback: {
    kicker: string;
    heading: string;
    lead: string;
    steps: Array<{ index: string; title: string; detail: string; cost: string; free: boolean }>;
    providers: string;
    providerList: string[];
  };
  demos: {
    kicker: string;
    heading: string;
    lead: string;
    playLabel: string;
    pauseLabel: string;
    playingBadge: string;
    pausedBadge: string;
    recordedNote: string;
    items: Record<DemoId, {
      label: string;
      tag: string;
      title: string;
      detail: string;
      alt: string;
      points: string[];
      chips: string[];
    }>;
  };
  platforms: {
    kicker: string;
    heading: string;
    lead: string;
    items: Record<PlatformId, {
      label: string;
      title: string;
      summary: string;
      points: string[];
      panelTitleLeft: string;
      panelTitleRight: string;
      leftRows: string[];
      rightRows: string[];
      activeRight: number;
      footerNote: string;
    }>;
  };
  capabilities: {
    kicker: string;
    heading: string;
    items: Array<{ title: string; detail: string }>;
  };
  privacy: {
    kicker: string;
    heading: string;
    lead: string;
    rows: Array<{ key: string; value: string }>;
    links: {
      policy: string;
      security: string;
      beta: string;
    };
  };
  /** 商店按钮下的版本说明，{version} 换成版本号。 */
  storeVersions: {
    available: string;
    inReview: string;
  };
  install: {
    kicker: string;
    heading: string;
    lead: string;
    copy: string;
    copied: string;
    safari: {
      title: string;
      summary: string;
      downloadPrefix: string;
      releasesLink: string;
      guide: string;
      note: string;
    };
    chrome: {
      title: string;
      summary: string;
      storeLabel: string;
      storeCta: string;
      storeStatus: string;
      command: string;
      note: string;
    };
    edge: {
      storeLabel: string;
      storeCta: string;
      storeStatus: string;
    };
    firefox: {
      title: string;
      summary: string;
      storeLabel: string;
      storeCta: string;
      storeStatus: string;
      command: string;
      note: string;
    };
  };
  docModal: {
    close: string;
    viewOnGithub: string;
    loading: string;
    failed: string;
  };
  footer: {
    license: string;
    github: string;
    discussions: string;
    changelog: string;
    privacy: string;
    security: string;
    notices: string;
    affiliation: string;
    tmdb: string;
  };
}

export const COPY: Record<Locale, SiteCopy> = { en, zh_CN, ja, zh_TW, ko, es, pt_BR, fr, de };
