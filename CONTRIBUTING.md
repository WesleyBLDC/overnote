# Contributing to Overnote

Thanks for your interest in Overnote!
This guide covers how to set up the project, how it is organized, and the few rules that keep it healthy.
Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs:** open an issue with the Bug form, with steps to reproduce.
- **Ideas:** open an issue with the Feature idea form, and check the roadmap in the README first.
- **Security problems:** report them privately, as [`SECURITY.md`](SECURITY.md) describes, never in a public issue.
- **Questions:** [`SUPPORT.md`](SUPPORT.md) lists where to look.

For code, discuss anything bigger than a small fix in an issue first, so the work fits the plan before you spend time on it.
Keep pull requests small and focused, one change each, and fill in the pull request template.

## Development setup

You need:

- macOS 14 Sonoma or later.
- [Raycast](https://www.raycast.com), installed and signed in, for `npm run dev` and the extension (the app needs only `npm run app:install`).
- [Node.js](https://nodejs.org) 22 or later.
- The Xcode Command Line Tools (`xcode-select --install`); full Xcode is not required.

Then:

```sh
git clone https://github.com/WesleyBLDC/overnote.git
cd overnote
npm install
npm run dev
```

`npm run dev` builds the editor and the Swift helper, then runs the extension in Raycast development mode, with every change live:

- Extension code (`src/`) reloads in Raycast on save.
- Editor code (`editor/`, `packages/core/`) rebuilds on save, and the open panel saves the note and reloads with the new build within about a second.
- Helper code (`helper/`) rebuilds when it changes, and the next Raycast command restarts the helper.

Bind a hotkey to **Toggle Overnote** in Raycast Settings to open the panel.
The panel works on your real notes, as in any install.
Stop with ⌃C: Raycast keeps the extension, still running this checkout's last build.
To go back to a release, run `npm run install-extension` in the release folder.

To try the app instead, `npm run build:app` assembles `dist-app/Overnote.app` from the same editor and helper builds, and `npm run app:install` copies it to `/Applications` ([docs/install.md](docs/install.md#overnoteapp)).
The build takes about a second once the helper and editor are built, and `npm run verify` runs it with a headless check.

For editor work you often do not need Raycast at all:

```sh
npm run dev -w editor
```

The dev server listens on port 5199.
Set `OVERNOTE_HARNESS_PORT` to use another port, for example when two worktrees run the browser harness at once.
The Playwright suite starts its own servers on that port and on `OVERNOTE_PREVIEW_PORT` (default one lower, 5198) and never reuses a running one.
`npm run verify` picks a free pair on its own when `OVERNOTE_HARNESS_PORT` is unset.

This serves the editor in your browser with an in-memory mock of the helper (`editor/src/dev/mockBridge.ts`).
Add `?seed=empty` to the URL to start with no notes.

## Project layout

| Path | What lives there |
|---|---|
| `package.json` | The Raycast manifest and the root scripts |
| `src/` | The Raycast extension: thin command files (`toggle-notes.ts`, `open-notes.ts`, `create-note.ts`, `search-notes.tsx`, `recently-deleted.tsx`, `menu-bar.tsx`, `check-for-updates.ts`) |
| `src/domain/` | Helper launcher, socket client, read-only database queries, and other logic with no Raycast imports |
| `src/api/`, `src/hooks/`, `src/components/` | Calls into the helper, React hooks, and shared list and detail views |
| `packages/core/` | `@overnote/core`: the ProseMirror schema, Markdown, HTML, and text serializers, and title rules, shared by the editor and the extension |
| `editor/` | The Vite, React, and Tiptap editor that runs inside the panel; builds to `assets/editor/`; Search (⌘P and ⌘K) is `editor/src/ui/CommandPanel.tsx`, with every command in `editor/src/search/actions.ts` and the All actions layout, sort menu, and match marks beside it; the terminal drawer (xterm.js) is in `editor/src/terminal/` |
| `helper/` | `OvernoteHelper`, a Swift package: the floating panel, the web view, the socket server, and the SQLite repository; the same binary runs as `Overnote.app` in app mode (`AppMode.swift`, plus `GlobalHotkey.swift`, `StatusMenu.swift`, and `LoginItem.swift`); the terminal drawer's pseudo terminal is `TerminalBridge.swift`, with `TerminalSession` and `TerminalLauncher` in `OvernoteCore` |
| `packages/core/tests/fixtures/` | Serialization fixtures: input Markdown and the exact expected outputs |
| `dist-app/` | `Overnote.app`, built by `scripts/build-app.sh` (`npm run build:app`); generated, not committed |
| `scripts/` | Helper build, the app bundle build (`build-app.sh`, also behind `npm run app:install`), the full local suite (`verify.mjs`), the colour token guard (`check-theme-tokens.mjs`), the React pin guard (`check-react-versions.mjs`, which keeps the editor and extension on the React that `@raycast/api` pins), the Stylelint editor scope rule (`stylelint-editor-scope.mjs`, configured in `stylelint.config.mjs`), helper, window, and update end-to-end, the install and update scripts, release packaging and version checks, and the Raycast Store copy (`prepare-store.sh`), plus `dev.sh`, `prepare-assets.sh`, and `check-release.sh` |
| `docs/` | Architecture and protocol reference, install and release guides, and the clean-room process |
| `design/overnote/` | The finalized design handoff, kept as delivered: `SPEC.md`, the board images in `screens/`, the tokens in `tokens/`, reference HTML, icons, fonts, and the logo kit; the editor's `editor/src/styles/theme.css` carries its tokens |
| `metadata/` | Raycast Store screenshots, used by `scripts/prepare-store.sh` |
| `assets/` | Copies of the logo kit's files: the extension icon (`extension-icon.png`, 512 px), the app icon master (`brand/overnote-logo-1024.png`), and the menu bar template (`brand/menubar/`); the editor and helper builds are generated, not committed |
| `.github/` | The tag release (`workflows/release.yml`), issue forms, the pull request template, and Dependabot for the action pins |
| `media/` | README product shots (`npm run shots:readme`; see Screenshots below) |
| `scripts/readme-shots.mjs`, `scripts/ui-shots.mjs` | Regenerate `media/*.png`, and picture every screen for review (`npm run shots:ui`); both start the harness through `harness-server.mjs` |

## Screenshots (README)

`media/` is the product showcase in the README.
Refresh it in the same change whenever user-visible chrome that those shots show moves (accent, toolbar, Search and its All actions, hero content, panel size).

```sh
npm run shots:readme
```

The script starts its own editor harness and uses the Playwright WebKit already in this repo.
It stages the panel on a soft gradient at device scale 2 and writes `note-dark.png`, `note-light.png`, `actions-dark.png`, and `browse-dark.png`.
Do not copy files from `editor/tests/visual.spec.ts-snapshots/` into `media/`: those are 1× test fixtures, not Retina showcases.
While changing the UI, `npm run shots:ui` pictures every screen instead, at three panel sizes in dark and light, into a temporary folder with one contact sheet per size.
For Raycast Store images, refresh `metadata/` separately (private `tools/store-shots.mjs`, or real Window Captures before submit).

## The clean-room rule

Contributions are clean room: build only from this repository's docs, code, and tests plus public library documentation, never from the Raycast app bundle, its databases, or reverse engineering output, and never use Raycast's name, icon, colors, or branding.
Open an issue when behavior is unclear.
Read [`docs/clean-room.md`](docs/clean-room.md) before your first pull request.

## Testing policy

Overnote has few unit tests and many end-to-end tests.

- Keep unit tests to the essentials.
  Serialization is covered by the fixture runner over `packages/core/tests/fixtures/`.
  Beyond that, unit tests are only for logic end-to-end tests cannot reach cheaply, such as the fold rule the helper and the editor share, merging, database migrations, trash purge, backup retention, and the security checks on links and paths.
  Do not add a unit test for every function, and remove redundant ones when you touch an area: the suite was cut to the bare minimum on purpose.
  Aim for broad coverage of behaviour, not line counts: one test per rule, not one per input.
- Every feature closes with end-to-end tests that exercise it the way a person does:
  - editor behavior through Playwright against the real editor UI in the browser harness (`editor/tests/`), plus the shipped editor build against the real helper (`editor/tests/real-helper.spec.ts`);
  - helper and extension behavior through the real helper binary over its socket (`scripts/smoke-helper.sh`), the real panel and web view kept hidden (`scripts/smoke-panel.mjs`), and the Raycast commands with their data layer against it (`src/__tests__/commands.e2e.test.ts`);
  - full flows inside real Raycast in development mode (hotkey toggle, panel, typing, persistence across restarts).
- In Playwright, call `settle(page)` before you hover a row in a list that just opened: lists follow real mouse movement, so one move during the opening animation can be lost.
- A feature is done when its end-to-end test passes, not when its unit tests pass.

Testing targets macOS on Apple silicon only; Intel Macs and other platforms are not tested.
`npm run verify` is the only gate, and it runs locally: GitHub runs no checks on pull requests, only the release build on a tag.
Run the whole suite with one command:

```sh
npx playwright install webkit   # once
npm run verify
```

`npm run verify` typechecks, lints, builds the editor and the helper, runs every unit and end-to-end suite, and builds the extension.
Steps that do not depend on each other run side by side, so it takes about 25 seconds.
Compiling Swift adds most of a minute, but only when something in `helper/` changed: every worktree reuses the helper that was last built and tested from the same sources (kept in `.git/overnote-helper`).
A passing step prints one line and a failing one prints its output; every failure of the run is reported, and the full logs stay in the folder named at the end.
Add words from a step's name to run only those steps and what they need, for example `npm run verify -- smoke`.
For the editing loop, `npm run verify:fast` runs only the steps marked `fast` in `scripts/verify.mjs`: the guards, the three typechecks, ESLint, Stylelint, Prettier, the core fixtures, and the editor and helper unit tests.
It is a subset of the gate by construction and never replaces it before landing.
Playwright needs only WebKit, the engine of the native panel.
The panel window check (`scripts/e2e-window.sh`) shows the panel on screen and needs a logged in GUI session, so it is skipped for now and `npm run verify` does not run it.
Only the maintainer sets `OVERNOTE_WINDOW_E2E=1` to run it by hand.

For performance work, `bash scripts/perf.sh` seeds deterministic fixtures of 100, 1,000, and 10,000 notes plus single notes of about 1 KB, 50 KB, and 500 KB, times the real helper headless over its socket, and compares each run with the budgets in `scripts/perf/budgets.json`.
Budgets warn by default and fail the run only with `--strict`, and results land as JSON under `scripts/perf/results/`.
The harness is not part of `npm run verify`; [`scripts/perf/README.md`](scripts/perf/README.md) lists what it measures and what it does not.

To run one suite at a time:

```sh
npm run lint                     # ray lint: manifest, ESLint, and Prettier for the extension
npx eslint src scripts editor packages/core  # all TypeScript and scripts
npx stylelint "editor/src/styles/**/*.css"  # editor stylesheets
npm run typecheck
npm test                         # extension unit tests and helper socket tests
npm test -w packages/core        # serialization fixtures and core essentials
npm test -w editor               # editor unit tests
npm run test:e2e -w editor       # editor end-to-end (WebKit, plus a Chromium build check)
bash helper/test.sh              # helper unit tests
bash scripts/build-app.sh --check  # build Overnote.app, check its signature, version, and app mode (headless)
bash scripts/smoke-helper.sh     # helper end-to-end over its socket
node scripts/smoke-panel.mjs     # the real panel and web view, never shown
bash scripts/e2e-window.sh       # panel window behavior end-to-end
bash scripts/e2e-update.sh       # install, update, backups, and restore end-to-end (headless)
```
Every suite that starts the helper points `OVERNOTE_BACKUP_DIR` at a temporary folder, so tests never write into your real backups, and the extension tests point `OVERNOTE_SUPPORT_DIR` at one too, so they never open your real notes.
Keep it that way when you add one.

Flaky tests count as failures.
If you see one, even outside your change, please fix it or open an issue.
End-to-end tests must hold on a busy machine: wait on the state the test cares about (web-first assertions, `expect.poll`, or `page.clock` for timers), never on fixed sleeps, wall clock bounds, longer timeouts, or retries.
Before landing a new or changed spec, run it with `npx playwright test <spec> --repeat-each=20` from `editor/` while the machine is under load.

## Style

- Formatting and linting follow `npm run lint` (`ray lint`: Raycast's manifest checks, ESLint, and Prettier) for the extension in `src/`.
- ESLint covers all the code with the root `eslint.config.js`: `npx eslint src scripts editor packages/core`.
  The extension keeps Raycast's config, and the editor and `@overnote/core` use typescript-eslint and the React hooks rules.
- Stylesheets use Stylelint (`stylelint.config.mjs`): the recommended rules catch mistakes such as duplicate selectors, and `overnote/editor-scope` keeps note content styles in `editor/src/styles/editor.css` scoped to `.note-editor`, and every other stylesheet out of the editor.
- Prettier formats the whole repository with one config: `npx prettier --check .` (verify runs it), and `npx prettier --write .` to fix.
- `.editorconfig` mirrors those settings for editors, and Swift keeps a four space indent.
- Claude Code sessions opened in this repo format every file they edit with Prettier, worktrees included, through `.claude/hooks/format.sh`.
- Markdown files are not formatted by Prettier (`.prettierignore`), and the serialization fixtures and benchmark results are never reformatted.
- In Markdown docs, put each sentence on its own line, and do not use dashes as punctuation (hyphens in compound words are fine).

## Commit conventions

- Keep the subject short, in the imperative, and in sentence case, for example `Add find and replace to the editor`.
- Prefix the area when it helps: `Helper: …`, `Editor: …`, `Protocol: …`.
- Explain the why in the body when it is not obvious from the diff.
- Keep commits focused: one logical change each, with its tests.
- Never edit generated files by hand (for example the editor build in `assets/editor/` or `raycast-env.d.ts`).

## Proposing protocol changes

[`docs/architecture.md`](docs/architecture.md) is the single source of truth for how the extension, the helper, the editor, and `@overnote/core` talk to each other.

1. Open an issue that describes the change, why it is needed, and which components it touches.
2. Once agreed, update `docs/architecture.md` in the same pull request as the code, and bump its protocol version as its Protocol versioning section describes.
3. Update every caller and the mock bridge (`editor/src/dev/`) so both sides match, and cover the change with end-to-end tests.

If user-visible behavior changes, update `README.md` too, and describe the change in the pull request; the maintainer keeps `CHANGELOG.md`.

## Questions

See [`SUPPORT.md`](SUPPORT.md), or [open an issue](https://github.com/WesleyBLDC/overnote/issues/new/choose).
Thank you for helping out!
