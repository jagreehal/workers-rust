// AWS Lambda, behind a Function URL or an API Gateway HTTP API (payload format 2.0).
import { handle } from "./app.mjs";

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

export async function handler(event) {
  const response = await handle(toRequest(event), process.env);
  const cookies = response.headers.getSetCookie();
  response.headers.delete("set-cookie");
  return {
    statusCode: response.status,
    headers: Object.fromEntries(response.headers),
    cookies,
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
    isBase64Encoded: true,
  };
}
