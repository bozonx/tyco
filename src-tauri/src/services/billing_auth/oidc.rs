//! OIDC discovery, authorization URL construction, token exchange, refresh and revocation.

use serde::Deserialize;
use url::Url;

use crate::errors::AppError;

use super::BillingAuthConfig;

#[derive(Debug, Clone, Deserialize)]
pub struct OidcDiscovery {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub revocation_endpoint: Option<String>,
    #[allow(dead_code)]
    pub userinfo_endpoint: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    #[allow(dead_code)]
    pub token_type: Option<String>,
    #[allow(dead_code)]
    pub id_token: Option<String>,
}

#[derive(Debug)]
pub enum TokenError {
    /// The IdP rejected the grant (expired/revoked refresh token, etc.).
    InvalidGrant(String),
    Other(AppError),
}

impl From<TokenError> for AppError {
    fn from(value: TokenError) -> Self {
        match value {
            TokenError::InvalidGrant(message) => AppError::InvalidInput(message),
            TokenError::Other(error) => error,
        }
    }
}

pub async fn discover(client: &reqwest::Client, issuer: &str) -> Result<OidcDiscovery, AppError> {
    let base = issuer.trim_end_matches('/');
    let url = format!("{base}/.well-known/openid-configuration");
    let response = client.get(&url).send().await.map_err(|error| {
        AppError::ServiceUnavailable(format!("Could not reach sign-in server: {error}"))
    })?;
    if !response.status().is_success() {
        return Err(AppError::ServiceUnavailable(format!(
            "Sign-in server discovery failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    let body = response.text().await.map_err(|error| {
        AppError::ServiceUnavailable(format!("Could not read discovery document: {error}"))
    })?;
    let discovery = serde_json::from_str::<OidcDiscovery>(&body).map_err(|error| {
        AppError::ServiceUnavailable(format!("Invalid discovery document: {error}"))
    })?;
    if discovery.issuer.trim_end_matches('/') != base {
        return Err(AppError::ServiceUnavailable(format!(
            "Sign-in server issuer mismatch: expected \"{base}\", got \"{}\"",
            discovery.issuer
        )));
    }
    Ok(discovery)
}

/// Returns `true` when `value` is a valid RFC 8707 `resource` indicator:
/// an absolute URI without a query or fragment component.
fn is_valid_rfc8707_resource(value: &str) -> bool {
    Url::parse(value)
        .map(|url| url.query().is_none() && url.fragment().is_none())
        .unwrap_or(false)
}

pub fn build_authorize_url(
    discovery: &OidcDiscovery,
    config: &BillingAuthConfig,
    redirect_uri: &str,
    state: &str,
    nonce: &str,
    code_challenge: &str,
) -> Result<String, AppError> {
    let mut url = Url::parse(&discovery.authorization_endpoint).map_err(|error| {
        AppError::InvalidInput(format!("Invalid authorization endpoint URL: {error}"))
    })?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("response_type", "code");
        pairs.append_pair("client_id", &config.client_id);
        pairs.append_pair("redirect_uri", redirect_uri);
        pairs.append_pair("scope", &config.scopes);
        pairs.append_pair("state", state);
        pairs.append_pair("nonce", nonce);
        pairs.append_pair("code_challenge", code_challenge);
        pairs.append_pair("code_challenge_method", "S256");
        if let Some(audience) = config
            .audience
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            if is_valid_rfc8707_resource(audience) {
                pairs.append_pair("resource", audience);
            }
            pairs.append_pair("audience", audience);
        }
    }
    Ok(url.into())
}

pub async fn exchange_code(
    client: &reqwest::Client,
    token_endpoint: &str,
    client_id: &str,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
    resource: Option<&str>,
) -> Result<TokenResponse, AppError> {
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", code_verifier),
    ];
    if let Some(res) = resource
        .map(str::trim)
        .filter(|v| !v.is_empty() && is_valid_rfc8707_resource(v))
    {
        form.push(("resource", res));
    }
    post_token_form(client, token_endpoint, &form)
        .await
        .map_err(AppError::from)
}

pub async fn refresh_tokens(
    client: &reqwest::Client,
    token_endpoint: &str,
    client_id: &str,
    refresh_token: &str,
    resource: Option<&str>,
) -> Result<TokenResponse, TokenError> {
    let mut form = vec![
        ("grant_type", "refresh_token"),
        ("client_id", client_id),
        ("refresh_token", refresh_token),
    ];
    if let Some(res) = resource
        .map(str::trim)
        .filter(|v| !v.is_empty() && is_valid_rfc8707_resource(v))
    {
        form.push(("resource", res));
    }
    post_token_form(client, token_endpoint, &form).await
}

pub async fn revoke_token(
    client: &reqwest::Client,
    revocation_endpoint: &str,
    client_id: &str,
    refresh_token: &str,
) -> Result<(), AppError> {
    let form = [
        ("token", refresh_token),
        ("token_type_hint", "refresh_token"),
        ("client_id", client_id),
    ];
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(form)
        .finish();
    let response = client
        .post(revocation_endpoint)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Could not revoke token: {error}"))
        })?;
    if !response.status().is_success() {
        return Err(AppError::ServiceUnavailable(format!(
            "Token revocation failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    Ok(())
}

async fn post_token_form(
    client: &reqwest::Client,
    token_endpoint: &str,
    form: &[(&str, &str)],
) -> Result<TokenResponse, TokenError> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(form.iter().copied())
        .finish();
    let response = client
        .post(token_endpoint)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|error| {
            TokenError::Other(AppError::ServiceUnavailable(format!(
                "Could not reach token endpoint: {error}"
            )))
        })?;
    let status = response.status();
    let text = response.text().await.map_err(|error| {
        TokenError::Other(AppError::ServiceUnavailable(format!(
            "Could not read token response: {error}"
        )))
    })?;
    if !status.is_success() {
        let is_invalid_grant = status.as_u16() == 400 || status.as_u16() == 401;
        if is_invalid_grant {
            let detail = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|value| {
                    value
                        .get("error_description")
                        .or_else(|| value.get("error"))
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
            return Err(TokenError::InvalidGrant(format!(
                "Token request rejected: {detail}"
            )));
        }
        return Err(TokenError::Other(AppError::ServiceUnavailable(format!(
            "Token endpoint failed with HTTP {}",
            status.as_u16()
        ))));
    }
    serde_json::from_str::<TokenResponse>(&text).map_err(|error| {
        TokenError::Other(AppError::ServiceUnavailable(format!(
            "Invalid token response: {error}"
        )))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_authorize_url_with_pkce_and_audience() {
        let discovery = OidcDiscovery {
            issuer: "http://127.0.0.1:8088/default".into(),
            authorization_endpoint: "http://127.0.0.1:8088/default/authorize".into(),
            token_endpoint: "http://127.0.0.1:8088/default/token".into(),
            revocation_endpoint: Some("http://127.0.0.1:8088/default/revoke".into()),
            userinfo_endpoint: None,
        };
        let config = BillingAuthConfig {
            issuer: "http://127.0.0.1:8088/default".into(),
            client_id: "tyco".into(),
            audience: Some("default".into()),
            scopes: "openid profile email offline_access".into(),
            redirect_ports: Vec::new(),
            billing_api_url: "http://localhost:3010/api/v1".into(),
        };
        let url_str = build_authorize_url(
            &discovery,
            &config,
            "http://127.0.0.1:41234/callback",
            "state-1",
            "nonce-1",
            "challenge-1",
        )
        .unwrap();
        let url = Url::parse(&url_str).unwrap();
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(query.get("response_type").map(String::as_str), Some("code"));
        assert_eq!(query.get("client_id").map(String::as_str), Some("tyco"));
        assert_eq!(
            query.get("redirect_uri").map(String::as_str),
            Some("http://127.0.0.1:41234/callback")
        );
        assert_eq!(
            query.get("code_challenge_method").map(String::as_str),
            Some("S256")
        );
        assert_eq!(
            query.get("code_challenge").map(String::as_str),
            Some("challenge-1")
        );
        assert_eq!(query.get("state").map(String::as_str), Some("state-1"));
        assert_eq!(query.get("nonce").map(String::as_str), Some("nonce-1"));
        assert_eq!(query.get("resource").map(String::as_str), None);
        assert_eq!(query.get("audience").map(String::as_str), Some("default"));

        let uri_config = BillingAuthConfig {
            audience: Some("https://billing.example.com/api".into()),
            ..config
        };
        let uri_url_str = build_authorize_url(
            &discovery,
            &uri_config,
            "http://127.0.0.1:41234/callback",
            "state-1",
            "nonce-1",
            "challenge-1",
        )
        .unwrap();
        let uri_url = Url::parse(&uri_url_str).unwrap();
        let uri_query: std::collections::HashMap<_, _> =
            uri_url.query_pairs().into_owned().collect();
        assert_eq!(
            uri_query.get("resource").map(String::as_str),
            Some("https://billing.example.com/api")
        );
        assert_eq!(
            uri_query.get("audience").map(String::as_str),
            Some("https://billing.example.com/api")
        );
        assert!(!is_valid_rfc8707_resource(
            "https://billing.example.com/api?foo=1"
        ));
        assert!(!is_valid_rfc8707_resource(
            "https://billing.example.com/api#frag"
        ));
    }

    #[test]
    fn parses_discovery_and_token_response() {
        let discovery: OidcDiscovery = serde_json::from_str(
            r#"{
                "issuer": "https://id.example.com/oidc",
                "authorization_endpoint": "https://id.example.com/oidc/auth",
                "token_endpoint": "https://id.example.com/oidc/token",
                "revocation_endpoint": "https://id.example.com/oidc/token/revocation"
            }"#,
        )
        .unwrap();
        assert_eq!(
            discovery.revocation_endpoint.as_deref(),
            Some("https://id.example.com/oidc/token/revocation")
        );

        let tokens: TokenResponse = serde_json::from_str(
            r#"{
                "access_token": "at-1",
                "refresh_token": "rt-1",
                "expires_in": 3600,
                "token_type": "Bearer"
            }"#,
        )
        .unwrap();
        assert_eq!(tokens.access_token, "at-1");
        assert_eq!(tokens.refresh_token.as_deref(), Some("rt-1"));
        assert_eq!(tokens.expires_in, Some(3600));
    }
}
