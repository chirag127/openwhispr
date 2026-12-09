# OpenWhispr fork notes

This is a personal fork of [OpenWhispr](https://github.com/OpenWhispr/openwhispr). It keeps the app name and the "Clean up" label. The features below exist only in this fork. Technical details for contributors are in the "Fork features" section of `CLAUDE.md`.

## Also enhance

A switch in Settings, under Clean up. When it is on, the cleanup model also:

- fixes misheard words from context, such as names, paths, identifiers and jargon;
- rewrites rambling speech into a clear prompt when you dictate into Claude Code, Codex or a chat box;
- formats text for the target app: Markdown in chat, commit style in git, plain commands in terminals, email style in Outlook.

There is no "never add content" rule. This was a deliberate choice.

Settings:

| Key                            | Default                  | Meaning                                         |
| ------------------------------ | ------------------------ | ----------------------------------------------- |
| `cleanupEnhanceEnabled`        | on                       | Global switch                                   |
| `cleanupEnhanceTimeoutSeconds` | 120                      | Wait before pasting the original words (30–600) |
| `cleanupEnhanceMaxTokens`      | 16384                    | Output token limit (1024–64000)                 |
| `cleanupAutoLearnTerms`        | on                       | Add corrected terms to the custom dictionary    |
| `cleanupPasteSwapNotice`       | on                       | Show the raw-vs-cleaned notice after a paste    |
| `pasteSwapHotkey`              | `CommandOrControl+Alt+Z` | Swap hotkey, active for 15 s after a paste      |

Enhance works with your own API key, a custom endpoint or a local model. OpenWhispr Cloud cleanup and AssemblyAI cleanup do not use it.

## Context sent with each cleanup

Each source has its own switch, and all are on by default:

| Source                    | Key                              | Limit (default)                                                      |
| ------------------------- | -------------------------------- | -------------------------------------------------------------------- |
| Active window screenshot  | `cleanupContextScreenshot`       | Target window only                                                   |
| Text around the cursor    | `cleanupContextCursorText`       | `cleanupContextSurroundingChars` (4000)                              |
| App name and window title | `cleanupContextAppInfo`          |                                                                      |
| Recent dictations         | `cleanupContextRecentDictations` | `cleanupContextRecentCount` (10), `cleanupContextRecentMinutes` (60) |
| Claude Code session       | `cleanupContextClaudeSession`    | `cleanupContextClaudeMessages` (40)                                  |
| Terminal output           | `cleanupContextTerminal`         | `cleanupContextTerminalLines` (400)                                  |
| OpenWhispr history        | `cleanupContextHistory`          | `cleanupContextHistoryCount` (20)                                    |
| Git state                 | `cleanupContextGit`              | `cleanupContextGitCommits` (10)                                      |

Privacy:

- Context is sent as is to your cleanup provider. There is no redaction.
- Password fields are always skipped.
- The screenshot is off when an organization policy blocks screen capture.
- Nothing from the context is written to logs; logs carry sizes and timings only.
- If the model rejects the screenshot, cleanup runs again without it.

## Per-app profiles

`cleanupAppProfiles` holds one entry per app. Each entry matches a program file (for example `code.exe`) and an optional window title fragment. It sets Also enhance to inherit, on or off, and can add up to 4000 characters of instructions to the cleanup prompt. Windows Terminal, VS Code and Outlook come as starting entries.

## Raw-vs-cleaned swap

After a paste where your words changed, a notice shows for 15 seconds. "Paste original" replaces the pasted text with your raw words, and pressing it again swaps back. "Copy original" copies them. The swap works on Windows only, and only while the same window has focus. It is offered as copy-only for multiline text in a terminal or text over 2000 characters.

## Auto-learn dictionary

When enhance corrects a term from context, the model lists it in a hidden trailer. That trailer is never pasted. Terms that are short, appear in the output and are new are added to the custom dictionary, and a notice names them.

## GitHub data sync

This replaces the paid cloud backup. Find it in Settings, under Privacy & Data.

What is synced:

- history text and metadata (no audio, no error messages);
- custom dictionary and snippets;
- notes (export only; switch with `githubSyncIncludeNotes`);
- non-secret settings and non-secret `.env` keys.

What is never synced: API keys, sign-in tokens, any key that looks like a key, token, secret, password, credential, session, cookie or auth value, hotkeys, device-local settings, audio, databases and caches.

How it works:

- The working copy lives in `userData/github-data-sync/repo`.
- A pass runs 20 seconds after start, then every `githubSyncIntervalMinutes` (default 15), on "Sync now", and on quit.
- Each pass fetches, merges in memory, writes the files, commits only when something changed, and pushes. A rejected push retries once.
- Merging never deletes local rows. History and dictionary entries are a union. For settings, the newest change wins; on the first sync the remote wins.
- It uses your installed `git` and its credential helper (for example `gh auth login`). No token is stored in the app or the repository.
- Errors show in the "Last sync" line and never block dictation.

Settings: `githubSyncEnabled` (default on), `githubSyncRepoUrl` (default `https://github.com/chirag127/openwhispr-data.git`), `githubSyncIntervalMinutes` (5–1440), `githubSyncIncludeNotes`. These stay on the device and are not synced.

## Unified dictation

A page in Settings, under AI Models > Unified dictation (`dictationModel`, alias `unifiedDictation`). It is on by default in this fork. When it is on, each dictation sends one request to your Clean up endpoint. The request carries:

- the recording;
- a screenshot of the active window, taken when you press the hotkey;
- the cleanup prompt with your full custom dictionary;
- the enhance rules, when Also enhance is on.

The model returns the finished text, and it is pasted. There is no separate speech-to-text call. The default model is `dictation` at low effort. "Test with audio" sends one second of silence to verify that the endpoint accepts audio input.

If the request fails or times out, Speech to Text and Clean up run as before. Voice assistant, translation, meetings and upload are unchanged. When the switch is off, the Unified dictation page shows only its switch row, and the Speech to Text and Clean up tabs stay upstream's.

## What was sent

Each History row from a one-pass dictation has a "What was sent" menu item. It shows the model, the chosen effort (and the effort the request body actually carried, when that differs), the result (sent and used, fell back, failed or no speech), the full system prompt, the full message text, each prompt section, the audio (with a player while History keeps the recording), tokens, timings and a small screenshot thumbnail. The Unified dictation page has a "Last request" group with the same inspector for the newest record, plus a "Keep a local copy of what was sent" switch (on by default).

Privacy:

- Records stay on this device, in `userData/send-records`. They are never synced.
- They keep the prompt, the context text and a 320 px thumbnail. The full screenshot and API keys are never stored.
- They follow audio retention. They are deleted with their History row, with that row's recording, with "Delete all audio", with account data deletion and with Reset app. Clear history also removes records no row ever claimed.
- A cancelled dictation keeps no record.
- Nothing is stored while "Keep a local copy" is off, or while local history or audio retention is off.

The one-pass request and "Test with audio" go to one endpoint, once: a gateway path's 404 is not re-sent to another base.

## Voice Assistant "Transcription failed" (#3369)

The cause was on every platform, not only Windows: the streaming-only Gemini 3.5 Transcribe Live model was sent to Gemini's batch API.

"Transcription failed" on every voice assistant command was fixed upstream in PR #3410 (1.12.2). This fork adds a regression test, `test/helpers/voiceAssistantBatchModel3369.test.js`, which may also go upstream.

## Development notes

- A running dev instance hot-reloads renderer changes. `main.js` and `preload.js` changes need a restart, so the settings show "Restart OpenWhispr to use …" until then.
- Run single test files: `node --import tsx --test --test-force-exit <file>`.
