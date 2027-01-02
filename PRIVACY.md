# Privacy notice

Updated December 31, 2026. Applies to the Nabsun desktop browser and identifies
the separate website's data handling. Nabsun is maintained by Naveen Alavilli.
Questions: code@naveenalavilli.dev. Do not send passwords or private files in a
public issue.

## On your device

Nabsun stores browser history, cookies, site storage, bookmarks, settings, chats,
attachments and activity records in your local application profile. Approved
file edits can create local backups. Some credentials use operating-system
protection; the profile and chat files are not a separately encrypted vault.
Private browsing does not make online requests anonymous to websites or services.

The optional local model performs inference on your computer once installed. The desktop browser
has no product analytics. The browser and optional integrations may still connect to the internet.

## Importing from another browser

Opening the import guide checks this computer for supported browser profiles.
You choose which profile and data to copy. Nabsun processes the import locally
and saves bookmarks, history and saved workspaces in your Nabsun profile.
Reading a browser database can create temporary local copies during import.
The importer does not send these records to an AI service.

Passwords require a separate CSV file that you select. Nabsun uses operating
system protection for saved passwords. The exported CSV remains readable on
disk. Check the import results and confirm your original logins are available
before deleting the CSV.

## Feedback and crash reports

Use Settings → Send feedback to send a category, message, and optional reply
email. The desktop form includes the app version and operating system by
default. Uncheck the box before sending to omit those details. Automatic crash
reporting is off by default. If you turn it on in Help, Nabsun sends the
app version, operating system, and reason for qualifying renderer crashes.
These reports omit memory dumps, URLs, files, and chat content. You can
turn off future reports from the same menu.
Reports are stored in a restricted Firestore collection and expire after 90 days.

After a Local AI download fails, **Send download report** shares the failure
stage, error code, app version, and operating system. Nabsun sends this report
only when you select that button.

## Websites and routine connections

Websites you open communicate with their operators, receive network information
such as your IP address, and may store cookies. Search queries go to the selected
search engine. Website permissions are managed separately from assistant access.

Built-in tracking controls are available in regular and private windows under
**Settings → Browsing & data**. The controls use rules shipped with the app to
block known ad, tracker, and fingerprinting requests. The fingerprinting control
also limits WebRTC local address exposure. Cookie notice hiding changes how
supported notices are displayed and does not select a consent option or clear
cookies. These controls do not send reports about blocked requests or hidden
notices.

Nabsun checks GitHub for a newer release at startup and periodically (currently
every 24 hours). This request exposes ordinary connection information to GitHub;
the update checker does not include chat text or local file content. Update
downloads are automatic only for eligible packaged stable Windows/macOS builds
with the embedded official update feed; they contact GitHub and its download
hosts and install on restart or quit. Prereleases, development builds, portable
Windows builds, Linux, and unsupported update configurations use manual downloads.
Development setup downloads the engines, model weights, and dependencies from
their respective sources.
Choosing the in-app Local AI download contacts Hugging Face and its approved
content-delivery hosts. Nabsun verifies the pinned file before making it available.

## Optional online assistants

Choosing Claude, OpenAI/Codex, GitHub Copilot, or another remote endpoint sends requests to that
service. If you configure your company's endpoint, the assistant sends model
requests there. These may include your message, conversation context, tab information,
attached page text, images, files, saved notes if enabled, and tool results needed
for the task. A locally installed agent CLI can still use a cloud model. File
access approval controls which files Nabsun can access; it does not guarantee
that their contents stay on-device when a remote assistant uses them.

The provider's terms govern retention, processing and possible training use.
Nabsun does not promise that remote requests have zero retention, zero training,
or complete automatic redaction. To keep model inference local, use the downloaded
local model or an independently verified local endpoint and avoid remote tools.
Changing providers or disconnecting a folder does not recall data already sent.

GitHub Copilot sign-in uses a GitHub device code. The Copilot runtime stores
credentials through the system credential store, and Nabsun saves the selected
account ID in its local profile.

## Integrations and sharing

Enable only plugins, extensions and MCP servers you trust. They may have their
own filesystem/network access and privacy practices. A local bridge connects
authorized clients to Nabsun tools; the connected client may use remote services.
The approval mode you choose affects when actions require confirmation. Review
content before posting, uploading, submitting forms or sharing diagnostic logs.

Provider references: [Anthropic](https://privacy.claude.com/),
[OpenAI](https://openai.com/policies/privacy-policy/),
[GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
Custom endpoints, websites and integrations have their own policies.

## Control and removal

You can choose a local assistant, disable integrations, disconnect approved
folders, and remove chats/site data through the available app controls. Local
backups, downloads and files outside the profile may remain. Uninstalling Nabsun
preserves its profile by default so an upgrade does not erase your information.
Removing local data does not delete copies already held by external services;
use the relevant service's deletion process for those copies.

## The nabsun.com website

The marketing website uses Google Analytics on production domains. The test
hosting site disables that integration. Website analytics is separate from the
desktop application. Hosting and analytics providers receive ordinary web request
information; [Google's privacy policy](https://policies.google.com/privacy) applies
to its processing. Links to GitHub, LinkedIn and other services take you to their
respective policies. Requests you send to the maintainer are used to address the
request; do not include more personal information than necessary.

## Offline voice input

Assistant dictation uses bundled Whisper Base and whisper.cpp on your computer.
Clicking the microphone starts recording directly, subject to system microphone
permission. Capture stops after at most 60 seconds and keeps audio in memory
rather than saving recording files. A waveform and Stop control indicate capture.
Escape, leaving the chat, or closing dictation cancels capture. Audio is not uploaded to a speech service or your AI
provider. The transcript is added to the draft; if you press Send, the text is
handled by your selected assistant provider like any other message. Website
microphone permissions are separate from assistant dictation. Only the default
microphone is captured; meeting-tab audio and system audio are not captured.
