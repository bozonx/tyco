use serde::{Deserialize, Serialize};

use crate::services::ai_workspace::HttpOriginApproval;

/// What the main window opens its chat with.
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(optional_fields = nullable)]
pub struct OpenMainChatEvent {
    pub attachment: Option<ChatAttachment>,
    pub question: Option<String>,
    pub auto_send: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub new_chat: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub screenshot: Option<ChatImage>,
}

/// A chat history changed: every window reloads its list, and a window
/// showing a removed chat leaves it instead of writing it back.
#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct ChatsChangedEvent {
    /// `None` for the chats of "Ask AI".
    pub profile_id: Option<String>,
    /// The chats that are gone.
    pub removed_chat_ids: Vec<String>,
    /// Every chat of the history is gone.
    pub is_cleared: bool,
}

/// Files of the app that changed on disk, outside this window or in it.
#[derive(Debug, Clone, Default, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct StorageChangedEvent {
    /// Paths relative to the data folder, with `/`.
    pub paths: Vec<String>,
    /// Files of the workspaces, each with its workspace.
    pub workspace_changes: Vec<WorkspaceChange>,
}

/// A file of a workspace that changed.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChange {
    /// The workspace part of references: empty for the main workspace.
    pub workspace_id: String,
    /// Relative to the root of the workspace, with `/`.
    pub path: String,
}

/// A text the user attached to a chat message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
pub struct ChatAttachment {
    pub text: String,
    /// Where the attached text came from; unknown for attachments stored
    /// before it was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<ChatAttachmentSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(default, rename = "mediaType", skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub media_type: Option<String>,
    /// The original of an attached file, kept with the conversation; none for
    /// a text that is not a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file: Option<ChatAttachmentFile>,
}

/// The original of an attached file in the conversation's file store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
pub struct ChatAttachmentFile {
    /// The SHA-256 of the bytes, which names the stored file.
    pub id: String,
    #[serde(rename = "size")]
    pub size_bytes: usize,
}

/// A normalized image owned by the chat image store.
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
pub struct ChatImage {
    pub id: String,
    #[serde(rename = "mediaType")]
    pub media_type: ChatImageMediaType,
    #[serde(rename = "width")]
    pub width_px: u32,
    #[serde(rename = "height")]
    pub height_px: u32,
    #[serde(rename = "size")]
    pub size_bytes: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ChatAttachment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ChatImage>,
    /// The steps of an answer that used tools; chats saved before them have none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(type = "Array<ChatMessagePart>")]
    pub parts: Vec<ChatMessagePart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<ChatMessageStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[serde(rename = "billingRequestIds")]
    pub billing_request_ids: Option<Vec<String>>,
}

/// One piece of an assistant message; its shape is `ChatMessagePart` of
/// `@tyco/shared`. The backend only stores parts, so it keeps them as the
/// webview wrote them: a part of a kind this version does not know yet still
/// loads and saves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatMessagePart {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(flatten)]
    pub fields: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub title: String,
    /// Unix time in milliseconds.
    #[serde(rename = "lastMessageAt", alias = "updatedAt")]
    pub last_message_at_ms: u64,
    pub messages: Vec<ChatMessage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub is_quick_request: Option<bool>,
    /// What the user allowed "in this chat"; given back when it is reopened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool_permissions: Option<ChatToolPermissions>,
    /// The project ID within this profile's workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<String>,
}

/// The tool permissions a chat keeps for itself.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ChatToolPermissions {
    /// The approval keys allowed for the chat.
    #[serde(default)]
    pub allowed: Vec<String>,
    /// The targets allowed to receive data once the chat held personal data.
    #[serde(default)]
    pub leak_allowed: Vec<String>,
    /// HTTP origins (and secret bindings) allowed for the chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub http_approvals: Option<Vec<HttpOriginApproval>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ChatSummary {
    pub id: String,
    pub title: String,
    /// Unix time in milliseconds.
    #[serde(rename = "lastMessageAt", alias = "updatedAt")]
    pub last_message_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub is_quick_request: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<String>,
}

/// How many questions of a quick request its summary keeps.
const SUMMARY_PROMPT_COUNT: usize = 5;

/// The latest questions of a quick request, newest first, so that the chat
/// index lists the recent prompts without reading every chat; none for a chat.
pub fn recent_prompts_of(chat: &Chat) -> Vec<String> {
    if chat.is_quick_request != Some(true) {
        return Vec::new();
    }
    let mut prompts: Vec<String> = Vec::new();
    for message in chat.messages.iter().rev() {
        let prompt = message.content.trim();
        if message.role == ChatRole::User
            && !prompt.is_empty()
            && !prompts.iter().any(|seen| seen == prompt)
        {
            prompts.push(prompt.to_string());
            if prompts.len() == SUMMARY_PROMPT_COUNT {
                break;
            }
        }
    }
    prompts
}

impl From<&Chat> for ChatSummary {
    fn from(chat: &Chat) -> Self {
        Self {
            id: chat.id.clone(),
            title: chat.title.clone(),
            last_message_at_ms: chat.last_message_at_ms,
            is_quick_request: chat.is_quick_request,
            project_id: chat.project_id.clone(),
        }
    }
}

/// Where an attached text came from: `selection` was selected in another
/// application, the others come from the editor of the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum ChatAttachmentSource {
    Selection,
    EditorSelection,
    EditorText,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum ChatRole {
    User,
    Assistant,
    Developer,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum ChatMessageStatus {
    Complete,
    /// The user stopped the answer.
    Stopped,
    /// An error cut the answer short.
    Failed,
    /// A saved snapshot of a turn that had not finished.
    Interrupted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
pub enum ChatImageMediaType {
    #[serde(rename = "image/webp")]
    Webp,
}
impl ChatImageMediaType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Webp => "image/webp",
        }
    }
}
impl std::str::FromStr for ChatImageMediaType {
    type Err = crate::errors::AppError;
    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "image/webp" => Ok(Self::Webp),
            _ => Err(crate::errors::AppError::InvalidInput(
                "Unsupported chat image media type".into(),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn image_dimensions_and_size_preserve_the_wire_names() {
        let value = serde_json::json!({"id":"image", "mediaType":"image/webp", "width":320, "height":240, "size":1024});
        let image: super::ChatImage = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(
            (image.width_px, image.height_px, image.size_bytes),
            (320, 240, 1024)
        );
        assert_eq!(serde_json::to_value(image).unwrap(), value);
    }

    use super::*;

    #[test]
    fn chat_summaries_use_the_wire_names() {
        let chat: Chat = serde_json::from_value(serde_json::json!({
            "id": "chat-1", "title": "Chat title", "lastMessageAt": 1_791_806_400_000_u64, "messages": []
        })).unwrap();
        let summary = serde_json::to_value(ChatSummary::from(&chat)).unwrap();
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../packages/shared/fixtures/desktop-events.json"
        ))
        .unwrap();
        assert_eq!(summary, fixture["chatSummary"]);
        let serialized = serde_json::to_value(chat).unwrap();
        assert_eq!(serialized["lastMessageAt"], 1_791_806_400_000_u64);
        let round_trip: Chat = serde_json::from_value(serialized.clone()).unwrap();
        assert_eq!(round_trip.last_message_at_ms, 1_791_806_400_000);
        assert_eq!(serialized["title"], "Chat title");
    }

    #[test]
    fn chat_quick_request_flag_preserves_wire_names() {
        let chat: Chat = serde_json::from_value(serde_json::json!({
            "id": "chat-2",
            "title": "Quick prompt",
            "lastMessageAt": 1_791_806_400_000_u64,
            "messages": [],
            "isQuickRequest": true,
        }))
        .unwrap();
        assert_eq!(chat.is_quick_request, Some(true));
        let summary = ChatSummary::from(&chat);
        assert_eq!(summary.is_quick_request, Some(true));
        let serialized = serde_json::to_value(&summary).unwrap();
        assert_eq!(serialized["isQuickRequest"], true);
    }
}

#[cfg(test)]
mod validation_tests {
    use super::*;

    #[test]
    fn message_parts_keep_the_wire_names_and_old_chats_read_without_them() {
        let old: ChatMessage =
            serde_json::from_value(serde_json::json!({"role": "assistant", "content": "hi"}))
                .unwrap();
        assert!(old.parts.is_empty());
        assert!(serde_json::to_value(&old).unwrap().get("parts").is_none());

        let value = serde_json::json!({
            "role": "assistant",
            "content": "It is noon.",
            "parts": [
                {"type": "reasoning", "text": "The user asks for the time."},
                {"type": "tool-call", "toolCallId": "c1", "toolName": "get_current_time", "input": {"zone": "UTC"}, "state": "done"},
                {"type": "tool-result", "toolCallId": "c1", "toolName": "get_current_time", "output": "12:00", "isTruncated": true},
                {"type": "file", "fileId": "f1", "mediaType": "image/png"},
                {"type": "sources", "sources": [{"url": "https://example.com", "title": "Example"}]},
                {"type": "text", "text": "It is noon."}
            ]
        });
        let message: ChatMessage = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(message.parts.len(), 6);
        assert_eq!(serde_json::to_value(&message).unwrap(), value);
    }

    #[test]
    fn message_parts_keep_unknown_kinds_and_need_a_type() {
        let part = serde_json::json!({"type": "video", "fileId": "v1", "extra": {"a": 1}});
        let parsed: ChatMessagePart = serde_json::from_value(part.clone()).unwrap();
        assert_eq!(parsed.kind, "video");
        assert_eq!(serde_json::to_value(&parsed).unwrap(), part);

        for part in [
            serde_json::json!({"text": "x"}),
            serde_json::json!({"type": 1}),
            serde_json::json!("text"),
        ] {
            assert!(serde_json::from_value::<ChatMessagePart>(part).is_err());
        }
    }

    #[test]
    fn wire_enums_reject_values_the_frontend_cannot_handle() {
        assert!(serde_json::from_value::<ChatMessage>(
            serde_json::json!({"role": "system", "content": "text"})
        )
        .is_err());
        assert!(serde_json::from_value::<ChatMessage>(
            serde_json::json!({"role": "user", "content": "text", "status": "pending"})
        )
        .is_err());
        assert!(serde_json::from_value::<ChatAttachment>(
            serde_json::json!({"text": "text", "source": "unknown"})
        )
        .is_err());
        assert!(serde_json::from_value::<ChatImage>(serde_json::json!({"id": "image", "mediaType": "image/svg+xml", "width": 1, "height": 1, "size": 1})).is_err());
    }
}

/// A live conversation, with its images if any, transferred to the main chat
/// without a history round trip.
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ChatTransfer {
    pub chat: Chat,
    pub question: Option<String>,
    /// The profile whose chat receives the conversation; none for Ask AI
    pub profile_id: Option<String>,
}
