# Changelog

Version numbering restarts at 0.1.0. The new Safari app identity requires enabling the extension again and re-entering provider credentials.

## 0.5.0 (2027-01-02)

### Added

- Add optional TED subtitles and a focused YouTube embed player with native tracks. Privacy-enhanced embeds (`www.youtube-nocookie.com`) work after you authorize them in Settings › Subtitles. Upgrading from 0.4.0 adds no required site access.
- Add optional Vimeo native and embedded player dual subtitles.
- Add full 9-language localization (`en`, `zh_CN`, `zh_TW`, `ja`, `ko`, `es`, `pt_BR`, `fr`, `de`) across the extension, Safari host, and landing page, with on-demand playback-page locale subsets and CLDR plural checks.
- Add a unified background provider health state with cross-tab gating for auth, quota, configuration, and rate-limit failures, live status badges in AI settings, top-level navigation attention sync, and one-click Retry in the video failure pill, player quick menu, and Translation status card.
- Add a quick “Change model” deep-link from failure pills, the player quick menu, and Translation status diagnostics directly to the active service’s model picker.
- Redesign the Safari native installation guide with all 9 supported languages, visual step schematics, a streamlined 3-step ad-hoc setup flow, and a dedicated temporary-extension fallback screen.
- Publish live Chrome Web Store, Microsoft Edge Add-ons, and Firefox Add-ons listings on the landing page alongside automated release packaging and store submission workflows.

### Changed

- Choose a model explicitly for new services. Search the returned list or type an ID. Saved models stay selected.
- Allow omitting the API key for any AI service; requests omit the `Authorization` header when the key is blank.
- Send preceding source lines during concurrent translation and use the default style shown in AI settings. On-device subtitles cached with the previous default may be translated again once, which can incur provider charges.
- Replace the static-only onboarding batch button with one-click “Allow all sites” covering both built-in and optional video sites.
- Show a lone first subtitle at the lower line’s position when the second subtitle is off or has no track. A position you set yourself is kept.
- Unify the player control-bar button click across all sites (including YouTube with its native menu mounted) to open the compact quick menu, and match its icon size to native SVG painted-ink dimensions.
- Expand AI failure logs with extracted provider error codes/types, root-cause guidance banners, direct recovery actions, and inline expandable raw excerpts.
- Switch Japanese lexicon shards to plain JSON and single-manifest Chromium/Edge packaging to satisfy store submission requirements.
- Unify site manifest, optional site access, and ASS/HLS subtitle parsers into shared modules.

### Fixed

- Prevent Netflix native subtitles from flashing briefly between consecutive Bilayer cues during playback.
- Fix silent “View reason” clicks on in-video failure pills by resolving batch-level diagnostic records when no single cue is attached.
- Resume playback translation immediately after switching AI services, replacing credentials, or clicking Retry, and keep HTTP 400 errors from optional glossary/annotation requests from blocking main subtitle translation.
- Preserve token usage accounting when glossary completion receives an HTTP error response containing usage fields.
- Wrap the first-run language chip cleanly instead of overflowing on narrow players.
- Centralize URL credential checks and enforce zero-telemetry guards across the extension.

## 0.4.0 (2026-12-22)

### Added

- Follow AI translation as it happens in Translation status. The current video shows a two-minute buffer and the latest subtitle line. In full settings, Expand live view shows request stages, first-line timing, and recent bilingual subtitles. Pause display lets you read the snapshot while translation continues.
- Add the optional per-work proper-noun glossary across Wikidata, TVmaze, AniList, and optional user-keyed TMDB, with language-pair isolation, spoiler-safe folding of unseen automatic names, improved block matching (short names and Latin plurals), per-cue `glossaryHits` cache provenance, opt-in subtitle term inference, and opt-in plot context.
- Add standalone `PRIVACY.md`, `NOTICE`, `docs/architecture.md`, bilingual `BETA.md` / `BETA_cn.md` and `docs/third-party-licenses.md` / `docs/third-party-licenses_cn.md`, and the TMDB logo attribution guard in `scripts/notice-html.mjs` and `scripts/check.mjs`.
- Add the trilingual (EN / 中文 / JP) Frosted Slate landing page (`site/`) with an interactive dual-subtitle stage, four real-UI animated demos, an in-page document reader modal, and the GitHub Pages workflow (`.github/workflows/pages.yml`).

### Changed

- Consolidate GitHub Releases and About-page update checks into `chinnsenn/bilayer` using the workflow's built-in `GITHUB_TOKEN`.
- Align WCAG 2.2 AA wording across `README.md`, `README_cn.md`, and `BETA.md`, and enforce against nested `ui/node_modules/` directories in `scripts/check-architecture.mjs`.

## 0.3.0 (2026-12-15)

### Added

- See Bilayer’s second subtitle options beside YouTube’s original subtitle list when the player is wide enough. Narrow players and videos alongside the settings drawer use the existing submenu.
- Open the complete five-group settings panel as a right-side drawer on supported playback pages, with an independent scroll area, close control and Escape dismissal. Keep the existing standalone settings window available from other pages.
- Add “Check translation status” to the subtitle context menu. It opens the Translation status group directly on the exact translation block or Japanese annotation attempt for the clicked cue; stable non-secret batch/cue refs are used, failed annotation dispatches remain locatable, translation diagnostics become resolvable as pending at the first accepted line and complete in place, and cache hits or cleared records say no request record is available instead of guessing.
- Share the same playback status title across the Translation status page, player prompts and popup; narrow prompts use short copy. Add “View reason” to needs-action prompts and route it through the existing authorized diagnostic drawer. The failure prompt’s direct native-track action moves to the player subtitle menu; native track selection remains available there. The popup status row opens Translation status.
- Adjust subtitle appearance directly on the video through the pencil shown when hovering a real subtitle line: drag the line to move it, corner handles to resize text and side handles to change maximum width, with live unit-labelled readouts and one save on release. The settings preview shares measured subtitle geometry and offers numeric inputs with Enter/blur commits, invalid-value rollback and double-click reset. Pause only a video that was playing when editing began; playing manually exits editing, and Done or Escape resumes only the edit-owned pause when the user has not intervened. Failed saves restore persisted values and show an error.
- List the complete license texts of every bundled asset on the About page's third-party notices: Bilayer itself (MIT), semver, the Vue runtime, reka-ui, VueUse, ohash, i18next, i18next-vue, @lucide/vue, the WXT runtime helpers with @wxt-dev/browser, both OFL fonts, and the IPADIC dictionary notice, instead of only the dictionary data and semver.
- Open the subtitle context menu from the keyboard: the focused subtitle line is the overlay's single tab stop, arrow keys move between the visible lines, and Enter, Space, Shift+F10 or the Menu key open the same copy-first / copy-second / copy-both and “Check translation status” actions as right-clicking. Focus returns to the line when the menu closes.
- Adjust subtitle appearance from the keyboard while editing on the video: arrow keys nudge the selected line, text size and maximum width, Shift takes larger steps, and the live readout and the single save on commit behave exactly like dragging.

### Changed

- Compare public model prices from AI settings or the first playback billing notice. Settings distinguish no selected service, local endpoints that can forward requests, and providers that may charge for usage.
- Use ice-white primary controls, warm coral links and rose danger feedback in the dark theme. Show translation diagnostics in inset lists and keep the settings guide aligned with its target as you scroll.
- Make pointer switches interruptible and animate panel entry and exit consistently. Keyboard actions stay immediate, and reduced-motion preferences remove spatial transitions.
- Replace the diagnostics summary strip and global advanced-diagnostics toggle with recent issues grouped by cause, collapsed request history, local data controls and a separate feedback/export section. Keep raw request and response payloads behind a per-record disclosure.
- Accept connection-test output that separates the cue id from the translation with a space or colon, matching the normalization used for real translation lines, so a model that never emits a literal tab can still be saved.

- Build Japanese reading-candidate requests and decode responses using the service's selected Chat Completions or Responses API. Split annotation batches by the actual serialized UTF-8 request size, including instructions, subtitle context, model parameters and the API-specific wrapper, while keeping reading selection restricted to the existing candidates.
- Use My language for Auto, Native subtitles and AI translation, removing the independent Native language setting while preserving your saved language and service credentials.
- Prefer matching human captions, platform-generated captions and platform translations before AI in Auto; Native uses only those platform captions and leaves the second line empty when none match.
- Offer AI translation as a shared second-subtitle default that keeps using AI even when matching platform subtitles are available.
- Keep explicit per-video subtitle choices when defaults change, and keep a missing pinned track selected instead of silently switching sources.
- Export diagnostics as a safe-to-share summary by default, named `bilayer-diagnostics-shareable-*.json`: only whitelisted metadata with anonymized batch keys is included, never credentials, request headers, payload bodies, full URLs, media ids, or search terms. The raw export that still contains API keys and subtitle text moves behind a secondary button with an explicit confirmation dialog and is named `bilayer-diagnostics-raw-*.json`.
- Slide the selected keycap between segmented options instead of swapping its background in place, so switching Second subtitle mode or subtitle order follows the direction of the choice.
- Keep the service-test hint visible after a failed test and desaturate disabled buttons, so Save no longer looks available while a passing test is still required.

### Fixed

- Scroll the YouTube subtitle menu just enough to reveal the Bilayer entry when it would otherwise be clipped.
- Size Netflix’s injected second-subtitle column from the remaining space inside the player, so a short native subtitle list no longer clips Bilayer options.
- Accept the `shareable-` and `raw-` diagnostics filename prefixes in the Safari native save handoff again, so exporting opens the save panel with the real name instead of rejecting the handoff and falling back to a file named Unknown.

- Keep Safari diagnostics export out of the playback page when the native save handoff fails: the fallback now downloads an octet-stream Blob with the original filename held for 60 seconds instead of navigating to a JSON blob or saving as Unknown.
- Wait up to 20 seconds for the first accepted subtitle line, with keepalives extending it only to the existing 30-second hard cap, so providers with an 11–15 second first token can finish a block instead of failing at 10 seconds.

- Let missing-subtitle prompts open the existing player menu directly on Second subtitle, without changing your selections; offer AI translation separately for the current target language.
- Keep the model list chevron inside the model field instead of rendering an unlabeled triangle below it.
- Show a collapsed error log after a failed service test, model fetch, or a recorded request failure in Data & diagnostics: error code, HTTP status, request count, content type, SSE event sequence or JSON fields, a provider message, the model output when it was rejected for not following the line format, and a matching hint, with the raw excerpt in a nested disclosure that keeps line breaks and both the beginning and end (with the total length and a truncation note); request headers and credentials are never included.
- Show the dark Twin Aperture icon itself in the macOS Dock instead of a white rounded plate: after conversion, the Safari project rewrites every App Icon rendition from the official source artwork into the standard 824² macOS icon grid with transparent margins.
- Keep matching trailing kana outside Japanese ruby annotations: render 試し with ため over 試 and leave し unannotated, including existing cached readings.
- Restore Japanese readings after they wait for translation to finish, and refresh them when you change service settings or clear the subtitle cache.
- Keep subtitle text visible and let translation and later cues proceed when a Japanese reading request stops responding.
- Serialize translation service changes in the background so simultaneous saves from Settings and Welcome retain both services and edits. Keep an existing current service selected when adding an alternative; select the new service only when the current selection is empty or missing.
- Preserve Netflix's second-subtitle rows during unchanged-state geometry notifications so a mouse press can reach its release and select an exact native second track without changing the first selection.
- Restore Bilayer-drawn subtitles when Netflix closes but retains its native subtitle panel. Only a visibly open panel temporarily conceals the custom overlay; native drawing remains hidden throughout an effective takeover and both native timelines retain their positional appearance settings.
- Restore Netflix subtitles on resumed playback when the current subtitle selection becomes available after the track list.
- Keep interactive subtitle prompts visible through unchanged-track refreshes, and stop showing outdated AI/native-subtitle warnings after matching native subtitles or the chosen source becomes available.
- Give an explicit Simplified / Traditional Chinese script precedence over a regional language tag, without silently changing the script preference.
- Preserve Safari app and extension identities, versions and the macOS 13.3 minimum when newer Xcode converters generate JSONC `project.xcproj` files instead of `project.pbxproj`.
- Keep a valid translation repair request alive when the first round finishes without usable lines: the background now reports repair preparation and dispatch as non-terminal heartbeats instead of letting the 45-second silence watchdog cancel it.
- Show the translation already stored in the cache when a late retry conflicts with it, instead of leaving that subtitle line empty.
- Stop the player from resuming playback and closing appearance editing when the first-cue wait finishes during an edit; keep the edit-owned pause and resume it only when you finish without intervening.
- Leave appearance editing when the same video element loads a new episode, without resuming that episode's playback.
- Resume the player after the current video stops waiting for its first AI subtitle for the current episode (disabling the site or extension, switching away from AI, or revoking access), while still not resuming a previous video on episode change or unload.
- Plan the first translation block from the real paused playhead rather than the start of the video.
- Keep Japanese readings on AI subtitle lines that target Japanese through the separate AI target language, and prepare overlapping cues that are still on screen.
- Keep the toolbar popup connected for Bilibili `av` links by validating the canonical video identity instead of the `av` prefix.
- Show a retry when the menu cannot open the AI settings drawer for connecting a service, instead of reporting success.
- Clear the previous permission error once a model discovery retry succeeds.
- Keep rapid site-toggle changes in Settings from re-enabling a site you just turned off, and keep a failed save from overwriting a newer change made in another window.
- Keep the newest diagnostic selection when drawer authorization and cue lookup overlap.
- Run the browser UI check for changes under `extension/src/content`, and make the native-menu preview apply or explicitly reject every player action instead of reporting empty success.
- Bind toolbar settings navigation to the exact video tab and playback context displayed by the popup instead of selecting the background's current window again. Reject stale targets without opening an unrelated drawer or standalone window; retain the popup's failure/retry state until the intended content script acknowledges success.
- Normalize common translation-response wrappers, including Markdown fences, whole-response JSON, alternate line separators, paired quotes and BOMs, before validating individual subtitle lines. When a completed response leaves repairable gaps, send at most one repair request containing only missing cues and the accepted translations as context; keep accepted lines cached and report any remaining gaps as partial rather than retranslating the whole block.
- Prevent multiple AI translations from appearing on a single subtitle cue when the service joins its rows. Previously cached translations refresh on demand during playback.
- Treat streaming keepalive comments as connection activity, not subtitle text: they can extend the initial wait without passing the 30-second first-line deadline or prolonging idle waits after a line is accepted. Use a 45-second playback-page silence watchdog for an interrupted background worker, leaving accepted translations intact instead of keeping the block pending indefinitely.
- Transfer Safari diagnostic exports through begin/append/commit native-message chunks into the App Group shared container, preserving Unicode boundaries and checking the final byte count before atomically completing the handoff. Launch the host directly so its save panel picks up completed files on startup or activation. Distinguish unavailable native messaging, shared-container access failures, host failures, size limits and timeouts, and fall back to downloading the same JSON; the extension reports only that the export was handed to the save panel, not that it was saved.
- Keep the Safari diagnostic handoff available after local installation by signing the host and extension for the same App Group, refreshing the installed copies' registrations and restarting an already-running host after replacement, without changing the bundle identities.
- Keep the rest of a Japanese reading batch when one line's selection is invalid, so one rejected line no longer leaves every other line without reading aids.
- Retry transient Japanese reading failures once after a 30-second cooldown, while authentication, quota, configuration and permission failures stay stopped for the rest of the session.
- Keep session-mode per-cue translations in background memory instead of writing them to disk, enforce last-used retention and the capacity default in local mode, and resolve the cache policy once for both reads and writes.
- Re-check the complete service snapshot, including credentials and custom header values, immediately before dispatching a queued request, so a rotated configuration never sends the old snapshot.
- Decline private and incognito windows as a whole: show a single notice, and never read storage, dispatch requests, or write cache or diagnostics there.
- Bind each per-cue translation cache identity to a SHA-256 digest of the ordered source subtitle timeline, so edited text, inserted cues, or regrouped platform captions no longer reuse earlier translations, while restoring the exact original timeline still hits the cache.

## 0.1.0 (2026-11-01)

### Added

- Show the UTC build timestamp and short Git SHA in the About version and diagnostic JSON exports on Chrome, Firefox, and Safari, using SemVer build metadata while keeping release versions and artifact names unchanged.
- Redesigned settings with five shared groups (subtitles, appearance, AI, data, about); every value is the default for all three sites, and the player only changes the current playback.
- Native subtitles as a second-subtitle default in Settings, with a language selector; prefer human subtitles, then platform-generated subtitles, and use Auto with a notice when unavailable.
- Two-screen welcome page: site access where the browser requires it, then my language and an optional AI service. Chrome skips the access screen.
- Toolbar popup with four rows: Bilayer on/off, this site on/off, the real page status with one action, and Settings.
- Translation service advanced settings: custom request headers and model parameters (temperature, top_p, max_tokens), with per-field validation and a fold-away summary that never shows secret values.
- Netflix native Audio & Subtitles panel entry for Bilayer's second subtitle and quick menu.
- Development-only interface previews and cross-browser component, accessibility, and visual checks.
- Add a manual and About-page-on-open check for newer GitHub releases, with SemVer comparison and offline failure handling.

### Changed

- Remove the "Pre-translate subtitle groups" setting; Japanese readings are prepared for the time window ahead of the playhead (60 seconds × playback rate, up to 120 seconds).
- Take over native subtitle switches on Netflix, YouTube and Bilibili: at startup, select the platform-recommended text track, then an audio-language track, then the first eligible track, excluding site translations; restore the previous track and hide Bilayer when the site turns subtitles off. YouTube c and Shift+C toggle only the current video's subtitle visibility.
- Request headers are sent on every service chain (model discovery, connectivity test, translation, Japanese readings); Chrome uses `declarativeNetRequestWithHostAccess` for a precise User-Agent rule, Firefox sends it through fetch, and Safari reports custom User-Agent as unsupported instead of pretending success.
- Model parameters join the cache identity: changing a value uses a separate translation cache; changing it back can reuse retained translations. Request headers never enter the cache identity.
- Diagnostics now refresh from committed notifications, support indexed search and stable pagination, freeze complete exports, and retain at most 1000 requests for seven days.
- Diagnostic capture and exports now preserve original request/response data, including API keys and custom header values; remove sensitive data before sharing a file.
- Translation and annotation diagnostics group retries by logical batch and retain failed attempts; database upgrade clears old diagnostics and caches while preserving settings and credentials.
- Classify AI translation failures by recovery path: failed cues leave the second line empty, transient groups retry once after a 30-second cooldown, rate limits honor bounded `Retry-After`, and provider or permission failures stop the current playback with settings and native-subtitle actions.
- Bound a translation block's whole pre-dispatch phase to ten seconds: a stuck settings read, identity check, cache prepare, or queued provider request now fails transiently with the blocking stage recorded in diagnostics instead of leaving the block in flight forever, and aborting a queued request releases its queue slot.
- Build Chrome, Firefox, and Safari MV3 packages through one WXT project; runtime uses TypeScript 6 and the root Vitest command runs runtime, UI and preview projects.
- Safari minimum is 18 on macOS 13 Ventura (native deployment target 13.3); Chrome remains 111 and Firefox 140.
- Player and extension interfaces share offline English and Chinese localization.
- Release packages and the in-app update check now use the public Senn-s-Team/bilayer-releases repository.

### Removed

- Removed startup and external-off subtitle cards, their “Remember” checkbox, and the Netflix startup policy setting. Videos without text tracks keep only the existing no-subtitles notice.
- Removed token/cost ledger, manual model pricing, and extension-side translation request and character caps.
- Replaced the legacy settings and player interface with one soft component family; settings, welcome and popup share the page theme, while player menus and prompts share the video theme.

### Fixed

- Use runtime messages for translation blocks on Chrome, Firefox and Safari, restoring Safari content-to-worker delivery; recover silent worker termination with a 30-second watchdog while retaining accepted lines.
- Safari diagnostic exports open Bilayer's own save panel through the app instead of a browser download, so the file keeps its `bilayer-diagnostics-*.json` name in Safari web apps; the extension hands the complete JSON to the app extension, which writes a temporary file and passes it to the app. The interface reports "handed to the save panel" and shows the host's reason when the handoff fails, and it never claims the file is written. Add Copy JSON alongside export, with clipboard writes starting during the click gesture and receiving the complete snapshot asynchronously through a promise-backed ClipboardItem. Chrome and Firefox keep Blob downloads with 0ms URL cleanup.
- Bind Safari timer calls to the global object so AI translation blocks can open without a `TypeError` in Safari 18.
- Preserve numbers and other short text in AI translations instead of replacing matches for credentials or custom request header values with `[redacted]`.
- Show the temporary AI translation notice after three consecutive failed batches during forward playback, without requiring a seek back to retry earlier subtitles.
- Recognize Netflix's forced-narrative “Off” track as subtitles being off for native switch takeover and menu detection.
- Load player interface translations from the isolated content bundle, avoiding Chrome frame-origin errors when fetching extension locale files; locale JSON is no longer exposed to web pages.
- Keep Netflix's native audio and subtitle columns usable when adding the Bilayer column, including nested panel layouts; constrain the added list to the panel height and hide the narrow-screen entry when all three columns fit.
- Resume playback after the first AI subtitle arrives or the three-second wait expires even when the browser dispatches the extension's pause event asynchronously; a subsequent user pause still prevents automatic playback.
- Rebind subtitles and controls when Bilibili replaces the entire player container, releasing listeners and observers attached to the old player.
- Remove strictly recognized embedded SRT sequence numbers and timestamps from subtitle text while preserving numeric dialogue.
- Clear AI failure prompts when the second subtitle source or video changes, and allow a new source to report its own failure.
- Missing-subtitle notices now follow the current video's second subtitle selection rather than saved defaults.
- Popup and player status now share actual subtitle body failures; unread track lists cannot report bilingual subtitles as ready.
- Diagnostics discard expired pagination cursors and reload the first page automatically.
- Bilibili episode pages now report that episodes are unsupported while keeping the site-level switch available.
- When a per-video AI source subtitle disappears, the second row stays empty and asks the user to choose another source instead of silently translating the main subtitle.
- Translation caches are isolated by provider and request model and by the normalized request parameters; late results cannot cross configuration scopes.
- Bilibili subtitle reading recovers after a failed first verification, ignores late responses from a superseded request, and reports distinguishable reasons instead of one shared "could not read" message.
- Restored YouTube subtitle discovery under enforced CSP and Trusted Types.
- Fixed Netflix native menu behavior, subtitle track snapshots, swap semantics, and appearance controls.
- Refresh AI provider readiness when SPA navigation enters a Netflix playback page, so translation no longer reports an unconfigured service after leaving the homepage.
- Fix missing translation-block diagnostics after a Safari worker cold start by loading the raw-diagnostics preference at capture time.

### Development

- Added isolated Soft Brutal theme, input, and surface galleries with Chromium, Firefox, and WebKit preview verification.
- Connected shared defaults, playback sessions, adapter v2, request configuration and guidance policy to runtime and production pages. Browser, live-site and screen-reader acceptance remains pending.
- Updated prototype CC / c display semantics and Y-CC assertions; historical screenshots and acceptance snapshots remain unchanged.

