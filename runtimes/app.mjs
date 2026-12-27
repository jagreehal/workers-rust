import { aborted } from "./cloudflare-workers.mjs";

let loads = 0;
// The query string makes each import a new module, and so a new Wasm instance.
const load = () => import(`./index_bg.js?${loads++}`);

let app = load();
const pending = new Set();

// A Rust panic leaves the instance unusable: its requests never settle, and later ones need a new instance.
aborted(() => {
  app = undefined;
  for (const fail of pending) fail();
});

/** Whether `error` is an uncaught exception from a Rust panic, or from a late callback into the instance it ended. */
export const isPanic = (error) =>
  error instanceof WebAssembly.RuntimeError || error?.message === "Module terminated";

const noContext = { waitUntil() {}, passThroughOnException() {} };

export function handle(request, env = {}, ctx = noContext) {
  return new Promise((resolve, reject) => {
    const fail = () => resolve(new Response("INTERNAL SERVER ERROR", { status: 500 }));
    pending.add(fail);
    app ??= load();
    app
      .then(({ fetch }) => fetch(request, env, ctx))
      .then(resolve, reject)
      .finally(() => pending.delete(fail));
  });
}
