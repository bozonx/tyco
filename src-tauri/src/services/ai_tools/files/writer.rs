use std::io;
use std::path::Path;

use super::scoped_io;

use super::reader::{file_format, read_existing_text, version_of, FileFormat};
use super::sandbox::Resolved;
use super::{
    Access, AiFileChangePreview, AiFileToolOutput, AiFileToolRequest, ConversationFiles, TextEdit,
    MAX_WRITE_BYTES,
};
use crate::errors::AppError;

impl ConversationFiles<'_> {
    pub(super) fn write_file(
        &self,
        path: &str,
        content: &str,
        create_only: bool,
        read_version: Option<&str>,
    ) -> Result<AiFileToolOutput, AppError> {
        ensure_write_size(content.len())?;
        let target = self.resolve(path, Access::Write, true)?;
        let is_created = existing_text_file(&target, path)?.is_none();
        if create_only && !is_created {
            return Err(AppError::invalid_input(format!(
                "{path} already exists: read it, then replace it without createOnly or edit it"
            )));
        }
        if !is_created {
            let existing = read_existing_text(&target, path)?;
            ensure_read_version(path, &existing.version, read_version)?;
        }
        let (parent, name) = target.parent(true)?;
        scoped_io::write_file(&parent, name, content.as_bytes(), !create_only)?;
        Ok(AiFileToolOutput::WriteFile {
            path: target.virtual_path(),
            is_created,
            bytes: content.len(),
            version: version_of(content.as_bytes()),
        })
    }

    pub(super) fn edit_file(
        &self,
        path: &str,
        edits: &[TextEdit],
        read_version: Option<&str>,
    ) -> Result<AiFileToolOutput, AppError> {
        let target = self.resolve(path, Access::Write, true)?;
        let (after, replacement_count) = edited_text(&target, path, edits, read_version)?.1;
        let (parent, name) = target.parent(false)?;
        scoped_io::write_file(&parent, name, after.as_bytes(), true)?;
        Ok(AiFileToolOutput::EditFile {
            path: target.virtual_path(),
            replacement_count,
            version: version_of(after.as_bytes()),
        })
    }

    pub(super) fn move_path(&self, from: &str, to: &str) -> Result<AiFileToolOutput, AppError> {
        let source = self.resolve(from, Access::Delete, false)?;
        let destination = self.resolve(to, Access::Write, false)?;
        if source.is_root() || destination.is_root() {
            return Err(AppError::invalid_input("A root folder cannot be moved"));
        }
        let (source_parent, source_name) = source.parent(false)?;
        let meta = source_parent.symlink_metadata(source_name)?;
        if meta.is_dir() && destination.path.starts_with(&source.path) {
            return Err(AppError::invalid_input(
                "A folder cannot be moved into itself",
            ));
        }
        if meta.is_dir() {
            let dir = source_parent.open_dir(source_name)?;
            scoped_io::ensure_no_repository(&dir, from)?;
            scoped_io::ensure_no_sensitive(&dir, self.sensitive(), from)?;
        }
        let (destination_parent, destination_name) = destination.parent(true)?;
        match destination_parent.symlink_metadata(destination_name) {
            Ok(_) => return Err(AppError::invalid_input(format!("{to} already exists"))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        if let Err(error) = crate::services::platform::filesystem::rename_no_replace(
            &source_parent,
            source_name,
            &destination_parent,
            destination_name,
        ) {
            if error.kind() != io::ErrorKind::CrossesDevices {
                return Err(error.into());
            }
            if meta.is_dir() {
                scoped_io::copy_move_dir(
                    &source_parent,
                    source_name,
                    &destination_parent,
                    destination_name,
                )?;
            } else if meta.is_file() {
                scoped_io::copy_move(
                    &source_parent,
                    source_name,
                    &destination_parent,
                    destination_name,
                )?;
            } else {
                return Err(error.into());
            }
        }
        Ok(AiFileToolOutput::MovePath {
            from: source.virtual_path(),
            to: destination.virtual_path(),
        })
    }

    /// What a write or an edit would change, without changing anything.
    pub fn preview(&self, request: AiFileToolRequest) -> Result<AiFileChangePreview, AppError> {
        if self.is_profile_command {
            return Err(AppError::invalid_input(
                "A profile command cannot preview a file change",
            ));
        }
        self.ensure_tool_allowed(&request)?;
        match &request {
            AiFileToolRequest::WriteFile { path, .. }
            | AiFileToolRequest::EditFile { path, .. } => self.ensure_writable(path)?,
            _ => {}
        }
        match request {
            AiFileToolRequest::WriteFile {
                path,
                content,
                create_only,
                read_version,
            } => {
                ensure_write_size(content.len())?;
                let target = self.resolve(&path, Access::Write, true)?;
                let before = match existing_text_file(&target, &path)? {
                    Some(()) => {
                        if create_only {
                            return Err(AppError::invalid_input(format!("{path} already exists")));
                        }
                        let existing = read_existing_text(&target, &path)?;
                        ensure_read_version(&path, &existing.version, read_version.as_deref())?;
                        Some(existing.text)
                    }
                    None => None,
                };
                Ok(AiFileChangePreview {
                    path: target.virtual_path(),
                    before,
                    after: content,
                })
            }
            AiFileToolRequest::EditFile {
                path,
                edits,
                read_version,
            } => {
                let target = self.resolve(&path, Access::Write, true)?;
                let (before, (after, _)) =
                    edited_text(&target, &path, &edits, read_version.as_deref())?;
                Ok(AiFileChangePreview {
                    path: target.virtual_path(),
                    before: Some(before),
                    after,
                })
            }
            _ => Err(AppError::invalid_input(
                "Only a write or an edit has a preview",
            )),
        }
    }
}

/// Some for a file that exists, none for one a write creates; refuses a
/// folder and a file of a format the tools do not write.
fn existing_text_file(target: &Resolved<'_>, shown: &str) -> Result<Option<()>, AppError> {
    if target.is_root() {
        return Err(AppError::invalid_input(format!("{shown} is a folder")));
    }
    ensure_text_format(&target.path, shown)?;
    match target.directory.metadata(target.relative_path()) {
        Ok(metadata) if metadata.is_dir() => {
            Err(AppError::invalid_input(format!("{shown} is a folder")))
        }
        Ok(_) => Ok(Some(())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// The text of a file before and after its edits, once the edits are
/// checked to apply to the version the conversation read.
fn edited_text(
    target: &Resolved<'_>,
    shown: &str,
    edits: &[TextEdit],
    read_version: Option<&str>,
) -> Result<(String, (String, usize)), AppError> {
    ensure_text_format(&target.path, shown)?;
    let existing = read_existing_text(target, shown)?;
    ensure_read_version(shown, &existing.version, read_version)?;
    let edited = apply_edits(&existing.text, edits)?;
    Ok((existing.text, edited))
}

/// Refuses a change to a file the conversation has not read, or that changed
/// since it read it: the model would change what it has not seen.
fn ensure_read_version(
    shown: &str,
    current: &str,
    read_version: Option<&str>,
) -> Result<(), AppError> {
    match read_version {
        Some(version) if version == current => Ok(()),
        Some(_) => Err(AppError::invalid_input(format!(
            "{shown} changed since you last read it: read it again before changing it"
        ))),
        None => Err(AppError::invalid_input(format!(
            "Read {shown} with read_file before changing it"
        ))),
    }
}

/// The tools write text only: never a document or a binary format.
fn ensure_text_format(path: &Path, shown: &str) -> Result<(), AppError> {
    let extension = match file_format(path) {
        FileFormat::Text => return Ok(()),
        FileFormat::Document(_) => path
            .extension()
            .map(|extension| extension.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default(),
        FileFormat::Unsupported(extension) => extension.to_string(),
    };
    Err(AppError::invalid_input(format!(
        "{shown} is a .{extension} file: the file tools write text files only"
    )))
}

/// The text with every edit applied in turn: all of them or none.
pub(in crate::services::ai_tools) fn apply_edits(
    text: &str,
    edits: &[TextEdit],
) -> Result<(String, usize), AppError> {
    if edits.is_empty() {
        return Err(AppError::invalid_input(
            "edits is empty: name at least one oldText and newText",
        ));
    }
    let mut result = text.to_string();
    let mut replacement_count = 0;
    for (index, edit) in edits.iter().enumerate() {
        let (edited, count) = apply_edit(&result, &edit.old_text, &edit.new_text, edit.replace_all)
            .map_err(|error| match error {
                AppError::InvalidInput(message) if edits.len() > 1 => {
                    AppError::InvalidInput(format!(
                        "Edit {} of {}: {message}; no edit was made",
                        index + 1,
                        edits.len()
                    ))
                }
                other => other,
            })?;
        result = edited;
        replacement_count += count;
    }
    Ok((result, replacement_count))
}

/// The text with `old_text` replaced: exactly once, or everywhere with
/// `replace_all`. Line ends of the file are kept when the model wrote `\n`.
pub(in crate::services::ai_tools) fn apply_edit(
    text: &str,
    old_text: &str,
    new_text: &str,
    replace_all: bool,
) -> Result<(String, usize), AppError> {
    if old_text.is_empty() {
        return Err(AppError::invalid_input(
            "oldText is empty: write the whole file with write_file instead",
        ));
    }
    let (old_text, new_text) =
        if !text.contains(old_text) && text.contains("\r\n") && !old_text.contains("\r\n") {
            (
                old_text.replace('\n', "\r\n"),
                new_text.replace("\r\n", "\n").replace('\n', "\r\n"),
            )
        } else {
            (old_text.to_string(), new_text.to_string())
        };
    let count = text.matches(old_text.as_str()).count();
    if count > 0 && (count == 1 || replace_all) {
        let result_bytes = count
            .checked_mul(new_text.len())
            .and_then(|added| (text.len() - count * old_text.len()).checked_add(added))
            .ok_or_else(|| AppError::ResourceLimit("The edited file is too large".into()))?;
        ensure_write_size(result_bytes)?;
    }
    match count {
        0 => Err(AppError::invalid_input(
            "oldText was not found in the file: read it again and copy the text exactly",
        )),
        1 => Ok((text.replacen(old_text.as_str(), &new_text, 1), 1)),
        _ if replace_all => Ok((text.replace(old_text.as_str(), &new_text), count)),
        _ => Err(AppError::invalid_input(format!(
            "oldText was found {count} times: add surrounding text to make it unique, or set replaceAll"
        ))),
    }
}

fn ensure_write_size(bytes: usize) -> Result<(), AppError> {
    if bytes > MAX_WRITE_BYTES {
        return Err(AppError::ResourceLimit(format!(
            "The content is larger than {MAX_WRITE_BYTES} bytes"
        )));
    }
    Ok(())
}
