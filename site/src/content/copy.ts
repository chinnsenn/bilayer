// [INPUT]: 依赖官网三语文案与浏览器打包命令。
// [OUTPUT]: 导出界面语言、平台顺序、演示标识、文案合同和 COPY。
// [POS]: 官网多语言内容源，供安装说明与功能演示使用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export type Locale = "en" | "zh" | "ja";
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

export const COPY: Record<Locale, SiteCopy> = {
  en: {
    nav: {
      demos: "Live demos",
      how: "How it works",
      platforms: "Platforms",
      privacy: "Privacy",
      install: "Install",
      github: "GitHub",
      themeToDark: "Switch to dark theme",
      themeToLight: "Switch to light theme",
      menuOpen: "Open navigation menu",
      menuClose: "Close navigation menu",
    },
    hero: {
      title: "Two subtitle lines in the player you already use.",
      copy: "Site subtitles first, your own AI service only when a translation is missing. Free, MIT-licensed, and built without telemetry.",
      safariCta: "Safari · DMG",
      license: "MIT",
      githubLink: "GitHub",
      ariaStoreStrip: "Download and browser store availability",
    },
    theater: {
      ariaLabel: "Interactive dual-subtitle preview stage",
      modeBilingual: "Bilingual",
      modeFurigana: "Japanese readings",
      modeGlossary: "Glossary hit",
      swapLines: "Swap order",
      contextCasual: "Casual cue",
      contextFormal: "Formal cue",
      sizeLabel: "Size",
      reset: "Reset",
      dragHint: "Drag subtitles vertically or focus them and use arrow keys.",
      positionLabel: "Bottom",
      glossaryCardTitle: "Matched term",
      glossaryCardSource: "Wikidata · User edit takes priority",
      glossaryCardFold: "14 unseen names stay folded to avoid spoilers.",
      glossaryClose: "Close",
      glossaryHint: "Click the highlighted name inside the frame.",
      primaryEn: "The last train leaves before the rain clears.",
      secondaryZh: "末班车在雨停之前发车。",
      jaCasualPrefix: "",
      jaCasualSuffix: "の会議はこれで終わり。",
      jaCasualZh: "今天的会议就到这里。",
      jaFormalPrefix: "",
      jaFormalSuffix: "のご来店、ありがとうございます。",
      jaFormalZh: "感谢您今日的光临。",
      glossaryLineBefore: "Tell ",
      glossaryTerm: "Aoi Sato",
      glossaryLineAfter: " we reached the east platform.",
      glossaryTranslated: "告诉佐藤葵我们已经到东站台了。",
    },
    fallback: {
      kicker: "AUTO FALLBACK",
      heading: "Site subtitles first, AI only when needed.",
      lead: "In Auto mode, Bilayer checks free site tracks before spending a single token. You decide whether to connect a cloud provider or run Ollama locally.",
      steps: [
        {
          index: "1",
          title: "Human captions",
          detail: "Uses the site's matching human-authored subtitle track directly.",
          cost: "0 tokens",
          free: true,
        },
        {
          index: "2",
          title: "Auto captions",
          detail: "Falls back to the platform's own speech-generated track when available.",
          cost: "0 tokens",
          free: true,
        },
        {
          index: "3",
          title: "Site translation",
          detail: "Uses native translated tracks provided by the player before calling AI.",
          cost: "0 tokens",
          free: true,
        },
        {
          index: "4",
          title: "Your AI service",
          detail: "Translates existing text cues via Chat Completions or Responses API.",
          cost: "Bring your own key",
          free: false,
        },
      ],
      providers: "Built-in presets for cloud APIs and local models, plus any OpenAI-compatible endpoint.",
      providerList: ["OpenAI", "DeepSeek", "OpenRouter", "Groq", "SiliconFlow", "Ollama", "Custom endpoint"],
    },
    demos: {
      kicker: "LIVE DEMOS",
      heading: "Real UI, captured in motion.",
      lead: "Every clip below is recorded directly from Bilayer's production components using synthetic playback data.",
      playLabel: "Play animations",
      pauseLabel: "Pause animations",
      playingBadge: "Animated WebP",
      pausedBadge: "Static frame",
      recordedNote: "Recorded from Bilayer's real UI",
      items: {
        playerMenu: {
          label: "Player menu",
          tag: "In-video control",
          title: "Adjust tracks, order, and timing without leaving the video",
          detail: "Bilayer fits into each player’s controls and adjusts menu spacing to the available width.",
          alt: "Animated recording of Bilayer's player menu swapping subtitle lines, nudging timing offset, and opening track choices.",
          points: [
            "Swap upper and lower subtitle order in a single click.",
            "Nudge timing offset in 0.1s steps with one-click reset.",
            "Per-video choices stay scoped to the current video.",
          ],
          chips: ["Player controls", "Keyboard friendly", "Auto density"],
        },
        appearance: {
          label: "Appearance panel",
          tag: "Live styling",
          title: "Preview subtitle styles as you adjust them",
          detail: "Outside full screen, settings open at the edge of the browser window. Adjust each line’s position, size, width, color, and outline while watching the preview.",
          alt: "Bilayer’s appearance panel showing fine adjustments to each subtitle line.",
          points: [
            "Separate position, size, and max width for upper and lower lines.",
            "Resume playback at any time while editing.",
            "Use the same controls in the side panel and the Settings tab.",
          ],
          chips: ["Independent lines", "Drag & keyboard", "Light & dark"],
        },
        glossary: {
          label: "Work glossary",
          tag: "Consistent names",
          title: "Keep character and cast names consistent across episodes",
          detail: "Optional per-work glossaries align names from public sources, keep unseen automatic terms folded to avoid spoilers, and put your edits first.",
          alt: "Animated recording of Bilayer's work glossary showing The Glass Harbor entries, spoiler-folded unseen terms, and inference review.",
          points: [
            "User edits always override automatic and model translations.",
            "Unseen automatic entries stay folded until matched in accepted cues.",
            "Optional subtitle inference sends candidates for manual review only.",
          ],
          chips: ["Wikidata · TVmaze · AniList", "User-keyed TMDB", "Spoiler-safe"],
        },
        liveStatus: {
          label: "Live translation",
          tag: "Buffer & cache",
          title: "See streaming progress, cache reuse, and automatic repair",
          detail: "Follow active translation blocks against a clear lookahead timeline so you always know whether lines came from cache or your AI service.",
          alt: "Animated recording of Bilayer's live translation card advancing cues, reusing cached lines, and repairing a missing cue.",
          points: [
            "Visualizes the 60s refill threshold and +120s lookahead buffer.",
            "Separates newly translated lines from reused cached lines.",
            "Repairs missing lines without retransmitting already accepted cues.",
          ],
          chips: ["Streaming SSE", "SHA-256 cache key", "Bounded repair"],
        },
      },
    },
    platforms: {
      kicker: "INTEGRATIONS",
      heading: "Lives inside each site's own controls.",
      lead: "Watch on Netflix, YouTube, Bilibili, TED, and Vimeo. Videos need readable text captions. Live streams and Bilibili anime episodes are unsupported.",
      items: {
        netflix: {
          label: "Netflix",
          title: "Added directly inside Audio & Subtitles",
          summary: "On Netflix, second subtitle choices sit next to the native track list without floating toolbars covering the picture.",
          points: [
            "Series episodes share one per-work glossary binding automatically.",
            "Optional plot context uses overview or previous-episode summaries only.",
            "Hides cleanly while the native subtitle panel is open.",
          ],
          panelTitleLeft: "Subtitles",
          panelTitleRight: "Bilayer second line",
          leftRows: ["English [CC]", "Japanese", "Off"],
          rightRows: ["Auto (Site first)", "Simplified Chinese", "Traditional Chinese", "More settings"],
          activeRight: 1,
          footerNote: "Applies to this title only",
        },
        youtube: {
          label: "YouTube",
          title: "Side-by-side on wide players, compact submenu when narrow",
          summary: "On desktop /watch pages, Bilayer adapts to player width and links visibility directly to YouTube's CC control.",
          points: [
            "Press CC or c to toggle Bilayer subtitles alongside the native track.",
            "Manual, ASR, and site-translated captions are resolved before AI.",
            "Embeds share the YouTube switch and use only platform captions, without AI. Privacy-enhanced embeds need separate authorization.",
          ],
          panelTitleLeft: "Subtitles/CC",
          panelTitleRight: "Second subtitle",
          leftRows: ["English", "English (auto-generated)", "Off"],
          rightRows: ["Auto (Site first)", "Native only", "AI translation"],
          activeRight: 0,
          footerNote: "CC or c toggles visibility",
        },
        bilibili: {
          label: "Bilibili",
          title: "Compact player button for BV and av videos",
          summary: "Bilayer adds a quiet button in the regular Bilibili player bar and verifies the current video and multipart page identity.",
          points: [
            "Reads native subtitle snapshots without issuing unauthorized player requests.",
            "Bilibili pagelist and subtitle-CDN fetches omit cookies and reject redirects.",
            "Right-click any cue to copy lines or add a term to the glossary.",
          ],
          panelTitleLeft: "Player menu",
          panelTitleRight: "Options",
          leftRows: ["Second subtitle: Auto", "Target: Simplified Chinese", "Japanese readings"],
          rightRows: ["Swap line order", "Timing offset: 0.0s", "Check translation status"],
          activeRight: 0,
          footerNote: "Regular BV/av videos",
        },
        ted: {
          label: "TED",
          title: "Choose both languages from one button",
          summary: "Grant TED access separately during setup or in Settings › Subtitles, then reload the talk. Bilayer replaces TED’s captions button in the player bar.",
          points: [
            "Click Bilayer to choose subtitle tracks or turn captions off.",
            "TED captions stay visible while Bilayer loads. Once ready, Bilayer displays both lines in their place.",
            "Disabling Bilayer restores TED’s captions button and subtitles.",
          ],
          panelTitleLeft: "Talk captions",
          panelTitleRight: "Second subtitle",
          leftRows: ["English", "Japanese", "Off"],
          rightRows: ["Simplified Chinese", "French", "Off"],
          activeRight: 0,
          footerNote: "TED talks",
        },
        vimeo: {
          label: "Vimeo",
          title: "Choose two tracks inside a Vimeo player",
          summary: "Enable Vimeo in Settings › Subtitles, allow vimeo.com and player.vimeo.com, then reload the video. Watch directly on vimeo.com or inside embeds.",
          points: [
            "Open the player directly to use your AI service when a translation is missing.",
            "In an embed, select the player’s own captions or turn them off. No AI requests or access to the surrounding page are needed.",
            "Supports vimeo.com/{numeric-id} video pages and player.vimeo.com/video/{numeric-id} standalone or embedded players.",
          ],
          panelTitleLeft: "Video captions",
          panelTitleRight: "Second subtitle",
          leftRows: ["English", "French", "Off"],
          rightRows: ["French", "English", "Off"],
          activeRight: 0,
          footerNote: "Vimeo player",
        },
      },
    },
    capabilities: {
      kicker: "CAPABILITIES",
      heading: "Built for real viewing sessions.",
      items: [
        {
          title: "Consistent work names",
          detail: "Optional per-work glossaries align character and cast names from Wikidata, TVmaze, AniList, and user-keyed TMDB. Unseen automatic names stay folded to avoid spoilers.",
        },
        {
          title: "Context-aware Japanese readings",
          detail: "Pairs a local IPADIC candidate lexicon with your AI service to pick readings per cue occurrence, separating kanji stems from trailing kana.",
        },
        {
          title: "Direct on-video adjustment",
          detail: "Hover a subtitle line and click the pencil to drag position, resize corners, or widen edges. Keyboard nudges and undoable resets work the same way.",
        },
        {
          title: "Clear status and safe diagnostics",
          detail: "Follow active translation blocks, see cache hits, and export a whitelisted redacted report by default without API keys, headers, or subtitle text.",
        },
      ],
    },
    privacy: {
      kicker: "PRIVACY & SECURITY",
      heading: "Transparent by default.",
      lead: "No Bilayer backend, no account signup, and zero extension telemetry. Optional network features start turned off.",
      rows: [
        {
          key: "Site access",
          value: "Grant access to TED and Vimeo individually. Turning either off keeps its permission until revoked. YouTube and Vimeo embeds need no access to the surrounding page.",
        },
        {
          key: "Credentials",
          value: "Stored in browser.storage.local (unencrypted) and isolated to the extension background. Content scripts and video pages never receive API keys.",
        },
        {
          key: "Translation cache",
          value: "Session memory by default (cleared when the background restarts). Optional local IndexedDB caching binds to a SHA-256 digest of the source timeline.",
        },
        {
          key: "Glossary & context",
          value: "Off by default. Requires optional host permissions. Public metadata sources receive work identifiers and language codes, never subtitles or AI keys.",
        },
        {
          key: "Diagnostics",
          value: "Raw request/response recording is off by default. Default exports contain only whitelisted redacted metadata; raw exports require confirmation.",
        },
        {
          key: "Private windows",
          value: "Unsupported and fail closed: Bilayer shows one notice and performs no storage reads, upstream requests, or cache writes.",
        },
      ],
      links: {
        policy: "Read Privacy Policy",
        security: "Read Security Policy",
        beta: "Known Beta Limits",
      },
    },
    install: {
      kicker: "INSTALLATION",
      heading: "Install on your browser.",
      lead: "Bilayer is currently a {version} beta. Install from the Chrome Web Store, Microsoft Edge Add-ons, or Firefox Add-ons, download the Safari DMG, or build from source.",
      copy: "Copy",
      copied: "Copied",
      safari: {
        title: "Safari (macOS 13.3+)",
        summary: "Requires Safari 18 or later. Drag Bilayer to Applications, eject the DMG, then open Bilayer from Applications once. See Start Here.txt inside the DMG.",
        downloadPrefix: "Download DMG",
        releasesLink: "All releases & SHA-256",
        guide: "Safari installation guide",
        note: "Ad-hoc test build, not notarized. In Safari Settings › Advanced, show features for web developers. Under Developer, allow unsigned extensions after each Safari restart. In Extensions, enable Bilayer and grant site access.",
      },
      chrome: {
        title: "Chrome & Edge",
        summary: "Install directly from the Chrome Web Store or Microsoft Edge Add-ons (Chromium 111+), or build locally from source.",
        storeLabel: "Chrome Web Store",
        storeCta: "Add to Chrome",
        storeStatus: "Pending review",
        command: "npm ci && npm run package:chrome",
        note: "For Edge, run npm ci && npm run package:edge. Source builds require Node.js 22.12+, 24, or 26+ and system zip.",
      },
      edge: {
        storeLabel: "Edge Add-ons",
        storeCta: "Add to Edge",
        storeStatus: "Pending review",
      },
      firefox: {
        title: "Firefox 140+",
        summary: "Install directly from Firefox Add-ons (AMO) on Firefox 140 or later, or load a local build as a temporary add-on.",
        storeLabel: "Firefox Add-ons",
        storeCta: "Add to Firefox",
        storeStatus: "Pending review",
        command: "npm ci && npm run package:firefox",
        note: "Source builds require Node.js 22.12+, 24, or 26+ and system zip; load the .xpi via about:debugging#/runtime/this-firefox.",
      },
    },
    docModal: {
      close: "Close",
      viewOnGithub: "View on GitHub",
      loading: "Loading document…",
      failed: "Could not load document.",
    },
    footer: {
      license: "MIT License",
      github: "GitHub",
      discussions: "Discussions",
      changelog: "Changelog",
      privacy: "Privacy",
      security: "Security",
      notices: "Third-party notices",
      affiliation: "Bilayer is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Netflix, YouTube (Google), Bilibili, TED, Vimeo, Apple, Microsoft, Mozilla, or any AI or metadata provider.",
      tmdb: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    },
  },
  zh: {
    nav: {
      demos: "实机演示",
      how: "工作原理",
      platforms: "支持站点",
      privacy: "隐私",
      install: "安装",
      github: "GitHub",
      themeToDark: "切换到深色主题",
      themeToLight: "切换到浅色主题",
      menuOpen: "打开导航菜单",
      menuClose: "关闭导航菜单",
    },
    hero: {
      title: "在你原本的播放器里，多一行字幕。",
      copy: "优先显示站点自带字幕，缺少译文时才调用你的 AI 或本地 Ollama。免费、MIT 开源、零遥测。",
      safariCta: "Safari · 下载 DMG",
      license: "MIT 开源",
      githubLink: "GitHub",
      ariaStoreStrip: "浏览器下载与商店状态",
    },
    theater: {
      ariaLabel: "双行字幕交互演示舞台",
      modeBilingual: "双语字幕",
      modeFurigana: "日语注音",
      modeGlossary: "术语表命中",
      swapLines: "交换上下行",
      contextCasual: "日常语境",
      contextFormal: "正式语境",
      sizeLabel: "字号",
      reset: "重置",
      dragHint: "可上下拖动字幕，或聚焦后用方向键微调位置。",
      positionLabel: "距底部",
      glossaryCardTitle: "已命中词条",
      glossaryCardSource: "Wikidata · 用户修改优先",
      glossaryCardFold: "14 个未出场词条已默认折叠，避免剧透。",
      glossaryClose: "关闭",
      glossaryHint: "点击画面中高亮的人名查看术语卡片。",
      primaryEn: "The last train leaves before the rain clears.",
      secondaryZh: "末班车在雨停之前发车。",
      jaCasualPrefix: "",
      jaCasualSuffix: "の会議はこれで終わり。",
      jaCasualZh: "今天的会议就到这里。",
      jaFormalPrefix: "",
      jaFormalSuffix: "のご来店、ありがとうございます。",
      jaFormalZh: "感谢您今日的光临。",
      glossaryLineBefore: "Tell ",
      glossaryTerm: "Aoi Sato",
      glossaryLineAfter: " we reached the east platform.",
      glossaryTranslated: "告诉佐藤葵我们已经到东站台了。",
    },
    fallback: {
      kicker: "自动回退",
      heading: "优先用站点字幕，必要时才用 AI。",
      lead: "在自动模式下，Bilayer 会先匹配免费的原站字幕，确实缺失时才调用你配置的 AI 服务，避免无效的 token 消耗。",
      steps: [
        {
          index: "1",
          title: "站点人工字幕",
          detail: "优先显示匹配目标语言的原站人工字幕轨。",
          cost: "0 token",
          free: true,
        },
        {
          index: "2",
          title: "自动生成字幕",
          detail: "没有人工轨时，回退到平台提供的自动识别字幕。",
          cost: "0 token",
          free: true,
        },
        {
          index: "3",
          title: "站点自带翻译",
          detail: "继续尝试播放器自带的翻译轨，仍不调用外部 AI。",
          cost: "0 token",
          free: true,
        },
        {
          index: "4",
          title: "你的 AI 服务",
          detail: "通过 Chat Completions 或 Responses API 翻译现有文本字幕。",
          cost: "自备密钥",
          free: false,
        },
      ],
      providers: "内置云端与本地模型预设，同时支持任意 OpenAI 兼容端点。",
      providerList: ["OpenAI", "DeepSeek", "OpenRouter", "Groq", "SiliconFlow", "Ollama", "自定义端点"],
    },
    demos: {
      kicker: "实机演示",
      heading: "真实界面，动态实录。",
      lead: "以下 4 段动图均直接从 Bilayer 生产组件配合合成数据录制，展示真实的交互与状态变化。",
      playLabel: "播放动图",
      pauseLabel: "暂停动图",
      playingBadge: "动态 WebP",
      pausedBadge: "静态帧",
      recordedNote: "录制自 Bilayer 真实界面",
      items: {
        playerMenu: {
          label: "播放器菜单",
          tag: "观影内调节",
          title: "不离开视频，直接切换字幕轨、上下行顺序与时间偏移",
          detail: "Bilayer 菜单贴合原生控制栏布局，在宽屏与窄屏播放器中自动切换显示密度。",
          alt: "Bilayer 播放器菜单实录动图：演示互换上下行字幕、微调时间偏移与打开字幕轨选择。",
          points: [
            "一键互换上下两行字幕的显示顺序。",
            "支持 0.1 秒步进微调时间偏移并一键归零。",
            "单集调整仅作用于当前视频，不污染全局默认。",
          ],
          chips: ["播放器控件", "键盘友好", "自适应密度"],
        },
        appearance: {
          label: "外观面板",
          tag: "实时样式",
          title: "在侧边面板调整字幕，在视频里实时预览",
          detail: "非全屏时，设置从浏览器窗口侧边打开。两行字幕的位置、字号、最大宽度、颜色与描边都可分别调节。",
          alt: "Bilayer 外观面板演示，切换上下行并展开精确数值调整。",
          points: [
            "上下行位置、字号与最大宽度完全独立配置。",
            "调整样式时，随时可以手动继续播放。",
            "侧边面板与独立设置页的操作一致。",
          ],
          chips: ["双行独立样式", "拖拽与键盘", "浅色与深色"],
        },
        glossary: {
          label: "作品术语表",
          tag: "译名统一",
          title: "跨集统一角色与专有名词译名，默认防剧透",
          detail: "可选术语表从公开数据源对齐词条，未出场自动项默认折叠，且用户修改拥有最高优先级。",
          alt: "Bilayer 作品术语表实录动图：展示 The Glass Harbor 词条、未出场折叠项与候选审核。",
          points: [
            "用户修改永远覆盖自动源与模型补译结果。",
            "未在已接受字幕中出现过的自动词条默认折叠。",
            "可选字幕推断仅产生待审核建议，不自动改写词表。",
          ],
          chips: ["Wikidata · TVmaze · AniList", "自备密钥 TMDB", "防剧透折叠"],
        },
        liveStatus: {
          label: "翻译实况",
          tag: "缓冲与缓存",
          title: "直观呈现流式进度、缓存复用与漏句补译",
          detail: "沿着前方预译时间轴实时展示翻译块状态，让你随时分清哪些行来自缓存、哪些行消耗 AI。",
          alt: "Bilayer 翻译实况卡片实录动图：演示推进字幕行、复用缓存与自动漏句补译。",
          points: [
            "清晰标注 60s 补译阈值与 +120s 前方缓冲窗口。",
            "独立统计新增 AI 翻译行数与缓存复用行数。",
            "仅针对缺失行发起有界补译，不重复翻译已接收行。",
          ],
          chips: ["SSE 流式输出", "SHA-256 缓存键", "有界补译"],
        },
      },
    },
    platforms: {
      kicker: "平台集成",
      heading: "嵌入你原本选字幕的地方。",
      lead: "支持 Netflix、YouTube、Bilibili、TED 和 Vimeo。视频需有可读取的文字字幕。暂不支持直播和 Bilibili 番剧。",
      items: {
        netflix: {
          label: "Netflix",
          title: "融入原生的「音频与字幕」面板",
          summary: "第二字幕选项直接出现在原生字幕列表旁，不额外叠加遮挡画面的悬浮工具栏。",
          points: [
            "剧集自动按整部剧共享同一份术语表绑定。",
            "可选剧情背景仅采用作品总简介或上一集简介。",
            "打开原生字幕面板时自动避让隐藏。",
          ],
          panelTitleLeft: "字幕",
          panelTitleRight: "Bilayer 第二字幕",
          leftRows: ["English [CC]", "日本語", "关闭"],
          rightRows: ["自动（站点优先）", "简体中文", "繁体中文", "更多设置"],
          activeRight: 1,
          footerNote: "仅对当前影片生效",
        },
        youtube: {
          label: "YouTube",
          title: "宽屏并列显示，窄屏收进子菜单",
          summary: "面向桌面端 /watch 页面，自动适配播放器宽度，并与原生 CC 开关联动。",
          points: [
            "按 CC 按钮或 c 键同步显示或隐藏 Bilayer 字幕。",
            "依次检查人工、自动生成与平台翻译字幕后再走 AI。",
            "嵌入播放器共用 YouTube 开关，只显示平台字幕，不调用 AI。增强隐私模式需单独授权。",
          ],
          panelTitleLeft: "字幕/CC",
          panelTitleRight: "第二字幕",
          leftRows: ["英语", "英语（自动生成）", "关闭"],
          rightRows: ["自动（站点优先）", "仅原生字幕", "AI 翻译"],
          activeRight: 0,
          footerNote: "支持 CC 与 c 键切换",
        },
        bilibili: {
          label: "Bilibili",
          title: "普通投稿播放器轻量入口",
          summary: "在普通 BV/av 播放器栏提供克制的 Bilayer 按钮，并严格校验当前视频与分 P 身份。",
          points: [
            "读取原生字幕快照，不伪造未授权的播放器请求。",
            "请求分 P 列表与字幕 CDN 时省略凭证并拒绝重定向。",
            "右键任意字幕行即可复制原文/译文或加入术语表。",
          ],
          panelTitleLeft: "播放器菜单",
          panelTitleRight: "快捷选项",
          leftRows: ["第二字幕：自动", "目标语言：简体中文", "日语注音"],
          rightRows: ["交换上下行", "时间偏移：0.0s", "查看翻译状态"],
          activeRight: 0,
          footerNote: "仅限普通 BV/av 投稿",
        },
        ted: {
          label: "TED",
          title: "看 TED 演讲时，一个按钮选择两种字幕",
          summary: "在欢迎页或「设置 › 字幕」单独授权并启用 TED，刷新演讲页。Bilayer 图标会替换控制栏里的原生字幕按钮。",
          points: [
            "点击 Bilayer，在精简面板选择字幕语言或关闭字幕。",
            "加载时保留 TED 字幕，双语字幕就绪后自动隐藏原生字幕。",
            "停用 Bilayer 后，TED 的字幕按钮和原生字幕随即恢复。",
          ],
          panelTitleLeft: "演讲字幕",
          panelTitleRight: "第二字幕",
          leftRows: ["英语", "日语", "关闭"],
          rightRows: ["简体中文", "法语", "关闭"],
          activeRight: 0,
          footerNote: "TED 演讲",
        },
        vimeo: {
          label: "Vimeo",
          title: "直接在 Vimeo 播放器里选两种字幕",
          summary: "在「设置 › 字幕」启用 Vimeo，授权 vimeo.com 与 player.vimeo.com 后刷新视频页。可在官网详情页或嵌入播放器内观看。",
          points: [
            "单独打开播放器时，缺少译文可用自己的 AI 服务翻译。",
            "嵌入播放时，可选择平台字幕或关闭字幕。不调用 AI，无需授权外层网页。",
            "同时支持 vimeo.com/{数字编号} 详情页与 player.vimeo.com/video/{数字编号} 独立/嵌入播放器。",
          ],
          panelTitleLeft: "视频字幕",
          panelTitleRight: "第二字幕",
          leftRows: ["英语", "简体中文", "关闭"],
          rightRows: ["简体中文", "英语", "关闭"],
          activeRight: 0,
          footerNote: "Vimeo 播放器",
        },
      },
    },
    capabilities: {
      kicker: "核心能力",
      heading: "面向真实的观影细节。",
      items: [
        {
          title: "按作品统一专有名词译名",
          detail: "可选术语表从 Wikidata、TVmaze、AniList 及自备密钥的 TMDB 对齐角色与演员名。未出场词条默认折叠防剧透。",
        },
        {
          title: "结合语境的日语注音",
          detail: "内置 IPADIC 候选词典并由 AI 按单句上下文消歧读音，假名只落在汉字词干上方。",
        },
        {
          title: "直接在画面上调位置与字号",
          detail: "悬停字幕点铅笔即可拖动位置、拉动四角改字号与侧边改宽度，同时支持键盘微调。",
        },
        {
          title: "透明状态与默认脱敏排障",
          detail: "查看当前翻译块与缓存命中；排障报告默认走白名单脱敏，不含密钥、请求头与字幕正文。",
        },
      ],
    },
    privacy: {
      kicker: "隐私与安全",
      heading: "默认透明，可选外发。",
      lead: "Bilayer 扩展本体没有自有后台、账户系统或遥测。高开销与外部数据源功能全部默认关闭。",
      rows: [
        {
          key: "站点权限",
          value: "TED 和 Vimeo 逐站授权。停用后保留权限，可另行撤销。YouTube 和 Vimeo 嵌入播放器无需授权外层网页。",
        },
        {
          key: "API 密钥与请求头",
          value: "仅保存在 browser.storage.local（未加密）并由扩展后台独占读取，内容脚本与视频页面无法访问。",
        },
        {
          key: "译文缓存策略",
          value: "默认仅存后台内存（后台重启即清）；切换为本地 IndexedDB 缓存后，每条译文绑定来源字幕时间线的 SHA-256 摘要。",
        },
        {
          key: "术语表与剧情背景",
          value: "默认关闭，需单独授予域名权限。公共数据源仅接收作品标识与语言代码，不接收字幕正文或 AI 密钥。",
        },
        {
          key: "诊断与排障导出",
          value: "完整报文记录默认关闭；默认导出的排障报告仅含脱敏元数据，原始导出需二次确认且仅供本地排查。",
        },
        {
          key: "隐私与无痕窗口",
          value: "不支持且 fail-closed：仅展示一次提示，不读取存储、不发请求、不写缓存或诊断。",
        },
      ],
      links: {
        policy: "阅读隐私政策",
        security: "查看安全政策",
        beta: "已知 Beta 限制",
      },
    },
    install: {
      kicker: "安装方式",
      heading: "在你的浏览器上安装。",
      lead: "当前为 {version} beta。可从 Chrome Web Store、Microsoft Edge 外接程序商店或 Firefox Add-ons 直接安装，下载 Safari DMG，或从源码构建。",
      copy: "复制",
      copied: "已复制",
      safari: {
        title: "Safari（macOS 13.3+）",
        summary: "需要 Safari 18 及以上。把 Bilayer 拖到「应用程序」，推出 DMG，再从「应用程序」打开一次。DMG 内附三语指南 Start Here.txt。",
        downloadPrefix: "下载 DMG",
        releasesLink: "全部版本与 SHA-256",
        guide: "Safari 安装指南",
        note: "测试版使用 ad-hoc 签名，未经公证。Safari 设置 › 高级中勾选「显示网页开发者功能」。每次重新启动 Safari 后，在「开发者」勾选「允许未签名的扩展」。再到「扩展」启用 Bilayer 并授权网站。",
      },
      chrome: {
        title: "Chrome / Edge",
        summary: "在 Chrome / Edge 111+ 直接从官方商店一键安装，或在本地从源码构建。",
        storeLabel: "Chrome Web Store",
        storeCta: "从 Chrome Web Store 安装",
        storeStatus: "待上架 · 审核中",
        command: "npm ci && npm run package:chrome",
        note: "Edge 请运行 npm ci && npm run package:edge。源码构建需要 Node.js 22.12+ / 24 / 26+ 与系统 zip。",
      },
      edge: {
        storeLabel: "Edge 商店",
        storeCta: "从 Edge 商店安装",
        storeStatus: "待上架 · 审核中",
      },
      firefox: {
        title: "Firefox 140+",
        summary: "在 Firefox 140+ 直接从 Firefox Add-ons（AMO）一键安装，或在本地从源码构建并临时载入。",
        storeLabel: "Firefox Add-ons",
        storeCta: "从 Firefox Add-ons 安装",
        storeStatus: "待上架 · 审核中",
        command: "npm ci && npm run package:firefox",
        note: "源码构建需要 Node.js 22.12+ / 24 / 26+ 与系统 zip，可在 about:debugging#/runtime/this-firefox 临时载入 .xpi。",
      },
    },
    docModal: {
      close: "关闭",
      viewOnGithub: "在 GitHub 查看",
      loading: "正在加载文档…",
      failed: "文档加载失败。",
    },
    footer: {
      license: "MIT 许可",
      github: "GitHub",
      discussions: "讨论区",
      changelog: "更新日志",
      privacy: "隐私政策",
      security: "安全政策",
      notices: "第三方许可",
      affiliation: "Bilayer 是独立的开源项目，与 Netflix、YouTube（Google）、Bilibili、TED、Vimeo、Apple、Microsoft、Mozilla 及任何 AI 或元数据服务商均无隶属、背书或赞助关系。",
      tmdb: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    },
  },
  ja: {
    nav: {
      demos: "実機デモ",
      how: "仕組み",
      platforms: "対応サイト",
      privacy: "プライバシー",
      install: "インストール",
      github: "GitHub",
      themeToDark: "ダークテーマに切り替え",
      themeToLight: "ライトテーマに切り替え",
      menuOpen: "ナビゲーションメニューを開く",
      menuClose: "ナビゲーションメニューを閉じる",
    },
    hero: {
      title: "いつものプレイヤーに、もう一行の字幕を。",
      copy: "サイトの字幕を優先表示。翻訳がないときだけ、自分の AI やローカル Ollama を使えます。無料・MIT ライセンス・テレメトリなし。",
      safariCta: "Safari · DMG",
      license: "MIT",
      githubLink: "GitHub",
      ariaStoreStrip: "ダウンロードとストア公開状況",
    },
    theater: {
      ariaLabel: "2行字幕のインタラクティブプレビュー",
      modeBilingual: "2行字幕",
      modeFurigana: "ふりがな",
      modeGlossary: "用語集ヒット",
      swapLines: "上下を入替",
      contextCasual: "日常のセリフ",
      contextFormal: "丁寧なセリフ",
      sizeLabel: "サイズ",
      reset: "リセット",
      dragHint: "字幕を上下にドラッグするか、フォーカスして矢印キーで微調整できます。",
      positionLabel: "下端から",
      glossaryCardTitle: "一致した用語",
      glossaryCardSource: "Wikidata · ユーザー編集を優先",
      glossaryCardFold: "未登場の14件はネタバレ防止のため折りたたんでいます。",
      glossaryClose: "閉じる",
      glossaryHint: "映像内のハイライトされた名前をクリックして詳細を表示。",
      primaryEn: "The last train leaves before the rain clears.",
      secondaryZh: "雨が上がる前に終電が出てしまう。",
      jaCasualPrefix: "",
      jaCasualSuffix: "の会議はこれで終わり。",
      jaCasualZh: "That wraps up today's meeting.",
      jaFormalPrefix: "",
      jaFormalSuffix: "のご来店、ありがとうございます。",
      jaFormalZh: "Thank you for visiting us today.",
      glossaryLineBefore: "Tell ",
      glossaryTerm: "Aoi Sato",
      glossaryLineAfter: " we reached the east platform.",
      glossaryTranslated: "東ホームに着いたと佐藤葵に伝えて。",
    },
    fallback: {
      kicker: "自動フォールバック",
      heading: "サイト字幕を優先、必要なときだけ AI。",
      lead: "自動モードでは、トークンを使う前にまず無料のサイト字幕を確認します。クラウド AI を使うかローカルの Ollama で動かすかは自由に選べます。",
      steps: [
        {
          index: "1",
          title: "手動字幕",
          detail: "言語が一致するサイト公式の手動字幕をそのまま表示します。",
          cost: "0 トークン",
          free: true,
        },
        {
          index: "2",
          title: "自動生成字幕",
          detail: "手動字幕がない場合、プラットフォームの自動認識字幕を使います。",
          cost: "0 トークン",
          free: true,
        },
        {
          index: "3",
          title: "サイト翻訳字幕",
          detail: "外部 AI を呼ぶ前に、プレイヤー標準の翻訳字幕を試します。",
          cost: "0 トークン",
          free: true,
        },
        {
          index: "4",
          title: "自分の AI サービス",
          detail: "Chat Completions または Responses API でテキスト字幕を翻訳します。",
          cost: "自分のキーを使用",
          free: false,
        },
      ],
      providers: "クラウド API とローカルモデルのプリセットに加え、任意の OpenAI 互換エンドポイントに対応。",
      providerList: ["OpenAI", "DeepSeek", "OpenRouter", "Groq", "SiliconFlow", "Ollama", "カスタム"],
    },
    demos: {
      kicker: "実機デモ",
      heading: "実際の UI をそのまま録画。",
      lead: "以下の4つのアニメーションは、Bilayer の本番コンポーネントと合成データから直接キャプチャしています。",
      playLabel: "アニメを再生",
      pauseLabel: "アニメを停止",
      playingBadge: "アニメ WebP",
      pausedBadge: "静止フレーム",
      recordedNote: "Bilayer の実機 UI より録画",
      items: {
        playerMenu: {
          label: "プレイヤーメニュー",
          tag: "再生中に操作",
          title: "動画から離れずに字幕・順序・タイミングを調整",
          detail: "各サイトの操作バーに合わせて配置し、プレイヤーの幅に応じてメニューの間隔を自動で調整します。",
          alt: "Bilayer プレイヤーメニューの実機デモ：上下字幕の入替、タイミング補正、字幕選択を操作。",
          points: [
            "上下2行の字幕順序をワンクリックで入れ替え。",
            "0.1秒刻みのタイミング補正とリセットに対応。",
            "動画ごとの調整は現在の動画だけに保存。",
          ],
          chips: ["プレイヤー操作", "キーボード対応", "自動密度"],
        },
        appearance: {
          label: "外観パネル",
          tag: "リアルタイム調整",
          title: "サイドパネルで字幕の見た目を調整",
          detail: "通常表示ではブラウザのウインドウの端に設定が開きます。映像を見ながら上下の字幕の位置・サイズ・幅・色・縁取りを個別に調整できます。",
          alt: "Bilayer の外観パネルで上下の字幕を切り替えて詳細を調整するデモ。",
          points: [
            "上行と下行の位置・サイズ・最大幅を独立設定。",
            "調整中でもいつでも再生を再開できます。",
            "サイドパネルと設定タブの操作は同じです。",
          ],
          chips: ["上下独立スタイル", "ドラッグ＆キー操作", "ライト＆ダーク"],
        },
        glossary: {
          label: "作品用語集",
          tag: "訳名を統一",
          title: "エピソードをまたいで役名と固有名詞を統一",
          detail: "公開データソースから役名を照合し、未登場の自動用語はネタバレ防止のため折りたたみます。",
          alt: "Bilayer 作品用語集の実機デモ：The Glass Harbor の登録用語と未登場の折りたたみ項目、候補レビュー。",
          points: [
            "ユーザー編集は常に自動取得やモデル補完より優先。",
            "受け入れ済み字幕に出現するまで未登場用語を折りたたみ。",
            "任意の字幕推論は確認待ち候補として保存。",
          ],
          chips: ["Wikidata · TVmaze · AniList", "自前キー TMDB", "ネタバレ防止"],
        },
        liveStatus: {
          label: "翻訳ステータス",
          tag: "バッファとキャッシュ",
          title: "ストリーミング進捗・キャッシュ再利用・欠落修復を可視化",
          detail: "先読みタイムライン上で翻訳ブロックを確認でき、キャッシュ再利用と AI 翻訳の内訳が一目で分かります。",
          alt: "Bilayer 翻訳ステータスカードの実機デモ：字幕進行、キャッシュ再利用、欠落行の修復を実演。",
          points: [
            "60秒の再取得しきい値と +120秒の先読みバッファを表示。",
            "新規 AI 翻訳行とキャッシュ再利用行を分けて集計。",
            "欠落した行だけを上限付きで修復し、再送信を防止。",
          ],
          chips: ["SSE ストリーミング", "SHA-256 キャッシュ", "上限付き修復"],
        },
      },
    },
    platforms: {
      kicker: "サイト統合",
      heading: "いつもの字幕メニューに自然に統合。",
      lead: "Netflix・YouTube・Bilibili・TED・Vimeo に対応。読み取れるテキスト字幕が必要です。ライブ配信と Bilibili の番組配信には対応していません。",
      items: {
        netflix: {
          label: "Netflix",
          title: "標準の「音声と字幕」パネルに直接追加",
          summary: "映像を遮るフローティングツールバーを増やさず、標準の字幕一覧の横に第2字幕の選択肢を並べます。",
          points: [
            "シリーズ作品は全エピソードで同じ用語集を自動共有。",
            "任意のあらすじ補助は作品概要か前話の要約のみを使用。",
            "標準の字幕パネルが開いている間は自動で非表示。",
          ],
          panelTitleLeft: "字幕",
          panelTitleRight: "Bilayer 第2字幕",
          leftRows: ["English [CC]", "日本語", "オフ"],
          rightRows: ["自動（サイト優先）", "日本語", "簡体字中国語", "詳細設定"],
          activeRight: 1,
          footerNote: "この作品にのみ適用",
        },
        youtube: {
          label: "YouTube",
          title: "広いプレイヤーは並置、狭い画面はサブメニューに",
          summary: "デスクトップ版 /watch ページでプレイヤー幅に自動対応し、標準の CC ボタンと連動して表示を切り替えます。",
          points: [
            "CC ボタンまたは c キーで Bilayer 字幕をまとめて切替。",
            "手動・自動生成・サイト翻訳を確認したうえで AI に回します。",
            "埋め込み動画は YouTube と設定を共有し、AI を使わずサイト字幕のみを表示します。プライバシー強化モードは個別に許可が必要です。",
          ],
          panelTitleLeft: "字幕/CC",
          panelTitleRight: "第2字幕",
          leftRows: ["英語", "英語（自動生成）", "オフ"],
          rightRows: ["自動（サイト優先）", "サイト字幕のみ", "AI 翻訳"],
          activeRight: 0,
          footerNote: "CC と c キーで表示切替",
        },
        bilibili: {
          label: "Bilibili",
          title: "通常動画（BV/av）向けの軽量ボタン",
          summary: "通常のプレイヤーバーに控えめなボタンを配置し、現在の動画と分 P の識別子をバックグラウンドで検証します。",
          points: [
            "無断のプレイヤーリクエストを送らず標準スナップショットを読み取り。",
            "一覧と字幕 CDN 取得時は Cookie を省きリダイレクトを拒否。",
            "字幕行を右クリックしてコピーや用語集への追加が可能。",
          ],
          panelTitleLeft: "プレイヤーメニュー",
          panelTitleRight: "オプション",
          leftRows: ["第2字幕：自動", "翻訳先：日本語", "ふりがな表示"],
          rightRows: ["上下を入替", "タイミング補正：0.0s", "翻訳状況を確認"],
          activeRight: 0,
          footerNote: "通常の BV/av 動画に対応",
        },
        ted: {
          label: "TED",
          title: "TED の講演で1つのボタンから2言語を選択",
          summary: "初期設定または「設定 › 字幕」で TED へのアクセスを個別に許可して有効にし、講演ページを再読み込みします。字幕ボタンの位置に Bilayer アイコンが表示されます。",
          points: [
            "Bilayer をクリックして字幕の言語を選んだり、字幕をオフにしたりできます。",
            "読み込み中は TED の字幕を残し、準備ができたら2行字幕に切り替えます。",
            "Bilayer を無効にすると、TED の字幕ボタンと字幕表示に戻ります。",
          ],
          panelTitleLeft: "講演の字幕",
          panelTitleRight: "第2字幕",
          leftRows: ["英語", "フランス語", "オフ"],
          rightRows: ["日本語", "簡体字中国語", "オフ"],
          activeRight: 0,
          footerNote: "TED の講演",
        },
        vimeo: {
          label: "Vimeo",
          title: "Vimeo プレーヤーで2言語の字幕を選択",
          summary: "「設定 › 字幕」で Vimeo を有効にし、vimeo.com と player.vimeo.com へのアクセスを許可してページを再読み込みします。視聴ページでも埋め込み動画でも利用できます。",
          points: [
            "プレーヤーを直接開くと、翻訳がない場合にご自身の AI サービスを使えます。",
            "埋め込み動画では、サイトの字幕を選択したりオフにしたりできます。AI は使わず、埋め込み先サイトへのアクセス権も不要です。",
            "対象は vimeo.com/{数字ID} の視聴ページと player.vimeo.com/video/{数字ID} の単独・埋め込みプレーヤーです。",
          ],
          panelTitleLeft: "動画の字幕",
          panelTitleRight: "第2字幕",
          leftRows: ["英語", "日本語", "オフ"],
          rightRows: ["日本語", "英語", "オフ"],
          activeRight: 0,
          footerNote: "Vimeo プレーヤー",
        },
      },
    },
    capabilities: {
      kicker: "主な機能",
      heading: "毎日の視聴を支える細やかな設計。",
      items: [
        {
          title: "作品ごとに固有名詞の訳名を統一",
          detail: "任意の用語集で Wikidata・TVmaze・AniList・自前キーの TMDB から役名と出演者を照合。未登場の自動用語は折りたたんでネタバレを防ぎます。",
        },
        {
          title: "文脈を読む日本語ふりがな",
          detail: "同梱の IPADIC 候補辞書と AI を組み合わせ、セリフごとに適切な読みを選択。送り仮名を除いた漢字部分だけにルビを振ります。",
        },
        {
          title: "映像の上で直接調整",
          detail: "字幕にカーソルを合わせて鉛筆アイコンをクリックすると、ドラッグで位置、四隅でサイズ、左右で幅を調整できます。キーボード操作にも対応。",
        },
        {
          title: "透明な状態表示と安全な診断",
          detail: "進行中の翻訳やキャッシュヒットをひと目で確認。診断レポートは既定でホワイトリスト匿名化され、キー・ヘッダー・字幕本文を含めません。",
        },
      ],
    },
    privacy: {
      kicker: "プライバシーと安全性",
      heading: "既定で透明、送信は必要な分だけ。",
      lead: "Bilayer 拡張機能本体に独自サーバー・アカウント・テレメトリはありません。外部送信や高コストな機能はすべて既定でオフです。",
      rows: [
        {
          key: "サイトへのアクセス",
          value: "TED と Vimeo は個別に許可します。無効にしても許可は残り、別途取り消せます。YouTube と Vimeo の埋め込み先サイトへのアクセス権は不要です。",
        },
        {
          key: "API キーとヘッダー",
          value: "browser.storage.local に非暗号化で保存し、拡張機能のバックグラウンドのみで読み取ります。コンテンツスクリプトや動画ページからは参照できません。",
        },
        {
          key: "翻訳キャッシュ",
          value: "既定はセッションメモリのみ（バックグラウンド再起動で消去）。ローカル IndexedDB キャッシュを選んだ場合も元字幕タイムラインの SHA-256 に紐付けます。",
        },
        {
          key: "用語集とあらすじ補助",
          value: "既定でオフ。任意のホスト権限が必要です。公開データソースに送るのは作品 ID と言語コードのみで、字幕本文や AI キーは送りません。",
        },
        {
          key: "診断ログと書き出し",
          value: "生のリクエスト記録は既定でオフ。通常のエクスポートは匿名化されたメタデータのみを含み、生データの書き出しは確認ダイアログを必須にしています。",
        },
        {
          key: "プライベートウィンドウ",
          value: "非対応かつ fail-closed 設計。通知を一度だけ表示し、ストレージ読み取り・外部送信・キャッシュ書き込みは行いません。",
        },
      ],
      links: {
        policy: "プライバシーポリシー",
        security: "セキュリティポリシー",
        beta: "既知のベータ制限",
      },
    },
    install: {
      kicker: "インストール",
      heading: "お使いのブラウザにインストール。",
      lead: "現在は {version} beta です。Chrome Web Store・Microsoft Edge アドオン・Firefox Add-ons からインストール、Safari 版 DMG のダウンロード、またはソースからのビルドが可能です。",
      copy: "コピー",
      copied: "コピー済",
      safari: {
        title: "Safari（macOS 13.3+）",
        summary: "Safari 18 以降が必要です。Bilayer を「アプリケーション」にドラッグし、DMG を取り出してから「アプリケーション」の Bilayer を一度開きます。DMG 内の Start Here.txt にも手順があります。",
        downloadPrefix: "DMG をダウンロード",
        releasesLink: "全リリースと SHA-256",
        guide: "Safari インストールガイド",
        note: "テスト版は ad-hoc 署名で未公証です。Safari の「設定 › 詳細」で Web デベロッパ用の機能を表示します。Safari の再起動ごとに「デベロッパ」で「未署名の機能拡張を許可」を選択し、「機能拡張」で Bilayer を有効にしてサイトへのアクセスを許可します。",
      },
      chrome: {
        title: "Chrome / Edge",
        summary: "Chrome・Edge 111 以降は公式ストアから直接インストールできます。ローカルでのソースビルドにも対応。",
        storeLabel: "Chrome Web Store",
        storeCta: "Chrome Web Store で入手",
        storeStatus: "公開待ち・審査中",
        command: "npm ci && npm run package:chrome",
        note: "Edge では npm ci && npm run package:edge を実行します。ソースビルドには Node.js 22.12+ / 24 / 26+ と zip が必要です。",
      },
      edge: {
        storeLabel: "Edge アドオン",
        storeCta: "Edge アドオンで入手",
        storeStatus: "公開待ち・審査中",
      },
      firefox: {
        title: "Firefox 140+",
        summary: "Firefox 140 以降は Firefox Add-ons（AMO）から直接インストールできます。ローカルでのソースビルドにも対応。",
        storeLabel: "Firefox Add-ons",
        storeCta: "Firefox Add-ons で入手",
        storeStatus: "公開待ち・審査中",
        command: "npm ci && npm run package:firefox",
        note: "ソースビルドには Node.js 22.12+ / 24 / 26+ と zip が必要。生成した .xpi は about:debugging#/runtime/this-firefox から一時アドオンとして読み込みます。",
      },
    },
    docModal: {
      close: "閉じる",
      viewOnGithub: "GitHub で見る",
      loading: "ドキュメントを読み込み中…",
      failed: "ドキュメントを読み込めませんでした。",
    },
    footer: {
      license: "MIT ライセンス",
      github: "GitHub",
      discussions: "ディスカッション",
      changelog: "変更履歴",
      privacy: "プライバシー",
      security: "セキュリティ",
      notices: "サードパーティ表記",
      affiliation: "Bilayer は独立したオープンソースプロジェクトであり、Netflix・YouTube（Google）・Bilibili・TED・Vimeo・Apple・Microsoft・Mozilla、および各 AI・メタデータ提供元との提携・承認・後援関係はありません。",
      tmdb: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    },
  },
};
