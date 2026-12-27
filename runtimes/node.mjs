// A plain Node.js HTTP server. AWS Lambda Web Functions run it too.
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import app from "./index.mjs";

function toRequest(request) {
  const { method, url, headers } = request;
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(`http://${headers.host ?? "localhost"}${url}`, {
    method,
    headers,
    body: hasBody ? Readable.toWeb(request) : undefined,
    duplex: "half",
  });
}

async function serve(request, reply) {
  let converted;
  try {
    converted = toRequest(request);
  } catch {
    reply.writeHead(400).end();
    return;
  }
  const response = await app.fetch(converted);
  reply.statusCode = response.status;
  reply.setHeaders(response.headers);
  if (response.body) await pipeline(Readable.fromWeb(response.body), reply);
  else reply.end();
}

// Lambda says where to listen, as host:port.
const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT ?? `:${process.env.PORT ?? 8000}`).split(":");
createServer((request, reply) => {
  // Also ends up here when the client goes away before the response is complete.
  serve(request, reply).catch(() => reply.destroy());
}).listen({ host: host || undefined, port }, () => console.log(`Listening on http://${host || "localhost"}:${port}/`));
