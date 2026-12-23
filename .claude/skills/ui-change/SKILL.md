---
name: ui-change
description: Change the Overnote editor or panel UI and prove it visually. Use for any styling, layout, toolbar, ⌘K, theme, or icon change in editor/ or the helper's window chrome.
---

# UI change

1. Take a "before" set: `npm run shots:ui -- --out <folder>` captures every screen at three panel sizes in dark and light, plus a contact sheet per size; `--state`, `--size`, and `--scheme` narrow it.
   To click around by hand, run `npm run dev -w editor -- --port 5299 --strictPort --host 127.0.0.1`, save its PID, and stop only that process.
   Never drive the Raycast GUI or show the helper panel on screen; `scripts/e2e-window.sh` runs only when the maintainer asks.
2. Colours and type come only from the tokens in `editor/src/styles/theme.css`, whose first part is the design's (`design/overnote/tokens/theme.css`, specified in `design/overnote/SPEC.md`); `scripts/check-theme-tokens.mjs` fails verify on a raw colour.
   Match each screen against its board in `design/overnote/screens/`, and read exact values from `design/overnote/reference-html/`.
   No hex values in components, and no new token names without a reason in the PR.
   Text keeps 4.5:1 contrast on its surface in both modes.
3. Icons: 17 pt on a 24 grid, stroke 1.6, round caps and joins, in `editor/src/ui/icons.tsx`.
4. Take the set again and look at every sheet yourself before claiming the change works.
   Start with `compact` (536 points at 120% zoom), the everyday panel: the boards show wider ones, so text that clips, wraps, or misses its margin shows there first.
   Add a state to `STATES` in `scripts/ui-shots.mjs` for a new screen.
   Check that left and right edges line up down the whole screen, that nested corners do not poke out, and that no label is cut mid-letter.
5. Update the visual baselines for `editor/tests/visual.spec.ts` (run only that spec with `--update-snapshots`; for a screen the change redesigns, pass `--update-snapshots=all` with `-g`, because a lenient `maxDiffPixelRatio` can pass the old picture against the new look), and refresh README shots with `npm run shots:readme` when the README shows the changed chrome.
   Never copy Playwright baselines into `media/`.
6. Keep anything the change displaces reachable from Search's All actions (⌘K), and say in the PR what moved.
   In tests, move the pointer off a list (`page.mouse.move(0, 0)`) before keyboard checks: WebKit fires `mouseenter` on the row that a re-render puts under a resting pointer, and hover selects rows.
7. Finish with the `ship-feature` skill.
