/** Window shortcuts and the ⌘K panel. */
import { expect, test } from "@playwright/test";
import { calls, clearCalls, editor, emit, openHarness, settle, storedCurrentNoteId, storedNotes } from "./harness";

const title = (page: import("@playwright/test").Page) => page.getByTestId("title");

test("⌘K runs actions, ⌘N refuses a blank note, history goes back and forward", async ({ page }) => {
  await openHarness(page, ["Alpha"]);
  await page.keyboard.press("Meta+k");
  const panel = page.getByTestId("command-panel");
  await expect(panel).toBeVisible();
  await page.keyboard.type("new");
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("app")).not.toHaveAttribute(
    "data-note-id",
    (await storedNotes(page)).find((n) => n.title === "Alpha")?.id ?? "",
  );
  await expect(title(page)).toHaveText("Untitled");
  // notes.create without show leaves the current note alone, so the editor persists the new one.
  const created = await page.getByTestId("app").getAttribute("data-note-id");
  await expect.poll(() => storedCurrentNoteId(page)).toBe(created);

  await page.keyboard.press("Meta+n");
  await expect(page.getByTestId("notices")).toContainText("You already have an empty note");
  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("chip-new")).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  await page.keyboard.type("Beta");
  await page.keyboard.press("Meta+BracketLeft");
  await expect(title(page)).toHaveText("Alpha");
  await page.keyboard.press("Meta+BracketRight");
  await expect(title(page)).toHaveText("Beta");
  await page.keyboard.press("Alt+Meta+ArrowDown");
  await expect(title(page)).toHaveText("Alpha");
  await page.keyboard.press("Alt+Meta+ArrowUp");
  await expect(title(page)).toHaveText("Beta");

  // ⌘D opens the copy and persists it as current; notes.duplicate itself leaves current alone.
  const original = await page.getByTestId("app").getAttribute("data-note-id");
  await page.keyboard.press("Meta+d");
  await expect(page.getByTestId("notices")).toContainText("Note duplicated");
  const copy = await page.getByTestId("app").getAttribute("data-note-id");
  expect(copy).not.toBe(original);
  await expect.poll(() => storedCurrentNoteId(page)).toBe(copy);
  // ⌘D adds no title suffix: the copy's title, markdown, and text are the original's.
  const stored = await storedNotes(page);
  const fields = (id: string | null) => {
    const note = stored.find((n) => n.id === id);
    return note && { title: note.title, markdown: note.markdown, text: note.text };
  };
  expect(fields(copy)).toMatchObject({ title: "Beta", text: "Beta" });
  expect(fields(copy)).toEqual(fields(original));
  await expect(title(page)).toHaveText("Beta");
});

test("⌘P browses, pins work with ⇧⌘P and ⌘1, ⌃X deletes", async ({ page }) => {
  await openHarness(page, ["One", "Two", "Three"]);
  await page.keyboard.press("Meta+p");
  const rows = page.getByTestId("browse-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Current");
  await page.keyboard.type("one");
  await expect(rows).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("One");

  await page.keyboard.press("Meta+Shift+p");
  await expect(page.getByTestId("notices")).toContainText("Note pinned");
  await page.keyboard.press("Meta+BracketLeft");
  await expect(title(page)).toHaveText("Three");
  await page.keyboard.press("Meta+1");
  await expect(title(page)).toHaveText("One");
  await page.keyboard.press("Meta+0");
  await expect(title(page)).toHaveText("One");

  await page.keyboard.press("Control+x");
  await expect(page.getByTestId("notices")).toContainText("Note deleted");
  expect((await storedNotes(page)).find((n) => n.title === "One")?.deletedAt).not.toBeNull();
  await expect(title(page)).not.toHaveText("One");
  const currentTitle = await title(page).textContent();

  // A failed read of Recently Deleted shows an error with a retry, never the empty state.
  await page.evaluate(() => {
    (window as unknown as { __overnoteMock: { failNext: Record<string, number> } }).__overnoteMock.failNext[
      "notes.listDeleted"
    ] = 500;
  });
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("recently deleted");
  await page.keyboard.press("Enter");
  const failure = page.getByTestId("panel-error");
  await expect(failure).toBeVisible();
  await expect(failure).toHaveAttribute("role", "alert");
  await expect(failure).toContainText("Could Not Load Deleted Notes");
  await expect(page.getByTestId("panel-empty")).toHaveCount(0);
  await expect(page.getByTestId("deleted-row")).toHaveCount(0);
  await failure.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByTestId("deleted-row")).toHaveCount(1);
  await expect(page.getByTestId("panel-error")).toHaveCount(0);
  expect((await calls(page, "notes.listDeleted")).length).toBe(2);
  // Searching filters the loaded list without asking the helper again.
  await page.keyboard.type("on");
  await expect(page.getByTestId("deleted-row")).toHaveCount(1);
  expect((await calls(page, "notes.listDeleted")).length).toBe(2);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  // Recently Deleted (board 11): rows say how long they are kept; a click shows a read-only preview with a Restore banner.
  const openDeleted = async () => {
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("recently deleted");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("search-token")).toHaveText("Recently Deleted");
    await expect(page.getByTestId("deleted-row")).toHaveCount(1);
    await expect(page.getByTestId("deleted-row")).toContainText(/Deleted .* · \d+ days left/);
    await expect(page.getByTestId("search-footer")).toContainText("Kept 60 days");
    await page.getByTestId("deleted-row").click();
    await expect(page.getByTestId("preview-banner")).toBeVisible();
    await expect(title(page)).toHaveText("One");
  };
  await openDeleted();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await page.keyboard.type("typed");
  await expect(editor(page)).toHaveText("One");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("preview-banner")).toHaveCount(0);
  await expect(title(page)).toHaveText(currentTitle ?? "");
  expect((await calls(page, "window.hide")).length).toBe(0);

  // Switching notes while previewing ends the preview and makes the editor editable again.
  await openDeleted();
  await page.keyboard.press("Meta+BracketLeft");
  await expect(page.getByTestId("preview-banner")).toHaveCount(0);
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(title(page)).not.toHaveText("One");
  await page.keyboard.press("Meta+BracketRight");
  await expect(title(page)).toHaveText(currentTitle ?? "");

  await openDeleted();
  await editor(page).click();
  await page.getByTestId("confirm-dialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId("preview-banner")).toHaveCount(0);
  await expect(title(page)).toHaveText("One");
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  expect((await storedNotes(page)).find((n) => n.title === "One")?.deletedAt).toBeNull();
  await page.keyboard.press("Meta+BracketLeft");
  await expect(title(page)).toHaveText(currentTitle ?? "");

  // ↩ in Recently Deleted restores the highlighted note and opens it.
  await page.keyboard.press("Control+x");
  await expect(page.locator(".notice")).toContainText("Note deleted");
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("recently deleted");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("deleted-row")).toHaveCount(1);
  const restoring = await page.getByTestId("deleted-row").locator(".panel-row-title").textContent();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await expect(title(page)).toHaveText(restoring ?? "");
  expect((await storedNotes(page)).every((n) => n.deletedAt === null)).toBe(true);

  await page.keyboard.press("Control+Shift+x");
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toBeVisible();
  // Board 11: it names the count, and the red button works only once DELETE is typed.
  await expect(dialog.locator("h2")).toHaveText(/^Delete all \d+ notes?\?$/);
  const confirm = dialog.getByRole("button", { name: "Delete all" });
  await expect(confirm).toBeDisabled();
  await page.getByTestId("dialog-input").fill("delete");
  await expect(confirm).toBeDisabled();
  await page.getByTestId("dialog-input").fill("DELETE");
  await confirm.click();
  await expect(page.getByTestId("notices")).toContainText("All notes moved to Recently Deleted");
  const live = (await storedNotes(page)).filter((n) => n.deletedAt === null);
  expect(live).toHaveLength(1);
  expect(live[0]?.text).toBe("");
});

test("copy as, export, and zoom", async ({ page }) => {
  await openHarness(page, ["# Report\n\nBody **text**"]);
  await clearCalls(page);
  await page.keyboard.press("Meta+Shift+c");
  await page.keyboard.type("markdown");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await calls(page, "clipboard.copy")).at(-1)?.params.text)
    .toBe("# Report\n\nBody **text**");

  await editor(page).getByText("Body").click();
  await page.keyboard.press("Alt+Shift+ArrowLeft");
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("markdown");
  await expect(page.getByTestId("action-copy-md")).toHaveText(/Copy Selection As Markdown/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  await page.keyboard.press("Meta+Shift+e");
  await expect(page.getByTestId("command-panel")).toHaveAttribute("data-view", "export");
  await page.keyboard.type("html");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await calls(page, "file.saveAs")).at(-1)?.params)
    .toEqual({
      suggestedName: "Report.html",
      content: "<h1>Report</h1><p>Body <strong>text</strong></p>",
    });

  const size = async () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
  const base = await size();
  // Zoom keys belong to the note, so wait until the panel the export came from is gone.
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await page.keyboard.press("Meta+Equal");
  await expect(page.getByTestId("notices")).toContainText("Zoom 105%");
  expect(await size()).not.toBe(base);
  await expect.poll(async () => (await calls(page, "settings.set")).at(-1)?.params).toEqual({ zoom: 1.05 });
  await page.keyboard.press("Meta+0");
  await expect.poll(size).toBe(base);
});

test("Esc hides the panel window, or resigns focus with the setting on", async ({ page }) => {
  await openHarness(page, ["Text"]);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await calls(page, "window.hide")).length).toBe(1);
  await page.evaluate(() =>
    (
      window as unknown as { __overnoteMock: { store: { handlers: Record<string, (p: unknown) => unknown> } } }
    ).__overnoteMock.store.handlers["settings.set"]?.({ escapeLosesFocus: true }),
  );
  await editor(page).focus();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await calls(page, "window.resignFocus")).length).toBe(1);
  expect((await calls(page, "window.hide")).length).toBe(1);
});

test("⌘K and ⌘P open inside a roomy window without resizing it and scroll within it", async ({ page }) => {
  await openHarness(page, ["Alpha", "Beta"]);
  await clearCalls(page);
  const temporaryReports = async () => (await calls(page, "window.resize")).filter((c) => c.params.temporary);
  const fitsInside = async () =>
    page.evaluate(() => {
      const app = document.querySelector("[data-testid=app]")!.getBoundingClientRect();
      const panel = document.querySelector("[data-testid=command-panel]")!.getBoundingClientRect();
      const list = document.querySelector("[data-testid=command-panel] .panel-list") as HTMLElement;
      return {
        inside:
          panel.top >= app.top && panel.bottom <= app.bottom && panel.left >= app.left && panel.right <= app.right,
        appHeight: app.height,
        scrolls: getComputedStyle(list).overflowY === "auto",
        overflowing: list.scrollHeight > list.clientHeight,
      };
    });

  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-panel")).toBeVisible();
  await settle(page);
  expect(await temporaryReports()).toEqual([]);
  // Search stays inside the window instead of growing it, and its list scrolls within it.
  expect(await fitsInside()).toMatchObject({ inside: true, appHeight: 560, scrolls: true });
  await page.keyboard.press("Escape");

  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  await settle(page);
  expect(await temporaryReports()).toEqual([]);
  expect(await fitsInside()).toMatchObject({ inside: true, appHeight: 560, scrolls: true });
  await page.keyboard.press("Escape");
  await settle(page);
  expect(await calls(page, "window.resize")).toEqual([]);
});

test("⌘W is left to the helper's menu item: the editor never swallows it", async ({ page }) => {
  await openHarness(page, ["Text"]);
  await page.evaluate(() => {
    const seen: boolean[] = [];
    (window as unknown as { __cmdW: boolean[] }).__cmdW = seen;
    window.addEventListener("keydown", (event) => {
      if (event.metaKey && event.code === "KeyW") seen.push(event.defaultPrevented);
    });
  });
  await editor(page).focus();
  await page.keyboard.press("Meta+w");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cmdW: boolean[] }).__cmdW)).toEqual([false]);
  await expect(editor(page)).toHaveText("Text");
  await expect(editor(page)).toBeFocused();
});

test("⌘[ returns from a jump or walks to older notes, ⌘] the other way, and the top bar says where", async ({
  page,
}) => {
  await openHarness(page, ["Oldest", "Middle", "Newer", "Latest"]);
  const where = page.getByTestId("note-position");
  const press = async (key: "[" | "]", at: string, name: string) => {
    await page.keyboard.press(key === "[" ? "Meta+BracketLeft" : "Meta+BracketRight");
    await expect(where).toHaveText(at);
    await expect(where).toHaveAttribute("data-visible", "true");
    await expect(title(page)).toHaveText(name);
  };
  await expect(title(page)).toHaveText("Latest");
  await press("[", "2 of 4", "Newer");
  await press("[", "3 of 4", "Middle");
  await press("[", "Oldest of 4", "Oldest");
  await press("[", "Oldest of 4", "Oldest");
  await press("]", "3 of 4", "Middle");
  await press("]", "2 of 4", "Newer");
  await press("]", "Latest of 4", "Latest");
  await press("]", "Latest of 4", "Latest");
  // It leaves on its own.
  await expect(where).toHaveAttribute("data-visible", "false");

  // After opening a note from Search, ⌘[ returns to where you were, and ⌘] to the note you opened.
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("middle");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Middle");
  await press("[", "Latest of 4", "Latest");
  await press("]", "3 of 4", "Middle");
  await press("]", "2 of 4", "Newer");

  // An edit makes a note the latest: the older ones follow it, and quick presses all count.
  await page.keyboard.press("Meta+ArrowRight");
  await page.keyboard.type("!");
  await press("]", "Latest of 4", "Newer!");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+Meta+ArrowDown");
  await expect(where).toHaveText("Oldest of 4");
  await press("]", "3 of 4", "Middle");
});

test("a link to a note opens it here, in either form, and says when that note was deleted", async ({ page }) => {
  await openHarness(page, ["Target one\n\nbody", "Target two\n\nbody", "Links"]);
  const ids = Object.fromEntries((await storedNotes(page)).map((note) => [note.title, note.id]));
  const raycast = `raycast://extensions/wesleybldc/overnote/toggle-notes?context=${encodeURIComponent(JSON.stringify({ id: ids["Target two"] }))}`;
  await editor(page).focus();
  await page.keyboard.press("Meta+ArrowDown");
  for (const href of [`overnote://note/${ids["Target one"]}`, raycast]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(`[link](${href})`);
  }
  await expect(editor(page).locator("a")).toHaveCount(2);

  for (const [at, title] of [
    [0, "Target one"],
    [1, "Target two"],
  ] as const) {
    await editor(page)
      .locator("a")
      .nth(at)
      .click({ modifiers: ["Meta"] });
    await expect(editor(page)).toContainText(title);
    await page.keyboard.press("Meta+[");
    await expect(editor(page)).toContainText("Links");
  }
  expect(await calls(page, "app.openURL")).toEqual([]);

  // A deleted note: this one stays, with a word about it. An app link from outside goes the same way, over Search.
  await page.evaluate(
    (id) =>
      (
        window as unknown as { __overnoteMock: { store: { dispatch(method: string, params: unknown): unknown } } }
      ).__overnoteMock.store.dispatch("notes.delete", { id }),
    ids["Target one"],
  );
  await editor(page)
    .locator("a")
    .first()
    .click({ modifiers: ["Meta"] });
  await expect(page.getByTestId("notices")).toContainText("That note was deleted.");
  await expect(editor(page)).toContainText("Links");
  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("command-panel")).toBeVisible();
  await emit(page, "note.open", { id: ids["Target two"] });
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await expect(editor(page)).toContainText("Target two");
});

test("⇧⌘D and ⌘K copy the note deeplink; ⇧⌘L copies it for Create Quicklink", async ({ page }) => {
  await openHarness(page, ["# Report\n\nBody"]);
  const id = (await storedNotes(page))[0]!.id;
  // The harness stands in for the Raycast extension here, so the link is the one the extension opens.
  const expected = `raycast://extensions/wesleybldc/overnote/toggle-notes?context=${encodeURIComponent(JSON.stringify({ id }))}`;
  const lastCopy = async () => (await calls(page, "clipboard.copy")).at(-1)?.params.text;

  await page.keyboard.press("Meta+Shift+d");
  await expect.poll(lastCopy).toBe(expected);
  await expect(page.getByTestId("notices")).toContainText("Copied deeplink");

  await clearCalls(page);
  await page.keyboard.press("Meta+Shift+l");
  await expect.poll(lastCopy).toBe(expected);
  await expect(page.getByTestId("notices")).toContainText("Open Create Quicklink in Raycast");
  // Raycast documents no prefilled Create Quicklink deeplink, so nothing is opened.
  expect(await calls(page, "app.openURL")).toEqual([]);

  for (const [query, action] of [
    ["deeplink", "action-deeplink"],
    ["quicklink", "action-quicklink"],
  ] as const) {
    await clearCalls(page);
    await page.keyboard.press("Meta+k");
    await page.keyboard.type(query);
    await expect(page.getByTestId(action)).toHaveClass(/is-selected/);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("command-panel")).toHaveCount(0);
    await expect.poll(lastCopy).toBe(expected);
  }
});

test("⌘, opens Settings: controls write through settings.set and follow settings.changed", async ({ page }) => {
  await openHarness(page, ["Settings note"]);
  await clearCalls(page);
  const sets = async () => (await calls(page, "settings.set")).map((c) => c.params);
  const last = async () => (await sets()).at(-1);
  const settingsPage = page.getByTestId("settings");
  const sw = (id: string) => page.getByTestId(`setting-${id}`).getByRole("switch");

  // Board 08: a page over the note in four groups, its header the drag bar, focus in its search field.
  await page.keyboard.press("Meta+Comma");
  await expect(settingsPage).toBeVisible();
  await expect(settingsPage.getByRole("group")).toHaveText([/^Window/, /^Display/, /^Editor/, /^Data/]);
  await expect(page.getByTestId("settings-search")).toBeFocused();
  for (const id of ["floatOnTop", "allSpaces", "spellcheck", "smartTypography"])
    await expect(sw(id)).toHaveAttribute("aria-checked", "true");
  for (const id of ["escapeLosesFocus", "windowAutoSize", "hideWhileScreenSharing", "showFormatBar"])
    await expect(sw(id)).toHaveAttribute("aria-checked", "false");

  // Clicks toggle and the UI follows at once.
  await page.getByTestId("setting-hideWhileScreenSharing").click();
  await expect.poll(sets).toEqual([{ hideWhileScreenSharing: true }]);
  await expect(sw("hideWhileScreenSharing")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("setting-showFormatBar").click();
  await expect.poll(last).toEqual({ showFormatBar: true });
  await page.getByTestId("appearance-dark").click();
  await expect.poll(last).toEqual({ appearance: "dark" });

  // Keyboard: search filters and hides empty groups, Enter toggles, arrows step the zoom and the choices.
  await page.keyboard.type("escape");
  await expect(settingsPage.getByRole("group")).toHaveText([/^Window/]);
  await page.keyboard.press("Enter");
  await expect.poll(last).toEqual({ escapeLosesFocus: true });
  await page.keyboard.press("Meta+a");
  await page.keyboard.type("zoom");
  await page.keyboard.press("ArrowRight");
  await expect.poll(last).toEqual({ zoom: 1.05 });
  await expect(page.getByTestId("zoom-value")).toHaveText("105%");
  await page.keyboard.press("Meta+a");
  await page.keyboard.type("corner count");
  await page.keyboard.press("ArrowRight");
  await expect.poll(last).toEqual({ countMode: "characters" });
  await page.keyboard.press("ArrowRight");
  await expect.poll(last).toEqual({ countMode: "off" });
  await expect(page.getByTestId("countMode-off")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("counter")).toHaveCount(0);

  // A change from elsewhere (settings.changed) shows up in the open page.
  const current = await page.evaluate(
    () => (window as unknown as { __overnoteMock: { store: { settings: object } } }).__overnoteMock.store.settings,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-search")).toHaveValue("");
  await emit(page, "settings.changed", { ...current, windowAutoSize: true, zoom: 1.5, countMode: "words" });
  await expect(sw("windowAutoSize")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("zoom-value")).toHaveText("150%");
  await expect(page.getByTestId("countMode-words")).toHaveAttribute("aria-checked", "true");

  // Reset all settings asks first, then puts every option back and says so.
  await page.getByTestId("run-reset").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(page.getByTestId("settings-search")).toBeFocused();
  expect(await calls(page, "settings.reset")).toHaveLength(0);
  await page.getByTestId("run-reset").click();
  await page.getByTestId("confirm-dialog").getByRole("button", { name: "Reset" }).click();
  await expect.poll(async () => (await calls(page, "settings.reset")).length).toBe(1);
  for (const id of ["escapeLosesFocus", "windowAutoSize", "hideWhileScreenSharing", "showFormatBar"])
    await expect(sw(id)).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("status").getByText("Settings reset to defaults")).toBeVisible();
  await expect(page.getByTestId("zoom-value")).toHaveText("100%");

  // Escape with an empty search goes back to the note; ⌘K lists Settings…, which opens the same page; ‹ goes back.
  await page.keyboard.press("Escape");
  await expect(settingsPage).toHaveCount(0);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("settings");
  await expect(page.getByTestId("action-settings")).toHaveText("Settings…⌘,");
  await page.keyboard.press("Enter");
  await expect(settingsPage).toBeVisible();
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await page.getByTestId("settings-back").click();
  await expect(settingsPage).toHaveCount(0);
});

test("Settings' Editor and Data rows: font, spellcheck, smart quotes, backups, the notes folder, and Delete all", async ({
  page,
}) => {
  await openHarness(page, ["Data note"]);
  await expect(editor(page)).toHaveAttribute("spellcheck", "true");
  await page.keyboard.press("Meta+Comma");
  await page.getByTestId("choice-font").selectOption("system");
  await expect(page.locator("html")).toHaveAttribute("data-font", "system");
  await page.getByTestId("setting-spellcheck").click();
  await page.getByTestId("setting-smartTypography").click();

  await expect(page.getByTestId("setting-backup")).toContainText("None yet");
  await page.getByTestId("run-backup").click();
  await expect(page.getByTestId("setting-backup")).toContainText(/Last: today \d+:\d\d/);
  await expect(page.getByTestId("setting-revealFolder")).toContainText("~/Library/Application Support/Overnote");
  await page.getByTestId("run-revealFolder").click();
  await expect.poll(async () => (await calls(page, "app.revealDataFolder")).length).toBe(1);

  // Delete… opens the type DELETE confirmation over the page.
  await page.getByTestId("run-deleteAll").click();
  await expect(page.getByTestId("confirm-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
  await expect(page.getByTestId("settings")).toBeVisible();

  // Back in the note, spelling is not checked and "--" stays as typed.
  await page.getByTestId("settings-back").click();
  await expect(editor(page)).toHaveAttribute("spellcheck", "false");
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" a -- b");
  await expect(editor(page)).toContainText("a -- b");
});

test("an export waits for the save panel longer than the usual request timeout", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["# Report\n\nBody"]);
  // The save panel stays open: the helper does not answer until the person picks a place.
  await page.evaluate(() =>
    (window as unknown as { __overnoteMock: { hang: Set<string> } }).__overnoteMock.hang.add("file.saveAs"),
  );
  await page.keyboard.press("Meta+Shift+e");
  await expect(page.getByTestId("command-panel")).toHaveAttribute("data-view", "export");
  await page.keyboard.type("markdown");
  await expect(page.locator(".panel-row.is-selected")).toContainText("Markdown");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await calls(page, "file.saveAs")).length).toBe(1);
  // Well past the 3 s timeout of ordinary requests, the export has not failed.
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("notices")).not.toContainText("Could not export");
});

test("Enter in Browse Notes opens the match for what was typed, even before the list catches up", async ({ page }) => {
  await openHarness(page, ["Short note", "Long note"]);
  // A slow helper: the search answer lands well after Enter.
  await page.evaluate(() => {
    (window as unknown as { __overnoteMock: { latency: number } }).__overnoteMock.latency = 400;
  });
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("Long");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("title")).toHaveText("Long note");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
});

test("a deleted note comes back with Undo: ⌘Z while its toast shows, or the toast's button", async ({ page }) => {
  await openHarness(page, ["Other note", "Keep me"]);
  await expect(editor(page)).toHaveText("Keep me");
  const toast = page.locator(".notice");
  const live = async () => (await storedNotes(page)).filter((n) => n.deletedAt === null).length;

  await page.keyboard.press("Control+x");
  await expect(toast).toContainText("Note deleted");
  await expect(editor(page)).toHaveText("Other note");
  await expect(page.getByTestId("notice-action")).toHaveText("Undo⌘Z");
  // The note the delete opened has nothing to undo yet, so ⌘Z restores the deleted note.
  await page.keyboard.press("Meta+z");
  await expect(editor(page)).toHaveText("Keep me");
  await expect.poll(live).toBe(2);

  await page.keyboard.press("Control+x");
  await expect(toast).toContainText("Note deleted");
  await expect(editor(page)).toHaveText("Other note");
  await page.getByTestId("notice-action").click();
  await expect(editor(page)).toHaveText("Keep me");
  await expect.poll(live).toBe(2);
});

test("the red dot and ⌘M minimize (hide); Overnote.app alone lists Quit Overnote in All actions", async ({ page }) => {
  await openHarness(page, ["Quit note"]);
  await expect(page.getByTestId("close")).toHaveAccessibleName("Minimize");
  await clearCalls(page);
  await page.keyboard.press("Meta+m");
  await expect.poll(async () => (await calls(page, "window.hide")).length).toBe(1);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("quit");
  await expect(page.getByTestId("action-quit")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openHarness(page, ["Quit note"], "host=app");
  // In Overnote.app, Copy Deeplink gives the app's own link.
  await page.keyboard.press("Meta+Shift+d");
  const id = (await storedNotes(page))[0]!.id;
  await expect
    .poll(async () => (await calls(page, "clipboard.copy")).at(-1)?.params)
    .toEqual({ text: `overnote://note/${id}`, html: `<a href="overnote://note/${id}">Quit note</a>` });
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("action-quit")).toBeVisible();
  await page.keyboard.type("quit");
  await expect(page.getByTestId("action-quit")).toHaveText("Quit Overnote⌘Q");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await calls(page, "app.quit")).length).toBe(1);
});
