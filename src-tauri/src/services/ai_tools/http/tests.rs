use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn request(method: &str, url: &str) -> HttpToolRequest {
    HttpToolRequest {
        method: method.into(),
        url: url.into(),
        headers: None,
        json: None,
        body: None,
        timeout_seconds: None,
    }
}

/// A command allowed to reach this computer, with the secret variables
/// `TOKEN` and `KEY` granted for it.
fn config(port: u16) -> Value {
    let origin = format!("http://127.0.0.1:{port}");
    json!({
        "variables": [
            { "id": "tok", "name": "TOKEN", "isSecret": true },
            { "id": "key", "name": "KEY", "isSecret": true }
        ],
        "tools": { "httpLocal": { "commands": { "cmd": {
            "access": { "loopback": "allow" }
        } } } },
        "commands": [{ "id": "cmd", "operationId": "core.aiTask", "operationConfig": {
            "tools": [{ "sourceKind": "core", "sourceId": "http", "toolName": "http_request" }],
            "http": { "secretVariables": [
                { "variableId": "tok", "origin": origin },
                { "variableId": "key", "origin": origin }
            ] }
        } }]
    })
}

/// A call sending `TOKEN` as a bearer token.
fn with_token(mut call: HttpToolRequest) -> HttpToolRequest {
    call.headers = Some(BTreeMap::from([(
        "Authorization".into(),
        "Bearer {{var:TOKEN}}".into(),
    )]));
    call
}

/// The values of the variables by name.
fn values(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

fn command() -> ToolCallContext {
    ToolCallContext::AiCommand {
        command_id: "cmd".into(),
    }
}

fn policy(config: &Value) -> HttpContextPolicy {
    HttpContextPolicy::of(&command(), config, None).unwrap()
}

fn has_all(_: &str) -> bool {
    true
}

#[test]
fn validates_method_scheme_body_and_timeout() {
    assert!(validate(&request("GET", "https://api.example.com/x")).is_ok());
    assert!(validate(&request("get", "https://api.example.com/x")).is_ok());
    assert!(validate(&request("OPTIONS", "https://api.example.com")).is_err());
    assert!(validate(&request("GET", "ftp://example.com")).is_err());
    assert!(validate(&request("GET", "https://user:pw@example.com")).is_err());
    let mut both = request("POST", "https://api.example.com");
    both.json = Some(json!({ "a": 1 }));
    both.body = Some("x".into());
    assert!(validate(&both).is_err());
    let mut get_body = request("GET", "https://api.example.com");
    get_body.body = Some("x".into());
    assert!(validate(&get_body).is_err());
    let mut large = request("POST", "https://api.example.com");
    large.body = Some("x".repeat(MAX_REQUEST_BODY_BYTES + 1));
    assert!(validate(&large).is_err());
    for timeout in [0, 121] {
        let mut slow = request("GET", "https://api.example.com");
        slow.timeout_seconds = Some(timeout);
        assert!(validate(&slow).is_err());
    }
}

#[test]
fn json_sets_its_content_type_unless_a_header_does() {
    let mut call = request("POST", "https://api.example.com");
    call.json = Some(json!({ "name": "x" }));
    let validated = validate(&call).unwrap();
    assert!(validated
        .headers
        .contains(&("Content-Type".into(), "application/json".into())));
    call.headers = Some(BTreeMap::from([(
        "content-type".into(),
        "application/vnd.api+json".into(),
    )]));
    let validated = validate(&call).unwrap();
    assert_eq!(validated.headers.len(), 1);
    let mut text = request("POST", "https://api.example.com");
    text.body = Some("plain".into());
    assert!(validate(&text).unwrap().headers.is_empty());
}

#[test]
fn refuses_hop_by_hop_cookie_proxy_and_encoding_headers() {
    for name in [
        "Cookie",
        "Proxy-Authorization",
        "Connection",
        "Accept-Encoding",
        "host",
    ] {
        let mut call = request("GET", "https://api.example.com");
        call.headers = Some(BTreeMap::from([
            (name.into(), "x".into()),
            ("Accept".into(), "application/json".into()),
        ]));
        let error = validate(&call).unwrap_err();
        assert!(
            error.to_string().contains("cannot be set"),
            "{name}: {error}"
        );
    }
    let mut call = request("GET", "https://api.example.com");
    call.headers = Some(BTreeMap::from([("X-A".into(), "a\r\nb".into())]));
    assert!(validate(&call).is_err());
}

#[test]
fn refuses_a_header_given_twice_in_another_case() {
    let mut call = request("GET", "https://api.example.com");
    call.headers = Some(BTreeMap::from([
        ("Authorization".into(), "a".into()),
        ("authorization".into(), "b".into()),
    ]));
    assert!(validate(&call)
        .unwrap_err()
        .to_string()
        .contains("more than once"));
}

#[test]
fn an_explicit_null_json_is_a_body() {
    let call: HttpToolRequest = serde_json::from_value(json!({
        "method": "POST", "url": "https://api.example.com", "json": null
    }))
    .unwrap();
    assert_eq!(call.json, Some(Value::Null));
    assert_eq!(validate(&call).unwrap().body.as_deref(), Some(&b"null"[..]));
    let call: HttpToolRequest = serde_json::from_value(json!({
        "method": "POST", "url": "https://api.example.com"
    }))
    .unwrap();
    assert_eq!(call.json, None);
}

#[test]
fn rejects_secret_references_in_raw_fields() {
    let mut header = request("GET", "https://api.example.com");
    header.headers = Some(BTreeMap::from([(
        "Authorization".into(),
        "tyco-secret:var.tok".into(),
    )]));
    assert!(validate(&header).is_err());
    assert!(validate(&request(
        "GET",
        "https://api.example.com/?k=tyco-secret%3Avar.tok"
    ))
    .is_err());
    let mut json_body = request("POST", "https://api.example.com");
    json_body.json = Some(json!({ "nested": ["tyco-secret:var.tok"] }));
    assert!(validate(&json_body).is_err());
    let mut body = request("POST", "https://api.example.com");
    body.body = Some("TYCO-SECRET:x".into());
    assert!(validate(&body).is_err());
}

#[test]
fn variables_go_only_into_header_values() {
    let mut url = request("GET", "https://api.example.com/?key={{var:TOKEN}}");
    assert!(validate(&url).is_err());
    url.url = "https://api.example.com/".into();
    url.headers = Some(BTreeMap::from([("X-{{var:TOKEN}}".into(), "a".into())]));
    assert!(validate(&url).is_err());
    let mut json_body = request("POST", "https://api.example.com");
    json_body.json = Some(json!({ "key": "{{var:TOKEN}}" }));
    assert!(validate(&json_body).is_err());
    let mut body = request("POST", "https://api.example.com");
    body.body = Some("key={{var:TOKEN}}".into());
    assert!(validate(&body).is_err());
    let mut header = request("GET", "https://api.example.com");
    header.headers = Some(BTreeMap::from([
        ("Authorization".into(), "Bearer {{var:TOKEN}}".into()),
        ("X-Pair".into(), "{{var:KEY}}:{{var:TOKEN}}".into()),
    ]));
    assert_eq!(
        validate(&header).unwrap().secret_variables,
        ["TOKEN", "KEY"]
    );
}

#[test]
fn a_secret_variable_needs_its_grant_its_site_and_its_value() {
    let config = config(8080);
    let granted = policy(&config);
    let call = with_token(request("GET", "http://127.0.0.1:8080/me"));
    let validated = validate(&call).unwrap();
    let secrets = check(
        &granted,
        &config,
        &validated,
        AddressClass::Loopback,
        &has_all,
    )
    .unwrap();
    assert_eq!(secrets.len(), 1);
    assert_eq!(secrets[0].variable_id, "tok");
    // no value on this device
    assert!(matches!(
        check(
            &granted,
            &config,
            &validated,
            AddressClass::Loopback,
            &|_| false
        ),
        Err(AppError::VariableNotSet(_))
    ));
    // another origin is not the site of the variable
    let mut other = call.clone();
    other.url = "http://127.0.0.1:9090/me".into();
    let other = validate(&other).unwrap();
    assert!(check(&granted, &config, &other, AddressClass::Loopback, &has_all).is_err());
    // not granted to this command
    let mut ungranted = config.clone();
    ungranted["commands"][0]["operationConfig"]["http"]["secretVariables"] =
        json!([{ "variableId": "key", "origin": "http://127.0.0.1:8080" }]);
    assert!(check(
        &policy(&ungranted),
        &ungranted,
        &validated,
        AddressClass::Loopback,
        &has_all
    )
    .is_err());
}

#[test]
fn the_card_obscures_sensitive_values_and_names_the_variables() {
    let config = config(8080);
    let mut call = request("POST", "http://127.0.0.1:8080/items");
    call.headers = Some(BTreeMap::from([
        ("Authorization".into(), "Bearer {{var:TOKEN}}".into()),
        ("X-Api-Key".into(), "raw".into()),
        ("Accept".into(), "*/*".into()),
    ]));
    call.json = Some(json!({ "name": "n" }));
    let validated = validate(&call).unwrap();
    let secrets = check(
        &policy(&config),
        &config,
        &validated,
        AddressClass::Loopback,
        &has_all,
    )
    .unwrap();
    let prepared = PreparedHttpCall {
        context: command(),
        request: validated,
        class: AddressClass::Loopback,
        secrets,
        created: Instant::now(),
    };
    let info = prepared_info("h", &prepared);
    assert!(!info.is_encrypted);
    assert!(info
        .headers
        .contains(&("X-Api-Key".into(), "••••••".into())));
    assert!(info.headers.contains(&("Accept".into(), "*/*".into())));
    assert!(info
        .headers
        .contains(&("Authorization".into(), "Bearer {{var:TOKEN}}".into())));
    assert_eq!(info.secret_variables, ["TOKEN"]);
    assert_eq!(info.body_preview.as_deref(), Some("{\"name\":\"n\"}"));
}

#[tokio::test]
async fn a_handle_is_single_use_and_bound_to_its_context() {
    let config = config(8080);
    let runs = HttpRuns::default();
    let info = runs
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "http://127.0.0.1:8080/"),
            AddressClass::Loopback,
            &has_all,
        )
        .unwrap();
    assert_eq!(info.address_class, AddressClass::Loopback);
    let other = ToolCallContext::AiCommand {
        command_id: "other".into(),
    };
    assert!(runs.take(&info.handle, &other).is_err());
    // refused in another context, it is gone: no replay either
    assert!(runs.take(&info.handle, &command()).is_err());

    let info = runs
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "http://127.0.0.1:8080/"),
            AddressClass::Loopback,
            &has_all,
        )
        .unwrap();
    assert!(runs.take(&info.handle, &command()).is_ok());
    assert!(matches!(
        runs.take(&info.handle, &command()),
        Err(AppError::Stale(_))
    ));
}

#[tokio::test]
async fn an_approval_for_another_class_is_refused() {
    let config = config(8080);
    let error = HttpRuns::default()
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "http://127.0.0.1:8080/"),
            AddressClass::Public,
            &has_all,
        )
        .unwrap_err();
    assert!(
        matches!(&error, AppError::Stale(message) if message.starts_with("addressClassChanged"))
    );
}

#[tokio::test]
async fn a_blocked_address_is_refused_before_any_connection() {
    let config = config(8080);
    let error = HttpRuns::default()
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "http://169.254.169.254/latest/meta-data"),
            AddressClass::Blocked,
            &has_all,
        )
        .unwrap_err();
    assert!(matches!(error, AppError::PermissionDenied(_)));
}

#[test]
fn a_revoked_grant_or_a_changed_site_is_refused_at_execution() {
    let config = config(8080);
    let call = with_token(request("GET", "http://127.0.0.1:8080/"));
    let validated = validate(&call).unwrap();
    let secrets = check(
        &policy(&config),
        &config,
        &validated,
        AddressClass::Loopback,
        &has_all,
    )
    .unwrap();
    let prepared = PreparedHttpCall {
        context: command(),
        request: validated,
        class: AddressClass::Loopback,
        secrets,
        created: Instant::now(),
    };
    assert!(recheck(&prepared, &policy(&config), &config, &has_all).is_ok());
    let mut revoked = config.clone();
    revoked["commands"][0]["operationConfig"]["http"]["secretVariables"] = json!([]);
    assert!(recheck(&prepared, &policy(&revoked), &revoked, &has_all).is_err());
    let mut moved = config.clone();
    moved["commands"][0]["operationConfig"]["http"]["secretVariables"][0]["origin"] =
        json!("https://elsewhere.example.com");
    assert!(recheck(&prepared, &policy(&moved), &moved, &has_all).is_err());
}

#[test]
fn redacts_the_secrets_also_at_a_size_boundary() {
    let secrets = ["s3cr3t-value", "other-key"];
    assert_eq!(
        redact("token s3cr3t-value and s3cr3t-value, other-key", &secrets),
        "token [REDACTED] and [REDACTED], [REDACTED]"
    );
    assert_eq!(redact("short ab", &["ab"]), "short ab");
    // a secret holding another is hidden whole
    assert_eq!(
        redact("x abcd-long y", &["abcd", "abcd-long"]),
        "x [REDACTED] y"
    );
    let mut cut = String::from("data s3cr3t-");
    trim_secret_start(&mut cut, &secrets);
    assert_eq!(cut, "data [REDACTED]");
    let mut whole = String::from("no secret here");
    trim_secret_start(&mut whole, &secrets);
    assert_eq!(whole, "no secret here");
}

#[test]
fn tells_text_bodies_and_redirects_that_keep_the_method() {
    for kind in [
        "text/html; charset=utf-8",
        "application/json",
        "application/problem+json",
        "application/atom+xml",
        "application/x-www-form-urlencoded",
        "application/javascript",
    ] {
        assert!(is_text_type(kind), "{kind}");
    }
    assert!(!is_text_type("image/png"));
    assert!(!is_text_type("application/octet-stream"));
    assert!(keeps_method(301, "GET"));
    assert!(keeps_method(303, "HEAD"));
    assert!(keeps_method(307, "POST"));
    assert!(keeps_method(308, "PUT"));
    assert!(!keeps_method(302, "POST"));
    assert!(!keeps_method(303, "POST"));
    assert_eq!(cut_to_chars("héllo", 2), ("hé".to_string(), true));
    assert_eq!(cut_to_chars("hi", 5), ("hi".to_string(), false));
}

/// A server on this computer answering each connection with the response
/// `respond` gives for its request line; counts the connections.
async fn serve(
    respond: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static,
) -> (u16, Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let count = Arc::new(AtomicUsize::new(0));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let respond = Arc::new(respond);
    let (counter, seen) = (count.clone(), requests.clone());
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            counter.fetch_add(1, Ordering::SeqCst);
            let respond = respond.clone();
            let seen = seen.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0; 16 * 1024];
                let read = socket.read(&mut buffer).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&buffer[..read]).to_string();
                seen.locked().push(text.clone());
                let line = text.lines().next().unwrap_or_default().to_string();
                let _ = socket.write_all(&respond(&line)).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (port, count, requests)
}

fn response(status: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
    let mut text = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (name, value) in headers {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    text.push_str("\r\n");
    let mut bytes = text.into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

/// Sends a call prepared by `prepare_local` to this computer.
async fn send_local(
    call: PreparedHttpCall,
    values: BTreeMap<String, String>,
    output_limit_characters: usize,
) -> Result<HttpToolOutput, AppError> {
    let destination = Destination {
        addresses: vec![SocketAddr::from(([127, 0, 0, 1], call.request.port))],
        class: AddressClass::Loopback,
    };
    send(call, destination, values, output_limit_characters).await
}

fn prepare_local(
    runs: &HttpRuns,
    port: u16,
    call: HttpToolRequest,
) -> Result<PreparedHttpCall, AppError> {
    let config = config(port);
    let info = runs.prepare(
        command(),
        &policy(&config),
        &config,
        &call,
        AddressClass::Loopback,
        &has_all,
    )?;
    runs.take(&info.handle, &command())
}

#[tokio::test]
async fn integration_http_sends_the_secret_variables_and_redacts_them() {
    let (port, count, requests) = serve(|_| {
        response(
            "200 OK",
            &[
                ("Content-Type", "application/json"),
                ("Set-Cookie", "a=b"),
                ("X-RateLimit-Remaining", "9"),
            ],
            br#"{"echo":"top-secret-1"}"#,
        )
    })
    .await;
    let runs = HttpRuns::default();
    let mut call = with_token(request("GET", &format!("http://127.0.0.1:{port}/me")));
    call.headers
        .as_mut()
        .unwrap()
        .insert("X-Key".into(), "{{var:KEY}}".into());
    let prepared = prepare_local(&runs, port, call).unwrap();
    // preparing connects nowhere
    assert_eq!(count.load(Ordering::SeqCst), 0);
    let output = send_local(
        prepared,
        values(&[("TOKEN", "top-secret-1"), ("KEY", "second-key")]),
        1000,
    )
    .await
    .unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert_eq!(output.status, 200);
    assert_eq!(output.body.as_deref(), Some(r#"{"echo":"[REDACTED]"}"#));
    assert!(output.is_sensitive);
    assert!(!output.headers.contains_key("set-cookie"));
    assert_eq!(
        output
            .headers
            .get("x-ratelimit-remaining")
            .map(String::as_str),
        Some("9")
    );
    let sent = requests.locked()[0].to_ascii_lowercase();
    assert!(sent.contains("authorization: bearer top-secret-1"));
    assert!(sent.contains("x-key: second-key"));
}

#[tokio::test]
async fn integration_http_refuses_a_value_too_short_to_hide() {
    let (port, count, _) = serve(|_| response("200 OK", &[], b"")).await;
    let runs = HttpRuns::default();
    let call = with_token(request("GET", &format!("http://127.0.0.1:{port}/")));
    let prepared = prepare_local(&runs, port, call).unwrap();
    assert!(send_local(prepared, values(&[("TOKEN", "abc")]), 100)
        .await
        .is_err());
    assert_eq!(count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn integration_http_follows_same_origin_redirects_only() {
    let (port, count, _) = serve(move |line| {
        if line.starts_with("GET /old") {
            response("301 Moved", &[("Location", "/new")], b"")
        } else if line.starts_with("GET /new") {
            response("200 OK", &[("Content-Type", "text/plain")], b"moved here")
        } else if line.starts_with("POST /post") {
            response("302 Found", &[("Location", "/new")], b"")
        } else {
            response(
                "302 Found",
                &[("Location", "https://other.example.com/x?y=1")],
                b"",
            )
        }
    })
    .await;
    let runs = HttpRuns::default();
    let base = format!("http://127.0.0.1:{port}");
    let output = send_local(
        prepare_local(&runs, port, request("GET", &format!("{base}/old"))).unwrap(),
        BTreeMap::new(),
        1000,
    )
    .await
    .unwrap();
    assert_eq!(
        (output.status, output.body.as_deref()),
        (200, Some("moved here"))
    );
    assert!(!output.is_truncated);

    // a POST that a 302 would turn into a GET is returned as it is
    let mut post = request("POST", &format!("{base}/post"));
    post.body = Some("x".into());
    let output = send_local(
        prepare_local(&runs, port, post).unwrap(),
        BTreeMap::new(),
        1000,
    )
    .await
    .unwrap();
    assert_eq!(output.status, 302);
    assert_eq!(output.headers.get("location"), Some(&format!("{base}/new")));

    // another origin is returned, never followed
    let before = count.load(Ordering::SeqCst);
    let output = send_local(
        prepare_local(&runs, port, request("GET", &format!("{base}/away"))).unwrap(),
        BTreeMap::new(),
        1000,
    )
    .await
    .unwrap();
    assert_eq!(output.status, 302);
    assert_eq!(
        output.headers.get("location").map(String::as_str),
        Some("https://other.example.com/x?y=1")
    );
    assert_eq!(count.load(Ordering::SeqCst), before + 1);
}

#[tokio::test]
async fn integration_http_caps_the_response_and_cuts_the_output() {
    let body = vec![b'a'; MAX_RESPONSE_BYTES + 1024];
    let (port, _, _) =
        serve(move |_| response("200 OK", &[("Content-Type", "text/plain")], &body)).await;
    let runs = HttpRuns::default();
    let output = send_local(
        prepare_local(
            &runs,
            port,
            request("GET", &format!("http://127.0.0.1:{port}/")),
        )
        .unwrap(),
        BTreeMap::new(),
        100,
    )
    .await
    .unwrap();
    assert_eq!(output.body_bytes, MAX_RESPONSE_BYTES as u64);
    assert_eq!(output.body.as_deref().map(str::len), Some(100));
    assert!(output.is_truncated);
}

#[tokio::test]
async fn integration_http_reports_an_error_status_and_a_binary_body() {
    let (port, _, _) = serve(|line| {
        if line.contains("/missing") {
            response(
                "404 Not Found",
                &[("Content-Type", "application/json")],
                br#"{"error":"nope"}"#,
            )
        } else {
            response(
                "200 OK",
                &[("Content-Type", "image/png")],
                &[0x89, 0x50, 0x4e, 0x47],
            )
        }
    })
    .await;
    let runs = HttpRuns::default();
    let base = format!("http://127.0.0.1:{port}");
    let missing = send_local(
        prepare_local(&runs, port, request("GET", &format!("{base}/missing"))).unwrap(),
        BTreeMap::new(),
        1000,
    )
    .await
    .unwrap();
    assert_eq!(missing.status, 404);
    assert_eq!(missing.body.as_deref(), Some(r#"{"error":"nope"}"#));
    let image = send_local(
        prepare_local(&runs, port, request("GET", &format!("{base}/img"))).unwrap(),
        BTreeMap::new(),
        1000,
    )
    .await
    .unwrap();
    assert!(image.is_binary);
    assert_eq!(image.body, None);
    assert_eq!(image.body_bytes, 4);
}

#[tokio::test]
async fn integration_http_times_out_and_cancels() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((socket, _)) = listener.accept().await {
            held.push(socket);
        }
    });
    let runs = Arc::new(HttpRuns::default());
    let mut slow = request("GET", &format!("http://127.0.0.1:{port}/"));
    slow.timeout_seconds = Some(1);
    let prepared = prepare_local(&runs, port, slow).unwrap();
    let started = Instant::now();
    let error = send_local(prepared, BTreeMap::new(), 100)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("timed out"));
    assert!(started.elapsed() < Duration::from_secs(5));

    let prepared = prepare_local(
        &runs,
        port,
        request("GET", &format!("http://127.0.0.1:{port}/")),
    )
    .unwrap();
    let cancelling = runs.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        cancelling.cancel("main", "r1");
    });
    let error = runs
        .run(
            "main",
            Some("r1"),
            send_local(prepared, BTreeMap::new(), 100),
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("cancelled"));
}

#[tokio::test]
async fn integration_http_refuses_a_call_whose_access_is_off_without_connecting() {
    let (port, count, _) = serve(|_| response("200 OK", &[], b"")).await;
    let mut config = config(port);
    config["tools"]["httpLocal"]["commands"]["cmd"]["access"]["loopback"] = json!("off");
    let mut call = request("DELETE", &format!("http://127.0.0.1:{port}/x"));
    call.body = None;
    let result = HttpRuns::default().prepare(
        command(),
        &policy(&config),
        &config,
        &call,
        AddressClass::Loopback,
        &has_all,
    );
    assert!(matches!(result, Err(AppError::PermissionDenied(_))));
    assert_eq!(count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn preparing_a_name_resolves_nothing_and_takes_the_assumed_class() {
    let config = config(8080);
    // a name that would fail to resolve: preparing does not try
    let info = HttpRuns::default()
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "http://unresolvable.invalid:8080/"),
            AddressClass::Loopback,
            &has_all,
        )
        .unwrap();
    assert_eq!(info.address_class, AddressClass::Loopback);
}

#[tokio::test]
async fn a_name_off_for_its_assumed_class_is_refused_before_resolving() {
    let config = config(8080);
    // internet access is off for a command by default
    let error = HttpRuns::default()
        .prepare(
            command(),
            &policy(&config),
            &config,
            &request("GET", "https://unresolvable.invalid/"),
            AddressClass::Public,
            &has_all,
        )
        .unwrap_err();
    assert!(matches!(error, AppError::PermissionDenied(_)));
}

/// A profile with the tool on by default.
fn chat_profile() -> crate::services::ai_workspace::AiProfile {
    serde_json::from_value(json!({
        "id": "p", "name": "Profile", "createdAt": 1, "updatedAt": 1
    }))
    .unwrap()
}

fn prepared_for(context: ToolCallContext, url: &str, class: AddressClass) -> PreparedHttpCall {
    PreparedHttpCall {
        context,
        request: validate(&request("GET", url)).unwrap(),
        class,
        secrets: Vec::new(),
        created: Instant::now(),
    }
}

#[tokio::test]
async fn another_class_on_resolution_asks_again_in_a_chat_and_follows_the_access_in_a_command() {
    // a command: the access of the actual class decides
    let config = config(8080);
    let call = prepared_for(command(), "http://localhost:8080/", AddressClass::Public);
    let (_, class) = resolve(&call, &policy(&config)).await.unwrap();
    assert_eq!(class, AddressClass::Loopback);
    let mut off = config.clone();
    off["tools"]["httpLocal"]["commands"]["cmd"]["access"]["loopback"] = json!("off");
    assert!(matches!(
        resolve(&call, &policy(&off)).await,
        Err(AppError::PermissionDenied(_))
    ));

    // a profile chat: the approval was for another class, so it asks again
    let profile_policy = HttpContextPolicy::of(
        &ToolCallContext::Profile {
            profile_id: "p".into(),
        },
        &json!({}),
        Some(&chat_profile()),
    )
    .unwrap();
    let call = prepared_for(
        ToolCallContext::Profile {
            profile_id: "p".into(),
        },
        "http://localhost:8080/",
        AddressClass::Public,
    );
    let error = resolve(&call, &profile_policy).await.unwrap_err();
    assert!(error.to_string().starts_with(CLASS_CHANGED), "{error}");
}

#[tokio::test]
async fn a_cancel_before_the_run_starts_ends_it_and_run_ids_are_per_window() {
    let runs = HttpRuns::default();
    assert!(!runs.cancel("main", "r1"));
    let started = Arc::new(AtomicUsize::new(0));
    let counter = started.clone();
    let result = runs
        .run("main", Some("r1"), async move {
            counter.fetch_add(1, Ordering::SeqCst);
            Ok::<_, AppError>(())
        })
        .await;
    assert!(result.unwrap_err().to_string().contains("cancelled"));
    assert_eq!(started.load(Ordering::SeqCst), 0);
    // the cancel was used up, and another window's id is another run
    assert!(runs
        .run("main", Some("r1"), async { Ok::<_, AppError>(()) })
        .await
        .is_ok());
    assert!(!runs.cancel("quick", "r2"));
    assert!(runs
        .run("main", Some("r2"), async { Ok::<_, AppError>(()) })
        .await
        .is_ok());
}

#[tokio::test]
async fn integration_http_does_not_keep_a_binary_body_of_unknown_length() {
    let (port, _, _) = serve(|_| {
        b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\nabcdef".to_vec()
    })
    .await;
    let runs = HttpRuns::default();
    let output = send_local(
        prepare_local(
            &runs,
            port,
            request("GET", &format!("http://127.0.0.1:{port}/")),
        )
        .unwrap(),
        BTreeMap::new(),
        100,
    )
    .await
    .unwrap();
    assert!(output.is_binary);
    assert_eq!(output.body_bytes, 6);
    assert!(!output.is_truncated);
}
