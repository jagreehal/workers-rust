// Starts the app in the current folder on every runtime, or uses only BASE_URL if it is set.
import { spawn } from "node:child_process";
import { after, before, describe } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const live = process.env.BASE_URL;
const lambda = fileURLToPath(new URL("lambda-server.mjs", import.meta.url));
const runtimes = live ? { [live]: undefined } : {
  workerd: (port) => ["npx", "wrangler", "dev", "--port", port],
  deno: () => ["deno", "run", "--allow-net", "--allow-read", "--allow-env", "dist/deno.mjs"],
  node: () => ["node", "dist/node.mjs"],
  bun: () => ["bun", "dist/index.mjs"],
  lambda: (port) => ["node", lambda, "handler", port],
  "lambda streaming": (port) => ["node", lambda, "streamHandler", port],
};

async function start(name, command, port, base) {
  const [program, ...args] = command(port);
  let output = "";
  // Detached, so that the processes wrangler starts can be stopped with it.
  const server = spawn(program, args, { detached: true, env: { ...process.env, PORT: port, GREETING: "Hello" } });
  server.on("error", (error) => (output += error));
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (data) => (output += data));
  const stop = () => server.pid && process.kill(-server.pid);
  for (let tries = 0; tries < 120; tries++) {
    if (await fetch(base, { signal: AbortSignal.timeout(10_000) }).catch(() => {})) return stop;
    await sleep(250);
  }
  stop();
  throw new Error(`${name} did not start: ${output}`);
}

/** Calls `define(name, base)` to add the tests for each runtime. */
export function onEveryRuntime(define) {
  Object.entries(runtimes).forEach(([name, command], index) => {
    describe(name, () => {
      const port = String(8850 + index);
      const base = live ?? `http://localhost:${port}`;
      let stop;
      before(async () => {
        if (!live) stop = await start(name, command, port, base);
      });
      after(() => stop?.());

      define(name, base);
    });
  });
}
