# Nabsun 2.0.0 validation

## Scope

Prepared from the RC5 release branch on December 26, 2026. This record documents
local validation; it does not by itself certify signed release artifacts.

## Product fixes

- Linux update discovery selects the Debian installer, or the AppImage when
  running an AppImage. Asset presence and the release download URL are validated.
- Just browse is available before accepting AI use. It saves setup completion,
  closes the assistant, and leaves the acknowledgement unaccepted. Opening the
  assistant later requests acknowledgement; sending without it is blocked and
  the draft is preserved.
- Selecting another local model retains verified downloads. The provider uses
  the existing model until the selected model is verified. Failed, corrupt,
  cancelled, and disk-full replacement attempts preserve the working model.
  Both downloaded models remain available until explicitly removed. Keeping both
  requires approximately 3.4 GB for weights, plus the engine and application.

## Completed local checks

On macOS arm64 (Apple M4, 10 logical CPUs, 16 GiB RAM):

- TypeScript and production build.
- Model download regression suite, including replacement failure, cancellation,
  restart recovery, successful replacement, and switching back.
- Onboarding UI, language and layout checks.
- Update discovery and Settings UI checks, including Debian/AppImage selection.
- Assistant integration suite, including browsing before acknowledgement and
  hiding the assistant when setup is skipped.

The full `npm run verify` result and cross-platform checks are tracked on the
release pull request. Windows artifact-script tests require PowerShell; they
could not execute on this Mac and must pass in Windows CI.

## Local inference measurements

The pinned Qwen and Granite weights and engine were downloaded and verified.
The existing `local-latency` harness used a synthetic 6,000-character page, the
shipped context/thread settings, and the normal shaped browser-tool catalogue.
Other verification tests were running on this machine during measurement.

| Model | First output | Total turn | Answer |
| --- | ---: | ---: | --- |
| Qwen3 1.7B | 5.9 s | 6.2 s | Correctly identified option 5 and its link |
| IBM Granite 4.1 3B | 11.2 s | 12.0 s | Correctly identified option 5 and its handle |

Both models reported incremental prompt-processing progress. These are single
runs on one computer, not percentile latency measurements or evidence of broad
multi-step task reliability. Slower CPUs can take substantially longer. Local AI
remains described as best suited to short, simple tasks.

Reproduce after `npm run fetch:model -- --all-models` and `npm run build`:

```sh
NABSUN_REQUIRE_LOCAL=1 npm run verify:local
node dist/test/local-latency.js 6000 qwen
node dist/test/local-latency.js 6000 granite
```

## Stable publication gates

The production workflow must pass Windows, macOS, and Linux verification; build
and verify the signed Windows installers and signed/notarized Mac packages;
check Linux packages; and produce checksums and update metadata from the release
commit. Publish only the resulting complete release draft. A version bump or a
successful local build alone does not establish that 2.0.0 has shipped.
