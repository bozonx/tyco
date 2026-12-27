use std::io::Read;
use std::path::Path;

use super::sandbox::Resolved;
use super::{
    Access, AiFileToolOutput, ConversationFiles, DirEntry, EntryKind, MAX_READ_BYTES,
    MAX_WRITE_BYTES,
};
use crate::errors::AppError;
use crate::services::ai_tools::file_search;
use crate::services::ai_workspace::ProjectAccessMode;

pub(super) const DEFAULT_READ_LINES: usize = 2000;
/// The bytes looked at to tell a binary file from a text one.
const BINARY_PROBE_BYTES: usize = 8192;

impl ConversationFiles<'_> {
    pub(super) fn list_dir(
        &self,
        path: &str,
        depth: Option<usize>,
        pattern: Option<&str>,
        include_ignored: bool,
    ) -> Result<AiFileToolOutput, AppError> {
        if path
            .split(['/', '\\'])
            .all(|part| part.is_empty() || part == ".")
        {
            let entries = self
                .roots
                .iter()
                .filter(|root| root.read != ProjectAccessMode::Deny)
                .map(|root| DirEntry::new(format!("{}/", root.path), EntryKind::Dir))
                .collect();
            return Ok(AiFileToolOutput::ListDir {
                path: String::new(),
                entries,
                is_truncated: false,
                ignored_file_count: 0,
            });
        }
        let target = self.resolve(path, Access::Read, true)?;
        if !target.path.is_dir() {
            return Err(AppError::invalid_input(format!("{path} is not a folder")));
        }
        let listing = file_search::list(
            &target,
            &file_search::ListOptions {
                depth,
                pattern,
                include_ignored,
                sensitive: self.sensitive(),
            },
        )?;
        Ok(AiFileToolOutput::ListDir {
            path: target.virtual_path(),
            entries: listing.entries,
            is_truncated: listing.is_truncated,
            ignored_file_count: listing.ignored_file_count,
        })
    }

    /// Reads a PDF or a DOCX of a root or of the attachments, for the webview
    /// to extract its text from: the bytes of `read_file`, with its checks.
    pub fn read_bytes(&self, path: &str) -> Result<Vec<u8>, AppError> {
        let is_attachment = super::attachments::attachment_part(path).is_some();
        if !is_attachment {
            super::permissions::ensure_file_tool_allowed(&self.config, "read_file")?;
        }
        if is_attachment {
            if !matches!(file_format(Path::new(path)), FileFormat::Document(_)) {
                return Err(AppError::invalid_input(format!(
                    "{path} is not a PDF or DOCX: read it with read_file"
                )));
            }
            return self.attachment_bytes(path);
        }
        let target = self.resolve(path, Access::Read, true)?;
        if !matches!(file_format(&target.path), FileFormat::Document(_)) {
            return Err(AppError::invalid_input(format!(
                "{path} is not a PDF or DOCX: read it with read_file"
            )));
        }
        read_scoped_bytes(&target, path, MAX_READ_BYTES)
    }

    pub(super) fn read_file(
        &self,
        path: &str,
        offset: Option<usize>,
        limit: Option<usize>,
        max_characters: Option<usize>,
        character_offset: Option<usize>,
    ) -> Result<AiFileToolOutput, AppError> {
        let target = self.resolve(path, Access::Read, true)?;
        let meta = target.directory.metadata(target.relative_path())?;
        if meta.is_dir() {
            return Err(AppError::invalid_input(format!(
                "{path} is a folder: list it with list_dir"
            )));
        }
        if meta.len() > MAX_READ_BYTES {
            return Err(AppError::ResourceLimit(format!(
                "{path} is {} bytes, too large to read: search it with search_files instead",
                meta.len()
            )));
        }
        match file_format(&target.path) {
            FileFormat::Text => {}
            FileFormat::Document(media_type) => {
                return Ok(AiFileToolOutput::ReadDocument {
                    path: target.virtual_path(),
                    media_type: media_type.into(),
                })
            }
            FileFormat::Unsupported(extension) => return Err(unreadable(path, extension)),
        }
        let bytes = read_scoped_bytes(&target, path, MAX_READ_BYTES)?;
        let version = version_of(&bytes);
        let text = text_of(bytes, path)?;
        let page = page_lines_from(
            &text,
            offset.unwrap_or(1),
            limit.unwrap_or(DEFAULT_READ_LINES),
            max_characters.unwrap_or(usize::MAX),
            character_offset.unwrap_or(0),
        )?;
        Ok(AiFileToolOutput::ReadFile {
            path: target.virtual_path(),
            content: page.content,
            start_line: page.start_line,
            end_line: page.end_line,
            total_lines: page.total_lines,
            next_offset: page.next_offset,
            next_character_offset: page.next_character_offset,
            version: Some(version),
        })
    }
}

/// What the file tools make of a file, by its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::services::ai_tools) enum FileFormat {
    /// Read as text when its bytes are text, which is checked too.
    Text,
    /// A PDF or a DOCX, whose text the webview extracts; never written.
    Document(&'static str),
    /// A format known not to be text, by its extension: never opened.
    Unsupported(&'static str),
}

/// The extensions of the formats the tools do not open: images, media,
/// archives, programs, office files other than DOCX, fonts and databases.
const UNSUPPORTED_EXTENSIONS: &[&str] = &[
    // images
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "icns", "tif", "tiff", "heic", "heif",
    "avif", "psd", "xcf", "raw", "cr2", "nef", "dng", //
    // audio and video
    "mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac", "wma", "mid", "midi", "mp4", "m4v",
    "mkv", "avi", "mov", "webm", "wmv", "flv", "mpg", "mpeg", "3gp", //
    // archives and disk images
    "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "lz", "lzma", "cab", "iso", "img",
    "dmg", "vhd", "vhdx", "qcow2", //
    // programs, libraries and packages
    "exe", "dll", "so", "dylib", "bin", "o", "obj", "a", "lib", "class", "jar", "war", "wasm",
    "pyc", "pyo", "msi", "deb", "rpm", "apk", "aab", "ipa", "appimage", "snap", "flatpak", //
    // office documents other than DOCX
    "doc", "dot", "dotx", "docm", "xls", "xlsx", "xlsm", "ppt", "pptx", "odt", "ods", "odp", "odg",
    "pages", "numbers", "key", "epub", "mobi", "djvu", //
    // fonts
    "ttf", "otf", "woff", "woff2", "eot", //
    // databases
    "sqlite", "sqlite3", "db", "mdb", "accdb", "realm",
];

pub(in crate::services::ai_tools) fn file_format(path: &Path) -> FileFormat {
    let Some(extension) = path.extension() else {
        return FileFormat::Text;
    };
    let extension = extension.to_string_lossy().to_ascii_lowercase();
    match extension.as_str() {
        "pdf" => FileFormat::Document("application/pdf"),
        "docx" => FileFormat::Document(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
        _ => UNSUPPORTED_EXTENSIONS
            .iter()
            .find(|known| **known == extension)
            .map_or(FileFormat::Text, |known| FileFormat::Unsupported(known)),
    }
}

/// Why a file of a format the tools do not open is not read.
pub(super) fn unreadable(shown: &str, extension: &str) -> AppError {
    AppError::invalid_input(format!(
        "{shown} is a .{extension} file, which the file tools cannot open: they read text files, PDF and DOCX"
    ))
}

/// The version of a file's bytes, see `AiFileToolOutput::ReadFile`.
pub(super) fn version_of(bytes: &[u8]) -> String {
    crate::services::sha256::sha256_hex(bytes)
}

/// The text of the bytes of a file; a binary one is refused.
pub(super) fn text_of(bytes: Vec<u8>, shown: &str) -> Result<String, AppError> {
    if bytes[..bytes.len().min(BINARY_PROBE_BYTES)].contains(&0) {
        return Err(AppError::invalid_input(format!("{shown} is a binary file")));
    }
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    };
    Ok(text
        .strip_prefix('\u{feff}')
        .map(str::to_string)
        .unwrap_or(text))
}

/// The text of a file a write or an edit is to change, with its version.
pub(super) struct ExistingText {
    pub text: String,
    pub version: String,
}

pub(super) fn read_existing_text(
    target: &Resolved<'_>,
    shown: &str,
) -> Result<ExistingText, AppError> {
    let bytes = read_scoped_bytes(target, shown, MAX_WRITE_BYTES as u64)?;
    if bytes.contains(&0) {
        return Err(AppError::invalid_input(format!("{shown} is a binary file")));
    }
    let version = version_of(&bytes);
    // Editing must never replace undecodable bytes elsewhere in the file.
    // Keep a UTF-8 BOM so that an unrelated edit preserves the encoding marker.
    let text = String::from_utf8(bytes).map_err(|_| {
        AppError::invalid_input(format!("{shown} is not UTF-8 and cannot be edited safely"))
    })?;
    Ok(ExistingText { text, version })
}

/// Bound the actual read as well as metadata: another writer may grow the file.
fn read_scoped_bytes(
    target: &Resolved<'_>,
    shown: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, AppError> {
    let file = crate::services::platform::filesystem::open_read(
        &target.directory,
        target.relative_path(),
    )?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(AppError::invalid_input(format!("{shown} is not a file")));
    }
    let too_large = || AppError::ResourceLimit(format!("{shown} is too large to read or edit"));
    if metadata.len() > max_bytes {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Err(too_large());
    }
    Ok(bytes)
}

pub(in crate::services::ai_tools) struct LinePage {
    pub content: String,
    pub start_line: usize,
    pub end_line: usize,
    pub total_lines: usize,
    pub next_offset: Option<usize>,
    pub next_character_offset: Option<usize>,
}

/// Whole lines from `offset` (from 1), at most `limit` of them and
/// `max_characters` in all; a partial line has a continuation cursor.
#[cfg(test)]
pub(in crate::services::ai_tools) fn page_lines(
    text: &str,
    offset: usize,
    limit: usize,
    max_characters: usize,
) -> Result<LinePage, AppError> {
    page_lines_from(text, offset, limit, max_characters, 0)
}

pub(in crate::services::ai_tools) fn page_lines_from(
    text: &str,
    offset: usize,
    limit: usize,
    max_characters: usize,
    character_offset: usize,
) -> Result<LinePage, AppError> {
    if max_characters == 0 {
        return Err(AppError::invalid_input(
            "maxCharacters must be greater than zero",
        ));
    }
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let total_lines = lines.len();
    let start = offset.max(1) - 1;
    if total_lines == 0 {
        return Ok(LinePage {
            content: String::new(),
            start_line: 0,
            end_line: 0,
            total_lines,
            next_offset: None,
            next_character_offset: None,
        });
    }
    if start >= total_lines {
        return Err(AppError::invalid_input(format!(
            "Offset {offset} is past the end: the file has {total_lines} lines"
        )));
    }
    if character_offset > 0 && character_offset >= lines[start].chars().count() {
        return Err(AppError::invalid_input(
            "characterOffset is past the end of the line",
        ));
    }
    let mut next_character_offset = None;
    let mut content = String::new();
    let mut characters = 0;
    let mut end = start;
    for (index, line) in lines.iter().skip(start).take(limit.max(1)).enumerate() {
        let skipped = if index == 0 { character_offset } else { 0 };
        let count = line.chars().count() - skipped;
        if characters + count > max_characters {
            if end == start {
                content = line.chars().skip(skipped).take(max_characters).collect();
                next_character_offset = Some(skipped + max_characters);
            }
            break;
        }
        content.extend(line.chars().skip(skipped));
        characters += count;
        end += 1;
    }
    Ok(LinePage {
        content,
        start_line: start + 1,
        end_line: if next_character_offset.is_some() {
            end + 1
        } else {
            end
        },
        total_lines,
        next_offset: (end < total_lines).then_some(end + 1),
        next_character_offset,
    })
}
