# Contributing

Start with the [README](README.md) for installation and the
[architecture guide](ARCHITECTURE.md) for code structure.

## Contribution terms

Read the [Nabsun Community License 1.0](LICENSE) before submitting code.
You may fork the project on GitHub and send pull requests. You keep ownership
of your contributions. Under section 5, you grant the maintainer permission
to include and sublicense them in Nabsun under community or commercial terms.
Submit only work you have the right to contribute and preserve third-party
notices. For licensing questions, email code@naveenalavilli.dev.

## Local setup

Use Node.js 22 (the CI version), npm, CMake, and a C++ compiler. Whisper
source builds use Xcode Command Line Tools on macOS, Visual Studio C++ build
tools on Windows, or a C++ toolchain on Linux:

```bash
npm ci
npm run fetch:model
npm run dev
```

Run `npm run setup` if Electron was not downloaded during installation.
Development model setup verifies pinned downloads so inference tests can run and
invokes `fetch:voice` to build the pinned Whisper engine and fetch its verified
Base weights. Run `npm run fetch:voice` separately to repair or prepare only the
speech payload; `NABSUN_CMAKE` can specify an absolute CMake executable path.
Release builds include the local inference engine but download assistant-model
weights only after a user opts into Local AI. Whisper speech weights are bundled.
The published Linux x64 packages target Ubuntu 24.04.

Use the npm launch scripts. They clear an inherited `ELECTRON_RUN_AS_NODE`,
which can otherwise make Electron exit without opening a window.

## Validate changes

Create a working branch from current `main` and submit a pull request. `main`
blocks direct pushes, force pushes, and deletion, with no bypass exceptions.
The existing `verify` status must pass and review conversations must be resolved.
A separate reviewer's approval is optional for the current solo-maintainer
workflow; a PR is still mandatory. Keep the branch current with `main`.

`releases/v-0-x` is a frozen archive of **0.1.13**, not a development or PR target.
Its rules block updates and deletion. Published versions are recorded in
[RELEASE_NOTES.md](RELEASE_NOTES.md).

```bash
npm run typecheck
npm run verify
```

The suite covers browser behavior, page tools, agent approvals, MCP, CLI
connections, regressions, and local inference. Run
`npm run fetch:model` before strict local verification.
`NABSUN_REQUIRE_LOCAL=1 npm run verify:local` requires the pinned Granite
weights and the inference engine. Run `node dist/test/local-latency.js 8000`
after building to measure a cold start with a longer page prompt.
`NABSUN_REQUIRE_VOICE=1 npm run verify:voice` requires actual bundled Whisper
inference in addition to voice UI, capture, and permission tests.
Ordinary checks require no cloud account and do not spend provider quota.

For Windows desktop notifications in a source run, pin the Electron executable
from `node_modules/electron/dist/electron.exe` to Start. The source run uses that
executable's path as its notification identity. [Electron's Windows notification setup](https://www.electronjs.org/docs/latest/tutorial/notifications#platform-considerations)

Add a focused regression check for behavioral fixes. Documentation-only changes
need link and command checks, not the application test suite.

`npm run verify:connections:native` is separate: it runs the official Codex and
Claude Code installers and checks their authentication interfaces. It requires
network access and changes installed CLIs; it does not start OAuth or sign out.
Live provider tests are opt-in and may use account quota.
Run `npm run verify:copilot` to check the embedded Copilot runtime and its
Nabsun tool allowlist without signing in or using account quota.
After packaging, run `npm run verify:copilot -- --packaged=<resources-directory>`
to exercise the SDK and native runtime from the built app.

## Code conventions

### Usability

Nabsun's primary audience is general browser users, including people trying
an AI assistant for the first time.

- Use plain language and familiar browser actions in everyday screens.
- Offer one recommended starting path; keep account connections optional and
  technical configuration behind clearly marked advanced controls.
- Make examples editable and require an explicit Send. Keep Stop and the
  browse-only path easy to find, and explain when page content is shared.
- Keep developer tooling in the Developer menu and shortcuts, rather than
  adding it to the everyday toolbar. Preserve advanced features for those who need them.
- Check the first-use choices on small windows, and check keyboard access,
  zoom, and light/dark themes when changing the interface.

### Implementation

- Keep `src/shared/` independent of Electron and Node runtime imports.
- Render untrusted content as text or safe DOM nodes, never raw HTML.
- Declare each tool's risk and preserve approval, target validation, and cancellation.
- Keep privileged IPC behind the trusted sender checks in `uiSecurity.ts`.
- Preserve UTF-8 when editing files.
- Keep pull requests focused; describe the behavior change and relevant validation.

Read [Security](SECURITY.md) before changing credentials, permissions, IPC,
plugins, or the external-agent bridge.

## Packaging

See [Build installers](README.md#build-installers) and the [CI guide](.github/README-CICD.md).
Build macOS artifacts on a Mac matching the target architecture. Preview releases
include Windows x64 setup, Apple silicon and Intel Mac ZIPs, and Linux x64 `.deb`
and AppImage packages. Intel Mac builds require macOS 13 or later; Linux targets
Ubuntu 24.04. CI verifies both Mac architectures and Linux package payloads.
Previews are unsigned distributions (Mac previews use ad-hoc signing without
Developer ID or notarization). Production signing follows the protected Windows
and macOS workflows described in the CI guide; do not infer signing from a version
number alone.

Local packages do not publish a release. For a preview, set a unique version
such as `2.1.0-rc.5` in the package manifest and lockfile, add its release
notes, and push `pre-release`. Pushes run CI. To publish, manually run
**verify** on `pre-release` with **Publish a verified prerelease from pre-release**
enabled.
Share the resulting GitHub prerelease link with testers. Stable update checks
skip prereleases.

To promote an accepted candidate, bump the manifest and lockfile to the stable
version, add the matching release notes, and merge to `main`. CI rebuilds and
verifies signed packages for a stable draft. Review and publish that draft on
GitHub when it is ready.

Maintain user-facing changes in [RELEASE_NOTES.md](RELEASE_NOTES.md). A version
bump should include its matching entry. Before publishing a GitHub draft, copy
that entry into the release description, retaining download/platform instructions.
Mark it published only after publication, using the actual date in America/Chicago.
