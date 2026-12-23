#!/usr/bin/env node
/**
 * Pictures of every editor screen, for a person or an agent to look at while changing the UI.
 *
 *   npm run shots:ui                                   every state, size, and scheme
 *   npm run shots:ui -- --state search,settings        only these states (see STATES)
 *   npm run shots:ui -- --size compact --scheme dark   one size, one scheme
 *   npm run shots:ui -- --out /some/folder             default: a new folder under the system temp folder
 *
 * It starts its own dev server on a free port and stops it at the end, so it never meets a server another
 * worktree or person started. Each size and scheme also gets a contact sheet (sheet-<size>-<scheme>.png), which is
 * the file to open first. Nothing is compared: the baselines live in editor/tests/visual.spec.ts.
 */
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { webkit } from "playwright";
import { startHarness } from "./harness-server.mjs";

/** The panel in points, with its zoom. `compact` is the everyday panel: narrow, zoomed in, where layouts break first. */
const SIZES = {
  min: { width: 440, height: 420, zoom: 1 },
  compact: { width: 536, height: 600, zoom: 1.2 },
  wide: { width: 860, height: 640, zoom: 1 },
};

const NOTE = `# Weekend project

Build a tiny **CLI** that turns a folder of \`.md\` files into a [static site](https://example.com).

1. Sketch the commands
2. Parse front matter

- [x] Sketch the commands
- [ ] Write the *render* step

> Keep it boring.

\`\`\`js
export const slug = (title) => title.toLowerCase().replace(/\\s+/g, "-");
\`\`\`
`;
const NOTES = [
  "Trip ideas\n\nLisbon in spring, the coast road to Porto, and a night train north.",
  "Meeting notes\n\nShip the beta on Friday. Ask design for the empty states.",
  "Groceries\n\n- [ ] Oat milk\n- [ ] Lemons\n- [x] Coffee beans",
  "A note with a very long title that has to be cut off somewhere sensible instead of wrapping\n\nBody.",
  "Book club\n\nNext pick: The Left Hand of Darkness. Meet on the 14th.",
  NOTE,
];

const press = (keys) => (page) => page.keyboard.press(keys);
const search = async (page) => {
  await page.keyboard.press("Meta+p");
  await page.getByTestId("browse-row").first().waitFor();
};
const settings = async (page) => {
  await page.keyboard.press("Meta+,");
  await page.getByTestId("run-backup").waitFor();
};

/** Every screen, by name: how to reach it from an open note. `empty` starts with no notes. */
const STATES = {
  note: async () => undefined,
  empty: { empty: true, open: async () => undefined },
  search,
  "search-typing": async (page) => {
    await search(page);
    await page.keyboard.type("no");
    await page.getByTestId("search-create").waitFor();
  },
  sort: async (page) => {
    await search(page);
    await page.getByTestId("search-sort").click();
  },
  actions: press("Meta+k"),
  submenu: async (page) => {
    await page.keyboard.press("Meta+k");
    await page.getByTestId("submenu-window").click();
  },
  format: press("Meta+Shift+,"),
  deleted: async (page) => {
    await page.evaluate(() => {
      const { store } = window.__overnoteMock;
      for (const note of [...store.notes.values()].slice(0, 3)) store.dispatch("notes.delete", { id: note.id });
    });
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("recently deleted");
    await page.keyboard.press("Enter");
    await page.getByTestId("deleted-row").first().waitFor();
  },
  settings,
  "settings-end": async (page) => {
    await settings(page);
    await page.getByTestId("run-deleteAll").scrollIntoViewIfNeeded();
  },
  "delete-all": async (page) => {
    await page.keyboard.press("Control+Shift+x");
    await page.locator(".dialog").waitFor();
  },
  find: async (page) => {
    await page.keyboard.press("Meta+f");
    await page.keyboard.type("the");
  },
  link: async (page) => page.locator(".note-editor a").first().click(),
  slash: async (page) => {
    await page.locator(".note-editor > p").first().click();
    await page.keyboard.press("Meta+ArrowRight");
    await page.keyboard.type(" /");
    await page.locator(".slash-menu").waitFor();
  },
  toast: press("Meta+Shift+d"),
  terminal: async (page) => {
    await page.keyboard.press("Control+`");
    await page.locator(".terminal-drawer .xterm-rows").waitFor();
  },
};

const { values: args } = parseArgs({
  options: { state: { type: "string" }, size: { type: "string" }, scheme: { type: "string" }, out: { type: "string" } },
});
/** The names asked for with a flag, or all of them; an unknown name stops the run. */
function pick(flag, all) {
  const wanted = args[flag]?.split(",").filter(Boolean) ?? all;
  const unknown = wanted.filter((name) => !all.includes(name));
  if (unknown.length) throw new Error(`Unknown --${flag} ${unknown.join(", ")}; choose from ${all.join(", ")}`);
  return wanted;
}
const states = pick("state", Object.keys(STATES));
const sizes = pick("size", Object.keys(SIZES));
const schemes = pick("scheme", ["dark", "light"]);
const out = args.out ? path.resolve(args.out) : await mkdtemp(path.join(os.tmpdir(), "overnote-ui-"));
await mkdir(out, { recursive: true });

const harness = await startHarness();
const browser = await webkit.launch();

const MARGIN = 24;

async function shoot(state, size, scheme) {
  const { width, height, zoom } = SIZES[size];
  const step = STATES[state];
  const context = await browser.newContext({
    viewport: { width: width + MARGIN * 2, height: height + MARGIN * 2 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    const query = new URLSearchParams({
      seed: step.empty ? "empty" : JSON.stringify(NOTES),
      host: "app",
      settings: JSON.stringify({ zoom, windowAutoSize: false }),
    });
    await page.goto(`${harness.url}/?${query}`);
    await page.locator('[data-testid="app"][data-ready="true"]').waitFor();
    await page.addStyleTag({ content: `html[data-harness] #root { margin: ${MARGIN}px auto 0 }` });
    await page.evaluate(
      ([w, h]) => {
        const mock = window.__overnoteMock;
        const notes = [...mock.store.notes.values()];
        // Spread the edit times, so the meta lines read like a real list.
        notes.forEach((note, i) => (note.updatedAt -= (notes.length - 1 - i) ** 2 * 5 * 60 * 60 * 1000));
        if (notes[2]) mock.store.dispatch("notes.pin", { id: notes[2].id });
        mock.setPanelSize(w, h);
      },
      [width, height],
    );
    await page.evaluate(() => document.fonts.ready);
    await page.locator(".note-editor").focus();
    await page.mouse.move(0, 0);
    await (step.open ?? step)(page);
    await page.mouse.move(0, 0);
    // The terminal drawer makes the panel taller; the picture always holds all of it.
    const root = await page.locator("#root").boundingBox();
    await page.setViewportSize({ width: width + MARGIN * 2, height: Math.ceil(root.height) + MARGIN * 2 });
    // Two frames and a beat for replies from the mock; nothing animates with reduced motion.
    await page.waitForTimeout(150);
    const file = path.join(out, `${size}-${scheme}-${state}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    return file;
  } finally {
    await context.close();
  }
}

/** One picture of every state at one size and scheme, each with its name above it. */
async function sheet(size, scheme) {
  const tile = SIZES[size].width + MARGIN * 2;
  const columns = Math.min(states.length, 4);
  const tiles = await Promise.all(
    states.map(async (state) => {
      const data = (await readFile(path.join(out, `${size}-${scheme}-${state}.png`))).toString("base64");
      return `<figure><figcaption>${state}</figcaption><img width="${tile}" src="data:image/png;base64,${data}"></figure>`;
    }),
  );
  const page = await browser.newPage({ viewport: { width: columns * (tile + 16) + 16, height: 400 } });
  await page.setContent(
    `<style>body{margin:0;padding:8px;display:flex;flex-wrap:wrap;background:${scheme === "dark" ? "#000" : "#fff"}}
     figure{margin:8px}img{display:block}figcaption{font:600 18px sans-serif;color:#888;padding:4px 0}</style>${tiles.join("")}`,
  );
  const file = path.join(out, `sheet-${size}-${scheme}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
  console.log(file);
}

const jobs = sizes.flatMap((size) =>
  schemes.flatMap((scheme) => states.map((state) => () => shoot(state, size, scheme))),
);
const failures = [];
try {
  const total = jobs.length;
  await Promise.all(
    Array.from({ length: Math.min(6, total) }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((error) => failures.push(error));
    }),
  );
  if (failures.length) throw new AggregateError(failures, `${failures.length} of ${total} shots failed`);
  for (const size of sizes) for (const scheme of schemes) await sheet(size, scheme);
} finally {
  await browser.close();
  await harness.stop();
}
