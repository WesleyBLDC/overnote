/**
 * An in-memory model of the helper's notes service, following docs/architecture.md section 5.
 * Used by the browser dev harness and the Playwright tests; never shipped in the build.
 */
import {
  countWords,
  DEFAULT_SETTINGS,
  displayTitle,
  fold,
  rpc,
  type BrowseItem,
  type BrowseSort,
  type Note,
  type NoteId,
  type NoteSummary,
  type PanelPlacement,
  type PanelRect,
  type Settings,
  type WindowData,
} from "@overnote/core";

/**
 * The helper's match snippet (NoteText.snippet): the passage around the first folded match, up to 40 characters
 * ahead of it on a word, at most 160 characters, with an ellipsis when it starts mid note.
 */
function snippetOf(text: string, term: string): string | undefined {
  const chars = Array.from(text);
  let folded = "";
  const owner: number[] = [];
  chars.forEach((char, index) => {
    // One owner per UTF-16 unit, so indexOf maps straight back to the character.
    const unit = fold(char);
    folded += unit;
    for (let k = 0; k < unit.length; k++) owner.push(index);
  });
  const at = folded.indexOf(term);
  if (at < 0) return undefined;
  const match = owner[at] ?? 0;
  let start = 0;
  if (match > 40) {
    start = match;
    for (let i = match - 40; i < match; i++) {
      if (/\s/.test(chars[i - 1] ?? "") && !/\s/.test(chars[i] ?? "")) {
        start = i;
        break;
      }
    }
  }
  const passage = chars.slice(start, start + 160).join("");
  return start > 0 ? `…${passage}` : passage;
}

export class MockRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function socketOnly(method: string): never {
  throw new MockRpcError(rpc.ErrorCode.UnknownMethod, `${method} is only available on the socket`);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function makeUlid(now: number, random: () => number = Math.random): string {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[Math.floor(random() * 32)];
  return time + rand;
}

type Handler = (params: never) => unknown;

const PANEL_PLACEMENTS: readonly string[] = ["left", "right", "fill", "center"] satisfies PanelPlacement[];

interface Size {
  width: number;
  height: number;
}

/** What a `window.place` in the harness places against: the page as the display, the harness panel, and the minimum size. */
export interface MockHarness {
  visible: Size;
  current: Size;
  minimum: Size;
}

/**
 * The helper's placement geometry (PanelGeometry.placed) for a display at the origin, as a frame
 * whose `x` is the left edge and `y` the top edge (y up, as AppKit and the stored panelFrame have it).
 */
export function placedFrame(placement: PanelPlacement, { visible, current, minimum }: MockHarness): PanelRect {
  const width = Math.floor(visible.width);
  const height = Math.floor(visible.height);
  const leftWidth = Math.ceil(width / 2);
  const clamp = (size: Size): Size => ({
    width: Math.min(Math.max(size.width, minimum.width), width),
    height: Math.min(Math.max(size.height, minimum.height), height),
  });
  if (placement === "fill") return { x: 0, y: height, width, height };
  if (placement === "left") {
    const size = clamp({ width: leftWidth, height });
    return { x: 0, y: height, ...size };
  }
  if (placement === "right") {
    const size = clamp({ width: width - leftWidth, height });
    return { x: width - size.width, y: height, ...size };
  }
  const size = clamp({ width: Math.round(current.width), height: Math.round(current.height) });
  const bottom = Math.ceil((height - size.height) / 2);
  return { x: Math.floor((width - size.width) / 2), y: bottom + size.height, ...size };
}

export interface MockStoreOptions {
  now?: () => number;
  emit?: (event: rpc.EventName, payload: unknown) => void;
}

/** Where the helper keeps its data (docs/architecture.md section 3), with a stand-in home folder. */
const MOCK_DATA_DIR = "/Users/you/Library/Application Support/Overnote";

export class MockStore {
  notes = new Map<NoteId, Note>();
  settings: Settings = { ...DEFAULT_SETTINGS };
  currentNoteId: NoteId | null = null;
  visible = true;
  /** Which host the panel runs in; only "app" may quit. */
  host: "app" | "extension" = "extension";
  /** Backups the page wrote with `system.backup`, newest first. */
  backups: rpc.BackupInfo[] = [];
  /** Every `window.place` placement, in order. */
  placeCalls: PanelPlacement[] = [];
  /** Set by the bridge before each `window.place` from the page and the harness panel. */
  harness: MockHarness = {
    visible: { width: 1440, height: 875 },
    current: { width: 640, height: 560 },
    minimum: { width: 405, height: 197 },
  };
  private lastNow = 0;
  private readonly clock: () => number;
  private readonly emit: (event: rpc.EventName, payload: unknown) => void;

  constructor(options: MockStoreOptions = {}) {
    this.clock = options.now ?? Date.now;
    this.emit = options.emit ?? (() => undefined);
  }

  /** Strictly increasing time so ordering by updatedAt is deterministic. */
  now(): number {
    this.lastNow = Math.max(this.clock(), this.lastNow + 1);
    return this.lastNow;
  }

  seed(contents: Array<Partial<Note> & Pick<Note, "rawContent" | "markdown" | "text" | "title">>): Note[] {
    return contents.map((content) => {
      const at = this.now();
      const note: Note = {
        id: makeUlid(at),
        pinned: null,
        createdAt: at,
        updatedAt: at,
        deletedAt: null,
        lastAccessedAt: at,
        caretPosition: 0,
        ...content,
      };
      this.notes.set(note.id, note);
      this.currentNoteId = note.id;
      return note;
    });
  }

  private live(): Note[] {
    return [...this.notes.values()].filter((n) => n.deletedAt === null);
  }

  private stack(): Note[] {
    return this.live().sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  private pinnedSorted(): Note[] {
    return this.live()
      .filter((n) => n.pinned !== null)
      .sort((a, b) => (a.pinned ?? 0) - (b.pinned ?? 0));
  }

  private require(id: NoteId): Note {
    const note = this.notes.get(id);
    if (!note) throw new MockRpcError(rpc.ErrorCode.NotFound, `Note ${id} not found`);
    return note;
  }

  private summary(note: Note): NoteSummary {
    return {
      id: note.id,
      title: note.title,
      preview: note.text.slice(0, 200),
      charCount: Array.from(note.text).length,
      pinned: note.pinned,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      deletedAt: note.deletedAt,
      lastAccessedAt: note.lastAccessedAt,
    };
  }

  private changed(ids: NoteId[]): void {
    this.emit(rpc.Event.NotesChanged, { ids });
  }

  windowData(noteId?: NoteId): WindowData {
    const stack = this.stack();
    const wanted = noteId ?? this.currentNoteId ?? undefined;
    const current = stack.find((n) => n.id === wanted) ?? stack[0] ?? null;
    const index = current ? stack.indexOf(current) : -1;
    return {
      current: current ? { ...current } : null,
      previousNoteId: index > 0 ? (stack[index - 1]?.id ?? null) : null,
      nextNoteId: index >= 0 ? (stack[index + 1]?.id ?? null) : null,
      pinnedShortcutNoteIds: this.pinnedSorted()
        .slice(0, 9)
        .map((n) => n.id),
      position: index + 1,
      total: stack.length,
    };
  }

  private filtered(
    filter: string | undefined,
    order: (a: Note, b: Note) => number,
    titleFirst: boolean,
    pinnedFirst = true,
  ): Note[] {
    // The helper's fold rule (docs/architecture.md section 5), so the harness finds what the helper finds.
    const term = fold(filter?.trim() ?? "");
    const pinOrder = (a: Note, b: Note) =>
      (pinnedFirst ? (a.pinned ?? Number.POSITIVE_INFINITY) - (b.pinned ?? Number.POSITIVE_INFINITY) : 0) ||
      order(a, b);
    let notes = this.live().sort(pinOrder);
    if (term) {
      notes = notes.filter((n) => fold(n.title).includes(term) || fold(n.text).includes(term));
      if (titleFirst) {
        const hit = (n: Note) => (fold(displayTitle(n)).includes(term) ? 0 : 1);
        notes = notes.sort((a, b) => hit(a) - hit(b) || pinOrder(a, b));
      }
    }
    return notes;
  }

  private page<T>(
    notes: Note[],
    params: rpc.ListParams,
    row: (note: Note) => T,
  ): { items: T[]; nextCursor: string | null } {
    const limit = params.limit ?? 100;
    const start = params.cursor ? Number(params.cursor) : 0;
    const items = notes.slice(start, start + limit).map(row);
    const next = start + limit < notes.length ? String(start + limit) : null;
    return { items, nextCursor: next };
  }

  /** notes.browse: the helper's orders (docs/architecture.md section 5), word counts, and match snippets. */
  private browse(params: rpc.BrowseParams): rpc.BrowseResult {
    const sort: BrowseSort = params.sort ?? { field: "opened", direction: "desc" };
    const key: Record<BrowseSort["field"], (n: Note) => number | string> = {
      opened: (n) => -(n.lastAccessedAt ?? -1),
      modified: (n) => -n.updatedAt,
      created: (n) => -n.createdAt,
      length: (n) => -countWords(n.text),
      title: (n) => fold(n.title) || "untitled",
    };
    const sign = sort.direction === (sort.field === "title" ? "asc" : "desc") ? 1 : -1;
    const byKey = (a: Note, b: Note) => {
      const [x, y] = [key[sort.field](a), key[sort.field](b)];
      return sign * (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id));
    };
    const term = fold(params.filter?.trim() ?? "");
    const notes = this.filtered(params.filter, byKey, true, params.pinnedFirst ?? true);
    return this.page(notes, params, (n): BrowseItem => {
      const snippet = term ? snippetOf(n.text, term) : undefined;
      return { ...this.summary(n), wordCount: countWords(n.text), ...(snippet === undefined ? {} : { snippet }) };
    });
  }

  readonly handlers: { [M in rpc.MethodName]: (params: rpc.Params<M>) => rpc.Result<M> } = {
    "system.ping": () => ({ version: "mock", pid: 0, host: "extension" }),
    "system.shutdown": () => ({}),
    "system.ready": () => ({ settings: { ...this.settings }, windowData: this.windowData(), host: this.host }),
    // Socket-only on the real helper, so the bridge refuses them the same way.
    "system.status": () => socketOnly("system.status"),
    "system.backup": () => {
      const at = this.now();
      const name = `notes-${new Date(at).toISOString().replace(/[-:.]/g, "")}-v0.0.0-manual.sqlite`;
      const info: rpc.BackupInfo = {
        path: `${MOCK_DATA_DIR}/backups/${name}`,
        name,
        createdAt: at,
        version: "0.0.0",
        reason: "manual",
        sizeBytes: 4096,
      };
      this.backups.unshift(info);
      return info;
    },
    "system.listBackups": () => ({
      directory: `${MOCK_DATA_DIR}/backups`,
      dataDirectory: MOCK_DATA_DIR,
      items: [...this.backups],
    }),
    "system.restoreBackup": () => socketOnly("system.restoreBackup"),
    "system.dismissRestoreOffer": () => socketOnly("system.dismissRestoreOffer"),
    "system.importLegacy": () => socketOnly("system.importLegacy"),
    "window.toggle": () => {
      this.visible = !this.visible;
      this.emit(this.visible ? rpc.Event.WindowDidShow : rpc.Event.WindowDidHide, {});
      return { visible: this.visible };
    },
    "window.show": (params) => {
      this.visible = true;
      this.emit(rpc.Event.WindowDidShow, {});
      if (params.noteId) this.emit(rpc.Event.NoteOpen, { id: params.noteId });
      return { visible: true };
    },
    "window.hide": () => {
      this.visible = false;
      this.emit(rpc.Event.WindowDidHide, {});
      return { visible: false };
    },
    "window.place": (params) => this.place(params.placement),
    "window.resize": () => ({}),
    "window.setMinimumSize": () => ({}),
    "window.resignFocus": () => ({}),
    // The helper turns these into native drag areas; the mock only records the call.
    "window.setDragRegions": () => ({}),
    // The mock bridge's fake terminal answers these first (it needs the page); these keep the store complete.
    "window.setDrawer": () => ({}),
    "term.open": () => ({ backend: "shell" as const }),
    "term.resize": () => ({}),
    "term.close": () => ({}),
    "clipboard.copy": () => ({}),
    "app.openURL": () => ({}),
    "app.revealDataFolder": () => ({}),
    "app.quit": () => {
      if (this.host !== "app") throw new MockRpcError(rpc.ErrorCode.Conflict, "Only Overnote.app can quit");
      return {};
    },
    "file.saveAs": (params) => ({ saved: true, path: `/tmp/${params.suggestedName}` }),
    "notes.create": (params) => {
      const at = this.now();
      const { show, ...content } = params;
      const note: Note = {
        ...content,
        id: makeUlid(at),
        pinned: null,
        createdAt: at,
        updatedAt: at,
        deletedAt: null,
        lastAccessedAt: at,
        caretPosition: 0,
      };
      this.notes.set(note.id, note);
      if (show) {
        this.currentNoteId = note.id;
        this.visible = true;
        this.emit(rpc.Event.NoteNew, { note: { ...note } });
      }
      return { ...note };
    },
    "notes.get": (params) => ({ ...this.require(params.id) }),
    "notes.update": (params) => {
      const note = this.require(params.id);
      const { id: _id, expectedUpdatedAt, caretPosition, ...content } = params;
      const hasContent = Object.keys(content).length > 0;
      if (!hasContent) {
        if (caretPosition !== undefined && note.deletedAt === null) note.caretPosition = caretPosition;
        return { status: "ok", note: { ...note } };
      }
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== note.updatedAt) {
        return { status: "conflict", note: { ...note } };
      }
      Object.assign(note, content);
      if (caretPosition !== undefined) note.caretPosition = caretPosition;
      note.updatedAt = this.now();
      return { status: "ok", note: { ...note } };
    },
    "notes.delete": (params) => {
      const note = this.require(params.id);
      if (note.deletedAt === null) {
        note.deletedAt = this.now();
        note.pinned = null;
        note.updatedAt += 1;
      }
      return {};
    },
    "notes.deleteAll": () => {
      const live = this.live();
      const at = this.now();
      for (const note of live) {
        note.deletedAt = at;
        note.pinned = null;
        note.updatedAt += 1;
      }
      return { count: live.length };
    },
    "notes.recover": (params) => {
      const note = this.require(params.id);
      if (note.deletedAt !== null) {
        note.deletedAt = null;
        note.updatedAt += 1;
      }
      return { ...note };
    },
    "notes.permanentlyDelete": (params) => {
      const note = this.notes.get(params.id);
      if (note && note.deletedAt !== null) this.notes.delete(params.id);
      return {};
    },
    "notes.emptyTrash": () => {
      let count = 0;
      for (const note of [...this.notes.values()]) {
        if (note.deletedAt !== null) {
          this.notes.delete(note.id);
          count++;
        }
      }
      return { count };
    },
    "notes.duplicate": (params) => {
      if ("titleSuffix" in params) {
        throw new MockRpcError(rpc.ErrorCode.BadParams, "titleSuffix was removed in protocol v3.0");
      }
      const sent = "rawContent" in params || "markdown" in params || "text" in params || "title" in params;
      if (sent && !("rawContent" in params)) {
        throw new MockRpcError(rpc.ErrorCode.BadParams, "rawContent is required");
      }
      const source = this.require(params.id);
      // Like the helper: sent content is stored as given, with missing optional fields empty.
      const content =
        "rawContent" in params
          ? {
              rawContent: params.rawContent,
              markdown: params.markdown ?? "",
              text: params.text ?? "",
              title: params.title ?? "",
            }
          : {};
      const at = this.now();
      const copy: Note = {
        ...source,
        ...content,
        id: makeUlid(at),
        pinned: null,
        createdAt: at,
        updatedAt: at,
        lastAccessedAt: at,
        deletedAt: null,
        caretPosition: 0,
      };
      this.notes.set(copy.id, copy);
      return { ...copy };
    },
    "notes.pin": (params) => {
      const note = this.require(params.id);
      if (note.pinned === null) {
        const max = Math.max(0, ...this.pinnedSorted().map((n) => n.pinned ?? 0));
        note.pinned = max + 1000;
      }
      return { ...note };
    },
    "notes.unpin": (params) => {
      const note = this.require(params.id);
      note.pinned = null;
      return { ...note };
    },
    "notes.movePinnedUp": (params) => {
      this.swapPin(params.id, -1);
      return {};
    },
    "notes.movePinnedDown": (params) => {
      this.swapPin(params.id, 1);
      return {};
    },
    "notes.list": (params) =>
      this.page(
        this.filtered(params.filter, (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id), false),
        params,
        (n) => this.summary(n),
      ),
    "notes.browse": (params) => this.browse(params),
    "notes.listDeleted": () => ({
      items: [...this.notes.values()]
        .filter((n) => n.deletedAt !== null)
        .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
        .map((n) => ({ ...this.summary(n), markdown: n.markdown, rawContent: n.rawContent })),
    }),
    "notes.count": () => ({ count: this.live().length }),
    "notes.setCurrentNote": (params) => {
      this.currentNoteId = params.noteId;
      return {};
    },
    "notes.touchAccessed": (params) => {
      const note = this.notes.get(params.id);
      if (note && note.deletedAt === null) note.lastAccessedAt = this.now();
      return {};
    },
    "notes.windowData": (params) => this.windowData(params.noteId),
    "settings.get": () => ({ ...this.settings }),
    "settings.set": (params) => {
      this.settings = { ...this.settings, ...params };
      this.emit(rpc.Event.SettingsChanged, { ...this.settings });
      return { ...this.settings };
    },
    "settings.reset": () => {
      this.settings = { ...DEFAULT_SETTINGS };
      this.emit(rpc.Event.SettingsChanged, { ...this.settings });
      return { ...this.settings };
    },
  };

  /** `window.place` as the helper stores it: the frame, the display's placed point, and auto-sizing off unless centered. */
  private place(placement: PanelPlacement): { placement: PanelPlacement; frame: PanelRect } {
    if (!PANEL_PLACEMENTS.includes(placement)) {
      throw new MockRpcError(rpc.ErrorCode.BadParams, "placement must be one of left, right, fill, center");
    }
    this.placeCalls.push(placement);
    const frame = placedFrame(placement, this.harness);
    const key = `mock@${this.harness.visible.width}x${this.harness.visible.height}`;
    const setsSize = placement !== "center";
    const autoSize = setsSize ? false : this.settings.windowAutoSize;
    const previous = this.settings.panelFrame;
    this.settings = {
      ...this.settings,
      windowAutoSize: autoSize,
      panelFrame: {
        x: frame.x,
        y: frame.y,
        width: frame.width,
        ...(autoSize ? {} : { height: frame.height }),
        displays: { ...previous?.displays, [key]: { ...frame, placement } },
      },
    };
    this.emit(rpc.Event.SettingsChanged, { ...this.settings });
    return { placement, frame };
  }

  private swapPin(id: NoteId, direction: -1 | 1): void {
    const pins = this.pinnedSorted();
    const index = pins.findIndex((n) => n.id === id);
    const other = pins[index + direction];
    const note = pins[index];
    if (index < 0 || !other || !note) return;
    [note.pinned, other.pinned] = [other.pinned, note.pinned];
  }

  /** Dispatches one request; throws MockRpcError for protocol errors. */
  dispatch(method: string, params: unknown): unknown {
    const handler = (this.handlers as Record<string, Handler | undefined>)[method];
    if (!handler) throw new MockRpcError(rpc.ErrorCode.UnknownMethod, `Unknown method ${method}`);
    return handler((params ?? {}) as never);
  }

  /** Simulates a write that came in through the socket (another process), which emits notes.changed. */
  externalUpdate(id: NoteId, content: Partial<Pick<Note, "rawContent" | "markdown" | "text" | "title">>): Note {
    const note = this.require(id);
    Object.assign(note, content);
    note.updatedAt = this.now();
    this.changed([id]);
    return { ...note };
  }
}
