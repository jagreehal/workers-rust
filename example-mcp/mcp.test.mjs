// Calls the server with the official MCP client and conformance tests, on every runtime.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { live, onEveryRuntime } from "../tests/runtimes.mjs";

const run = promisify(execFile);

onEveryRuntime((name, base) => {
  const url = `${base}/mcp`;

  for (const [version, mode] of [["2026-07-28", { pin: "2026-07-28" }], ["2025-11-25", "legacy"]]) {
    test(`answers a ${version} client`, async () => {
      const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      assert.equal(client.getNegotiatedProtocolVersion(), version);

      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), ["text_stats", "countdown"]);

      const stats = await client.callTool({ name: "text_stats", arguments: { text: "héllo there\nyou" } });
      assert.equal(stats.content[0].text, "15 characters, 3 words, 2 lines");

      const invalid = await client.callTool({ name: "countdown", arguments: { seconds: 11 } });
      assert.equal(invalid.isError, true);
      await assert.rejects(client.callTool({ name: "missing", arguments: {} }), /Unknown tool: missing/);

      const progress = [];
      const onprogress = (update) => progress.push({ ...update, at: performance.now() });
      const done = await client.callTool({ name: "countdown", arguments: { seconds: 2 } }, { onprogress });
      assert.equal(done.content[0].text, "Liftoff!");
      assert.deepEqual(progress.map((update) => update.progress), [1, 2]);
      // The handler that sends whole responses delivers all progress at the end.
      if (name !== "lambda") assert.ok(progress[1].at - progress[0].at > 250, "progress came all at once");
      await client.close();
    });
  }

  const conformance = async (...args) => {
    const command = ["conformance", "server", "--url", url, "--scenario", ...args];
    return (await run("npx", command).catch((error) => error)).stdout;
  };

  test("passes the conformance tests for a server with only tools", async () => {
    const scenarios = [
      ["tools-list"],
      // These two only work over plain HTTP, so not on a deployed server.
      ...(live ? [] : [["http-header-validation"], ["dns-rebinding-protection"]]),
      ["server-initialize", "--spec-version", "2025-11-25"],
      ["ping", "--spec-version", "2025-11-25"],
      ["tools-list", "--spec-version", "2025-11-25"],
    ];
    for (const args of scenarios) {
      const output = await conformance(...args);
      assert.match(output, /Passed: (\d+)\/\1, 0 failed/, output);
    }

    // Some of these checks need special test tools, which this server does not have.
    const output = await conformance("server-stateless");
    const errors = output.match(/Error: .*/g).filter((error) => !error.startsWith("Error: Not testable"));
    assert.match(output, /Passed: 21\/25/, output);
    assert.deepEqual(errors, []);
  });
});
