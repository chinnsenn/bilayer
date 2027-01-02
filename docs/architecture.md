# Bilayer Architecture

This guide explains how Bilayer runs across browsers, how subtitle translation and glossary data flow through the extension, and which trust boundaries are enforced automatically. For user setup see [README.md](../README.md); for build and verification commands see [development.md](development.md).

## 1. Process and Module Topology

Bilayer is a single WXT project that compiles Manifest V3 packages for Chrome, Firefox, and Safari. Chrome and Safari run the background as a Service Worker; Firefox generates a non-persistent Event Page from the same source.

```mermaid
flowchart LR
  subgraph Page["Video page or player frame"]
    Bridge["MAIN-world Page Bridge\n(netflix / bilibili / youtube-page-bridge.ts)"]
    Player["Native Video Player & Captions"]
    Shadow["Closed Shadow DOM Overlay\n+ Player Menu (ui/src/player-menu)"]
    Drawer["Settings Drawer iframe\n(settings.html)"]
  end

  subgraph Content["Content Script (ISOLATED world)"]
    Tracks["Site adapters (TED / Vimeo)"]
    CS["entrypoints/bilayer.content.ts\nextension/src/content/*"]
  end

  subgraph BG["Background (Service Worker / Event Page)"]
    Router["message_router.ts\n+ private_window guard"]
    Coord["translation_block_executor.ts\nglossary_service.ts\njapanese_annotation_dispatch.ts"]
    Store["browser.storage.local\n(settings & credentials)"]
    IDB["IndexedDB (background_db.ts)\ncache / diagnostics / usage / glossary"]
  end

  subgraph UI["Extension Pages (ui/src)"]
    Pages["popup / onboarding / settings"]
  end

  subgraph Ext["External Services (User-Configured / Opt-In)"]
    AI["AI Provider Endpoint\n(Chat Completions / Responses API)"]
    Glossary["Glossary APIs (opt-in)\nWikidata / TVmaze / AniList / TMDB"]
    GH["GitHub Releases API\n(update check, credentials omitted)"]
  end

  Player <--> Bridge
  Player --> Tracks --> CS
  Bridge -- "window messages\n(treated as untrusted candidates)" --> CS
  CS --> Shadow
  CS -. "authorized handoff" .-> Drawer
  CS <--> Router
  Pages <--> Router
  Router --> Coord
  Coord <--> Store
  Coord <--> IDB
  Coord -- "API key + matched cues" --> AI
  Coord -- "work metadata only\n(never subtitles or AI keys)" --> Glossary
  Pages -. "version check" .-> GH
```

Standard YouTube embeds use the static content script. The privacy-enhanced host `www.youtube-nocookie.com` is an optional permission that follows the YouTube switch: `site_access.ts` registers its `/embed/*` frame script only after the user authorizes it, so an upgrade adds no required host. TED and Vimeo have separate site permissions. The Vimeo adapter runs on `https://vimeo.com/{numeric-id}` watch pages as well as standalone and embedded players at `https://player.vimeo.com/video/{numeric-id}`, reading text tracks exposed by the player. Its permission covers `vimeo.com`, `www.vimeo.com`, and `player.vimeo.com`. Standalone playback uses the normal translation pipeline. Vimeo embeds keep track selection and visibility inside the frame, use only player captions, and need no access to the surrounding page.

## 2. Translation, Cache, and Glossary Flow

Each playback context verifies the route and media identity before publishing subtitle tracks or opening a translation block. Cached translations bind directly to a SHA-256 digest of the ordered source subtitle timeline so edited or regrouped captions never reuse stale output.

```mermaid
sequenceDiagram
  participant Page as Page Bridge
  participant CS as Content Script
  participant BG as Background Executor
  participant Cache as Memory / IndexedDB
  participant AI as User AI Provider

  Page->>CS: Report candidate tracks & native selection
  CS->>BG: Verify route/media identity & compute content-addressed cue keys
  BG->>Cache: Check matching Scope + content-addressed cues (with legacy Read-Repair)
  alt Native subtitle matches target language (Auto/Native)
    CS->>CS: Render site caption directly (no AI call)
  else Cache hit
    Cache-->>BG: Return accepted lines & ruby readings
    BG-->>CS: Hydrate overlay immediately
  else AI translation required
    BG->>BG: Freeze settings, credential & header snapshot
    BG->>BG: Match block glossary terms (if enabled)
    BG->>BG: Re-check live credential/header snapshot before dispatch
    BG->>AI: Stream block request (bounded single repair on gaps)
    AI-->>BG: Validated cue lines
    BG->>Cache: Commit to local IDB (default, 256 MiB LRU) or session memory
    BG-->>CS: Deliver lines & update seen glossary terms
  end
```

## 3. Security and Trust Boundaries

- **Credential isolation (single-writer):** Provider API keys, custom request headers, and optional TMDB credentials reside only in `browser.storage.local` and are read solely inside the background context. Content scripts and video pages never receive them.
- **Untrusted page boundary:** Messages from `MAIN`-world page bridges are treated as unverified candidates. The background re-checks the sender tab route and media identity before publishing tracks, reading Bilibili subtitles, or mutating glossary bindings.
- **Fail-closed private windows:** When `inIncognitoContext` is true, the background rejects all messages with `private_window` before touching storage, cache, diagnostics, or external endpoints.
- **Optional egress gates:** Per-work glossary lookup, subtitle term inference, plot context (max 600 chars), and raw diagnostic recording are all **off by default**. Optional glossary and custom AI hosts require explicit browser host permissions.
- **Redacted diagnostics by default:** `BILAYER_EXPORT_RAW_DIAGNOSTICS` defaults to `shareable`, emitting an allowlisted summary (`bilayer-diagnostics-shareable-*.json`) free of keys, headers, subtitle text, full URLs, and `mediaId`. Raw export requires an explicit opt-in and confirmation dialog.

## 4. Automated Architectural Invariants

Key invariants are enforced mechanically rather than by prose conventions:

| Script / Gate | What it enforces |
| --- | --- |
| `scripts/check-architecture.mjs` | Layering boundaries, projection purity, UI/storage isolation, `provider-single-writer`, `content-no-credentials`, Safari bundle/App Group anchors, full 40-hex GitHub Action SHA pinning, no `console.log` / `@ts-ignore`, and forbidding nested `ui/node_modules`. |
| `scripts/check.mjs` | Manifest v3 invariants per browser (`chrome`, `firefox`, `safari`), scoped `host_permissions` and `web_accessible_resources`, locale parity, changelog/package version alignment, Japanese lexicon integrity, font hashes, and registered third-party UI assets. |
| `scripts/check-csp.mjs` | Content Security Policy compliance across generated extension outputs. |
| `scripts/notice-html.mjs` | Generates `extension/src/settings/third-party-notices.html` from `LICENSE`, locked `node_modules`, OFL fonts, IPADIC notice, and registered third-party assets (including `tmdb-logo.svg`). |

## 5. Repository Module Map

| Path | Responsibility |
| --- | --- |
| `entrypoints/` | WXT entrypoints for background, content script, page bridges, popup, onboarding, and settings. |
| `extension/src/` | Core runtime: shared contracts, `background/` services/stores, `content/` overlay & schedulers, `locales/`, and shipped notices. |
| `ui/src/` | Vue 3 + Tailwind 4 + Reka UI components for Settings, Onboarding, Popup, and Player Menu. |
| `dev/ui-preview/` | Isolated development preview gallery and Playwright visual/a11y checks (excluded from extension bundles). |
| `site/` | Standalone landing page in every registered UI language (Vite + Vue 3 + Tailwind 4) reusing Frosted Slate tokens and Twin Aperture mark. |
| `scripts/` | Build, audit, architecture, licensing, localization, benchmark, and Safari signing helpers. |
| `cases/` | Synthetic and redistributable fixtures for parser regressions and model benchmarks. |
| `tests/runtime/` | Vitest runtime, contract, package, architecture, and notice-generation regression suites. |
