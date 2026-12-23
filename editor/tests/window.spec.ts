/** Window height and resize churn, zoom, note text size, the plain first line, motion, toolbar layout and drag regions, the counter, and the format bar. */
import { expect, test } from "@playwright/test";
import { calls, editor, openHarness, settle } from "./harness";

test("resize reports follow content, zoom, and overlays", async ({ page }) => {
  await openHarness(page);
  const reports = async () =>
    (await calls(page, "window.resize")).map((c) => c.params as { contentHeight: number; temporary?: boolean });
  const last = async () => (await reports()).at(-1);
  const appHeight = () => page.getByTestId("app").evaluate((el) => el.getBoundingClientRect().height);

  // Auto-sizing is off by default: the panel opens roomy (560 points) and content is not reported.
  expect(await appHeight()).toBe(560);
  await settle(page);
  expect(await reports()).toEqual([]);

  // With auto-sizing on, a one-line note is about 124 points (the 46 point bar, 6 above the text, one
  // 24 point line, and the 48 point bottom row), so the panel rests at the 197 point minimum.
  await page.keyboard.press("Meta+Shift+Slash");
  await expect.poll(async () => (await reports()).length).toBeGreaterThan(0);
  const start = (await last())?.contentHeight ?? 0;
  expect(start).toBeGreaterThanOrEqual(122);
  expect(start).toBeLessThanOrEqual(130);
  const resting = Math.max(197, start);
  await expect.poll(appHeight).toBe(resting);
  const footerGap = await page
    .getByTestId("footer")
    .evaluate((el) => el.closest(".app")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
  expect(footerGap).toBeLessThanOrEqual(1);

  // Each new line adds one line pitch (24 px, 15 px text at 1.6, plus the block gap).
  for (let i = 0; i < 5; i++) await page.keyboard.press("Enter");
  await expect.poll(async () => (await last())?.contentHeight ?? 0).toBeGreaterThan(start + 5 * 27);
  const tall = (await last())?.contentHeight ?? 0;
  await page.keyboard.press("Meta+Equal");
  await page.keyboard.press("Meta+Equal");
  await expect.poll(async () => (await last())?.contentHeight ?? 0).toBeGreaterThan(tall);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
  await page.keyboard.press("Meta+0");
  await expect.poll(async () => (await last())?.contentHeight ?? 0).toBe(start);

  // ⌘K in a short panel never resizes it: the panel stays inside the note and its list scrolls.
  const reportsBeforePanel = (await reports()).length;
  // The harness applies a reported height a moment after the report; open ⌘K on the short note.
  await expect.poll(appHeight).toBe(resting);
  await page.keyboard.press("Meta+k");
  const panel = page.getByTestId("command-panel");
  await expect(panel).toBeVisible();
  await settle(page);
  const bottomGap = await panel.evaluate(
    (el) => el.closest(".app")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
  );
  expect(bottomGap).toBeGreaterThanOrEqual(9.5);
  expect(await appHeight()).toBe(resting);
  await page.keyboard.press("Escape");
  await settle(page);
  expect((await reports()).slice(reportsBeforePanel)).toEqual([]);
  expect(await appHeight()).toBe(resting);

  // With auto-sizing off, content changes are not reported, and browse stays inside the same way.
  await page.keyboard.press("Meta+Shift+Slash");
  const count = (await reports()).length;
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await settle(page);
  expect((await reports()).length).toBe(count);
  await page.keyboard.press("Meta+p");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await settle(page);
  expect((await reports()).length).toBe(count);

  // The top bar's icons stay below the native 12 point drag strip.
  await page.mouse.move(300, 120);
  const iconTop = await page
    .getByTestId("new-note")
    .evaluate(
      (el) => el.querySelector(".icon")!.getBoundingClientRect().top - el.closest(".app")!.getBoundingClientRect().top,
    );
  expect(iconTop).toBeGreaterThanOrEqual(12);
});

test("the minimum size is the bars plus one line at the current zoom, never below 405 x 197", async ({ page }) => {
  await openHarness(page, ["One line"]);
  const minimum = async () =>
    (await calls(page, "window.setMinimumSize")).at(-1)?.params as { width: number; height: number };
  const box = () =>
    page.getByTestId("app").evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
  await expect.poll(minimum).toBeTruthy();

  // At 100% the bars plus one line are what a one-line note reports as its content height.
  await page.keyboard.press("Meta+Shift+Slash");
  await expect.poll(async () => (await calls(page, "window.resize")).length).toBeGreaterThan(0);
  const oneLine = ((await calls(page, "window.resize")).at(-1)?.params.contentHeight as number) ?? 0;
  const atDefault = await minimum();
  expect(Math.abs(atDefault.height - oneLine)).toBeLessThanOrEqual(1);
  expect(atDefault.width).toBeLessThanOrEqual(405);
  await expect.poll(box).toEqual({ width: 640, height: 197 });

  // At 200% the bars and the line double, past the floor: the panel grows to the new minimum.
  await page.keyboard.press("Meta+Equal");
  for (let i = 0; i < 19; i++) await page.keyboard.press("Meta+Equal");
  await expect.poll(async () => (await minimum()).height).toBeGreaterThanOrEqual(2 * oneLine - 8);
  // The zoom presses can still be landing: wait until the panel matches the latest minimum, then check it.
  await expect
    .poll(async () => {
      const [m, b] = [await minimum(), await box()];
      return b.height === m.height && b.width === m.width;
    })
    .toBe(true);
  const atDouble = await minimum();
  expect(atDouble.height).toBeLessThanOrEqual(2 * oneLine + 2);
  expect(atDouble.width).toBeGreaterThan(600);

  // Every bar fits: the toolbar controls, some of the title, and the format bar all stay inside.
  // The island is always counted, so pinning it never grows the minimum.
  await page.keyboard.press("Alt+Meta+Comma");
  await expect(page.getByTestId("format-bar")).toBeVisible();
  await expect.poll(async () => (await box()).width).toBe((await minimum()).width);
  const fits = await page.getByTestId("app").evaluate((app) => {
    const edge = app.getBoundingClientRect();
    const inside = (el: Element | null) => {
      const r = el!.getBoundingClientRect();
      return r.left >= edge.left - 0.5 && r.right <= edge.right + 0.5;
    };
    const title = app.querySelector<HTMLElement>("[data-testid=title]")!;
    const formatBar = app.querySelector("[data-testid=format-bar]")!.getBoundingClientRect();
    const counter = app.querySelector("[data-testid=counter]")!.getBoundingClientRect();
    return {
      actions: inside(app.querySelector(".toolbar-actions")),
      formatBar: inside(app.querySelector("[data-testid=format-bar]")),
      clearOfCounter: formatBar.right <= counter.left + 0.5,
      // A short title shows in full; the room kept for it is 6rem.
      titleShown: title.scrollWidth <= title.clientWidth && title.clientWidth > 0,
    };
  });
  expect(fits).toEqual({ actions: true, formatBar: true, clearOfCounter: true, titleShown: true });
});

test("opening a note never flashes: hidden until ready, caret and scroll restored in the first frame", async ({
  page,
}) => {
  const long = ["Long", ...Array.from({ length: 60 }, (_, i) => `Line ${i + 1}`), "Last line"].join("\n\n");
  // Sample every animation frame from the very first one.
  await page.addInitScript(() => {
    const frames: { ready: string; visible: boolean; text: string; top: number }[] = [];
    (window as unknown as { __frames: typeof frames }).__frames = frames;
    const loop = () => {
      const app = document.querySelector("[data-testid=app]");
      const inner = document.querySelector(".content-inner");
      const content = document.querySelector(".content");
      if (app && inner && content) {
        frames.push({
          ready: app.getAttribute("data-ready") ?? "",
          visible: getComputedStyle(inner).visibility === "visible",
          text: (document.querySelector(".note-editor")?.textContent ?? "").slice(0, 12),
          top: content.scrollTop,
        });
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  const seed = encodeURIComponent(JSON.stringify(["Short note", long]));
  await page.goto(`/?seed=${seed}`);
  await expect(page.getByTestId("app")).toHaveAttribute("data-ready", "true");
  const frames = () =>
    page.evaluate(
      () =>
        (window as unknown as { __frames: { ready: string; visible: boolean; text: string; top: number }[] }).__frames,
    );
  // Before the note is in place nothing of the editor is visible (no placeholder flash).
  const boot = await frames();
  expect(boot.length).toBeGreaterThan(0);
  for (const frame of boot) if (frame.ready !== "true") expect(frame.visible).toBe(false);
  for (const frame of boot) if (frame.visible) expect(frame.text).toBe("LongLine 1Li");

  // Switching to a note with its caret at the end shows it already scrolled to the caret.
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("Short");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("title")).toHaveText("Short note");
  await page.evaluate(() => {
    const mock = (
      window as unknown as {
        __overnoteMock: { store: { notes: Map<string, { title: string; caretPosition: number }> } };
      }
    ).__overnoteMock;
    for (const note of mock.store.notes.values()) if (note.title === "Long") note.caretPosition = 100000;
  });
  await page.evaluate(() => ((window as unknown as { __frames: unknown[] }).__frames.length = 0));
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("Long");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("title")).toHaveText("Long");
  // Sample a good run of frames after the switch (any jump would show up in them).
  const sampled = async () => (await frames()).filter((frame) => frame.text.startsWith("Long")).length;
  await expect.poll(sampled, { timeout: 10_000 }).toBeGreaterThanOrEqual(15);
  const switched = (await frames()).filter((frame) => frame.text.startsWith("Long"));
  expect(switched.length).toBeGreaterThan(0);
  const finalTop = switched.at(-1)!.top;
  expect(finalTop).toBeGreaterThan(300);
  for (const frame of switched) expect(frame.top).toBe(finalTop);
});

test("Search opens centred from either toolbar button: notes from Notes, All actions from Actions", async ({
  page,
}) => {
  await openHarness(page, ["Anchored"]);
  const settled = () => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  const centre = () =>
    page.evaluate(() => {
      const app = document.querySelector("[data-testid=app]")!.getBoundingClientRect();
      const p = document.querySelector("[data-testid=command-panel]")!.getBoundingClientRect();
      return Math.round(p.left + p.width / 2 - (app.left + app.width / 2));
    });
  await page.mouse.move(320, 200);
  await page.locator("[data-anchor=actions]").click();
  await expect(page.getByTestId("command-panel")).toHaveAttribute("data-view", "root");
  await settled();
  expect(await centre()).toBe(0);
  await page.keyboard.press("Escape");
  await page.locator("[data-anchor=browse]").click();
  await expect(page.getByTestId("command-panel")).toHaveAttribute("data-view", "browse");
  await settled();
  expect(await centre()).toBe(0);
});

test("toolbar drag regions cover the empty toolbar and exclude every button", async ({ page }) => {
  await openHarness(page, ["Text"]);
  type Rect = { x: number; y: number; width: number; height: number };
  const lastRects = async () => ((await calls(page, "window.setDragRegions")).at(-1)?.params.rects ?? []) as Rect[];
  const verify = async () => {
    const rects = await lastRects();
    const layout = await page.evaluate(() => {
      const origin = document.querySelector("[data-testid=app]")!.getBoundingClientRect();
      const rel = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height };
      };
      return {
        toolbar: rel(document.querySelector("[data-testid=toolbar]")!),
        title: rel(document.querySelector("[data-testid=title]")!),
        buttons: [...document.querySelectorAll("[data-testid=toolbar] button")].map(rel),
      };
    });
    const inside = (r: Rect, x: number, y: number, pad = 0) =>
      x >= r.x - pad && x <= r.x + r.width + pad && y >= r.y - pad && y <= r.y + r.height + pad;
    expect(layout.buttons).toHaveLength(5);
    // No region overlaps a button.
    for (const b of layout.buttons) {
      for (const r of rects) {
        const overlapX = Math.min(r.x + r.width, b.x + b.width) - Math.max(r.x, b.x);
        const overlapY = Math.min(r.y + r.height, b.y + b.height) - Math.max(r.y, b.y);
        expect(
          overlapX > 0.5 && overlapY > 0.5,
          `region ${JSON.stringify(r)} overlaps button ${JSON.stringify(b)}`,
        ).toBe(false);
      }
    }
    // Every other point of the toolbar drags, including the title and the top strip.
    const t = layout.toolbar;
    for (let x = t.x + 2; x < t.x + t.width; x += 9) {
      for (let y = t.y + 2; y < t.y + t.height; y += 5) {
        if (layout.buttons.some((b) => inside(b, x, y, 1.5))) continue;
        expect(
          rects.some((r) => inside(r, x, y)),
          `point ${x},${y} should drag`,
        ).toBe(true);
      }
    }
    expect(
      rects.some((r) => inside(r, layout.title.x + layout.title.width / 2, layout.title.y + layout.title.height / 2)),
    ).toBe(true);
    for (const r of rects) expect(inside(t, r.x, r.y, 1) && inside(t, r.x + r.width, r.y + r.height, 1)).toBe(true);
    return rects;
  };
  await expect.poll(async () => (await lastRects()).length).toBeGreaterThan(0);
  const first = await verify();

  // Zoom scales the toolbar, and the regions follow (in points, zoom applied).
  await page.keyboard.press("Meta+Equal");
  await page.keyboard.press("Meta+Equal");
  await expect.poll(async () => JSON.stringify(await lastRects())).not.toBe(JSON.stringify(first));
  await expect
    .poll(async () => Math.max(...(await lastRects()).map((r) => r.y + r.height)))
    .toBeGreaterThan(Math.max(...first.map((r) => r.y + r.height)));
  await verify();

  // A narrower panel moves the right group, and the regions follow.
  await page.keyboard.press("Meta+0");
  const beforeResize = JSON.stringify(await lastRects());
  await page.setViewportSize({ width: 520, height: 720 });
  await expect.poll(async () => JSON.stringify(await lastRects())).not.toBe(beforeResize);
  await verify();

  // Hover chrome changes resend nothing new: the buttons are excluded whether shown or not.
  await page.mouse.move(260, 700);
  await page.mouse.move(260, 30);
  await settle(page);
  await verify();
});

test("the top bar shows at rest, centred in 46 points, and Close hides the panel", async ({ page }) => {
  await openHarness(page, ["Text"]);
  await page.mouse.move(320, 700);
  await expect(page.getByTestId("close")).toHaveCSS("opacity", "1");
  await expect(page.locator(".toolbar-actions")).toHaveCSS("opacity", "1");
  // Board 04: the buttons sit on the bar's centre line, the last one 12 points from the right edge.
  const geometry = await page.evaluate(() => {
    const bar = document.querySelector(".toolbar")!.getBoundingClientRect();
    const last = document.querySelector("[data-testid=new-note]")!.getBoundingClientRect();
    return { height: bar.height, centre: last.top + last.height / 2 - bar.top, right: bar.right - last.right };
  });
  expect(geometry).toEqual({ height: 46, centre: 23, right: 12 });
  await page.getByTestId("close").click();
  await expect.poll(async () => (await calls(page, "window.hide")).length).toBe(1);
});

test("the corner: a words or characters count, only the selection while selecting, Aa, and the format island", async ({
  page,
}) => {
  await openHarness(page, ["Hello world"]);
  await page.keyboard.press("Meta+ArrowDown");
  const counter = page.getByTestId("counter");
  const value = counter.locator(".corner-count-value");
  // Words by default; the icon says which, and a click switches and remembers.
  await expect(value).toHaveText("2");
  await expect(counter).toHaveAccessibleName("2 words");
  await counter.click();
  await expect(value).toHaveText("11");
  await expect(counter).toHaveAccessibleName("11 characters");
  await expect
    .poll(async () => (await calls(page, "settings.set")).at(-1)?.params)
    .toEqual({ countMode: "characters" });
  // With a selection the corner shows only the selected count, brighter.
  await page.keyboard.press("Shift+Alt+ArrowLeft");
  await expect(value).toHaveText("5");
  await expect(counter).toHaveAccessibleName("5 characters selected");
  await expect(counter).toHaveClass(/is-selection/);
  await page.keyboard.press("ArrowRight");
  await expect(value).toHaveText("11");
  // Board 05: the corner sits 12 points from the right and bottom edges, its chips 24 points tall, 4 apart.
  const place = await page.getByTestId("corner").evaluate((el) => {
    const app = el.closest(".app")!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pills = [...el.children].map((c) => {
      const box = c.getBoundingClientRect();
      const pill = parseFloat(getComputedStyle(c, "::before").height);
      return { box, pill, bottom: box.bottom - (box.height - pill) / 2 };
    });
    const [count, aa] = pills;
    return {
      right: app.right - r.right,
      bottom: app.bottom - aa!.bottom,
      chips: [count!.pill, aa!.pill],
      gap: aa!.box.left - count!.box.right,
    };
  });
  expect(place).toEqual({ right: 12, bottom: 12, chips: [24, 24], gap: 4 });

  // Aa pins the format island and shows it is pinned; a second click unpins it.
  const aa = page.getByTestId("pin-format");
  await aa.click();
  await expect(page.getByTestId("format-bar")).toBeVisible();
  await expect(aa).toHaveAttribute("aria-pressed", "true");
  await aa.click();
  await expect(aa).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("format-bar")).not.toHaveClass(/is-pinned/);

  // Unpinned, the island fades in while text is selected or the pointer is over the bottom row.
  const island = page.getByTestId("format-bar");
  const app = (await page.getByTestId("app").boundingBox())!;
  await page.mouse.move(app.x + app.width / 2, app.y + app.height / 3);
  await expect(island).toBeHidden();
  await page.keyboard.press("Shift+Alt+ArrowLeft");
  await expect(island).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(island).toBeHidden();
  await page.mouse.move(app.x + app.width / 2, app.y + app.height - 20);
  await expect(island).toBeVisible();
  // Board 05: 28 tall with 24 point button faces, centred on the panel, 10 points up.
  const geometry = await island.evaluate((el) => {
    const a = el.closest(".app")!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return {
      height: r.height,
      button: parseFloat(getComputedStyle(el.querySelector("button")!, "::before").height),
      centre: Math.round(r.left + r.width / 2 - (a.left + a.width / 2)),
      bottom: a.bottom - r.bottom,
    };
  });
  expect(geometry).toEqual({ height: 28, button: 24, centre: 0, bottom: 10 });
  await page.mouse.move(app.x + app.width / 2, app.y + app.height / 3);
  await expect(island).toBeHidden();

  await page.keyboard.press("Alt+Meta+Comma");
  const bar = page.getByTestId("format-bar");
  await expect(bar).toBeVisible();
  await expect(counter).toBeVisible();
  await page.keyboard.press("Meta+a");
  await bar.getByRole("button", { name: "Code (⌘E)" }).click();
  await expect(editor(page).locator("code")).toHaveText("Hello world");
  await expect(bar.getByRole("button", { name: "Code (⌘E)" })).toHaveAttribute("aria-pressed", "true");
  await bar.getByRole("button", { name: "List" }).click();
  await page.getByRole("menuitemcheckbox", { name: /Checklist/ }).click();
  await expect(bar.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  // ⌘K has the same action, named for what it does now.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-panel")).toBeVisible();
  await page.keyboard.type("Unpin Format Island");
  await expect(page.locator(".panel-row.is-selected")).toContainText("Unpin Format Island");
  await page.keyboard.press("Enter");
  // Unpinned; it stays shown only because text is still selected.
  await expect(bar).not.toHaveClass(/is-pinned/);
});

test("slash menu and link popover", async ({ page }) => {
  await openHarness(page);
  await page.keyboard.type("/");
  const menu = page.getByTestId("slash-menu");
  await expect(menu.getByRole("option")).toHaveText([
    "TText",
    "H1Title#",
    "H2Heading##",
    "H3Subheading###",
    "•Bulleted list-",
    "1.Numbered list1.",
    "Checklist[ ]",
    "”Quote>",
    "{}Code block```",
    "—Divider---",
  ]);
  await expect(menu.locator(".menu-section")).toHaveText(["Text", "Lists", "Blocks"]);
  await page.keyboard.type("todo");
  await expect(menu.locator(".menu-section")).toHaveText(["Best match"]);
  await expect(menu.getByRole("option").first()).toContainText("Checklist");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(editor(page).locator("[data-list-kind=task]")).toHaveCount(1);
  await page.keyboard.type("see raycast");
  await page.keyboard.press("Meta+l");
  const popover = page.getByTestId("link-popover");
  await expect(popover).toHaveAttribute("data-mode", "edit");
  await page.keyboard.type("not a url");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notices")).toContainText("Invalid link");
  await popover.getByRole("textbox").fill("raycast.com");
  await page.keyboard.press("Enter");
  await expect(editor(page).locator("a")).toHaveAttribute("href", "https://raycast.com");
  await editor(page)
    .locator("a")
    .click({ modifiers: ["Meta"] });
  await expect
    .poll(async () => (await calls(page, "app.openURL")).at(-1)?.params)
    .toEqual({ url: "https://raycast.com" });
  await expect(popover).toHaveCount(0);
  await editor(page).locator("a").click();
  await expect(popover).toHaveAttribute("data-mode", "view");
  await popover.getByRole("button", { name: "Open Link" }).click();
  await expect.poll(async () => (await calls(page, "app.openURL")).length).toBe(2);
  // Typing on closes the popover, which holds positions the edit has moved.
  await editor(page).locator("a").click();
  await expect(popover).toHaveAttribute("data-mode", "view");
  await page.keyboard.press("Meta+ArrowRight");
  await page.keyboard.type("!");
  await expect(popover).toHaveCount(0);
  await page.keyboard.press("Backspace");
  await editor(page).locator("a").click();
  await expect(popover).toHaveAttribute("data-mode", "view");
  await popover.getByRole("button", { name: "Unlink" }).click();
  await expect(editor(page).locator("a")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Meta+l");
  await expect(page.getByTestId("notices")).toContainText("Select text to add a link");
});

test("Fill Left, Fill Right, Fill Screen, and Centre place the window from ⌃⌥ arrows and the action panel", async ({
  page,
}) => {
  // A display wide enough that each half is above the 405 pt minimum.
  await page.setViewportSize({ width: 1280, height: 720 });
  await openHarness(page, ["# Placed\n\nSome text"]);
  const placements = async () => (await calls(page, "window.place")).map((call) => call.params.placement);
  const store = () =>
    page.evaluate(() => {
      const mock = (
        window as unknown as {
          __overnoteMock: { store: { placeCalls: string[]; settings: import("@overnote/core").Settings } };
        }
      ).__overnoteMock;
      return { placeCalls: mock.store.placeCalls, settings: mock.store.settings };
    });
  const panelBox = () =>
    page.evaluate(() => {
      const box = document.getElementById("root")!.getBoundingClientRect();
      return { width: Math.round(box.width), height: Math.round(box.height) };
    });
  const panelFrame = () =>
    page.evaluate(() => {
      const box = document.getElementById("root")!.getBoundingClientRect();
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    });
  // Centre only means something once the panel is smaller than the page. 640 by 400 sits
  // inside 1280 by 720: left 320, top 160, stored top edge 560.
  const shrinkForCentre = () =>
    page.evaluate(() => {
      (
        window as unknown as { __overnoteMock: { setPanelSize: (width: number, height: number) => void } }
      ).__overnoteMock.setPanelSize(640, 400);
    });
  const centred = { x: 320, y: 160, width: 640, height: 400 };
  const viewport = page.viewportSize()!;
  const leftWidth = Math.ceil(viewport.width / 2);

  const expected: string[] = [];
  for (const [keys, placement] of [
    ["Control+Alt+ArrowLeft", "left"],
    ["Control+Alt+ArrowRight", "right"],
    ["Control+Alt+ArrowUp", "fill"],
    ["Control+Alt+ArrowDown", "center"],
  ] as const) {
    if (placement === "center") await shrinkForCentre();
    await page.keyboard.press(keys);
    expected.push(placement);
    await expect.poll(placements).toEqual(expected);
    await expect.poll(async () => (await store()).placeCalls).toEqual(expected);
    if (placement === "left") {
      // The harness panel takes the placed frame, and the store keeps the helper's panelFrame shape.
      await expect.poll(panelBox).toEqual({ width: leftWidth, height: viewport.height });
      const { settings } = await store();
      expect(settings.windowAutoSize).toBe(false);
      expect(settings.panelFrame).toEqual({
        x: 0,
        y: viewport.height,
        width: leftWidth,
        height: viewport.height,
        displays: {
          [`mock@${viewport.width}x${viewport.height}`]: {
            x: 0,
            y: viewport.height,
            width: leftWidth,
            height: viewport.height,
            placement: "left",
          },
        },
      });
    }
    if (placement === "right")
      await expect.poll(panelBox).toEqual({ width: viewport.width - leftWidth, height: viewport.height });
    if (placement === "fill") await expect.poll(panelBox).toEqual({ width: viewport.width, height: viewport.height });
    if (placement === "center") {
      await expect.poll(panelFrame).toEqual(centred);
      const { settings } = await store();
      expect(settings.panelFrame?.displays?.[`mock@${viewport.width}x${viewport.height}`]).toMatchObject({
        x: centred.x,
        y: viewport.height - centred.y,
        width: centred.width,
        height: centred.height,
        placement: "center",
      });
    }
  }

  // All actions lists all four under Window; running one closes Search.
  for (const [id, title, placement] of [
    ["fillLeft", "Fill Left", "left"],
    ["fillRight", "Fill Right", "right"],
    ["fillScreen", "Fill Screen", "fill"],
    ["centre", "Centre", "center"],
  ] as const) {
    if (placement === "center") await shrinkForCentre();
    await page.keyboard.press("Meta+k");
    await settle(page);
    await page.getByTestId("submenu-window").hover();
    const action = page.getByTestId(`action-${id}`);
    await expect(action).toContainText(title);
    await action.click();
    expected.push(placement);
    await expect.poll(placements).toEqual(expected);
    await expect.poll(async () => (await store()).placeCalls).toEqual(expected);
    await expect(page.getByTestId("command-panel")).toHaveCount(0);
    if (placement === "center") await expect.poll(panelFrame).toEqual(centred);
  }

  // A shortcut works while the action panel is open, and closes it.
  await page.keyboard.press("Meta+k");
  await expect(page.getByTestId("command-panel")).toBeVisible();
  await page.keyboard.press("Control+Alt+ArrowLeft");
  expected.push("left");
  await expect.poll(placements).toEqual(expected);
  await expect(page.getByTestId("command-panel")).toHaveCount(0);

  // A failure shows one error notice.
  await page.evaluate(() => {
    (window as unknown as { __overnoteMock: { failNext: Record<string, number> } }).__overnoteMock.failNext[
      "window.place"
    ] = 500;
  });
  await page.keyboard.press("Control+Alt+ArrowUp");
  await expect(page.getByRole("alert").getByText("Could not place the window. Try again.")).toHaveCount(1);
});
