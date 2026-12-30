use crate::errors::AppError;
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use tokio::sync::Semaphore;
use ts_rs::TS;

/// Optional async hook invoked once when an upstream request returns HTTP 401.
/// Returning `Some(next)` retries the request once with the refreshed headers/URL.
pub type UnauthorizedRetry =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Option<PreparedRequest>> + Send>> + Send + Sync>;

use super::request::PreparedRequest;
use super::{EventSink, HTTP_CHUNK_SIZE, READ_TIMEOUT};

const MAX_REQUEST_BODY_BYTES: usize = 128 * 1024 * 1024;
pub const MAX_RESPONSE_BODY_BYTES: usize = 128 * 1024 * 1024;
pub use crate::desktop_contract::MAX_CHAT_IMAGE_RESPONSE_BYTES;
/// A webhook answers with a short status, not a payload.
pub const MAX_WEBHOOK_RESPONSE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct FetchRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    #[ts(as = "Option<Vec<(String, String)>>", optional)]
    pub headers: Vec<(String, String)>,
    /// Base64: the IPC arguments are JSON, and the body may be audio.
    pub body: Option<String>,
    /// A request of the app itself rather than of an AI provider.
    pub purpose: Option<FetchPurpose>,
    /// The values of secret variables to put into the URL of a webhook, see
    /// `request::fill_url_secrets`.
    #[serde(default)]
    #[ts(as = "Option<Vec<SecretMarker>>", optional)]
    pub url_secrets: Vec<SecretMarker>,
    /// The values of secret variables to put into the body of a webhook, see
    /// `request::fill_body_secrets`.
    #[serde(default)]
    #[ts(as = "Option<Vec<SecretMarker>>", optional)]
    pub body_secrets: Vec<SecretMarker>,
}

/// Where the value of a secret goes into the URL or the body: the webview
/// writes a marker it made up for this request, which the text of the request
/// cannot guess, in place of the value.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SecretMarker {
    pub marker: String,
    pub secret_id: String,
    /// The marker stands inside a JSON string: the value is escaped for it.
    pub is_json: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum FetchPurpose {
    /// An image a chat answer links to, fetched without credentials.
    ChatImage,
    /// A user-configured webhook, with a bounded text response.
    Webhook,
}

/// Control events. Body chunks travel as raw bytes between `Head` and `End`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FetchEvent {
    #[serde(rename_all = "camelCase")]
    Head {
        status: u16,
        status_text: String,
        headers: Vec<(String, String)>,
    },
    End,
    Error {
        message: String,
    },
}

pub fn decode_body(body: Option<&str>) -> Result<Option<Vec<u8>>, AppError> {
    decode_body_with_limit(body, MAX_REQUEST_BODY_BYTES)
}

fn decode_body_with_limit(
    body: Option<&str>,
    max_decoded_body_bytes: usize,
) -> Result<Option<Vec<u8>>, AppError> {
    body.map(|body| {
        let max_encoded_bytes = max_decoded_body_bytes.div_ceil(3) * 4;
        if body.len() > max_encoded_bytes {
            return Err(AppError::InvalidInput(format!(
                "Request body exceeds the {max_decoded_body_bytes} byte limit"
            )));
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(body)
            .map_err(|error| AppError::InvalidInput(format!("Invalid request body: {error}")))?;
        if decoded.len() > max_decoded_body_bytes {
            return Err(AppError::InvalidInput(format!(
                "Request body exceeds the {max_decoded_body_bytes} byte limit"
            )));
        }
        Ok(decoded)
    })
    .transpose()
}

pub fn parse_method(method: &str) -> Result<reqwest::Method, AppError> {
    reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes())
        .map_err(|_| AppError::InvalidInput(format!("Invalid HTTP method \"{method}\"")))
}

/// Sends one request and streams its response into `sink`. Every outcome ends
/// with exactly one `End` or `Error`, unless the listener is gone first.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub async fn run_fetch_controlled<S: EventSink>(
    client: &reqwest::Client,
    method: reqwest::Method,
    prepared: PreparedRequest,
    body: Option<Vec<u8>>,
    sink: &S,
    chunk_permits: Option<Arc<Semaphore>>,
    response_limit_bytes: usize,
) {
    run_fetch_controlled_with_retry(
        client,
        method,
        prepared,
        body,
        sink,
        chunk_permits,
        response_limit_bytes,
        None,
    )
    .await;
}

/// Same as `run_fetch_controlled`, retrying once when the first response is 401
/// and `on_unauthorized` supplies refreshed request credentials.
#[allow(clippy::too_many_arguments)]
pub async fn run_fetch_controlled_with_retry<S: EventSink>(
    client: &reqwest::Client,
    method: reqwest::Method,
    prepared: PreparedRequest,
    body: Option<Vec<u8>>,
    sink: &S,
    chunk_permits: Option<Arc<Semaphore>>,
    response_limit_bytes: usize,
    on_unauthorized: Option<UnauthorizedRetry>,
) {
    let send = |prepared: PreparedRequest, body: Option<Vec<u8>>| {
        let mut builder = client.request(method.clone(), prepared.url);
        for (name, value) in &prepared.headers {
            builder = builder.header(name, value);
        }
        if let Some(body) = body {
            builder = builder.body(body);
        }
        builder.send()
    };

    let response = match send(prepared, body.clone()).await {
        Ok(response) => response,
        Err(error) => {
            sink.send_event(&FetchEvent::Error {
                message: describe(&error),
            });
            return;
        }
    };

    let response = if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Some(retry) = on_unauthorized {
            if let Some(next_prepared) = retry().await {
                match send(next_prepared, body).await {
                    Ok(retried) => retried,
                    Err(error) => {
                        sink.send_event(&FetchEvent::Error {
                            message: describe(&error),
                        });
                        return;
                    }
                }
            } else {
                response
            }
        } else {
            response
        }
    } else {
        response
    };

    let status = response.status();
    let head = FetchEvent::Head {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        headers: response
            .headers()
            .iter()
            .map(|(name, value)| {
                (
                    name.as_str().to_string(),
                    value
                        .as_bytes()
                        .iter()
                        .map(|byte| char::from(*byte))
                        .collect(),
                )
            })
            .collect(),
    };
    if !sink.send_event(&head) {
        return;
    }

    let mut stream = response.bytes_stream();
    let mut received = 0usize;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                received = received.saturating_add(bytes.len());
                if received > response_limit_bytes {
                    sink.send_event(&FetchEvent::Error {
                        message: format!(
                            "Response body exceeds the {response_limit_bytes} byte limit"
                        ),
                    });
                    return;
                }
                for chunk in bytes.chunks(HTTP_CHUNK_SIZE) {
                    if let Some(chunk_permits) = &chunk_permits {
                        let Ok(Ok(permit)) =
                            tokio::time::timeout(READ_TIMEOUT, chunk_permits.acquire()).await
                        else {
                            sink.send_event(&FetchEvent::Error {
                                message: "HTTP response consumption timed out".into(),
                            });
                            return;
                        };
                        permit.forget();
                    }
                    if !sink.send_bytes(chunk.to_vec()) {
                        return;
                    }
                }
            }
            Err(error) => {
                sink.send_event(&FetchEvent::Error {
                    message: describe(&error),
                });
                return;
            }
        }
    }

    sink.send_event(&FetchEvent::End);
}

/// The error with its causes: reqwest's own message is only the outermost
/// layer ("error sending request"), the useful part is underneath.
fn describe(error: &reqwest::Error) -> String {
    let mut message = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    if let Some(url) = error.url() {
        message = message.replace(url.as_str(), &super::request::redacted_url(url));
    }
    message
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::services::net::request::{prepare, Protocol};
    use crate::services::secrets::{SecretEntry, Secrets};

    /// `run_fetch_controlled` without flow control and with the default limit.
    async fn run_fetch<S: EventSink>(
        client: &reqwest::Client,
        method: reqwest::Method,
        prepared: PreparedRequest,
        body: Option<Vec<u8>>,
        sink: &S,
    ) {
        run_fetch_controlled(
            client,
            method,
            prepared,
            body,
            sink,
            None,
            MAX_RESPONSE_BODY_BYTES,
        )
        .await;
    }

    #[test]
    fn rejects_encoded_size_before_decoding_and_checks_padding_boundary() {
        assert!(decode_body_with_limit(Some("!!!!!!!!!"), 4)
            .unwrap_err()
            .to_string()
            .contains("exceeds"));
        assert!(decode_body_with_limit(Some("YWJjZGU="), 4)
            .unwrap_err()
            .to_string()
            .contains("exceeds"));
        assert_eq!(
            decode_body_with_limit(Some("YWJjZA=="), 4).unwrap(),
            Some(b"abcd".to_vec())
        );
    }

    #[derive(Debug, Clone, PartialEq)]
    enum Recorded {
        Event(serde_json::Value),
        Bytes(Vec<u8>),
    }

    #[derive(Clone, Default)]
    struct RecordingSink {
        records: Arc<Mutex<Vec<Recorded>>>,
        event_received: Arc<tokio::sync::Notify>,
        bytes_received: Arc<tokio::sync::Notify>,
    }

    impl EventSink for RecordingSink {
        fn send_event<T: Serialize>(&self, event: &T) -> bool {
            self.records
                .lock()
                .unwrap()
                .push(Recorded::Event(serde_json::to_value(event).unwrap()));
            self.event_received.notify_one();
            true
        }

        fn send_bytes(&self, bytes: Vec<u8>) -> bool {
            self.records.lock().unwrap().push(Recorded::Bytes(bytes));
            self.bytes_received.notify_one();
            true
        }
    }

    impl RecordingSink {
        fn take(&self) -> Vec<Recorded> {
            std::mem::take(&mut self.records.lock().unwrap())
        }
    }

    #[tokio::test]
    async fn integration_response_flow_waits_for_consumption_and_respects_the_limit() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            assert!(socket.read(&mut request).await.unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc")
                .await
                .unwrap();
        });
        let prepared = prepare(
            Protocol::Http,
            &format!("http://{address}"),
            &[],
            &Secrets::new(),
        )
        .unwrap();
        let sink = RecordingSink::default();
        let chunk_permits = Arc::new(Semaphore::new(0));
        let task_sink = sink.clone();
        let task_flow = chunk_permits.clone();
        let task = tokio::spawn(async move {
            run_fetch_controlled(
                &crate::services::net::client_builder().build().unwrap(),
                reqwest::Method::GET,
                prepared,
                None,
                &task_sink,
                Some(task_flow),
                3,
            )
            .await;
        });
        server.await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), sink.event_received.notified())
            .await
            .expect("response headers were not delivered");
        assert!(!task.is_finished());
        assert!(!sink
            .records
            .lock()
            .unwrap()
            .iter()
            .any(|item| matches!(item, Recorded::Bytes(_))));
        chunk_permits.add_permits(1);
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap();
        assert!(sink
            .records
            .lock()
            .unwrap()
            .iter()
            .any(|item| item == &Recorded::Bytes(b"abc".to_vec())));
    }

    #[tokio::test]
    async fn integration_rejects_a_response_exceeding_the_limit() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            assert!(socket.read(&mut request).await.unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc")
                .await
                .unwrap();
        });
        let prepared = prepare(
            Protocol::Http,
            &format!("http://{address}"),
            &[],
            &Secrets::new(),
        )
        .unwrap();
        let sink = RecordingSink::default();
        run_fetch_controlled(
            &crate::services::net::client_builder().build().unwrap(),
            reqwest::Method::GET,
            prepared,
            None,
            &sink,
            None,
            2,
        )
        .await;
        server.await.unwrap();
        let records = sink.take();
        assert!(!records
            .iter()
            .any(|record| matches!(record, Recorded::Bytes(_))));
        assert_eq!(
            records.last(),
            Some(&Recorded::Event(serde_json::json!({
                "type": "error",
                "message": "Response body exceeds the 2 byte limit"
            })))
        );
    }

    /// Reads one HTTP/1.1 request, returns its head and body.
    async fn read_request(socket: &mut tokio::net::TcpStream) -> (String, Vec<u8>) {
        let mut raw = Vec::new();
        let mut buffer = [0u8; 4096];
        let head_end = loop {
            let read = socket.read(&mut buffer).await.unwrap();
            assert!(read > 0, "peer closed before the request was complete");
            raw.extend_from_slice(&buffer[..read]);
            if let Some(position) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
                break position + 4;
            }
        };
        let head = String::from_utf8_lossy(&raw[..head_end]).to_string();
        let length = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        while raw.len() < head_end + length {
            let read = socket.read(&mut buffer).await.unwrap();
            assert!(read > 0, "peer closed before the request was complete");
            raw.extend_from_slice(&buffer[..read]);
        }
        (head, raw[head_end..head_end + length].to_vec())
    }

    #[tokio::test]
    async fn integration_streams_a_chunked_response_with_the_key_filled_in() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());

        let sink = RecordingSink::default();
        let bytes_received = sink.bytes_received.clone();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n",
                )
                .await
                .unwrap();
            for part in ["data: {\"a\":1}\n\n", "data: [DONE]\n\n"] {
                socket
                    .write_all(format!("{:x}\r\n{part}\r\n", part.len()).as_bytes())
                    .await
                    .unwrap();
                socket.flush().await.unwrap();
                tokio::time::timeout(Duration::from_secs(5), bytes_received.notified())
                    .await
                    .expect("response chunk was not delivered before the next chunk");
            }
            socket.write_all(b"0\r\n\r\n").await.unwrap();
            request
        });

        let mut secrets = Secrets::new();
        secrets.insert(
            "openai-compatible".into(),
            SecretEntry {
                value: "real-key".into(),
                origins: vec![origin.clone()],
            },
        );
        let prepared = prepare(
            Protocol::Http,
            &format!("{origin}/v1/chat/completions"),
            &[
                (
                    "authorization".into(),
                    "Bearer tyco-secret:openai-compatible".into(),
                ),
                ("content-type".into(), "application/json".into()),
            ],
            &secrets,
        )
        .unwrap();

        let client = crate::services::net::client_builder().build().unwrap();
        run_fetch(
            &client,
            parse_method("post").unwrap(),
            prepared,
            decode_body(Some("eyJzdHJlYW0iOnRydWV9")).unwrap(),
            &sink,
        )
        .await;

        let (head, body) = server.await.unwrap();
        assert!(head.starts_with("POST /v1/chat/completions HTTP/1.1"));
        assert!(head
            .to_ascii_lowercase()
            .contains("authorization: bearer real-key"));
        assert!(!head.contains("tyco-secret"));
        assert_eq!(body, b"{\"stream\":true}");

        let events = sink.take();
        let Recorded::Event(first) = &events[0] else {
            panic!("head first: {events:?}");
        };
        assert_eq!(first["type"], "head");
        assert_eq!(first["status"], 200);
        assert_eq!(first["statusText"], "OK");

        let text: Vec<u8> = events
            .iter()
            .filter_map(|event| match event {
                Recorded::Bytes(bytes) => Some(bytes.clone()),
                Recorded::Event(_) => None,
            })
            .flatten()
            .collect();
        assert_eq!(
            String::from_utf8(text).unwrap(),
            "data: {\"a\":1}\n\ndata: [DONE]\n\n"
        );
        assert_eq!(
            events.last(),
            Some(&Recorded::Event(serde_json::json!({ "type": "end" })))
        );
    }

    #[tokio::test]
    async fn integration_webhook_substitutes_secret_on_the_wire_and_redacts_the_response() {
        use crate::services::net::{authorization::NetworkPolicy, gateway, NetState};
        use crate::services::variables::{Builtins, VariableValues};
        use serde_json::json;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let config = json!({
            "variables": [{"id": "token", "name": "TOKEN", "isSecret": true}],
            "commands": [{"operationId": "webhook", "operationConfig": {
                "url": format!("{origin}/{{{{var:TOKEN}}}}"),
                "headers": {"authorization": "Bearer {{var:TOKEN}}"},
                "payloadTemplate": "{\"token\":\"{{var:TOKEN}}\"}"
            }}]
        });
        let values = VariableValues::of(
            &config,
            &Builtins {
                user_dir: "",
                device_id: "",
            },
        );
        let marker = "tyco-secret-marker-1234567890abcdef1234567890abcdef";
        let request = || {
            serde_json::from_value::<FetchRequest>(json!({
                "method": "post",
                "url": format!("{origin}/{marker}"),
                "headers": [
                    ["authorization", "Bearer tyco-secret:var.token"],
                    ["content-type", "application/json"]
                ],
                "body": base64::engine::general_purpose::STANDARD
                    .encode(format!(r#"{{"token":"{marker}"}}"#)),
                "purpose": "webhook",
                "urlSecrets": [{"marker": marker, "secretId": "var.token", "isJson": false}],
                "bodySecrets": [{"marker": marker, "secretId": "var.token", "isJson": true}]
            }))
            .unwrap()
        };
        let net = NetState::new().unwrap();
        let sink = RecordingSink::default();
        let error = gateway::fetch(
            &net,
            "main",
            NetworkPolicy::from_config(&config, &values),
            async { Ok(Secrets::new()) },
            request(),
            sink.clone(),
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("no value"));
        assert!(sink.take().is_empty());

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 13\r\nx-echo: fixture-token\r\n\r\nfixture-token")
                .await
                .unwrap();
            request
        });
        let mut secrets = Secrets::new();
        secrets.insert(
            "var.token".into(),
            SecretEntry {
                value: "fixture-token".into(),
                origins: vec![],
            },
        );
        gateway::fetch(
            &net,
            "main",
            NetworkPolicy::from_config(&config, &values),
            async { Ok(secrets) },
            request(),
            sink.clone(),
        )
        .await
        .unwrap();
        let (head, body) = tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
        assert!(head.starts_with("POST /fixture-token HTTP/1.1"));
        assert!(head
            .to_ascii_lowercase()
            .contains("authorization: bearer fixture-token"));
        assert_eq!(body, br#"{"token":"fixture-token"}"#);

        let events = tokio::time::timeout(Duration::from_secs(5), async {
            let mut events = Vec::new();
            loop {
                events.extend(sink.take());
                if events.last() == Some(&Recorded::Event(json!({"type": "end"}))) {
                    break events;
                }
                sink.event_received.notified().await;
            }
        })
        .await
        .expect("webhook response did not finish");
        assert!(!format!("{events:?}").contains("fixture-token"));
        let chunks: Vec<u8> = events
            .into_iter()
            .filter_map(|event| match event {
                Recorded::Bytes(bytes) => Some(bytes),
                Recorded::Event(_) => None,
            })
            .flatten()
            .collect();
        assert!(!chunks.is_empty());
        assert!(!String::from_utf8(chunks).unwrap().contains("fixture-token"));
    }

    #[tokio::test]
    async fn integration_reports_a_connection_failure_as_an_error_event() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);

        let prepared = prepare(
            Protocol::Http,
            &format!("http://{address}/"),
            &[],
            &Secrets::new(),
        )
        .unwrap();
        let sink = RecordingSink::default();
        run_fetch(
            &crate::services::net::client_builder().build().unwrap(),
            reqwest::Method::GET,
            prepared,
            None,
            &sink,
        )
        .await;

        let events = sink.take();
        assert_eq!(events.len(), 1);
        let Recorded::Event(event) = &events[0] else {
            panic!("{events:?}");
        };
        assert_eq!(event["type"], "error");
    }

    #[tokio::test]
    async fn integration_retries_once_on_401_when_retry_hook_provides_fresh_request() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                let (status, body) = if req.contains("Bearer fresh-token") {
                    ("200 OK", "ok")
                } else {
                    ("401 Unauthorized", "expired")
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let url = format!("http://{address}/models");
        let initial = prepare(
            Protocol::Http,
            &url,
            &[("authorization".into(), "Bearer stale-token".into())],
            &Secrets::new(),
        )
        .unwrap();
        let retry_url = url.clone();
        let retry: UnauthorizedRetry = Arc::new(move || {
            let retry_url = retry_url.clone();
            Box::pin(async move {
                prepare(
                    Protocol::Http,
                    &retry_url,
                    &[("authorization".into(), "Bearer fresh-token".into())],
                    &Secrets::new(),
                )
                .ok()
            })
        });
        let sink = RecordingSink::default();
        run_fetch_controlled_with_retry(
            &crate::services::net::client_builder().build().unwrap(),
            reqwest::Method::GET,
            initial,
            None,
            &sink,
            None,
            MAX_RESPONSE_BODY_BYTES,
            Some(retry),
        )
        .await;
        server.await.unwrap();

        let events = sink.take();
        assert!(events.iter().any(|event| matches!(
            event,
            Recorded::Event(value) if value["type"] == "head" && value["status"] == 200
        )));
        assert!(!events.iter().any(|event| matches!(
            event,
            Recorded::Event(value) if value["type"] == "head" && value["status"] == 401
        )));
    }

    #[test]
    fn validates_method_and_body() {
        assert_eq!(parse_method("get").unwrap(), reqwest::Method::GET);
        assert!(parse_method("GE T").is_err());
        assert_eq!(decode_body(None).unwrap(), None);
        assert!(decode_body(Some("***")).is_err());
    }
}
