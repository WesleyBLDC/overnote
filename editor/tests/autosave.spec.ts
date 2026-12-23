/** Autosave, note creation, note switching, and outside changes (the editor-owned behavior in docs/architecture.md section 5). */
import { expect, test, type Page } from "@playwright/test";
import { calls, clearCalls, editor, emit, lastSave, openHarness, pauseClock, storedNotes } from "./harness";

test("an empty store gets a note, typing saves after about 300 ms with derived fields", async ({ page }) => {
  // A paused fake clock makes the debounce exact instead of racing real time on slow machines.
  await page.clock.install();
  await openHarness(page);
  expect((await calls(page, "notes.create")).length).toBe(1);
  await pauseClock(page);
  await clearCalls(page);
  await page.keyboard.type("Groceries");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- eggs");
  const contentSaves = async () => (await calls(page, "notes.update")).filter((c) => "rawContent" in c.params);
  await page.clock.runFor(250);
  expect(await contentSaves()).toHaveLength(0);
  await page.clock.runFor(100);
  const save = await lastSave(page);
  expect(save).toMatchObject({ title: "Groceries", text: "Groceries\n\neggs", markdown: "# Groceries\n\n- eggs" });
  expect(typeof save.expectedUpdatedAt).toBe("number");
  expect(JSON.parse(String(save.rawContent)).type).toBe("doc");
  expect(await contentSaves()).toHaveLength(1);
});

test("switching notes flushes the last keystroke and restores the caret", async ({ page }) => {
  await openHarness(page, ["First note", "Second note"]);
  const [second, first] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("!");
  await emit(page, "note.open", { id: first?.id });
  await expect(page.getByTestId("title")).toHaveText("First note");
  expect((await storedNotes(page)).find((n) => n.id === second?.id)?.text).toBe("Second note!");
  await emit(page, "note.open", { id: second?.id });
  await expect(page.getByTestId("title")).toHaveText("Second note!");
  await page.keyboard.type("?");
  await expect(editor(page)).toHaveText("Second note!?");
  const touched = (await calls(page, "notes.touchAccessed")).map((c) => c.params.id);
  expect(touched).toEqual([first?.id, second?.id]);
});

test("hiding saves right away, outside changes rebase, note.new opens the new note", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  const [note] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" more");
  await emit(page, "window.didHide", {});
  await expect.poll(async () => (await storedNotes(page))[0]?.text).toBe("Draft more");

  // Past the typing window (TYPING_WINDOW_MS), so the outside change applies instead of waiting.
  await page.clock.runFor(1100);
  await page.evaluate((id) => {
    const mock = (window as unknown as { __overnoteMock: { store: { externalUpdate(id: string, c: object): void } } })
      .__overnoteMock;
    mock.store.externalUpdate(id, {
      rawContent: JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "From outside" }] }],
      }),
      text: "From outside",
      title: "From outside",
      markdown: "From outside",
    });
  }, note?.id ?? "");
  await expect(editor(page)).toHaveText("From outside");

  const created = await page.evaluate(() => {
    const mock = (
      window as unknown as { __overnoteMock: { store: { handlers: Record<string, (p: unknown) => unknown> } } }
    ).__overnoteMock;
    return mock.store.handlers["notes.create"]?.({
      rawContent: "",
      markdown: "Fresh",
      text: "Fresh",
      title: "Fresh",
      show: true,
    }) as { id: string };
  });
  await expect(page.getByTestId("app")).toHaveAttribute("data-note-id", created.id);
  await expect(editor(page)).toHaveText("Fresh");
});

test("a failed autosave says so once while saving keeps failing, and the next save recovers", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const failNextSave = () =>
    page.evaluate(() => {
      (window as unknown as { __overnoteMock: { failNext: Record<string, number> } }).__overnoteMock.failNext[
        "notes.update"
      ] = 500;
    });
  const contentSaves = async () => (await calls(page, "notes.update")).filter((c) => "rawContent" in c.params).length;
  // Errors go to the assertive region, and no live region sits inside another (it would be read twice).
  const failures = page.getByRole("alert").getByText("Could not save note. Try again.");
  await page.keyboard.press("Meta+ArrowDown");

  await failNextSave();
  await page.keyboard.type(" one");
  await page.clock.runFor(350);
  await expect(failures).toHaveCount(1);
  const nestedRegions = await page.evaluate(
    () =>
      document.querySelectorAll(
        ":is([role=status], [role=alert], [aria-live]) :is([role=status], [role=alert], [aria-live])",
      ).length,
  );
  expect(nestedRegions).toBe(0);

  // Still failing: no second notice for the same problem.
  await failNextSave();
  await page.keyboard.type(" two");
  await page.clock.runFor(350);
  await expect.poll(contentSaves).toBe(2);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __overnoteMock: { failNext: object } }).__overnoteMock.failNext),
    )
    .toEqual({});
  await expect(failures).toHaveCount(1);

  // An error notice outlives the polite notice time, and its dismiss button removes it.
  await page.clock.runFor(10000);
  await expect(failures).toHaveCount(1);
  await page.getByTestId("notice-dismiss").click();
  await page.clock.runFor(400);
  await expect(failures).toHaveCount(0);

  // The edits were kept, so the next save writes all of them.
  await page.keyboard.type(" three");
  await page.clock.runFor(350);
  await expect.poll(async () => (await storedNotes(page))[0]?.text).toBe("Draft one two three");
});

/** Another writer (overnote-axi, a script) saves `paragraphs` into a note through the socket. */
async function outsideWrite(page: Page, id: string, paragraphs: string[], options: { announce: boolean }) {
  const content = {
    rawContent: JSON.stringify({
      type: "doc",
      content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
    }),
    text: paragraphs.join("\n\n"),
    title: paragraphs[0] ?? "",
    markdown: paragraphs.join("\n\n"),
  };
  await page.evaluate(
    ([noteId, fields, announce]) => {
      const { store } = (
        window as unknown as {
          __overnoteMock: {
            store: {
              externalUpdate(id: string, c: object): void;
              handlers: Record<string, (p: unknown) => unknown>;
            };
          };
        }
      ).__overnoteMock;
      // externalUpdate also emits notes.changed; the bare handler is a write the editor hears nothing about.
      if (announce) store.externalUpdate(noteId, fields);
      else store.handlers["notes.update"]?.({ id: noteId, ...fields });
    },
    [id, content, options.announce] as const,
  );
  // The mock delivers events and replies on timers; well inside the 300 ms autosave debounce.
  await page.clock.runFor(50);
}

const contentSaves = async (page: Page) => (await calls(page, "notes.update")).filter((c) => "rawContent" in c.params);

const composing = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __bnEditor: { view: { composing: boolean } } }).__bnEditor.view.composing,
  );

/** Starts or ends an input method composition the way the browser announces one. */
const compose = (page: Page, type: "compositionstart" | "compositionend") =>
  page.evaluate((name) => {
    document.querySelector(".note-editor")?.dispatchEvent(new CompositionEvent(name, { bubbles: true, data: "" }));
  }, type);

test("an outside change while typing is merged into the typing at once, and the caret stays", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const [note] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" mine");
  // The autosave has not run yet when another writer appends a paragraph.
  await outsideWrite(page, note?.id ?? "", ["Draft", "From outside"], { announce: true });
  await expect(editor(page)).toHaveText("Draft mineFrom outside");
  await page.keyboard.type("!");
  await page.clock.runFor(400);
  await expect.poll(async () => (await storedNotes(page))[0]?.text).toBe("Draft mine!\n\nFrom outside");
  // One save, made against the outside version, so nothing was refused or overwritten.
  const saves = await contentSaves(page);
  expect(saves).toHaveLength(1);
  expect(saves[0]?.params.expectedUpdatedAt).not.toBe(note?.updatedAt);
  await expect(page.getByTestId("notices")).not.toContainText("both versions");
});

test("a save that meets an unannounced outside change merges it and retries, never overwriting it", async ({
  page,
}) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const [note] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" mine");
  await outsideWrite(page, note?.id ?? "", ["Draft", "From outside"], { announce: false });
  await page.clock.runFor(400);
  await expect.poll(async () => (await storedNotes(page))[0]?.text).toBe("Draft mine\n\nFrom outside");
  await expect(editor(page)).toHaveText("Draft mineFrom outside");
  // The first save was refused as stale; the retry saved the merge against the outside version.
  const saves = await contentSaves(page);
  expect(saves).toHaveLength(2);
  expect(saves[0]?.params.expectedUpdatedAt).toBe(note?.updatedAt);
  expect(saves[1]?.params.expectedUpdatedAt).not.toBe(note?.updatedAt);
});

test("when the typing and an outside change edit the same paragraph, both versions are kept", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const [note] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" mine");
  await outsideWrite(page, note?.id ?? "", ["From outside"], { announce: true });
  await expect(editor(page)).toHaveText("Draft mineFrom outside");
  await expect(page.getByTestId("notices")).toContainText(
    "This note also changed elsewhere, so both versions were kept",
  );
  await page.clock.runFor(400);
  await expect.poll(async () => (await storedNotes(page))[0]?.text).toBe("Draft mine\n\nFrom outside");
});

test("an outside change during an input method composition waits until the composition ends", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const [note] = await storedNotes(page);
  await compose(page, "compositionstart");
  expect(await composing(page)).toBe(true);
  // Replacing the document now would break the text being composed, so the merge waits.
  await outsideWrite(page, note?.id ?? "", ["Draft", "From outside"], { announce: true });
  await page.clock.runFor(500);
  await expect(editor(page)).toHaveText("Draft");
  await compose(page, "compositionend");
  await page.clock.runFor(200);
  expect(await composing(page)).toBe(false);
  await expect(editor(page)).toHaveText("DraftFrom outside");
});

test("undo after an outside change merged in place reverts only the person's typing", async ({ page }) => {
  await page.clock.install();
  await openHarness(page, ["Draft"]);
  await pauseClock(page);
  const [note] = await storedNotes(page);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" mine");
  await outsideWrite(page, note?.id ?? "", ["Draft", "From outside"], { announce: true });
  await expect(editor(page)).toHaveText("Draft mineFrom outside");
  // The merge is not an undo step of its own: undo takes back the typing and keeps the outside change.
  await page.keyboard.press("Meta+z");
  await expect(editor(page)).toHaveText("DraftFrom outside");
  await page.keyboard.press("Meta+z");
  await expect(editor(page)).toHaveText("DraftFrom outside");
  await page.keyboard.press("Meta+Shift+z");
  await expect(editor(page)).toHaveText("Draft mineFrom outside");
});
