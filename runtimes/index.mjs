// Neon Functions, which needs this file name. Bun and Vercel run it too, and node.mjs and lambda.mjs use it.
import { handle, isPanic } from "./app.mjs";

process.on("uncaughtException", (error) => {
  if (!isPanic(error)) throw error;
});

export default { fetch: (request) => handle(request, process.env) };
