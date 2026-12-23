#!/usr/bin/env node
/**
 * The full suite, and the gate: it runs locally on macOS with Apple silicon. CI runs only the fast mode.
 *
 *   npm run verify                    every step
 *   npm run verify:fast               the steps marked `fast`: no builds, no end-to-end suites
 *   npm run verify -- helper          only the steps whose name contains "helper", plus what they need
 *   npm run verify -- --verbose       print every step's output, not only the failing ones
 *
 * Each step is defined once in STEPS with the steps it needs, and starts as soon as those have passed, so
 * independent steps run side by side. A step that passes prints one line; a step that fails prints its whole output.
 * The other running steps still finish, so one run reports every failure, but nothing new starts after a failure.
 * Every step's output is kept in the folder named at the end.
 *
 * Needs macOS with the Xcode Command Line Tools, Node 22+, and Playwright's WebKit (npx playwright install webkit).
 *
 * Environment:
 *   OVERNOTE_WINDOW_E2E=1  also run scripts/e2e-window.sh, which shows the panel on screen (off by default)
 *   OVERNOTE_HARNESS_PORT  dev server port for the Playwright step; the preview port is OVERNOTE_PREVIEW_PORT, default
 *                          one lower. When unset, each run picks a free pair, so worktrees can verify at the same time.
 */
import { spawn } from "node:child_process";
import { createWriteStream, mkdtempSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOGS = mkdtempSync(path.join(os.tmpdir(), "overnote-verify-"));
const VERSION = readFileSync(path.join(ROOT, "helper/VERSION"), "utf8").trim();
const BUILDS = ["Build: editor", "Build: helper"];

/** `fast` steps make up `npm run verify:fast`, so the fast mode is a subset of the gate by construction. */
const STEPS = [
  { name: "Check: version", run: `bash scripts/check-version.sh ${VERSION}` },
  { name: "Check: schema copies", run: "node scripts/check-schema-copies.mjs", fast: true },
  { name: "Check: theme tokens", run: "node scripts/check-theme-tokens.mjs", fast: true },
  { name: "Check: React versions", run: "node scripts/check-react-versions.mjs", fast: true },
  { name: "Typecheck: extension", run: "npx tsc --noEmit", fast: true },
  { name: "Typecheck: editor", run: "npx tsc --noEmit -p editor", fast: true },
  { name: "Typecheck: core", run: "npx tsc --noEmit -p packages/core", fast: true },
  { name: "Lint: Raycast lint, extension", run: "npx ray lint" },
  { name: "Lint: ESLint, editor and core", run: "npx eslint --max-warnings 0 editor packages/core", fast: true },
  {
    name: "Lint: Stylelint, editor styles",
    run: 'npx stylelint --max-warnings 0 "editor/src/styles/**/*.css"',
    fast: true,
  },
  { name: "Lint: Prettier", run: "npx prettier --check .", fast: true },
  { name: "Build: editor", run: "npm run build:editor" },
  { name: "Build: helper", run: "bash scripts/build-helper.sh" },
  { name: "Build: app bundle", run: "bash scripts/build-app.sh --no-prepare --check", needs: BUILDS },
  { name: "Unit: extension and helper socket", run: "npm test", needs: ["Build: helper"] },
  { name: "Unit: core", run: "npm test -w packages/core", fast: true },
  { name: "Unit: editor", run: "npm test -w editor", fast: true },
  { name: "Unit: helper", run: "bash helper/test.sh", fast: true },
  { name: "End to end: editor (Playwright)", run: "npm run test:e2e -w editor", needs: ["Build: helper"] },
  { name: "End to end: helper smoke", run: "bash scripts/smoke-helper.sh", needs: ["Build: helper"] },
  { name: "End to end: hidden panel smoke", run: "node scripts/smoke-panel.mjs", needs: ["Build: helper"] },
  { name: "End to end: install, update, backups, and restore", run: "bash scripts/e2e-update.sh", needs: BUILDS },
  {
    name: "End to end: panel window",
    run: "bash scripts/e2e-window.sh",
    needs: BUILDS,
    skip: process.env.OVERNOTE_WINDOW_E2E !== "1" && "shows the panel; set OVERNOTE_WINDOW_E2E=1 to run it",
  },
  {
    name: "Build: Raycast extension (ray build -e dist)",
    run: `npx ray build -e dist -o "${path.join(LOGS, "raybuild")}"`,
    // It rewrites raycast-env.d.ts, which the extension's typecheck and lint read.
    needs: [...BUILDS, "Typecheck: extension", "Lint: Raycast lint, extension"],
  },
];

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--fast" && arg !== "--verbose");
if (unknown.length) fail(`unknown option ${unknown.join(" ")} (expected --fast, --verbose, or step names)`);
const VERBOSE = flag("verbose") || process.env.GITHUB_ACTIONS === "true";
const words = args.filter((arg) => !arg.startsWith("--")).map((arg) => arg.toLowerCase());

function fail(message) {
  console.error(`[verify] ${message}`);
  process.exit(2);
}

/** The steps this run covers, in the gate's order: by mode, or by name together with everything they need. */
function selectSteps() {
  const byName = new Map(STEPS.map((step) => [step.name, step]));
  const chosen = new Set();
  const add = (step) => {
    if (chosen.has(step)) return;
    chosen.add(step);
    for (const need of step.needs ?? []) add(byName.get(need) ?? fail(`"${step.name}" needs "${need}", no such step`));
  };
  for (const step of STEPS) {
    if (flag("fast") && !step.fast) continue;
    if (words.length && !words.some((word) => step.name.toLowerCase().includes(word))) continue;
    add(step);
  }
  if (!chosen.size) fail(`no step matches ${words.join(" ")}; the steps are:\n  ${[...byName.keys()].join("\n  ")}`);
  return STEPS.filter((step) => chosen.has(step));
}

/** A port nobody listens on. Playwright starts its servers with --strictPort, so a port taken since fails loudly. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const running = new Set();

/** Runs a command to its end with its output in a log file; resolves with its exit code. */
function run(command, log) {
  return new Promise((resolve) => {
    // Its own process group, so an interrupted run also stops the servers and helpers the step started.
    const child = spawn("bash", ["-c", command], { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const file = createWriteStream(log);
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    running.add(child);
    child.on("error", (error) => file.write(`${error}\n`));
    child.on("close", (code) => {
      running.delete(child);
      file.end(() => resolve(code ?? 1));
    });
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of running) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // It has just exited.
      }
    }
    process.exit(130);
  });
}

const clock = (since) => `${String(Math.round((Date.now() - since) / 1000)).padStart(3)}s`;

function print(step, passed, log) {
  if (passed && !VERBOSE) return;
  const group = process.env.GITHUB_ACTIONS === "true";
  const output = readFileSync(log, "utf8").trimEnd();
  console.log(`${group ? "::group::" : "\n[verify] ==> "}${step.name}\n${output}${group ? "\n::endgroup::" : "\n"}`);
}

async function main() {
  const steps = selectSteps();
  const started = Date.now();
  if (!process.env.OVERNOTE_HARNESS_PORT) {
    process.env.OVERNOTE_HARNESS_PORT = String(await freePort());
    process.env.OVERNOTE_PREVIEW_PORT = String(await freePort());
  }
  // Both the helper build and its tests compile the generated version constant; writing it once first keeps the two
  // from racing for it.
  const generated = path.join(LOGS, "generate-helper-version.log");
  if ((await run("bash scripts/generate-helper-version.sh", generated)) !== 0) {
    fail(`scripts/generate-helper-version.sh failed:\n${readFileSync(generated, "utf8")}`);
  }

  const lanes = Math.max(3, Math.floor(os.availableParallelism() / 2));
  const waiting = new Set(steps);
  const settled = new Set();
  const failed = [];
  const active = new Set();

  const start = (step) => {
    waiting.delete(step);
    const since = Date.now();
    const log = path.join(LOGS, `${step.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.log`);
    const job = run(step.run, log).then((code) => {
      active.delete(job);
      settled.add(step.name);
      if (code !== 0) failed.push(step.name);
      console.log(`[verify] ${code === 0 ? "ok    " : "FAILED"} ${clock(since)}  ${step.name}`);
      print(step, code === 0, log);
    });
    active.add(job);
  };

  for (;;) {
    for (const step of waiting) {
      if (step.skip) {
        waiting.delete(step);
        console.log(`[verify] skip         ${step.name} (${step.skip})`);
      } else if (!failed.length && active.size < lanes && (step.needs ?? []).every((need) => settled.has(need))) {
        start(step);
      }
    }
    if (!active.size) break;
    await Promise.race(active);
  }

  console.log(`\n[verify] logs: ${LOGS}`);
  if (failed.length) {
    const left = waiting.size ? `, ${waiting.size} not started` : "";
    console.error(`[verify] FAILED in ${clock(started).trim()}: ${failed.join(", ")}${left}`);
    process.exit(1);
  }
  console.log(`[verify] all steps passed in ${clock(started).trim()}`);
}

await main();
