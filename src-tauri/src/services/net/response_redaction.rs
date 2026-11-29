//! A webhook response with the values of the secrets it was sent hidden: a
//! service may echo its URL, a header or the body back, and the response goes
//! to the run log, the screen and the assistants.

use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;

use super::{EventSink, HTTP_CHUNK_SIZE};
use crate::locks::MutexExt;
use crate::services::secrets::redaction::redact;

/// Holds the body until it ends, as a secret may be cut between two chunks;
/// a webhook response is small (`MAX_WEBHOOK_RESPONSE_BYTES`). The head and
/// errors are hidden too.
pub struct RedactingSink<S> {
    inner: S,
    secrets: Vec<String>,
    body: Mutex<Vec<u8>>,
}

impl<S: EventSink> RedactingSink<S> {
    pub fn new(inner: S, secrets: Vec<String>) -> Self {
        Self {
            inner,
            secrets,
            body: Mutex::new(Vec::new()),
        }
    }

    fn hide(&self, text: &str) -> String {
        let secrets: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
        redact(text, &secrets)
    }

    fn hide_value(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.hide(text),
            Value::Array(items) => items.iter_mut().for_each(|item| self.hide_value(item)),
            Value::Object(fields) => fields.values_mut().for_each(|item| self.hide_value(item)),
            _ => {}
        }
    }
}

impl<S: EventSink> EventSink for RedactingSink<S> {
    fn send_event<T: Serialize>(&self, event: &T) -> bool {
        let Ok(mut value) = serde_json::to_value(event) else {
            return false;
        };
        if value["type"] == "end" {
            let body = std::mem::take(&mut *self.body.locked());
            let body = self.hide(&String::from_utf8_lossy(&body)).into_bytes();
            for chunk in body.chunks(HTTP_CHUNK_SIZE) {
                if !self.inner.send_bytes(chunk.to_vec()) {
                    return false;
                }
            }
        }
        self.hide_value(&mut value);
        self.inner.send_event(&value)
    }

    fn send_bytes(&self, bytes: Vec<u8>) -> bool {
        self.body.locked().extend_from_slice(&bytes);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Recorder {
        records: Mutex<Vec<String>>,
    }

    impl EventSink for &'static Recorder {
        fn send_event<T: Serialize>(&self, event: &T) -> bool {
            self.records
                .lock()
                .unwrap()
                .push(serde_json::to_string(event).unwrap());
            true
        }
        fn send_bytes(&self, bytes: Vec<u8>) -> bool {
            self.records
                .lock()
                .unwrap()
                .push(String::from_utf8(bytes).unwrap());
            true
        }
    }

    #[test]
    fn hides_a_secret_cut_between_chunks_and_in_the_head() {
        let recorder: &'static Recorder = Box::leak(Box::default());
        let sink = RedactingSink::new(recorder, vec!["bot123:abc".into()]);
        sink.send_event(&serde_json::json!({
            "type": "head",
            "headers": [["location", "https://x/bot123:abc"]]
        }));
        sink.send_bytes(b"{\"url\":\"/bot12".to_vec());
        sink.send_bytes(b"3:abc/send\"}".to_vec());
        sink.send_event(&serde_json::json!({"type": "end"}));
        let records = recorder.records.lock().unwrap().join("\n");
        assert!(!records.contains("bot123:abc"), "{records}");
        assert!(
            records.contains("{\"url\":\"/[REDACTED]/send\"}"),
            "{records}"
        );
    }
}
