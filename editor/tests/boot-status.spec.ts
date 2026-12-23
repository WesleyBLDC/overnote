/** The slow boot status: shown only when the app stays unready for 300 ms. */
import { expect, test, type Page } from "@playwright/test";

/** Sets the mock's latency or hang list the moment the harness installs it, before the app asks. */
async function configureMock(page: Page, config: { latency?: number; hang?: string[] }): Promise<void> {
  await page.addInitScript((cfg) => {
    let value: unknown;
    Object.defineProperty(window, "__overnoteMock", {
      configurable: true,
      get: () => value,
      set: (next: { latency: number; hang: Set<string> }) => {
        if (cfg.latency !== undefined) next.latency = cfg.latency;
        for (const method of cfg.hang ?? []) next.hang.add(method);
        value = next;
      },
    });
  }, config);
}

test("a boot slower than 300 ms shows the status until ready, then removes it", async ({ page }) => {
  await configureMock(page, { latency: 700 });
  await page.goto("/?seed=empty");
  const status = page.getByTestId("boot-status");
  await expect(status).toHaveText("Loading your notes");
  await expect(status).toHaveAttribute("role", "status");
  // The status shows during the slow boot, not after it: the app is still not ready.
  await expect(page.getByTestId("app")).toHaveAttribute("data-ready", "false");
  await expect(page.getByTestId("app")).toHaveAttribute("data-ready", "true");
  await expect(status).toHaveCount(0);
});
