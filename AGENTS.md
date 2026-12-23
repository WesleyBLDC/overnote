# Overnote: agent instructions

## Read first

- `README.md` and `CONTRIBUTING.md`: setup, project layout, testing, style, and commits.
- `docs/architecture/system-design.md`: the big picture (why one native helper serves both `Overnote.app` and the Raycast extension, the C4 views, the main data flows).
- `docs/architecture.md`: the protocol of record; read the section you touch for any method, type, path, schema, or core API detail.
- `docs/clean-room.md` before your first change.

## Rules

- Clean room: build only from this repository's docs, code, and tests plus public library documentation; never read the Raycast app bundle or any reverse-engineering output.
- Put effort into what people hit in daily use: no code, tests, or abstractions for rare edge cases, and no unit test an end-to-end check already covers.
- Testing follows the Testing policy in `CONTRIBUTING.md`: keep unit tests to the essentials and delete redundant ones in areas you touch; a feature is done only when its end-to-end test passes; run `npm run verify` before calling work done.
- GitHub runs no checks on pull requests: `npm run verify` on this Mac is the only gate, so never merge without it.
- Protocol changes update `docs/architecture.md` in the same change as the code, with a protocol version bump.
- `main` only moves through a merged pull request: work on a branch and open one; never push to `main` or force push.
  To catch up with `main`, merge `origin/main` into the branch rather than rebasing a pushed branch.
- Keep parts small and decoupled: a rule lives apart from the I/O that applies it, so it can be read and tested without AppKit, a socket, or the file system.
- When work moves through stages, name the states and the allowed moves in one place (`PanelShowState` in `PanelState.swift`, `drawerReducer` in `drawer.ts`), never as scattered flags or optionals.
- `prosemirror-view` and `prosemirror-flat-list` are pinned exactly, since `prosemirror-view` 1.45.0 drops a typed space after a failed autosave; move them together, and only when `autosave.spec.ts` passes.
- Prettier formats every file it supports; Claude Code's hook formats each edited file, and other agents run `npx prettier --write <files>`.
- Prose: no dashes as punctuation (hyphens in compound words are fine), and one sentence per line in Markdown.

## The fast loop

Use the smallest check that can fail for the change, then the full gate once before landing.

| To check | Run | Takes about |
|---|---|---|
| How the UI looks, in every state, size, and scheme | `npm run shots:ui -- --state search,settings --size compact`, then open the `sheet-*.png` it prints | 5 s |
| One behaviour | `cd editor && npx playwright test search -g "sort"` (starts its own servers) | 3 s |
| Types, lint, formatting, and unit tests | `npm run verify:fast` | 5 s |
| One part of the gate | `npm run verify -- smoke` (any words from a step's name) | |
| Everything, before landing | `npm run verify` | 30 s |

A passing step prints one line, and a failing one prints its output; the full logs are in the folder named at the end.

## User docs in the same change

Ship user-visible changes with their docs:

- `README.md` Features, Usage, Install, or command tables, when behaviour, shortcuts, requirements, or install steps change.
- `docs/install.md`, when install, update, backup, or uninstall steps change.
- `docs/writing-notes.md`, when Markdown rendering or writing guidance changes.
- `media/*.png`, when chrome the README shows changes (accent, toolbar, Search and its All actions, hero note, panel geometry): refresh with `npm run shots:readme` as `CONTRIBUTING.md` Screenshots describes, and never copy Playwright baselines into `media/`.
- `CHANGELOG.md` only when the maintainer asks.

Keep the README short; long guides belong under `docs/`.

## Keeping docs and rules current

Docs describe what is on `main` today, never what used to be.

- When a feature merges, the same pull request (or the main session right after the merge) updates every doc it changes: this file, `README.md`, `CONTRIBUTING.md` (layout table, testing, style), `docs/architecture.md`, and `docs/architecture/system-design.md` (the parts table, the flows, and the C4 views).
- Prune as you go: delete rules, paragraphs, and table rows that no longer match the code, instead of adding a correction next to them.
- Keep this file short: a rule earns its line only if an agent would get it wrong without it.

## Learning

Turn every mistake or better way into a durable fix, so the next agent does not repeat it.

- When a guard blocks you, a review finds a bug, a test was flaky, or you find a faster workflow, add one line to the right place in the same pull request: a rule here, a step in a skill under `.claude/skills/`, or a check in `scripts/verify.mjs` when it can be automated.
- Prefer automating the lesson (a script, a test, a lint) over writing it down.
- Repo skills: `.claude/skills/ship-feature` (branch to merged PR with docs), `.claude/skills/ui-change` (editor UI work, screenshots, and baselines), and `.claude/skills/editor-change` (Tiptap schema, extensions, and plugins, built-ins first).
  Update a skill when its steps go stale; create a new one when a workflow repeats a third time.
