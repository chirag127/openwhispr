# Agent instructions (fork)

This is a personal fork of [OpenWhispr](https://github.com/OpenWhispr/openwhispr).

- Technical reference: `CLAUDE.md` (upstream's, kept as is).
- Fork-only features and settings: `FORK.md`.
- Fork knowledge notes: `okf/index.md`.

## Branches

- `main` holds upstream `main` plus all fork changes. Sync it by merging
  upstream `main`; never force-push it.
- Upstream PRs use one short-lived branch cut from upstream `main`, deleted
  once the PR is merged or closed.

## Commands

| Job            | Command                                             | Healthy output                |
| -------------- | --------------------------------------------------- | ----------------------------- |
| Install        | `npm ci`                                            | exit 0                        |
| Typecheck      | `npm run typecheck`                                 | no output, exit 0             |
| Lint           | `npm run lint`                                      | `0 errors` (warnings allowed) |
| Renderer build | `npm run build:renderer`                            | `built in`                    |
| Model registry | `npm run model-registry:verify`                     | `Catalog is valid`            |
| i18n           | `npm run i18n:check`                                | `consistent`                  |
| One test file  | `node --import tsx --test --test-force-exit <file>` | `fail 0`                      |

The full `npm test` run is very slow on Windows; run single files or the
fork's own test files.

## After each upstream sync

- Re-check the GitHub data sync secret filter
  (`test/helpers/githubDataSync/settingsFilter.test.js`) against new
  upstream settings keys.
- Run `node scripts/rename-color-tokens.js --dry <fork files>` if fork files
  still use old color class names.
