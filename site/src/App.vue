<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  Languages,
  Moon,
  SlidersHorizontal,
  Sun,
} from "@lucide/vue";
import BlBrandMark from "@ui/components/soft/BlBrandMark.vue";
import SubtitleTheater from "./components/SubtitleTheater.vue";
import FeatureDemos from "./components/FeatureDemos.vue";
import PlatformShowcase from "./components/PlatformShowcase.vue";
import DocReaderModal from "./components/DocReaderModal.vue";
import { isDocKey, resolveDocMeta, type DocKey } from "./lib/docs";
import { COPY, type Locale } from "./content/copy";

const REPO_URL = "https://github.com/chinnsenn/bilayer";
const RELEASES_PAGE = "https://github.com/chinnsenn/bilayer/releases";
const LATEST_RELEASE_API = "https://api.github.com/repos/chinnsenn/bilayer/releases/latest";

const locale = ref<Locale>("en");
const theme = ref<"light" | "dark">("light");
const scrolled = ref(false);
const latestVersion = ref("0.4.0");
const latestDmgUrl = ref(RELEASES_PAGE);
const copiedKey = ref<"" | "chrome" | "firefox">("");
const isSafariMac = ref(false);
const activeDoc = ref<DocKey | null>(null);
const activeDocAnchor = ref<string | undefined>(undefined);

const t = computed(() => COPY[locale.value]);
const activeDocTitle = computed(() => {
  const key = activeDoc.value;
  if (!key) return "";
  if (key === "license") return t.value.footer.license;
  if (key === "changelog") return t.value.footer.changelog;
  if (key === "privacy") return t.value.footer.privacy;
  if (key === "security") return t.value.footer.security;
  if (key === "notices") return t.value.footer.notices;
  if (key === "readme") return "README";
  if (key === "readme-zh") return "README（中文）";
  return t.value.privacy.links.beta;
});

function docHref(key: DocKey): string {
  return resolveDocMeta(key, locale.value).githubUrl;
}

function openDoc(key: DocKey, anchor?: string) {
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
const heroMetaItems = computed(() =>
  t.value.hero.meta.split(" · ").map((item) => item.trim()).filter(Boolean),
);
const capabilityIcons = [BookOpen, Languages, SlidersHorizontal, Activity];

function applyTheme(next: "light" | "dark") {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  document.documentElement.dataset.bl2Theme = next;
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

  const ua = navigator.userAgent;
  isSafariMac.value = /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox/.test(ua);

  window.addEventListener("scroll", handleScroll, { passive: true });
  window.addEventListener("hashchange", syncDocFromHash);
  handleScroll();
  syncDocFromHash();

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

onBeforeUnmount(() => {
  window.removeEventListener("scroll", handleScroll);
  window.removeEventListener("hashchange", syncDocFromHash);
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
          <div class="segmented" role="group" aria-label="Language">
            <button type="button" class="segmented-item" :aria-pressed="locale === 'en'" @click="setLocale('en')">EN</button>
            <button type="button" class="segmented-item" :aria-pressed="locale === 'zh'" @click="setLocale('zh')">中文</button>
            <button type="button" class="segmented-item" aria-label="日本語" :aria-pressed="locale === 'ja'" @click="setLocale('ja')">JP</button>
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
        </div>
      </div>
    </header>

    <main id="top">
      <section class="hero">
        <div class="site-shell">
          <h1 class="hero-title">{{ t.hero.title }}</h1>
          <p class="hero-copy">{{ t.hero.copy }}</p>

          <div class="hero-actions">
            <a
              v-if="isSafariMac"
              class="btn-primary"
              :href="latestDmgUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ t.hero.primaryCtaSafari }} (v{{ latestVersion }})
            </a>
            <a v-else class="btn-primary" href="#install">
              {{ t.hero.primaryCtaDefault }}
            </a>

            <a class="keycap-btn keycap-btn-lg" :href="REPO_URL" target="_blank" rel="noopener noreferrer">
              <span>{{ t.hero.secondaryLink }}</span>
              <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
            </a>
          </div>

          <div class="hero-meta-tags">
            <span v-for="meta in heroMetaItems" :key="meta" class="panel-tag" data-variant="mono">
              {{ meta }}
            </span>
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
            <p class="panel-lead">{{ t.install.lead }}</p>
          </header>

          <div class="install-grid">
            <article class="panel-card install-card is-featured">
              <div class="install-card-head">
                <h3>{{ t.install.safari.title }}</h3>
                <span class="panel-tag" data-variant="accent">DMG</span>
              </div>
              <p>{{ t.install.safari.summary }}</p>
              <a
                class="btn-primary"
                :href="latestDmgUrl"
                target="_blank"
                rel="noopener noreferrer"
                style="align-self: flex-start;"
              >
                {{ t.install.safari.downloadPrefix }} v{{ latestVersion }}
              </a>
              <a class="text-link" :href="RELEASES_PAGE" target="_blank" rel="noopener noreferrer">
                <span>{{ t.install.safari.releasesLink }}</span>
                <ArrowUpRight :size="14" :stroke-width="2.2" aria-hidden="true" />
              </a>
              <p class="install-note">{{ t.install.safari.note }}</p>
            </article>

            <article class="panel-card install-card">
              <div class="install-card-head">
                <h3>{{ t.install.chrome.title }}</h3>
                <span class="panel-tag" data-variant="mono">MV3</span>
              </div>
              <p>{{ t.install.chrome.summary }}</p>
              <div class="panel-well code-box">
                <div class="code-scroll"><code>{{ t.install.chrome.command }}</code></div>
                <button
                  type="button"
                  class="keycap-btn code-copy-btn"
                  @click="copyCommand('chrome', t.install.chrome.command)"
                >
                  <Check v-if="copiedKey === 'chrome'" :size="13" :stroke-width="2.4" aria-hidden="true" />
                  <Copy v-else :size="13" :stroke-width="2" aria-hidden="true" />
                  <span>{{ copiedKey === "chrome" ? t.install.copied : t.install.copy }}</span>
                </button>
              </div>
              <p class="install-note">{{ t.install.chrome.note }}</p>
            </article>

            <article class="panel-card install-card">
              <div class="install-card-head">
                <h3>{{ t.install.firefox.title }}</h3>
                <span class="panel-tag" data-variant="mono">XPI</span>
              </div>
              <p>{{ t.install.firefox.summary }}</p>
              <div class="panel-well code-box">
                <div class="code-scroll"><code>{{ t.install.firefox.command }}</code></div>
                <button
                  type="button"
                  class="keycap-btn code-copy-btn"
                  @click="copyCommand('firefox', t.install.firefox.command)"
                >
                  <Check v-if="copiedKey === 'firefox'" :size="13" :stroke-width="2.4" aria-hidden="true" />
                  <Copy v-else :size="13" :stroke-width="2" aria-hidden="true" />
                  <span>{{ copiedKey === "firefox" ? t.install.copied : t.install.copy }}</span>
                </button>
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
            <a :href="REPO_URL" target="_blank" rel="noopener noreferrer">{{ t.footer.github }}</a>
            <a :href="docHref('changelog')" @click.prevent="openDoc('changelog')">{{ t.footer.changelog }}</a>
            <a :href="docHref('privacy')" @click.prevent="openDoc('privacy')">{{ t.footer.privacy }}</a>
            <a :href="docHref('security')" @click.prevent="openDoc('security')">{{ t.footer.security }}</a>
            <a :href="docHref('notices')" @click.prevent="openDoc('notices')">{{ t.footer.notices }}</a>
          </div>
        </div>

        <div class="footer-legal">
          <p>{{ t.footer.affiliation }}</p>
          <p>{{ t.footer.tmdb }}</p>
        </div>
      </div>
    </footer>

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
