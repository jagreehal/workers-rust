// Runs the same requests against the test app on every runtime, or only against BASE_URL if it is set.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const live = process.env.BASE_URL;
const runtimes = live ? { [live]: undefined } : {
  workerd: (port) => ["npx", "wrangler", "dev", "--port", port],
  deno: () => ["deno", "run", "--allow-net", "--allow-read", "--allow-env", "dist/deno.mjs"],
  node: () => ["node", "dist/node.mjs"],
  bun: () => ["bun", "dist/index.mjs"],
  lambda: (port) => ["node", "lambda-server.mjs", "handler", port],
  "lambda streaming": (port) => ["node", "lambda-server.mjs", "streamHandler", port],
};

Object.entries(runtimes).forEach(([name, command], index) => {
  describe(name, () => {
    const port = String(8850 + index);
    const base = live ?? `http://localhost:${port}`;
    const send = (path, init) =>
      fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(10_000), ...init });
    const text = async (path, init) => (await send(path, init)).text();
    let server;
    let output = "";

    before(async () => {
      if (live) return;
      const [program, ...args] = command(port);
      // Detached, so that the processes wrangler starts can be stopped with it.
      server = spawn(program, args, { detached: true, env: { ...process.env, PORT: port, GREETING: "Hello" } });
      server.on("error", (error) => (output += error));
      for (const stream of [server.stdout, server.stderr]) stream.on("data", (data) => (output += data));
      for (let tries = 0; tries < 120; tries++) {
        if (await send("/no-content").catch(() => {})) return;
        await sleep(250);
      }
      throw new Error(`${name} did not start: ${output}`);
    });
    after(() => server?.pid && process.kill(-server.pid));

    test("passes on the method", async () => {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        assert.equal(await text("/method", { method }), method);
      }
      const head = await send("/method", { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    });

    test("decodes paths once, and leaves the query string as it was sent", async () => {
      for (const value of ["a b", "café", "a/b", "100%", "a?b", "%20"]) {
        assert.equal(await text(`/path/${encodeURIComponent(value)}`), value);
      }
      assert.equal(await text("/query?a=1&a=2&b=%20+&c="), "a=1&a=2&b=%20+&c=");
    });

    test("reads an environment variable", async () => {
      assert.equal(await text("/hello?name=Ferris"), "Hello, Ferris!");
    });

    test("keeps every cookie", async () => {
      const response = await send("/cookies", { headers: { cookie: "x=1; y=2" } });
      assert.deepEqual(response.headers.getSetCookie(), ["a=1; Path=/", "b=2; Path=/"]);
      assert.equal(await response.text(), "x=1; y=2");
    });

    test("passes on redirects, empty responses and errors", async () => {
      const redirect = await send("/redirect");
      assert.equal(redirect.status, 303);
      assert.equal(redirect.headers.get("location"), "/hello");
      assert.equal((await send("/no-content")).status, 204);
      assert.equal((await send("/missing")).status, 404);
      assert.equal((await send("/echo")).status, 405);
      assert.equal((await send("/hello")).status, 400);
    });

    test("keeps the bodies of simultaneous requests apart", async () => {
      await Promise.all(
        Array.from({ length: 50 }, async (_, i) => {
          const body = new Uint8Array(20_000).fill(i).map((byte, at) => byte ^ at);
          const response = await send("/echo", { method: "POST", body });
          assert.deepEqual(new Uint8Array(await response.arrayBuffer()), body);
        }),
      );
    });

    // This handler sends whole responses.
    test("streams the response", { skip: name === "lambda" }, async () => {
      // The network may split or join parts, so only the text and its timing count.
      const decoder = new TextDecoder();
      let received = "";
      let firstAt;
      for await (const chunk of (await send("/stream")).body) {
        received += decoder.decode(chunk, { stream: true });
        if (received.startsWith("first")) firstAt ??= performance.now();
      }
      assert.equal(received, "firstsecond");
      // The app waits 1000 ms between the two.
      assert.ok(performance.now() - firstAt > 250, "both parts came together");
    });

    test("recovers from panics", async () => {
      for (let round = 0; round < 3; round++) {
        const reader = (await send("/stream")).body.getReader();
        await reader.read();
        const slow = [send("/slow"), send("/slow")];
        await sleep(100);
        assert.equal((await send("/panic")).status, 500);
        // Requests in progress may be lost with the instance, but must be answered.
        for (const response of await Promise.all(slow)) assert.ok([200, 500].includes(response.status));
        // A stream may be cut off, but must end.
        const end = async () => {
          while (!(await reader.read()).done);
        };
        const rest = await Promise.race([end().catch(() => "cut off"), sleep(3000, "hangs")]);
        assert.notEqual(rest, "hangs");
        assert.equal(await text("/hello?name=Ferris"), "Hello, Ferris!");
      }
      // Lets the timers of the lost instances fire.
      await sleep(600);
      assert.equal(await text("/hello?name=Ferris"), "Hello, Ferris!");
    });
  });
});

test("does not hide errors that are not panics", { skip: Boolean(live) }, () => {
  const script = 'await (await import("./ordinary-error.mjs")).handler()';
  const { status, stderr } = spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.notEqual(status, 0);
  assert.match(stderr, /Error: an ordinary bug/);
});
