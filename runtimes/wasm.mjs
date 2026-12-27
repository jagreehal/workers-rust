const url = new URL("./index_bg.wasm", import.meta.url);

async function read() {
  if (url.protocol === "file:") {
    return (await import("node:fs/promises")).readFile(url);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.arrayBuffer();
}

export default await WebAssembly.compile(await read());
