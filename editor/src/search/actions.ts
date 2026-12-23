/**
 * Every command of the panel, as data: its name, shortcut, icon, and when it is enabled. This is the one place to add
 * or change an action. It knows nothing about React, the editor, or the bridge: App passes what the note allows
 * (`ActionState`) and what each command does (`ActionCommands`), and menu.ts lays the actions out.
 */
import type { PanelPlacement, Settings } from "@overnote/core";
import { BLOCK_LABELS, type FormatId } from "../editor/commands";
import { stepZoom, zoomLabel } from "../lib/zoom";
import type { IconName } from "../ui/icons";

export interface PanelAction {
  id: string;
  title: string;
  shortcut?: string;
  section: string;
  enabled?: boolean;
  destructive?: boolean;
  keywords?: string[];
  /** Drawn before the title. */
  icon?: IconName;
  run?: () => void;
  push?: PanelViewName;
}

export type PanelViewName = "root" | "format" | "heading" | "copyAs" | "export" | "browse" | "deleted";
export type ActionLists = Record<"root" | "format" | "heading" | "copyAs" | "export", PanelAction[]>;
export type NoteFormat = "md" | "html" | "txt";

/** What decides an action's name and whether it is offered. */
export interface ActionState {
  /** Only Overnote.app quits: the Raycast extension owns its helper and starts it on demand. */
  host: "app" | "extension";
  settings: Settings;
  /** A deleted note is on screen, read only. */
  preview: boolean;
  blank: boolean;
  pinned: boolean;
  hasSelection: boolean;
  inList: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  terminalOpen: boolean;
}

export interface ActionCommands {
  newNote: () => void;
  duplicate: () => void;
  togglePin: () => void;
  deleteNote: () => void;
  deleteAll: () => void;
  goTo: (direction: "back" | "forward") => void;
  find: () => void;
  copyDeeplink: () => void;
  createQuicklink: () => void;
  copyAs: (format: NoteFormat) => void;
  exportAs: (format: NoteFormat) => void;
  moveItem: (direction: "up" | "down") => void;
  format: (id: FormatId) => void;
  openLink: () => void;
  placeWindow: (placement: PanelPlacement) => void;
  toggleTerminal: () => void;
  setZoom: (zoom: number, message: string) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  openSettings: () => void;
  quit: () => void;
}

export function panelActions(state: ActionState, run: ActionCommands): ActionLists {
  const { host, settings, preview, blank, pinned, hasSelection, inList, canGoBack, canGoForward, terminalOpen } = state;
  return {
    root: [
      {
        id: "new",
        title: "New Note",
        shortcut: "⌘N",
        section: "notes",
        icon: "newNote",
        enabled: !blank,
        run: () => run.newNote(),
      },
      ...(preview
        ? []
        : [
            {
              id: "duplicate",
              title: "Duplicate Note",
              shortcut: "⌘D",
              section: "notes",
              icon: "copy",
              enabled: !blank,
              run: () => run.duplicate(),
            },
            {
              id: "pin",
              title: pinned ? "Unpin Note" : "Pin Note",
              shortcut: "⇧⌘P",
              section: "notes",
              icon: "pin",
              run: () => run.togglePin(),
            },
          ]),
      { id: "browse", title: "Browse Notes", shortcut: "⌘P", section: "notes", icon: "notes", push: "browse" },
      {
        id: "back",
        title: "Go Back",
        shortcut: "⌘]",
        section: "notes",
        icon: "back",
        enabled: canGoBack,
        keywords: ["previous", "older"],
        run: () => run.goTo("back"),
      },
      {
        id: "forward",
        title: "Go Forward",
        shortcut: "⌘[",
        section: "notes",
        icon: "forward",
        enabled: canGoForward,
        keywords: ["next", "newer", "latest"],
        run: () => run.goTo("forward"),
      },
      {
        id: "find",
        title: "Find in Note",
        shortcut: "⌘F",
        section: "copy",
        icon: "search",
        run: () => run.find(),
      },
      {
        id: "copyAs",
        title: hasSelection ? "Copy Selection As…" : "Copy Note As…",
        shortcut: "⇧⌘C",
        section: "copy",
        icon: "copy",
        push: "copyAs",
      },
      {
        id: "deeplink",
        title: "Copy Deeplink",
        shortcut: "⇧⌘D",
        section: "copy",
        icon: "link",
        run: run.copyDeeplink,
      },
      {
        id: "quicklink",
        title: "Create Quicklink",
        shortcut: "⇧⌘L",
        section: "copy",
        icon: "open",
        run: run.createQuicklink,
      },
      { id: "export", title: "Export…", shortcut: "⇧⌘E", section: "copy", icon: "open", push: "export" },
      {
        id: "moveUp",
        title: "Move List Item Up",
        shortcut: "⌃⌘↑",
        section: "edit",
        icon: "up",
        enabled: inList,
        run: () => run.moveItem("up"),
      },
      {
        id: "moveDown",
        title: "Move List Item Down",
        shortcut: "⌃⌘↓",
        section: "edit",
        icon: "down",
        enabled: inList,
        run: () => run.moveItem("down"),
      },
      { id: "format", title: "Format…", shortcut: "⇧⌘,", section: "edit", icon: "format", push: "format" },
      {
        id: "autosize",
        title: settings.windowAutoSize ? "Disable Window Auto-Sizing" : "Enable Window Auto-Sizing",
        shortcut: "⇧⌘/",
        section: "window",
        icon: "expand",
        run: () => run.updateSettings({ windowAutoSize: !settings.windowAutoSize }),
      },
      {
        id: "fillLeft",
        title: "Fill Left",
        shortcut: "⌃⌥←",
        section: "window",
        icon: "fillLeft",
        keywords: ["snap", "tile", "half", "left", "move"],
        run: () => run.placeWindow("left"),
      },
      {
        id: "fillRight",
        title: "Fill Right",
        shortcut: "⌃⌥→",
        section: "window",
        icon: "fillRight",
        keywords: ["snap", "tile", "half", "right", "move"],
        run: () => run.placeWindow("right"),
      },
      {
        id: "fillScreen",
        title: "Fill Screen",
        shortcut: "⌃⌥↑",
        section: "window",
        icon: "fillScreen",
        keywords: ["snap", "tile", "full", "maximize", "move"],
        run: () => run.placeWindow("fill"),
      },
      {
        id: "centre",
        title: "Centre",
        shortcut: "⌃⌥↓",
        section: "window",
        icon: "centre",
        keywords: ["snap", "center", "middle", "move"],
        run: () => run.placeWindow("center"),
      },
      {
        id: "terminal",
        title: terminalOpen ? "Close Terminal" : "Open Terminal",
        shortcut: "⌃`",
        section: "window",
        icon: "terminal",
        keywords: ["shell", "console", "herdr", "drawer"],
        run: run.toggleTerminal,
      },
      {
        id: "formatBar",
        title: settings.showFormatBar ? "Unpin Format Island" : "Pin Format Island",
        shortcut: "⌥⌘,",
        section: "window",
        icon: "format",
        keywords: ["format bar", "toolbar"],
        run: () => run.updateSettings({ showFormatBar: !settings.showFormatBar }),
      },
      {
        id: "actualSize",
        title: "Actual Size",
        shortcut: "⌘0",
        section: "zoom",
        icon: "expand",
        enabled: settings.zoom !== 1,
        run: () => run.setZoom(1, "Zoom reset"),
      },
      {
        id: "zoomIn",
        title: "Zoom In",
        shortcut: "⌘=",
        section: "zoom",
        icon: "plus",
        enabled: settings.zoom < 2,
        run: () => run.setZoom(stepZoom(settings.zoom, 1), `Zoom ${zoomLabel(stepZoom(settings.zoom, 1))}`),
      },
      {
        id: "zoomOut",
        title: "Zoom Out",
        shortcut: "⌘-",
        section: "zoom",
        icon: "minus",
        enabled: settings.zoom > 0.75,
        run: () => run.setZoom(stepZoom(settings.zoom, -1), `Zoom ${zoomLabel(stepZoom(settings.zoom, -1))}`),
      },
      {
        id: "settings",
        title: "Settings…",
        shortcut: "⌘,",
        section: "settings",
        icon: "sliders",
        keywords: ["preferences"],
        run: () => run.openSettings(),
      },
      {
        id: "deleted",
        title: "Recently Deleted",
        section: "danger",
        icon: "restore",
        keywords: ["show", "trash", "deleted notes", "recover"],
        push: "deleted",
      },
      {
        id: "delete",
        title: "Delete Note",
        shortcut: "⌃X",
        section: "danger",
        icon: "trash",
        destructive: true,
        // The note on screen during a preview is not the current note; restore it first.
        enabled: !preview,
        run: () => run.deleteNote(),
      },
      {
        id: "deleteAll",
        title: "Delete All Notes",
        shortcut: "⌃⇧X",
        section: "danger",
        icon: "trash",
        destructive: true,
        run: run.deleteAll,
      },
      // Only Overnote.app quits: the Raycast extension owns its helper and starts it on demand.
      ...(host === "app"
        ? [
            {
              id: "quit",
              title: "Quit Overnote",
              shortcut: "⌘Q",
              section: "danger",
              icon: "power",
              destructive: true,
              keywords: ["exit", "close app"],
              run: run.quit,
            } satisfies PanelAction,
          ]
        : []),
    ],
    format: [
      { id: "heading", title: "Heading…", section: "Inline", push: "heading" },
      { id: "bold", title: "Bold", shortcut: "⌘B", section: "Inline", run: () => run.format("bold") },
      { id: "italic", title: "Italic", shortcut: "⌘I", section: "Inline", run: () => run.format("italic") },
      { id: "strike", title: "Strikethrough", shortcut: "⇧⌘S", section: "Inline", run: () => run.format("strike") },
      { id: "underline", title: "Underline", shortcut: "⌘U", section: "Inline", run: () => run.format("underline") },
      { id: "code", title: "Code", shortcut: "⌘E", section: "Inline", run: () => run.format("code") },
      { id: "link", title: "Link", shortcut: "⌘L", section: "Inline", run: () => setTimeout(run.openLink, 0) },
      // The design's block names (BLOCK_LABELS) in title case; the old names stay findable as keywords.
      {
        id: "codeBlock",
        title: "Code Block",
        shortcut: "⌥⌘C",
        section: "Block",
        keywords: ["pre", "snippet"],
        run: () => run.format("codeBlock"),
      },
      {
        id: "blockquote",
        title: "Quote",
        shortcut: "⇧⌘B",
        section: "Block",
        keywords: ["blockquote"],
        run: () => run.format("blockquote"),
      },
      {
        id: "divider",
        title: "Divider",
        section: "Block",
        keywords: ["rule", "line"],
        run: () => run.format("divider"),
      },
      {
        id: "bullet",
        title: "Bulleted List",
        shortcut: "⇧⌘8",
        section: "List",
        keywords: ["bullet list", "unordered"],
        run: () => run.format("bullet"),
      },
      {
        id: "ordered",
        title: "Numbered List",
        shortcut: "⇧⌘7",
        section: "List",
        keywords: ["ordered list"],
        run: () => run.format("ordered"),
      },
      {
        id: "task",
        title: "Checklist",
        shortcut: "⇧⌘9",
        section: "List",
        keywords: ["task list", "todo", "check"],
        run: () => run.format("task"),
      },
    ],
    heading: [1, 2, 3].map((level) => ({
      id: `h${level}`,
      title: BLOCK_LABELS[`h${level}` as "h1" | "h2" | "h3"],
      shortcut: `⌥⌘${level}`,
      keywords: [`heading ${level}`],
      section: "Heading",
      run: () => run.format(`h${level}` as FormatId),
    })),
    copyAs: (["md", "html", "txt"] as const).map((f) => ({
      id: `copy-${f}`,
      title: f === "md" ? "Markdown" : f === "html" ? "HTML" : "Plain Text",
      section: "Copy",
      run: () => run.copyAs(f),
    })),
    export: (["md", "html", "txt"] as const).map((f) => ({
      id: `export-${f}`,
      title: f === "md" ? "Markdown" : f === "html" ? "HTML" : "Plain Text",
      section: "Export",
      run: () => run.exportAs(f),
    })),
  };
}
