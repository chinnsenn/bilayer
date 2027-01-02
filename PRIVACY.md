# Privacy Policy

*中文读者可参阅 [README_cn.md — 隐私](README_cn.md#隐私)。*

*Last updated: 2026-12-28*

Bilayer is a browser extension for showing a second subtitle line on Netflix, YouTube desktop and embedded players, regular Bilibili videos (`BV`/`av`), TED talks, and standalone or embedded Vimeo players. It has **no first-party backend server, no user account system, no analytics, and no telemetry**. All network requests and local storage described below occur directly between your browser and the services you choose to configure or authorize.

## 1. Data Sent Externally

Bilayer sends data off your device only when required by features you use or explicitly enable:

### AI translation and Japanese readings (optional)
- **Trigger:** When you configure an AI service and use AI translation, **Auto** fallback (when no matching site subtitle exists), connection tests, or Japanese ruby readings.
- **Data sent:** Selected subtitle cues, the neighboring context cues you configure, any glossary terms matched in the current subtitle block and its context (if the glossary is enabled), and missing target-language names when name translation runs. The extension background also sends your saved API key and any custom headers you configured to that service.
- **Destination:** Only the provider endpoint you configured and granted host permission for.
- **Billing note:** Translation requests, connection tests, Japanese readings, and separate name-translation requests may incur charges from your AI provider (including local services that forward requests to the cloud).

### Per-work proper-noun glossary (off by default)
- **Trigger:** Only after you enable **Per-work proper-noun glossary** in **Settings › AI translation** and grant optional host permissions.
- **Data sent:** Work or entity identifiers, titles or search terms, and source/target language codes.
- **Destination:** Only enabled sources you authorized: `www.wikidata.org`, `query.wikidata.org`, `api.tvmaze.com`, and `graphql.anilist.co`.
- **Not sent:** Subtitle text, AI service API keys, video-site cookies, or account information. As with any direct HTTPS request, the selected service receives your IP address.

### Optional TMDB metadata (off by default)
- **Trigger:** Only after you supply your own TMDB API credential and separately grant optional host permission for `api.themoviedb.org`. No project credential is bundled.
- **Data sent:** Work metadata queries and your TMDB credential.
- **Not sent:** Subtitle text or AI service credentials. The TMDB credential is used solely for TMDB requests and is excluded from content scripts, video pages, settings backups, and diagnostic exports.

### Subtitle-based term inference (off by default)
- **Trigger:** Only when explicitly opted in.
- **Data sent:** Necessary source cues and bridge names sent in additional requests to your configured AI service (may incur additional input/output token charges).
- **Local handling:** Evidence types, counts, confidence levels, and media/cue positions stay local. Candidate caches, background logs, and diagnostics do not retain evidence subtitle fragments.

### Plot context (off by default)
- **Trigger:** Separate default-off opt-in.
- **Data sent:** A work overview or previous-episode summary (up to 600 characters) obtained from Netflix page metadata, TMDB, or TVmaze. Later episodes are never used.
- **Destination:** Only your configured AI service (may add input-token charges). Plot text is not displayed as story content in the glossary or diagnostics.

### Release update check
- The **About** page and the project landing page (`site/`) query the public GitHub Releases API (`https://api.github.com/repos/chinnsenn/bilayer/releases/latest`) with `credentials: "omit"` to check whether a newer release is available and link the latest Safari DMG.

### Project landing page (`bilayer.chinnsenn.com`)
- Separate from the browser extension (which contains no analytics or telemetry), the public project website at `https://bilayer.chinnsenn.com/` loads the VibeFriends page-view script (`https://vibefriends.com/telemetry/v1.js`) for basic aggregate website visit statistics. The extension itself never loads or communicates with `vibefriends.com`.

### Video-site subtitle access
- Bilayer reads subtitle tracks and cues exposed by supported players. Bilibili pagelist and subtitle-CDN requests omit credentials and reject redirects. Bilayer does not read or save video-site cookies, account fields, or session request headers.
- On YouTube, desktop watch pages support optional AI translation. Standard (`www.youtube.com/embed/…`) and privacy-enhanced (`www.youtube-nocookie.com/embed/…`) embeds use platform captions only. Privacy-enhanced embeds stay untouched until you authorize that host in **Settings › Subtitles**. Bilayer does not send embedded captions to an AI service or request access to the surrounding website for this feature.
- TED is off by default. Once you grant access and enable TED, Bilayer reads talk metadata on `www.ted.com/talks/…` and requests public playlists and subtitle segments from `hls.ted.com` without credentials. When you open a talk from another page on the site, it also requests that talk’s public page from `www.ted.com` without credentials. These requests reject redirects.
- On Vimeo, Bilayer reads text tracks from `https://vimeo.com/{numeric-id}` and `https://player.vimeo.com/video/{numeric-id}` after you grant access and enable Vimeo. Standalone watch pages and players support optional AI translation. An embedded player uses only its own text tracks. Bilayer does not send captions from an embed to AI services or request access to the surrounding page.
- Bilayer requires readable text subtitles. It does not record or transcribe audio.

## 2. Local Storage and Encryption

All persistent data stays in your browser profile:

- **API keys, custom headers, and TMDB credential:** Stored in `browser.storage.local` **without encryption**. Only the extension background context reads them for outbound requests; content scripts and video pages cannot access them.
- **Translation cache:** Defaults to **local storage** (can be turned off during first-time service setup or switched to session mode anytime). Source subtitles, accepted translations, annotations, and non-secret provider metadata are stored in IndexedDB **without encryption** and keyed by work + content (text hash and occurrence index), evicted by capacity LRU only (default 256 MiB; `0` means unlimited). You can clear one video or all cached translations at any time.
- **Glossary data:** Work bindings, automatic names, user edits, saved model names, and local seen-term records are stored in IndexedDB **without encryption**, independently of translation-cache retention. Automatic data refreshes on use after 30 days when enabled (not on a background schedule). Empty automatic searches are cached for 24 hours; manual searches bypass that cache. Disabling the feature does not erase saved terms.
- **Diagnostic summaries:** Local IndexedDB stores up to 1,000 request summaries (status, timing, counts, provider/model identifiers, and playback identifiers) for up to seven days. Subtitle text, credentials, and original header values are omitted when raw recording is off.
- **Raw diagnostic recording (off by default):** Starts only after you explicitly enable **Record full requests and responses** under **Advanced diagnostics**. When enabled, full payloads are stored locally **without encryption** and **may contain subtitle text, API keys, `Authorization` values, and custom request headers**. Turning recording off does not delete existing records; clear them manually in **Translation status**.
- **Daily activity counters:** Local IndexedDB stores seven calendar days of aggregate counts by provider and model (requests, translated cues, cache hits, and provider-reported token counts). They contain no subtitle text or credentials and are not a billing ledger.

## 3. Exports and Backups

- **Redacted diagnostics export (default):** **Export a redacted troubleshooting report** produces `bilayer-diagnostics-shareable-*.json` using an allowlisted summary (status, stage, error codes, timing, counts, endpoint origin, and anonymous per-export batch keys). It excludes API keys, custom headers, full URLs, request/response bodies, subtitle text, `mediaId`, and search terms.
- **Raw diagnostics export (opt-in):** `bilayer-diagnostics-raw-*.json` requires raw recording to be enabled, a separate action, and confirmation. It is strictly for local troubleshooting and must never be shared publicly.
- **Settings backup:** Backups exported from **About** include non-secret AI service metadata (ID, name, preset, endpoint URL, protocol, stream mode, model, and model parameters) along with boolean flags indicating whether an API key or custom headers were redacted. They strictly exclude API keys, custom request-header values, TMDB credentials, work bindings, and glossary entries. They include the glossary toggle and source selection, and importing a backup does not overwrite existing services or grant host permissions.

## 4. Private / Incognito Windows

Private and incognito windows are **unsupported** and fail closed: Bilayer rejects every message before dispatching, displays a single notice, and does not read storage, send upstream requests, or write cache or diagnostics.

## 5. Browser Permissions and Disclosures

- Built-in playback permissions cover Netflix, YouTube (including standard embedded players), and Bilibili.
- Bilayer requests separate access to TED (`https://www.ted.com/*`) and Vimeo (`https://vimeo.com/*`, `https://www.vimeo.com/*`, `https://player.vimeo.com/*`) when you enable each site. Turning a site off keeps its permission. You can revoke it separately in Settings. Restoring site preferences from a backup cannot grant browser permissions.
- Privacy-enhanced YouTube embeds need separate access to `https://www.youtube-nocookie.com/*`. They follow the YouTube switch. You can revoke this access in your browser settings.
- Optional host permissions (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`) let Bilayer request access to the specific hosts you choose for TED, Vimeo, privacy-enhanced YouTube embeds, AI endpoints, and glossary metadata sources.
- Chrome uses `declarativeNetRequestWithHostAccess` solely to apply a custom `User-Agent` header when configured for a provider.
- Safari uses `nativeMessaging` solely to hand exported diagnostics files to the companion app's save panel.
- Firefox declares `data_collection_permissions.required` as `authenticationInfo` (for provider credentials) and `websiteContent` (for selected subtitles and embedded work metadata).

## 6. Your Controls and Data Deletion

You can disable Bilayer globally or per site, revoke optional host permissions in your browser settings, clear translation caches, diagnostic history, daily activity counters, or individual works' glossary data inside Settings, or remove all local data by uninstalling the extension or clearing browser extension data.

## 7. Security and Contact

- Report security vulnerabilities privately following [SECURITY.md](SECURITY.md) (GitHub private vulnerability reporting or `cs@bilayer.chinnsenn.com`; do not open a public issue).
- For privacy questions, data-handling inquiries, or store-review correspondence, email `cs@bilayer.chinnsenn.com` or open an issue at https://github.com/chinnsenn/bilayer/issues.
