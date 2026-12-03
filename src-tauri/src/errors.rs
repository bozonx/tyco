use serde::Serialize;
use thiserror::Error;
use ts_rs::TS;

/// Why a command failed. The variant decides the code the webview sees, so
/// pick the one that tells it what it could do about the failure.
#[derive(Debug, Error)]
pub enum AppError {
    /// The operation failed for a reason the app cannot name better, e.g. a
    /// system tool that reported an error.
    #[error("{0}")]
    Failed(String),
    /// Insertion failed after the text was placed on the clipboard.
    #[error("{0}")]
    PasteClipboardFallback(String),
    /// The config changed since the request read it.
    #[error("{0}")]
    ConfigConflict(String),
    /// What the operation needs is not there now: a device, a window, the
    /// system keychain, or the app is stopping.
    #[error("{0}")]
    ServiceUnavailable(String),
    /// Another operation holds what this one needs; it may succeed later.
    #[error("{0}")]
    Busy(String),
    /// The sound is taken by the dialog, which no other capture takes over.
    #[error("{0}")]
    CaptureBusy(String),
    /// The user or the system did not allow the operation.
    #[error("{0}")]
    PermissionDenied(String),
    /// A bound is reached, e.g. a queue or the memory of the session.
    #[error("{0}")]
    ResourceLimit(String),
    /// The request itself is wrong.
    #[error("{0}")]
    InvalidInput(String),
    /// What the request names does not exist.
    #[error("{0}")]
    NotFound(String),
    /// A file is larger than the operation accepts.
    #[error("{0}")]
    FileTooLarge(String),
    /// Stored or received data is malformed.
    #[error("{0}")]
    InvalidData(String),
    #[error("{0}")]
    UnsupportedConfig(String),
    /// The user data folder is not connected, or a newer Tyco laid it out
    /// and it is read only.
    #[error("{0}")]
    UserDataUnavailable(String),
    /// A command refers to a variable that has no value on this device.
    #[error("{0}")]
    VariableNotSet(String),
    /// The folder of the AI profiles is set on this device but not there,
    /// e.g. a disk that is not mounted.
    #[error("{0}")]
    WorkspaceUnavailable(String),
    /// An external project has no folder on this device.
    #[error("{0}")]
    ProjectUnavailable(String),
    /// The request was made for a state that has changed since, e.g. an
    /// activation a newer one replaced.
    #[error("{0}")]
    Stale(String),
    /// What the request would create is there already, e.g. a folder of
    /// that id: pick another one.
    #[error("{0}")]
    AlreadyExists(String),
    /// The file changed since the request read it, e.g. on another device:
    /// nothing was written.
    #[error("{0}")]
    StaleRevision(String),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

impl AppError {
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::InvalidInput(message.into())
    }

    pub fn invalid_data(message: impl Into<String>) -> Self {
        Self::InvalidData(message.into())
    }
}

macro_rules! error_codes {
    ($($(#[$doc:meta])* $code:ident),* $(,)?) => {
        /// What went wrong with a desktop command, for the webview to decide
        /// on; the message is for people.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
        #[serde(rename_all = "camelCase")]
        #[ts(rename = "DesktopErrorCode")]
        pub enum ErrorCode {
            $($(#[$doc])* $code),*
        }

        impl ErrorCode {
            #[cfg(test)]
            pub const ALL: &'static [ErrorCode] = &[$(ErrorCode::$code),*];
        }
    };
}

error_codes! {
    /// The operation failed; only the message says why.
    OperationFailed,
    /// Insertion failed and the text is available on the clipboard.
    PasteClipboardFallback,
    /// The config changed since the request read it: read it and try again.
    ConfigConflict,
    /// What the operation needs is not there now.
    ServiceUnavailable,
    /// Another operation holds what this one needs; it may succeed later.
    Busy,
    /// The sound is taken by the dialog: voice input waits until it stops.
    CaptureBusy,
    /// The user or the system did not allow the operation.
    PermissionDenied,
    /// A bound is reached.
    ResourceLimit,
    /// The request itself is wrong.
    InvalidInput,
    /// What the request names does not exist.
    NotFound,
    /// A file is larger than the operation accepts.
    FileTooLarge,
    /// The config was written by a newer version of the app.
    UnsupportedConfig,
    /// The user data folder is not connected, or it is read only.
    UserDataUnavailable,
    /// A command refers to a variable without a value on this device.
    VariableNotSet,
    /// The folder of the AI profiles is not there on this device.
    WorkspaceUnavailable,
    /// An external project has no folder on this device.
    ProjectUnavailable,
    /// The request was made for a state that has changed since.
    Stale,
    /// What the request would create is there already.
    AlreadyExists,
    /// The file changed since the request read it; nothing was written.
    StaleRevision,
    /// The runtime of the app failed.
    RuntimeError,
    /// Reading or writing a file failed.
    IoError,
    /// Stored or received data is malformed.
    InvalidData,
}

impl AppError {
    pub fn code(&self) -> ErrorCode {
        match self {
            Self::Failed(_) => ErrorCode::OperationFailed,
            Self::PasteClipboardFallback(_) => ErrorCode::PasteClipboardFallback,
            Self::ConfigConflict(_) => ErrorCode::ConfigConflict,
            Self::ServiceUnavailable(_) => ErrorCode::ServiceUnavailable,
            Self::Busy(_) => ErrorCode::Busy,
            Self::CaptureBusy(_) => ErrorCode::CaptureBusy,
            Self::PermissionDenied(_) => ErrorCode::PermissionDenied,
            Self::ResourceLimit(_) => ErrorCode::ResourceLimit,
            Self::InvalidInput(_) => ErrorCode::InvalidInput,
            Self::NotFound(_) => ErrorCode::NotFound,
            Self::FileTooLarge(_) => ErrorCode::FileTooLarge,
            Self::InvalidData(_) | Self::Json(_) => ErrorCode::InvalidData,
            Self::UnsupportedConfig(_) => ErrorCode::UnsupportedConfig,
            Self::UserDataUnavailable(_) => ErrorCode::UserDataUnavailable,
            Self::VariableNotSet(_) => ErrorCode::VariableNotSet,
            Self::WorkspaceUnavailable(_) => ErrorCode::WorkspaceUnavailable,
            Self::ProjectUnavailable(_) => ErrorCode::ProjectUnavailable,
            Self::Stale(_) => ErrorCode::Stale,
            Self::AlreadyExists(_) => ErrorCode::AlreadyExists,
            Self::StaleRevision(_) => ErrorCode::StaleRevision,
            Self::Tauri(_) => ErrorCode::RuntimeError,
            Self::Io(_) => ErrorCode::IoError,
        }
    }
}

/// How every failed command reaches the webview.
#[derive(Serialize, TS)]
#[ts(rename = "DesktopErrorPayload")]
pub struct ErrorPayload {
    pub code: ErrorCode,
    pub message: String,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        ErrorPayload {
            code: self.code(),
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipc_errors_preserve_codes_and_readable_messages() {
        let json_err = serde_json::from_str::<serde_json::Value>("{").unwrap_err();

        for (error, code) in [
            (
                AppError::Failed("Generic failure".into()),
                "operationFailed",
            ),
            (
                AppError::PasteClipboardFallback("Target refused the paste".into()),
                "pasteClipboardFallback",
            ),
            (AppError::Busy("Clipboard is busy".into()), "busy"),
            (AppError::CaptureBusy("Dialog".into()), "captureBusy"),
            (
                AppError::PermissionDenied("Accessibility is off".into()),
                "permissionDenied",
            ),
            (AppError::NotFound("Chat not found".into()), "notFound"),
            (
                AppError::InvalidData("Corrupted image".into()),
                "invalidData",
            ),
            (
                AppError::ConfigConflict("Changed in another window".into()),
                "configConflict",
            ),
            (
                AppError::ServiceUnavailable("Keychain is locked".into()),
                "serviceUnavailable",
            ),
            (
                AppError::ResourceLimit("Queue is full".into()),
                "resourceLimit",
            ),
            (
                AppError::InvalidInput("Invalid argument".into()),
                "invalidInput",
            ),
            (
                AppError::FileTooLarge("File size limit exceeded".into()),
                "fileTooLarge",
            ),
            (
                AppError::UnsupportedConfig("Config version 99".into()),
                "unsupportedConfig",
            ),
            (
                AppError::UserDataUnavailable("Not connected".into()),
                "userDataUnavailable",
            ),
            (
                AppError::VariableNotSet("NOTES_DIR".into()),
                "variableNotSet",
            ),
            (
                AppError::WorkspaceUnavailable("No workspace".into()),
                "workspaceUnavailable",
            ),
            (
                AppError::ProjectUnavailable("No folder".into()),
                "projectUnavailable",
            ),
            (AppError::Stale("Activation changed".into()), "stale"),
            (
                AppError::Io(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Denied",
                )),
                "ioError",
            ),
            (AppError::Json(json_err), "invalidData"),
        ] {
            assert_eq!(
                serde_json::to_value(&error).unwrap(),
                serde_json::json!({"code": code, "message": error.to_string()})
            );
        }
    }
}
