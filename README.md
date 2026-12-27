# workers-rust

Write one [axum](https://github.com/tokio-rs/axum) app and run it on Cloudflare Workers, Deno, Neon Functions and in the browser.

This is a Rust take on [syumai/workers-go](https://github.com/syumai/workers-go). It is a template, not a library: the app is [`src/lib.rs`](src/lib.rs), and everything else is there to run it.

Try it live: <https://workers-rust.jag-reehal.workers.dev/hello?name=Ferris>

```mermaid
flowchart LR
    app["src/lib.rs<br/>your axum app"] -->|worker-build| build["build/"]
    build --> cf["Cloudflare Workers"]
    build -->|portable.mjs| dist["dist/"]
    dist --> deno["Deno"]
    dist --> neon["Neon Functions"]
    dist --> browser["Browser"]
```

## How it relates to workers-go

Cloudflare's own [`worker`](https://crates.io/crates/worker) crate already does in Rust most of what workers-go does in Go, so this repo uses it instead of porting it.

| workers-go | Here |
| --- | --- |
| `workers.Serve(handler)` | `#[event(fetch)]` and an axum `Router` |
| `cloudflare.Getenv` | `env.var("NAME")` |
| KV, R2, D1, Queues, Durable Objects, Cron and other bindings | the [`worker`](https://docs.rs/worker) crate, on Cloudflare only |
| `workers-assets-gen` for Deno, Neon and browsers | [`portable.mjs`](portable.mjs) and [`runtimes/`](runtimes) |

Not included: Deno cron and Deno's own APIs, Hono middleware, Pages Functions, and Workflows.

## Requirements

- Rust with `rustup target add wasm32-unknown-unknown`
- `cargo install worker-build@0.10.0`
- Node.js 24
- For Deno: 2.4 or later. For the browser: one with current WebAssembly exception handling (tested in Chromium 160).

## Run it

```console
npm install
npm run dev:cloudflare   # http://localhost:8787
npm run dev:deno         # http://localhost:8000
npm run dev:neon         # http://localhost:8787
npm run dev:browser      # http://localhost:8787, with the app running in the page
```

```console
$ curl 'http://localhost:8787/hello?name=Ferris'
Hello, Ferris!
$ curl -d 'test message' http://localhost:8787/echo
test message
```

`npm run dev:browser` shows this page. The response comes from the Rust app inside the page, not from a server:

![A form with the name Ferris, and the response "Hello, Ferris!" below it](docs/browser.png)

Deploy with `npm run deploy:cloudflare` or `npm run deploy:neon`. For Deno Deploy, run `npm run build` and use `dist/deno.mjs` as the entry point.

## Examples

### The app

This is all of [`src/lib.rs`](src/lib.rs). It runs on all four runtimes.

```rust
use axum::{
    Router,
    body::Body,
    extract::{Query, State},
    routing::{get, post},
};
use serde::Deserialize;
use tower_service::Service;
use worker::{Context, Env, HttpRequest, event};

#[derive(Deserialize)]
struct Hello {
    name: Option<String>,
}

async fn hello(State(env): State<Env>, Query(query): Query<Hello>) -> String {
    let greeting = env
        .var("GREETING")
        .map_or("Hello".into(), |v| v.to_string());
    match query.name {
        Some(name) => format!("{greeting}, {name}!"),
        None => format!("{greeting}!"),
    }
}

async fn echo(body: Body) -> Body {
    body
}

fn app(env: Env) -> Router {
    Router::new()
        .route("/hello", get(hello))
        .route("/echo", post(echo))
        .with_state(env)
}

#[event(fetch)]
async fn fetch(
    req: HttpRequest,
    env: Env,
    _ctx: Context,
) -> worker::Result<axum::http::Response<Body>> {
    Ok(app(env).call(req).await?)
}
```

### Count visits with KV (Cloudflare only)

Add the binding to `wrangler.toml`, with the id that `npx wrangler kv namespace create COUNTER` prints:

```toml
[[kv_namespaces]]
binding = "COUNTER"
id = "<your namespace id>"
```

Then add this handler and `.route("/count", get(count))`. `#[worker::send]` is needed because axum handlers must be `Send` and the KV futures are not. KV has no atomic increment, so visits at the same moment can be counted once.

```rust
use axum::http::StatusCode;
use worker::console_error;

fn failed(error: impl std::fmt::Display) -> StatusCode {
    console_error!("{error}");
    StatusCode::INTERNAL_SERVER_ERROR
}

#[worker::send]
async fn count(State(env): State<Env>) -> Result<String, StatusCode> {
    let kv = env.kv("COUNTER").map_err(failed)?;
    let count = kv.get("count").text().await.map_err(failed)?;
    let next = count.and_then(|c| c.parse::<u64>().ok()).unwrap_or(0) + 1;
    let put = kv.put("count", next.to_string()).map_err(failed)?;
    put.execute().await.map_err(failed)?;
    Ok(next.to_string())
}
```

### Run on a schedule (Cloudflare only)

```toml
[triggers]
crons = ["0 * * * *"]
```

```rust
use worker::{ScheduleContext, ScheduledEvent, console_log};

#[event(scheduled)]
async fn scheduled(event: ScheduledEvent, _env: Env, _ctx: ScheduleContext) {
    console_log!("ran for {}", event.cron());
}
```

Try it with `npx wrangler dev --test-scheduled` and `curl 'http://localhost:8787/__scheduled?cron=0+*+*+*+*'`.

## Test it

```console
npm test                                          # builds, then tests dist/ in Node
BASE_URL=http://localhost:8787 node --test        # tests a server that is already running
```

## Deploy from GitHub

[CI](.github/workflows/ci.yml) tests every pull request and push in Node, Deno and workerd. A push to `main` also deploys to Cloudflare and tests the live URL, once the repo has these under **Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | a [Cloudflare API token](https://dash.cloudflare.com/profile/api-tokens) made from the "Edit Cloudflare Workers" template |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | your account ID, from `npx wrangler whoami` |

Add the secret first: the variable switches deploys on.

## How it works

`worker-build` compiles the app to `build/`, which Cloudflare runs as it is. `portable.mjs` copies that to `dist/` and swaps the Cloudflare-only imports for the small stand-ins in `runtimes/`. It edits generated code, so it stops with an error if a new `worker-build` changes that code.

## Limits outside Cloudflare

- Requests share one Wasm instance, where workers-go starts one per request. If a handler panics, every request in progress gets a 500, and the next request gets a new instance.

  ```mermaid
  sequenceDiagram
      participant A as Request A
      participant B as Request B
      participant R as runtimes/app.mjs
      participant W as Wasm instance 1
      participant N as Wasm instance 2
      A->>R: request
      R->>W: fetch
      B->>R: request
      R->>W: fetch
      W--xR: handler panics
      R-->>A: 500
      R-->>B: 500
      Note over W: discarded
      A->>R: next request
      R->>N: load, then fetch
      N-->>R: response
      R-->>A: 200
  ```

- `Context::wait_until` runs the future but cannot keep the platform from stopping the process.
- Custom trace spans from `worker::observability` are not supported.

## License

Apache-2.0
