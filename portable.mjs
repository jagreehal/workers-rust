// Turns worker-build's Cloudflare output (build/) into one that also runs on Deno, Neon and in browsers (dist/).
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function replace(file, from, to) {
  const source = readFileSync(file, "utf8");
  if (!source.includes(from)) throw new Error(`${file} has no ${from}: worker-build's output has changed`);
  writeFileSync(file, source.replaceAll(from, to));
}

rmSync("dist", { recursive: true, force: true });
cpSync("runtimes", "dist", { recursive: true });
for (const name of ["index_bg.js", "index_bg.wasm", "snippets"]) {
  cpSync(join("build", name), join("dist", name), { recursive: true });
}
writeFileSync("dist/package.json", '{ "type": "module" }\n');

replace("dist/index_bg.js", "import source wasmModule from \"./index_bg.wasm\"", 'import wasmModule from "./wasm.mjs"');
replace("dist/index_bg.js", "cloudflare:workers", "./cloudflare-workers.mjs");
for (const name of readdirSync("dist/snippets", { recursive: true })) {
  const file = join("dist/snippets", name);
  if (!name.endsWith(".js") || !readFileSync(file, "utf8").includes("cloudflare:workers")) continue;
  const up = "../".repeat(name.split(/[\\/]/).length);
  replace(file, "cloudflare:workers", `${up}cloudflare-workers.mjs`);
}
