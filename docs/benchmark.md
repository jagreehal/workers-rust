# Wasm compared with native Rust

The same axum routes, built two ways: for `worker` and `workers-rust`, and as a native binary with `lambda_http` or `axum::serve`. Measured once, on 27 December 2026.

**In short:** Wasm lets one build run everywhere, and a typical warm request takes a few milliseconds. Native Rust starts faster, uses less memory and handles more very small requests, so it suits an app that only ever runs in one place.

On `/work`, where Rust does most of the work, Wasm ran at about 55% to 95% of native speed. On `/hello`, where there is almost no Rust to run, it ran at 12% to 40%, because most of the time goes on passing the request through JavaScript.

- `/hello` returns a short string.
- `/work` writes 2,000 records as JSON, reads them back and sorts them.

## AWS Lambda

Times are the ones Lambda reports, so they leave out the network. Each is the median, in milliseconds.

| | Native, 512 MB | Wasm, 512 MB | Native, 1769 MB | Wasm, 1769 MB |
| --- | ---: | ---: | ---: | ---: |
| Cold start and first request | 24 | 594 | 26 | 259 |
| `/hello`, warm | 0.9 | 2.4 | 0.8 | 2.2 |
| `/work`, warm | 2.8 | 4.9 | 2.7 | 3.8 |
| Highest memory use | 17 MB | 122 MB | 15 MB | 124 MB |

At 512 MB, the slowest of the 100 warm `/hello` requests took 170 ms in Wasm and 1.5 ms in native.

arm64 in eu-north-1, on `nodejs26.x` with `lambda.handler` and on `provided.al2023`. 20 cold starts each, then 100 warm requests per route after 20 to warm up. Web Functions were not measured, because Lambda does not report these times for them.

## One local server

50 simultaneous connections from k6 on the same Apple M1 Pro, for 12 seconds after a 12 second warm-up. The native server used one thread. Memory was read after each run.

| | `/hello` requests/s | median | `/work` requests/s | median | Memory |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 102,654 | 0.43 ms | 1,283 | 39 ms | 6 MB |
| Bun 1.4.0 | 25,154 | 1.8 ms | 1,208 | 41 ms | 116 MB |
| Node.js 26.15.0 | 18,102 | 2.6 ms | 957 | 51 ms | 186 MB |
| Deno 2.6.0 | 11,909 | 4.2 ms | 751 | 70 ms | 185 MB |
