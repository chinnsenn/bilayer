<script setup lang="ts">
// [INPUT]: 依赖浏览器发布状态、已发布版本号、三语文案、内嵌文档与演示组件。
// [OUTPUT]: 提供官网页面、下载入口与按语言打开的安装指南。
// [POS]: 官网根组件，协调语言、主题、导航与文档阅读器。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  Languages,
  Menu,
  Moon,
  SlidersHorizontal,
  Sun,
  X,
} from "@lucide/vue";
import BlBrandMark from "@ui/components/soft/BlBrandMark.vue";
import SubtitleTheater from "./components/SubtitleTheater.vue";
import FeatureDemos from "./components/FeatureDemos.vue";
import PlatformShowcase from "./components/PlatformShowcase.vue";
import DocReaderModal from "./components/DocReaderModal.vue";
import StoreBadgeIcon from "./components/StoreBadgeIcon.vue";
import { isDocKey, resolveDocMeta, type DocKey } from "./lib/docs";
import { RELEASED_VERSION, withVersion } from "./lib/release";
import { observeScrollFade, syncScrollFade } from "./lib/scrollFade";
import { useSegmentedIndicator } from "./lib/useSegmentedIndicator";
import { COPY, type Locale } from "./content/copy";
import { BROWSER_STORES } from "./content/stores";

const REPO_URL = "https://github.com/chinnsenn/bilayer";
const DISCUSSIONS_URL = "https://github.com/chinnsenn/bilayer/discussions";
const RELEASES_PAGE = "https://github.com/chinnsenn/bilayer/releases";
const LATEST_RELEASE_API = "https://api.github.com/repos/chinnsenn/bilayer/releases/latest";

const locale = ref<Locale>("en");
const theme = ref<"light" | "dark">("light");
const scrolled = ref(false);
const latestVersion = ref(RELEASED_VERSION);
const latestDmgUrl = ref(RELEASES_PAGE);
const copiedKey = ref<"" | "chrome" | "firefox">("");
const activeDoc = ref<DocKey | null>(null);
const activeDocAnchor = ref<string | undefined>(undefined);
const mobileNavOpen = ref(false);
const langGroupRef = ref<HTMLElement | null>(null);
const chromeCodeRef = ref<HTMLElement | null>(null);
const firefoxCodeRef = ref<HTMLElement | null>(null);
const fadeCleanups: Array<() => void> = [];
let desktopNavQuery: MediaQueryList | null = null;

const {
  indicatorStyle: langIndicatorStyle,
  indicatorReady: langIndicatorReady,
  hasIndicator: langHasIndicator,
} = useSegmentedIndicator(langGroupRef, [locale]);

const t = computed(() => COPY[locale.value]);
const activeDocTitle = computed(() => {
  const key = activeDoc.value;
  if (!key) return "";
  if (key === "license") return t.value.footer.license;
  if (key === "changelog") return t.value.footer.changelog;
  if (key === "privacy") return t.value.footer.privacy;
  if (key === "security") return t.value.footer.security;
  if (key === "notices") return t.value.footer.notices;
  if (key === "safari-install") return t.value.install.safari.guide;
  if (key === "readme") return "README";
  if (key === "readme-zh") return "README（中文）";
  return t.value.privacy.links.beta;
});

function docHref(key: DocKey): string {
  return resolveDocMeta(key, locale.value).githubUrl;
}

function openDoc(key: DocKey, anchor?: string) {
  mobileNavOpen.value = false;
  activeDoc.value = key;
  activeDocAnchor.value = anchor;
  if (window.location.hash !== `#doc=${key}`) {
    history.replaceState(null, "", `#doc=${key}`);
  }
}

function closeDoc() {
  activeDoc.value = null;
  activeDocAnchor.value = undefined;
  if (window.location.hash.startsWith("#doc=")) {
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}

function syncDocFromHash() {
  const match = /^#doc=([a-z-]+)$/.exec(window.location.hash);
  if (match && isDocKey(match[1]!)) activeDoc.value = match[1]!;
  else if (!window.location.hash.startsWith("#doc=")) {
    activeDoc.value = null;
    activeDocAnchor.value = undefined;
  }
}
const htmlLang = computed(() =>
  locale.value === "zh" ? "zh-CN" : locale.value === "ja" ? "ja" : "en",
);
const capabilityIcons = [BookOpen, Languages, SlidersHorizontal, Activity];

function applyTheme(next: "light" | "dark") {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  document.documentElement.dataset.bl2Theme = next;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next === "dark" ? "#0a0e14" : "#e8eef3");
  try {
    localStorage.setItem("bilayer-site-theme", next);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function toggleTheme() {
  applyTheme(theme.value === "dark" ? "light" : "dark");
}

function setLocale(next: Locale) {
  locale.value = next;
  document.documentElement.lang = next === "zh" ? "zh-CN" : next === "ja" ? "ja" : "en";
  try {
    localStorage.setItem("bilayer-site-locale", next);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

async function copyCommand(key: "chrome" | "firefox", value: string) {
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = "";
    }, 1800);
  } catch {
    // Clipboard unavailable; leave command selectable.
  }
}

const noopTouchStart = () => {};

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && mobileNavOpen.value && !activeDoc.value) {
    mobileNavOpen.value = false;
  }
}

function handleDesktopNavChange(event: MediaQueryListEvent) {
  if (event.matches) mobileNavOpen.value = false;
}

function handleScroll() {
  scrolled.value = window.scrollY > 12;
}

onMounted(async () => {
  const docTheme = document.documentElement.dataset.bl2Theme ?? document.documentElement.dataset.theme;
  applyTheme(docTheme === "dark" ? "dark" : "light");

  try {
    const savedLocale = localStorage.getItem("bilayer-site-locale");
    if (savedLocale === "zh" || savedLocale === "ja" || savedLocale === "en") {
      setLocale(savedLocale);
    } else if (navigator.language.toLowerCase().startsWith("ja")) {
      setLocale("ja");
    } else if (navigator.language.toLowerCase().startsWith("zh")) {
      setLocale("zh");
    }
  } catch {
    // Keep default English locale.
  }

  window.addEventListener("scroll", handleScroll, { passive: true });
  window.addEventListener("hashchange", syncDocFromHash);
  window.addEventListener("keydown", handleGlobalKeydown);
  document.addEventListener("touchstart", noopTouchStart, { passive: true });
  desktopNavQuery = window.matchMedia("(min-width: 821px)");
  desktopNavQuery.addEventListener("change", handleDesktopNavChange);
  handleScroll();
  syncDocFromHash();
  if (chromeCodeRef.value) fadeCleanups.push(observeScrollFade(chromeCodeRef.value));
  if (firefoxCodeRef.value) fadeCleanups.push(observeScrollFade(firefoxCodeRef.value));

  try {
    const response = await fetch(LATEST_RELEASE_API, {
      credentials: "omit",
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const data = await response.json() as {
      tag_name?: unknown;
      html_url?: unknown;
      assets?: Array<{ name?: unknown; browser_download_url?: unknown }>;
    };
    if (typeof data.tag_name === "string" && data.tag_name.trim()) {
      latestVersion.value = data.tag_name.replace(/^v/, "");
    }
    const dmgAsset = data.assets?.find(
      (asset) => typeof asset.name === "string" && asset.name.endsWith(".dmg") && typeof asset.browser_download_url === "string",
    );
    if (dmgAsset && typeof dmgAsset.browser_download_url === "string" && dmgAsset.browser_download_url.startsWith(`${RELEASES_PAGE}/`)) {
      latestDmgUrl.value = dmgAsset.browser_download_url;
    } else if (typeof data.html_url === "string" && data.html_url.startsWith(`${RELEASES_PAGE}/`)) {
      latestDmgUrl.value = data.html_url;
    }
  } catch {
    // Keep static fallback release link.
  }
});

watch(locale, () => {
  void nextTick(() => {
    if (chromeCodeRef.value) syncScrollFade(chromeCodeRef.value);
    if (firefoxCodeRef.value) syncScrollFade(firefoxCodeRef.value);
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("scroll", handleScroll);
  window.removeEventListener("hashchange", syncDocFromHash);
  window.removeEventListener("keydown", handleGlobalKeydown);
  document.removeEventListener("touchstart", noopTouchStart);
  desktopNavQuery?.removeEventListener("change", handleDesktopNavChange);
  while (fadeCleanups.length > 0) fadeCleanups.pop()?.();
});
</script>

<template>
  <div
    class="bl2-site-shell"
    data-bl2-root
    data-bl2-surface="page"
    :data-bl2-theme="theme"
    :lang="htmlLang"
  >
    <div class="site-page-content" :inert="Boolean(activeDoc)">
    <header class="site-header" :class="{ 'is-scrolled': scrolled }">
      <div class="site-shell site-header-inner">
        <a href="#top" class="site-brand">
          <BlBrandMark :size="26" />
          <span>Bilayer</span>
        </a>

        <nav class="site-nav" aria-label="Primary navigation">
          <a href="#how-it-works">{{ t.nav.how }}</a>
          <a href="#demos">{{ t.nav.demos }}</a>
          <a href="#platforms">{{ t.nav.platforms }}</a>
          <a href="#privacy">{{ t.nav.privacy }}</a>
          <a href="#install">{{ t.nav.install }}</a>
        </nav>

        <div class="site-header-actions">
          <div
            ref="langGroupRef"
            class="segmented"
            :class="{ 'has-indicator': langHasIndicator, 'is-indicator-ready': langIndicatorReady }"
            role="group"
            aria-label="Language"
          >
            <span class="segmented-indicator" aria-hidden="true" :style="langIndicatorStyle" />
            <button type="button" class="segmented-item" data-label="EN" :aria-pressed="locale === 'en'" @click="setLocale('en')">EN</button>
            <button type="button" class="segmented-item" data-label="中文" :aria-pressed="locale === 'zh'" @click="setLocale('zh')">中文</button>
            <button type="button" class="segmented-item" data-label="JP" aria-label="日本語" :aria-pressed="locale === 'ja'" @click="setLocale('ja')">JP</button>
          </div>

          <button
            type="button"
            class="keycap-btn icon-btn"
            :aria-label="theme === 'dark' ? t.nav.themeToLight : t.nav.themeToDark"
            @click="toggleTheme"
          >
            <Sun v-if="theme === 'dark'" :size="15" :stroke-width="2" aria-hidden="true" />
            <Moon v-else :size="15" :stroke-width="2" aria-hidden="true" />
          </button>

          <a class="keycap-btn header-github-btn" :href="REPO_URL" target="_blank" rel="noopener noreferrer">
            <span>{{ t.nav.github }}</span>
            <ArrowUpRight :size="13" :stroke-width="2.2" aria-hidden="true" />
          </a>

          <button
            type="button"
            class="keycap-btn icon-btn mobile-nav-toggle"
            :aria-expanded="mobileNavOpen"
            aria-controls="mobile-nav-drawer"
            :aria-label="mobileNavOpen ? t.nav.menuClose : t.nav.menuOpen"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            <X v-if="mobileNavOpen" :size="15" :stroke-width="2.2" aria-hidden="true" />
            <Menu v-else :size="15" :stroke-width="2" aria-hidden="true" />
          </button>
        </div>
      </div>

      <Transition name="mobile-nav">
        <nav
          v-if="mobileNavOpen"
          id="mobile-nav-drawer"
          class="site-shell mobile-nav-wrap"
          aria-label="Mobile navigation"
        >
          <div class="panel-card mobile-nav-panel">
            <a href="#how-it-works" @click="mobileNavOpen = false">{{ t.nav.how }}</a>
            <a href="#demos" @click="mobileNavOpen = false">{{ t.nav.demos }}</a>
            <a href="#platforms" @click="mobileNavOpen = false">{{ t.nav.platforms }}</a>
            <a href="#privacy" @click="mobileNavOpen = false">{{ t.nav.privacy }}</a>
            <a href="#install" @click="mobileNavOpen = false">{{ t.nav.install }}</a>
            <a class="mobile-nav-github" :href="REPO_URL" target="_blank" rel="noopener noreferrer" @click="mobileNavOpen = false">
              <span>{{ t.nav.github }}</span>
              <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
            </a>
          </div>
        </nav>
      </Transition>
    </header>

    <main id="top">
      <section class="hero">
        <div class="site-shell">
          <h1 class="hero-title">{{ t.hero.title }}</h1>
          <p class="hero-copy">{{ t.hero.copy }}</p>

          <div class="hero-store-strip" :aria-label="t.hero.ariaStoreStrip">
            <a
              v-if="BROWSER_STORES.chrome.status === 'live'"
              class="btn-primary hero-store-btn"
              :href="BROWSER_STORES.chrome.url"
              target="_blank"
              rel="noopener noreferrer"
            >
              <StoreBadgeIcon store="chrome" :size="17" />
              <span>{{ t.install.chrome.storeLabel }}</span>
              <ArrowUpRight class="hero-store-ext" :size="13" :stroke-width="2.2" aria-hidden="true" />
            </a>
            <a v-else href="#install" class="store-badge store-badge-hero is-pending">
              <span class="store-badge-main">
                <StoreBadgeIcon store="chrome" :size="17" />
                <span class="store-badge-name">{{ t.install.chrome.storeLabel }}</span>
              </span>
              <span class="store-badge-status">
                <span class="store-badge-dot" aria-hidden="true" />
                <span>{{ t.install.chrome.storeStatus }}</span>
              </span>
            </a>

            <a
              v-if="BROWSER_STORES.edge.status === 'live'"
              class="keycap-btn hero-store-btn"
              :href="BROWSER_STORES.edge.url"
              target="_blank"
              rel="noopener noreferrer"
            >
              <StoreBadgeIcon store="edge" :size="17" />
              <span>{{ t.install.edge.storeLabel }}</span>
              <ArrowUpRight class="hero-store-ext" :size="13" :stroke-width="2.2" aria-hidden="true" />
            </a>
            <a v-else href="#install" class="store-badge store-badge-hero is-pending">
              <span class="store-badge-main">
                <StoreBadgeIcon store="edge" :size="17" />
                <span class="store-badge-name">{{ t.install.edge.storeLabel }}</span>
              </span>
              <span class="store-badge-status">
                <span class="store-badge-dot" aria-hidden="true" />
                <span>{{ t.install.edge.storeStatus }}</span>
              </span>
            </a>

            <a
              class="keycap-btn hero-store-btn"
              :href="latestDmgUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              <StoreBadgeIcon store="safari" :size="17" />
              <span>{{ t.hero.safariCta }} v{{ latestVersion }}</span>
            </a>

            <a
              v-if="BROWSER_STORES.firefox.status === 'live'"
              class="keycap-btn hero-store-btn"
              :href="BROWSER_STORES.firefox.url"
              target="_blank"
              rel="noopener noreferrer"
            >
              <StoreBadgeIcon store="firefox" :size="17" />
              <span>{{ t.install.firefox.storeLabel }}</span>
              <ArrowUpRight class="hero-store-ext" :size="13" :stroke-width="2.2" aria-hidden="true" />
            </a>
            <a v-else href="#install" class="store-badge store-badge-hero is-pending">
              <span class="store-badge-main">
                <StoreBadgeIcon store="firefox" :size="17" />
                <span class="store-badge-name">{{ t.install.firefox.storeLabel }}</span>
              </span>
              <span class="store-badge-status">
                <span class="store-badge-dot" aria-hidden="true" />
                <span>{{ t.install.firefox.storeStatus }}</span>
              </span>
            </a>
          </div>

          <div class="hero-meta-line">
            <span class="hero-meta-mono">v{{ latestVersion }} Beta</span>
            <span class="hero-meta-sep" aria-hidden="true">·</span>
            <span>{{ t.hero.license }}</span>
            <span class="hero-meta-sep" aria-hidden="true">·</span>
            <a
              class="hero-meta-link"
              :href="REPO_URL"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{{ t.hero.githubLink }}</span>
              <ArrowUpRight :size="12" :stroke-width="2.2" aria-hidden="true" />
            </a>
          </div>

          <SubtitleTheater :copy="t.theater" />
        </div>
      </section>

      <section id="how-it-works" class="site-section">
        <div class="site-shell">
          <header class="panel-group-head">
            <span class="panel-kicker">{{ t.fallback.kicker }}</span>
            <h2 class="panel-heading">{{ t.fallback.heading }}</h2>
            <p class="panel-lead">{{ t.fallback.lead }}</p>
          </header>

          <div class="panel-card">
            <div class="tele-grid-4">
              <article v-for="step in t.fallback.steps" :key="step.index" class="tele-cell">
                <div class="tele-cell-top">
                  <span class="tele-step-num">0{{ step.index }}</span>
                  <span class="panel-tag" :data-variant="step.free ? 'success' : 'accent'">
                    {{ step.cost }}
                  </span>
                </div>
                <h3>{{ step.title }}</h3>
                <p>{{ step.detail }}</p>
              </article>
            </div>

            <div class="panel-card-footer">
              <span class="provider-line">{{ t.fallback.providers }}</span>
              <div class="provider-chips">
                <span v-for="name in t.fallback.providerList" :key="name" class="panel-tag" data-variant="mono">
                  {{ name }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <FeatureDemos :copy="t.demos" />

      <PlatformShowcase :copy="t.platforms" />

      <section class="site-section">
        <div class="site-shell">
          <header class="panel-group-head">
            <span class="panel-kicker">{{ t.capabilities.kicker }}</span>
            <h2 class="panel-heading">{{ t.capabilities.heading }}</h2>
          </header>

          <div class="panel-card">
            <div class="cap-grid">
              <article v-for="(item, idx) in t.capabilities.items" :key="item.title" class="cap-item">
                <div class="cap-icon-well panel-well" aria-hidden="true">
                  <component :is="capabilityIcons[idx] ?? BookOpen" :size="16" :stroke-width="2" />
                </div>
                <div>
                  <h3>{{ item.title }}</h3>
                  <p>{{ item.detail }}</p>
                </div>
              </article>
            </div>
          </div>
        </div>
      </section>

      <section id="privacy" class="site-section">
        <div class="site-shell">
          <header class="panel-group-head">
            <span class="panel-kicker">{{ t.privacy.kicker }}</span>
            <h2 class="panel-heading">{{ t.privacy.heading }}</h2>
            <p class="panel-lead">{{ t.privacy.lead }}</p>
          </header>

          <div class="panel-card">
            <div>
              <div v-for="row in t.privacy.rows" :key="row.key" class="panel-setting-row">
                <div class="spec-key">{{ row.key }}</div>
                <div class="spec-val">{{ row.value }}</div>
              </div>
            </div>

            <div class="panel-card-footer">
              <div class="section-links">
                <a class="text-link" :href="docHref('privacy')" @click.prevent="openDoc('privacy')">
                  <span>{{ t.privacy.links.policy }}</span>
                  <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                </a>
                <a class="text-link" :href="docHref('security')" @click.prevent="openDoc('security')">
                  <span>{{ t.privacy.links.security }}</span>
                  <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                </a>
                <a class="text-link" :href="docHref('beta')" @click.prevent="openDoc('beta')">
                  <span>{{ t.privacy.links.beta }}</span>
                  <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="install" class="site-section">
        <div class="site-shell">
          <header class="panel-group-head">
            <span class="panel-kicker">{{ t.install.kicker }}</span>
            <h2 class="panel-heading">{{ t.install.heading }}</h2>
            <p class="panel-lead">{{ withVersion(t.install.lead, latestVersion) }}</p>
          </header>

          <div class="install-grid">
            <article class="panel-card install-card" :class="{ 'is-featured': !(BROWSER_STORES.chrome.status === 'live' || BROWSER_STORES.edge.status === 'live') }">
              <div class="install-card-head">
                <h3>{{ t.install.safari.title }}</h3>
                <span class="panel-tag" data-variant="accent">DMG</span>
              </div>
              <p>{{ t.install.safari.summary }}</p>
              <div class="install-card-action">
                <a
                  class="btn-primary"
                  :href="latestDmgUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <StoreBadgeIcon store="safari" :size="17" />
                  <span>{{ t.install.safari.downloadPrefix }} v{{ latestVersion }}</span>
                </a>
                <a class="text-link" :href="docHref('safari-install')" @click.prevent="openDoc('safari-install')">
                  <BookOpen :size="14" :stroke-width="2.2" aria-hidden="true" />
                  <span>{{ t.install.safari.guide }}</span>
                </a>
                <a class="text-link" :href="RELEASES_PAGE" target="_blank" rel="noopener noreferrer">
                  <span>{{ t.install.safari.releasesLink }}</span>
                  <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                </a>
              </div>
              <p class="install-note">{{ t.install.safari.note }}</p>
            </article>

            <article class="panel-card install-card" :class="{ 'is-featured': BROWSER_STORES.chrome.status === 'live' || BROWSER_STORES.edge.status === 'live' }">
              <div class="install-card-head">
                <h3>{{ t.install.chrome.title }}</h3>
                <span v-if="BROWSER_STORES.chrome.status === 'live' || BROWSER_STORES.edge.status === 'live'" class="panel-tag" data-variant="success">Store</span>
                <span v-else class="panel-tag" data-variant="mono">MV3</span>
              </div>
              <p>{{ t.install.chrome.summary }}</p>
              <div class="install-card-action">
                <div class="install-store-actions">
                  <a
                    v-if="BROWSER_STORES.chrome.status === 'live'"
                    class="btn-primary"
                    :href="BROWSER_STORES.chrome.url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <StoreBadgeIcon store="chrome" :size="17" />
                    <span>{{ t.install.chrome.storeCta }}</span>
                    <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                  </a>
                  <div v-else class="store-badge is-pending" role="status">
                    <span class="store-badge-main">
                      <StoreBadgeIcon store="chrome" :size="18" />
                      <span class="store-badge-name">{{ t.install.chrome.storeLabel }}</span>
                    </span>
                    <span class="store-badge-status">
                      <span class="store-badge-dot" aria-hidden="true" />
                      <span>{{ t.install.chrome.storeStatus }}</span>
                    </span>
                  </div>
                  <a
                    v-if="BROWSER_STORES.edge.status === 'live'"
                    class="keycap-btn install-store-btn"
                    :href="BROWSER_STORES.edge.url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <StoreBadgeIcon store="edge" :size="17" />
                    <span>{{ t.install.edge.storeCta }}</span>
                    <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                  </a>
                  <div v-else class="store-badge is-pending" role="status">
                    <span class="store-badge-main">
                      <StoreBadgeIcon store="edge" :size="18" />
                      <span class="store-badge-name">{{ t.install.edge.storeLabel }}</span>
                    </span>
                    <span class="store-badge-status">
                      <span class="store-badge-dot" aria-hidden="true" />
                      <span>{{ t.install.edge.storeStatus }}</span>
                    </span>
                  </div>
                </div>
                <div class="panel-well code-box">
                  <div ref="chromeCodeRef" class="code-scroll"><code>{{ t.install.chrome.command }}</code></div>
                  <button
                    type="button"
                    class="keycap-btn code-copy-btn"
                    @click="copyCommand('chrome', t.install.chrome.command)"
                  >
                    <Check v-if="copiedKey === 'chrome'" :size="13" :stroke-width="2.4" aria-hidden="true" />
                    <Copy v-else :size="13" :stroke-width="2" aria-hidden="true" />
                    <span class="copy-btn-label">
                      <span :class="{ 'is-hidden': copiedKey === 'chrome' }">{{ t.install.copy }}</span>
                      <span :class="{ 'is-hidden': copiedKey !== 'chrome' }">{{ t.install.copied }}</span>
                    </span>
                  </button>
                </div>
              </div>
              <p class="install-note">{{ t.install.chrome.note }}</p>
            </article>

            <article class="panel-card install-card">
              <div class="install-card-head">
                <h3>{{ t.install.firefox.title }}</h3>
                <span v-if="BROWSER_STORES.firefox.status === 'live'" class="panel-tag" data-variant="success">AMO</span>
                <span v-else class="panel-tag" data-variant="mono">XPI</span>
              </div>
              <p>{{ t.install.firefox.summary }}</p>
              <div class="install-card-action">
                <a
                  v-if="BROWSER_STORES.firefox.status === 'live'"
                  class="btn-primary"
                  :href="BROWSER_STORES.firefox.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <StoreBadgeIcon store="firefox" :size="17" />
                  <span>{{ t.install.firefox.storeCta }}</span>
                  <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
                </a>
                <div v-else class="store-badge is-pending" role="status">
                  <span class="store-badge-main">
                    <StoreBadgeIcon store="firefox" :size="18" />
                    <span class="store-badge-name">{{ t.install.firefox.storeLabel }}</span>
                  </span>
                  <span class="store-badge-status">
                    <span class="store-badge-dot" aria-hidden="true" />
                    <span>{{ t.install.firefox.storeStatus }}</span>
                  </span>
                </div>
                <div class="panel-well code-box">
                  <div ref="firefoxCodeRef" class="code-scroll"><code>{{ t.install.firefox.command }}</code></div>
                  <button
                    type="button"
                    class="keycap-btn code-copy-btn"
                    @click="copyCommand('firefox', t.install.firefox.command)"
                  >
                    <Check v-if="copiedKey === 'firefox'" :size="13" :stroke-width="2.4" aria-hidden="true" />
                    <Copy v-else :size="13" :stroke-width="2" aria-hidden="true" />
                    <span class="copy-btn-label">
                      <span :class="{ 'is-hidden': copiedKey === 'firefox' }">{{ t.install.copy }}</span>
                      <span :class="{ 'is-hidden': copiedKey !== 'firefox' }">{{ t.install.copied }}</span>
                    </span>
                  </button>
                </div>
              </div>
              <p class="install-note">{{ t.install.firefox.note }}</p>
            </article>
          </div>
        </div>
      </section>
    </main>

    <footer class="site-footer">
      <div class="site-shell">
        <div class="footer-top">
          <div class="footer-brand">
            <BlBrandMark :size="20" />
            <span>Bilayer</span>
          </div>
          <div class="footer-links">
            <a :href="docHref('license')" @click.prevent="openDoc('license')">{{ t.footer.license }}</a>
            <a :href="docHref('changelog')" @click.prevent="openDoc('changelog')">{{ t.footer.changelog }}</a>
            <a :href="docHref('privacy')" @click.prevent="openDoc('privacy')">{{ t.footer.privacy }}</a>
            <a :href="docHref('security')" @click.prevent="openDoc('security')">{{ t.footer.security }}</a>
            <a :href="docHref('notices')" @click.prevent="openDoc('notices')">{{ t.footer.notices }}</a>
            <span class="footer-links-sep" aria-hidden="true" />
            <a class="footer-ext-link" :href="REPO_URL" target="_blank" rel="noopener noreferrer">
              <span>{{ t.footer.github }}</span>
              <ArrowUpRight :size="12" :stroke-width="2.2" aria-hidden="true" />
            </a>
            <a class="footer-ext-link" :href="DISCUSSIONS_URL" target="_blank" rel="noopener noreferrer">
              <span>{{ t.footer.discussions }}</span>
              <ArrowUpRight :size="12" :stroke-width="2.2" aria-hidden="true" />
            </a>
          </div>
        </div>

        <div class="footer-legal">
          <p>{{ t.footer.affiliation }}</p>
          <p>{{ t.footer.tmdb }}</p>
        </div>
      </div>
    </footer>
    </div>

    <DocReaderModal
      :doc-key="activeDoc"
      :anchor="activeDocAnchor"
      :title="activeDocTitle"
      :locale="locale"
      :copy="t.docModal"
      @close="closeDoc"
      @navigate="openDoc"
    />
  </div>
</template>
