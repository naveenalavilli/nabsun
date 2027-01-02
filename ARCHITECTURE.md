# Architecture

Nabsun embeds Chromium through Electron. The main process owns browser state,
assistant execution, credentials, and integrations. Web pages and the application
UI run in separate renderers.

This document describes the current source, including chat-scoped folder access, Office
editing, and hosted CLI task lifetimes. It distinguishes enforced boundaries
from remaining limitations. See the [README](README.md) for user instructions
and [Security](SECURITY.md) for the threat model.

## Process boundaries

| Component | Responsibility |
| --- | --- |
| Main process | Tabs, stores, agent loop, approvals, providers, and child processes |
| Shell renderer | Toolbar, settings, chat, and integration controls |
| Overlay renderer | Omnibox and command palette |
| Tab renderers | Sandboxed web pages with no Node integration |
| Page bridge | Structured page tools in an isolated JavaScript world |
| MCP bridge | Authenticated loopback access for external agents |
| Parser and Office workers | Bounded document parsing and Office package transformations |
| Native children | Local inference, hosted CLIs, approved integrations, and offline Whisper dictation |

```mermaid
flowchart TB
  UI[Shell and detached assistant] --> IPC[Validated UI IPC]
  IPC --> Main[Main process: tabs, stores, agent]
  External[External MCP client] --> HTTP[Authenticated loopback bridge]
  HTTP --> Agent[Shared agent execution path]
  Main --> Agent
  Agent --> Gate[Policy, approvals, audit, cancellation]
  Gate --> Page[Isolated page bridge and trusted input]
  Page --> Tabs[Sandboxed Chromium tab renderers]
  Gate --> Files[Chat-scoped local folder store]
  Files --> Workers[Document and Office workers]
  Agent --> Providers[Local, API, or connected account provider]
```

These are application boundaries, not an OS sandbox around every child process.
Approved native integrations and provider CLIs retain capabilities outside
Nabsun's browser tools.

Shell IPC accepts only the expected UI contents, main frame, and local document.
Overlays have a smaller channel allowlist. UI navigation and new windows are
blocked so privileged preloads cannot follow a web navigation.

Each tab uses a `WebContentsView`. Overlays and extension popups use separate
views above the page; toolbar rows reduce the page rectangle. Detach overlays
when closed, and keep clickable controls outside draggable window regions.

Settings and onboarding fill the browser content area. The assistant can be
attached or hosted in a separate window; its text zoom is independent of page
zoom. Queued follow-ups belong to the chat, survive view changes, and are
memory-only. Stop clears that chat's queue as well as cancelling active work.
The toolbar exposes a labeled Assistant button. The panel starts open for new
profiles, stays available after skipping setup, and remembers when users hide
it. Settings keeps assistant activity, feedback, and About within the same
workspace. About loads runtime versions and local paths over privileged UI IPC
when the user opens Technical details.

Internal `nabsun://` pages are registered on the persistent tab session.
Chrome extensions also load into that session and are restored from settings.

Website zoom uses isolated per-tab zoom. The tab handles Electron's
`zoom-changed` event. A passive page preload covers hosts that do not emit
that event, and lets websites consume the gesture. The tab coalesces the
two input paths so one gesture does not zoom twice. Password and selection
helpers run only in the main frame.

Saved workspaces and scheduled tasks use profile-local JSON stores. A saved
workspace holds an ordered list of website URLs and titles. The scheduler runs
one task at a time and preserves due tasks through consecutive active runs.
It uses a five-minute grace period, including after startup, and advances
recurring schedules after a missed run. A scheduled chat is pinned to its own tab and
starting origin. It uses a restricted browser tool list under a fixed time
and step budget, with explicit approval required for actions that can change
the page.

The top-left New Tab shortcuts open bundled offline desk and games pages. To-dos
and notes use page storage. `CalendarStore` migrates Calendar entries into a shared
local JSON store used by the desk, assistant tools, and reminder view. Timed entries
become due 15 minutes before their local time; date-only entries use 09:00. A
15-second scheduler checks while the app runs, and overdue alerts appear on launch.
Snooze stores a new deadline 10 minutes ahead; dismissal persists across restarts.
Individual malformed rows are retained in `rejectedEntries`. A durable acknowledged
count lets the Calendar page dismiss the recovery notice without deleting those
rows, while later malformed rows trigger a new notice. Local-time repair guidance
is limited to undismissed entries.

## Interface languages

`src/shared/interfaceLanguage.ts` defines the supported interface and assistant reply
languages. Settings validate both choices independently. The assistant receives
the English name of the preferred reply language. The shell shows native names.
`src/shared/interfaceMessages.ts` maps English source labels to translations.
Use `interfaceText` for native menus and dialogs, and `t` for dynamic shell labels.
Restrict `translateUI` to app-owned controls. Keep filenames, passwords, page
content, and other user data outside translated regions. Format values after
translating the template. Run `npm run verify:onboarding` to check message
coverage, placeholders and layout in each language.

## Page tools

`src/page/agent-bridge.ts` produces an accessibility-derived page outline.
Actionable elements receive opaque references containing a per-document token.
Tools reject stale references and changed element identities instead of silently
acting on a different target.

The normal cycle is snapshot, action, then a fresh snapshot. Structured tools
cover reading, clicking, typing, selecting, scrolling, and extraction.
Input tools use serialized CDP mouse and keyboard operations with hit testing,
cancellation and credential checks. Date/time, multi-select and ambiguous macOS
dropdown compatibility fallbacks are disclosed. Frame routing supplies isolated child-document refs and
maps pointer positions through the embedding frame; open shadow roots are included.
`browser_evaluate` permits page JavaScript and is classified as dangerous.

Password and one-time-code fields are excluded from structured credential
entry and value extraction. This is not a security boundary against arbitrary
page JavaScript or a trusted native plugin.

## Agent execution

`Agent.send` persists the user message, builds provider context, streams a
response, and dispatches requested tools until completion, cancellation, or the
step limit. Volatile page context belongs in the user turn; the system prompt
remains stable for caching.

Important invariants:

- Every tool call receives a result, including failures and denials.
- Tool intent and outcome pass through the action journal. Chat transcripts
  are persisted separately, including delegated tool results and stop reasons.
- A run owns its cancellation controller and tab selection.
- The target is captured before approval and checked again before dispatch.
- Mutating handlers recheck cancellation immediately before side effects.
- Only tools offered to the provider may be dispatched.

The in-app assistant follows the user's selected tab. External clients retain
their own tab selection across calls. Stop cancels active runs and releases
pending approvals and questions. Cancellation cannot undo a completed action.

`SessionStore` retains unwritten conversation state after a failed save so a
later successful save can repair history. This best-effort conversation storage
is distinct from the fail-closed action journal. A crash can leave an intent
without an outcome; that means uncertainty, not permission to repeat an action.

Hosted interactive Codex, Claude, and Copilot turns receive a 30-minute default deadline and
a shared 100-action budget for Nabsun tools. Explicit workflow budgets are
capped at five minutes and at most 100 actions. Configured agent-step and
context limits still apply. Ordinary interactive CLI turns do not receive an
implicit cumulative token cap; explicit workflow token budgets and provider
quotas still apply. Unreported CLI-internal work is outside host token accounting.

`interruption.ts` distinguishes user Stop, time limits, and other interruptions.
Explanations are stored with the conversation rather than displayed only
transiently. Disconnecting a folder cancels its owning chat's work; stopping a
turn does not revoke explicit chat-session tool grants.

## Approvals

| Risk | Examples | Default |
| --- | --- | --- |
| `safe` | Read, snapshot, extract | Automatic |
| `write` | Click, type, navigate | Ask |
| `dangerous` | Page JavaScript, destructive MCP tools | Ask |

The sidebar and external MCP bridge use the same `ApprovalManager`.
Approval mode is an explicit persisted choice: Ask, routine actions, or Full
access. Full access needs UI confirmation, is journaled as `full-access`, and
can waive tool prompts for chat and external callers. It cannot bypass a host
policy denial/required prompt, credential guards, or local folder capabilities.
Changing modes through trusted settings clears earlier task/site/session grants.
Configuration imports cannot select Full access or accept the first-use agreement.
Completed approval notes have a separate display preference, off by default;
pending requests and denied decisions remain visible, and auditing is unchanged.
Global per-tool grants are revoked during migration. New grants apply once,
to a task and origin, or to a tool and origin for 24 hours. An explicit,
unchecked chat-session checkbox can also grant a tool/source pair across sites
and subsequent turns in that chat. These grants live only in memory and can be
revoked from the conversation. They end on chat deletion or app shutdown;
Stop keeps them available for the next turn.

Policy is checked before approval and again before dispatch. Without Full
access or an explicit chat-session grant, uploads, arbitrary page JavaScript, Enter/Return
key actions and detected cross-origin submissions force individual approval.
A session grant can cover these tools, but cannot override host policy or
credential guards. Unbound external clients have no chat-session grant scope.

Folder capabilities are a separate requirement. Auto-allowing a file tool cannot
issue a folder grant or upgrade its read-only mode. Browser/site automatic-write
choices do not authorize local file writes. MCP annotations affect classification:
destructive tools are dangerous, read-only tools are safe, and unspecified tools
are write. Trust the server before enabling it.

## Providers and account connections

Providers normalize streaming text, reasoning, tool calls, usage, and stop events.
Adapters support Anthropic, OpenAI, Ollama, optional local AI, and delegated
Codex, Claude Code, and GitHub Copilot.

The local adapter can start the included `llama-server` as the user writes a draft.
An unused warm-up expires 45 seconds after the engine is ready or the latest
throttled typing update, whichever is later. Sending a prompt starts or joins the
same load while the agent reads the page. The server is reused across Local AI turns
and unloads when another assistant is selected and active Local AI tasks finish.
On Unix, an unresponsive engine is force-stopped after a short shutdown grace period.
The engine serves IBM Granite 4.1 3B over authenticated loopback. The download
manager resumes partial downloads and verifies the exact file size and SHA-256
before use. Removing a running model waits for the engine to exit. A custom
model path overrides Granite. Changes to advanced Local AI settings apply the next time
the engine is used after active chats and repair batches finish. With automatic
threads on Windows and Linux, Granite can use more threads to process the prompt
while keeping its default for generating the reply. The embedded engine starts
with a shorter page outline in small-context chats. Tools can retrieve more of the
page when needed. The Assistant shows prompt-processing progress from llama.cpp,
and the stall timer resets only when the engine makes progress. Release verification
checks that Granite calls a browser tool and measures a cold reply against a
longer page on Linux.

Codex and Claude Code delegate their internal loop and expose Nabsun through MCP.
Prompts travel over stdin. Launcher resolution supports native binaries, npm
shims, and Unix symlinks without passing user prompts through a shell.
Codex turns replay bounded conversation context; CLI tool calls still enter
Nabsun's approval path.

The Codex browser MCP server is optional at CLI startup. If Codex reports
that the Nabsun server failed to start but the turn succeeds, the provider
emits a notice with a shortcut to Assistants. Text-only chat can continue
while browser controls are unavailable. A failed CLI turn still surfaces an
error.

In-app Codex turns use a dedicated `nabsun_internal` MCP server name. The
child CLI invocation disables the external `nabsun` entry so its saved
configuration cannot override the active chat's bridge credentials. This
does not edit the user's saved Codex configuration.

Each hosted CLI stream gets an opaque browser capability bound to the real chat
run, instead of selecting a run using a client-supplied id. Delegated browser
actions share approval, auditing and per-action transcript persistence. Completion,
Stop and time limits revoke the capability. Browser action and time limits are
host-enforced; CLI-internal token accounting remains dependent on reported usage.

Delegated calls are serialized through the owning run and filtered against its
offered tools. Local file operations use the host-owned chat scope; an external
caller cannot claim those rights by choosing a client identifier. Credentials
expire with the remaining task deadline rather than a separate five-minute
window. Stream termination revokes access, including pending delegated work.

Account setup is separate from conversation execution:

- `nativeCli.ts` downloads official installer scripts from allowed HTTPS hosts,
  validates redirects and size limits, and supports cancellation.
- `codexLogin.ts` handles Codex app-server login messages.
- `cliAccounts.ts` coordinates installation, sign-in, status, repair, and logout.
- The selected executable is updated only after it starts successfully.
- Cancel/retry and sign-out/sign-in wait for preceding process cleanup.

Existing CLI credentials are reused. Nabsun opens validated provider login URLs;
Claude Code may also open the system browser. Provider credentials stay in the
CLI's store. Signing out affects other uses of that same CLI account.

## Integrations and storage

External clients spawn `dist/bin/nabsun-mcp.js`, which forwards requests to a
loopback HTTP bridge using a per-launch bearer token. The standalone MCP bundle
is unpacked from `app.asar` so it can run as a child process.

Plugins execute CommonJS code in a separate Node permission-restricted process.
Approved source is staged separately, and page helpers reenter the shared agent
gate. Exact source pins require renewed review after edits. Configured MCP
servers remain trusted child processes with an explicit environment allowlist,
configuration/source fingerprints and process-tree cancellation. Their filesystem
and network access are not restricted by a complete OS sandbox. Dynamic package
runners are refused because their downloaded content is not pinned by this path.
Unpacked Chrome extensions have partial Electron API compatibility.

## Local folders and Office documents

Attachments and approved folders have different authority and storage:

| Access path | Authority and storage |
| --- | --- |
| Chat attachment | The user attaches a file; Nabsun keeps an integrity-checked copy addressed by an opaque chat-owned ID |
| Approved local folder | A native picker and confirmation issue an in-memory folder ID and read/read-write mode; operations work on original files |
| Hosted CLI task | Uses the owning chat's capabilities through its temporary task bridge |
| Standalone external MCP client | Cannot claim another chat's folder or attachment scope |

`LocalFolderStore` accepts relative paths within a host-issued grant. It rejects
drive roots, traversal, alternate streams, reserved names, links/junctions,
hard-linked regular files, and protected Nabsun profile/backup/staging paths.
Operations recheck the approved root's identity. Reads and copies are bounded
to 20 MB; text writes to 2 MB. A chat can have up to ten approved folders.
Disconnect, chat deletion, and shutdown revoke access. Disconnect also cancels
active and queued work. Late consent cannot grant access to a stopped/deleted task.

Edits require the current SHA-256 content hash. The store serializes operations,
checks file identity/version, keeps an original backup under `.nabsun-backups`,
and stages replacement bytes before committing them. New destinations must not
already exist. Copy/move preserves bytes; append preserves the existing text.
Trash backs up and invokes the OS Trash/Recycle Bin API for one regular file,
with no permanent-delete fallback. These tools do not execute shell commands
or automate desktop applications.

```mermaid
flowchart LR
  User[User chooses folder and access mode] --> Grant[Chat-owned folder capability]
  Tool[Local file tool] --> Gate[Policy, approval, audit]
  Gate --> Check[Grant, path, revision and cancellation checks]
  Grant --> Check
  Check --> Transform[Text operation or bounded Office worker]
  Transform --> Commit[Revalidate, back up, stage and commit]
  Commit --> Result[Tool result and journal outcome]
```

Office tools transform actual `.docx`/`.xlsx` packages using `runOffice` and
`officeWorker.ts`. The worker has a 25-second deadline, a 256 MB JavaScript heap
limit, and no native addons. ZIP validation bounds package/member sizes and
member counts. XML parsing refuses DTD/entities; archives are not extracted to
disk and external Office relationships are not followed.

- Word creation supports paragraphs and headings. Editing replaces exact body
  text, including text across formatting runs within a paragraph, or appends
  paragraphs. Fields, tracked changes and unsupported structures are refused.
- Excel creation supports named sheets and rows. Editing updates up to 500
  individual cells on a named sheet. Formulas are explicit objects using a
  supported function subset; strings beginning with `=` remain literal text.
  Nabsun does not calculate formulas. Excel recalculates on open unless the
  document's existing manual calculation mode applies.
- Unchanged package parts retain their bytes. Encrypted, macro/ActiveX,
  protected and signed-document edits are refused; old `.doc`/`.xls` formats
  and advanced structural editing are unsupported.

Parsing does not itself authorize a write: the main process still performs
revision, access, backup and cancellation checks before committing returned
bytes. Node path-based commits do not eliminate races against hostile local
programs running as the same OS user. Revocation does not erase content already
shared with a provider or saved in chat.

## Attachments, workflows, voice, and persistence

Chat attachments use opaque, chat-owned ids and integrity-checked copied bytes.
Text, table and PDF parsing runs in a bounded worker; supported images are
normalized for previews and vision models. Datasets, versioned workflows and
batch checkpoints live in separate stores. Replay checks postconditions and
pauses uncertain rows for review instead of automatically repeating a submission.
Browser-only workflow recording refuses tasks that modify local files; it does
not save chat folder capabilities into a reusable workflow.

`AuditSink` records action intent and result before and after the shared action
path. The default local sink uses a daily hash chain and durable checkpoint,
redacts values to fingerprints and blocks further actions after recording failure.
Its viewer/export is available only to trusted application UI.

The assistant microphone starts a main-process-owned recording lease without an
app confirmation dialog. System microphone permission remains required. An
AudioWorklet captures bounded 16 kHz PCM in memory and supplies live amplitude
levels for the waveform. The mic becomes a Stop control; finishing sends PCM to
the bundled whisper.cpp child over stdin. Whisper Base Q5_1 runs locally in English.
The draft receives the result without automatic submission or a completion banner.
Capture readiness starts the recording deadline independently of permission delay.
Cancellation, chat ownership, and generation checks reject late results. No system
speech service, meeting-tab capture, audio file, or remote transcription is used.

New profiles show a versioned, unchecked usage acknowledgement before onboarding.
Acceptance is saved durably before the guide opens; save failure leaves it
retryable. Existing-profile migration marks the new first-use screen as not
required without claiming acceptance. The workspace prevents Escape/close from
dismissing an unaccepted first-use screen; exiting the application is available.

Onboarding offers ChatGPT, Claude, GitHub Copilot, local AI, company-hosted AI, and browsing
without setup. The company AI choice opens connection guidance under Assistant
choice without changing the active provider. Company endpoints use the existing
OpenAI-compatible API and Ollama adapters. The local model download is optional
and verified before use. Its setup and Settings copy describe the performance
tradeoff without treating a fixed hardware specification as a requirement.

The welcome screen and Settings share the same import dialog. The main process
discovers profiles and gives the renderer identifiers, browser names and
profile names. Each scan immediately replaces the calling renderer’s profile
map. A late result from a previous scan cannot change the current selection.
The main process resolves the selected identifier or opens a native folder
picker. A worker reads the requested bookmarks, history and tabs. The main
process merges bookmarks and history and saves tabs as workspaces. HTML
bookmarks and CSV passwords use separate native file pickers. The password
importer groups rows by origin and username, preserves existing logins and
skips ambiguous new logins. Only counts of additions, duplicates, conflicting
rows and invalid rows cross IPC. The dialog retains browser results when the
user continues to passwords. The password manager uses the same summary.

GitHub Copilot uses the Copilot SDK and GitHub device sign-in. Nabsun remembers
the selected account ID in its profile, while the SDK manages credentials.
Copilot sessions offer only the current Nabsun tool list. Each invocation
returns to the same host approval and action policy used by chat, and the
session is closed after the turn. Assistant choice in Settings shows the
configured provider and model.

Settings, chats, history, bookmarks, and plugins live under the application
profile. API keys use Electron `safeStorage`; without secure storage they stay
in memory. Password saving requires secure storage and autofill matches the
complete origin. Optional `soul.md` context is restricted to local providers
by default. See [Security](SECURITY.md) for details.

## Feedback and crash reporting

**Help → Send feedback** and the link under **About Nabsun** open the feedback
category inside Settings. The main process validates the category and field
lengths and submits the message and optional reply email to
`https://nabsun.com/api/feedback`. The desktop form starts with app version
and operating system selected. The main process adds these fields only when
the checkbox is selected at submission. The form keeps the draft if delivery
cannot be confirmed. The website form uses the same endpoint.

**Help → Automatic crash reports** stores an explicit opt-in in the local
profile. With consent enabled, the Electron main process sends the app
version, platform, and reason when a renderer crashes, runs out of memory, or
exits abnormally. It records at most one event per minute and keeps up to 20
unsent reports in the profile for up to seven days while the app is running.
Each request has a five-second timeout. Temporary failures retry after a delay,
including after restart. A random identifier per report lets the server
acknowledge retries without recording duplicates. Reports omit memory dumps,
URLs, files, and chat content. This hook does not cover main-process crashes.
Turning off consent cancels active delivery and clears unsent reports.

The HTTPS function in the website repository validates submissions and writes
accepted reports to the private Firestore `desktopFeedback` collection.
Feedback and crash reports have separate daily quotas. Records are eligible
for automatic deletion after 90 days. The desktop app and web form do not
have direct database access. See the [privacy notice](PRIVACY.md) for what
users share.

## Source map

| Path | Contents |
| --- | --- |
| [`src/main/appWindow.ts`](src/main/appWindow.ts), [`tabs.ts`](src/main/tabs.ts) | View layout and tab lifecycle |
| [`src/main/ipc.ts`](src/main/ipc.ts), [`uiSecurity.ts`](src/main/uiSecurity.ts) | UI IPC and sender validation |
| [Import dialog](src/renderer/shell/browserImport.ts), [profile discovery](src/main/browserImport.ts), [profile reader](src/main/browserProfileReader.ts) | Guided browser imports and worker execution |
| [`src/main/ai/`](src/main/ai/) | Runs, providers, tools, approvals, and chat persistence |
| [`src/main/bridge/`](src/main/bridge/) | External-agent HTTP bridge |
| [`src/main/localFiles.ts`](src/main/localFiles.ts), [`ai/tools/localFiles.ts`](src/main/ai/tools/localFiles.ts) | Folder capabilities, guarded disk operations, and local tool schemas |
| [`src/main/office.ts`](src/main/office.ts), [`officeWorker.ts`](src/main/officeWorker.ts), [`office/`](src/main/office/) | Worker lifecycle and DOCX/XLSX package transformations |
| [`src/main/files.ts`](src/main/files.ts), [`fileParser.ts`](src/main/fileParser.ts) | Chat attachments, previews, and bounded parsing |
| [`src/main/data/`](src/main/data/) | Datasets, workflows, batches, replay, and checkpoints |
| [`src/main/voice.ts`](src/main/voice.ts), [`sitePermissions.ts`](src/main/sitePermissions.ts) | Chat dictation and website device permissions |
| [`src/main/frameBridge.ts`](src/main/frameBridge.ts), [`trustedInput.ts`](src/main/trustedInput.ts) | Child-frame routing and serialized native input |
| [`src/main/integrations/`](src/main/integrations/) | CLI accounts, plugins, MCP, and Chrome extensions |
| [`src/page/`](src/page/), [`src/preload/`](src/preload/) | Page tools and isolated renderer bridges |
| [`src/renderer/`](src/renderer/) | Application UI |
| [`src/shared/`](src/shared/) | Shared types and IPC contracts |
| [`src/test/`](src/test/), `scripts/verify-*` | Automated checks |

## Build and verification

esbuild produces main/preload bundles, renderer assets, an injected page bridge,
and the standalone MCP server. electron-builder packages the app with the native
inference engine, Whisper speech engine/weights, and licenses while excluding optional
assistant-model GGUF weights. Engine manifests record platform, architecture,
file hashes, and library links; packaging also probes native startup.

Use the [contributor guide](CONTRIBUTING.md) for local commands and the
[CI guide](.github/README-CICD.md) for platform checks and release gates.
The [macOS passkey candidate](docs/macos-browser-passkeys.md) requires a
patched runtime and Apple approval. Standard builds do not enable it.

The 2.1.0 release candidates provide Windows x64 setup, Apple silicon and Intel
Mac ZIPs, Linux x64 `.deb` and AppImage packages, and checksums. These previews
are unsigned distributions; Mac previews use ad-hoc signing without Developer ID
or notarization. Production release jobs use protected signing gates. Platform
CI is not a substitute for trusted publisher signing, physical-device testing,
or a security audit.

`main` requires PRs, the existing `verify` check, and resolved review threads,
with no bypass actors. Direct updates, force pushes, and deletion are blocked.
The separate `releases/v-0-x` branch preserves 0.1.13 and is frozen against
updates and deletion. Changes to documentation also follow the PR path.

## Remaining limitations

- Bundled-model task planning has failed diagnostic form attempts; full model
  evaluation, constrained grounding and measured tier/token improvements remain open.
- Host limits cover delegated browser tools; CLI-internal unreported tokens and
  native process capabilities are not strictly constrained by these limits.
- Closed shadow roots and broader nested-frame cases still need coverage.
- Journal concurrency/export edge cases and external-client run lifecycles need
  wider verification; the local hash chain is not a central enterprise audit service.
- Interrupted actions do not have general postcondition-based reconciliation.
- Plugins and MCP servers are trusted native code.
- There is no managed enterprise policy. Automatic updates are limited to eligible
  packaged stable Windows/macOS builds with a validated embedded update feed;
  prereleases, source runs, portable Windows builds, and Linux use manual updates.
- Multiple regular profiles, slim distribution and cross-platform release certification
  remain incomplete. See the [verification record](docs/improvement-status.md).

Prompt injection remains a risk even with approval controls. See the
[security model](SECURITY.md).
