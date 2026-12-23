/** The command panel as one surface: loading and error states, roving focus, sections, and action icons. */
import { expect, test, type Page } from "@playwright/test";
import { openHarness, settle } from "./harness";

const NOTES = ["# Alpha\n\nFirst", "# Beta\n\nSecond"];

type Control = { latency: number; hang: Set<string>; failNext: Record<string, number> };

/** Changes the mock's misbehaviour for the calls that follow. */
function mock(page: Page, change: { latency?: number; hang?: string; fail?: string }) {
  return page.evaluate((c) => {
    const control = (window as unknown as { __overnoteMock: Control }).__overnoteMock;
    if (c.latency !== undefined) control.latency = c.latency;
    if (c.hang) control.hang.add(c.hang);
    if (c.fail) control.failNext[c.fail] = 500;
  }, change);
}

/** Opens the harness with the mock faults set from the URL, as a person would by hand. */
async function openWithFaults(page: Page, faults: string) {
  await page.goto(`/?seed=${encodeURIComponent(JSON.stringify(NOTES))}&${faults}`);
  await expect(page.getByTestId("app")).toHaveAttribute("data-ready", "true");
  await page.locator(".note-editor").focus();
}

/** Within the panel: how many elements Tab can reach, and how many of those are buttons inside rows. */
const tabbable = (page: Page, scope = "[data-testid=command-panel]") =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!;
    const reachable = [...root.querySelectorAll<HTMLElement>("[tabindex], button, input")].filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
    );
    const options = reachable.filter((el) => el.getAttribute("role") === "option" || el.matches(".menu-item"));
    return {
      options: options.length,
      selectedIsTabbable: options.every((el) => el.getAttribute("aria-selected") !== "false"),
      rowButtons: reachable.filter((el) => el.closest("[role=option]") && el.getAttribute("role") !== "option").length,
    };
  }, scope);

const ring = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return { testId: el.dataset.testid ?? el.className, shadow: getComputedStyle(el).boxShadow };
  });

test("a failed browse says so, and Enter or Try Again retries", async ({ page }) => {
  await openWithFaults(page, "mockFail=notes.browse");
  await page.keyboard.press("Meta+p");
  const error = page.getByTestId("panel-error");
  await expect(error).toContainText("Could Not Load Notes");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(page.getByTestId("panel-empty")).toHaveCount(0);
  await expect(page.locator(".panel-search")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  await expect(error).toHaveCount(0);

  // The button retries too.
  await page.keyboard.press("Escape");
  await mock(page, { fail: "notes.browse" });
  await page.keyboard.press("Meta+p");
  await expect(error).toContainText("Could Not Load Notes");
  await error.getByRole("button", { name: "Try Again" }).click();
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  await expect(error).toHaveCount(0);
});

test("Search reads Pinned then Recent with aligned titles, the Current label, and a preview of the highlighted note", async ({
  page,
}) => {
  await openHarness(page, NOTES);
  await page.keyboard.press("Meta+Shift+p");
  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  // Measure after the entrance animation: mid animation the bounding boxes are scaled.
  await settle(page);
  const surface = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>("[data-testid=command-panel]")!;
    const app = document.querySelector<HTMLElement>("[data-testid=app]")!;
    const rows = [...panel.querySelectorAll<HTMLElement>("[data-testid=browse-row]")];
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      sections: [...panel.querySelectorAll(".menu-section")].map((el) => el.textContent?.trim()),
      titleLefts: rows.map((row) => row.querySelector(".panel-row-title")!.getBoundingClientRect().left),
      // Layout width: the entrance animation scales the bounding box. 700 points, or the panel less 12 a side.
      width: panel.offsetWidth,
      expected: Math.min((700 / 14) * rem, app.offsetWidth - 24),
    };
  });
  expect(surface.sections).toEqual(["Pinned", "Recent"]);
  expect(surface.titleLefts[0]).toBe(surface.titleLefts[1]);
  expect(Math.abs(surface.width - surface.expected)).toBeLessThan(1);
  await expect(page.getByTestId("browse-row").first()).toContainText("Current");

  // Pointing at a row selects it, and the preview follows.
  const second = page.getByTestId("browse-row").nth(1);
  await second.hover();
  await expect(second).toHaveClass(/is-selected/);
  const secondTitle = (await second.locator(".panel-row-title").textContent()) ?? "";
  await expect(page.getByTestId("search-preview").locator(".search-preview-title")).toHaveText(secondTitle);

  // With nothing pinned, every note is under Recent.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+Shift+p");
  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  await expect(page.locator(".panel .menu-section")).toHaveText(["Recent"]);
});

test("roving tabindex: one tabbable row, no tabbable row buttons, Tab reaches the selected row", async ({ page }) => {
  await openHarness(page, NOTES);
  await page.keyboard.press("Meta+p");
  await expect(page.getByTestId("browse-row")).toHaveCount(2);
  const search = page.locator(".panel-search");
  await expect(search).toBeFocused();
  expect(await tabbable(page)).toEqual({ options: 1, selectedIsTabbable: true, rowButtons: 0 });
  await page.keyboard.press("ArrowDown");
  await expect(search).toBeFocused();
  expect(await tabbable(page)).toEqual({ options: 1, selectedIsTabbable: true, rowButtons: 0 });

  await page.keyboard.press("Tab");
  const selected = page.locator("[data-testid=browse-row].is-selected");
  await expect(selected).toBeFocused();
  expect((await ring(page)).shadow).not.toBe("none");
  // The list leaves room for the whole ring: nothing of it is clipped at the sides.
  const room = await selected.evaluate((row) => {
    const list = row.closest(".panel-list")!;
    const style = getComputedStyle(list);
    const a = row.getBoundingClientRect();
    const b = list.getBoundingClientRect();
    const ring = parseFloat(getComputedStyle(row).boxShadow.split(/\)\s/).pop()!.split(" ")[3]!);
    return { left: a.left - b.left - ring, right: b.right - a.right - ring, overflow: style.overflowX };
  });
  expect(room.left).toBeGreaterThanOrEqual(-0.5);
  expect(room.right).toBeGreaterThanOrEqual(-0.5);
  // The arrows carry focus with the selection.
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("browse-row").first()).toBeFocused();
  await expect(page.getByTestId("browse-row").first()).toHaveAttribute("tabindex", "0");

  // Actions, Recently Deleted, and Settings rove the same way.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+k");
  await expect(search).toBeFocused();
  expect(await tabbable(page)).toEqual({ options: 1, selectedIsTabbable: true, rowButtons: 0 });
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("action-duplicate")).toBeFocused();
  expect((await ring(page)).shadow).not.toBe("none");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[data-testid=command-panel] [role=option].is-selected")).toBeFocused();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+x");
  await page.keyboard.press("Meta+k");
  await page.getByTestId("action-deleted").click();
  await expect(page.getByTestId("deleted-row")).toHaveCount(1);
  expect(await tabbable(page)).toEqual({ options: 1, selectedIsTabbable: true, rowButtons: 0 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Settings keeps focus in its search field, which names the picked row as its active descendant.
  await page.keyboard.press("Meta+Comma");
  const settingsSearch = page.getByTestId("settings-search");
  await expect(settingsSearch).toBeFocused();
  await expect(page.getByTestId("settings").locator("[tabindex='0']")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(settingsSearch).toHaveAttribute("aria-activedescendant", "setting-row-floatOnTop");
  await expect(page.locator("#setting-row-floatOnTop")).toHaveAttribute("aria-selected", "true");
});

test("a row under a resting mouse never takes the highlight from the keyboard", async ({ page }) => {
  await openHarness(page, NOTES);
  await page.keyboard.press("Meta+k");
  await settle(page);
  const zoom = page.getByTestId("submenu-zoom");
  await zoom.hover();
  await expect(zoom).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("command-panel")).toHaveCount(0);
  await page.keyboard.press("Meta+k");
  await settle(page);
  await expect(page.getByTestId("action-duplicate")).toHaveAttribute("aria-selected", "true");
  await zoom.hover({ position: { x: 20, y: 10 } });
  await expect(zoom).toHaveAttribute("aria-selected", "true");
});
