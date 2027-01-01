# Security Policy

## Report a vulnerability

Do not report security problems in a public issue. Use GitHub's private vulnerability reporting (**Security → Report a vulnerability**) or email `cs@bilayer.chinnsenn.com` if that feature is unavailable.

Include what you did, what happened, and what you expected. A proof of concept helps. This is a small project maintained in spare time; response may take a few days.

## Scope and platform evidence

Bilayer reads subtitle tracks exposed by supported video players. When you use AI translation, it sends selected subtitle text and configured neighboring cues to the translation provider configured by the user. With the work glossary enabled, requests also include terms matched in the current subtitle block and its context. Missing target-language names can trigger a separate name-translation request to the same provider and may incur charges. The Firefox event-page manifest is generated from the shared source. The source manifest serves Safari and Chrome.

- **YouTube desktop `/watch`:** the Safari implementation uses the current player identity and native cue responses. A logged-in Safari sample, TED `arj7oStGLkU`, loaded manual English (315 cues), English ASR (171), ASR-to-Chinese (320), and ASR-to-Japanese (262). The new dynamic bridge and logged-in subtitle delivery have not been verified in Chrome or Firefox.
- **Ordinary Bilibili BV/av videos:** the background verifies the URL's video and page against the fixed pagelist endpoint. A same-tab observer reads the site's native WBI response; it does not issue player requests or read WBI signatures. The background checks route and player identity, then reads cue bodies only by exact track key from the latest snapshot and an allowlisted HTTPS subtitle host. Observed AI production paths must contain the verified `aid+cid` followed by 32 hexadecimal characters. Logged-in Safari sample `BV1qZHi6REB7` loaded 847 Chinese and 852 AI-Chinese cues. Logged-in delivery has not been verified in Chrome or Firefox.
- **Firefox runtime:** Firefox 157 testing verified event-page idle unload, message wake-up, and stored-state recovery. The package declares desktop Firefox 140 as its minimum; version 140 has not been tested. The native permission-consent dialog has not been tested.

These are sample-specific observations, not guarantees for every title or browser version. Synthetic tests do not count as site acceptance.

## Vimeo player access

Vimeo requires separate permission for `https://vimeo.com/*`, `https://www.vimeo.com/*`, and `https://player.vimeo.com/*`. Bilayer uses readable text tracks on `https://vimeo.com/{numeric-id}` and `https://player.vimeo.com/video/{numeric-id}`. Standalone watch pages and players can use the configured translation provider. Embedded players keep track selection and caption visibility local to the frame. They use platform captions only, without AI requests or permission to read the surrounding page.

## Credentials and stored data

API keys are stored in `browser.storage.local`, which is **not encrypted**. The full settings page lets users edit provider configuration. The extension background reads the saved key for provider requests. Content scripts and video sites do not receive it. Keys are sent only to the configured and authorized provider host. They are not included in page-state responses or cache metadata. Opt-in raw diagnostic recording can retain them in captured credentials and request headers.

The extension does not read or save video-site cookies, account fields, or request headers. Opt-in raw diagnostics can store provider request and response data, including `Authorization`, original custom header values and subtitle text. Bilibili pagelist and subtitle-CDN requests omit credentials and reject redirects. Player messages are treated as candidates. The background rechecks the current tab route and media identity before publishing a track or accepting its exact track key.

Diagnostic summaries are stored in local IndexedDB even when raw recording is off. With raw recording off, they include request status, timing, counts, provider/model information and playback identifiers, but omit subtitle text, credentials and original request-header values. Raw request and response recording is **off by default** and starts only when the saved preference is explicitly `true`. It remains off before a successful preference read. Users can enable it in **Settings › Translation status › Advanced diagnostics**. Raw payloads can contain subtitle text, API keys, `Authorization` and original custom header values, stored **without encryption**. Diagnostic history retains at most 1,000 requests, including pending requests, for seven days from request start. Turning raw recording off does not delete existing records. Users can clear them in Translation status.

Only the extension settings page can query or export diagnostic records. The default **Export a redacted troubleshooting report** action produces a shareable whitelist summary (`bilayer-diagnostics-shareable-*.json`) with status, stage, error codes, timing, counts, endpoint origin and anonymous per-export batch keys. It excludes API keys, headers, full URLs, request and response bodies, subtitle text and media IDs. Raw exports (`bilayer-diagnostics-raw-*.json`) require raw recording to be enabled, a separate action and confirmation. They are intended only for local troubleshooting. **Never share raw exports publicly.** Clearing records does not change the recording preference. Browser quotas apply.

The per-cue translation cache defaults to extension background memory, not page memory. Closing a playback tab does not clear it, but a background worker or event-page restart does. Subsequent playback can therefore send new translation requests. Optional device-local caching stores source subtitles, accepted translations, annotations and non-secret provider provenance in IndexedDB. Retention defaults to 30 days since last use and capacity to 256 MiB. Each limit can be disabled in **Settings › AI translation**. These records are **not encrypted** and may contain subtitle text. Cache and diagnostic history are separate. Browser data removal can delete either store.

The work glossary is **off by default** and requires optional host permission. When enabled, requests to the enabled sources at `www.wikidata.org`, `query.wikidata.org`, `api.tvmaze.com` and `graphql.anilist.co` contain work or entity identifiers, titles or search terms, and source and target language codes, not subtitles, API keys or account information. These requests omit video-site credentials. The selected services see the connection IP address. The background checks the setting and host permission for each request and verifies playback messages against the sender's current media identity.

### Glossary sources and optional AI context

English/romanized names and cast/character relationships help align entities across sources and supply clues for name translation. Names without a known language are not treated as source- or target-language names.

Subtitle inference is **off by default**. Opting in sends the necessary source cues and bridge names in an additional request to the configured AI service, which may charge for input and output tokens. Local evidence records contain provenance, evidence types, counts, confidence and media/cue positions, not copies of the evidence subtitle fragments. Candidate caches, background logs and diagnostics do not retain those fragments. This does not change the separately documented subtitle-cache or opt-in raw-recording policies. The complete glossary supports accepting or rejecting candidates: acceptance saves a work-level user term; rejection leaves existing terms unchanged.

TMDB requires the user's own credential and separate optional permission for `api.themoviedb.org`; no project credential is bundled. Without both, TMDB is skipped. The credential is used only for TMDB requests, not requests to other public sources or the AI service. It stays in background-owned local storage without encryption and is excluded from content scripts, video pages, settings backups and diagnostic exports. TMDB receives work metadata, not subtitle fragments or AI-service credentials. As with other remote sources, it sees the connection IP.

Plot context has a separate **off-by-default** opt-in. When enabled, a work overview or previous-episode summary from Netflix page metadata, TMDB or TVmaze, limited to 600 characters, is sent to the configured AI service. Later episodes are not used. This can add input-token charges; unavailable summaries do not prevent translation. Plot text is not displayed as story content in the glossary or diagnostics.

Source notices identify Wikidata (CC0), TVmaze (CC BY-SA 4.0, with a source link) and AniList. TMDB use requires its logo and the notice “This product uses the TMDB API but is not endorsed or certified by TMDB.” TMDB is used under its non-commercial terms; commercial use requires authorization. AniList and TVmaze remain subject to their own terms.

Work bindings, automatic names, user edits, deletions and saved model names are stored locally in IndexedDB without encryption. Automatic data is cached for 30 days and refreshed on use when enabled and authorized, not on a background schedule. Refreshes preserve user edits and saved model names. Glossary storage is independent of translation-cache retention and is not cleared by disabling the feature. Removing extension or browser data can erase it. Settings backups include the glossary toggle and source selection, not glossary data, and importing them does not grant host permissions. Edits affect new translations and do not trigger paid retranslation of old cached subtitles.

The extension also stores local daily activity aggregates in IndexedDB for today and the previous six calendar days. They are grouped by provider and model and contain request counts, translated-cue counts, cache hits and provider-reported token counts, not subtitle text or credentials. **Settings › AI translation** displays and clears these counters separately from caches and diagnostic history. They are not a billing ledger. The extension stores no manual model prices. Installing or updating removes the earlier `bilayer-usage-ledger` database and saved per-model prices.

Firefox declares `authenticationInfo` for provider credentials and `websiteContent` for selected subtitles and embedded work metadata. Chrome, Firefox and Safari send titles and work IDs directly to authorized glossary sources. These requests can reveal the selected work and the connection IP to those services. Automatic searches with no results are cached locally for 24 hours. Manual searches bypass that cache.

## What to report

- A way to send credentials, subtitle text, or browsing data to an unintended destination.
- A way for a page to read stored credentials or private extension state.
- A bypass of the host permission for a configured provider.
- A subtitle payload that escapes sanitization into the page.

## Out of scope

- Unencrypted browser storage. This is documented and controlled by the browser.
- Subtitle text exposed by a supported player and sent to the provider the user configured.
- Problems requiring an already-compromised browser profile or an extension with equivalent permissions.

## Supported versions

Only the latest release is supported. Reproduce the issue on the current `main` branch before reporting.
