# workers-rust

Run a Cloudflare Workers app written in Rust on Deno, Neon Functions, AWS Lambda and in the browser too.

You write the app with Cloudflare's [`worker`](https://crates.io/crates/worker) crate, and [axum](https://github.com/tokio-rs/axum) if you like. `workers-rust build` then makes a version of it that runs outside Cloudflare. This is a Rust take on [syumai/workers-go](https://github.com/syumai/workers-go).

Try it live: <https://workers-rust.jag-reehal.workers.dev/hello?name=Ferris>

```mermaid
flowchart LR
    app["src/lib.rs<br/>your app"] -->|worker-build| build["build/"]
    build --> cf["Cloudflare Workers"]
    build -->|workers-rust| dist["dist/"]
    dist --> deno["Deno"]
    dist --> neon["Neon Functions"]
    dist --> lambda["AWS Lambda"]
    dist --> browser["Browser"]
```

## Use it in your project

You need Rust with `rustup target add wasm32-unknown-unknown`, and a crate that already builds with `worker` 0.10. In its folder:

```console
cargo install worker-build@0.10.0 workers-rust
workers-rust build --release
```

This runs `worker-build`, which writes `build/` for Cloudflare, and then writes `dist/` for everywhere else. Options after `build` go to `worker-build`. Other files already in `dist/` are left alone, unless they have the same name as a generated one.

| Runtime | How to run `dist/` |
| --- | --- |
| Deno 2.4 or later | `deno run --allow-net --allow-read --allow-env dist/deno.mjs`. It listens on `PORT`, or 8000. On Deno Deploy, use this file as the entry point. |
| Neon Functions | `neon deploy`, with `source: "./dist"` and `bundler: "none"` as in [`example/neon.ts`](example/neon.ts) |
| AWS Lambda | Zip the contents of `dist/`, and use the `nodejs24.x` runtime with the handler `lambda.handler`. See [Deploy to AWS Lambda](#deploy-to-aws-lambda). |
| Browser | `import { handle } from "./app.mjs"`, then `await handle(new Request("/hello"))`, as in [`example/index.html`](example/index.html). It needs current WebAssembly exception handling (tested in Chromium 160). |

On Deno, Neon and Lambda, `env.var("NAME")` reads environment variables. Bindings such as KV and D1 work on Cloudflare only.

## How it relates to workers-go

Cloudflare's own `worker` crate already does in Rust most of what the workers-go library does in Go, so there is no library here, only the command.

| workers-go | In Rust |
| --- | --- |
| `workers.Serve(handler)` | `#[event(fetch)]` and an axum `Router` |
| `cloudflare.Getenv` | `env.var("NAME")` |
| KV, R2, D1, Queues, Durable Objects, Cron and other bindings | the [`worker`](https://docs.rs/worker) crate, on Cloudflare only |
| `workers-assets-gen` for Deno, Neon and browsers | `workers-rust build` |

Not included: Deno cron and Deno's own APIs, Hono middleware, Pages Functions, and Workflows.

## Run the example

[`example/`](example) is a small app set up for Cloudflare, Deno, Neon and the browser. With the two commands above installed, and Node.js 24:

```console
cd example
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

Deploy with `npm run deploy:cloudflare` or `npm run deploy:neon`. The names in `wrangler.toml` and `neon.ts` are the ones it is deployed under, so change them first.

## Examples

### The app

This is all of [`example/src/lib.rs`](example/src/lib.rs). It runs on every runtime.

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

### Typed API with OpenAPI

[`openapi-axum`](https://github.com/jagreehal/openapi-axum) builds the OpenAPI document from your handlers and checks requests against it. It runs on every runtime, but adds about 1 MB to the compressed Wasm, so the example app leaves it out.

```toml
[dependencies]
axum = { version = "0.8", default-features = false, features = ["json"] }
openapi-axum = "0.5"
serde = { version = "1", features = ["derive"] }
tower-service = "0.3"
utoipa = "6"
worker = { version = "0.10", features = ["http", "axum"] }
```

```rust
use axum::{Json, body::Body, extract::State};
use openapi_axum::{ApiResponse, ApiRouter, Rejection, route, routes};
use serde::{Deserialize, Serialize};
use tower_service::Service;
use utoipa::ToSchema;
use worker::{Context, Env, HttpRequest, event};

#[derive(Deserialize, ToSchema)]
struct Greet {
    name: String,
}

#[derive(Serialize, ToSchema)]
struct Greeting {
    message: String,
}

#[derive(ApiResponse)]
enum ApiError {
    /// The request was invalid.
    #[status(BAD_REQUEST)]
    BadRequest(Greeting),
}

impl From<Rejection> for ApiError {
    fn from(r: Rejection) -> Self {
        Self::BadRequest(Greeting { message: r.message })
    }
}

/// Greet someone.
#[route(POST, "/greet")]
async fn greet(
    State(env): State<Env>,
    Json(body): Json<Greet>,
) -> Result<Json<Greeting>, ApiError> {
    let greeting = env
        .var("GREETING")
        .map_or("Hello".into(), |v| v.to_string());
    let message = format!("{greeting}, {}!", body.name);
    Ok(Json(Greeting { message }))
}

#[event(fetch)]
async fn fetch(
    req: HttpRequest,
    env: Env,
    _ctx: Context,
) -> worker::Result<axum::http::Response<Body>> {
    let (mut router, _openapi) = ApiRouter::new()
        .routes(routes![greet])
        .spec_route("/openapi.json")
        .with_state(env)
        .split();
    Ok(router.call(req).await?)
}
```

```console
$ curl --json '{"name": "Ferris"}' http://localhost:8787/greet
{"message":"Hello, Ferris!"}
$ curl --json '{}' http://localhost:8787/greet
{"message":"\"name\" is a required property"}
```

The document is at `/openapi.json`.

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

The command itself is tested with `cargo test`. In `example/`:

```console
npm test                                          # builds, then tests dist/ in Node
BASE_URL=http://localhost:8787 node --test        # tests a server that is already running
```

## Deploy to AWS Lambda

With an [execution role](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html) for the function:

```console
workers-rust build --release
(cd dist && zip -r ../target/lambda.zip .)
aws lambda create-function --function-name my-app --runtime nodejs24.x --handler lambda.handler \
  --memory-size 512 --zip-file fileb://target/lambda.zip --role <role ARN>
```

Then give it a [Function URL](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html), or put an API Gateway HTTP API in front of it. REST APIs and load balancers send a different event, which is not supported. Responses are sent whole, not streamed, so Lambda's 6 MB response limit applies.

If the app only needs to run on AWS, compile it natively with [`lambda_http`](https://crates.io/crates/lambda_http) instead.

## Deploy from GitHub

[CI](.github/workflows/ci.yml) tests the command and the example on every pull request and push in Node, Deno and workerd. A push to `main` also deploys the example to Cloudflare and tests the live URL, once the repo has these under **Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | a [Cloudflare API token](https://dash.cloudflare.com/profile/api-tokens) made from the "Edit Cloudflare Workers" template |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | your account ID, from `npx wrangler whoami` |

Add the secret first: the variable switches deploys on.

To release the command, set `version` in `Cargo.toml`, merge it, and push a matching tag such as `v0.2.1`. [The release workflow](.github/workflows/release.yml) publishes it to crates.io with the `CARGO_REGISTRY_TOKEN` secret of the `main` environment.

## How it works

`worker-build` compiles the app to `build/`, which Cloudflare runs as it is. `workers-rust` copies that to `dist/` and swaps the Cloudflare-only imports for the small stand-ins in [`runtimes/`](runtimes). It edits generated code, so it stops with an error if a new `worker-build` changes that code.

## Limits outside Cloudflare

- Requests share one Wasm instance, where workers-go starts one per request. If a handler panics, every request in progress gets a 500, and the next request gets a new instance. On Lambda, the request gets a 502 and Lambda starts again.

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
