//! The parts of MCP that a server with only tools needs, over Streamable HTTP.
//! <https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http>

use axum::http::{HeaderMap, StatusCode, Uri, header};
use base64::{Engine, prelude::BASE64_STANDARD};
use serde_json::{Value, json};

pub const VERSION: &str = "2026-07-28";
/// Versions whose clients open with `initialize`. The newest comes first.
const OLDER_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

pub struct Error {
    pub status: StatusCode,
    code: i32,
    message: String,
    data: Option<Value>,
}

impl Error {
    pub fn new(status: StatusCode, code: i32, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn to_json(&self, id: &Value) -> Value {
        let mut error = json!({ "code": self.code, "message": self.message });
        if let Some(data) = &self.data {
            error["data"] = data.clone();
        }
        json!({ "jsonrpc": "2.0", "id": id, "error": error })
    }
}

fn server_info() -> Value {
    json!({ "name": env!("CARGO_PKG_NAME"), "version": env!("CARGO_PKG_VERSION") })
}

pub fn result(id: &Value, mut result: Value) -> Value {
    result["resultType"] = "complete".into();
    result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": server_info() });
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

pub fn tool_result(id: &Value, text: &str, is_error: bool) -> Value {
    let content = json!([{ "type": "text", "text": text }]);
    result(id, json!({ "content": content, "isError": is_error }))
}

/// Stops a website from calling a server on the visitor's own machine. MCP clients that are not web pages send no
/// `Origin`. To let your own site call this server, allow its host here.
pub fn allowed_origin(headers: &HeaderMap) -> bool {
    headers.get(header::ORIGIN).is_none_or(|origin| {
        let origin = origin.to_str().ok().and_then(|v| v.parse::<Uri>().ok());
        let host = origin.as_ref().and_then(Uri::host);
        matches!(host, Some("localhost" | "127.0.0.1" | "[::1]"))
    })
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

/// Whether the request comes from a client that opened with `initialize`, as clients did before 2026-07-28.
pub fn is_older_client(headers: &HeaderMap, request: &Value) -> bool {
    let version = text(headers, "mcp-protocol-version");
    let meta = &request["params"]["_meta"];
    version.is_none_or(|version| OLDER_VERSIONS.contains(&version))
        && meta["io.modelcontextprotocol/protocolVersion"].is_null()
}

/// Values that do not fit in a header are sent as `=?base64?...?=`.
fn decode(value: &str) -> Option<String> {
    let encoded = value
        .strip_prefix("=?base64?")
        .and_then(|v| v.strip_suffix("?="));
    match encoded {
        Some(encoded) => String::from_utf8(BASE64_STANDARD.decode(encoded).ok()?).ok(),
        None => Some(value.into()),
    }
}

/// Checks what every request must carry since 2026-07-28.
pub fn check(headers: &HeaderMap, request: &Value) -> Result<(), Error> {
    let bad = |code, message: &str| Err(Error::new(StatusCode::BAD_REQUEST, code, message));
    let params = &request["params"];
    let meta = &params["_meta"];
    let version = &meta["io.modelcontextprotocol/protocolVersion"];
    if !version.is_string() || !meta["io.modelcontextprotocol/clientCapabilities"].is_object() {
        return bad(
            -32602,
            "_meta needs a protocolVersion and clientCapabilities",
        );
    }
    if text(headers, "mcp-protocol-version") != version.as_str() {
        return bad(-32020, "MCP-Protocol-Version does not match the body");
    }
    if text(headers, "mcp-method") != request["method"].as_str() {
        return bad(-32020, "Mcp-Method does not match the body");
    }
    let name = text(headers, "mcp-name").and_then(decode);
    if request["method"] == "tools/call" && name.as_deref() != params["name"].as_str() {
        return bad(-32020, "Mcp-Name does not match the body");
    }
    if version != VERSION {
        let mut error = Error::new(
            StatusCode::BAD_REQUEST,
            -32022,
            "Unsupported protocol version",
        );
        error.data = Some(json!({ "supported": supported_versions(), "requested": version }));
        return Err(error);
    }
    Ok(())
}

fn supported_versions() -> Vec<&'static str> {
    [&[VERSION], &OLDER_VERSIONS[..]].concat()
}

pub fn discover() -> Value {
    json!({
        "supportedVersions": supported_versions(),
        "capabilities": { "tools": {} },
        "ttlMs": 3_600_000,
        "cacheScope": "public",
    })
}

pub fn initialize(params: &Value) -> Value {
    let asked = OLDER_VERSIONS
        .iter()
        .find(|v| params["protocolVersion"] == **v);
    json!({
        "protocolVersion": asked.unwrap_or(&OLDER_VERSIONS[0]),
        "capabilities": { "tools": {} },
        "serverInfo": server_info(),
    })
}
