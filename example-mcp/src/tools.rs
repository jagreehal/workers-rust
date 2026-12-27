//! The tools this server offers. Replace them with your own.

use std::time::Duration;

use serde_json::{Value, json};
use worker::Delay;

pub fn list() -> Value {
    json!([
        {
            "name": "text_stats",
            "description": "Count the characters, words and lines in a text",
            "inputSchema": {
                "type": "object",
                "properties": { "text": { "type": "string" } },
                "required": ["text"],
            },
        },
        {
            "name": "countdown",
            "description": "Count down one second at a time, and report progress",
            "inputSchema": {
                "type": "object",
                "properties": { "seconds": { "type": "integer", "minimum": 1, "maximum": 10 } },
                "required": ["seconds"],
            },
        },
    ])
}

/// A tool call whose arguments have been checked.
pub enum Call {
    TextStats(String),
    Countdown(u64),
}

/// `None` if there is no such tool. The text of an `Err` is for the model, so that it can correct the call.
pub fn parse(name: &str, arguments: &Value) -> Option<Result<Call, &'static str>> {
    match name {
        "text_stats" => Some(match arguments["text"].as_str() {
            Some(text) => Ok(Call::TextStats(text.into())),
            None => Err("text must be a string"),
        }),
        "countdown" => Some(match arguments["seconds"].as_u64() {
            Some(seconds @ 1..=10) => Ok(Call::Countdown(seconds)),
            _ => Err("seconds must be a whole number from 1 to 10"),
        }),
        _ => None,
    }
}

impl Call {
    /// How many steps the call takes before its result is ready.
    pub fn steps(&self) -> u64 {
        match self {
            Call::TextStats(_) => 0,
            Call::Countdown(seconds) => *seconds,
        }
    }

    /// Runs one step.
    pub async fn step(&self) {
        Delay::from(Duration::from_secs(1)).await;
    }

    pub fn result(&self) -> String {
        match self {
            Call::TextStats(text) => format!(
                "{} characters, {} words, {} lines",
                text.chars().count(),
                text.split_whitespace().count(),
                text.lines().count()
            ),
            Call::Countdown(_) => "Liftoff!".into(),
        }
    }
}
