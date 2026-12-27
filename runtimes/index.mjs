// Neon Functions, which needs this file name.
import { handle, isPanic } from "./app.mjs";

process.on("uncaughtException", (error) => {
  if (!isPanic(error)) throw error;
});

export default { fetch: (request) => handle(request, process.env) };
