mod protocol;
mod tools;

use std::{convert::Infallible, sync::Arc};

use axum::{
    Router,
    body::{Body, Bytes},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use futures_util::{StreamExt, stream};
use protocol::{Error, tool_result};
use serde_json::{Value, json};
use tower_service::Service;
use worker::{Context, Env, HttpRequest, event, send::SendFuture};

fn reply(status: StatusCode, body: &Value) -> Response {
    let headers = [(header::CONTENT_TYPE, "application/json")];
    (status, headers, body.to_string()).into_response()
}

/// Sends progress as it happens, and then the result. If the client disconnects, the stream is dropped, which stops
/// the call.
fn with_progress(id: Value, token: Value, call: tools::Call) -> Response {
    let call = Arc::new(call);
    let total = call.steps();
    let last = tool_result(&id, &call.result(), false);
    let progress = stream::iter(1..=total).then(move |step| {
        let (call, token) = (call.clone(), token.clone());
        SendFuture::new(async move {
            call.step().await;
            let params = json!({ "progressToken": token, "progress": step, "total": total });
            json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": params })
        })
    });
    let events = progress
        .chain(stream::iter([last]))
        .map(|message| Ok::<_, Infallible>(format!("event: message\ndata: {message}\n\n")));
    let headers = [
        ("content-type", "text/event-stream"),
        ("cache-control", "no-cache"),
        ("x-accel-buffering", "no"),
    ];
    (headers, Body::from_stream(events)).into_response()
}

async fn call_tool(id: Value, params: &Value) -> Result<Response, Error> {
    let name = params["name"].as_str().unwrap_or_default();
    let call = tools::parse(name, &params["arguments"])
        .ok_or_else(|| Error::new(StatusCode::OK, -32602, format!("Unknown tool: {name}")))?;
    let call = match call {
        Ok(call) => call,
        Err(message) => return Ok(reply(StatusCode::OK, &tool_result(&id, message, true))),
    };
    let token = &params["_meta"]["progressToken"];
    if call.steps() > 0 && !token.is_null() {
        return Ok(with_progress(id, token.clone(), call));
    }
    for _ in 0..call.steps() {
        call.step().await;
    }
    Ok(reply(
        StatusCode::OK,
        &tool_result(&id, &call.result(), false),
    ))
}

async fn answer(headers: &HeaderMap, id: Value, request: &Value) -> Result<Response, Error> {
    let older = protocol::is_older_client(headers, request);
    if !older {
        protocol::check(headers, request)?;
    }
    let result = match (request["method"].as_str().unwrap_or_default(), older) {
        ("tools/call", _) => return call_tool(id, &request["params"]).await,
        ("tools/list", _) => {
            json!({ "tools": tools::list(), "ttlMs": 3_600_000, "cacheScope": "public" })
        }
        ("server/discover", false) => protocol::discover(),
        ("initialize", true) => protocol::initialize(&request["params"]),
        ("ping", true) => {
            let pong = json!({ "jsonrpc": "2.0", "id": id, "result": {} });
            return Ok(reply(StatusCode::OK, &pong));
        }
        (method, _) => {
            let status = if older {
                StatusCode::OK
            } else {
                StatusCode::NOT_FOUND
            };
            return Err(Error::new(
                status,
                -32601,
                format!("Method not found: {method}"),
            ));
        }
    };
    Ok(reply(StatusCode::OK, &protocol::result(&id, result)))
}

#[worker::send]
async fn mcp(headers: HeaderMap, body: Bytes) -> Response {
    if !protocol::allowed_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let request = serde_json::from_slice::<Value>(&body).unwrap_or_default();
    if !request["method"].is_string() {
        let error = Error::new(StatusCode::BAD_REQUEST, -32600, "Not a JSON-RPC request");
        return reply(error.status, &error.to_json(&Value::Null));
    }
    // Notifications have no id and get no answer.
    let Some(id) = request.get("id").cloned() else {
        return StatusCode::ACCEPTED.into_response();
    };
    match answer(&headers, id.clone(), &request).await {
        Ok(response) => response,
        Err(error) => reply(error.status, &error.to_json(&id)),
    }
}

#[event(fetch)]
async fn fetch(
    req: HttpRequest,
    _env: Env,
    _ctx: Context,
) -> worker::Result<axum::http::Response<Body>> {
    Ok(Router::new().route("/mcp", post(mcp)).call(req).await?)
}
