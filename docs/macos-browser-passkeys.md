# Native browser passkeys on macOS

This is an opt-in build path for signed test candidates. Apple-authorized
signing and interactive sign-in remain unverified. The stock npm Electron
app and production release jobs stay on the ordinary runtime.

Nabsun uses the [Chromium macOS browser authenticator](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.169/device/fido/mac/icloud_keychain.mm)
through a patch to Electron 44.10.2. Chromium checks for Apple's browser
entitlement and macOS 13.5 or later. The patch connects explicit modal
WebAuthn requests in a visible tab of the focused window to the system
authenticator. macOS owns credential selection and user verification.
No site-specific JavaScript, credential forwarding or assistant tools are
involved. Conditional autofill and automatic passkey upgrades are out of scope.

Electron's [app passkeys option](https://www.electronjs.org/docs/latest/api/app#appconfigurewebauthnoptions-macos)
uses associated domains and requires cooperation from each website. For
third-party sites the app needs Apple's [browser entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential).

## Apple setup

In Apple Developer, open **Certificates, Identifiers & Profiles → Identifiers →
Nabsun → Capability Requests**. Check **Web Browser Public Key Credential
Requests**. If Apple shows **No Requests**, the organization Account Holder
can open the [macOS browser passkey request](https://developer.apple.com/contact/request/macos-browsers-passkeys/).
Use app name `Nabsun` and bundle ID `com.nabsun.app`. Review the WebAuthn and
iCloud Keychain requirements before submitting. The App Store URL and numeric
Apple ID are optional. After approval, enable the capability on the explicit
App ID and generate a Developer ID provisioning profile with
`com.apple.developer.web-browser.public-key-credential`. Keep the profile and
signing credentials outside the repository. Only the main app receives this
entitlement. Helpers use the existing inherited entitlements.

## Build a candidate

Use the [Electron macOS build prerequisites](https://www.electronjs.org/docs/latest/development/build-instructions-macos)
and [GN setup](https://www.electronjs.org/docs/latest/development/build-instructions-gn)
with full Xcode, depot_tools and a clean synced Electron v44.10.2 checkout
under Chromium's src directory. Check that `xcrun metal -v` succeeds. If the
component is missing, use `xcodebuild -downloadComponent MetalToolchain`.

Generate an official release GN output directory for the target architecture.
Use a separate output for each architecture. On Xcode 27.3, the pinned
Chromium linker rejects the SDK’s `arm64e.x1` target. These Apple silicon
settings use Apple’s linker with thin LTO disabled for that SDK. Disable
stripping to avoid a misaligned string table in Mantle.framework when Apple’s
linker reads the intermediate framework produced by LLVM strip.

```sh
(cd "$CHROMIUM_SRC" && gn gen out/Release --args='import("//electron/build/args/release.gn") target_cpu="arm64" symbol_level=0 use_lld=false use_thin_lto=false enable_stripping=false')
```

Keep the checkout and output on persistent storage so interrupted builds
can reuse completed work. The build defaults to three parallel jobs. Set
`NABSUN_PASSKEY_JOBS` to a positive integer to adjust for available memory.
From the Nabsun repository, with dependencies installed, run

```sh
node scripts/macos-passkeys.cjs build "$CHROMIUM_SRC" "$CHROMIUM_SRC/out/Release"
```

The script checks the Electron tag, applies the source patch, builds
`electron:electron_dist_zip`, writes an architecture and digest manifest next to the ZIP and
reverses the patch on exit. Keep the ZIP and manifest together. The manifest
detects mismatches. Use only outputs produced by a trusted builder.

In the protected signing environment, prepare the payload, icons and existing
Developer ID signing settings as for a normal macOS candidate. Expose both
paths to the build and verification steps. Example for Apple silicon

```sh
export NABSUN_PASSKEY_ELECTRON_ZIP="$CHROMIUM_SRC/out/Release/dist.zip"
export NABSUN_PASSKEY_PROFILE="$PRIVATE_DIR/Nabsun.provisionprofile"
node scripts/macos-passkeys.cjs check
npx electron-builder --mac dmg zip --arm64 --config electron-builder.macos-signed.cjs --publish never
bash scripts/verify-macos-signatures.sh "$MOUNT_DIR/Nabsun.app"
node scripts/smoke-macos-passkeys.cjs "$MOUNT_DIR/Nabsun.app"
```

Run the verification command on the mounted, notarized and stapled candidate
as in the signed job. Repeat with the x64 runtime and `--x64` for Intel.
When updating Electron, review and rebase the patch against the pinned
Chromium version before enabling this build path again.

## Signed test candidates in GitHub Actions

Use the existing protected `mac-signing` environment and standard Developer ID
and notarization settings from the [packaging guide](../.github/README-CICD.md#macos-signing).
Ordinary Developer ID credentials alone cannot grant the browser capability.

1. Build each runtime with the script above on a trusted Mac. Make each ZIP
   available to the corresponding runner at an HTTPS address. Do not put
   credentials in the URL.
2. In `mac-signing`, set `MAC_PASSKEY_ARM64_URL` and `MAC_PASSKEY_X64_URL`.
   Copy the contents of each trusted builder’s `dist.zip.passkeys.json` into
   `MAC_PASSKEY_ARM64_MANIFEST` and `MAC_PASSKEY_X64_MANIFEST` respectively.
   The pinned manifests must come from the builder independently of the download.
3. Store the base64-encoded approved Developer ID profile in the environment
   secret `MAC_PASSKEY_PROFILE_BASE64`. Never commit the profile or print it in logs.
4. Run `verify` manually on a reviewed branch with `mac_signed_candidate`
   and `mac_browser_passkeys` selected. Leave other release modes off.
   The job checks the runtime, patch, architecture and profile before signing.
   It checks the signed entitlement and embedded profile on the mounted DMG
   and extracted ZIP, then probes the extracted application before upload.

The probe opens a loopback page in a temporary profile and calls
`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`. An
unavailable result, browser exit or timeout fails the check. It never creates
or reads credentials. A successful probe establishes availability only.
The following checks require a person at the Mac with a test account.

## Required live checks before shipping

1. On an entitled Mac with a test passkey, open a controlled HTTPS site in a
   regular Nabsun tab. Check platform availability and complete registration
   and sign-in with the macOS sheet. Verify the site accepts the response.
2. With a test Google account and an existing passkey, complete sign-in inside
   the original tab. Confirm no Nabsun picker or external browser intervenes.
3. Cancel the system sheet and confirm the page regains control. Repeat with
   no matching credential. Check that no automatic prompt appears in a
   background tab or on a conditional autofill request.
4. Verify ordinary password sign-in, security keys and the existing help for
   explicit Google rejection pages. Record OS and build versions, excluding
   account information and sign-in URLs.
