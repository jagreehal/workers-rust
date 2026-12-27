import { handle, isPanic } from "./app.mjs";

addEventListener("error", (event) => {
  if (isPanic(event.error)) event.preventDefault();
});

const env = new Proxy({}, { get: (_, name) => Deno.env.get(name) });

// Deno leaves `redirect` unset on incoming requests, which the `worker` crate panics on.
const complete = (request) => new Request(request, { redirect: "manual" });

Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8000) }, (request) => handle(complete(request), env));
