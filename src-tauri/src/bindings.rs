//! The TypeScript declarations of everything that crosses the IPC boundary:
//! the payloads of the commands and events, and the error codes.
//!
//! `pnpm generate:desktop` has this test write them to `TYCO_BINDINGS_OUT`,
//! formats them into `@tyco/shared` with the hash of what was written, and
//! builds the command signatures on them. Without the variable the test
//! fails while that hash is stale.

use std::any::TypeId;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use ts_rs::{Config, TypeVisitor, TS};

use crate::errors::{ErrorCode, ErrorPayload};

const OUTPUT: &str = "../packages/shared/src/generated/desktop-types.ts";
/// The line of the formatted file that names the hash of the raw bindings.
const HASH_PREFIX: &str = "// Source hash: ";

/// Types the bindings refer to by name but that are declared on the
/// TypeScript side: what the backend keeps as opaque JSON.
const IMPORTS: &str = "\
import type { PluginManifest } from '@tyco/plugin-sdk'
import type { ChatMessagePart } from '../desktop/chat'
import type { UserConfig } from '../user-config'
";

struct Declarations<'a> {
    cfg: &'a Config,
    seen: HashSet<TypeId>,
    by_name: BTreeMap<String, String>,
}

impl TypeVisitor for Declarations<'_> {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        let is_declared = T::output_path().is_some();
        if is_declared && !self.seen.insert(TypeId::of::<T>()) {
            return;
        }
        if is_declared {
            let mut declaration = T::docs().unwrap_or_default();
            declaration.push_str("export ");
            declaration.push_str(&T::decl(self.cfg));
            let name = T::ident(self.cfg);
            if let Some(previous) = self.by_name.insert(name.clone(), declaration.clone()) {
                assert_eq!(
                    previous, declaration,
                    "two Rust types are named {name} in TypeScript"
                );
            }
        }
        T::visit_dependencies(self);
    }
}

/// Every type a command takes or returns; the rest is reached from these.
fn visit_command_types(visitor: &mut impl TypeVisitor) {
    use crate::commands;
    use crate::models;
    use crate::services;

    visitor.visit::<ErrorPayload>();
    visitor.visit::<crate::ipc::SessionStatePatch>();
    visitor.visit::<commands::action_logs::ClientLogLevel>();
    visitor.visit::<commands::chat_images::ChatImageMeta>();
    visitor.visit::<commands::system::ClipboardImageMeta>();
    visitor.visit::<commands::chat_images::ChatFileMeta>();
    visitor.visit::<commands::net::SocketFrameMeta>();
    visitor.visit::<commands::plugins::PluginPackagePreview>();
    visitor.visit::<models::ScriptActionRequest>();
    visitor.visit::<models::Chat>();
    visitor.visit::<models::ChatAttachment>();
    visitor.visit::<models::ChatAttachmentFile>();
    visitor.visit::<models::ChatImage>();
    visitor.visit::<models::ScreenshotCaptureMode>();
    visitor.visit::<models::CropRect>();
    visitor.visit::<models::ChatSummary>();
    visitor.visit::<models::Dialog>();
    visitor.visit::<models::DialogSummary>();
    visitor.visit::<models::EditorHistoryEntry>();
    visitor.visit::<models::EditorHistoryFailure>();
    visitor.visit::<models::DesktopSnapshot>();
    visitor.visit::<models::EditorHistoryItem>();
    visitor.visit::<models::SessionState>();
    visitor.visit::<models::StorageInfo>();
    visitor.visit::<services::platform::system_info::SystemInfo>();
    visitor.visit::<models::StorageKind>();
    visitor.visit::<models::UserDataRelocationMode>();
    visitor.visit::<models::SettingsConflictEvent>();
    visitor.visit::<services::storage::user_data_relocation::UserDataTarget>();
    visitor.visit::<services::activation::ActivationMode>();
    visitor.visit::<services::activation::metrics::ActivationMetricMark>();
    visitor.visit::<services::ai_tools::permissions::ToolCallContext>();
    visitor.visit::<services::ai_tools::files::AiFileChangePreview>();
    visitor.visit::<services::ai_tools::files::AiAttachedFile>();
    visitor.visit::<services::ai_tools::files::AiFileRoot>();
    visitor.visit::<services::ai_tools::files::AiFileToolOutput>();
    visitor.visit::<services::ai_tools::files::AiFileToolRequest>();
    visitor.visit::<services::ai_tools::web::AiWebToolOutput>();
    visitor.visit::<services::ai_tools::web::AiWebToolRequest>();
    visitor.visit::<services::ai_tools::web::WebSearchResultItem>();
    visitor.visit::<services::ai_tools::http::HttpToolRequest>();
    visitor.visit::<services::ai_tools::http::HttpPreparedInfo>();
    visitor.visit::<services::ai_tools::http::HttpToolOutput>();
    visitor.visit::<services::net::address::AddressClass>();
    visitor.visit::<services::ai_workspace::HttpAccess>();
    visitor.visit::<services::ai_workspace::HttpAccessSettings>();
    visitor.visit::<services::ai_workspace::HttpOriginAccess>();
    visitor.visit::<services::ai_workspace::HttpOriginApproval>();
    visitor.visit::<services::ai_workspace::HttpSecretGrant>();
    visitor.visit::<services::ai_workspace::HttpCommandSettings>();
    visitor.visit::<services::ai_workspace::HttpSettings>();
    visitor.visit::<services::ai_workspace::ProfileFilesAccess>();
    visitor.visit::<services::ai_workspace::ProfileChatApprovals>();
    visitor.visit::<services::ai_workspace::AiProfile>();
    visitor.visit::<services::ai_workspace::AiProject>();
    visitor.visit::<services::ai_workspace::ProfileSoul>();
    visitor.visit::<services::ai_workspace::WorkspaceInfo>();
    visitor.visit::<services::ai_workspace::WorkspaceStatus>();
    visitor.visit::<services::billing_auth::BillingAuthStatus>();
    visitor.visit::<services::ai_workspace::WorkspaceFolder>();
    visitor.visit::<services::ai_workspace::WorkspaceFolderKind>();
    visitor.visit::<services::ai_workspace::WorkspaceChatHistory>();
    visitor.visit::<services::ai_workspace::WorkspaceHistoryStorage>();
    visitor.visit::<services::ai_workspace::MovedEntity>();
    visitor.visit::<services::ai_workspace::ProjectConversion>();
    visitor.visit::<services::ai_workspace::ProjectTransferPreview>();
    visitor.visit::<services::ai_workspace::entity_files::TreeSummary>();
    visitor.visit::<models::StorageChangedEvent>();
    visitor.visit::<models::WorkspaceChange>();
    visitor.visit::<services::ai_workspace::ProfileMemoryChange>();
    visitor.visit::<services::ai_workspace::ProfileMemoryChangeKind>();
    visitor.visit::<services::ai_workspace::ProfileMemoryJournalEntry>();
    visitor.visit::<services::ai_workspace::ProfileMemoryJournalFile>();
    visitor.visit::<services::ai_workspace::ProfileMemoryMode>();
    visitor.visit::<services::ai_workspace::ProfileToolSettings>();
    visitor.visit::<services::ai_workspace::ToolState>();
    visitor.visit::<services::ai_workspace::ProfileMemorySearchResult>();
    visitor.visit::<services::ai_workspace::ProfileMemoryTopic>();
    visitor.visit::<services::custom_actions::CommandRunRecord>();
    visitor.visit::<services::custom_actions::ScriptExecutionResult>();
    visitor.visit::<services::external::access::AccessDecision>();
    visitor.visit::<services::external::api::JobCompletion>();
    visitor.visit::<services::external::api::CommandRunPayload>();
    visitor.visit::<services::runtime::QuietRunLabels>();
    visitor.visit::<services::external::command_library::OperationCatalogEntry>();
    visitor.visit::<services::hotkeys::HotkeyApplyRequest>();
    visitor.visit::<services::hotkeys::HotkeyApplyResult>();
    visitor.visit::<services::hotkeys::HotkeyProviderInfo>();
    visitor.visit::<services::net::http::FetchEvent>();
    visitor.visit::<services::net::http::FetchRequest>();
    visitor.visit::<services::net::socket::SocketEvent>();
    visitor.visit::<services::net::socket::SocketRequest>();
    visitor.visit::<services::platform::InputRegion>();
    visitor.visit::<services::plugins::InstalledPlugin>();
    visitor.visit::<services::secrets::SecretStatus>();
    visitor.visit::<services::secrets::VaultState>();
    visitor.visit::<services::selection_replace::SelectionFinishStatus>();
    visitor.visit::<services::platform::TextInsertionStatus>();
    visitor.visit::<services::status_overlay::StatusOverlayRequest>();
    visitor.visit::<services::voice::CaptureEvent>();
    visitor.visit::<services::voice::apps::AudioAppsEvent>();
    visitor.visit::<services::voice::AudioApp>();
    visitor.visit::<services::voice::AudioInputDevice>();
    visitor.visit::<services::runtime::subtitles_window::WindowGeometry>();
    visitor.visit::<services::runtime::subtitles_window::SubtitlesView>();
    visitor.visit::<services::runtime::subtitles_window::SubtitlesSnapshot>();
    visitor.visit::<services::runtime::subtitles_window::SubtitlesAction>();
    visitor.visit::<services::voice::VoiceCaptureInfo>();
    visitor.visit::<tyco_activation_protocol::Job>();
}

fn render() -> String {
    let cfg = Config::new().with_large_int("number");
    let mut declarations = Declarations {
        cfg: &cfg,
        seen: HashSet::new(),
        by_name: BTreeMap::new(),
    };
    visit_command_types(&mut declarations);
    crate::events::visit_payloads(&mut declarations);

    let mut out = String::from(IMPORTS);
    for declaration in declarations.by_name.values() {
        out.push('\n');
        out.push_str(declaration);
        out.push('\n');
    }

    out.push_str("\n/** Every code a failed desktop command reports. */\n");
    out.push_str("export const DESKTOP_ERROR_CODES = [\n");
    for code in ErrorCode::ALL {
        out.push_str(&format!("  {},\n", serde_json::to_string(code).unwrap()));
    }
    out.push_str("] as const satisfies readonly DesktopErrorCode[]\n");

    out.push_str("\n/** The payload of every event the backend sends to the webviews. */\n");
    out.push_str("export interface DesktopEventPayloads {\n");
    for (name, payload) in crate::events::typescript_payloads(&cfg) {
        out.push_str(&format!("  '{name}': {payload}\n"));
    }
    out.push_str("}\n");
    out
}

#[test]
fn bindings_are_current() {
    let rendered = render();
    if let Ok(out) = std::env::var("TYCO_BINDINGS_OUT") {
        std::fs::write(out, rendered).unwrap();
        return;
    }
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(OUTPUT);
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    let hash = crate::services::sha256::sha256_hex(&rendered);
    assert!(
        current
            .lines()
            .any(|line| line == format!("{HASH_PREFIX}{hash}")),
        "{} is stale; run pnpm generate:desktop",
        path.display()
    );
}
