# Distribution, signing, and store readiness

Bilayer supports Chrome and Edge 111+, Firefox 140+, and Safari 18+ on macOS Ventura 13.3+. Store accounts, signing identities, and submission belong to the maintainer. Review the generated manifest in the exact candidate archive when completing store disclosures. [Maintainer build and signing reference](../CONTRIBUTING.md)

## Chrome Web Store

From a clean checkout, run `npm ci` and `npm run package:chrome`. Use the Chrome ZIP in `dist/` for review. Bilayer’s single purpose is dual subtitles on supported videos, with optional AI translation through an endpoint the viewer configures. Playback host access is for reading site subtitles. Additional endpoint access is requested when the viewer adds a custom service. Script access lets Bilayer read YouTube’s player even under its injection restrictions. Chrome’s request rules support a custom User-Agent for the configured provider. Use the maintainer’s official icon and screenshots of real subtitle playback and settings for the listing.

## Microsoft Edge Add-ons

Run `npm ci` and `npm run package:edge`. The Edge command uses the Chrome MV3 build and writes its own `dist/*-edge.zip` and `build/edge-extension/`. The release workflow distributes the shared Chromium package as `*-chrome.zip`.

## Firefox Add-ons (AMO)

Run `npm ci` and `npm run package:firefox` and use the XPI in `dist/`. For review, pin `BILAYER_BUILD_TIME` and `BILAYER_GIT_SHA`, then run `npm run package:amo-source` (with `--ref <commit> --verify <xpi>`) to generate a clean source archive from Git, including the lockfile and pinned Node version, and confirm the rebuilt XPI matches the candidate file-for-file. The consent disclosure covers authentication information and website content. Credentials and custom headers go to the viewer’s configured service, along with selected subtitle cues and configured context when AI is used.

For all three listings, disclose that Bilayer has no first-party account server, analytics, or telemetry. Settings backup excludes service credentials and custom header values. The default diagnostics export is redacted. License and attribution information is available in the application’s About section.

## Safari on macOS

Run `npm run package:safari` to build the same ad-hoc disk image as the release workflow. The packager builds the app and audits the staged copy before creating the DMG. The host identity `com.chinnsenn.bilayer` and App Group `8QJCGXA7JR.com.chinnsenn.bilayer` preserve extension identity and native diagnostics/settings handoff. Use `npm run package:safari:local` for a local Apple Development DMG in `dist/local/` with the maintainer certificate. This build is not notarized. Use `npm run package:safari:temporary` for a temporary extension ZIP without the native host. [Safari installation and troubleshooting](safari-install.md) describes both routes. [Maintainer build and signing reference](../CONTRIBUTING.md)

Public direct distribution requires Apple Developer Program membership, a Developer ID Application certificate and notarization access. If releasing on that path, sign the extension and host with the appropriate entitlements and hardened runtime, verify the nested signatures, and package that exact signed app into the DMG. The ad-hoc packaging command rebuilds the app. Submit the named DMG, record acceptance, staple and assess it, then verify the mounted app and record the digest of the final artifact.

Mac App Store distribution requires the maintainer’s App Store Connect account, distribution signing and the matching sandbox and App Group entitlements. Review notes can describe how to try platform dual subtitles and how to connect an optional AI service. App review, notarization and signed Safari runtime acceptance each require separate evidence. [Live-site acceptance record](live-site-acceptance.md)
