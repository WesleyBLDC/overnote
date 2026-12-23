/**
 * The editor's browser harness on a free port, for scripts that take pictures of it. Each caller gets its own server,
 * so it never meets one another worktree or person started.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const EDITOR = fileURLToPath(new URL("../editor", import.meta.url));

/** Starts the server; `stop` closes it. */
export async function startHarness() {
  const server = await createServer({
    root: EDITOR,
    configFile: path.join(EDITOR, "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  return { url: `http://127.0.0.1:${server.httpServer.address().port}`, stop: () => server.close() };
}
