# Nabsun release notes

This is the maintained release history. New changes go into the upcoming
version below; the matching entry can be copied into a GitHub release when it
is published. Installation instructions live in the [README](README.md#install).

Historical entries were reconstructed from GitHub releases, tags and commit
history. **Published** dates use America/Chicago. A tag, a draft release or a
package-version change is not treated as proof of publication. Earlier versions
are marked accordingly, and their behavior may differ from the current product.

## 2.2.0-rc.2 - Release candidate (pending publication)

- Choose Русский (Russian) during setup or in Settings → Language. The assistant can also reply in Russian independently of the interface.
- Expanded translations in all supported languages for browser menus, toolbar controls, appearance, default-browser settings, bookmarks, passwords and update status.

## 2.2.0-rc.1 - Release candidate (pending publication)

- The desktop browser now uses the [Nabsun Community License 1.0](LICENSE). Personal, educational and internal business use remain free. Redistribution, rebranding, resale, competing products using Nabsun code and commercial hosting require written permission. Previously distributed MIT versions retain their original terms.
- Open **Import from another browser** from the welcome screen or Settings. Choose bookmarks, history and open tabs from Chrome, Edge, Firefox, Brave or Vivaldi. The guide also accepts bookmark HTML files and password CSV files.
- Import summaries keep browser and password results together. Password imports identify duplicates, conflicting passwords and invalid rows separately and preserve existing passwords.
- Download IBM Granite 4.1 3B (2.1 GB) directly during setup or in **Assistant choice**. It is the only built-in Local AI model. Advanced settings still accept custom model files.
- If you previously used the built-in Qwen model, select Granite in **Assistant choice** and download it. There is no automatic migration.
- This candidate uses standard Electron. Native macOS browser passkey support is still pending, so Google passkey sign-in may stall.

## 2.1.0 - Stable release (2026-12-30)

- Connect the assistant to Nabsun's built-in Calendar to list, create, edit, and remove entries through the approval flow. Show alerts at the top right 15 minutes before timed events, with persistent 10-minute Snooze and Dismiss. Date-only reminders alert at 9 a.m.; overdue alerts appear when Nabsun opens.
- Keep Calendar and other reminders working when saved entries contain invalid times or malformed data. Preserve recoverable data, allow recovery notices to be dismissed, and avoid repair warnings for dismissed entries.
- Add an optional browser toolbar for screenshots, zoom, find, copy link, and print. Move offline utilities to the top-left of New Tab.
- Add per-site camera, microphone, location, and pop-up controls, with system permission guidance. Block automatic pop-ups by default and preserve deliberate sign-in windows, including native touch gestures.
- Add on-device English dictation with bundled Whisper Base. Click the microphone to see a live waveform, then Stop to transcribe into the draft. Capture lasts up to one minute; audio stays in memory. Successful completion closes quietly, and sending remains manual.
- Improve silence filtering, delayed microphone consent, trusted assistant clipboard writes, calendar approval/query handling, concurrent device permissions, and copying links from failed pages. Harden portable speech-engine builds.

- Rename the Settings option to **Show browser toolbar** for clearer wording.
- Collapse the chat’s **What happened** panel by default. Expand it by clicking or using the keyboard to view completed actions and unfinished-action guidance.

Calendar uses the computer's local time zone and alerts while Nabsun is open. External calendar services, meeting-participant audio capture, and the Chrome/Edge extension are not included. Physical touchscreen behavior, live-call compatibility, microphone quality, and physical-device location remain manual validation items; automated device checks use synthetic inputs.

## 2.1.0-rc.4 - Release candidate (2026-12-29)

- Stop requesting alert repairs for dismissed Calendar entries. **Dismiss recovery notice** clears the malformed-entry warning across restarts without deleting preserved data; newly malformed entries produce a fresh notice.
- Show timed Calendar alerts 15 minutes before the event, including when that falls on the previous day. Date-only alerts stay at 9 a.m.; Snooze still delays by 10 minutes.
- Start English dictation directly from the microphone button. Show a live audio waveform and a Stop icon to transcribe into the draft, then close quietly without a completion message. Remove the repeated app confirmation and language selector; system microphone permission still applies.
- Move Games, Calendar, and the other offline utilities to the top-left of New Tab.
- Update the user guide, privacy description, architecture, and dictation status documentation to match the current behavior.

Meeting-participant audio capture and the Chrome/Edge extension are deferred and are not included. This remains an unsigned preview; physical touchscreen and live-call validation remain manual checks.

## 2.1.0-rc.3 - Release candidate (2026-12-29)

- Restore trusted assistant clipboard writes without granting clipboard reads or website access.
- Ignore Whisper non-speech markers and quiet/impulsive noise. Start the recording deadline after microphone readiness and show an explicit error if it expires.
- Keep Calendar usable when individual saved entries have invalid local times or malformed legacy data. Preserve rejected data, show repair guidance, and continue other reminders.
- Keep calendar approvals independent of tab changes; paginate and filter assistant calendar queries, with upcoming plans shown first by default.
- Recognize native touch input for pop-ups while retaining the one-window-per-gesture limit. Automated touch coverage passes; physical touchscreen confirmation is still outstanding.
- Copy the original address from error pages and let already-approved camera/microphone requests reach OS consent independently.
- Build Whisper without BMI2/SSE4.2 assumptions and use native Windows tar when building from Git Bash.

## 2.1.0-rc.2 - Release candidate (2026-12-29)

- Includes all calendar, ribbon, site-permission, and pop-up updates from 2.1.0-rc.1.
- Restore the existing assistant microphone button using bundled Whisper Base multilingual Q5_1 and whisper.cpp. Dictation runs entirely on-device on macOS, Windows, and Linux, with no system speech service or API subscription.
- Record up to 60 seconds, click the microphone to transcribe, review the draft, then send. Escape, closing dictation, changing chats, or hiding the assistant cancels capture. Audio stays in memory and is never saved as a recording or uploaded.
- Bundle about 57 MiB of verified speech weights, native speech engine, and MIT notices. Release gates require the speech payload and actual offline transcription. Camera/microphone capture regression uses a simulated microphone; live microphone quality still needs manual checking.

## 2.1.0-rc.1 - Release candidate (2026-12-28)

- Fix location permissions incorrectly reporting Allowed sites as blocked by normalizing the browser engine's serialized origins. Support approximate-location requests, system Location Services shortcuts, and macOS location privacy declarations.
- Add an optional browser tools ribbon (Settings → Appearance): save a visible-page PNG screenshot, zoom in/out/reset, find text, copy the page link, and print.
- Add editable Camera, Microphone, Location, and Pop-ups permissions in Site controls and Settings → Browsing, including system camera/microphone access status and privacy-settings shortcuts. Temporary device grants last until navigation; private-window choices stay in memory.
- Block automatic pop-ups by default, show a blocked count beside the address bar, and support per-site Allow/Block exceptions plus a browser-wide toggle. Allowed pop-ups preserve sign-in opener and POST behavior.
- Connect the built-in Calendar to the assistant: list, create, edit, and remove appointments and reminders through the normal tool approval flow, including with local models.
- Show due calendar items at the top right of the browser, with Snooze for 10 minutes and Dismiss. Responses persist across restarts; missed reminders appear when Nabsun opens again.
- Preserve existing Calendar entries by migrating them from page storage into the shared local store. The Calendar tab can stay closed while reminders run.

Dates and times use the browser's local time zone. Date-only entries alert at 9 a.m. Notifications run while Nabsun is open; this does not connect an external Google, Outlook, or Apple calendar.

Camera/microphone and location regressions use simulated devices and synthetic coordinates. A live Zoom call and physical-device location lookup have not been manually verified for this candidate.

## 2.0.0 - Stable release

Published December 26, 2026. [GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0)

Same-version rebuild changes:

- Make the Assistant toolbar button easier to read when the panel is closed, across all appearances and color modes.
- Remove the duplicate progress bar at the top of the assistant panel. Per-task chat progress and Stop remain available.
- Restore the full page area after saving or dismissing a password prompt, without leaving an empty grey strip. Save errors remain visible until dismissed.
- Let the assistant close during an update restart so it cannot cancel native macOS update installation.

This rebuild keeps version 2.0.0. Existing 2.0.0 installations need a manual reinstall to receive these fixes.

- Choose Qwen3 1.7B or IBM Granite 4.1 3B for Local AI, with request-processing progress and recovery from stalled replies.
- Switch local models without removing a working download. The existing verified model stays available if the replacement download fails or is cancelled; downloaded models remain available for switching back.
- Choose **Just browse** before accepting AI use. The assistant stays closed, and its acknowledgement appears when you choose to use it later.
- Linux update checks offer the matching Debian package or AppImage instead of reporting that no installer is available.
- Includes the Google sign-in compatibility and Local AI configuration fixes from the release candidates.

Local AI is intended for short, simple tasks. Performance depends on the computer and model; verification results and remaining release gates are recorded in `docs/release-2.0.0-validation.md`.

## 2.0.0-rc.5 - Release candidate

Published December 25, 2026. [GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0-rc.5)

- Show how far Local AI has read into a request. Keep working while the model makes measurable progress, and recover if it stalls.
- Reduce the amount of page text sent up front to Local AI on smaller contexts. The assistant can read more of the page when the task needs it.
- Use more CPU threads for Granite's prompt processing where appropriate on Windows and Linux when thread settings are automatic.
- Includes the Google sign-in fix from RC4.

## 2.0.0-rc.4 - Release candidate

Published December 25, 2026. [GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0-rc.4)

- Restore Nabsun’s original browser identity so Google sign-in can work again. Keep the compatibility setting for WhatsApp Web and offer a fresh sign-in link if Google rejects a session.
- Show a clearer message when Local AI takes longer to reply. If the model sends no progress for four minutes, end the request and let you try again or choose a smaller model.

## 2.0.0-rc.3 - Release candidate

Published December 25, 2026. [GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0-rc.3)

- Keep Local AI working when you import a configuration. Importing context size or thread settings preserves the model and engine files you chose. Profiles affected by earlier imports recover the missing settings.
- Treat completed Local AI and OpenAI-compatible tasks as successful so you can save eligible tasks as workflows.

## 2.0.0-rc.2 - Release candidate

Published December 25, 2026. [GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0-rc.2)

- Start loading Local AI while you write your first message and keep it ready as you type. The assistant shows its startup progress and keeps a working indicator visible during the reply.
- Show the selected Local AI model in Settings and diagnostics. Clean up unfinished weights when switching, explain missing custom model files, and let active requests finish before changing models.
- Show both Local AI models during setup and let you retry if checking the model or starting a download fails.
- Cancel or discard an unfinished model download from setup or Settings. Local AI keeps using the same settings until a running chat or repair batch finishes.
- Workflow repairs stop using the previous connection when you switch assistants. Local AI retries a bad download from the beginning and prevents background startup while Nabsun is quitting.
- Local AI unloads after you switch assistants and can recover from an unresponsive engine. Advanced settings save each edit independently, and interrupted workflow repairs explain how to continue.

## 2.0.0-rc.1 - Release candidate

Published December 24, 2026. [GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v2.0.0-rc.1)

- Choose between Qwen3 1.7B (1.3 GB) and IBM Granite 4.1 3B (2.1 GB) when setting up Local AI or changing it in Assistant choice. Nabsun verifies each download and keeps one installed download at a time.
- Keep an existing Qwen download when upgrading. Choose Granite for more capable browser actions and allow extra time for the first reply on slower computers.
- Show the Nabsun icon and name in the Windows taskbar.

## 1.0.17 - Published December 23, 2026

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v1.0.17)

- Import bookmarks and browsing history directly from Chrome, Edge, or Firefox. Bring supported open tabs into Saved workspaces.
- Set a default webpage zoom in Appearance. Search saved chat messages and see a matching excerpt in the results.
- Choose from seven interface languages and set the Assistant’s reply language independently.
- Schedule weekly or weekday tasks, opt in to desktop notifications, and save or edit reusable prompts.
- Choose where downloads go, restore previous tabs at startup, and use HTTPS-only browsing and site-specific tracking controls.
- Add, edit, generate, import, export, and check saved passwords for known breaches. Export bookmarks or remove individual history entries.
- Download the Linux x64 `.deb` or AppImage for Ubuntu 24.04. Supported signed Windows and Mac installs can stage updates and apply them on restart.

## 1.0.17-rc.3 - Release candidate

- Import bookmarks and browsing history from Chrome, Edge, or Firefox profiles and bring supported open tabs into Saved workspaces.
- Set the default zoom for web pages in Appearance. Page zoom shortcuts still let you adjust individual tabs.
- Search chat names and saved message text in Chats and see matching excerpts.
- Use saved-prompt forms and feedback in all supported interface languages.

## 1.0.17-rc.2 - Release candidate

- Try Nabsun on 64-bit Linux with a `.deb` installer or an AppImage. The Linux preview includes the engine for the optional Local AI download.
- Stage updates in the background on supported signed stable builds and install them when you restart. Manual installers remain available.
- Export bookmarks to HTML and remove browser history entries individually or by last-visit range. Search for chats by name, rename them, or export a plain-text transcript.
- Choose DuckDuckGo or a custom HTTPS search engine. Enable HTTPS-only browsing, choose Nabsun as the default browser, or enable launch at sign-in on supported installed systems.
- Open bookmarks in a private window and see its downloads and site controls without adding them to regular browsing history.
- Schedule tasks weekly or on weekdays and opt in to desktop notifications.
- Add, edit, generate, import, export, and check saved passwords for known breaches. Start typing in the address bar to switch to a matching open tab.
- Save and edit frequently used prompts, then add them to an Assistant draft.
- Choose a download folder, ask where to save each file, or choose whether startup restores tabs or opens New Tab. Assistant and scheduled-task downloads save automatically and can fall back to the system Downloads folder.
- Keep replies visible after reopening a hidden Assistant panel and show clearer summaries for bookmarks, MCP tools, and plugins.

## 1.0.17-rc.1 - Release candidate

- Choose from English, Spanish, Arabic, Hindi, Japanese, Korean, and Simplified Chinese. Preview the interface in Settings and set a separate language for Assistant replies. Language coverage includes setup and core controls, with more screens still being translated.
- Start with a practice form after first-time account sign-in and review an Assistant action summary in chat.
- Reopen recent workspaces from New Tab, including their associated conversations when available.
- Import bookmarks from an HTML export. Use Site controls beside the address bar to review remembered permissions or pause and resume protection for a site.
- Block more known ad and tracker requests, limit known fingerprinting scripts and WebRTC network exposure, and hide common cookie notices without choosing a consent setting. The controls work in regular and private windows.
- See when a scheduled task will run and its latest result. Use a read-only preview to check a page without advancing its schedule.
- Keep active browser actions responsive when switching apps or minimizing Nabsun. Approval prompts wait without taking focus from another app.
- Find Settings categories more easily with sidebar icons that follow the selected reading direction.

## 1.0.16 - Prepared for release

- Open a private browsing window from the browser menu or with Ctrl+Shift+N on Windows and Linux or Command+Shift+N on Mac. Private tabs use temporary site storage and stay out of regular browsing history and session restore. Assistant is unavailable in private windows. Downloaded files can remain on disk.
- Drag a website tab away from the tab strip to open it in a separate window, then drag it back to reattach it. The live page and unsaved form input stay with the tab.
- Open File, Edit, and View from the browser menu at the left of the normal Windows and Linux tab strip.
- Reload retries failed sites, successful redirects update the address bar, and Back skips error screens.

## 1.0.15 - Prepared for release

- Download stable updates inside Nabsun. Follow progress in Downloads, retry an interrupted download, and open the installer when it finishes.
- Choose a signed Mac build for Apple silicon or Intel. Both require macOS 13 Ventura or later.
- Ask compatible assistants about image attachments. Image setup guidance opens from the info icon beside Attachments.
- See unread scheduled results from the bell beside New chat. Add a condition to get notified only for results you care about.
- Zoom Assistant with keyboard shortcuts, modified scrolling, or a pinch gesture.
- Remove individual tabs from saved workspaces without closing open tabs.
- Explore 20 Assistant examples on New Tab and try the refreshed Arcade, To-do, Scratchpad, Calendar, and Pomodoro.

## 1.0.15-rc.2 - Release candidate

- Analyze image attachments using compatible models through connected ChatGPT, Claude, and GitHub Copilot accounts. Advanced Local AI settings accept a custom vision model and its image projector.
- See unread scheduled results from the bell beside New chat. Set a notification condition to keep routine results in the task's history.
- Zoom the chat with keyboard shortcuts, modified scrolling, or a pinch gesture, and use the new glass treatment with your existing color theme.
- Preview an Intel Mac build alongside Apple silicon. Both Mac previews require macOS 13 Ventura or later.

## 1.0.15-rc.1 - Release candidate

- Download the next stable update inside Nabsun. **Update available** starts the Windows installer or Apple silicon Mac DMG download and shows its progress in Downloads.
- Choose **Open installer** when the download finishes. On Mac, quit Nabsun before replacing the copy in Applications.
- Retry an interrupted update from Downloads without visiting GitHub.

## 1.0.14 - Prepared for release

- Save groups of tabs as named workspaces, reopen them together, and use the assistant across those tabs.
- Schedule one-time, hourly, or daily website tasks. Runs wait their turn, and changes require your approval.
- Open a to-do list, scratchpad, calendar, Pomodoro timer, and offline games from New Tab.
- Zoom webpages with keyboard shortcuts, modified scrolling, or a two-finger pinch on supported trackpads and touchscreens.
- Fix macOS quit and fullscreen close behavior, and keep Assistant choice steady while Local AI downloads.
- Improve assistant startup recovery and retry opted-in crash reports when delivery is unconfirmed.

## 1.0.14-rc.4 - Release candidate

- Enable native pinch-to-zoom on webpages for supported trackpads and touchscreens. Keyboard and modified-scroll zoom remain available.
- Includes the fullscreen, macOS shutdown, and Local AI download fixes from the earlier candidates.

## 1.0.14-rc.3 - Release candidate

- On Mac, exit fullscreen before hiding a closed browser window so its fullscreen space clears.
- Keep Assistant choice steady during a local AI download. Progress updates in place and preserves focus and unsaved settings.
- Includes the macOS shutdown and quit fixes from rc.2.

## 1.0.14-rc.2 - Release candidate

- Fix a quit path that could block macOS shutdown, restart, or sign-out while Nabsun was open.
- Safely clean up the browser when the assistant window closes first during quit.

## 1.0.14-rc.1 - Release candidate

- Save groups of website tabs as named workspaces and reopen them together.
- Schedule one-time, hourly, or daily website tasks. Tasks wait for a run already in progress. Review proposed changes and check results in the run history.
- Open a to-do list, scratchpad, calendar, Pomodoro timer, or offline games from New Tab.
- Use keyboard shortcuts or a modified mouse-wheel gesture to zoom a webpage. Each tab keeps its own zoom.
- Keep Assistant choice responsive while account status refreshes. Retry opening a chat after an assistant startup error.
- Retry opted-in renderer crash reports only when delivery is unconfirmed. Turning reporting off stops delivery immediately.
- Keep the browser open if its launcher closes the console output.

## 1.0.13 - Prepared for release

- Connect the GitHub account you use for Copilot and use it to run browser tasks through Nabsun’s approval controls.
- Choose a model from your GitHub Copilot account in Settings or let Copilot choose.
- Open Settings in its own tab so you can return to the Copilot sign-in code after switching to GitHub.
- Keep provider and model labels in Assistant choice so the chat stays focused on the conversation.

## 1.0.13-rc.1 - Release candidate

- Previewed GitHub Copilot and the dedicated Settings tab ahead of the stable release.

## 1.0.12 - Prepared for release

- Fix Local AI setup downloads that stopped when Hugging Face redirected to its file server. Nabsun still verifies the downloaded model before use.
- Explain when ChatGPT or Claude needs sign-in again, or when Ollama is missing the selected model. Open Assistant choice directly from the message.
- Offer an optional download report with the failure stage, error code, app version, and operating system.
- Replace common technical errors with plain-language recovery steps across assistant chat, attachments, shared folders, workflows, and dictation.

## 1.0.11 - Prepared for release

- Choose ChatGPT, Claude, Local AI, or a private company-hosted AI model during setup, or start browsing and choose later.
- The Assistant panel opens by default. Use the labeled toolbar button to show or hide it.
- Assistant choice highlights account connections and gives instructions for company-hosted OpenAI-compatible and Ollama endpoints.
- The composer explains when the assistant asks before acting. Settings groups approvals, privacy, and advanced connections separately.
- Review assistant activity, send feedback, and view app and technical details inside Settings. Feedback includes the app version and operating system by default, with an option to omit them.
- Local AI setup explains why responses can take longer on computers with less memory or a slower processor.

## 1.0.10 - Prepared for release

- Fix a Codex browser connection failure caused by a saved external Nabsun MCP entry overriding the active chat's connection.
- Keep text-only Codex chat available when browser controls cannot start, with a repair shortcut to Assistants.
- Send feedback from Help, with an optional reply email and basic diagnostics.
- Opt in to automatic renderer crash reporting from Help. Reports include the app version, platform, and crash reason.

## 1.0.9 - Prepared for release

- Codex can continue text-only chats when its browser controls fail to start.
- Nabsun shows a repair notice with a shortcut to Assistants when it detects the browser startup failure.
- Send feedback from the Help menu, with an optional reply email and basic diagnostics.
- Opt in to automatic renderer crash reporting from the Help menu. Reports include the app version, platform, and crash reason.

## 1.0.9-rc.2 - Release candidate

- Added Help menu feedback and opt-in renderer crash reporting.

## 1.0.9-rc.1 - Release candidate

- Codex can continue text-only chats when its browser controls fail to start.
- Nabsun shows a repair notice with a shortcut to Assistants when it detects the browser startup failure.

## 1.0.8 - Prepared for release on December 4, 2026

### Assistant and files

- Stop returns control to the chat when a browser tool, page read, or assistant
  response stalls. Stopping a delegated task also revokes its browser access.
- Ask the assistant to save a chat attachment directly to a shared folder with
  write access. PDFs, CSVs, and other files are copied byte for byte with their
  original filenames by default. Existing files are never overwritten.
- Attached files and shared folders sit in a collapsed Attachments panel above
  the message box. File and folder tabs show counts, and long lists scroll
  within the panel. The count replaces the folder-connected success message.

### Browsing

- New tabs opened with **+** or **Ctrl/Cmd+T** put the caret in the address bar
  so you can start typing immediately.
- Favourites tiles show a page thumbnail when one is available from the current
  session. Other tiles show a letter icon and the site's domain. Clearing
  browsing history also clears cached thumbnails.

### Settings

- Getting started shows assistant readiness and a next step when setup needs
  attention, without displaying the assistant or model name.
- Assistant & permissions lets you review a chat's shared folders and remembered
  tool approvals and revoke them from one place.
- Advanced connections includes a form for adding local MCP servers. The JSON
  editor remains available, and servers still require source approval.
- Clear Browsing Data asks for fresh confirmation if the selection changes and
  reports progress or failure while clearing.
- Appearance adds Forest, Ember, Slate, Dune, Orchid, and Graphite. All six work
  with Light, Dark, and Follow device.

## 1.0.7 - Prepared for release

Adds protected, verified installer-signing pipelines for Windows and macOS.
Windows setup and portable packages are signed through Microsoft Artifact
Signing. macOS distribution now produces both a Developer ID-signed,
Apple-notarized DMG installer and ZIP archive, and verifies the downloadable
artifacts before upload.

## 1.0.6 - Prepared for release

Makes first use and everyday browser activity easier to understand without
changing established assistant or browsing behavior.

- Consolidate assistant selection, account connections, model settings, and
  repair actions in Settings instead of a duplicate sidebar page.
- Give new users one calm setup choice while keeping the optional three-step
  tour available on demand.
- Ask existing users to confirm the new Local AI choice once while preserving
  their assistant, tabs, chats, accounts, permissions, and browser data.
- Open the product site alongside setup on a fresh install or update without
  replacing restored tabs or creating duplicate landing tabs.
- Restore long conversations at their newest message and add select-all and
  multi-select deletion for chat history.
- Deep-link approval prompts to the relevant Settings controls.
- Show live download progress in the browser toolbar and retain a visible new-
  download state until Downloads is opened.

## 1.0.5 - Prepared for release

Ships the optional Local AI experience and installer improvements prepared
since 1.0.2. The macOS download is Developer ID signed and Apple notarized.
Windows downloads remain unsigned in this release while Microsoft Artifact
Signing Public Trust validation is pending.

- Keep the native local-inference engine in each app while omitting the optional
  1.28 GB model weights from the distributables.
- Offer a calm first-launch choice to download Local AI, connect another
  assistant, or continue browsing without choosing either.
- Pin the Qwen3 1.7B model revision and verify its exact size and SHA-256 before
  use. Downloads can be cancelled, resumed, retried, and removed from Settings.
- Preserve custom model paths and model files included by earlier releases,
  giving them priority over the new app-managed download.
- Verify the macOS archive's Developer ID identity, hardened runtime, Apple
  notarization ticket, Gatekeeper assessment, packaged resources, and isolated
  startup before publication.
- Keep the protected Microsoft Artifact Signing path ready for a later signed
  Windows release without delaying these product changes.

Publish only after the protected macOS workflow passes on the exact merged
commit and its verified notarized archive replaces the unsigned staging archive.
The Windows installer and portable download must be described as unsigned; users
may see Microsoft Defender SmartScreen's unknown-publisher warning.

## 1.0.4 - Prepared for release

Makes Local AI an explicit choice while keeping existing installations and
custom models working as before.

- Keep the native local-inference engine in each app, but omit the optional
  1.28 GB model weights from Windows and macOS installers.
- Offer a calm first-launch choice to download Local AI, connect another
  assistant, or simply browse without choosing either.
- Pin the Qwen3 1.7B revision and verify its exact size and SHA-256 before use.
  Downloads can be cancelled, resumed, retried, and removed from Settings.
- Preserve custom model paths and model files included by earlier releases,
  giving them priority over the new app-managed download.
- Keep inference local after installation, never silently switch to an online
  assistant, and document the one-time Hugging Face download connection.
- Add packaging gates that retain the engine and notices while rejecting any
  accidentally bundled GGUF weights.

The release is not considered signed or ready to publish until the exact merged
commit passes the protected Windows and macOS signing workflows and the final
installer signatures, notarization, checksums, and clean-machine behavior are
verified.

## 1.0.3 - Prepared for release

Adds protected Windows and macOS signing-candidate paths. The Developer ID-signed,
notarized macOS candidate has passed CI verification; Windows signing still requires
an approved provider run and clean-machine acceptance before its artifact is promoted.

- Add a candidate signing workflow with SignPath and Microsoft Artifact Signing paths.
- Check publisher, timestamps and installer integrity before accepting signed output.
- Keep SignPath's proposed installer-only scope separate from embedded upstream binaries.
- Include privacy and code-signing notices in the app and the Windows installer.
- Prepare a separate Developer ID-signed, notarized macOS candidate build with
  archive, native-binary, Gatekeeper and isolated-profile startup verification.
- Preserve the existing browser features and stable release; macOS signing is separate.

Production acceptance still requires an approved real signing run and clean-Windows
installation, upgrade and uninstallation checks. The normal release workflow remains
separate from the protected signed-candidate workflows.

## 1.0.2 - Prepared for release

Clearer approval controls, quieter chat, first-use guidance, and browser usability improvements.

- Add Ask, routine-action, and explicitly confirmed Full access approval modes.
  Folder capabilities, credential guards and host policy still apply. Changing
  mode clears earlier automatic grants.
- Hide completed approval messages by default, with an independent Settings
  toggle. Pending requests, declined decisions and activity journaling remain.
- Add a first-use acknowledgement before onboarding, with durable acceptance
  and an exit option. Existing users are not falsely marked as accepting it.
- Temporarily hide and disable chat dictation pending reliability improvements.
- Use a calmer "Needs review" label for higher-impact approval requests.
- Make available updates easier to notice with a prominent toolbar button,
  download icon and version badge. Hide the button when no update is available.
- Prioritize first-use agreement/onboarding over restored pages and optional
  bookmark loading; unfinished setup returns on restart.
- Complete bare site names with Ctrl+Enter in the address bar (for example,
  `example` opens `https://www.example.com`), while preserving full URLs and IME input.

## 1.0.1 - Published November 11, 2026

Promotes the approved Windows rc.4 preview to the stable release.
Published after the Windows/macOS release checks and benchmarks passed, with
Windows x64 setup/portable executables, an Apple-silicon Mac ZIP, and verified
SHA-256 checksums. See the [published release](https://github.com/naveenalavilli/nabsun/releases/tag/v1.0.1).

### New and improved

- A clearer chat welcome, larger composer, and everyday task examples.
- Optional per-tool permissions for the current chat, with visible revocation.
  These choices do not grant folder access or upgrade a read-only folder.
- Connect a local folder with read-only or read-and-change access. Read,
  create, edit, append, copy, rename and organize supported files. Individual
  deletions use Recycle Bin/Trash, with no permanent-delete fallback.
- Create Word (.docx) documents, replace body text and append sections. Create
  Excel (.xlsx) workbooks and update cell values or explicit formulas. Edits
  preserve unrelated package parts and save original backups. Excel calculates
  formula results when opened. Unsupported protected/advanced formats refuse
  editing rather than overwriting them as text.
- Folder permissions belong to the chat and expire on disconnect or app exit.
  Revision checks detect conflicting edits; profile, path and link checks
  constrain operations to approved folders.

### Fixes

- Interactive Codex/Claude CLI tasks have a 30-minute default deadline and
  matching browser-access lifetime, replacing the silent five-minute cutoff.
- Remove the implicit 128,000-token cap from interactive CLI chats so reused
  context does not cause premature usage-limit stops. Usage reporting,
  provider limits, the 100-action limit and explicit workflow budgets remain.
- Distinct interruption reasons explain Stop, deadlines, disconnected access,
  integrations and provider failures. Explanations remain in reopened chats.
- Browser Stop still cancels pending work immediately and revokes delegated
  access. A provider exiting with an action pending cannot leave it running.

Builds remain unsigned on Windows and ad-hoc signed without Apple
notarization on macOS. See the README for installation steps and known limits.

## 1.0.1-rc.4 - Windows test preview

Windows x64 installer only, for testing before a production Windows/macOS
release. Includes the features and interruption fixes from 1.0.1-rc.3.

- Remove the implicit 128,000-token cap from interactive Codex/Claude chats.
  Reused context no longer triggers a premature AI usage-limit stop. Usage
  reporting, provider limits, 30-minute timeouts, the 100-action limit, and
  explicitly budgeted workflows remain unchanged.

## 1.0.1-rc.3 - Assistant interruption fixes

Includes the local-file and Word/Excel features from 1.0.1-rc.2. Built from
`fix/assistant-stop-reasons`, without merging to main.

- Interactive Codex/Claude CLI chats now have a 30-minute task limit instead of
  silently ending after five minutes. Browser-access credentials follow the
  same deadline; explicit workflow time limits remain unchanged.
- Interrupted turns explain whether Stop, a time limit, disconnected access,
  an integration, or a provider failure ended the task. The reason remains
  visible when reopening chat. AI usage/response limits also show an explanation.

## 1.0.1-rc.2 - Local files branch preview

Prepared from `feature/local-folder-access`, without merging to main. Includes
the chat and session-permission improvements from 1.0.1-rc.1.

- Choose a local folder for the current chat, with read-only or read-and-change
  access. The assistant can request access through a native folder picker and
  permission dialog; it cannot choose paths or grant itself access.
- Read text/code, CSV/TSV, XLSX, text PDFs and supported images. Create or edit
  UTF-8 text/CSV/code, append text, create subfolders, copy or rename regular
  files, and move files to Recycle Bin/Trash without permanent deletion.
  Binary document formats are not overwritten as text.
- Create Word (.docx) documents with headings and paragraphs, replace body text,
  and append new sections. Create Excel (.xlsx) workbooks and update cell values
  or explicit formulas. Unrelated package parts, including images and charts,
  are preserved. Formula results require recalculation in Excel. Unsupported
  protected, signed and advanced document structures are refused. Locked Word
  content controls and enclosing tracked revisions are also protected.
- Original text and Office files are backed up before edits. File hashes detect stale
  changes; path/link checks keep tool operations inside approved folders and
  protect Nabsun profile data. Activity records keep the existing redaction.
- Connected folders show their location and access level in chat. Disconnect
  revokes access and stops current work. Grants are memory-only, chat-bound,
  and expire on deletion or app shutdown.

## 1.0.1-rc.1 - Branch preview

Prepared from the session-permissions branch, independently of main. This is a
prerelease for review, with the broader 1.0 roadmap and release certification
still incomplete.

- New chat now starts with visual examples for finding and comparing options,
  getting help on websites, using files or images, and understanding a page.
- A larger message box keeps file attachments, microphone and Send together.
  Page context and automatic-action choices remain within reach.
- Everyday wording, light/dark layouts, narrow windows and 200% zoom support.
  Starter cards fill a draft; nothing runs until you send it.
- Optionally auto-allow an individual tool for the current chat, including page
  JavaScript. This covers follow-up prompts and websites in that chat. Turn it
  off below the conversation; grants reset on chat deletion or app shutdown.
  Other chats, tools and integration sources remain separate. Host policy,
  action limits, cancellation and structured credential checks still apply.

## 1.0.0 - Prerelease 2026-11-10

[GitHub prerelease](https://github.com/naveenalavilli/nabsun/releases/tag/v1.0.0),
from [PR #23](https://github.com/naveenalavilli/nabsun/pull/23).
These notes describe implemented changes, not certification of the full roadmap.

### Fixes

- Dictation can be closed with its Close button, Escape or a second microphone
  click, including during startup, after errors and when only system dictation
  guidance is available. Closing cancels capture and ignores late speech.

### New

- Attach images and files to a chat. Supported readers include text, CSV, TSV,
  XLSX and text-based PDF. Images have previews and can be read by compatible
  vision models. Attachments belong to their conversation.
- Dictate into the chat draft on Windows using installed desktop speech
  languages. Recording asks for consent, stops on request and never sends a
  message automatically. macOS/Linux provide system dictation guidance.
- Import or paste datasets, save parameterized workflows, and replay data-entry
  rows without a model when the workflow still matches the page.
- Pause, resume and review batch work, with durable checkpoints, per-row results,
  failure screenshots and CSV/JSON reports. Uncertain rows require review before
  another attempt.
- Upload chat-attached files to approved website fields and read downloads owned
  by the running chat.
- Review assistant activity in a full workspace with integrity checks, export,
  retention controls and fingerprinted page/typed values.
- Choose site permissions and configure network authentication, proxies and PAC
  URLs through application-owned controls.

### Improvements and fixes

- More reliable mouse and keyboard actions, with hit testing, cancellation,
  credential protection, iframe routing and open shadow-root support.
- More approachable Getting started guide, consistently sized desktop toolbar
  controls, and a brighter transparent half-sun icon.
- Task-bound CLI browser access, host action/time limits, per-action history and
  credential revocation on Stop or completion.
- Isolated plugin processes, source/configuration review for integrations,
  filtered inherited environment variables, and independent integration switches.
- Fixed inactive-window input on Linux, native dropdown selection on macOS,
  macOS plugin path aliases, stale PAC configuration, and late callbacks that
  could recreate a deleted chat.
- Expanded regression coverage across Windows, macOS and Linux. The scripted
  browser-task benchmark improved from 63/111 to 111/111 attempts. A forced-close
  workflow test resumed after row 20 and completed exactly 50 submissions without
  duplicates or model calls. These are fixture results, not a general model
  accuracy score.

### Upgrade notes

- Old global "always allow" grants are revoked with a migration notice. New
  approvals can apply once, to the current task on a site, or to a tool/site for
  24 hours; saved site grants can be revoked in Settings.
- New or changed plugins and MCP configurations require review. MCP servers must
  use an installed executable or entry script; dynamic runners such as `npx`
  are no longer accepted. MCP servers remain trusted native code.
- Visual image analysis requires a compatible model with image support enabled.
  Dictation language choices depend on installed Windows speech recognizers.
- Native macOS dropdowns use character type-ahead. Ambiguous labels and some
  other controls use explicitly reported DOM compatibility fallbacks.

### Still pending

Bundled-model task reliability, tiered routing/model evaluation, profiles/private
mode, slimmer distribution and wider release certification remain unfinished.
Production installer/signing/notarization and licensing decisions are deferred.
See the [implementation and verification record](docs/improvement-status.md).

## 0.1.13 - Published 2026-11-03

- Fixed destroyed-window exceptions caused by timers and callbacks completing
  during shutdown.
- Simplified the assistant header and made everyday controls easier to find.
- Added page-focused Chromium DevTools controls for developers.
- Improved first-use guidance and kept advanced controls available.
- Fixed cold macOS packaged-engine verification and preserved valid package
  signatures during verification.
- Included the full-window Settings and visual setup changes prepared for 0.1.12.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.13)
and [changes since the previous published version](https://github.com/naveenalavilli/nabsun/compare/v0.1.11...v0.1.13).

## 0.1.12 - Draft only

No public publication date or remote version tag was found. A draft GitHub
release exists; these changes subsequently appeared in published 0.1.13.

- Replaced the sliding Settings panel with a full browser workspace and visual
  first-use setup.
- Modernized controls with accessible switches and consistent styling.
- Aligned window controls with Windows conventions and native macOS traffic lights.

Sources: [Settings workspace PR #19](https://github.com/naveenalavilli/nabsun/pull/19)
and [version preparation PR #20](https://github.com/naveenalavilli/nabsun/pull/20).

## 0.1.11 - Published 2026-10-25

- Let the assistant remain attached or move into a detached window.
- Added independent assistant text zoom from 75% to 200%.
- Added queued follow-up prompts with cancellation before they start.
- Fixed Stop handling for running tasks, pending prompts and CLI processes.
- Preserved chat state and drafts across assistant visibility/window changes.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.11)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.10...v0.1.11).

## 0.1.10 - Published 2026-10-14

- Simplified the Assistant panel and kept model selection in Settings.
- Made color-mode selection consistent with the rest of the interface.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.10)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.9...v0.1.10).

## 0.1.9 - Published 2026-10-12

- Added first-run onboarding and a refreshed model picker with search, custom
  model IDs and remembered choices.
- Added Classic, Playful, Blossom and Ocean appearances with light, dark or
  system color mode.
- Added update notifications at startup and every 24 hours, with a manual check
  in Settings. Update installation remained manual.
- Improved address-bar editing, keyboard navigation and suggestions.
- Made Settings report save failures and preserve previous values; fixed
  duplicate sections during overlapping refreshes.
- Removed inconsistent browser-identity overrides to improve site compatibility.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.9)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.8...v0.1.9).

## 0.1.8 - Published 2026-09-23

- Reduced page snapshots and added paginated text reads.
- Compacted older observations and stale screenshots while preserving action
  records, with a configurable hosted-request input-token budget.
- Added searchable on-device memory with bounded notes, deletion and local-only
  sharing by default.
- Displayed token totals in chat and preserved them across restarts.
- Improved Anthropic caching and provider usage accounting.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.8)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.7...v0.1.8).

## 0.1.7 - Published 2026-09-22

- Added macOS Apple silicon archive distribution and strengthened native payload
  checks and file hashing.
- Improved Codex/Claude installation, sign-in, account status and cancellation.
- Fixed OAuth login popups returning users to the original sign-in screen by
  preserving their connection to the originating tab, shared sessions, POST data
  and referrers.
- Improved application IPC boundaries, external-link handling and documentation.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.7)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.6...v0.1.7).

## 0.1.6 - Published 2026-09-21

- Hardened macOS builds, platform-specific engine checks and release verification.
- Made signature verification distinguish certificate-signed releases from
  unsigned verification builds.
- Added the version-bump release helper and CI draft-release workflow.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.6)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.5...v0.1.6).

## 0.1.5 - Published 2026-09-17

- Added optional personal context through `soul.md`, with local-only sharing by
  default and Settings controls for editing/sharing it.
- Added release automation and refined documentation and browser controls.
- Included the personal-context work prepared under development version 0.1.4.

[GitHub release](https://github.com/naveenalavilli/nabsun/releases/tag/v0.1.5)
and [changes](https://github.com/naveenalavilli/nabsun/compare/v0.1.3...v0.1.5).

## 0.1.4 - Development snapshot

The package version appeared during personal-context development. No matching
release or version tag was found; this is not recorded as a separate public release.
The work was included in 0.1.5.

Source: [personal-context implementation](https://github.com/naveenalavilli/nabsun/commit/c60aa55baf6b21d7e07263737cfa947c78abd11d).

## 0.1.3 - Historical tag

The remote tag exists, but no published GitHub release was found in the current
release records. A publication date is therefore not assigned.

- Updated the application icon.
- Reduced verbose assistant output by default and added controls for detailed traces.
- Changed browser identity headers and site-compatibility settings. These older
  overrides were subsequently removed in 0.1.9.
- Included the earlier preview's visual, session-recovery and CI fixes.

[Tagged source history](https://github.com/naveenalavilli/nabsun/commits/v0.1.3/).

## 0.1.2 - Local historical tag only

A local tag identifies commit `a906669`, but no remote tag or GitHub release was
found. That commit is not an ancestor of the 0.1.3 tag; it is not treated as proof
that a public 0.1.2 release shipped.

- Fixed migration from the earlier profile name, using a completion marker and
  staging interrupted copies instead of treating an empty directory as migrated.
- Retained failed session writes in memory so later recovery could preserve
  both the user's request and the assistant's response.

Source: the local `v0.1.2` tag and its commit message. No public source URL is
claimed for this local-only record.

## 0.1.1 - Historical tag

The remote tag exists; no published GitHub release or publication date was found.

- Kept an assistant turn from failing solely because its history could not be
  written, preserving the visible answer despite a persistence error.

[Tagged source history](https://github.com/naveenalavilli/nabsun/commits/v0.1.1/).

## Beta - Historical preview tag

The remote `Beta` tag points to a snapshot whose package version is 0.1.1. It is
listed separately because it contains changes after the `v0.1.1` tag. No published
GitHub release or publication date was found for this tag.

- Refreshed the color palette and internal pages.
- Normalized internal-page Content Security Policy hashes across line endings.
- Improved profile migration, session persistence and Windows CI artifact uploads.

[Tagged source history](https://github.com/naveenalavilli/nabsun/commits/Beta/).

## 0.1.0 - Initial historical tag

The remote tag exists; no published GitHub release or publication date was found.

- Initial Chromium-based browser with tabs, bookmarks, history, downloads and
  saved-password support.
- Built-in local inference, cloud-provider adapters, Codex/Claude CLI connections,
  and an external MCP bridge with approval-gated browser tools.
- Plugin/MCP integration and partial unpacked Chrome-extension support.
- Refreshed browser chrome and corrected dark mode on internal pages.

[Tagged source history](https://github.com/naveenalavilli/nabsun/commits/v0.1.0/).

## Maintaining this file

1. Add user-visible changes to the unreleased version as they are implemented.
2. When bumping `package.json`, add or update the matching entry here. Keep
   unfinished work and compatibility changes explicit.
3. Before publishing a GitHub draft, copy its matching entry into the release
   description while retaining the platform/download instructions.
4. Once published, record its actual publication date in America/Chicago and link
   the GitHub release. A merge, successful CI run or tag alone does not mark it published.
5. Preserve historical entries. Add corrections with evidence, and do not invent
   missing versions, publication dates or verification results.
