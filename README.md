# Nabsun

[Privacy notice](PRIVACY.md) · [Code signing policy](CODE_SIGNING.md)

**An AI browser for getting things done across your tabs and files.** Find
information, prepare forms, create a Word document, or update an Excel sheet.
Choose the access, review the work, and use Stop whenever you need to.

Get the [latest stable release](https://github.com/naveenalavilli/nabsun/releases/latest),
with Windows x64, Linux x64, and Mac downloads for Apple silicon and Intel.
Nabsun is free for personal, educational and internal business use.
Optional online AI services may require an account and charge fees.

## License

This source-available version uses the [Nabsun Community License 1.0](LICENSE).
You may inspect and audit the code, make private modifications and
[contribute changes](CONTRIBUTING.md). For redistribution, resale, rebranding,
use of Nabsun code in a competing product or a hosted commercial browser
service, [request written permission](mailto:code@naveenalavilli.dev).

The license included with your version governs that copy. [Version 2.1.0](https://github.com/naveenalavilli/nabsun/blob/v2.1.0/LICENSE)
and earlier copies distributed under MIT retain those terms.
[Third-party components](THIRD-PARTY-NOTICES.md) keep their own licenses.

[Website](https://nabsun.com) · [Downloads](https://github.com/naveenalavilli/nabsun/releases/latest) · [Release notes](RELEASE_NOTES.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

[![Watch the Nabsun demo on YouTube](https://i.ytimg.com/vi/1ndklqMNMK0/hqdefault.jpg)](https://www.youtube.com/watch?v=1ndklqMNMK0)

## Install

Get the stable build for your platform from [GitHub Releases](https://github.com/naveenalavilli/nabsun/releases/latest).

- **Windows x64:** choose `Nabsun-<version>-x64-setup.exe` to install, or
  `Nabsun-<version>-portable.exe` to run without installing.
- **Mac with Apple silicon:** choose `Nabsun-<version>-arm64.dmg`.
- **Mac with Intel:** choose `Nabsun-<version>-x64.dmg`. Both Mac builds require
  macOS 13 Ventura or later.
- **Linux x64:** choose `Nabsun-<version>-linux-amd64.deb` or `Nabsun-<version>-linux-x86_64.AppImage`. Both are tested on Ubuntu 24.04.

### Release candidates

Choose a release marked **Pre-release** to test an upcoming version. On Windows,
run the x64 setup installer. On Mac, unzip the archive for your chip and move
**Nabsun.app** to **Applications**. On Linux, follow the same `.deb` or AppImage
steps as for the stable build. Compare the preview download
with `SHA256SUMS.txt` before opening it. [Browse GitHub releases](https://github.com/naveenalavilli/nabsun/releases)

### Windows

1. Open the downloaded setup file and follow the installer.
2. Open **Nabsun** from the Start menu. The portable build opens directly.

Stable Windows installers are Authenticode signed. If a managed computer blocks
installation, contact your administrator.

### Mac

1. Check **Apple menu > About This Mac** for an Apple chip or Intel processor.
2. Open the matching DMG and drag **Nabsun.app** to **Applications**.
3. Open **Nabsun** from **Applications**.

Stable Mac installers are Developer ID signed and Apple-notarized.

### Linux

Open the `.deb` with your package installer or install it with `sudo apt install ./Nabsun-<version>-linux-amd64.deb` from the download folder. For the AppImage, allow the file to run as a program and open it. AppImage requires FUSE 2, available as `libfuse2t64` on Ubuntu 24.04. [AppImage instructions](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)

### Local AI and download checks

Nabsun includes the local inference engine. Download **IBM Granite 4.1 3B**
(2.1 GB) during setup or in **Settings → Assistant choice**. You can cancel
and resume the download. Nabsun verifies the file size and SHA-256 before use.
To free disk space, select **Remove downloaded model**. Advanced settings
also support custom model files.

Once installed, Local AI works offline. Downloading the model, accessing
websites and using cloud assistants require internet access.

Local AI works best for short, simple tasks. Responses may take longer on
computers with less memory or a slower processor. You can start with your
ChatGPT, Claude, or GitHub Copilot account, use a model hosted by your company, or just browse
and choose an assistant later.

Starting with 2.0.0 RC5, the percentage under **Preparing your reply** shows how much of the request
the model has processed. Replies can still take several minutes on a CPU. If a reply
takes too long, select **Stop** and try a shorter question. For a general question,
turn off **Use this page**.

### Verify a download

Compute the SHA-256 of the downloaded file and compare it with the matching entry in
the release's `SHA256SUMS.txt`. On Windows, swap in the name of your download in this command.

```powershell
Get-FileHash .\Nabsun-<version>-x64-setup.exe -Algorithm SHA256
```

On Mac, use `shasum -a 256` followed by the downloaded file's path. On Linux, use
`sha256sum` followed by its path. Publisher verification is covered in the
[code signing policy](CODE_SIGNING.md).

### Google sign-in

If Google is waiting for a passkey and no prompt appears, select **Try another way**
on Google's page if available. Signing in elsewhere leaves the Nabsun tab signed out.

Select **Google sign-in help** beside the address bar if Google
blocks sign-in. Choose **Open in default browser** when available, or use **Copy sign-in link**
and paste it into Chrome, Firefox, or another browser Google supports. The new sign-in
stays in that browser. [Google’s supported-browser guidance](https://support.google.com/accounts/answer/7675428)

## Use the assistant

1. Choose **Just browse** to start without setting up AI. To use the assistant,
   review the first-use acknowledgement, then choose how to connect.
   Sign in with ChatGPT, Claude, or GitHub Copilot, use your company's AI, download Local AI,
   or choose **Just browse** to skip assistant setup.
2. Open a website. Choosing **Just browse** keeps the assistant closed.
   Use the **Assistant** toolbar button to show or hide it. Choose **Use this page** when you
   want to include page context.
3. Type a task or choose an editable example, review it, and press **Send**.
   Approve requested actions and check the result.

Try "Find this store's return policy," "Compare these open tabs," or "Prepare
this form and let me review it before submitting." The video above shows an
earlier version; current releases also work with approved local folders.

Nabsun checks for new releases at startup and every 24 hours. Signed stable
installations with automatic updates enabled download releases in the background
and offer **Restart to update**. If an automatic update is unavailable, use
**Settings → App updates → Download update**, then open the installer from Downloads.
Portable and release-candidate builds use the manual path.

Reopen the setup tour from **Settings → Getting started**. It explains the
toolbar, gives examples of tasks, and shows how action approvals work.

Open **Settings** with the browser toolbar gear or from **Assistant options**. Settings
and the visual getting-started guide use the full browser content area. Choose
a category from the left, or search for a category such as model, theme, or
privacy and press Enter. Advanced local-model file paths and tuning controls
stay collapsed until requested. Preferences save as you change them. Use **Back to
browser** or Escape to return to the same tab; your chat and assistant layout
are preserved. The setup tour is available from **Getting started**.

In **Settings → Browsing & data**, use **On startup** to restore previous tabs
or open Nabsun’s New Tab page. The configured homepage is used when restoring
tabs and there is no saved session. You can also choose the **Download folder**
or turn on **Ask where to save each file**. Assistant and scheduled-task
downloads save automatically. If the selected folder is unavailable, they use
the system Downloads folder.

Choose **Import from another browser** on the welcome screen or in Settings.
If Nabsun finds more than one Chrome, Edge, Firefox, Brave or Vivaldi profile,
pick the one you use. Bookmarks (favorites) and history are selected for you.
Review the choices and click **Import selected items**. Your originals stay in
your other browser. **Other ways to import** lets you choose a profile folder
or use a bookmarks file.

Quit the other browser before importing tabs. Find links in **Imported bookmarks**
and tabs in **Saved workspaces**. You can also import a bookmarks HTML export.

For saved passwords, export a CSV from your browser’s password manager, then
select **Choose CSV file…** under **Saved passwords** in the import panel.
The CSV needs `url`, `username` and `password` columns. Nabsun keeps the
existing password if the same site and username are already saved. If a new
login has different passwords in the file, Nabsun skips all versions of that
login. The summary lists exact duplicates, conflicting passwords and invalid
rows separately, alongside the items you just imported from your browser.
Check conflicts in the original password manager and save the correct password
in Nabsun. Keep the CSV private and delete it once you verify the transfer.

In **Settings → Appearance**, set **Default page
zoom**. Reset an individual page with **Ctrl/Cmd + 0** to return to that setting.

Browsing settings also include DuckDuckGo and custom HTTPS search URLs, which
use `{query}` for the search term. **Use HTTPS-only mode** upgrades public
website addresses to HTTPS while allowing HTTP on localhost and private IP
addresses. If an upgrade fails, **Continue to HTTP site** asks you to confirm
an exception for that site in the current tab. On installed Windows and
Mac builds, the same settings let you open Nabsun at sign-in or choose it as your
default browser.

Open the assistant with **Ctrl+Shift+A** (**Cmd+Shift+A** on Mac) and ask about a page or give it a task.
Open **Assistant options (⋯)** for **Detach assistant** to move it into a separate
window, or **Attach assistant** to bring it back. Your choice is saved. Use the
header's **Hide assistant** button or close the
detached window to hide the assistant; reopening preserves your chat and draft.
With the assistant focused, use **Ctrl/Cmd + Plus, Minus, or 0** to zoom or
reset it. You can also use modified scrolling or pinch on a supported device.
The assistant’s zoom level is saved independently of website zoom.
In **Chats**, search by chat name or by text in a saved message. Matching messages
show an excerpt, and the search runs on your device.
**Stop** cancels active assistant work and browser tool calls, including CLI subprocesses.
Interactive Codex/Claude CLI chats have a 30-minute default time limit and a
100-action limit for Nabsun tools; workflows can have shorter explicit budgets.
Ordinary interactive CLI chats have no extra cumulative token cap; provider
limits still apply. Automatic interruptions explain their cause
and keep that explanation in chat history. Review completed actions before
asking the assistant to continue.
Send more prompts while a reply is running to queue follow-ups in the same chat.
They run in order; use **Cancel** beside any queued prompt to remove it before
it starts. **Stop** also clears queued prompts. Queues remain available when you
switch chats or hide the assistant, and last until the app closes. **Use this page**
uses the page open when that queued prompt starts.
For a first try, choose an example question in the empty chat. It fills the
message box without sending it; edit it and press Send when ready. Use the
Getting started guide link whenever you need a refresher. The local assistant
is best for short, simple tasks. Optional account connections and advanced
preferences remain in Settings.

Chat history, Settings, Extensions, Bookmarks, and Saved passwords are also in
Assistant options. New chat and Hide remain directly in the compact header.

### Permissions and attachments

Choose an approval mode under **Settings > Assistant & permissions**:

- **Ask for approval:** read automatically; ask before changing pages or files.
- **Approve routine actions:** allow routine actions on the first site in a
  task; ask for other sites, uploads, page scripts, and file changes.
- **Full access:** after explicit confirmation, run tools without repeat
  approval prompts. This also applies to connected external agents. Folder
  selection, read-only limits, credential guards, and host policy still apply.

Changing modes clears earlier task, site, and chat auto-allow choices. The
composer shows your current mode. Click **Ask me before acting** or the current
approval label to change when the assistant asks you first.
**Show approved actions in chat** is off by
default and independent of Verbose mode; pending requests and declined actions
remain visible, and the activity journal is still recorded.

Read tools run automatically by default; actions that change a page ask first.
Approval choices can apply once, to a task on a site, or to a tool/site for 24
hours. Old global grants are revoked during migration.

The optional **Auto-allow this tool for this chat session** checkbox reduces
repeat prompts for that tool across sites and follow-up messages in this chat.
It can include powerful tools such as page JavaScript and uploads. Uncheck the
grant below the conversation to ask again. Choices last in memory until
revoked, the chat is deleted, or the app closes; Stop cancels the task but keeps
them for later prompts. They do not grant folder access, upgrade a read-only
folder, or bypass host policy. See [Security](SECURITY.md).

Attach files or images beside the message box. Use an image-capable model with
the ChatGPT, Claude, or GitHub Copilot account connection or a supported API.
For on-device image analysis, add a compatible vision GGUF and its matching
image projector under Advanced settings for Local AI. Changes apply to the next
Local AI task after active tasks finish.
The standard Local AI assistant model remains text-only. Click the microphone beside
the message box to start English dictation directly. A live waveform shows microphone
activity; click the **Stop** icon to transcribe up to 60 seconds with bundled Whisper
Base (multilingual Q5_1, currently configured for English). The recording panel closes
quietly when the words reach your draft. Press **Send** when ready.
Escape or closing dictation cancels and discards audio. Recognition runs on this
computer without system dictation, an API key, or a network connection. Audio is
held in memory, never saved as a recording. System microphone permission still
applies. Dictation captures the default microphone, not meeting-tab or system audio.

Source builds: `npm run fetch:voice` builds the pinned whisper.cpp engine using
CMake and a C++ compiler, and downloads checksum-verified Base weights (57 MiB).
Release payload checks require the engine, model, and license notices. End users
need no compiler or model download.

### Work with files on your computer

Click **Folder** beside the message box, choose a folder, and select **Read only**
or **Read and make changes**. You can also ask Nabsun to work with local files;
it will ask you to choose and approve a folder when needed.

For example: "Read the reports in this folder and save a summary as a Markdown
file," or "Organize these files into a new subfolder." Access applies to this
chat until you disconnect the folder, delete the chat, or close Nabsun.
**Disconnect** cancels active and queued work. Files you read may be shared with
your selected AI service and remain in chat history after access is revoked.

Create and edit text, CSV and code files, Word (.docx) documents, and Excel
(.xlsx) workbooks. Ask "Create a Word project plan" or "Update the expenses in
this spreadsheet." Word supports body-text replacements and new paragraphs or
headings. Excel supports values and explicit formulas in named sheets.
Unchanged package parts, such as images and charts, are preserved. Formula
results are calculated by Excel when opened; manual calculation settings are
preserved. Protected documents, macros, signed-document edits, old .doc/.xls
formats and advanced structural edits are unsupported. PDFs and supported
images can be read. Copying/renaming preserves the file's bytes. You can append text and move files
to Recycle Bin/Trash; there is no permanent-delete operation.
Edits and Trash operations save an original backup in the chosen folder's
**.nabsun-backups** subfolder. To restore one, copy the backup to another
location and rename it with its original extension (for example, `.docx` or
`.xlsx` instead of `.bak`). Keep the current file until you confirm the restored
copy is correct.
Files are limited to 20 MB for reading/copying and 2 MB for text changes.
See the [local files guide](https://nabsun.com/local-files) for examples.

After a task, **What happened** starts collapsed. Select its heading to expand
the completed actions and any unfinished-action guidance; select it again to collapse.

## Saved workspaces and offline tools

New Tab shows recent saved workspaces. Open one to restore its tabs and the
conversation associated with it, when available. An unsent draft stays in view
if you already have one open. Use **Import bookmarks** in All bookmarks to bring
over an HTML bookmark export from another browser.

Use **Saved workspaces** in the Assistant options menu to save website tabs under a
name and reopen them together later. After opening a workspace, you can ask the
assistant to compare information across its tabs.

Open **Scheduled tasks** from Assistant options to schedule a one-time, hourly,
daily, weekly, or weekday task for a website. Nabsun must be open when the task
is due. **Open Nabsun when I sign in** can launch it at sign-in on installed
Windows and Mac builds. Each run
uses its own tab and chat. Actions that change the page require your approval.
Tasks wait for a run already in progress. If you reopen Nabsun within five
minutes of a scheduled time, the task can still run. The bell beside New chat
opens Scheduled tasks, with unread results first. Each task keeps its own dated
results. Set an optional notification condition, such as “Rain is expected
today,” to keep routine results in the history without adding a badge.
Enable desktop notifications for a task to receive a generic OS alert without
putting the task name or result on the lock screen.
Use **Run now (read-only)** to test a check without changing its next run. A
preview can read the loaded page and report its findings without editing it.

The top-left of New Tab has shortcuts to a to-do list with optional deadlines, a
scratchpad, a calendar for local entries and to-do deadlines, a Pomodoro timer, and two offline
games. The to-do list, notes, and calendar entries are stored in your browser
profile. The assistant can list, add, edit, and remove built-in Calendar entries;
calendar changes follow your action approval settings. Ask, for example, “Remind
me to register on January 11 at 9 a.m.” Timed entries alert 15 minutes before their
scheduled time at the browser’s top right with **Snooze 10 min** and **Dismiss**, even with the Calendar tab closed.
Responses persist across restarts. Times use the browser’s local time zone;
date-only entries alert at 9 a.m. Nabsun must be open for an alert to appear;
missed reminders appear on the next launch. Existing entries migrate automatically.
If a saved local time no longer exists after a time-zone change, Calendar identifies
undismissed entries that need editing while other reminders continue. Dismissed entries
have no alert-repair warning. Malformed entries are preserved separately for recovery;
use **Dismiss recovery notice** to hide that notice, even when Calendar is empty.
Dismissal survives restarts without deleting recovery data. Newly malformed entries
show a new notice.

This is the local Nabsun calendar, without external calendar account syncing.

Use **Ctrl/Cmd + Plus**, **Minus**, or **0** to zoom a webpage or reset
its zoom. On Windows, you can also use **Ctrl + scroll**. Pinch with two
fingers on a supported trackpad or touchscreen to magnify a webpage.

## Developer tools

Use **Developer → Toggle Page Developer Tools**, **F12**, or
**Ctrl+Shift+I** on Windows/Linux (**Option+Command+I** on Mac) to toggle
Chromium DevTools for the active webpage. Inspect HTML/CSS in Elements, run
JavaScript in Console, and use Network, Sources, Performance, Memory, and
Application tools supplied by the bundled Chromium version.

DevTools opens docked on the right. Its own dock controls let you change the
layout; **Developer → Open Page Developer Tools in a Separate Window** opens
it separately. Right-click a page and choose **Inspect element** to inspect
that location. View Page Source remains available with **Ctrl/Cmd+U**.
**Developer → Inspect Nabsun Browser UI** is a separate action for debugging
Nabsun itself; normal page shortcuts do not inspect the browser UI.

These are Chromium's tools, rather than Firefox-specific tooling. Extension
and panel availability depends on the Electron/Chromium version.

## Connect an assistant

To use your existing **ChatGPT** or **Claude** account:

1. Open **Settings → Assistant choice** or **Assistant options → Choose assistant**.
2. Click **Sign in with ChatGPT** or **Sign in with Claude**.
3. Finish signing in and wait for the account to show as connected. Select
   **Try your first task** for a practice form and a draft you can edit before sending.

If you already use **GitHub Copilot** in VS Code, choose **Sign in with GitHub
Copilot** during setup or in **Settings → Assistant choice**. Copy the sign-in
code, open the GitHub sign-in page, and use the GitHub account that has your
Copilot subscription. Nabsun still handles browser actions and approvals.

**Settings → Assistant choice** shows the selected provider and model. Pick a
model from your GitHub Copilot account or let Copilot choose.

Nabsun uses Codex for ChatGPT and Claude Code for Claude. It sets up the
connection when needed and reuses existing sign-ins.
No terminal commands, npm packages, or separate Node.js installation are required.
Your provider account must have access to the assistant. Use **Repair / update**
if the connection needs fixing.

Choose a provider and model in **Settings → Assistant choice**. Each provider remembers
its selection for your next message. **Default** uses the CLI's own settings;
**Other model…** accepts a specific model ID. Availability depends on your account.

Credentials remain in the provider CLI's store. **Sign out** also signs that CLI
out outside Nabsun. Claude sign-in opens your default browser and offers
**Open in Nabsun** as an alternative. ChatGPT sign-in opens inside Nabsun.

For Anthropic, OpenAI, Ollama, or a different local model, choose a provider in
**Settings**. Cloud API providers require an API key.

To use your company's private AI, choose **Use your company’s AI** during setup
or open **Settings → Assistant choice**. Nabsun supports company-hosted
OpenAI-compatible APIs and Ollama servers. Ask IT for the endpoint and model
name, plus an API key for an OpenAI-compatible API. Connect to your company
network or VPN if the endpoint requires it.

## Features and controls

- **Settings → Appearance:** Classic, Playful, Blossom, Ocean, Forest, Ember, Slate, Dune, Orchid, or Graphite, with light, dark,
  or device color mode. Each theme uses the glass finish. Nabsun uses solid surfaces
  when your system requests reduced transparency or higher contrast.
- Tabs, bookmarks, history, downloads, session restore, and encrypted saved passwords.
- Page reading, research, form filling, and browser actions in your existing tabs.
- Approval prompts for clicks, typing, navigation, and page code by default.
  Approvals can apply once, to the task on that site, or to that tool/site for
  24 hours. Old global grants are revoked with a migration notice.
- Chat image and file attachments, with image previews and vision-model support.
  Documents and data support text, CSV, TSV, XLSX and text-based PDF reading.
- A first-use acknowledgement explains AI mistakes, action approvals, and
  what to check before sharing information.
  Existing profiles are not recorded as having accepted it during migration.
- A full data workspace for datasets, saved workflows, batch replay and per-row
  reports. Uncertain rows pause for review before another attempt. Tasks that
  modify local files cannot yet be saved as browser-only workflows.
- **Settings → Assistant activity** shows the local activity journal and lets
  you filter and export it. **About Nabsun** shows the version and offers
  technical details inside Settings.
- **Settings → Send feedback** submits a report or suggestion in the app.
  The reply email is optional. App version and operating system are included
  by default and can be unchecked before sending.
- Optional personal context in `soul.md`, shared only with local models by default.
- Plugins, MCP servers, and unpacked Chrome extensions. Chrome API support is partial;
  there is no Chrome Web Store installation flow.

To let an external agent use Nabsun, copy the MCP configuration from
**Settings → Advanced connections → Nabsun browser bridge**. Browser tools use the
same approval settings as the sidebar. Only install plugins and MCP servers you trust.
External clients cannot claim an existing chat's folder permissions or
chat-session grants. Hosted Codex/Claude tasks instead receive temporary
credentials bound to the owning chat and its permitted tools.
New or changed integrations require source review. MCP servers must be installed
locally and configured through their executable or entry script; dynamic package
runners such as `npx` are no longer accepted. Plugins, MCP and unpacked extensions
can be disabled independently in Settings.
See [Security](SECURITY.md) for permissions, credential handling, and limitations.

The [implementation and evidence record](docs/improvement-status.md) tracks
remaining release work and evaluation limits. Scripted browser-tool success is
not a model-quality guarantee. A stable release designation does not imply
independent security certification or reliable completion on every website.

## Develop

Use Node.js 22 (the CI version), npm, CMake, and a C++ compiler. See
[contributor prerequisites](CONTRIBUTING.md#local-setup). From the repository root:

```bash
npm ci
npm run fetch:model
npm start
```

Run `npm run setup` if Electron did not download during installation.
`fetch:model` downloads and verifies the engine, model weights, and licenses. It
also runs `fetch:voice` to build Whisper and fetch its pinned speech weights.
On Linux x64, use Ubuntu 24.04 for the bundled engine. Other Linux architectures require a compatible `llama-server` configured in Advanced settings.

```bash
npm run dev        # Watch source files and launch
npm run typecheck
npm run verify     # Automated checks, including pinned local inference
```

## Build installers

After the setup above, build on the target operating system:

```bash
npm run dist:win   # Windows x64 installer and portable executable
npm run dist:mac   # DMG and ZIP for the current Mac architecture
npm run dist:linux -- --x64 --publish never  # Ubuntu 24.04 x64 packages
```

Output goes to `release/`. Packaging verifies the included engines, speech weights,
and licenses, and rejects accidentally bundled assistant-model GGUF weights. Source
verification still tests the pinned model. macOS packaging requires a Mac; public signed distribution also requires
a Developer ID certificate and notarization.

Building a DMG locally does not publish a release. All updates to `main` go through a PR and required
checks. The protected [`releases/v-0-x`](https://github.com/naveenalavilli/nabsun/tree/releases/v-0-x)
branch preserves **0.1.13** and is locked against updates and deletion.
See the [CI guide](.github/README-CICD.md) for previews and draft publication.

## Tracking protection

In **Settings → Browsing & data**, you can separately block known ad and tracker
requests, limit fingerprinting, and hide common cookie notices. These controls
are on by default in regular and private windows. Open **Site controls** beside
the address bar to see protection status, pause or resume protection, and review
or reset remembered site permissions.
Reload an open page to apply
changes to its notice display and WebRTC settings.

Fingerprinting protection blocks known scripts and limits which network
interfaces WebRTC can use. Cookie notice hiding supports several commonly used
banner tools. Modal consent dialogs stay visible so you can make a choice
and continue using the site. To see a hidden banner, turn off notice hiding
and reload.

## Interface language

Choose English, Spanish, Arabic, Hindi, Japanese, Korean, Simplified Chinese, or Russian during setup or under **Settings → Language**.
Preview the selected language in Settings. Assistant replies can match the
message, follow the interface language, or use a separate preferred language.
An explicit request in a message can override that preference.
Arabic uses right-to-left layout in Setup, Settings, and the Assistant panel.
The language choice also applies to browser menus, import summaries, bookmarks,
password controls and update messages. Some advanced settings, operating system
dialogs and built-in pages still use English. Your interface language does
not change the language of websites or the capabilities of your selected AI model.

## Current limits

Use **File → New Private Window** to browse in a separate temporary session.
Private browsing has no Assistant. Closing the window discards site data and
keeps its tabs out of regular browsing history and session restore. Files you
download can remain on disk.

Private windows can open saved bookmarks and show private downloads. Their
download list and site protection overrides are kept within that private window.
From regular browser History, remove individual entries or entries last visited
within a selected period. The bookmark manager can export an HTML file.
Assistant history supports search by chat name, renaming, and plain-text export
of messages.
Use **Assistant options → Saved prompts** to save or edit reusable instructions
on this device and add them to a draft for review before sending.

The password manager can add and edit logins, generate passwords, and import or
export a browser-compatible CSV. An exported CSV contains readable passwords,
so use it only to transfer logins between password managers. The optional
breach check asks before sending a short hash prefix to Have I Been Pwned.

Drag a website tab away from the tab strip to detach it while keeping the
page open. Drag its tab strip back into the main tab strip to reattach it.
You can also use **File → Move Tab to New Window** and **Tab → Move Tab Back**.

There is no profile sync. The small local model can struggle with long tasks, and
website compatibility varies. Review actions before approving them.
Prompt injection remains a risk. Plugins and MCP servers run with access
granted by the host. The release workflow verifies Windows publisher signatures
and macOS notarization before publishing a production build. [Security](SECURITY.md)

[Architecture](ARCHITECTURE.md) · [Nabsun Community License 1.0](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)

Nabsun is patent pending. Created by [Naveen Alavilli](https://github.com/naveenalavilli).

### Browser tools and website permissions (2.1.0)

Enable **Settings → Appearance → Show browser tools ribbon** for Screenshot,
Zoom out/in/reset, Find, Copy link, and Print. Screenshot saves the visible
webpage as a PNG through a save dialog. Zoom changes text and images together;
reset returns to your default page zoom. Hide the ribbon with its × button.

Use **Site controls** beside the address bar to choose Ask, Allow, or Block for
camera and microphone, or to change a site's pop-up policy. Permission changes
reload matching tabs and can end active calls. Settings → Browsing also lets you
manage a website by its full address and open system camera/microphone privacy
settings. System permission is required in addition to website permission.
Temporary grants expire on navigation; private-window choices are discarded
when that window closes.

Automatic pop-ups are blocked by default. A count on Site controls indicates
blocked windows. Allow pop-ups for a trusted site and retry its action, or change
the browser-wide blocker in Settings → Browsing. Explicit site Block choices
still apply when the browser-wide blocker is off. Allowed sign-in windows keep
their opener and form submission behavior.

For location sharing, choose **Site controls → Location → Allow on this site**
or **Block on this site**. You can also select Location under Settings → Browsing
& data → Website permissions. Applying a choice reloads matching tabs. Reset
permissions to ask again when a site requests location. Some sites check permission
before requesting it; explicitly choosing Allow lets those sites retry.

If location remains unavailable after allowing the website, use **Open system
location settings** and enable Location Services for Nabsun. A site permission
does not override an operating-system denial. Location availability also depends
on the platform's location provider; network-based providers can require deployment
configuration. Location regressions use synthetic coordinates, not your actual location.
