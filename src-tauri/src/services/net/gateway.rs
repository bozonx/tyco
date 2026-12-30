//! Request admission, authorization and task startup belong to the network service.
use super::{
    authorization::NetworkPolicy,
    http::{self, FetchRequest, UnauthorizedRetry},
    request::{fill_body_secrets, fill_url_secrets, request_origin, Protocol},
    response_redaction::RedactingSink,
    socket::{self, ConnectError, SocketRequest},
    EventSink, NetState,
};
use crate::errors::AppError;
use crate::services::secrets::Secrets;
use futures_util::future::Abortable;
use std::future::Future;
use tokio::sync::mpsc;

#[cfg(test)]
pub async fn fetch<S: EventSink>(
    net: &NetState,
    owner: &str,
    policy: NetworkPolicy,
    secret_snapshot: impl Future<Output = Result<Secrets, AppError>>,
    request: FetchRequest,
    sink: S,
) -> Result<u64, AppError> {
    fetch_with_retry(net, owner, policy, secret_snapshot, request, sink, None).await
}

pub async fn fetch_with_retry<S: EventSink>(
    net: &NetState,
    owner: &str,
    policy: NetworkPolicy,
    secret_snapshot: impl Future<Output = Result<Secrets, AppError>>,
    request: FetchRequest,
    sink: S,
    on_unauthorized: Option<UnauthorizedRetry>,
) -> Result<u64, AppError> {
    let has_secret_markers = !request.url_secrets.is_empty() || !request.body_secrets.is_empty();
    if has_secret_markers && request.purpose != Some(http::FetchPurpose::Webhook) {
        return Err(AppError::invalid_input(
            "Only a webhook takes secrets in its URL and body",
        ));
    }
    let (task, registration) = net.register_task(owner)?;
    let mut body = http::decode_body(request.body.as_deref())?;
    let is_webhook = request.purpose == Some(http::FetchPurpose::Webhook);
    // the secrets a webhook may send, hidden in its response
    let mut hidden_secrets = Vec::new();
    let (prepared, client) = if request.purpose == Some(http::FetchPurpose::ChatImage) {
        crate::services::net::image::prepare_image(&request).await?
    } else {
        let secrets = policy.bind_provider_secrets(secret_snapshot.await?);
        // the values of secret variables go to the webhooks that use them
        let secrets = if is_webhook {
            policy.bind_variable_secrets(secrets)
        } else {
            policy.bind_provider_secrets(secrets)
        };
        let prepared = if is_webhook {
            let url = fill_url_secrets(&request.url, &request.url_secrets, &secrets)?;
            let origin = request_origin(Protocol::Http, &url)?;
            hidden_secrets = secrets
                .values()
                .filter(|entry| entry.origins.contains(&origin))
                .map(|entry| entry.value.clone())
                .collect();
            let prepared = policy.prepare_webhook(&url, &request.headers, &secrets)?;
            body = fill_body_secrets(&url, body, &request.body_secrets, &secrets)?;
            prepared
        } else {
            policy.prepare(Protocol::Http, &request.url, &request.headers, &secrets)?
        };
        (prepared, net.client().clone())
    };
    let method = http::parse_method(&request.method)?;

    let id = task.id();
    let chunk_permits = task.response_chunk_permits();
    let response_limit_bytes = match request.purpose {
        Some(http::FetchPurpose::ChatImage) => http::MAX_CHAT_IMAGE_RESPONSE_BYTES,
        Some(http::FetchPurpose::Webhook) => http::MAX_WEBHOOK_RESPONSE_BYTES,
        None => http::MAX_RESPONSE_BODY_BYTES,
    };

    tauri::async_runtime::spawn(async move {
        if hidden_secrets.is_empty() {
            let run = http::run_fetch_controlled_with_retry(
                &client,
                method,
                prepared,
                body,
                &sink,
                Some(chunk_permits),
                response_limit_bytes,
                on_unauthorized,
            );
            let _ = Abortable::new(run, registration).await;
        } else {
            // the body is held until it ends, so it is not paced by the
            // webview; a webhook response is small
            let sink = RedactingSink::new(sink, hidden_secrets);
            let run = http::run_fetch_controlled_with_retry(
                &client,
                method,
                prepared,
                body,
                &sink,
                None,
                response_limit_bytes,
                on_unauthorized,
            );
            let _ = Abortable::new(run, registration).await;
        }
        drop(task);
    });

    Ok(id)
}

pub async fn open_socket<S: EventSink>(
    net: &NetState,
    owner: &str,
    policy: NetworkPolicy,
    secret_snapshot: impl Future<Output = Result<Secrets, AppError>>,
    request: SocketRequest,
    sink: S,
    on_unauthorized: Option<UnauthorizedRetry>,
) -> Result<u64, AppError> {
    let (task, registration) = net.register_task(owner)?;
    let secrets = policy.bind_provider_secrets(secret_snapshot.await?);
    let prepared = policy.prepare(
        Protocol::WebSocket,
        &request.url,
        &request.headers,
        &secrets,
    )?;
    let id = task.id();

    tauri::async_runtime::spawn(async move {
        let run = async {
            let connection = match socket::connect(&prepared, &request.protocols).await {
                Ok(connection) => connection,
                Err(ConnectError::Unauthorized(message)) => {
                    if let Some(retry) = on_unauthorized {
                        if let Some(next_prepared) = retry().await {
                            match socket::connect(&next_prepared, &request.protocols).await {
                                Ok(connection) => connection,
                                Err(error) => {
                                    sink.send_event(&socket::SocketEvent::Error {
                                        message: error.to_string(),
                                    });
                                    return;
                                }
                            }
                        } else {
                            sink.send_event(&socket::SocketEvent::Error { message });
                            return;
                        }
                    } else {
                        sink.send_event(&socket::SocketEvent::Error { message });
                        return;
                    }
                }
                Err(ConnectError::Other(message)) => {
                    sink.send_event(&socket::SocketEvent::Error { message });
                    return;
                }
            };
            let (sender, receiver) = mpsc::channel(socket::SOCKET_QUEUE_CAPACITY);
            if !task.register_socket(sender) {
                return;
            }
            if sink.send_event(&socket::SocketEvent::Open) {
                socket::run_socket(connection, receiver, &sink).await;
            }
        };
        let _ = Abortable::new(run, registration).await;
        drop(task);
    });

    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::background::StoppableService;
    struct Sink;
    impl EventSink for Sink {
        fn send_event<T: serde::Serialize>(&self, _: &T) -> bool {
            true
        }
        fn send_bytes(&self, _: Vec<u8>) -> bool {
            true
        }
    }
    fn request() -> FetchRequest {
        FetchRequest {
            method: "GET".into(),
            url: "https://example.com".into(),
            headers: Vec::new(),
            body: None,
            purpose: None,
            url_secrets: Vec::new(),
            body_secrets: Vec::new(),
        }
    }
    #[tokio::test]
    async fn failed_authorization_releases_admission_without_starting_a_request() {
        let net = NetState::new().unwrap();
        let result = fetch(
            &net,
            "main",
            NetworkPolicy::default(),
            async { Ok(Secrets::new()) },
            request(),
            Sink,
        )
        .await;
        assert!(matches!(result, Err(AppError::InvalidInput(_))));
        assert!(net.wait_until(std::time::Instant::now()));
    }
    #[tokio::test]
    async fn shutdown_rejects_work_before_accessing_the_keychain() {
        let net = NetState::new().unwrap();
        net.stop();
        let secrets = async { panic!("a stopping service must not access the keychain") };
        let result = fetch(
            &net,
            "main",
            NetworkPolicy::default(),
            secrets,
            request(),
            Sink,
        )
        .await;
        assert!(matches!(result, Err(AppError::ServiceUnavailable(_))));
    }
}
