# Bilayer developer guide

English · [简体中文](development_cn.md)

This guide holds the technical details that used to live in the README: building and loading unpacked packages, service advanced options, the detailed feature reference, browser validation scope, data and diagnostics internals, and development commands. The [README](../README.md) is the user-facing introduction; [CONTRIBUTING.md](../CONTRIBUTING.md) has the contribution rules, versioning and release process.

## Build and load from source

### Chrome (unpacked)

For regular installation, use the [Chrome Web Store listing](https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj) or the [Microsoft Edge Add-ons listing](https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm). For local development, clone the repository and follow [Contributing → Setup](../CONTRIBUTING.md#setup). With a supported Node.js version listed below, run:

```sh
npm run package:chrome
```

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `build/chrome-extension/`. Grant the requested site permissions.

### Edge

```sh
npm run package:edge
```

Open `edge://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `build/edge-extension/`.

### Firefox (temporary add-on)

For regular installation, use the [Firefox Add-ons (AMO) listing](https://addons.mozilla.org/firefox/addon/bilayer/). For local development, clone the repository and follow [Contributing → Setup](../CONTRIBUTING.md#setup). Run the following command to build an unsigned package.

```sh
npm run package:firefox
```

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/Bilayer-<version>-build.<YYYYMMDD.HHmm>-firefox.xpi`. Firefox removes this temporary installation when it closes. Restore revoked site access in `about:addons → Bilayer → Permissions`.

## Feature reference

1. All browsers share a two-step welcome page. **Interface language** changes the UI immediately. **My language** sets the second subtitle language and default AI target. On step two, grant access to Netflix, YouTube and Bilibili separately or together. Authorize and enable TED and Vimeo individually. Site permissions and AI setup can wait until later.
2. Click the toolbar icon for four rows: Bilayer on/off, this site on/off, the current page status with an available action, and **Settings**. Missing site access offers **Allow**. Privacy-enhanced YouTube embeds (`www.youtube-nocookie.com`) are authorized in **Settings › Subtitles**, in the row below YouTube, and follow the YouTube switch.
3. The five settings groups are **Subtitles**, **Appearance**, **AI translation**, **Translation status** and **About**. Appearance edits each line independently. AI translation includes source preferences, prompts, context and services. About has settings backup and restore (`schemaVersion: 2`), which include secret-free AI service configurations (endpoint, model, parameters) while excluding API keys, custom request-header values, and TMDB keys.
4. The player's Bilayer menu changes **this playback**: subtitle tracks, target language, AI source, translation only, visibility, line order and timing offset. **More** offers retranslation, clearing this video's cache, settings and diagnostics when advanced diagnostics is enabled. The next video returns to stored defaults. Netflix places the second subtitle in its native Audio & Subtitles panel, with **More…** opening the quick menu.
5. On YouTube, CC / c shows or hides Bilayer subtitles for the current video while preserving the native track, shared defaults and translation cache; Phase 5 native gear-menu injection is implemented in code (live-site verification tracked in Issue #7) and falls back cleanly when native gear DOM is unavailable. Bilibili's visibility switch stays in the Bilayer menu, with its native subtitle menu under Bilibili's control.
6. For Vimeo, grant access to Vimeo (`vimeo.com`, `www.vimeo.com`, `player.vimeo.com`) and reload the video. Both `https://vimeo.com/{numeric-id}` watch pages and standalone/embedded players at `https://player.vimeo.com/video/{numeric-id}` need readable text tracks. Standalone playback supports optional AI translation. Embeds use only platform tracks and need no permission for the surrounding page.

A service dialog's **Advanced** section holds custom request headers and `temperature`, `top_p`, `max_tokens`; blank values are omitted. Normalized parameters join the cache identity: changing a value uses a separate translation cache, and changing it back can reuse the earlier one while retained. Headers do not affect cache identity. Safari rejects custom `User-Agent`; Chrome uses a precise DNR rule and Firefox uses fetch. OpenAI reasoning/GPT-5 models (`o1`, `o3`, `o4`, `gpt-5`, including `openai/`-prefixed names) automatically map `max_tokens` to `max_completion_tokens`.

## Browser status and test coverage

| Browser | Current validation scope and limits |
| --- | --- |
| Safari | Safari 26 real-site checks (build `d618fdc`, 2026-10-23) cover the YouTube popup ready state, panel geometry, two subtitle rows without overlap, and the recovery card after subtitles are turned off externally; Netflix subtitle avoidance and the single button while its native menu is open; the Bilibili `/ja/` language-prefix path with 4 tracks and subtitles read; and all five settings groups. Unverified: the Safari diagnostics save handoff from the extension to the app (the host half was exercised with a signed staging build), the Netflix AI second subtitle (no sample whose source and target languages differ), node removal on old pages after an extension update (synthetic tests only), and Safari 18 / Ventura. |
| Chrome | Chrome 155 checks use an isolated profile, synthetic video pages, and a local mock provider. They cover extension pages, page bridges, language loading, and background requests. The maintainer then installed build `f51c5e1` (2026-10-23) in their everyday Chrome and reported normal real-site behavior; that check is manual and has no per-site record. A Computer Use run on build `086fc8a` (2026-10-23) then confirmed that YouTube and Bilibili subtitles recover after leaving the video page and returning, and that the Bilibili sign-in notice shows once for about 5 seconds; the maintainer confirmed the no-subtitles notice by hand. Automated real-site runs are blocked by site bot checks (YouTube player error, Bilibili sign-in). |
| Firefox | Firefox 158 checks use an isolated profile and cover the generated event-page package, language loading, background requests, and explicit recycle / wake behavior. The manifest minimum remains Firefox 140; natural long-idle recovery and real-site regression remain unverified. |

Private and incognito windows are unsupported: the background rejects every message there and the player shows a one-time notice instead of reading the separate incognito storage snapshot.

The Safari row records this round's real-site results; the Chrome row adds the maintainer's manual check; the Firefox row still records earlier synthetic checks.
Phase-four items not listed above remain **pending browser acceptance**: the two-screen welcome, player prompts and coach,
YouTube CC / c takeover, custom-header transport, and Bilibili read diagnostics; Firefox real-site regression is
still pending. The latest live-site results are in [the live-site acceptance record](live-site-acceptance.md).

## Privacy and storage details

Translation and annotation send selected subtitle text and configured neighboring cues to the provider you choose. The background sends the saved key and any configured custom headers with provider requests. Extension storage holds API keys without encryption. Content scripts and video sites cannot access the saved keys. Report security issues privately as described in [SECURITY.md](../SECURITY.md).

The per-work glossary is off by default. After optional host permission is granted, enabling it allows work or entity identifiers, titles or search terms, and source and target language codes to be sent to the enabled sources at `www.wikidata.org`, `query.wikidata.org`, `api.tvmaze.com` and `graphql.anilist.co`, not subtitle text, API keys or account information. Wikidata uses CC0 1.0, [TVmaze](https://www.tvmaze.com/) uses CC BY-SA 4.0 and [AniList](https://anilist.co/) applies its API terms. AI requests include only terms matched in the current block and its context. Missing target-language names can trigger a separate request to the same provider and incur fees, including when a local service forwards requests to the cloud.

English/romanized names and cast/character relationships are retained with their source and entity identifiers to help align entities and translate missing names. Names without a known language are not treated as source- or target-language names.

Subtitle inference is separately off by default. Opting in sends necessary source cues and bridge names in an additional request to the configured AI provider and may incur input- and output-token charges. Evidence provenance, types, counts, confidence and media/cue positions stay local; candidate caches, background logs and diagnostics do not retain the evidence subtitle fragments. This does not change the separately documented subtitle-cache and raw-recording policies. The complete glossary supports accepting or rejecting candidates: acceptance saves a work-level user term; rejection leaves existing terms unchanged.

TMDB requires the user's own credential and separate optional host permission for `api.themoviedb.org`, and is skipped without both. No project credential is bundled. Only TMDB requests use the credential; it stays in background-owned local storage without encryption and is excluded from content scripts, video pages, settings backups and diagnostic exports. TMDB receives work metadata, not subtitles or AI-service credentials. Source notices in Settings and About include TVmaze's CC BY-SA 4.0 attribution and link, Wikidata's CC0 notice and AniList. TMDB requires its logo and “This product uses the TMDB API but is not endorsed or certified by TMDB.” TMDB is used under its non-commercial terms; commercial use requires authorization, and the other sources' terms apply.

Plot context has a separate default-off opt-in. A work overview or previous-episode summary from Netflix page metadata, TMDB or TVmaze, limited to 600 characters, is sent only to the configured AI provider and may add input-token charges. Later episodes are not used; missing summaries do not block translation. Plot text is not displayed as story content in the glossary or diagnostics.

Work bindings, automatic glossary data, user edits and model names are stored locally, independently of translation-cache retention. Automatic data is cached for 30 days and refreshed on use while enabled, not on a background schedule. Refreshes preserve user and model entries, and disabling the feature does not erase them. Edits affect new translations only and do not invalidate delivered or cached cues. Settings backups contain the glossary toggle and source selection, not bindings, entries or TMDB credentials. Importing settings does not grant host permissions.

**Translation status** stores local request summaries with status, timing and counts. Full request and response recording is off by default. It starts only after Bilayer reads a saved opt-in, or you turn on **Record full requests and responses** under **Advanced diagnostics**. Raw records are stored without encryption and can contain subtitle text, API keys, custom header values, and request and response bodies.

Diagnostics retain at most 1,000 requests, including pending ones, for seven days from request start. Clearing diagnostics preserves caches and settings. Clearing caches preserves diagnostics. Database version 7 upgrades versions 5 and 6 in place, preserving existing records. Databases older than version 5 are recreated, clearing old diagnostics, translation and annotation caches, and derived metadata. Settings, providers, credentials and the recording preference remain in extension storage.

**Export a redacted troubleshooting report** creates a `shareable` snapshot of allowlisted metadata with anonymous `batchKey` values. It excludes credentials, custom headers, subtitle text, full URLs, `mediaId` and search queries. A separate full `raw` export in **Advanced diagnostics** requires recording to be enabled and asks for confirmation. Keep raw exports for local troubleshooting.

After expiry cleanup, one database transaction freezes the export snapshot. Later requests, completions and clears do not change the snapshot. Transfer failures, missing payloads, a background restart or a 60-second idle timeout cancel the export. Use the export button to retry. Chrome for Testing 150 and Firefox 158 exercised Blob downloads and interrupted-background exports with synthetic data. In a Safari web app, Bilayer passes the `bilayer-diagnostics-*.json` file to its app's save panel. If the panel cannot open, use **Copy JSON**. The host half was exercised with a signed staging build. The extension-to-host handoff still needs a check in Safari.

**AI translation** shows locally stored activity by provider and model for today and the previous six calendar days. It counts requests, translated cues, cache hits and tokens reported by the provider when available. Use the provider's bill for costs. Clearing AI activity leaves the translation cache and diagnostic history intact.

## Development and project files

Requirements: Node.js 22.x (22.12 or later), 24.x, or 26 or later. `npm ci` installs the root lockfile and runs `wxt prepare`, so tests can run immediately. `npm run typecheck` checks TypeScript and Vue. Full Xcode is required for the Safari app; browser packaging requires system `zip`. One WXT project builds runtime TypeScript and the Vue 3 + Tailwind 4 settings, onboarding, popup and player-menu source. The [information architecture](ia.md) records implementation stages and pending acceptance.

UI translations live in `extension/locales/{en,zh_CN}.json`; both files must hold the same key set with the same parameter names, and every key must have a consumer. All extension contexts share the `uiLanguage` preference and load only the selected language from the package. WXT generates the three manifest messages automatically; `npm run locales:generate` and `npm run locales:check` can also run independently.

```sh
npm ci
npm run typecheck
npm run build:chrome
npm run build:firefox
npm run build:safari
npm run check
npm test                 # runtime + ui + preview Vitest projects
npm run benchmark:models -- --offline --output /tmp/bilayer-benchmark
npm run package:chrome
npm run package:edge
npm run package:firefox
npm run safari:project
npm run package:safari      # build a local ad-hoc DMG without installing it
npm run package:safari:local      # local development DMG, certificate required, not notarized
npm run package:safari:temporary  # temporary Safari extension ZIP
```

The offline model benchmark writes JSON and Markdown reports from synthetic fixtures without contacting a provider. Reports include provider-reported token usage; estimated cost is shown only when valid per-million prices are supplied for a live candidate. See [the benchmark guide](../CONTRIBUTING.md#model-benchmark) for live-run limits and blind review.

Production pages, the welcome page and the toolbar popup share one soft theme entry (`ui/src/styles/app-soft.css`); the player's closed ShadowRoot and in-player prompts use `ui/src/styles/player-soft.css`. Neither entry scans the development preview directory, so preview-only classes stay out of the packages. The development-only component gallery uses an independent Vite entry at `http://127.0.0.1:5174`. The toolbar changes language, theme, real iframe viewport and sample state without writing extension storage. Reproduce a narrow error sample with `/?language=zh_CN&theme=dark&width=390&state=error`; `fonts=fallback` explicitly tests system fonts.

```sh
npm run ui:browsers          # install the locked Chromium, Firefox and WebKit revisions
npm run ui:preview           # local gallery; stop it before automated checks
npm run ui:preview:typecheck
npm run ui:preview:build     # development output: /tmp/bilayer-p3-preview-build
npm run ui:verify            # components, accessibility and visual behavior, all three engines
```

`ui:verify` starts its own server and writes reports, axe details, screenshots and failure traces to `/tmp/bilayer-p3-checks/<worktree-directory-name>/`. It covers English/Chinese, light/dark, 320/390/680/1280px and disabled/error/long content, plus dialog and video boundaries. Axe `incomplete` results require review; closed ShadowRoot keyboard checks and the equivalent open-root audit do not replace VoiceOver with Safari. Native color-picker cancellation, actual browser zoom and the three video sites also need manual checks.

The previous zero-pixel comparison against the retired settings pages and player fixture was removed together with those surfaces; `ui:verify` is now the only browser check. CI runs the Chromium `UI Verify` suite automatically on `ubuntu-24.04` (`.github/workflows/ui-verify.yml`); run `npm run ui:verify` locally after `npm run ui:browsers` for Firefox and WebKit coverage. See [the check map](../dev/ui-preview/checks/) for paths and manual verification limits, and [the distribution checklist](distribution.md) for Chrome Web Store, Firefox AMO, and Safari notarization readiness. WXT source, output and archive guards reject development preview files.

For a staging app, sign with `bash scripts/sign-app.sh <path/to/Bilayer.app> --no-register`, then audit it with `node scripts/audit-safari-app.mjs <app> .output/safari-mv3`. This path does not install the app or enable the extension. `npm run install:safari` is the explicit maintainer-only path. Before replacing the installed app, it queries registrations and attempts to remove pluginkit and LaunchServices registrations for the build copy and other copies of the same extension ID. Removal failures retain diagnostics and log warnings so an already unregistered copy does not abort installation. It then copies to `/Applications/Bilayer.app`, signs and registers the installed host and appex, and opens the host. The final check prints paths across all versions and copies, and still exits with an error if registration is missing, cannot be parsed, or includes any path other than the installed appex. See [the installation sequence](../CONTRIBUTING.md#safari-staging-verification) for details.

The official icon artwork is maintained at `extension/icons/icon-source.png`; the checked-in PNG sizes are used directly. There is no icon-generation command. `package.json` is the version source for all generated manifests. Safari bundle identifier `com.chinnsenn.bilayer` anchors app settings and site permissions and must not change. See [CONTRIBUTING.md](../CONTRIBUTING.md) before submitting a change.
