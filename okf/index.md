---
okf_version: "0.3"
type: Index
title: OpenWhispr fork knowledge
description: Notes for the chirag127 fork of OpenWhispr/openwhispr, a voice dictation Electron app.
license: MIT
---

# OpenWhispr fork knowledge

## Notes

- `AGENTS.md`: branch rule and build, test and lint commands.
- `FORK.md`: fork-only features (Also enhance, context sources, per-app
  profiles, paste swap, GitHub data sync, Unified dictation).
- `CLAUDE.md`: upstream technical reference.

## Decisions

- (2026-12-10) Upstream sync is a merge of upstream `main` into fork `main`,
  not a rebase, so published history is never rewritten.
- (2026-12-10) After upstream moved the LLM tabs into
  `src/components/settings/LlmsSection.tsx`, the fork's cleanup settings
  live there too. The Unified dictation fold wraps upstream's
  `DictationPanel` in `SettingsPage.tsx`.
- (2026-12-10) `getCleanupSystemPrompt` takes upstream's `promptTemplate`
  as its 7th argument and the fork's enhance options as its 8th; an object
  in the 7th place is still read as enhance options.
