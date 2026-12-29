//! Account profile and balance DTO fetched from `billing-api` (`GET /api/v1/me`).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::errors::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BillingProductBalance {
    pub product_id: String,
    pub product_code: String,
    pub product_name: String,
    pub balance_milli: i64,
    pub held_milli: i64,
    pub debt_milli: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BillingAccountInfo {
    pub account_id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub status: String,
    #[serde(default)]
    pub products: Vec<BillingProductBalance>,
}

pub async fn fetch_account_info(
    client: &reqwest::Client,
    billing_api_url: &str,
    access_token: &str,
) -> Result<BillingAccountInfo, AppError> {
    let base = billing_api_url.trim_end_matches('/');
    let url = format!("{base}/me");
    let response = client
        .get(&url)
        .header("authorization", format!("Bearer {access_token}"))
        .send()
        .await
        .map_err(|error| {
            AppError::ServiceUnavailable(format!("Could not reach billing API: {error}"))
        })?;
    if !response.status().is_success() {
        return Err(AppError::ServiceUnavailable(format!(
            "Billing account request failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    let body = response.text().await.map_err(|error| {
        AppError::ServiceUnavailable(format!("Could not read billing account response: {error}"))
    })?;
    serde_json::from_str::<BillingAccountInfo>(&body).map_err(|error| {
        AppError::ServiceUnavailable(format!("Invalid billing account response: {error}"))
    })
}
