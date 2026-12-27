import { aborted } from "./cloudflare-workers.mjs";

let loads = 0;
// The query string makes each import a new module, and so a new Wasm instance.
const load = () => import(`./index_bg.js?${loads++}`);

let app = load();
const pending = new Set();

// A Rust panic leaves the instance unusable: its requests and streams never end, and later requests need a new one.
aborted(() => {
  app = undefined;
  for (const fail of pending) fail();
  pending.clear();
});

/** Whether `error` is an uncaught exception from a Rust panic, or from a late callback into the instance it ended. */
export const isPanic = (error) =>
  error instanceof WebAssembly.RuntimeError || error?.message === "Module terminated";

// Passes the body through, so that a client sees an error if a panic cuts it off, and does not wait forever.
function endOnPanic(response) {
  if (!response.body) return response;
  const { readable, writable } = new TransformStream();
  const lost = new AbortController();
  const fail = () => lost.abort(new Error("Module terminated"));
  pending.add(fail);
  response.body
    .pipeTo(writable, { signal: lost.signal })
    .catch(() => {})
    .finally(() => pending.delete(fail));
  return new Response(readable, response);
}

const noContext = { waitUntil() {}, passThroughOnException() {} };

export function handle(request, env = {}, ctx = noContext) {
  return new Promise((resolve, reject) => {
    const fail = () => resolve(new Response("INTERNAL SERVER ERROR", { status: 500 }));
    pending.add(fail);
    app ??= load();
    app
      .then(({ fetch }) => fetch(request, env, ctx))
      .then(endOnPanic)
      .then(resolve, reject)
      .finally(() => pending.delete(fail));
  });
}
