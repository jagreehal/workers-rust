// AWS Lambda, behind a Function URL or an API Gateway HTTP API (payload format 2.0).
import { pipeline } from "node:stream/promises";
import { handle, isPanic } from "./app.mjs";

// Lambda's own listener ends the process, which would lose the 500 that `handle` returns after a panic.
const listeners = process.listeners("uncaughtException");
process.removeAllListeners("uncaughtException");
process.on("uncaughtException", (error, origin) => {
  if (isPanic(error)) return;
  if (!listeners.length) throw error;
  for (const listener of listeners) listener(error, origin);
});

function toRequest({ requestContext, rawPath, rawQueryString, headers, cookies, body, isBase64Encoded }) {
  const { method } = requestContext.http;
  const all = new Headers(headers);
  if (cookies) all.set("cookie", cookies.join("; "));
  const url = new URL(`https://${requestContext.domainName}${rawPath}`);
  url.search = rawQueryString;
  // Request does not allow a body on these methods.
  const hasBody = body && method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers: all,
    body: hasBody ? Buffer.from(body, isBase64Encoded ? "base64" : "utf8") : undefined,
  });
}

function head({ status, headers }) {
  const { "set-cookie": _, ...others } = Object.fromEntries(headers);
  return { statusCode: status, headers: others, cookies: headers.getSetCookie() };
}

export async function handler(event) {
  const response = await handle(toRequest(event), process.env);
  return {
    ...head(response),
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
    isBase64Encoded: true,
  };
}

/** For a Function URL with the invoke mode RESPONSE_STREAM. Lambda provides `awslambda`. */
export const streamHandler = globalThis.awslambda?.streamifyResponse(async (event, output) => {
  const response = await handle(toRequest(event), process.env);
  const stream = awslambda.HttpResponseStream.from(output, head(response));
  // Lambda sends the status and headers with the first write, even an empty one.
  stream.write("");
  await pipeline(response.body ?? [], stream);
});
