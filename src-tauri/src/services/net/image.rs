//! Explicit user image downloads are public, credential-free requests.
use std::net::IpAddr;
use std::time::Duration;

use super::http::FetchRequest;
use super::request::{prepare, PreparedRequest, Protocol};
use crate::errors::AppError;
use crate::services::secrets::Secrets;

/// Limits of fetching an image a chat shows.
const DNS_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

fn is_public_address(address: IpAddr) -> bool {
    super::address::classify(address) == super::address::AddressClass::Public
}

fn validate_request(request: &FetchRequest) -> Result<PreparedRequest, AppError> {
    if request.method != "GET" || request.body.is_some() || !request.headers.is_empty() {
        return Err(AppError::InvalidInput(
            "Image requests must be credential-free GET requests".into(),
        ));
    }
    let prepared = prepare(Protocol::Http, &request.url, &[], &Secrets::new())?;
    if !prepared.url.username().is_empty()
        || prepared.url.password().is_some()
        || !matches!(prepared.url.port_or_known_default(), Some(80 | 443))
    {
        return Err(AppError::InvalidInput("Unsupported image URL".into()));
    }
    Ok(prepared)
}

pub async fn prepare_image(
    request: &FetchRequest,
) -> Result<(PreparedRequest, reqwest::Client), AppError> {
    let prepared = validate_request(request)?;
    let host = prepared
        .url
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("Image URL has no host".into()))?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port = prepared.url.port_or_known_default().unwrap_or(443);
    let addresses = super::address::resolve(host, port, DNS_TIMEOUT)
        .await
        .map_err(|error| AppError::InvalidInput(format!("Image host: {error}")))?;
    if addresses
        .iter()
        .any(|address| !is_public_address(address.ip()))
    {
        return Err(AppError::InvalidInput(
            "Image URLs must resolve to public addresses".into(),
        ));
    }
    // Pin the checked addresses to prevent DNS rebinding, and bypass ambient proxies.
    let client = super::client_builder()
        .no_proxy()
        .resolve_to_addrs(host, &addresses)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|error| AppError::Failed(format!("Image client: {error}")))?;
    Ok((prepared, client))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_private_reserved_and_mapped_addresses() {
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "198.18.0.1",
            "203.0.113.1",
            "224.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "2001:db8::1",
            "2002:7f00:1::",
        ] {
            assert!(!is_public_address(ip.parse().unwrap()), "{ip}");
        }
        assert!(is_public_address("8.8.8.8".parse().unwrap()));
        assert!(is_public_address("2606:4700::1111".parse().unwrap()));
    }
    #[test]
    fn rejects_credentials_headers_and_non_get_methods() {
        let mut request = FetchRequest {
            method: "GET".into(),
            url: "https://example.com/image.png".into(),
            headers: vec![],
            body: None,
            purpose: Some(crate::services::net::http::FetchPurpose::ChatImage),
            url_secrets: Vec::new(),
            body_secrets: Vec::new(),
        };
        assert!(validate_request(&request).is_ok());
        request
            .headers
            .push(("authorization".into(), "tyco-secret:google".into()));
        assert!(validate_request(&request).is_err());
        request.headers.clear();
        request.url = "https://user:password@example.com/image.png".into();
        assert!(validate_request(&request).is_err());
        request.url = "https://example.com/image.png?key=tyco-secret%3Agoogle".into();
        assert!(validate_request(&request).is_err());
        request.url = "https://example.com/image.png".into();
        request.method = "POST".into();
        assert!(validate_request(&request).is_err());
    }
}
