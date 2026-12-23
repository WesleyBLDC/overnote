#!/usr/bin/env node
// Checks the real panel and web view of the built helper without ever showing them: the panel is built and
// prewarmed hidden, so this runs on a Mac someone is working on.
//
// It covers what the browser harness and the headless helper cannot: that WebKit is set up the way the settings
// need, and that each Window setting reaches the real panel. Call only methods that never show the panel here;
// what needs it on screen belongs in scripts/e2e-window.sh.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const helper = process.env.HELPER ?? join(root, "assets/bin/OvernoteHelper");
if (!existsSync(helper)) {
  console.error("Helper not built: run scripts/build-helper.sh first");
  process.exit(1);
}

// A short path: a Unix socket's path has a limit of about 100 characters.
const folder = mkdtempSync("/tmp/overnote-panel.");
const socketPath = join(folder, "helper.sock");
const child = spawn(
  helper,
  [
    ...["--support-dir", join(folder, "support"), "--socket", socketPath, "--pid-file", join(folder, "helper.pid")],
    ...["--editor-dir", join(folder, "no-editor"), "--test-hooks"],
  ],
  { env: { ...process.env, OVERNOTE_BACKUP_DIR: join(folder, "backups") }, stdio: "ignore" },
);

/** One request on its own connection. */
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.on("connect", () => socket.write(`${JSON.stringify({ id: 1, method, params })}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      socket.end();
      const { result, error } = JSON.parse(buffer);
      if (error) reject(new Error(`${method}: ${error.message}`));
      else resolve(result);
    });
  });
}

async function until(what, check) {
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) break;
    if (await check().catch(() => false)) return;
    await sleep(50);
  }
  throw new Error(`Timed out: ${what}`);
}

async function panelAfter(settings) {
  await call("settings.set", settings);
  return panelNow();
}

async function panelNow() {
  const state = await call("test.windowState");
  return {
    floats: state.level === state.modalPanelLevel,
    allSpaces: state.canJoinAllSpaces,
    shared: state.shared,
    appearance: state.appearance,
  };
}

try {
  await until("the helper answers", async () => (await call("system.ping")).pid === child.pid);
  await until("the placeholder editor creates its first note", async () => (await call("notes.count")).count === 1);
  console.log("[panel] ok  the web view, the scheme handler, and the bridge work");

  const { textChecking } = await call("test.windowState");
  assert.deepEqual(textChecking, { spelling: true, quotes: false, dashes: false });
  console.log("[panel] ok  WebKit checks spelling and leaves quotes and dashes to the editor");

  const defaults = { floats: true, allSpaces: true, shared: true, appearance: "auto" };
  assert.deepEqual(await panelAfter({}), defaults);
  assert.deepEqual(
    await panelAfter({ floatOnTop: false, allSpaces: false, hideWhileScreenSharing: true, appearance: "dark" }),
    { floats: false, allSpaces: false, shared: false, appearance: "dark" },
  );
  assert.equal((await panelAfter({ appearance: "light" })).appearance, "light");
  await call("settings.reset");
  assert.deepEqual(await panelAfter({}), defaults);
  console.log("[panel] ok  float, Spaces, screen sharing, and appearance reach the panel, and Reset undoes them");

  // The editor sends the drawer's height more than once: first from an estimated row, then from the drawn one.
  await call("window.place", { placement: "center" });
  const { visibleFrame, frame: centred } = await call("test.windowState");
  await call("test.moveTo", { x: visibleFrame.x + 100, top: visibleFrame.y + 20 + centred.height });
  const low = (await call("test.windowState")).frame;
  for (const height of [300, 340, 0]) await call("test.asBridge", { method: "window.setDrawer", params: { height } });
  assert.deepEqual((await call("test.windowState")).frame, low);
  console.log("[panel] ok  closing the drawer puts the note back where it was");

  await call("settings.set", { appearance: "dark", floatOnTop: false });
  const backup = await call("system.backup");
  await call("settings.reset");
  await call("system.restoreBackup", { path: backup.path });
  assert.deepEqual(await panelNow(), { ...defaults, floats: false, appearance: "dark" });
  console.log("[panel] ok  a restored backup's settings reach the panel");

  assert.equal((await call("test.windowState")).visible, false, "the panel appeared on screen");
  await call("system.shutdown");
  await until("the helper exits", async () => child.exitCode !== null).catch(() => undefined);
  assert.equal(child.exitCode, 0);
} catch (error) {
  const log = join(folder, "support/helper.log");
  if (existsSync(log)) console.error(readFileSync(log, "utf8"));
  console.error(error);
  process.exitCode = 1;
} finally {
  if (child.exitCode === null) child.kill("SIGKILL");
  rmSync(folder, { recursive: true, force: true });
}
