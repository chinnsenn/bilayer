# Localization Guide

This guide explains how Bilayer manages interface languages, the fixed product glossary, placeholder and plural rules, and how to add or update a translation.

## Architecture Overview

| Path | Role |
| --- | --- |
| `extension/locales/index.json` | Single source of truth for registered UI locales (`id`, `bcp47`, `autonym`, `dir`, `strict`, optional `machineTranslated` and `manifestLocales`). |
| `extension/locales/en.json` | Primary English source bundle. All other locales are validated against this file. |
| `extension/locales/<id>.json` | Full runtime bundle loaded by extension pages (`settings.html`, `onboarding.html`, `popup.html`). |
| `extension/locales/content/<id>.json` | Generated subset containing only keys used by the content script, player overlay, and quick menu. Never placed in `web_accessible_resources`; non-English subsets are loaded on demand via the background message `BILAYER_GET_CONTENT_LOCALE`. |
| `extension/_locales/<id>/messages.json` | Generated WebExtension manifest bundle containing exactly three keys: `extName`, `extDescription`, `extActionTitle`. |
| `extension/locales/source-hashes.json` | Records an 8-character SHA-256 hash of each English source string per non-English locale so CI and packaging detect stale translations. |
| `extension/src/localeRegistry.ts` | Runtime helper exposing `LOCALE_ENTRIES`, `isRegisteredLocale`, `localeBcp47`, `localeDir`, `resolveLocale`, and `resolveNativeCopyLocale`. |

### Fallback & Loading Rules

- Extension pages and the content script inject English fallback strings (`englishFallback` / `contentEnglishFallback`). If a key is missing in the active locale or a bundle fails to load, `i18next` falls back per-key to English with zero extra network fetches.
- Failed bundle fetches are evicted from the in-memory cache so subsequent switches or retries can recover.
- Unknown `uiLanguage` values encountered during settings backup import gracefully fall back to `"auto"` rather than rejecting the entire backup.
- The default AI translation style prompt is Chinese when the UI language starts with `zh`, and English for all other languages.

## Fixed Product Glossary

Keep these terms consistent across every surface (settings, popup, player menu, onboarding, diagnostics):

| English term | Simplified Chinese | Usage notes |
| --- | --- | --- |
| First subtitle | 第一字幕 | The platform/source subtitle track selected in the native player. |
| Second subtitle | 第二字幕 | The additional line Bilayer manages (`Auto`, `Native only`, `AI translation`, specific track, or `Off`). |
| My language | 我的语言 | The user's primary understanding language used as the default target for second subtitles. |
| Native | 原生 | Existing subtitle tracks provided directly by the video platform. |
| AI translation | AI 翻译 | Machine translation generated via the user's configured OpenAI-compatible service. |
| Translation only | 只显示译文 | Mode that hides the first subtitle line and keeps only the translated line. |
| Ruby / Furigana | 注音 | Reading annotations shown above Japanese kanji. |
| Glossary | 术语表 | Proper-noun and character-name translation dictionary scoped to a work. |
| Provider / Service | 服务商 / 服务 | User-configured LLM endpoint (BYOK). |
| Diagnostics | 诊断 | Request/response inspection records stored locally. |
| Drawer | 抽屉 | In-player side panel hosting settings without leaving the video. |

### Do Not Translate

Keep these proper nouns and technical identifiers verbatim:

`Bilayer`, `Netflix`, `YouTube`, `Bilibili`, `TMDB`, `Wikidata`, `AniList`, `TVmaze`, `OpenAI`, `DeepSeek`, `Ollama`, `API`, `JSON`, `SRT`, `HTTP`, `CSP`, `URL`, `ID`.

## Placeholders & Plurals

- **Parameters**: Only `{{p1}}`, `{{p2}}`, and `{{p3}}` are permitted. Every translation must preserve the exact same parameter set as `en.json`. Never use `$1` or custom `{{name}}` placeholders.
- **Plurals**: English defines plural pairs using `_one` and `_other`. Every other locale must provide exactly the CLDR plural categories returned by `Intl.PluralRules(bcp47).resolvedOptions().pluralCategories`:
  - `zh_CN`, `zh_TW`, `ja`, `ko`: `_other` only.
  - `en`, `de`, `it`: `_one`, `_other`.
  - `es`, `pt_BR`, `fr`: `_one`, `_many`, `_other`.
  - `ru`: `_one`, `_few`, `_many`, `_other`.
  - `ar`: `_zero`, `_one`, `_two`, `_few`, `_many`, `_other`.
- **Single-pass interpolation**: Parameter values are never re-expanded, so `{{p2}}` inside user input renders literally.

## Tone & Space Budgets

- Use concise, direct, action-oriented language. Avoid exclamation marks and filler.
- Keep labels tight on narrow surfaces:
  - Toolbar **Popup**: ~300 px wide (short titles, single-line controls preferred).
  - Player **Quick Menu** (`Panel.vue`): ~316 px wide (primary actions and compact badges).
  - **Buttons & Tabs**: aim for 1–3 short words so German/French/Portuguese strings do not truncate.
  - **Native player menu entries**: match the host site's calm, understated tone.

## Adding or Updating a Language

1. **Register the locale** in `extension/locales/index.json`:
   ```json
   {
     "id": "ja",
     "bcp47": "ja",
     "autonym": "日本語",
     "dir": "ltr",
     "strict": false
   }
   ```
   Set `"machineTranslated": true` if the draft is AI-assisted so the settings selector displays a clear indicator.
2. **Create `extension/locales/<id>.json`** translated from `extension/locales/en.json`, keeping placeholders intact and matching CLDR plural keys for `bcp47`.
3. **Update source hashes and generate derived files**:
   ```bash
   npm run locales:sync-hashes
   ```
   This updates `extension/locales/source-hashes.json`, `extension/_locales/<id>/messages.json`, and `extension/locales/content/<id>.json`.
4. **Verify**:
   ```bash
   npm run locales:check
   ```
   - `en` and `zh_CN` (`"strict": true`) always fail CI and packaging on any missing or stale key.
   - Non-strict languages allow gaps during routine PR CI (`BILAYER_ALLOW_LOCALE_GAPS=1`), while local packaging and release workflows always fail closed on missing or stale keys.
   - The three manifest keys (`extName`, `extDescription`, `extActionTitle`) are always mandatory for every registered locale.
5. **Preview layout overflow** using the dev preview harness:
   ```bash
   npm run ui:preview
   ```
   Open `/surfaces.html?surface=settings&language=pseudo` (pseudo-locale expands English by ~40% to catch truncation) or `?language=<id>`.
6. **Build & test**:
   ```bash
   npm run typecheck && npm run build:chrome && npm run build:firefox && npm run build:safari && npm run check && npm test
   ```
