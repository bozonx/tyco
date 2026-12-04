use serde::{Deserialize, Serialize};

/// Why a text got into the editor history.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "kebab-case")]
pub enum EditorHistoryKind {
    /// Inserted into a window or copied to the clipboard.
    Output,
    /// Unfinished or cancelled user input, periodically checkpointed.
    Draft,
    /// Finished input that did not leave the app, e.g. a transcript that was
    /// read, edited further or put into the editor.
    Transcript,
    /// Snapshot taken right before an AI transformation.
    Source,
}

impl EditorHistoryKind {
    /// An entry rewritten under its id while its input goes on, instead of
    /// being added once.
    pub fn is_checkpointed(self) -> bool {
        matches!(self, Self::Draft)
    }
}

/// The AI transformation a `Source` entry was taken before.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum EditorHistoryOperation {
    /// An AI command of the library or of a profile.
    AiTask,
    Translation,
    Correction,
    Styling,
    Transformation,
    VoiceCorrection,
}

/// Where the text came from: where the user typed or dictated it, or the
/// quick request whose answer was inserted or copied.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum EditorHistoryOrigin {
    /// Text typed or edited in the main editor.
    Editor,
    QuickInput,
    Voice,
    QuickAiRequest,
    /// A transcript of the sound the computer played.
    Listen,
    CommandRun,
    ExternalRun,
    QuietRun,
    /// A text a plugin added; `plugin_id` names it.
    Plugin,
}

/// The input modality of an AI prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum EditorHistoryInputKind {
    Typed,
    Voice,
}

/// The prompt or instruction for an AI transformation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct EditorHistoryInstruction {
    pub text: String,
    pub input_kind: EditorHistoryInputKind,
}

/// Why an AI transformation of a `Source` entry produced no result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum EditorHistoryFailureKind {
    /// The model or the connection to it failed.
    Error,
    /// The model did not answer in time.
    Timeout,
    /// The user stopped the operation or closed its window.
    Cancelled,
}

/// What went wrong with the AI transformation of a `Source` entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct EditorHistoryFailure {
    pub kind: EditorHistoryFailureKind,
    /// The error the user was shown, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct EditorHistoryItem {
    pub id: String,
    pub text: String,
    pub kind: EditorHistoryKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub operation: Option<EditorHistoryOperation>,
    /// Where the text came from; none for an entry without one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<EditorHistoryOrigin>,
    /// The prompt or instruction of a transformation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub instruction: Option<EditorHistoryInstruction>,
    /// Profile this operation ran under, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile_id: Option<String>,
    /// The plugin that added a `Plugin` entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plugin_id: Option<String>,
    /// The chat that keeps the conversation of a quick request answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub command_name: Option<String>,
    /// Unix time in milliseconds.
    #[serde(rename = "createdAt")]
    pub created_at_ms: u64,
    /// What the AI turned a `Source` entry into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub result: Option<String>,
    /// The `result` of a `Source` entry was inserted into a window or copied.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_result_applied: bool,
    /// Why the AI produced no `result` for a `Source` entry, or why a
    /// `Draft` was left unfinished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub failure: Option<EditorHistoryFailure>,
}

/// What the UI sends to add a text; id and time are assigned by the backend.
#[derive(Debug, Clone, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct EditorHistoryEntry {
    /// Stable identity of a live input; only unfinished entries may be replaced.
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
    pub kind: EditorHistoryKind,
    #[serde(default)]
    pub operation: Option<EditorHistoryOperation>,
    #[serde(default)]
    pub origin: Option<EditorHistoryOrigin>,
    #[serde(default)]
    pub instruction: Option<EditorHistoryInstruction>,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub plugin_id: Option<String>,
    #[serde(default)]
    pub chat_id: Option<String>,
    /// Why the input ended without being used, e.g. the user cancelled it.
    #[serde(default)]
    pub failure: Option<EditorHistoryFailure>,
}

#[cfg(test)]
mod tests {
    #[test]
    fn persisted_records_preserve_timestamp_and_applied_result_wire_names() {
        let value = serde_json::json!({"id":"record", "text":"source", "kind":"source", "createdAt":123, "result":"output", "isResultApplied":true, "instruction":{"text":"make it shorter","inputKind":"typed"}});
        let record: super::EditorHistoryItem = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(record.created_at_ms, 123);
        assert!(record.is_result_applied);
        assert_eq!(
            record.instruction,
            Some(super::EditorHistoryInstruction {
                text: "make it shorter".to_string(),
                input_kind: super::EditorHistoryInputKind::Typed,
            })
        );
        assert_eq!(serde_json::to_value(record).unwrap(), value);
    }

    #[test]
    fn a_known_operation_still_reads() {
        let value = serde_json::json!({"id":"a", "text":"t", "kind":"source", "operation":"translation", "createdAt":1});
        let record: super::EditorHistoryItem = serde_json::from_value(value).unwrap();
        assert_eq!(
            record.operation,
            Some(super::EditorHistoryOperation::Translation)
        );
    }

    #[test]
    fn plugin_and_quick_request_links_round_trip() {
        let value = serde_json::json!({"id":"a", "text":"t", "kind":"output", "origin":"plugin", "pluginId":"tyco.notes", "chatId":"chat-1", "createdAt":1});
        let record: super::EditorHistoryItem = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(record.origin, Some(super::EditorHistoryOrigin::Plugin));
        assert_eq!(record.plugin_id.as_deref(), Some("tyco.notes"));
        assert_eq!(record.chat_id.as_deref(), Some("chat-1"));
        assert_eq!(serde_json::to_value(record).unwrap(), value);
    }
}
