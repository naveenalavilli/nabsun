# CI and releases

[verify.yml](workflows/verify.yml) runs on pushes to `main`, `master`, and `pre-release`, pull requests,
`v*` tags, and manual dispatches. Jobs use Node.js 22.

## Verification and packaging

| Job | Purpose |
| --- | --- |
| `verify-action-workflows` | Trusted input, frames, attachments, delegation, replay/recovery, approvals, audit and integration isolation on Windows, macOS and Linux |
| `verify-connections` | CLI installation, authentication interface, cleanup, and UI checks on Windows, macOS, and Linux |
| `verify` | Windows build, type checking, regression checks, and local inference |
| `verify-macos` | macOS verification, local inference, and packaged application checks |
| `release-status` | Detects a new version on `main` and blocks production release unless Mac signing is enabled |
| `package-macos` | Ad-hoc Apple silicon and Intel ZIPs for pull requests, existing-version pushes, and previews |
| `package-macos-signed` | Protected Developer ID-signed and Apple-notarized DMG installer plus ZIP archive for new production versions or an explicit candidate run |
| `package-linux` | Ubuntu 24.04 x64 `.deb` and AppImage for production releases and explicit branch previews. Runs Granite inference, a cold Granite page prompt, and package checks. |
| `package` | Windows setup/portable builds and combined artifacts; selects the correct verified Mac package for the release type |

The native connection checks run official installers but do not initiate OAuth
or sign out. They do not prove account consent or a live cloud model response.
Local inference uses the pinned Granite model in the source workspace.
Missing test resources fail the CI step.

Model weights are cached and verified after restoration. Native engines use
pinned downloads. `fetch:model` also builds the pinned Whisper speech engine and
fetches checksum-verified Base weights through `fetch:voice`. The action-workflow
matrix requires actual offline speech inference and dictation UI checks.
Packaging checks the shipped engines, required speech weights, and licenses,
and fails if optional assistant-model GGUF weights enter an installer.


The separate [task-benchmark workflow](workflows/benchmark.yml) requires all 111
scripted attempts to pass on Windows and macOS for pull requests. Its scheduled
local-model run records actual planner performance; scripted success does not
establish model accuracy. Packaging also waits for the action-workflow matrix.

## Download artifacts

Open a successful **verify** run in GitHub Actions and use its **Artifacts** list.
The combined upload for a published preview contains the Windows setup executable, both Mac ZIPs,
the Linux `.deb` and AppImage, and `SHA256SUMS.txt`. Stable releases also include
the Windows portable executable and both Mac DMGs. Failed uploads fail the package job.

These artifacts are separate from public GitHub Releases.

### Rebuilding an existing stable version

Dispatch `verify.yml` on `main` with only `rebuild_stable_release=true` to produce
signed Windows installers, notarized Mac packages, Linux packages, checksums,
and update manifests for the existing stable package version. The tag must
already exist, Mac signing must be enabled, and all normal verification and
protected signing environments still apply. This mode uploads artifacts only;
it does not move tags or replace published downloads.

When an owner explicitly requests a same-version replacement, preserve the
existing release and checksums until the rebuilt artifacts pass. Back up the
original downloads before replacing them, point the release tag at the verified
build commit, and update all platform assets, checksums, and update manifests
together. Record the replacement commit in the release notes. Same-version
installs do not receive an update notification; users must reinstall manually.

The manually dispatched **Windows signed candidate** workflow builds additional
protected test candidates through Microsoft Artifact Signing. Production releases
perform the same signing and signature checks inside `verify.yml`, then consume
those exact verified EXEs rather than rebuilding them. Both paths use GitHub
OIDC, and short-lived Azure credentials; no certificate or client secret is
stored in GitHub. The rejected SignPath route remains available only for
historical/reapplication testing and is not a release path. Neither route
publishes releases or changes normal unsigned packaging. See
[Windows signing](../docs/windows-signing.md) for setup and release checks.

### macOS signing

Production and normal candidates use stock Electron. For a test candidate
with native browser passkeys, select both `mac_signed_candidate` and
`mac_browser_passkeys`. The [passkey build guide](../docs/macos-browser-passkeys.md#signed-test-candidates-in-github-actions)
covers the separately approved profile, pinned runtimes and live checks.

Manual runs of `verify.yml` with `mac_signed_candidate=true` build Developer
ID-signed, Apple-notarized DMG and ZIP installers for Apple silicon and Intel
when `MAC_SIGNING_ENABLED=true`. This mode
skips ordinary unsigned packaging. It requires native verification and the protected `mac-signing`
environment. A new production version on `main` also uses this protected job;
the ordinary ad-hoc package remains available only for non-production checks.

Environment variables: `APPLE_TEAM_ID`, `MAC_SIGNING_IDENTITY`, `APPLE_API_KEY_ID`,
`APPLE_API_ISSUER`. Environment secrets: `CSC_LINK` (base64 encrypted P12),
`CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8` (dedicated team API key). Tokens/private keys
must never be committed. The temporary notarization key is removed after the job.

The signed installers are built using `electron-builder.macos-signed.cjs`. Before upload,
CI mounts and validates the distributed DMG and extracts the ZIP, then checks
Developer ID/team identity, hardened runtime, native inference binaries, stapled
notarization tickets, Gatekeeper assessment, packaged resources and isolated-profile app/helper startup. Manual
candidate runs keep a separate `nabsun-notarized-macos-*` artifact and do not
publish it. For a new production version, the protected job emits the
`nabsun-macos-*` artifact used by the draft release. The release job rejects a
new version unless the notarization verification markers for both architectures are present.

## Release behavior

electron-builder runs with `--publish never`; publish destinations are YAML
`null`. Do not set `publish: never` in builder configuration: it is interpreted
as a publisher name.

After successful packaging, a push to `main` whose package version has no
existing tag prepares a **draft GitHub release** with the artifacts and verified
commit as its target. A draft is not a public release, and its version tag may
not exist until publication. A maintainer verifies the assets/checksums and
publishes the draft. The production Mac archive must come from the protected
Developer ID signing and notarization job; an unsigned Mac archive cannot reach
the draft-release step. Pull requests, ordinary tag-triggered runs,
and ordinary manual workflow runs do not take this release path.

`main` updates require a PR, the existing `verify` status, and resolved review
threads. There are no bypass actors; direct pushes, force pushes, and deletion
are blocked. The protected `releases/v-0-x` branch preserves 0.1.13 and refuses
updates/deletion. It is not a release-preparation branch.

For downloadable test builds without publication, manually run `verify.yml`
on a `release/*` branch with all options off. This includes Linux packages
alongside Windows and ad-hoc macOS builds. Artifacts expire after seven days.

To publish a branch preview without merging, use a prerelease package version
(such as `1.0.1-rc.1`), add its entry to `RELEASE_NOTES.md`, and manually run
`verify.yml` on `pre-release` with `branch_prerelease=true`. The normal checks and
Windows/macOS package jobs must pass first. The explicit branch path refuses
main/master, stable version numbers and existing tags. It publishes the exact
verified commit as a prerelease with installers and checksums, never as latest
stable. The main-branch release path remains unchanged.

[RELEASE_NOTES.md](../RELEASE_NOTES.md) is the maintained change history. The
workflow's generated commit list is supporting metadata; before publishing a
draft, use the matching maintained entry for its user-facing changes and keep
the download/platform instructions. Update the entry's publication status and
America/Chicago date only after the release is published.

`scripts/release.mjs` prepares a version-bump branch and pull request. Inspect
its `--dry-run` output before using it; local installer generation alone does
not create a release. That helper accepts stable `x.y.z` versions. For branch
previews use the manual workflow described above. Before promoting a preview
to main, set the intended stable version (for example,
`npm version 1.0.1 --no-git-tag-version`) in the reviewed release PR.

## Troubleshooting

Open the failing step first. Windows commands use `scripts/ci-run.ps1` to retain
the native exit code and stream logs to Actions and `ci-logs/`.
Failure-log uploads are best-effort; artifact storage quota may prevent uploads.

For local reproduction, follow [Contributing](../CONTRIBUTING.md), run the failing
npm script, and check CI configuration with:

```bash
node --test scripts/verify-ci-publishing.cjs scripts/verify-ci-artifacts.cjs
```

On Windows these CI script checks require PowerShell 7. Validate packaged resources
with `node scripts/check-release-payload.mjs --resources release/win-unpacked/resources`
(adjust the resources path for macOS or a custom output directory).
