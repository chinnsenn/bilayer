# Distribution, signing, and store readiness

Bilayer supports Chrome and Edge 111+, Firefox 140+, and Safari 18+ on macOS Ventura 13.3+. Store accounts, signing identities, and submission belong to the maintainer. Review the generated manifest in the exact candidate archive when completing store disclosures. [Maintainer build and signing reference](../CONTRIBUTING.md)

## One-click release

1. **Prepare.** Run **Actions › Prepare Release**. It writes today's UTC date into the first `CHANGELOG.md` heading on `dev`, starts CI and UI Verify there, and opens the pull request from `dev` to `main`. If the repository does not let Actions create pull requests, the run summary links to the page that opens one. You can also run `node scripts/release-version.mjs date <YYYY-MM-DD>` and open the pull request yourself.
2. **Merge.** Merging updates the website only. It does not publish anything.
3. **Release.** On `main`, run **Actions › Release › Run workflow** with **正式发布** checked. Everything after this click is automatic:
   - checks the version, the release date and that no other commit carries the tag, then runs type checks, builds, static checks and tests;
   - builds the DMG and the Chrome, Edge and Firefox packages from the same commit and build time;
   - creates the `v<version>` tag and the GitHub Release. A failed build leaves no tag behind;
   - submits each configured store in its own job. The Firefox job first rebuilds the XPI from the source archive on Linux and compares every file;
   - redeploys the website;
   - [restarts `dev` from `main`](#dev-after-a-release) and moves it to the next patch version. Update a local `dev` with `git pull --rebase` afterwards.

Leaving **正式发布** unchecked is a rehearsal on any branch. It builds everything, checks the configured keys, prints the store status the website would show, and publishes nothing. Pushing a `v*` tag by hand runs the same steps as a checked run.

A store without its secrets is skipped with a warning on the run page, and the rest of the release continues. Add the secrets, then re-run that one `submit` job within 30 days. A failed store can be re-run the same way.

Store review, Edge listing text, and answers to new store disclosures stay manual. Safari is not submitted anywhere. Its DMG is attached to the GitHub Release.

### `dev` after a release

`main` only takes squash or rebase merges, so the merged commits on `main` are not the ones on `dev`. Without a correction, the next pull request from `dev` to `main` lists the old commits again and conflicts in the version and changelog lines.

The `next-version` job therefore puts `dev` on top of `main` before it raises the version. Commits that reached `dev` after the merge are replayed in order, and commits made directly on `main` are brought along. This rewrites `dev` with a force push that only succeeds while `dev` is still at the commit the job read. The run summary names the previous `dev` commit.

When the job fails, `dev` is unchanged and the release itself is not affected. Re-run the job first. If it fails again, for example on a conflict or because GitHub does not let Actions push commits that change workflow files, do it locally on an up-to-date `dev`, then re-run the job to raise the version:

```bash
git fetch origin
node scripts/align-dev.mjs
git push --force-with-lease origin dev
```

If the script reports a conflict after commit `<sha>`, replace its line with `git rebase --onto origin/main <sha>` and resolve it. Move a branch that started from the old `dev` with `git rebase --onto origin/dev <previous dev commit>`.

The same commands also help when `dev` needs a second pull request to `main` before the release.

### Store credentials

Create these as repository secrets under **Settings › Secrets and variables › Actions**. Never put them in an issue, a commit or a log.

| Store | Secret | Where it comes from | Expiry |
| --- | --- | --- | --- |
| Chrome | `CHROME_PUBLISHER_ID` | [Developer dashboard](https://chrome.google.com/webstore/devconsole) › Publisher › Settings | None |
| Chrome | `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` | `client_email` in the service account's JSON key | None |
| Chrome | `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` | `private_key` in the same file. The `\n` sequences can stay as they are | None by default |
| Edge | `EDGE_PRODUCT_ID` | Extension overview in [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview) | None |
| Edge | `EDGE_CLIENT_ID` | Partner Center › Publish API | With the API key |
| Edge | `EDGE_API_KEY` | Partner Center › Publish API › Create API credentials | 72 days |
| Firefox | `FIREFOX_JWT_ISSUER` | [AMO API keys](https://addons.mozilla.org/developers/addon/api/key/) | None documented |
| Firefox | `FIREFOX_JWT_SECRET` | The same page | None documented |

For Chrome, enable the Chrome Web Store API in a Google Cloud project, create a service account without project roles, create a JSON key for it, and add its email under **Account** in the developer dashboard. A publisher accepts one service account. [Chrome guide](https://developer.chrome.com/docs/webstore/service-accounts) · [Edge guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/api/using-addons-api) · [AMO guide](https://mozilla.github.io/addons-server/topics/api/auth.html)

### Store status on the website

`scripts/store-status.mjs` runs before every website deployment and every three hours. The website changes only when the result changes. It shows the version each store installs and, when a newer one is waiting, the version in review.

- The installable version comes from the update service each browser uses, and from the public AMO API.
- Chrome and Firefox report review status through their APIs. Edge does not, so a version counts as in review from the `store/edge` status the release workflow records on the commit until the store serves it, for at most 14 days.
- When a query fails, the website keeps its last published answer. With no answer at all it shows only the store link.
- A rejected submission is never shown on the website. The deployment run fails once with a pointer to the developer dashboard, in addition to the store's own email.

GitHub pauses scheduled workflows in a public repository after 60 days without activity. Re-enable the workflow on its Actions page.

## Chrome Web Store

From a clean checkout, run `npm ci` and `npm run package:chrome`. Use the Chrome ZIP in `dist/` for review. Bilayer’s single purpose is dual subtitles on supported videos, with optional AI translation through an endpoint the viewer configures. Playback host access is for reading site subtitles. Additional endpoint access is requested when the viewer adds a custom service. Script access lets Bilayer read YouTube’s player even under its injection restrictions. Chrome’s request rules support a custom User-Agent for the configured provider. Use the maintainer’s official icon and screenshots of real subtitle playback and settings for the listing.

## Microsoft Edge Add-ons

Run `npm ci` and `npm run package:edge`. The Edge command uses the Chrome MV3 build and writes its own `dist/*-edge.zip` and `build/edge-extension/`. GitHub Releases carry the shared Chromium package as `*-chrome.zip`. The release workflow submits the `*-edge.zip` to the store.

## Firefox Add-ons (AMO)

Run `npm ci` and `npm run package:firefox` and use the XPI in `dist/`. For review, pin `BILAYER_BUILD_TIME` and `BILAYER_GIT_SHA`, then run `npm run package:amo-source` (with `--ref <commit> --verify <xpi>`) to generate a clean source archive from Git, including the lockfile and pinned Node version, and confirm the rebuilt XPI matches the candidate file-for-file. The consent disclosure covers authentication information and website content. Credentials and custom headers go to the viewer’s configured service, along with selected subtitle cues and configured context when AI is used.

For all three listings, disclose that Bilayer has no first-party account server, analytics, or telemetry. Settings backup excludes service credentials and custom header values. The default diagnostics export is redacted. License and attribution information is available in the application’s About section.

## Safari on macOS

Run `npm run package:safari` to build the same ad-hoc disk image as the release workflow. The packager builds the app and audits the staged copy before creating the DMG. The host identity `com.chinnsenn.bilayer` and App Group `8QJCGXA7JR.com.chinnsenn.bilayer` preserve extension identity and native diagnostics/settings handoff. Use `npm run package:safari:local` for a local Apple Development DMG in `dist/local/` with the maintainer certificate. This build is not notarized. Use `npm run package:safari:temporary` for a temporary extension ZIP without the native host. [Safari installation and troubleshooting](safari-install.md) describes both routes. [Maintainer build and signing reference](../CONTRIBUTING.md)

Public direct distribution requires Apple Developer Program membership, a Developer ID Application certificate and notarization access. If releasing on that path, sign the extension and host with the appropriate entitlements and hardened runtime, verify the nested signatures, and package that exact signed app into the DMG. The ad-hoc packaging command rebuilds the app. Submit the named DMG, record acceptance, staple and assess it, then verify the mounted app and record the digest of the final artifact.

Mac App Store distribution requires the maintainer’s App Store Connect account, distribution signing and the matching sandbox and App Group entitlements. Review notes can describe how to try platform dual subtitles and how to connect an optional AI service. App review, notarization and signed Safari runtime acceptance each require separate evidence. [Live-site acceptance record](live-site-acceptance.md)
