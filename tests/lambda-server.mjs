// Calls a handler of dist/lambda.mjs, in the current folder, the way AWS Lambda does.
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [name, port] = process.argv.slice(2);

function writeHead(reply, { statusCode, headers, cookies }) {
  reply.writeHead(statusCode, { ...headers, ...(cookies.length && { "set-cookie": cookies }) });
  return reply;
}

globalThis.awslambda = {
  streamifyResponse: (handler) => handler,
  HttpResponseStream: { from: writeHead },
};
const handler = (await import(pathToFileURL(resolve("dist/lambda.mjs"))))[name];

createServer(async (request, reply) => {
  const { cookie, ...headers } = request.headers;
  const [rawPath, rawQueryString = ""] = request.url.split("?");
  const body = Buffer.concat(await request.toArray());
  const event = {
    requestContext: { domainName: "localhost", http: { method: request.method } },
    rawPath,
    rawQueryString,
    headers,
    cookies: cookie?.split("; "),
    body: body.length ? body.toString("base64") : undefined,
    isBase64Encoded: true,
  };
  const result = await handler(event, reply);
  if (result) writeHead(reply, result).end(Buffer.from(result.body, "base64"));
}).listen(port);
