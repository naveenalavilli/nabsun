# Code signing policy

Updated December 1, 2026.

## Current status

Nabsun v1.0.7 is the first public release produced by the protected production
signing workflows. Its Windows setup, portable executable, application and
packaged executable code are Authenticode signed and timestamped through
Microsoft Artifact Signing. Its macOS DMG and ZIP contain a Developer ID-signed,
Apple-notarized application, and the DMG carries a stapled notarization ticket.

Only a release explicitly identifying its verified signing status should be
treated as signed. Verify the downloaded file's signature and checksums. Windows
SmartScreen and managed-device policies can still warn about a signed download.

## Maintainer roles

- Author and reviewer: [Naveen Alavilli](https://github.com/naveenalavilli).
- Release/signing approver: Naveen Alavilli.

Nabsun currently has one maintainer. Maintainer accounts involved in signing
must use MFA. Main updates
go through pull requests and required checks; signing permission must be limited
to reviewed source and protected CI environments. Signing requests require manual
release approval. Secrets and signing credentials must not appear in source,
logs, artifacts or contributor pull-request environments.

## Windows signing scope

The Microsoft Artifact Signing production job builds and signs the application,
generated setup and portable executables, and packaged DLLs through
electron-builder. The Azure signer receives only digests; its certificate and
private key are not exported to the build runner. Upstream signatures must be
preserved and must not be represented as Nabsun's own code.

Signed builds must pass regression checks, packaged-resource checks, exact
certificate-subject and timestamp verification, and Authenticode checks for the
expected application and installer files. Checksums are calculated after signing.
Production releases consume those verified artifacts and cannot rebuild unsigned
replacements.

The macOS production job verifies the Developer ID identity and team, hardened
runtime, notarization acceptance, stapled tickets, Gatekeeper assessment,
packaged payload and application startup before upload.

## Signing identity

The Windows workflow uses a dedicated Microsoft Entra application with a GitHub
OIDC federated credential restricted to the repository's protected
`windows-signing` environment. Its Azure role is limited to **Artifact Signing
Certificate Profile Signer** on the intended profile or account. CI checks the
exact certificate subject; Windows identifies the publisher as **A2 Techify
LLC**.

## Privacy and reporting

See the [privacy notice](PRIVACY.md) and [security documentation](SECURITY.md) for
local storage, network connections and optional cloud services. Report a suspicious
release privately to code@naveenalavilli.dev or through GitHub's private security
reporting option if available. Include the release URL and SHA256 digest, without
sharing credentials or private files.

## Browser passkeys on macOS

The [native passkey candidate guide](docs/macos-browser-passkeys.md) covers
Apple approval, the patched runtime, signing and live tests. Existing release
builds do not enable this experimental capability.
