#[cfg(test)]
mod test_support;

pub mod app_paths;
mod chat_history;
pub mod data_root_relocation;
pub mod device;
mod dialog_history;
mod editor_history;
mod history_store;
mod json_files;
pub mod orphan_files;
mod paths;
pub mod recordings;
mod session_files;
mod session_history;
pub mod sync_roots;
pub mod user_data;
pub mod user_data_relocation;
pub mod user_files;
pub mod watcher;

pub(crate) use chat_history::detach_copied_project_chats;
pub use chat_history::{remove_profile_index, remove_workspace_indexes};
pub use history_store::*;
pub use paths::{app_log_dir, get_storage_info, storage_dir};
pub use user_data::{open_user_data, variable_values, UserDirAccess};

#[cfg(test)]
use serde_json::json;

fn new_history_id(now_ms: u64) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    format!("{now_ms:x}-{:x}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EditorHistoryKind, EditorHistoryOperation};
    use crate::services::storage::test_support::history_item;

    #[test]
    fn editor_history_item_uses_the_ui_field_names() {
        let mut item = history_item("x", "text", EditorHistoryKind::Source);
        item.operation = Some(EditorHistoryOperation::VoiceCorrection);
        item.result = Some(String::from("Text."));

        assert_eq!(
            serde_json::to_value(&item).unwrap(),
            json!({
                "id": "x",
                "text": "text",
                "kind": "source",
                "operation": "voiceCorrection",
                "createdAt": 1,
                "result": "Text.",
            })
        );

        item.is_result_applied = true;

        assert_eq!(
            serde_json::to_value(&item).unwrap()["isResultApplied"],
            json!(true)
        );
    }

    #[test]
    fn new_history_id_is_unique_within_a_millisecond() {
        assert_ne!(new_history_id(5), new_history_id(5));
    }
}
