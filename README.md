<div align="center">

<img src="extension/icons/icon-128.png" width="76" height="76" alt="Bilayer icon" />

<h1>Bilayer</h1>

<p><strong>Two subtitle lines in the player you already use.</strong></p>

<p>
  Site subtitles first, your own AI service only when a translation is missing.<br />
  Free, MIT-licensed, and telemetry-free. Works on Netflix, YouTube, Bilibili, TED, and Vimeo.
</p>

<p>
  <a href="https://github.com/chinnsenn/bilayer/releases"><img src="https://img.shields.io/badge/version-0.4.0%20beta-c24322?style=flat-square" alt="v0.4.0 Beta" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1e2b3c?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/browsers-Safari%2018%2B%20%C2%B7%20Chrome%20111%2B%20%C2%B7%20Edge%20111%2B%20%C2%B7%20Firefox%20140%2B-334457?style=flat-square" alt="Safari 18+, Chrome 111+, Edge 111+, Firefox 140+" />
  <img src="https://img.shields.io/badge/telemetry-none-16653d?style=flat-square" alt="Zero telemetry" />
</p>

<p>
  <strong>English</strong> · <a href="README_cn.md">简体中文</a>
  &nbsp;|&nbsp;
  <a href="https://bilayer.chinnsenn.com/">Website</a> ·
  <a href="https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj">Chrome Web Store</a> ·
  <a href="https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm">Edge Add-ons</a> ·
  <a href="https://addons.mozilla.org/firefox/addon/bilayer/">Firefox Add-ons</a> ·
  <a href="https://github.com/chinnsenn/bilayer/releases">Releases</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="#known-limits">Known limits</a>
</p>

<br />

<img src="site/public/demos/demo-player-menu.webp" width="100%" alt="Animated demo of Bilayer's player menu swapping subtitle lines, nudging timing offset, and switching tracks" />

<p><sub><em>Recorded directly from Bilayer v0.4.0 production UI using synthetic playback data.</em></sub></p>

</div>

---

Bilayer adds a second subtitle line directly inside the streaming players you already use—no separate player, no new account, and no bundled subscription. It is designed for viewers following foreign-language shows or videos who want native subtitles first and the freedom to bring their own cloud AI service or local Ollama model only when a translation is missing.

Bilayer is currently in beta (0.x). See [Known limits](#known-limits).

## How it works

In **Auto** mode, Bilayer walks down free native tracks before spending a single token:

| Step | Source | Cost | Behavior |
| :---: | :--- | :--- | :--- |
| **01** | **Human captions** | `0 tokens` | Uses the site's matching human-authored subtitle track directly. |
| **02** | **Auto captions** | `0 tokens` | Falls back to the platform's own speech-generated track when available. |
| **03** | **Site translation** | `0 tokens` | Uses native translated tracks provided by the player before calling AI. |
| **04** | **Your AI service** | `Bring your own key` | Translates existing text cues via Chat Completions or Responses API. |

You can also switch explicitly to **Native only** (site subtitles, never calls AI) or **AI** (always translates with your configured service).

- **Built-in presets:** OpenAI, DeepSeek, OpenRouter, Groq, SiliconFlow, local Ollama, and any **Custom** OpenAI-compatible endpoint.
- **13 target languages:** Simplified Chinese, Traditional Chinese, Japanese, Korean, English, Spanish, French, German, Italian, Portuguese (Brazil), Russian, Arabic, and Hindi.
- **Localized interface:** English, Simplified Chinese, Traditional Chinese, Japanese, Korean, Spanish, Portuguese (Brazil), French, and German (last five marked as machine-translated, contributions welcome), with light and dark Frosted Slate themes, designed toward WCAG 2.2 AA (keyboard paths tested; real screen-reader audit pending, see [BETA.md](BETA.md)).

## Real UI in motion

Every clip below is captured directly from Bilayer v0.4.0 production components with synthetic data.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-player-menu.webp" width="100%" alt="Bilayer in-video player menu swapping lines, nudging timing offset, and switching subtitle tracks" />
      <p><strong>Player menu</strong> — Swap upper and lower lines, nudge timing in <code>0.1s</code> steps, and pick tracks per video without leaving playback. Adapts density automatically on narrow viewports.</p>
    </td>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-appearance-drawer.webp" width="100%" alt="Bilayer appearance settings showing changes to both subtitle lines on a paused frame" />
      <p><strong>Appearance panel</strong> — Outside full screen, settings open at the edge of the browser window. Preview changes to each line’s position, size, width, color, and outline on the video.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-glossary.webp" width="100%" alt="Bilayer work glossary showing The Glass Harbor entries, spoiler-safe folding, and AI suggestions" />
      <p><strong>Work glossary</strong> — Align character and cast names from public sources, keep unseen automatic entries folded to avoid spoilers, review subtitle-inferred suggestions, and keep user edits first.</p>
    </td>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-live-translation.webp" width="100%" alt="Bilayer live translation card showing lookahead buffer, cache reuse, and bounded repair" />
      <p><strong>Live translation</strong> — Follow the <code>60s</code> refill threshold and <code>+120s</code> lookahead buffer, distinguish newly translated cues from cache reuse, and see bounded repair fill missing lines.</p>
    </td>
  </tr>
</table>

## Where it works

| Site | Player integration | Scope |
| :--- | :--- | :--- |
| **Netflix** | Second subtitle choices sit inside the native **Audio & Subtitles** panel; hides cleanly when the native panel is open. | Movies & series (episodes share one glossary binding). |
| **YouTube** | Side-by-side in wide players, compact **Bilayer second subtitle** submenu when narrow; `CC` or `c` toggles visibility. | Desktop `/watch` and `/live/{id}` pages (per-video binding). |
| **YouTube embeds** | Share the YouTube switch. Only platform captions are used. No AI requests or access to the surrounding page are needed. | Standard `www.youtube.com/embed/…` players, plus privacy-enhanced `www.youtube-nocookie.com/embed/…` players once you authorize them in **Settings › Subtitles**. |
| **Bilibili** | Quiet Bilayer button in the player bar with verified video and multipart identity; right-click any cue to copy or add terms. | Regular BV/av videos (per-video binding). |
| **TED** | Click Bilayer in place of TED’s captions button to choose tracks or turn captions off. TED captions stay visible until Bilayer is ready. Disabling Bilayer restores TED’s button and captions. | Talk pages at `www.ted.com/talks/{slug}`, with separate permission. |
| **Vimeo** | Open `vimeo.com/{numeric-id}` or `player.vimeo.com/video/{numeric-id}` directly for optional AI translation. In an embed, choose the player’s own text tracks or turn captions off. | Grant access to Vimeo (`vimeo.com`, `www.vimeo.com`, `player.vimeo.com`). Embeds do not need access to the surrounding page. |

**Supported browsers:** Safari 18 or later on macOS Ventura 13.3 or later, Chrome 111 or later, Microsoft Edge 111 or later, and Firefox 140 or later.

**Not supported:** live streams, Bilibili anime episodes, mobile, private or incognito windows, and videos without readable text subtitles. Bilayer does not transcribe audio or read subtitles burned into the picture.

## Install

### Safari (Mac)

The DMG requires macOS Ventura 13.3 or later and Safari 18 or later. This test build is ad-hoc signed and **not notarized**. See `Start Here.txt` inside the DMG or the [Safari installation guide](docs/safari-install.md).

1. Open the DMG from [Bilayer releases](https://github.com/chinnsenn/bilayer/releases), drag `Bilayer.app` into **Applications**, then **eject the disk image**.
2. Launch **Applications › Bilayer** once. If macOS blocks a copy you have verified and trust, follow [Apple’s Open Anyway instructions](https://support.apple.com/en-us/102445#openanyway).
3. In **Safari › Settings › Advanced**, turn on **Show features for web developers**. In **Developer**, select **Allow unsigned extensions**. [Safari resets this setting every time you quit.](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)
4. In **Settings › Extensions**, turn on Bilayer, allow access to the sites you use, and reload the video page.

If you are moving from a build with a different Safari app identity, enable the extension again and re-enter your AI service credentials.

### Chrome & Edge

Install Bilayer directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj) or [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm) on Chrome/Edge 111 or later (and other Chromium-based browsers). For local builds of either browser, see [Build from source](#build-from-source).

### Firefox

Install Bilayer directly from [Firefox Add-ons (AMO)](https://addons.mozilla.org/firefox/addon/bilayer/) on Firefox 140 or later. To try an unsigned local build as a temporary add-on instead, see [Build from source](#build-from-source).

## Get started

1. **Welcome.** Choose the **Interface language**, then set **My language** for second subtitles and the default AI translation target. On the next screen, choose which sites to use. For TED or Vimeo, click **Authorize and enable** in the corresponding row, then reload the video. You can connect an AI service now or later.
2. **Watch.** Open a video on a supported site and turn on subtitles as usual. Choose the second subtitle in the player's Bilayer options.
3. **Toolbar.** Click the Bilayer icon to turn Bilayer on or off, turn it off for this site, see the current page's status, or open Settings.
4. **Settings.** Open **Settings › Subtitles** to manage individual sites. TED and Vimeo are off by default. Turning either off keeps its permission until you revoke access. To use privacy-enhanced YouTube embeds, click **Authorize** in the row below YouTube, then reload the page. Importing settings never grants browser permissions.

On YouTube, the **CC** button or the **c** key shows or hides Bilayer's subtitles for the current video. **Subtitles › Japanese ruby** pairs a local IPADIC candidate lexicon with your AI service to place context-aware furigana over kanji stems only. Right-click any subtitle line to copy the first line, the second line, or both.

## Set up AI translation

AI is optional. Without it, Bilayer still shows the site's own subtitles in your language whenever they exist.

1. Open **Settings › AI translation** and add a service.
2. Pick a preset (**OpenAI**, **DeepSeek**, **OpenRouter**, **Groq**, **SiliconFlow**, or **Ollama** on your own computer) or choose **Custom** for any OpenAI Chat Completions or Responses API endpoint.
3. Enter an API key if your service requires one, choose a model, run the connection test, and save.

Bilayer has no paid plan or backend server of its own. Your AI service may charge you for usage, and Settings links to a public model price comparison. Custom request headers and model parameters live under **Advanced**; see the [developer guide](docs/development.md#feature-reference) for details.

## Keep work names consistent

The toggle lives in AI translation defaults. **Manage glossaries** opens the work library; the full editor is shared by Settings and the playback drawer.

1. Enable **Settings › AI translation › Per-work proper-noun glossary** and grant access to the sources you choose. Saved terms are retained when the feature is off. If permission is removed while enabled, automatic lookup pauses while saved terms continue to apply.
2. The player's glossary row shows the bound work, term count, or candidates awaiting confirmation. Its quick view displays up to five recently matched terms; **Edit**, **Add term**, and **Open complete glossary** open the drawer. Narrowest panels open the drawer directly.
3. Search for a work and press **Select** on the matching title, year, and description. You can also bind a QID or create a local glossary. YouTube, Bilibili, and TED bindings belong to one video. Netflix episodes share a series binding, and standalone movies have their own.
4. The full editor supports language pairs, search, type/source filters, readings, comma-separated aliases, and automatic-value restoration. Unseen automatic names stay folded to avoid spoilers; your own terms stay visible. Deleted terms can be restored via an eight-second **Undo** notice that pauses while hovered or focused.
5. Right-click a subtitle and choose **Add to glossary…** to prefill the source term. Editing pauses a playing video; finishing restores playback only if you have not taken control yourself. Changing video or unloading never resumes the old video.

User edits always take priority. They affect new translations only and do not trigger paid retranslation of subtitles already delivered or cached. English/romanized names help align cast and characters across sources. In the complete glossary, you can accept or reject names inferred from subtitles; acceptance saves a work-level user term, while rejection leaves existing terms unchanged.

## Appearance

![Appearance settings with a subtitle preview](docs/screenshots/appearance.png)

*The Appearance page previews both subtitle positions independently across all supported sites.*

Open **Settings › Appearance**, or hover a subtitle line and click the pencil icon directly over the video. Drag to move, use corners for text size, and drag sides for maximum width. Changes apply across all supported sites when you release the mouse; **Done** or `Escape` exits editing. Keyboard nudges and undoable resets are also supported.

## Privacy

The Bilayer browser extension has no backend server, no account system, and no telemetry. Optional network features start turned off.

| Area | Default | What leaves your browser |
| :--- | :--- | :--- |
| **API keys & headers** | Stored in `browser.storage.local` (unencrypted), background-only | Sent only to your configured AI service; never exposed to content scripts or video pages. |
| **Translation cache** | Local IndexedDB (unencrypted, 256 MiB LRU; switchable to session memory) | Entries stay local and are addressed by work + cue text hash; no retention-day expiry, clearable per video or all anytime. |
| **Glossary & plot context** | Off by default, optional host permissions required | Public metadata sources receive work IDs, titles, and language codes—never subtitles or AI keys. |
| **Diagnostics** | Raw recording off by default | Default export contains only whitelisted redacted metadata; raw export requires confirmation. |
| **Private windows** | Unsupported, fail closed | Shows one notice; performs no storage reads, upstream requests, or cache writes. |

Full privacy disclosures:

- When you grant access to TED and enable it, Bilayer retrieves playlists and subtitle segments from `hls.ted.com`, plus the talk’s public page from `www.ted.com` when you open it from another page on the site. These requests carry no credentials and reject redirects.
- YouTube and Vimeo embeds work without permission to read the surrounding page. Bilayer never sends captions from Vimeo or YouTube embeds, including privacy-enhanced YouTube embeds, to AI services.
- Bilayer sends selected subtitle text and the neighboring cues you configure to your AI service. With the glossary enabled, translation requests also include terms matched in the current subtitle block and its context. The background sends the saved API key and any configured custom headers to that service. API keys are stored locally **without encryption**. Bilayer has no telemetry or account backend of its own.
- The per-work glossary is **off by default**. After you enable it and grant optional host permission, Bilayer sends work or entity identifiers, titles or search terms, and source and target language codes to the enabled sources at `www.wikidata.org`, `query.wikidata.org`, `api.tvmaze.com`, and `graphql.anilist.co`. It does not send those sites subtitle text, API keys, or account information.
- **TMDB is optional:** you supply your own credential and separately grant access to `api.themoviedb.org`; without both it is skipped. Only TMDB requests use that credential. It stays in the extension background's local storage without encryption, out of content scripts, video pages, settings backups, and diagnostic exports. TMDB receives work metadata, not subtitles or AI-service credentials.
- **Subtitle inference is off by default.** Opting in sends necessary source cues and bridge names in additional requests to your configured AI service and may incur input- and output-token charges. Evidence types, counts, confidence, and media/cue positions stay local; candidate caches, background logs, and diagnostics do not retain evidence subtitle fragments. This does not change the subtitle-cache and opt-in raw-recording policies below.
- **Plot context is a separate default-off option.** A work overview or previous-episode summary from Netflix page metadata, TMDB, or TVmaze, up to 600 characters, is sent only to your configured AI service and may add input-token charges. Later episodes are not used, and missing summaries do not block translation. Plot text is not shown as story content in the glossary or diagnostics.
- Translation requests, connection tests, and Japanese readings may incur fees. Missing target-language names may trigger a separate name-translation request to the same AI service, also potentially at a cost. Local services can incur fees if they forward requests to the cloud. Use your provider's bill for actual charges.
- **Translations** are saved locally in IndexedDB (**without encryption**) by default so rewatching doesn't retranslate. Entries are addressed by work and cue content (text hash + occurrence index) with capacity-only LRU eviction (default 256 MiB; `0` = unlimited). You can turn this off when connecting your first service, switch to session memory anytime, or clear one video or all cached translations.
- **Glossary data** is stored locally, independently of translation-cache retention. Empty automatic query results are cached for 24 hours; manual searches are uncached. Automatic data is cached for 30 days, then refreshed on use when the feature is enabled, not on a background schedule. Refreshes preserve user edits and saved model names. Disabling the feature does not erase terms. Glossary edits affect new translations only and leave delivered and cached subtitles intact.
- **Translation status** stores request summaries locally for up to seven days. Full request and response recording is off by default and starts only if you enable it under **Advanced diagnostics**. Raw records are stored without encryption and can contain subtitles, API keys, and custom headers. Use **Export a redacted troubleshooting report** to share diagnostics. Full exports require confirmation and are for local troubleshooting.
- **AI translation** shows seven days of local activity counts by provider and model, including tokens reported by the service when available. These are usage statistics, not a bill.
- **About** lets you back up settings including AI service addresses, models, and parameters, while excluding API keys, custom request-header values, and TMDB credentials. Backups include the glossary toggle and source selection, not work bindings or glossary entries. Importing a backup does not overwrite existing services or grant host permissions; services that previously used an API key are marked **API key needed** until you fill it in and save.
- **Project website:** Separate from the extension (which has zero telemetry), the landing page at https://bilayer.chinnsenn.com/ loads the VibeFriends script for basic website visit statistics; the extension itself never connects to it.

See [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), [docs/architecture.md](docs/architecture.md), and the [developer guide](docs/development.md#privacy-and-storage-details) for storage details, trust boundaries, and private vulnerability reporting.

## Known limits

Bilayer is a beta. Real-site testing so far covers Safari most closely. Chrome has been checked by hand, and Firefox has mostly been tested with synthetic pages. The current list of fixed issues and items not yet verified on real sites is in [BETA.md](BETA.md), and test results are in the [live-site acceptance record](docs/live-site-acceptance.md) (Chinese) and the [browser status table](docs/development.md#browser-status-and-test-coverage).

## Build from source

You'll need:

- Node.js 22.x (22.12 or later), 24.x, or 26 or later
- `zip`, for the Chrome, Edge, and Firefox packages
- A Mac with full Xcode, for the Safari app

```sh
git clone https://github.com/chinnsenn/bilayer.git
cd bilayer
npm ci
```

### Chrome

```sh
npm run package:chrome
```

Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select `build/chrome-extension/`.

### Edge

```sh
npm run package:edge
```

Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `build/edge-extension/`.

### Firefox

```sh
npm run package:firefox
```

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/Bilayer-<version>-build.<YYYYMMDD.HHmm>-firefox.xpi`. Firefox removes a temporary add-on when it closes.

### Safari

```sh
npm run package:safari
```

This builds an ad-hoc-signed DMG in `dist/` without mounting or installing it. Open the DMG, drag Bilayer to Applications, then follow the [Safari install steps](#safari-mac).

### Landing page (optional)

```sh
npm run site:dev    # local dev server at http://127.0.0.1:5175/
npm run site:build  # production bundle in site/dist/
```

Before opening a pull request, run `npm run typecheck && npm run check && npm test`. The [developer guide](docs/development.md) has the full command list, UI preview checks, Safari signing, and validation details.

## Help and contributing

- **Questions and bug reports:** [open an issue](https://github.com/chinnsenn/bilayer/issues) with your browser and Bilayer versions and reproduction steps. Read [Known limits](#known-limits) first, and attach only a redacted troubleshooting report when sharing diagnostics.
- **Discussions & Q&A:** [GitHub Discussions](https://github.com/chinnsenn/bilayer/discussions) for usage tips, provider presets, and feature ideas.
- **Security problems:** report them privately as described in [SECURITY.md](SECURITY.md).
- **Development docs:** [developer guide](docs/development.md), [architecture guide](docs/architecture.md), [CONTRIBUTING.md](CONTRIBUTING.md), [distribution guide](docs/distribution.md), and [CHANGELOG.md](CHANGELOG.md).
- Project spaces follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License and credits

The project is [MIT-licensed](LICENSE). See [NOTICE](NOTICE) and [third-party licenses](docs/third-party-licenses.md) for attribution details.

Optional glossary sources include [TVmaze](https://www.tvmaze.com/) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), including adapted cast names), [AniList](https://anilist.co/) under its API terms, and [Wikidata](https://www.wikidata.org/) under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Optional [TMDB](https://www.themoviedb.org/) use requires its logo and the notice: “This product uses the TMDB API but is not endorsed or certified by TMDB.” TMDB is used within its non-commercial terms; commercial use requires authorization. Settings and About identify the sources used, and each source's terms apply. License notices for bundled components, including the IPADIC-derived dictionary, ship with the extension. See **About › Third-party notices** or [the bundled notices](extension/src/settings/third-party-notices.html).

Subtitle-preserving translation constraints draw on Immersive Translate. The diagnostics JSON viewer credits “fx” as an interaction reference. These are design references, not copied code.
