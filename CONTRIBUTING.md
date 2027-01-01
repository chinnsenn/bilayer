# Contributing to Bilayer

Keep changes focused and easy to review. The extension runtime is bundled as JavaScript ESM by the root WXT project; `ui/` contains Vue 3 + Tailwind 4 source and shares the root dependency lockfile.

The [developer guide](docs/development.md) ([简体中文](docs/development_cn.md)) covers loading unpacked builds, the detailed feature reference, browser validation scope, data and diagnostics internals, and the full development command list. The [README](README.md) is written for users.

## Setup

- Node.js 22.x (22.12 or later), 24.x, or 26 or later for checks, tests, and the UI build.
- Full Xcode only for generating and building the Safari app.
- System `zip` for Chrome, Edge, and Firefox packages.
- All dependencies are installed from the root lockfile. `npm ci` runs `postinstall: wxt prepare` to generate `.wxt/tsconfig.json`, so a clean checkout can run `npm test` immediately after installation; `typecheck` remains a separate required check.

```sh
git clone https://github.com/chinnsenn/bilayer.git
cd bilayer
npm ci
npm run typecheck
npm run build:chrome
npm run build:firefox
npm run build:safari
npm run check
npm test
npm run package:chrome
npm run package:edge
npm run package:firefox
npm run package:safari
```

Chrome and Edge use the same Chromium build directory. Run the commands in sequence. Each writes a separate ZIP in `dist/` and an unpacked copy in `build/chrome-extension/` or `build/edge-extension/`. Run `npm run safari:project` to generate just the Safari host project.

### UI preview browsers

Before the first preview browser check, run `npm run ui:browsers`. The root-locked Playwright 1.56.1 installs Chromium, Firefox, and WebKit in its default system cache (`~/Library/Caches/ms-playwright` on macOS). Leave `PLAYWRIGHT_BROWSERS_PATH` unset for both installation and checks; the S1 temporary `/tmp/bilayer-p3-native-browsers` cache is not required. If you explicitly use an isolated cache, use the same path for installation and execution.

Run `npm run ui:preview` for the independent development gallery and `npm run ui:verify` for browser checks. The preview does not enter extension bundles.

### Safari staging verification

`npm run package:safari` builds a local ad-hoc DMG and does not mount or install it. Use `npm run package:safari:local` to sign the staged copy for local testing and write an unnotarized DMG to `dist/local/`. Both disk image commands unregister only their Xcode build copy on exit. They leave the installed app untouched. Use `npm run package:safari:temporary` for a ZIP with a root manifest and no native host. [Installation guide](docs/safari-install.md). For a developer-signed staging app, use `bash scripts/sign-app.sh <path/to/Bilayer.app> --no-register`; this requires the existing Apple Development certificate and TeamIdentifier `8QJCGXA7JR`, and does not call `pluginkit` or `lsregister`. Run `node scripts/audit-safari-app.mjs <app> .output/safari-mv3` to compare the signed appex resources, manifest/version, bundle identities, team, and macOS 13.3 deployment target.

`npm run install:safari` is the maintainer-only path that copies to `/Applications/Bilayer.app`. Before replacing the installed app, it reads the extension ID from the built appex and queries `pluginkit -m -v -A -D -i <id>` to include all versions and duplicate copies. It attempts to remove the current build copy and every other registered copy of that ID outside the installation target from pluginkit and LaunchServices, including copies from other checkouts or worktrees; those app files remain in place. Both removal commands can fail when a copy is already unregistered. All removal failures retain the original diagnostics and log a warning with the exit code and path, then installation continues. Query or parsing errors stop before the installed app is replaced. The script then copies the new app, signs it, registers its host with `lsregister -f`, refreshes its appex with `pluginkit -a`, and opens the host. The final step remains strict: it prints the actual appex paths and fails unless they resolve only to `/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex`. Copying, signing, registration, and final query or verification errors stop installation; the success message appears only after the path check. Real-system validation of this cleanup remains with the integrator.

## Project map

- `extension/` contains runtime ESM source, locales, icons, dictionary data, and notices.
- `ui/` contains the Vue 3 + Tailwind source for settings, onboarding, and player-menu; it is bundled by the root WXT project.
- `entrypoints/` contains WXT background/content/page bridge/settings/onboarding entrypoints.
- `docs/` contains the UI product contract, acceptance checklist, and prototype.
- `scripts/` contains checks, tests, packaging, and Safari build helpers.
- `cases/` contains synthetic or redistributable authorized fixtures.

## Rules

- Keep `package.json` as the single version source. Generated browser manifests and Safari `MARKETING_VERSION` derive from it and must not be edited manually. Display names and Safari `CFBundleVersion` are build metadata; they do not affect version comparison and must not be edited manually.
- Do not change the Safari bundle identifier. It preserves installed settings, credentials, and site permissions.
- Do not use third-party trademarks in the product name, icon, or metadata.
- Keep provider credentials in the background context.
- Add dependencies only when the existing platform APIs cannot do the job.
- Use only synthetic or redistributable authorized text in fixtures.

## Versioning

Change the version only at release preparation and immediately after a release. `package.json` always contains the next version to publish, and the first `CHANGELOG.md` heading must match it as either `## x.y.z (unreleased)` or `## x.y.z (YYYY-MM-DD)`.

Every `npm run build:chrome|firefox|safari` embeds a display name in SemVer build-metadata form: `<version>+<YYYYMMDD.HHmm>.<git short sha>`, for example `0.1.0+20261101.0812.4c8a31f`. The timestamp is UTC with minute precision. `BILAYER_BUILD_TIME` accepts an ISO timestamp with a time zone or epoch seconds; otherwise `SOURCE_DATE_EPOCH` supplies epoch seconds, then the system clock is used. SHA defaults to `git rev-parse --short=7 HEAD`; `BILAYER_GIT_SHA` overrides it with exactly seven lowercase hexadecimal characters (invalid or empty overrides fail the build). Source archives without Git omit the SHA segment. Set both time and SHA overrides for reproducible build identities.

The About page and exported diagnostic JSON (`versionName`) use the same WXT build constant on all three browsers. Chrome also exposes it as manifest `version_name`; Firefox and Safari do not need that manifest key. Packaging preserves the build identity. Manifest `version` remains the plain package version, artifact names remain `Bilayer-<version>-build.<stamp><suffix>` without SHA, and Safari `CFBundleVersion` remains the numeric timestamp.
When a storage shape changes incompatibly, increment `STORAGE_SCHEMA_VERSION` and append one migration; this is independent of the package version. Before 1.0, old fields are deleted directly and the migration list remains empty.

At release preparation, choose the version from the unreleased changelog entries. For 0.x releases, use the next patch by default; use the next minor version if the release adds or changes user-visible functionality, discards or resets user data, raises a platform minimum, or changes permissions. Only the maintainer decides when to release 1.0.0; afterward, use standard SemVer, including a major version increase for breaking changes. The Prepare Release workflow replaces `(unreleased)` with the release date in `YYYY-MM-DD` format on `dev`. After that commit reaches `main`, the Release workflow tags it as `v<version>` and publishes it. [One-click release](docs/distribution.md#one-click-release) lists each step.

Immediately after publishing, the Release workflow [restarts `dev` from `main`](docs/distribution.md#dev-after-a-release), sets `package.json` and `package-lock.json` on `dev` to the next patch version and adds a matching `## <next> (unreleased)` heading at the top of `CHANGELOG.md`. To raise the version by hand, run `node scripts/release-version.mjs next <released-version> <YYYY-MM-DD>`. Features, fixes, merges, and other ordinary work do not change the version.

The maintainer changes versions and creates release tags, unless a task explicitly assigns that work. Contributors must not change versions or create tags during ordinary tasks. Create tags only from release commits on `main`; never delete or reuse a published tag. The one-time reset on 2026-10-21 is the sole exception: old `v0.3.0`–`v0.5.0` tags were deleted.

Release packages and release notes are published directly to this repository (`chinnsenn/bilayer`) using the workflow's built-in `GITHUB_TOKEN` (`contents: write`). The release body is the Gatekeeper install note followed by the matching `## <version>` section of `CHANGELOG.md` (`node scripts/release-notes.mjs <version>`). Prior to open-sourcing, releases were mirrored to the public repository `Senn-s-Team/bilayer-releases`.

The Safari bundle identifier `com.chinnsenn.bilayer` and Firefox gecko ID `bilayer@chinnsenn.com` are persistent identities and do not change between versions.

`npm run check` requires the first changelog version heading to match `package.json` and use one of the two supported forms. The release workflow also requires the heading to contain a release date before it publishes.

## Verify and submit

Run `npm run typecheck && npm run check && npm test` before opening a pull request. `npm test` collects the runtime, UI and preview Vitest projects; for a focused run, append `-- --project runtime`, `-- --project ui` or `-- --project preview`. Build the affected WXT target locally when changing entrypoints or packaging. CI runs the checks, tests, types, and three MV3 builds on Node.js 22 and 24.
Describe the user-visible behavior and the checks you ran. Follow [Versioning](#versioning) for version and tag changes.

## Model benchmark

Run `npm run benchmark:models -- --offline` for a local contract check. Direct invocation uses the locked runner: `tsx scripts/model-benchmark.mjs --offline`. It does not contact a provider. Live runs read credentials only from the named environment variables, send requests serially, do not retry, and enforce a request limit. Reports contain subtitle fixtures; JSON reports also contain provider identities. Automatic checks validate the response contract. They do not rank translation quality. Review model results blindly before comparing them.
