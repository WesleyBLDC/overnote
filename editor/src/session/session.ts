/**
 * NoteSession owns everything about "which note is open" and "is it saved":
 * autosave, caret saves, note switching, history, create, duplicate, delete, pins, and
 * reacting to native events. It has no React or DOM dependency so it can be unit tested.
 */
import {
  buildNoteContent,
  docFromPlainText,
  emptyDoc,
  loadDoc,
  mergeDocs,
  rpc,
  type JSONContent,
  type Note,
  type NoteId,
  type WindowData,
} from "@overnote/core";
import type { Api } from "../bridge/api";
import { BridgeError } from "../bridge/client";
import type { NoticeAction, Notify } from "../lib/notice";
import { NoteHistory } from "./history";

export const SAVE_DEBOUNCE_MS = 300;
/** An edit this recent counts as "the user is typing". */
export const TYPING_WINDOW_MS = 1000;
/** Saves tried in a row when another writer keeps changing the note; the edits stay unsaved after. */
const SAVE_ATTEMPTS = 3;
/** How often a merge that waits for an input method composition to end checks again. */
const COMPOSITION_POLL_MS = 50;
/**
 * The longest a merge waits for a composition to end. A lost compositionend would otherwise hold
 * every save queued behind it (autosave, note switches, hide) forever; after this the merge is
 * skipped and the edits stay unsaved for the next save.
 */
const COMPOSITION_WAIT_MS = 5000;

/** What the session needs from the editor view. */
export interface EditorPort {
  getDoc(): JSONContent;
  getCaret(): number;
  /** Replaces the document without emitting a change, then places the caret. */
  load(doc: JSONContent, caret: number | null): void;
  /**
   * Changes the document to `doc` in place, touching only the blocks that differ, so the caret,
   * scroll position, and undo history stay; emits no change and adds no undo step.
   */
  replace(doc: JSONContent): void;
  isComposing(): boolean;
  /** Plain text of the current document, used for the blank check. */
  getText(): string;
  /** Read-only while a deleted note is previewed. */
  setEditable(editable: boolean): void;
}

/** What the editor shows: the current note (edits tracked and saved), or a deleted note read only. */
export type SessionMode = { kind: "editing" } | { kind: "preview"; item: rpc.DeletedItem };

const EDITING: SessionMode = { kind: "editing" };

/** Where a note sits among all notes, the one edited last being 1. */
export interface NoteStep {
  position: number;
  total: number;
}

export interface SessionState extends NoteStep {
  current: Note | null;
  /** The next newer note. */
  previousNoteId: NoteId | null;
  /** The next older note. */
  nextNoteId: NoteId | null;
  pinnedShortcutNoteIds: NoteId[];
  canGoBack: boolean;
  canGoForward: boolean;
  ready: boolean;
  mode: SessionMode;
}

export interface SessionOptions {
  api: Api;
  editor: EditorPort;
  notice?: Notify;
  now?: () => number;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

type HistoryCommit = (previous: NoteId | null) => void;

function docFromNote(note: Note): JSONContent {
  return loadDoc(note.rawContent || null, note.text ?? "");
}

export class NoteSession {
  readonly history = new NoteHistory();
  private state: SessionState = {
    current: null,
    previousNoteId: null,
    nextNoteId: null,
    pinnedShortcutNoteIds: [],
    position: 0,
    total: 0,
    canGoBack: false,
    canGoForward: false,
    ready: false,
    mode: EDITING,
  };
  private readonly listeners = new Set<() => void>();
  private steps: Promise<unknown> = Promise.resolve();
  private readonly api: Api;
  private readonly editor: EditorPort;
  private readonly notify: Notify;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private timer: unknown = null;
  private editVersion = 0;
  private savedVersion = 0;
  private savedCaret: number | null = null;
  private caretDirty = false;
  private lastEditAt = Number.NEGATIVE_INFINITY;
  /** True while the session itself changes the document, so the change is not taken as an edit. */
  private muted = false;
  private chain: Promise<boolean> = Promise.resolve(true);
  /** "failing" after a background save failed, until one succeeds, so the failure is reported once. */
  private backgroundSave: "ok" | "failing" = "ok";
  /** Bumped by every note switch; see beginTransition. */
  private transition = 0;

  constructor(options: SessionOptions) {
    this.api = options.api;
    this.editor = options.editor;
    this.notify = options.notice ?? (() => undefined);
    this.now = options.now ?? Date.now;
    this.debounceMs = options.debounceMs ?? SAVE_DEBOUNCE_MS;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  // ---- state for the UI ----

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private setState(patch: Partial<SessionState>): void {
    const next = { ...this.state, ...patch };
    const currentId = next.current?.id ?? null;
    next.canGoBack = this.history.peekBack(currentId) !== null || next.nextNoteId !== null;
    next.canGoForward = this.history.peekForward(currentId) !== null || next.previousNoteId !== null;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /** Recomputes history flags after the stacks changed. */
  private refreshFlags(): void {
    this.setState({});
  }

  get isDirty(): boolean {
    return this.editVersion !== this.savedVersion;
  }

  isBlank(): boolean {
    return this.editor.getText().trim() === "";
  }

  private get previewing(): boolean {
    return this.state.mode.kind === "preview";
  }

  /**
   * Starts a note switch (open, create, duplicate, delete, preview). The returned check turns false once a newer
   * switch starts, and every step after an await checks it, so only the newest switch changes what the editor shows.
   */
  private beginTransition(): () => boolean {
    const token = ++this.transition;
    return () => token === this.transition;
  }

  /** A check for work that must give way to any switch that starts meanwhile (a refresh), without starting one. */
  private observeTransition(): () => boolean {
    const token = this.transition;
    return () => token === this.transition;
  }

  /** Saves pending edits before a switch; a failure is told once, and only while the switch is still the newest. */
  private async flushBefore(live: () => boolean): Promise<boolean> {
    if (await this.flush()) return live();
    if (live()) this.notify("Could not save note. Try again.", "error");
    return false;
  }

  /** Runs `change` with edits ignored: the session itself is changing the document. */
  private withEditorMuted(change: () => void): void {
    this.muted = true;
    try {
      change();
    } finally {
      this.muted = false;
    }
  }

  // ---- boot ----

  async boot(): Promise<void> {
    const ready = await this.api.system.ready();
    await this.applyBoot(ready.windowData);
  }

  async applyBoot(windowData: WindowData): Promise<void> {
    if (!windowData.current) {
      await this.createAndOpen(null, this.beginTransition());
    } else {
      this.apply(windowData, true);
      void this.api.notes.setCurrentNote(windowData.current.id).catch(() => undefined);
    }
    this.setState({ ready: true });
  }

  // ---- edits and saving ----

  /** The user changed the document. */
  contentChanged(): void {
    if (this.muted || this.previewing) return;
    this.editVersion++;
    this.lastEditAt = this.now();
    this.schedule();
  }

  /** The selection moved. */
  selectionChanged(): void {
    if (this.muted || this.previewing) return;
    const caret = this.editor.getCaret();
    if (caret === this.savedCaret) return;
    this.caretDirty = true;
    this.schedule();
  }

  isTyping(): boolean {
    return this.editor.isComposing() || this.now() - this.lastEditAt < TYPING_WINDOW_MS;
  }

  private schedule(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.saveInBackground();
    }, this.debounceMs);
  }

  /**
   * Saves without anyone waiting for the result (autosave, hide, blur). The first failure shows a
   * notice; later ones stay quiet until a save succeeds again, so typing never repeats it.
   */
  saveInBackground(): void {
    void this.flush().then((ok) => {
      if (!ok && this.backgroundSave === "ok") this.notify("Could not save note. Try again.", "error");
      this.backgroundSave = ok ? "ok" : "failing";
    });
  }

  /** Runs a person's action; a failure becomes an error notice instead of an unhandled rejection. */
  private async guard(what: string, work: () => Promise<boolean>): Promise<boolean> {
    try {
      return await work();
    } catch (error) {
      console.error(`[session] ${what} failed`, error);
      this.notify(`Could not ${what}. Try again.`, "error");
      return false;
    }
  }

  /** Saves pending content and caret now. Resolves false when the save failed. */
  flush(): Promise<boolean> {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.chain = this.chain.then(
      () => this.saveNow(),
      () => this.saveNow(),
    );
    return this.chain;
  }

  private async saveNow(): Promise<boolean> {
    const note = this.state.current;
    if (!note) return true;
    if (!this.isDirty && !this.caretDirty) return true;
    try {
      if (this.isDirty) return await this.saveContent(note);
      return await this.saveCaret(note);
    } catch (error) {
      console.error("[session] save failed", error);
      return false;
    }
  }

  private async saveContent(note: Note): Promise<boolean> {
    // Each refused attempt may keep both versions again; one save says so at most once.
    let toldBothKept = false;
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const synced = this.state.current?.id === note.id ? this.state.current : note;
      const version = this.editVersion;
      const caret = this.editor.getCaret();
      const content = buildNoteContent(this.editor.getDoc());
      const result = await this.api.notes.update({
        id: note.id,
        expectedUpdatedAt: synced.updatedAt,
        ...content,
        caretPosition: caret,
      });
      if (result.status === "ok") {
        this.savedVersion = version;
        this.savedCaret = caret;
        this.caretDirty = this.editor.getCaret() !== caret;
        if (this.state.current?.id === note.id) this.setState({ current: result.note });
        return true;
      }
      // Conflict: someone else saved this note since the editor last synced with it. Their change
      // is merged into the edits (never overwritten), and the merge is what the next attempt saves.
      if (this.state.current?.id !== note.id) return false;
      // Still composing after the wait: no merge, so the edits stay unsaved for the next save.
      if (!(await this.whenComposed())) return false;
      if (this.state.current?.id !== note.id) return false;
      const merge = this.rebase(synced, result.note);
      if (merge.conflicted && !toldBothKept) {
        toldBothKept = true;
        this.noticeBothKept();
      }
      if (!merge.unsaved) return true;
    }
    return false;
  }

  private noticeBothKept(): void {
    this.notify("This note also changed elsewhere, so both versions were kept", "info");
  }

  /**
   * Merges the editor's content, which started from `synced`, onto the newer `stored` version, shows
   * the result, and makes `stored` the version the next save expects. `unsaved` is true when the
   * merge still has unsaved edits, false when the editor now matches the stored note; `conflicted`
   * when both versions of some blocks were kept (the caller tells the person).
   */
  private rebase(synced: Note, stored: Note): { unsaved: boolean; conflicted: boolean } {
    const merge = mergeDocs(docFromNote(synced), this.editor.getDoc(), docFromNote(stored));
    this.withEditorMuted(() => this.editor.replace(merge.doc));
    this.setState({ current: stored });
    if (!merge.matchesRemote) return { unsaved: true, conflicted: merge.conflicted };
    this.savedVersion = this.editVersion;
    return { unsaved: false, conflicted: merge.conflicted };
  }

  /**
   * Resolves true once no input method composition is in progress, or false when one is still in
   * progress after COMPOSITION_WAIT_MS. Replacing the document mid composition would break the text
   * being composed, so every merge waits for this first, and skips the merge on false.
   */
  private whenComposed(): Promise<boolean> {
    if (!this.editor.isComposing()) return Promise.resolve(true);
    let polls = Math.ceil(COMPOSITION_WAIT_MS / COMPOSITION_POLL_MS);
    return new Promise((resolve) => {
      const check = () => {
        if (!this.editor.isComposing()) resolve(true);
        else if (--polls <= 0) resolve(false);
        else this.setTimer(check, COMPOSITION_POLL_MS);
      };
      this.setTimer(check, COMPOSITION_POLL_MS);
    });
  }

  /** Queues a rebase onto `stored` behind any save in flight, so each merge starts from what was saved. */
  private queueRebase(stored: Note): Promise<boolean> {
    this.chain = this.chain.then(
      () => this.rebaseNow(stored),
      () => this.rebaseNow(stored),
    );
    return this.chain;
  }

  private async rebaseNow(stored: Note): Promise<boolean> {
    // Still composing after the wait: no merge now. The editor keeps the version it synced with,
    // so the next save is refused as stale and merges the outside change then.
    if (!(await this.whenComposed())) return true;
    const current = this.state.current;
    // A save that ran first may already have merged this version, or saved past it.
    if (this.previewing || current?.id !== stored.id || current.updatedAt >= stored.updatedAt) return true;
    const merge = this.rebase(current, stored);
    if (merge.conflicted) this.noticeBothKept();
    if (merge.unsaved) this.schedule();
    return true;
  }

  private async saveCaret(note: Note): Promise<boolean> {
    const caret = this.editor.getCaret();
    await this.api.notes.update({ id: note.id, caretPosition: caret });
    this.savedCaret = caret;
    this.caretDirty = this.editor.getCaret() !== caret;
    return true;
  }

  // ---- read-only preview of a deleted note ----

  /**
   * Shows a deleted note read only: saves pending edits first, then stops tracking the editor. A switch that starts
   * meanwhile wins. While previewing, actions on the current note (duplicate, pin, delete) are refused, since the
   * note on screen is not the current note.
   */
  startPreview(item: rpc.DeletedItem): Promise<boolean> {
    return this.guard("show the deleted note", async () => {
      const live = this.beginTransition();
      if (!(await this.flushBefore(live))) return false;
      this.setState({ mode: { kind: "preview", item } });
      this.editor.setEditable(false);
      this.withEditorMuted(() => this.editor.load(loadDoc(item.rawContent || null, item.preview), 0));
      return true;
    });
  }

  /** Leaves the preview: the current note comes back, editable. */
  exitPreview(): void {
    if (!this.previewing) return;
    this.beginTransition();
    const current = this.state.current;
    this.setMode(EDITING);
    if (current) this.loadNote(current, current.caretPosition);
  }

  /** Restores the previewed note and opens it; the preview stays when either step fails. */
  restorePreview(): Promise<boolean> {
    const { mode } = this.state;
    if (mode.kind !== "preview") return Promise.resolve(false);
    return this.guard("restore the note", async () => {
      await this.api.notes.recover(mode.item.id);
      if (!(await this.switchToNow(mode.item.id, this.visitCommit))) return false;
      this.notify("Note restored", "success");
      return true;
    });
  }

  /** Leaving a preview makes the editor editable again; entering one is startPreview's job. */
  private setMode(mode: SessionMode): void {
    if (this.state.mode === mode) return;
    if (mode.kind === "editing" && this.previewing) this.editor.setEditable(true);
    this.setState({ mode });
  }

  // ---- loading notes into the editor ----

  private apply(windowData: WindowData, reload: boolean): void {
    const current = windowData.current;
    if (reload) this.setMode(EDITING);
    if (reload && current) this.loadNote(current, current.caretPosition);
    this.setState({
      current,
      previousNoteId: windowData.previousNoteId,
      nextNoteId: windowData.nextNoteId,
      pinnedShortcutNoteIds: windowData.pinnedShortcutNoteIds,
      position: windowData.position,
      total: windowData.total,
    });
  }

  private loadNote(note: Note, caret: number | null): void {
    this.withEditorMuted(() => this.editor.load(docFromNote(note), caret));
    this.savedVersion = this.editVersion;
    this.savedCaret = this.editor.getCaret();
    this.caretDirty = false;
    this.lastEditAt = Number.NEGATIVE_INFINITY;
  }

  /**
   * Flushes, then switches to `id`. `commit` updates the history stacks once the switch is certain.
   * A newer switch cancels an older one that is still waiting.
   */
  private switchTo(id: NoteId, commit: HistoryCommit | null): Promise<boolean> {
    return this.guard("open the note", () => this.switchToNow(id, commit));
  }

  private async switchToNow(id: NoteId, commit: HistoryCommit | null): Promise<boolean> {
    const live = this.beginTransition();
    if (!(await this.flushBefore(live))) return false;
    const windowData = await this.api.notes.windowData({ noteId: id });
    if (!live()) return false;
    if (!windowData.current) return this.createAndOpen(this.state.current?.id ?? null, live);
    if (windowData.current.id !== id) this.history.remove(id);
    const previous = this.state.current?.id ?? null;
    if (commit && previous !== windowData.current.id) commit(previous);
    this.apply(windowData, true);
    this.touch(windowData.current.id);
    return true;
  }

  private touch(id: NoteId): void {
    void this.api.notes.touchAccessed(id).catch(() => undefined);
    void this.api.notes.setCurrentNote(id).catch(() => undefined);
  }

  private visitCommit: HistoryCommit = (previous) => {
    if (previous) this.history.visit(previous);
  };

  /** Opens a note the normal way (browse, pin slot, deeplink): records history. */
  open(id: NoteId): Promise<boolean> {
    if (id === this.state.current?.id) return Promise.resolve(true);
    return this.switchTo(id, this.visitCommit);
  }

  openPinSlot(slot: number): Promise<boolean> | null {
    const id = this.state.pinnedShortcutNoteIds[slot - 1];
    return id ? this.open(id) : null;
  }

  /**
   * ⌘[ returns from a jump (Search, a link, a pin, a new note), and otherwise walks to the next older note. ⌘]
   * repeats a jump ⌘[ returned from, and otherwise walks to the next newer note, up to the latest (history.ts names
   * the moves). Steps queue, so none is lost when the keys repeat. Resolves where the note on screen now sits, or
   * null when the step failed.
   */
  step(direction: "back" | "forward"): Promise<NoteStep | null> {
    const next = this.steps.then(() => this.stepNow(direction));
    this.steps = next;
    return next;
  }

  private async stepNow(direction: "back" | "forward"): Promise<NoteStep | null> {
    const back = direction === "back";
    const currentId = this.state.current?.id ?? null;
    const jump = back ? this.history.peekBack(currentId) : this.history.peekForward(currentId);
    const ok = await this.guard("open the note", async () => {
      if (jump)
        return this.switchToNow(jump, (previous) => {
          if (back) this.history.commitBack(previous);
          else this.history.commitForward(previous);
        });
      // Saving can make this note the latest, so its neighbors are read after the save.
      if (currentId && !this.previewing) {
        if (!(await this.flush())) return false;
        await this.refresh();
      }
      const neighbor = back ? this.state.nextNoteId : this.state.previousNoteId;
      return neighbor ? this.switchToNow(neighbor, () => this.history.clear()) : true;
    });
    return ok ? { position: this.state.position, total: this.state.total } : null;
  }

  /**
   * Creates a note (empty, or starting with `title`) and makes it current, unless a newer switch started meanwhile
   * (`live`). `previous` is pushed on the back stack. Resolves whether the new note is now shown.
   */
  private async createAndOpen(previous: NoteId | null, live: () => boolean, title?: string): Promise<boolean> {
    const note = await this.api.notes.create(buildNoteContent(title ? docFromPlainText(title) : emptyDoc()));
    if (!live()) return false;
    const windowData = await this.api.notes.windowData({ noteId: note.id });
    if (!live()) return false;
    if (previous && previous !== note.id) this.history.visit(previous);
    this.apply({ ...windowData, current: windowData.current ?? note }, true);
    // notes.create without show leaves the persisted current note alone.
    void this.api.notes.setCurrentNote(note.id).catch(() => undefined);
    return true;
  }

  /**
   * ⌘N: refuses on a blank note, otherwise creates an empty note. With a title (Search's "New note ‘query’")
   * the new note starts with that line, and a blank current note is no reason to refuse.
   */
  newNote(title?: string): Promise<boolean> {
    return this.guard("create a note", () => this.newNoteNow(title?.trim() || undefined));
  }

  private async newNoteNow(title?: string): Promise<boolean> {
    // A preview shows another note, so its text says nothing about whether the current note is blank.
    if (!title && !this.previewing && this.state.current && this.isBlank()) {
      this.notify("You already have an empty note", "info");
      return false;
    }
    const live = this.beginTransition();
    if (!(await this.flushBefore(live))) return false;
    return this.createAndOpen(this.state.current?.id ?? null, live, title);
  }

  /** ⌘D: the copy becomes current and is pushed onto history. */
  duplicate(): Promise<boolean> {
    return this.guard("duplicate the note", () => this.duplicateNow());
  }

  private async duplicateNow(): Promise<boolean> {
    const note = this.state.current;
    if (!note || this.previewing || this.isBlank()) return false;
    const live = this.beginTransition();
    if (!(await this.flushBefore(live))) return false;
    const copy = await this.api.notes.duplicate({ id: note.id });
    // The copy exists either way; it is shown only if nothing else was opened meanwhile.
    if (!live()) return false;
    const windowData = await this.api.notes.windowData({ noteId: copy.id });
    if (!live()) return false;
    this.history.visit(note.id);
    this.apply({ ...windowData, current: windowData.current ?? copy }, true);
    // notes.duplicate leaves the persisted current note alone.
    void this.api.notes.setCurrentNote(copy.id).catch(() => undefined);
    this.notify("Note duplicated", "success");
    return true;
  }

  /** ⌃X: no confirmation; opens the older neighbor, else the newer, else a fresh note. */
  deleteCurrent(): Promise<boolean> {
    return this.guard("delete the note", () => this.deleteCurrentNow());
  }

  private async deleteCurrentNow(): Promise<boolean> {
    const note = this.state.current;
    if (!note || this.previewing) return false;
    const live = this.beginTransition();
    if (!(await this.flushBefore(live))) return false;
    const { nextNoteId, previousNoteId } = this.state;
    await this.api.notes.delete(note.id);
    this.history.remove(note.id);
    // Deleted either way; what shows next is decided only if nothing else was opened meanwhile.
    await this.showAfterDelete(nextNoteId ?? previousNoteId, live);
    this.notify("Note deleted", "info", this.undoDelete(note.id));
    return true;
  }

  /** The Undo on a delete's toast: restores the note from Recently Deleted and opens it again. */
  undoDelete(id: NoteId): NoticeAction {
    return {
      label: "Undo",
      shortcut: "⌘Z",
      run: () =>
        void this.guard("restore the note", async () => {
          await this.api.notes.recover(id);
          return this.switchToNow(id, this.visitCommit);
        }),
    };
  }

  private async showAfterDelete(target: NoteId | null, live: () => boolean): Promise<void> {
    if (!live()) return;
    const windowData = target ? await this.api.notes.windowData({ noteId: target }) : null;
    if (!live()) return;
    if (!windowData?.current) {
      await this.createAndOpen(null, live);
      return;
    }
    this.apply(windowData, true);
    this.touch(windowData.current.id);
  }

  /** ⌃⇧X after the UI confirmed: everything goes to the trash, one fresh note remains. */
  deleteAll(): Promise<boolean> {
    return this.guard("delete all notes", () => this.deleteAllNow());
  }

  private async deleteAllNow(): Promise<boolean> {
    const live = this.beginTransition();
    if (!(await this.flushBefore(live))) return false;
    await this.api.notes.deleteAll();
    this.history.clear();
    await this.createAndOpen(null, live);
    // Told once what shows next is settled, so the notice never runs ahead of the editor.
    this.notify("All notes moved to Recently Deleted", "info");
    return true;
  }

  /** ⇧⌘P on the current note. */
  togglePin(): Promise<boolean> {
    return this.guard("pin the note", () => this.togglePinNow());
  }

  private async togglePinNow(): Promise<boolean> {
    const note = this.state.current;
    if (!note || this.previewing) return false;
    const pinned = note.pinned === null;
    if (pinned) await this.api.notes.pin(note.id);
    else await this.api.notes.unpin(note.id);
    await this.refresh();
    this.notify(pinned ? "Note pinned" : "Note unpinned", "info", {
      label: pinned ? "Unpin" : "Pin",
      run: () => void this.togglePin(),
    });
    return true;
  }

  // ---- native events ----

  /**
   * Opens the note a link or another app points at. False when that note is deleted or gone, and the note on
   * screen stays: a plain open would show some other note instead.
   */
  async openLinked(id: NoteId): Promise<boolean> {
    if (id === this.state.current?.id) return true;
    const note = await this.api.notes.get(id).catch((error: unknown) => {
      if (error instanceof BridgeError && error.code === rpc.ErrorCode.NotFound) return null;
      throw error;
    });
    if (!note || note.deletedAt !== null) return false;
    await this.open(id);
    return true;
  }

  /** note.new: an external caller created a note (already current in the helper). */
  async handleNoteNew(note: Note): Promise<boolean> {
    if (note.id === this.state.current?.id) return true;
    return this.switchTo(note.id, this.visitCommit);
  }

  /** notes.changed: data changed through the socket. */
  async handleNotesChanged(_ids: NoteId[]): Promise<void> {
    // Even when the current note is not among the ids, its neighbors and pins may have changed.
    // Nobody asked for this reload, so a failure is logged, not shown; the next change retries.
    await this.refresh().catch((error: unknown) => console.error("[session] reload failed", error));
  }

  /**
   * Re-reads window data for the current note. Rebases onto newer stored content unless the user
   * has unsaved edits or is typing; follows the helper's fallback if the note disappeared.
   */
  async refresh(): Promise<void> {
    const current = this.state.current;
    if (!current || this.previewing) return;
    const live = this.observeTransition();
    const windowData = await this.api.notes.windowData({ noteId: current.id });
    if (!live() || this.state.current?.id !== current.id) return;
    const stored = windowData.current;
    if (!stored) {
      this.history.clear();
      await this.createAndOpen(null, live);
      return;
    }
    if (stored.id !== current.id) {
      this.history.remove(current.id);
      this.apply(windowData, true);
      this.touch(stored.id);
      return;
    }
    const synced = this.state.current ?? current;
    // A reply older than what the editor already synced with (a save landed while it was in
    // flight) says nothing new about this note; reloading it would bring back older content.
    if (stored.updatedAt < synced.updatedAt) {
      this.apply({ ...windowData, current: synced }, false);
      return;
    }
    const contentChanged = stored.updatedAt > synced.updatedAt && stored.rawContent !== synced.rawContent;
    if (contentChanged && !this.isDirty && !this.isTyping()) {
      this.loadNote(stored, this.editor.getCaret());
      this.apply(windowData, false);
      return;
    }
    // Keep the synced content and updatedAt until the rebase below merges the outside change into
    // what the editor shows, so the person's typing is never interrupted or overwritten.
    const kept = contentChanged ? { ...stored, rawContent: synced.rawContent, updatedAt: synced.updatedAt } : stored;
    this.apply({ ...windowData, current: kept }, false);
    this.refreshFlags();
    if (contentChanged) await this.queueRebase(stored);
  }
}
