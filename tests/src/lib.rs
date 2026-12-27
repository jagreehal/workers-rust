use std::{convert::Infallible, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::{Path, Query, RawQuery, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{AppendHeaders, IntoResponse, Redirect},
    routing::{any, get, post},
};
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use tower_service::Service;
use worker::{Context, Delay, Env, HttpRequest, event, send::SendFuture};

#[derive(Deserialize)]
struct Hello {
    name: String,
}

// The same route as the example, so that its browser page works with this app.
async fn hello(State(env): State<Env>, Query(query): Query<Hello>) -> String {
    let greeting = env
        .var("GREETING")
        .map_or("Hello".into(), |v| v.to_string());
    format!("{greeting}, {}!", query.name)
}

async fn cookies(headers: HeaderMap) -> impl IntoResponse {
    let set = ["a=1; Path=/", "b=2; Path=/"].map(|cookie| (header::SET_COOKIE, cookie));
    let sent = headers.get(header::COOKIE).cloned();
    (
        AppendHeaders(set),
        sent.map_or(Body::empty(), |v| Body::from(v.as_bytes().to_vec())),
    )
}

async fn stream() -> Body {
    let parts = stream::iter([("first", 0), ("second", 1000)]);
    Body::from_stream(parts.then(|(part, ms)| {
        SendFuture::new(async move {
            Delay::from(Duration::from_millis(ms)).await;
            Ok::<_, Infallible>(part)
        })
    }))
}

#[worker::send]
async fn slow() -> &'static str {
    Delay::from(Duration::from_millis(500)).await;
    "slow"
}

async fn panics() -> StatusCode {
    panic!("on purpose")
}

fn app(env: Env) -> Router {
    Router::new()
        .route("/hello", get(hello))
        .route("/echo", post(|body: Body| async { body }))
        .route(
            "/method",
            any(|method: Method| async move { method.to_string() }),
        )
        .route(
            "/path/{value}",
            get(|Path(value): Path<String>| async { value }),
        )
        .route(
            "/query",
            get(|RawQuery(query)| async { query.unwrap_or_default() }),
        )
        .route("/cookies", get(cookies))
        .route("/redirect", get(|| async { Redirect::to("/hello") }))
        .route("/no-content", get(|| async { StatusCode::NO_CONTENT }))
        .route("/stream", get(stream))
        .route("/slow", get(slow))
        .route("/panic", get(panics))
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
