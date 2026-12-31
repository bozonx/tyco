//! Account profile and balance DTO fetched from `billing-api` (`GET /api/v1/me`).

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::errors::AppError;

fn deserialize_i64_from_str_or_num<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    struct I64FromStrOrNum;

    impl de::Visitor<'_> for I64FromStrOrNum {
        type Value = i64;

        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("an integer or a decimal integer string")
        }

        fn visit_i64<E: de::Error>(self, value: i64) -> Result<Self::Value, E> {
            Ok(value)
        }

        fn visit_u64<E: de::Error>(self, value: u64) -> Result<Self::Value, E> {
            i64::try_from(value).map_err(|_| E::custom("integer out of range for i64"))
        }

        fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
            value
                .trim()
                .parse::<i64>()
                .map_err(|_| E::custom(format!("invalid integer string: {value}")))
        }
    }

    deserializer.deserialize_any(I64FromStrOrNum)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BillingProductBalance {
    pub product_id: String,
    pub product_code: String,
    pub product_name: String,
    #[serde(deserialize_with = "deserialize_i64_from_str_or_num")]
    pub balance_milli: i64,
    #[serde(deserialize_with = "deserialize_i64_from_str_or_num")]
    pub held_milli: i64,
    #[serde(deserialize_with = "deserialize_i64_from_str_or_num")]
    pub debt_milli: i64,
    #[serde(default, deserialize_with = "deserialize_i64_from_str_or_num")]
    pub plan_quota_milli: i64,
    #[serde(default, deserialize_with = "deserialize_i64_from_str_or_num")]
    pub plan_remaining_milli: i64,
    #[serde(default, deserialize_with = "deserialize_i64_from_str_or_num")]
    pub extra_remaining_milli: i64,
    #[serde(default, deserialize_with = "deserialize_i64_from_str_or_num")]
    pub extra_granted_milli: i64,
    #[serde(default)]
    pub active_plan_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BillingAccountInfo {
    pub account_id: String,
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    pub display_name: Option<String>,
    pub status: String,
    #[serde(default)]
    pub products: Vec<BillingProductBalance>,
}

#[derive(Debug)]
pub enum AccountFetchError {
    Unauthorized,
    Other(AppError),
}

impl std::fmt::Display for AccountFetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AccountFetchError::Unauthorized => {
                f.write_str("Billing session expired or unauthorized")
            }
            AccountFetchError::Other(error) => write!(f, "{error}"),
        }
    }
}

impl From<AccountFetchError> for AppError {
    fn from(value: AccountFetchError) -> Self {
        match value {
            AccountFetchError::Unauthorized => {
                AppError::InvalidInput(String::from("Billing session expired or unauthorized"))
            }
            AccountFetchError::Other(error) => error,
        }
    }
}

pub async fn fetch_account_info(
    client: &reqwest::Client,
    billing_api_url: &str,
    access_token: &str,
    id_token: Option<&str>,
) -> Result<BillingAccountInfo, AccountFetchError> {
    let base = billing_api_url.trim_end_matches('/');
    let url = format!("{base}/me");
    let mut request = client
        .get(&url)
        .header("authorization", format!("Bearer {access_token}"));
    if let Some(token) = id_token.map(str::trim).filter(|value| !value.is_empty()) {
        request = request.header("x-oidc-id-token", token);
    }
    let response = request.send().await.map_err(|error| {
        AccountFetchError::Other(AppError::ServiceUnavailable(format!(
            "Could not reach billing API: {error}"
        )))
    })?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AccountFetchError::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(AccountFetchError::Other(AppError::ServiceUnavailable(
            format!(
                "Billing account request failed with HTTP {}",
                response.status().as_u16()
            ),
        )));
    }
    let body = response.text().await.map_err(|error| {
        AccountFetchError::Other(AppError::ServiceUnavailable(format!(
            "Could not read billing account response: {error}"
        )))
    })?;
    serde_json::from_str::<BillingAccountInfo>(&body).map_err(|error| {
        AccountFetchError::Other(AppError::ServiceUnavailable(format!(
            "Invalid billing account response: {error}"
        )))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_product_balances_from_strings() {
        let info: BillingAccountInfo = serde_json::from_str(
            r#"{
                "accountId": "acc-1",
                "email": "user@example.com",
                "emailVerified": true,
                "displayName": "Test User",
                "status": "active",
                "products": [{
                    "productId": "prod-1",
                    "productCode": "tyco",
                    "productName": "TyCo",
                    "balanceMilli": "5000",
                    "heldMilli": "500",
                    "debtMilli": "0",
                    "planQuotaMilli": "4000",
                    "planRemainingMilli": "2500",
                    "extraRemainingMilli": "2000",
                    "extraGrantedMilli": "3000",
                    "activePlanName": "Pro"
                }]
            }"#,
        )
        .unwrap();
        assert_eq!(info.email_verified, Some(true));
        assert_eq!(info.products[0].balance_milli, 5000);
        assert_eq!(info.products[0].held_milli, 500);
        assert_eq!(info.products[0].debt_milli, 0);
        assert_eq!(info.products[0].plan_quota_milli, 4000);
        assert_eq!(info.products[0].plan_remaining_milli, 2500);
        assert_eq!(info.products[0].extra_remaining_milli, 2000);
        assert_eq!(info.products[0].extra_granted_milli, 3000);
        assert_eq!(info.products[0].active_plan_name.as_deref(), Some("Pro"));
    }

    #[test]
    fn parses_legacy_product_balances_with_defaults() {
        let balance: BillingProductBalance = serde_json::from_str(
            r#"{
                "productId": "prod-1",
                "productCode": "tyco",
                "productName": "TyCo",
                "balanceMilli": 2500,
                "heldMilli": 100,
                "debtMilli": 0
            }"#,
        )
        .unwrap();
        assert_eq!(balance.balance_milli, 2500);
        assert_eq!(balance.held_milli, 100);
        assert_eq!(balance.debt_milli, 0);
        assert_eq!(balance.plan_quota_milli, 0);
        assert_eq!(balance.plan_remaining_milli, 0);
        assert_eq!(balance.extra_remaining_milli, 0);
        assert_eq!(balance.extra_granted_milli, 0);
        assert_eq!(balance.active_plan_name, None);
    }

    #[test]
    fn rejects_invalid_product_balance_values() {
        let err = serde_json::from_str::<BillingProductBalance>(
            r#"{
                "productId": "prod-1",
                "productCode": "tyco",
                "productName": "TyCo",
                "balanceMilli": "not-a-number",
                "heldMilli": "0",
                "debtMilli": "0"
            }"#,
        );
        assert!(err.is_err());
    }

    #[tokio::test]
    async fn integration_fetch_account_info_sends_id_token_header() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = r#"{
                "accountId": "acc-1",
                "email": "user@example.com",
                "emailVerified": true,
                "displayName": "Test User",
                "status": "active",
                "products": []
            }"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
            req
        });

        let client = reqwest::Client::new();
        let info = fetch_account_info(
            &client,
            &format!("http://{addr}/api/v1"),
            "access-xyz",
            Some("id-token-abc"),
        )
        .await
        .unwrap();

        let captured = server.await.unwrap().to_lowercase();
        assert!(captured.contains("authorization: bearer access-xyz"));
        assert!(captured.contains("x-oidc-id-token: id-token-abc"));
        assert_eq!(info.email_verified, Some(true));
    }
}
