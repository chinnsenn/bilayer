# Bilayer 0.4.0 beta — Status and Known Limits

English · [简体中文](BETA_cn.md)

## What this beta is

Bilayer draws a second subtitle line on Netflix, YouTube desktop `/watch`, and regular Bilibili videos, with optional AI translation and Japanese readings. This document describes the 0.4.0 tree (`package.json:3`), matching the `0.4.0 (2026-12-22)` entry in `CHANGELOG.md:5`. This is a 0.x beta, not a stable release, and its known limits follow.

Every statement below either traces back to a file and line in this repository, was confirmed in a live session, or is explicitly marked unverified or untested. No other claims are made.

## Fixed and confirmed on a live session

- **BIL-001 — On Netflix, the second subtitle line did not return after resuming playback.**
  Fixed on the Netflix track-reporting path: clear the track query only when the native selection is readable (`extension/src/content/subtitleLoading.ts:269-270`), and re-request tracks after injecting the page bridge for the current context (`extension/src/content/playbackCoordinator.ts:119-124`). Changelog note: `CHANGELOG.md:67`. The reporter confirmed the fix in a live session (recorded in the maintainer's internal issue tracker under BIL-001, not published in this repository). This is the only entry in this document with live confirmation.

## Implemented but not yet verified on live sites

The seven items below have landed in the source tree, but have **no live-site evidence yet**; the corresponding rows in the maintainer's internal open-source readiness matrix remain "not run this round" (not published in this repository).

- **BIL-002 — An annotation request nonce could expire while waiting for shared capacity.**
  After acquiring a lease, the scheduler checks the deadline and re-prepares when expired and unrenewed instead of dispatching an expired nonce (`extension/src/content/japaneseAnnotationScheduler.ts:358-372`). Changelog: `CHANGELOG.md:62`.
- **BIL-003 — Failures and normal model abstentions were not separated, and transient failures never retried.**
  The contract now validates each item individually and returns rejected items with stable reason codes alongside successful responses (`extension/src/background/japanese_annotation_contract.ts:95-113`); the scheduler separates transient from permanent failures and retries transient failures once after a 30-second cooldown (`extension/src/content/japaneseAnnotationScheduler.ts:61-82`). Changelog: `CHANGELOG.md:91-92`.
- **BIL-004 — Old Japanese readings stayed in place after changing service settings or clearing the subtitle cache.**
  Service changes now clear the scheduler and annotation session (`extension/src/content/content.ts:636-643`, `extension/src/content/playbackTranslation.ts:383-386`); cache clears do the same through `cacheAction` (`extension/src/content/playbackMessages.ts:190-217`, `extension/src/content/playbackTranslation.ts:417-422`). Changelog: `CHANGELOG.md:62`.
- **BIL-005 — "Current session" previously did not constrain per-cue translation retention or clear at session end.**
  Actual implemented semantics:
  - In `session` mode (default, `extension/src/settingsDefaults.ts:21`), per-cue bodies live only in the current background instance's memory, are never written to the `cues` table, and disappear when the instance ends (`extension/src/background/translation_cache_store.ts:177-186,570-591`). Trade-off: after an MV3 worker recycle or Firefox event-page restart, previously translated cues for the current video are translated again.
  - In `local` mode, retention runs by last-used timestamp (`translation_cache_store.ts:316-340,624-649`) and writes enforce the capacity cap (`translation_cache_store.ts:341-378,594-617`). The documented "0 = unlimited" option in Settings is preserved (`ui/src/settings/cache/CacheSettings.vue:37`); missing or invalid values fall back to `settingsDefaults` (`extension/src/background/translation_cache_commit.ts:61-74`) instead of meaning never evict.
  - Read and write paths share one policy resolver (`translation_cache_commit.ts:52-101`; wiring `extension/src/background/service_worker.ts:36-38`; reads `extension/src/background/translation_cache_service.ts:37,44,83`).
  - The clear generation fence is intact: late commits cannot resurrect cleared records (`extension/src/background/translation_cache_store.ts:500,570-591,594-617`).
  - **Unverified on real browsers:** IndexedDB transaction scheduling and worker recycles across all three browsers have only run against Node doubles. In-repo regression tests: `tests/runtime/translation-cache-commit.test.mjs` and `tests/runtime/translation-worker-cache.test.mjs`. Changelog: `CHANGELOG.md:93`.
- **BIL-006 — Cached translations were not bound to the source subtitle version.**
  Per-cue cache identity now binds a 64-char lowercase hex SHA-256 digest of the ordered source timeline: root single source exports `SOURCE_VERSION_PATTERN`, `isTranslationSourceVersion`, `translationSourceTimelineKey`, and `translationSourceVersion` (`extension/src/translationCacheKey.ts:49-62`); content computes a single version per source track before hydrating or opening a block (`extension/src/content/playbackTranslation.ts:305-334`; `block.open` requires `sourceVersion`, `extension/src/translationBlockContract.ts:46`); background trust boundaries fail closed (`extension/src/background/translation_cache_commit.ts:27-39`, `translation_cache_service.ts:66-70`, `translation_block_executor.ts:78,361,508`, `translation_cache_store.ts:597`). Edited text, inserted cues, or regrouped lines rotate the version instead of reusing stale translations; restoring the original timeline hits cache again. **Unverified on live sites:** real platform caption-revision samples have not been captured. Regression tests: `tests/runtime/translation-cache-commit.test.mjs`, `tests/runtime/content-translation.test.mjs`, and `tests/runtime/translation-worker-cache.test.mjs`. Changelog: `CHANGELOG.md:96`.
- **BIL-007 — Queued requests could still dispatch with stale credentials or headers.**
  The executor now re-reads settings and verifies the complete private snapshot before each physical dispatch: service, model, parameters, endpoint, protocol, and style guide (`extension/src/background/translation_block_executor.ts:389-397`), plus credential value and custom header names/values (`:398-403`). The snapshot freezes at block start (`:373`), and the final check runs after the transport queue and immediately before dispatch (`:573`). Rotating a key or editing headers while queued or waiting for repair closes transiently with `context_changed`, sending zero stale requests and writing no new cache commits. Settings reads only re-verify configuration and host permission (`extension/src/background/translation_block_messages.ts:86-93`). **Unverified on live sites.** Regression tests in `tests/runtime/translation-cross-tab.test.mjs` and `tests/runtime/translation-block-executor.test.mjs`. Changelog: `CHANGELOG.md:94`.
- **BIL-008 — Diagnostic exports previously included raw credentials and viewing content by default.**
  `BILAYER_EXPORT_RAW_DIAGNOSTICS` now supports `mode?: "shareable" | "raw"`, defaulting to `shareable`: the background whitelist projection (`extension/src/background/diagnostics_service.ts:76-135,211-231`) retains only stage, allowlisted reason, tokenized model and endpoint origin, and anonymous `batch-N` correlation keys, with zero passthrough of credentials, custom headers, request/response bodies, full URLs, `mediaId`, or search queries. Contract types live in `extension/src/diagnosticsTypes.ts:133-204`. Settings defaults to exporting `bilayer-diagnostics-shareable-*.json`; raw export (`bilayer-diagnostics-raw-*.json`) sits behind a secondary button and `BlConfirmDialog` confirmation (`ui/src/settings/usage/exportAll.ts:46-47,81-83`, `useDiagnostics.ts:283-294`, `DiagnosticsPanel.vue:154-161,264,322,332-341`). Capture storage itself retains raw records when opted in. **Unverified on live sites.** Regression tests: `tests/runtime/diagnostics-export-redaction.test.mjs` and `ui/src/settings/usage/DiagnosticsPanel.test.ts:128-170`. Changelog: `CHANGELOG.md:45`.

## Known behavior to understand before trusting

- **BIL-015 — Private and incognito windows are unsupported.** When running in an incognito context, the background rejects all messages before dispatch with `{ ok: false, errorCode: "private_window" }`, without reading storage, dispatching upstream, or writing cache or diagnostics. The player displays a single unavailability notice with no retry. Detection uses `runtime.extension.inIncognitoContext` rather than relying on the separate incognito `storage.local` snapshot. Changelog: `CHANGELOG.md:95`. Regression tests: `tests/runtime/message-router.test.mjs` and `tests/runtime/content-private-window.test.mjs`.

## Accessibility status

Bilayer **is not WCAG 2.2 AA certified**. The keyboard paths below are implemented and covered by unit tests, but implementation does not substitute for live screen-reader acceptance; unverified items appear at the end of this section.

**Player menu.** Opening via keyboard moves focus to the first focusable item, restoring the previous item on reopen (`ui/src/player-menu/controller.ts:170-174`). Focus placement follows the most recent real input mode so pointer or programmatic opens do not steal focus (`controller.ts:441-457`, consumed after layout `:398-405`). Tab wraps inside the menu (`:195-205`); button items respond to Up/Down arrows and Home/End (`:206-222`), while `select`, `input`, and `textarea` keep native key semantics (`:209-211`). Escape closes the menu (`:263-268`) and returns focus to the trigger (`:224-256`, target `:255`). The panel shell uses `role="dialog"` and `aria-modal="true"` (`ui/src/player-menu/Panel.vue:84-87`).

**Subtitle lines.** The overlay acts as a single tab stop: at most one line holds `tabindex="0"` and the rest hold `-1` (`extension/src/content/overlay.ts:842-854`). The focused line carries `role="button"`, `aria-haspopup="menu"`, and an injected short label (excluding subtitle text); unfocused lines clear those attributes (`overlay.ts:819-839`). Labels come from the UI locale with English fallback (`extension/src/content/content.ts:118-121,351-356,573`). Up/Down arrows move across visible lines (`overlay.ts:984-994`); Enter, Space, Shift+F10, ContextMenu, and Apps open the same menu path as right-click (`overlay.ts:996-1001`) and return focus to the line on close (`overlay.ts:1438-1443`). When the last cue disappears, focus falls back to the `tabindex="-1"` host (`overlay.ts:244,796-801,852-853`) and returns to the first line when cues reappear (`overlay.ts:1363,1372`).

**On-video resize handles.** The four handles expose `role="slider"` with accessible names for font size and max width plus `aria-valuemin`, `aria-valuemax`, `aria-valuenow`, and `aria-valuetext` (`overlay.ts:888-913`). Arrow keys nudge by step, Shift applies the coarse step of 5, and readouts share value and unit with pointer dragging (`overlay.ts:950-964`). Visual 22×22 corner handles expand to 24×24 hit targets via `::before`; 12×34 width handles expand to 24×30 (`overlay.ts:460-488`, positioning `:1049-1052`).

Unverified: live screen-reader announcement order (NVDA / VoiceOver); 200% zoom; narrow players; closed ShadowRoot focus timing and programmatic `focus-visible` heuristics across all three browsers. Also, both subtitle lines are rendered purely as visual on-video text; screen readers read only the site's native captions and Bilayer does not separately announce translated lines.

## Support matrix

| Target | Declared minimum | Actually tested range |
| --- | --- | --- |
| Chrome | 111+ (`README.md:97`) | Chrome 111 itself has not been tested (internal readiness matrix, unpublished) |
| Firefox | 140+ (`README.md:97`) | Event-page idle unload, wake-up, and state recovery verified on Firefox 157 (`SECURITY.md:15`); Firefox 140 itself untested |
| Safari | 18+ on macOS 13 Ventura or later (native deployment target 13.3) (`README.md:97`) | Safari 18 / Ventura listed as unverified (`docs/development.md:43`) |

These are declared minimums, not tested lower bounds.

## How to report

Report security vulnerabilities privately via GitHub (**Security → Report a vulnerability**) following `SECURITY.md:3-7`, never in a public issue. For ordinary bugs, include your browser and version plus minimal reproduction steps. Diagnostic exports default to a safe-to-share redacted whitelist summary (no API keys, headers, or subtitle text) and can be attached directly. Raw diagnostic exports behind confirmation still contain credentials and viewing content; never paste them into public issues.
