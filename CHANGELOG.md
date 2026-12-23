# Overnote Changelog

## [0.7.0] - 2026-12-23

- ⌘[ now goes forward and ⌘] goes back, the other way round from before. Both step through newer and older notes too, and the top bar shows where you are, such as "3 of 88".
- Links: `overnote://note/<id>` opens a note in Overnote.app, a link inside a note opens that note in the panel, and a copied link carries the note's title.
- Search, All actions, and Settings: smaller type, tighter rows, no clipped labels, and the real note count.
- A resting mouse no longer changes the highlighted row in a list.
- Spellcheck, and Smart quotes and dashes, now do what their settings say, and Esc returns to the app you used last.
- Keys typed right after opening a dialog, Settings, or Find no longer land in the note behind it.
- The note returns to its place when the terminal drawer closes, and a restored backup applies its settings at once.
- Toggle Format Bar is now Pin Format Island or Unpin Format Island, as in Settings.
- Numbered lists line up, and long lists fade at their edge.
- Dependency updates, including a denial of service fix in the Markdown parser.

## [0.6.0] - 2026-11-17

- Overnote.app: Overnote runs on its own as a menu bar app with its own hotkey (⌃⌥N) and Launch at Login, and shares its notes with the Raycast extension.
- A new design: Graphite colours in light and dark, Geist type, a new logo, one top bar, and a format island with H, B, I, code, quote, and list.
- Search (⌘P): one box for notes and actions, with a live preview, match snippets, and a sort menu (database schema 3).
- Settings page (⌘,): appearance, font, float on top, every Space or one, spellcheck, smart quotes and dashes, and backups.
- Terminal drawer under the note (⌃`), which can fill the panel.
- Undo after deleting a note. Delete All asks you to type DELETE, and Recently Deleted shows the days left.
- The slash menu groups its blocks and adds Divider, and an empty note shows hints that fade as you type.
- The last keystrokes are saved before the helper stops.

## [0.5.0] - 2026-10-24

- Window placement: Fill Left, Fill Right, Fill Screen, and Centre from ⌘K, ⌃⌥ arrows, and the menu bar, remembered per display.
- System tiling and window managers can place the panel through Accessibility.
- Search: FTS5 trigram index (database schema 2), with a read-only second connection for lists and browse.
- Duplicate puts the title suffix in the copy's first line (`notes.duplicate` protocol v3.0).
- Editor polish: iris violet accent, hit targets and focus ring, loading and error states, nested ordered numbering, dropdowns kept inside the panel.
- Release builds ship an arm64 helper by default; `helper/VERSION` is the single source of truth.
- Local `npm run verify` is the gate; the GitHub Actions CI workflow was removed.

## [0.3.0] - 2026-10-15

- Hardened install and update flow with checksum checks and pre-update backups.
- Restore from backup and rollback guards for database schema.
- Store-oriented packaging and prebuilt release zips.

## [0.1.0] - 2026-10-15

- First public GitHub release of the Raycast extension and helper.

## [Initial Release] - {PR_MERGE_DATE}

- A floating markdown notepad, toggled with any hotkey you bind to Toggle Overnote.
- The panel floats over full-screen apps and on every Space, and takes typing without stealing focus from the app you are in.
- Markdown shortcuts as you type, a slash menu, an emoji picker, and a format bar.
- Task lists with ⌘↩ to check items, including nested tasks.
- Code blocks with syntax highlighting.
- Find and replace inside a note.
- Pinned notes with ⇧⌘P, opened with ⌘1 to ⌘9.
- Back and forward history with ⌘[ and ⌘].
- Browse Notes (⌘P) with search across titles and text.
- Recently Deleted, with restore for 60 days.
- Copy and export as Markdown, HTML, or plain text.
- Zoom from 75% to 200%, window auto-sizing, and a character or word count.
- Search Notes, Create Note, and Recently Deleted Notes commands.
- An optional menu bar command with pinned and recent notes.
- Deeplinks and quicklinks that open a specific note.
- All notes are stored locally in SQLite, with no network access.
