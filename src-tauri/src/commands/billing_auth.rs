//! Thin IPC adapters for Billing OAuth 2.0 + PKCE authentication.

use tauri::{AppHandle, Manager};

use crate::errors::AppError;
use crate::events::{self, BillingAuthChanged, SecretsChanged};
use crate::services::billing_auth::{BillingAuthService, BillingAuthStatus};
use crate::services::platform::open_web_page;
use crate::services::secrets::with_store;

const LEGACY_BILLING_SECRET_ID: &str = "llm.billing";

#[tauri::command]
pub async fn get_billing_auth_status(app: AppHandle) -> Result<BillingAuthStatus, AppError> {
    let auth = app.state::<BillingAuthService>();
    Ok(auth.status().await)
}

#[tauri::command]
pub async fn sign_in_billing(app: AppHandle) -> Result<BillingAuthStatus, AppError> {
    let auth = app.state::<BillingAuthService>();
    let status = auth
        .sign_in(|url| {
            let url = url.to_owned();
            open_web_page(&url)
        })
        .await?;
    let _ = with_store(&app, |store| store.remove(LEGACY_BILLING_SECRET_ID)).await;
    let _ = events::emit::<BillingAuthChanged, _>(&app, status.clone());
    let _ = events::emit::<SecretsChanged, _>(&app, ());
    Ok(status)
}

#[tauri::command]
pub fn cancel_billing_sign_in(app: AppHandle) {
    app.state::<BillingAuthService>().cancel_sign_in();
}

#[tauri::command]
pub async fn sign_out_billing(app: AppHandle) -> Result<BillingAuthStatus, AppError> {
    let auth = app.state::<BillingAuthService>();
    let status = auth.sign_out().await?;
    let _ = with_store(&app, |store| store.remove(LEGACY_BILLING_SECRET_ID)).await;
    let _ = events::emit::<BillingAuthChanged, _>(&app, status.clone());
    let _ = events::emit::<SecretsChanged, _>(&app, ());
    Ok(status)
}

#[tauri::command]
pub async fn refresh_billing_account(app: AppHandle) -> Result<BillingAuthStatus, AppError> {
    let auth = app.state::<BillingAuthService>();
    let previous = auth.status().await;
    let status = auth.refresh_account().await?;
    let _ = events::emit::<BillingAuthChanged, _>(&app, status.clone());
    if previous.state != status.state {
        let _ = events::emit::<SecretsChanged, _>(&app, ());
    }
    Ok(status)
}
