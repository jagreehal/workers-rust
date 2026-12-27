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
