// Runs against dist/ in Node, or against a running server when BASE_URL is set.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const base = process.env.BASE_URL;
process.env.GREETING = "Hello";
const app = base ? undefined : (await import("./dist/index.mjs")).default;

function send(path, init) {
  const request = new Request(new URL(path, base ?? "http://localhost"), init);
  return app ? app.fetch(request) : fetch(request);
}

test("reads the query string and an environment variable", async () => {
  const response = await send("/hello?name=Ferris%20%26%20co");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await response.text(), "Hello, Ferris & co!");
});

test("echoes a binary body larger than one chunk", async () => {
  const body = Uint8Array.from({ length: 300_000 }, (_, i) => i % 251);
  const response = await send("/echo", { method: "POST", body });
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), body);
});

test("leaves routing errors to axum", async () => {
  assert.equal((await send("/missing")).status, 404);
  assert.equal((await send("/echo")).status, 405);
});

test("answers AWS Lambda events", { skip: Boolean(base) }, async () => {
  const { handler } = await import("./dist/lambda.mjs");
  const invoke = async (method, rawPath, event) => {
    const requestContext = { domainName: "example.com", http: { method } };
    const result = await handler({ requestContext, rawPath, rawQueryString: "", headers: {}, ...event });
    return { ...result, body: Buffer.from(result.body, "base64") };
  };
  const hello = await invoke("GET", "/hello", { rawQueryString: "name=Ferris%20%26%20co" });
  assert.equal(hello.statusCode, 200);
  assert.equal(hello.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(hello.body.toString(), "Hello, Ferris & co!");

  const bytes = Buffer.from([0, 255, 128]);
  const echo = await invoke("POST", "/echo", { body: bytes.toString("base64"), isBase64Encoded: true });
  assert.deepEqual(echo.body, bytes);
  assert.equal((await invoke("POST", "/echo", { body: "é" })).body.toString(), "é");
});

test("serves requests after the Wasm instance is lost", { skip: Boolean(base) }, async () => {
  const { abortIsolate } = await import("./dist/cloudflare-workers.mjs");
  // isPanic matches this message from the generated code.
  assert.match(await readFile("dist/index_bg.js", "utf8"), /new Error\('Module terminated'\)/);
  const lost = send("/hello");
  abortIsolate("test");
  assert.equal((await lost).status, 500);
  assert.equal(await (await send("/hello")).text(), "Hello!");
});
