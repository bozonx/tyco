//! OIDC discovery, authorization URL construction, token exchange, refresh and revocation
//! built on top of `openidconnect` / `oauth2` with an adapter over the app's `reqwest::Client`.

use std::future::Future;
use std::pin::Pin;

use openidconnect::core::{
    CoreAuthDisplay, CoreClaimName, CoreClaimType, CoreClient, CoreClientAuthMethod,
    CoreErrorResponseType, CoreGrantType, CoreJsonWebKey, CoreJweContentEncryptionAlgorithm,
    CoreJweKeyManagementAlgorithm, CoreResponseMode, CoreResponseType, CoreRevocableToken,
    CoreSubjectIdentifierType,
};
use openidconnect::{
    AdditionalProviderMetadata, AsyncHttpClient, AuthorizationCode, ClientId, CsrfToken,
    EndpointMaybeSet, EndpointNotSet, EndpointSet, HttpClientError, HttpRequest, HttpResponse,
    IssuerUrl, Nonce, OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier, ProviderMetadata,
    RedirectUrl, RefreshToken, RequestTokenError, RevocationUrl, Scope, TokenResponse as _,
};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::errors::AppError;

use super::BillingAuthConfig;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct RevocationMetadata {
    #[serde(default)]
    pub revocation_endpoint: Option<RevocationUrl>,
}

impl AdditionalProviderMetadata for RevocationMetadata {}

pub type OidcProviderMetadata = ProviderMetadata<
    RevocationMetadata,
    CoreAuthDisplay,
    CoreClientAuthMethod,
    CoreClaimName,
    CoreClaimType,
    CoreGrantType,
    CoreJweContentEncryptionAlgorithm,
    CoreJweKeyManagementAlgorithm,
    CoreJsonWebKey,
    CoreResponseMode,
    CoreResponseType,
    CoreSubjectIdentifierType,
>;

type OidcClient<
    HasAuthUrl = EndpointSet,
    HasDeviceAuthUrl = EndpointNotSet,
    HasIntrospectionUrl = EndpointNotSet,
    HasRevocationUrl = EndpointNotSet,
    HasTokenUrl = EndpointMaybeSet,
    HasUserInfoUrl = EndpointMaybeSet,
> = CoreClient<
    HasAuthUrl,
    HasDeviceAuthUrl,
    HasIntrospectionUrl,
    HasRevocationUrl,
    HasTokenUrl,
    HasUserInfoUrl,
>;

/// Thin `openidconnect::AsyncHttpClient` wrapper over the existing `reqwest` 0.13 client.
#[derive(Clone)]
pub struct ReqwestHttpClient(pub reqwest::Client);

impl<'c> AsyncHttpClient<'c> for ReqwestHttpClient {
    type Error = HttpClientError<reqwest::Error>;
    type Future =
        Pin<Box<dyn Future<Output = Result<HttpResponse, Self::Error>> + Send + Sync + 'c>>;

    fn call(&'c self, request: HttpRequest) -> Self::Future {
        let client = self.0.clone();
        Box::pin(async move {
            let method = reqwest::Method::from_bytes(request.method().as_str().as_bytes())
                .map_err(|error| HttpClientError::Other(format!("Invalid HTTP method: {error}")))?;
            let url = request.uri().to_string();
            let mut builder = client.request(method, &url);
            for (name, value) in request.headers() {
                builder = builder.header(name.as_str(), value.as_bytes());
            }
            let body = request.into_body();
            if !body.is_empty() {
                builder = builder.body(body);
            }

            let response = builder
                .send()
                .await
                .map_err(|error| HttpClientError::Reqwest(Box::new(error)))?;

            let mut http_response =
                openidconnect::http::Response::builder().status(response.status().as_u16());
            for (name, value) in response.headers() {
                http_response = http_response.header(name.as_str(), value.as_bytes());
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| HttpClientError::Reqwest(Box::new(error)))?;
            http_response
                .body(bytes.to_vec())
                .map_err(HttpClientError::Http)
        })
    }
}

#[derive(Debug, Clone)]
pub struct OidcDiscovery {
    pub metadata: OidcProviderMetadata,
}

#[derive(Debug, Clone)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub expires_in: Option<u64>,
}

pub struct AuthRequest {
    pub authorize_url: String,
    pub csrf_state: CsrfToken,
    pub nonce: Nonce,
    pub pkce_verifier: PkceCodeVerifier,
}

#[derive(Debug)]
pub enum TokenError {
    /// The IdP rejected the grant with `invalid_grant` or `invalid_token`.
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
    let issuer_url = IssuerUrl::new(base.to_owned())
        .map_err(|error| AppError::InvalidInput(format!("Invalid issuer URL: {error}")))?;
    let http_client = ReqwestHttpClient(client.clone());
    let metadata = OidcProviderMetadata::discover_async(issuer_url, &http_client)
        .await
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Sign-in server discovery failed: {error}"))
        })?;
    Ok(OidcDiscovery { metadata })
}

/// Returns `true` when `value` is a valid RFC 8707 `resource` indicator:
/// an absolute URI without a query or fragment component.
pub fn is_valid_rfc8707_resource(value: &str) -> bool {
    Url::parse(value)
        .map(|url| url.query().is_none() && url.fragment().is_none())
        .unwrap_or(false)
}

fn build_client(discovery: &OidcDiscovery, client_id: &str) -> OidcClient {
    CoreClient::from_provider_metadata(
        discovery.metadata.clone(),
        ClientId::new(client_id.to_owned()),
        None,
    )
}

pub fn build_authorize_request(
    discovery: &OidcDiscovery,
    config: &BillingAuthConfig,
    redirect_uri: &str,
    prompt: Option<&str>,
) -> Result<AuthRequest, AppError> {
    let oidc_client = build_client(discovery, &config.client_id).set_redirect_uri(
        RedirectUrl::new(redirect_uri.to_owned())
            .map_err(|error| AppError::InvalidInput(format!("Invalid redirect URI: {error}")))?,
    );

    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let mut auth = oidc_client
        .authorize_url(
            openidconnect::core::CoreAuthenticationFlow::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .set_pkce_challenge(pkce_challenge);

    for scope in config.scopes.split_whitespace() {
        auth = auth.add_scope(Scope::new(scope.to_owned()));
    }

    if let Some(prompt_value) = prompt.map(str::trim).filter(|v| !v.is_empty()) {
        auth = auth.add_extra_param("prompt", prompt_value);
    }

    if let Some(audience) = config
        .audience
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if is_valid_rfc8707_resource(audience) {
            auth = auth.add_extra_param("resource", audience);
        }
        auth = auth.add_extra_param("audience", audience);
    }

    let (authorize_url, csrf_state, nonce) = auth.url();
    Ok(AuthRequest {
        authorize_url: authorize_url.to_string(),
        csrf_state,
        nonce,
        pkce_verifier,
    })
}

fn map_token_error(
    error: RequestTokenError<
        HttpClientError<reqwest::Error>,
        openidconnect::StandardErrorResponse<CoreErrorResponseType>,
    >,
) -> TokenError {
    match error {
        RequestTokenError::ServerResponse(err) => {
            let is_invalid_grant = matches!(err.error(), CoreErrorResponseType::InvalidGrant)
                || err.error().as_ref() == "invalid_token";
            let detail = err
                .error_description()
                .map(String::as_str)
                .unwrap_or_else(|| err.error().as_ref());
            if is_invalid_grant {
                TokenError::InvalidGrant(format!("Token request rejected: {detail}"))
            } else {
                TokenError::Other(AppError::ServiceUnavailable(format!(
                    "Token endpoint rejected request ({}): {detail}",
                    err.error().as_ref()
                )))
            }
        }
        RequestTokenError::Request(err) => TokenError::Other(AppError::ServiceUnavailable(
            format!("Could not reach token endpoint: {err}"),
        )),
        RequestTokenError::Parse(err, _) => TokenError::Other(AppError::ServiceUnavailable(
            format!("Invalid token response: {err}"),
        )),
        RequestTokenError::Other(msg) => TokenError::Other(AppError::ServiceUnavailable(format!(
            "Token request failed: {msg}"
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn exchange_code(
    client: &reqwest::Client,
    discovery: &OidcDiscovery,
    client_id: &str,
    code: &str,
    redirect_uri: &str,
    pkce_verifier: PkceCodeVerifier,
    nonce: &Nonce,
    resource: Option<&str>,
) -> Result<TokenResponse, AppError> {
    let oidc_client = build_client(discovery, client_id).set_redirect_uri(
        RedirectUrl::new(redirect_uri.to_owned())
            .map_err(|error| AppError::InvalidInput(format!("Invalid redirect URI: {error}")))?,
    );

    let mut request = oidc_client
        .exchange_code(AuthorizationCode::new(code.to_owned()))
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Token endpoint is not configured: {error}"))
        })?
        .set_pkce_verifier(pkce_verifier);

    if let Some(res) = resource
        .map(str::trim)
        .filter(|v| !v.is_empty() && is_valid_rfc8707_resource(v))
    {
        request = request.add_extra_param("resource", res);
    }

    let http_client = ReqwestHttpClient(client.clone());
    let token_response = request
        .request_async(&http_client)
        .await
        .map_err(|err| AppError::from(map_token_error(err)))?;

    if let Some(id_token) = token_response.id_token() {
        let verifier = oidc_client.id_token_verifier();
        id_token.claims(&verifier, nonce).map_err(|error| {
            AppError::ServiceUnavailable(format!("ID token verification failed: {error}"))
        })?;
    }

    Ok(TokenResponse {
        access_token: token_response.access_token().secret().to_owned(),
        refresh_token: token_response
            .refresh_token()
            .map(|token| token.secret().to_owned()),
        id_token: token_response.id_token().map(|token| token.to_string()),
        expires_in: token_response.expires_in().map(|d| d.as_secs()),
    })
}

pub async fn refresh_tokens(
    client: &reqwest::Client,
    discovery: &OidcDiscovery,
    client_id: &str,
    refresh_token: &str,
    resource: Option<&str>,
) -> Result<TokenResponse, TokenError> {
    let oidc_client = build_client(discovery, client_id);
    let token = RefreshToken::new(refresh_token.to_owned());
    let mut request = oidc_client
        .exchange_refresh_token(&token)
        .map_err(|error| {
            TokenError::Other(AppError::ServiceUnavailable(format!(
                "Token endpoint is not configured: {error}"
            )))
        })?;

    if let Some(res) = resource
        .map(str::trim)
        .filter(|v| !v.is_empty() && is_valid_rfc8707_resource(v))
    {
        request = request.add_extra_param("resource", res);
    }

    let http_client = ReqwestHttpClient(client.clone());
    let token_response = request
        .request_async(&http_client)
        .await
        .map_err(map_token_error)?;

    Ok(TokenResponse {
        access_token: token_response.access_token().secret().to_owned(),
        refresh_token: token_response
            .refresh_token()
            .map(|t| t.secret().to_owned()),
        id_token: token_response.id_token().map(|t| t.to_string()),
        expires_in: token_response.expires_in().map(|d| d.as_secs()),
    })
}

fn is_local_http_url(url: &Url) -> bool {
    url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

pub async fn revoke_token(
    client: &reqwest::Client,
    discovery: &OidcDiscovery,
    client_id: &str,
    refresh_token: &str,
) -> Result<(), AppError> {
    let Some(revocation_url) = discovery
        .metadata
        .additional_metadata()
        .revocation_endpoint
        .clone()
    else {
        return Ok(());
    };
    if is_local_http_url(revocation_url.url()) {
        // `oauth2::revoke_token` enforces RFC 7009's HTTPS requirement; allow plain HTTP
        // only on loopback addresses for local mock-OIDC development and tests.
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("token", refresh_token),
                ("token_type_hint", "refresh_token"),
                ("client_id", client_id),
            ])
            .finish();
        let response = client
            .post(revocation_url.as_str())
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
        return Ok(());
    }
    let oidc_client = build_client(discovery, client_id).set_revocation_url(revocation_url);
    let revocable = CoreRevocableToken::from(RefreshToken::new(refresh_token.to_owned()));
    let http_client = ReqwestHttpClient(client.clone());
    oidc_client
        .revoke_token(revocable)
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Revocation endpoint is not configured: {error}"))
        })?
        .request_async(&http_client)
        .await
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Could not revoke token: {error}"))
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_discovery() -> OidcDiscovery {
        let json = serde_json::json!({
            "issuer": "http://127.0.0.1:8088/default",
            "authorization_endpoint": "http://127.0.0.1:8088/default/authorize",
            "token_endpoint": "http://127.0.0.1:8088/default/token",
            "jwks_uri": "http://127.0.0.1:8088/default/jwks",
            "revocation_endpoint": "http://127.0.0.1:8088/default/revoke",
            "response_types_supported": ["code"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256"]
        });
        let metadata: OidcProviderMetadata = serde_json::from_value(json).unwrap();
        OidcDiscovery { metadata }
    }

    #[test]
    fn builds_authorize_url_with_pkce_and_audience() {
        let discovery = sample_discovery();
        let config = BillingAuthConfig {
            issuer: "http://127.0.0.1:8088/default".into(),
            client_id: "tyco".into(),
            audience: Some("default".into()),
            scopes: "openid profile email offline_access".into(),
            redirect_ports: Vec::new(),
            billing_api_url: "http://localhost:3010/api/v1".into(),
        };
        let req = build_authorize_request(
            &discovery,
            &config,
            "http://127.0.0.1:41234/callback",
            Some("login"),
        )
        .unwrap();
        let url = Url::parse(&req.authorize_url).unwrap();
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
        assert!(query.get("code_challenge").is_some_and(|v| !v.is_empty()));
        assert_eq!(
            query.get("state").map(String::as_str),
            Some(req.csrf_state.secret().as_str())
        );
        assert_eq!(
            query.get("nonce").map(String::as_str),
            Some(req.nonce.secret().as_str())
        );
        assert_eq!(query.get("resource").map(String::as_str), None);
        assert_eq!(query.get("audience").map(String::as_str), Some("default"));
        assert_eq!(query.get("prompt").map(String::as_str), Some("login"));

        let uri_config = BillingAuthConfig {
            audience: Some("https://billing.example.com/api".into()),
            ..config
        };
        let uri_req = build_authorize_request(
            &discovery,
            &uri_config,
            "http://127.0.0.1:41234/callback",
            None,
        )
        .unwrap();
        let uri_url = Url::parse(&uri_req.authorize_url).unwrap();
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
}
