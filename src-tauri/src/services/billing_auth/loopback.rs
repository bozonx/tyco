//! Ephemeral localhost HTTP listener for OAuth 2.0 loopback redirects (RFC 8252 §7.3).

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use url::Url;

use crate::errors::AppError;

const MAX_REQUEST_BYTES: usize = 8 * 1024;
const CALLBACK_PATH: &str = "/callback";

/// Constant-time string comparison for OAuth `state` validation.
fn constant_time_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

const HTML_SUCCESS: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>TyCo</title>\
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a}\
.card{max-width:420px;padding:28px 32px;border-radius:12px;background:#fff;box-shadow:0 4px 24px rgba(15,23,42,.08);text-align:center}\
h1{font-size:1.25rem;margin:0 0 8px}p{margin:0;color:#475569;line-height:1.5}</style></head>\
<body><div class=\"card\"><h1>Sign-in complete</h1><p>You can close this browser tab and return to TyCo.</p></div></body></html>";

const HTML_ERROR: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>TyCo</title>\
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a}\
.card{max-width:420px;padding:28px 32px;border-radius:12px;background:#fff;box-shadow:0 4px 24px rgba(15,23,42,.08);text-align:center}\
h1{font-size:1.25rem;margin:0 0 8px}p{margin:0;color:#475569;line-height:1.5}</style></head>\
<body><div class=\"card\"><h1>Sign-in failed</h1><p>Please return to TyCo and try again.</p></div></body></html>";

pub struct LoopbackServer {
    listener: TcpListener,
    port: u16,
}

impl LoopbackServer {
    /// Binds to `127.0.0.1:0` when `ports` is empty, otherwise tries each port in order.
    pub async fn bind(ports: &[u16]) -> Result<Self, AppError> {
        if ports.is_empty() {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|error| {
                AppError::ServiceUnavailable(format!("Could not start sign-in listener: {error}"))
            })?;
            let port = listener
                .local_addr()
                .map_err(|error| {
                    AppError::ServiceUnavailable(format!(
                        "Could not read sign-in listener port: {error}"
                    ))
                })?
                .port();
            return Ok(Self { listener, port });
        }

        let mut last_error = None;
        for port in ports {
            match TcpListener::bind(("127.0.0.1", *port)).await {
                Ok(listener) => {
                    return Ok(Self {
                        listener,
                        port: *port,
                    });
                }
                Err(error) => {
                    last_error = Some(error);
                }
            }
        }
        Err(AppError::ServiceUnavailable(format!(
            "Could not bind any configured sign-in callback port: {}",
            last_error
                .map(|error| error.to_string())
                .unwrap_or_else(|| String::from("no ports configured"))
        )))
    }

    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}{CALLBACK_PATH}", self.port)
    }

    /// Waits for a single OAuth callback matching `expected_state`, then drops the listener.
    pub async fn wait_for_callback(
        self,
        expected_state: &str,
        timeout: Duration,
        mut cancel: watch::Receiver<bool>,
    ) -> Result<String, AppError> {
        let deadline = tokio::time::Instant::now() + timeout;
        let listener = self.listener;

        loop {
            if *cancel.borrow() {
                return Err(AppError::Failed(String::from("Sign-in cancelled")));
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(AppError::ServiceUnavailable(String::from(
                    "Sign-in timed out",
                )));
            }

            let accept_result = tokio::select! {
                _ = tokio::time::sleep(remaining) => {
                    return Err(AppError::ServiceUnavailable(String::from("Sign-in timed out")));
                }
                changed = cancel.changed() => {
                    if changed.is_err() || *cancel.borrow() {
                        return Err(AppError::Failed(String::from("Sign-in cancelled")));
                    }
                    continue;
                }
                result = listener.accept() => result,
            };

            let (mut stream, _) = match accept_result {
                Ok(pair) => pair,
                Err(error) => {
                    return Err(AppError::ServiceUnavailable(format!(
                        "Could not accept sign-in callback: {error}"
                    )));
                }
            };

            let request_target = match read_request_target(&mut stream).await {
                Ok(Some(target)) => target,
                Ok(None) => {
                    let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                    continue;
                }
                Err(_) => {
                    continue;
                }
            };

            let full_url = match Url::parse(&format!("http://127.0.0.1{request_target}")) {
                Ok(url) => url,
                Err(_) => {
                    let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                    continue;
                }
            };

            if full_url.path() != CALLBACK_PATH {
                let _ = write_response(
                    &mut stream,
                    "404 Not Found",
                    "<!doctype html><html><body>Not found</body></html>",
                )
                .await;
                continue;
            }

            let mut code = None;
            let mut state = None;
            let mut oauth_error = None;
            let mut oauth_error_description = None;
            for (key, value) in full_url.query_pairs() {
                match key.as_ref() {
                    "code" => code = Some(value.into_owned()),
                    "state" => state = Some(value.into_owned()),
                    "error" => oauth_error = Some(value.into_owned()),
                    "error_description" => oauth_error_description = Some(value.into_owned()),
                    _ => {}
                }
            }

            if let Some(error_code) = oauth_error {
                let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                let detail = oauth_error_description
                    .filter(|text| !text.trim().is_empty())
                    .map(|text| format!(": {text}"))
                    .unwrap_or_default();
                return Err(AppError::InvalidInput(format!(
                    "Authorization failed ({error_code}){detail}"
                )));
            }

            let Some(received_state) = state else {
                let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                return Err(AppError::InvalidInput(String::from(
                    "Authorization callback is missing state",
                )));
            };
            if !constant_time_eq(expected_state, &received_state) {
                let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                return Err(AppError::InvalidInput(String::from(
                    "Authorization callback state mismatch",
                )));
            }

            let Some(auth_code) = code.filter(|value| !value.trim().is_empty()) else {
                let _ = write_response(&mut stream, "400 Bad Request", HTML_ERROR).await;
                return Err(AppError::InvalidInput(String::from(
                    "Authorization callback is missing code",
                )));
            };

            let _ = write_response(&mut stream, "200 OK", HTML_SUCCESS).await;
            drop(stream);
            drop(listener);
            return Ok(auth_code);
        }
    }
}

async fn read_request_target(stream: &mut TcpStream) -> std::io::Result<Option<String>> {
    let mut buf = vec![0u8; MAX_REQUEST_BYTES];
    let mut read = 0usize;
    loop {
        if read == buf.len() {
            return Ok(None);
        }
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf[read..]))
            .await
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "read timeout"))??;
        if n == 0 {
            break;
        }
        read += n;
        if buf[..read].windows(2).any(|w| w == b"\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf[..read]);
    let first_line = text.lines().next().unwrap_or_default();
    let mut parts = first_line.split_whitespace();
    let method = parts.next();
    let target = parts.next();
    if method != Some("GET") {
        return Ok(None);
    }
    Ok(target.map(str::to_owned))
}

async fn write_response(stream: &mut TcpStream, status: &str, body: &str) -> std::io::Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\n\
Content-Type: text/html; charset=utf-8\r\n\
Content-Length: {}\r\n\
Cache-Control: no-store\r\n\
Connection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn send_get(addr: &str, target: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let req = format!("GET {target} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut buf = String::new();
        stream.read_to_string(&mut buf).await.unwrap();
        buf
    }

    #[test]
    fn constant_time_eq_compares_bytes_accurately() {
        assert!(constant_time_eq("abc123", "abc123"));
        assert!(!constant_time_eq("abc123", "abc124"));
        assert!(!constant_time_eq("abc", "abcd"));
    }

    #[tokio::test]
    async fn integration_loopback_ignores_favicon_and_returns_code() {
        let server = LoopbackServer::bind(&[]).await.unwrap();
        let redirect_uri = server.redirect_uri();
        let addr = Url::parse(&redirect_uri)
            .unwrap()
            .socket_addrs(|| None)
            .unwrap()[0]
            .to_string();
        let (_tx, rx) = watch::channel(false);

        let task = tokio::spawn(async move {
            server
                .wait_for_callback("expected-state", Duration::from_secs(5), rx)
                .await
        });

        let favicon = send_get(&addr, "/favicon.ico").await;
        assert!(favicon.starts_with("HTTP/1.1 404"));

        let ok = send_get(&addr, "/callback?code=auth-code-123&state=expected-state").await;
        assert!(ok.starts_with("HTTP/1.1 200"));
        assert_eq!(task.await.unwrap().unwrap(), "auth-code-123");
    }

    #[tokio::test]
    async fn integration_loopback_rejects_state_mismatch() {
        let server = LoopbackServer::bind(&[]).await.unwrap();
        let addr = Url::parse(&server.redirect_uri())
            .unwrap()
            .socket_addrs(|| None)
            .unwrap()[0]
            .to_string();
        let (_tx, rx) = watch::channel(false);

        let task = tokio::spawn(async move {
            server
                .wait_for_callback("good-state", Duration::from_secs(5), rx)
                .await
        });

        let resp = send_get(&addr, "/callback?code=abc&state=wrong-state").await;
        assert!(resp.starts_with("HTTP/1.1 400"));
        assert!(matches!(
            task.await.unwrap(),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[tokio::test]
    async fn integration_loopback_honors_cancel_signal() {
        let server = LoopbackServer::bind(&[]).await.unwrap();
        let (tx, rx) = watch::channel(false);
        let task = tokio::spawn(async move {
            server
                .wait_for_callback("state", Duration::from_secs(30), rx)
                .await
        });
        tx.send(true).unwrap();
        assert!(matches!(task.await.unwrap(), Err(AppError::Failed(_))));
    }
}
