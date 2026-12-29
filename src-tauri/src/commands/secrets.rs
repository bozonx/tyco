use std::collections::BTreeMap;

use tauri::{AppHandle, Manager};

use crate::errors::AppError;
use crate::services::billing_auth::BillingAuthService;
use crate::services::net::authorization::NetworkPolicy;
use crate::services::secrets::{with_store, SecretStatus, SecretStore, VaultState};
use crate::state::AppState;

// Each command may wait for the system keychain, e.g. on an unlock prompt,
// so all of them run off the main thread.

/// Which secrets exist and where each may be sent. Never the values.
#[tauri::command]
pub async fn get_secret_statuses(
    app: AppHandle,
) -> Result<BTreeMap<String, SecretStatus>, AppError> {
    let mut statuses = with_store(&app, SecretStore::status).await?;
    if let Some(auth) = app.try_state::<BillingAuthService>() {
        if auth.has_credentials().await {
            let origins = if let Some(state) = app.try_state::<AppState>() {
                let config = state.user_config();
                NetworkPolicy::from_config(
                    &config,
                    &crate::services::storage::variable_values(&app, &config),
                )
                .billing_origins()
            } else {
                Vec::new()
            };
            statuses.insert(
                String::from("llm.billing"),
                SecretStatus {
                    origins,
                    is_available: true,
                    revision: None,
                },
            );
        }
    }
    Ok(statuses)
}

/// Whether keys can be saved, for the settings to warn when they cannot.
#[tauri::command]
pub async fn get_secret_vault_state(app: AppHandle) -> Result<VaultState, AppError> {
    with_store(&app, SecretStore::vault_state).await
}

/// Saves a secret that may be sent only to `origins`.
#[tauri::command]
pub async fn set_secret(
    app: AppHandle,
    id: String,
    value: String,
    origins: Option<Vec<String>>,
) -> Result<(), AppError> {
    with_store(&app, move |secrets| secrets.set(&id, &value, origins)).await??;
    publish_secret_change(&app);
    Ok(())
}

/// Refuses while a saved setting still refers to the secret.
#[tauri::command]
pub async fn delete_secret(app: AppHandle, id: String) -> Result<(), AppError> {
    let handle = app.clone();
    with_store(&app, move |secrets| {
        let state = handle.state::<crate::state::AppState>();
        let _guard = state.lock_settings_update();
        crate::services::secrets::references::ensure_secret_not_referenced(
            &state.user_config(),
            &id,
        )?;
        secrets.remove(&id)
    })
    .await??;
    publish_secret_change(&app);
    Ok(())
}

fn publish_secret_change(app: &AppHandle) {
    if let Err(error) = crate::events::emit::<crate::events::SecretsChanged, _>(app, ()) {
        log::warn!("Could not publish the secret change: {error}");
    }
}
