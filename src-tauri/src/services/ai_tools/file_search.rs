//! Walking the roots of the file tools: listing a folder and searching files
//! by name and content. `.gitignore` is respected, as in ripgrep, so the
//! model is not buried in build output; hidden files are walked like any
//! other, only `.git` and the files Tyco owns stay out. A listing names the
//! folders it does not go into, those `.gitignore` leaves out and those of
//! dependencies and caches (`GENERATED_FOLDERS`), and the files that may hold
//! secrets even when ignored; the clutter of systems and editors
//! (`CLUTTER_FILES`) is never shown.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use globset::{Glob, GlobMatcher};
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks, BinaryDetection, SearcherBuilder};
use ignore::{DirEntry as WalkEntry, WalkBuilder};

use super::files::{
    file_format, is_forbidden, virtual_path, Access, AiFileRoot, AiFileToolOutput,
    ConversationFiles, DirEntry, EntryKind, FileFormat, Resolved, SearchMatch, SkippedFolder,
};
use super::sensitive_files::{matches_name_glob, SensitiveFileAccess, SensitiveFiles};
use crate::errors::AppError;
use crate::services::ai_workspace::ProjectAccessMode;

pub const MAX_LIST_ENTRIES: usize = 500;
pub const MAX_LIST_DEPTH: usize = 5;
pub const MAX_SEARCH_MATCHES: usize = 200;
/// The files that may hold secrets a search names as not searched.
const MAX_SKIPPED_SENSITIVE: usize = 20;
/// Larger files are skipped by a content search.
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_MATCH_LINE_CHARACTERS: usize = 300;

/// Folders of dependencies and caches that tools make: a listing names them
/// without going in, a search leaves them out, unless one is the folder asked
/// for. Only names nobody gives a folder of their own.
const GENERATED_FOLDERS: &[&str] = &[
    "node_modules",
    "bower_components",
    "__pycache__",
    ".venv",
    ".tox",
    ".nox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".gradle",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".parcel-cache",
    ".terraform",
];

/// Files of systems and editors nobody asks about: never listed or searched.
const CLUTTER_FILES: &[&str] = &[
    ".DS_Store",
    "Thumbs.db",
    "ehthumbs.db",
    "desktop.ini",
    // the lock files of Microsoft Office and LibreOffice
    "~$*",
    ".~lock.*#",
    // swap files of Vim
    "*.swp",
    "*.swo",
];

fn is_generated_folder(name: &str) -> bool {
    GENERATED_FOLDERS
        .iter()
        .any(|folder| folder.eq_ignore_ascii_case(name))
}

fn is_clutter(name: &str) -> bool {
    CLUTTER_FILES
        .iter()
        .any(|pattern| matches_name_glob(pattern, name))
}

pub(super) fn glob(pattern: &str) -> Result<GlobMatcher, AppError> {
    Glob::new(&pattern.replace('\\', "/"))
        .map(|glob| glob.compile_matcher())
        .map_err(|error| AppError::InvalidInput(format!("Invalid pattern {pattern}: {error}")))
}

/// Whether a file matches a name pattern: by its name, or by its path inside
/// the folder for a pattern with `/` or `\`.
fn matches_name(matcher: &GlobMatcher, pattern: &str, path: &Path, base: &Path) -> bool {
    if pattern.contains('/') || pattern.contains('\\') {
        path.strip_prefix(base)
            .is_ok_and(|relative| matcher.is_match(relative))
    } else {
        path.file_name().is_some_and(|name| matcher.is_match(name))
    }
}

/// Whether an entry of a folder of a root stays out of every tool: the files
/// Tyco and git own, and clutter.
fn is_hidden_entry(target: &Resolved<'_>, path: &Path) -> bool {
    path.strip_prefix(&target.root_dir)
        .map_or(true, |relative| is_forbidden(target.root, relative))
        || path
            .file_name()
            .is_some_and(|name| is_clutter(&name.to_string_lossy()))
}

/// The walker over a folder of a root, without what the tools may not see
/// nor the generated folders below it; `.gitignore` is followed unless
/// `include_ignored`.
fn walker(target: &Resolved<'_>, max_depth: Option<usize>, include_ignored: bool) -> ignore::Walk {
    let root = target.root.clone();
    let root_dir = target.root_dir.clone();
    WalkBuilder::new(&target.path)
        .max_depth(max_depth)
        .require_git(false)
        .hidden(false)
        .git_ignore(!include_ignored)
        .git_exclude(!include_ignored)
        .git_global(!include_ignored)
        .ignore(!include_ignored)
        .parents(!include_ignored)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b))
        .filter_entry(move |entry| {
            let name = entry.file_name().to_string_lossy();
            if entry.depth() > 0
                && (is_clutter(&name)
                    || entry.file_type().is_some_and(|kind| kind.is_dir())
                        && is_generated_folder(&name))
            {
                return false;
            }
            entry
                .path()
                .strip_prefix(&root_dir)
                .map_or(true, |relative| !is_forbidden(&root, relative))
        })
        .build()
}

/// What a link met in a walk leads to, when that is inside its root and
/// not hidden from the tools; a link leading elsewhere or nowhere is left
/// out, as if it were not there. The walk does not enter a linked folder: its
/// files are listed where they are.
fn inner_link_target(target: &Resolved<'_>, link: &Path) -> Option<std::fs::Metadata> {
    let real = std::fs::canonicalize(link).ok()?;
    let relative = real.strip_prefix(&target.root_dir).ok()?;
    if is_forbidden(target.root, relative) {
        return None;
    }
    std::fs::metadata(&real).ok()
}

/// Whether an entry may hold secrets: by its own name, or, for a link, by
/// what it leads to, so that `notes.txt` linked to `.env` counts as `.env`.
fn is_sensitive_entry(target: &Resolved<'_>, sensitive: &SensitiveFiles, path: &Path) -> bool {
    let is_sensitive_at = |path: &Path| {
        path.strip_prefix(&target.root_dir)
            .is_ok_and(|relative| sensitive.is_sensitive(relative))
    };
    is_sensitive_at(path)
        || std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
            && std::fs::canonicalize(path).is_ok_and(|real| is_sensitive_at(&real))
}

/// The metadata of an entry, or of what a link leads to; `None` for a link
/// the tools do not follow.
fn path_metadata(target: &Resolved<'_>, path: &Path, is_link: bool) -> Option<std::fs::Metadata> {
    if is_link {
        inner_link_target(target, path)
    } else {
        std::fs::metadata(path).ok()
    }
}

fn entry_metadata(target: &Resolved<'_>, entry: &WalkEntry) -> Option<std::fs::Metadata> {
    if entry.path_is_symlink() {
        inner_link_target(target, entry.path())
    } else {
        entry.metadata().ok()
    }
}

/// When a file was last changed, in milliseconds since the Unix epoch.
fn modified_at(meta: &std::fs::Metadata) -> Option<u64> {
    let since_epoch = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(since_epoch.as_millis()).ok()
}

/// How many entries a folder holds that the tools may see.
fn item_count(target: &Resolved<'_>, dir: &Path) -> Option<u64> {
    let entries = std::fs::read_dir(dir).ok()?;
    Some(
        entries
            .flatten()
            .filter(|entry| !is_hidden_entry(target, &entry.path()))
            .count() as u64,
    )
}

/// What a listing is asked for.
pub(super) struct ListOptions<'a> {
    pub depth: Option<usize>,
    /// A glob the listed files match; folders are then not listed.
    pub pattern: Option<&'a str>,
    pub include_ignored: bool,
    pub sensitive: &'a SensitiveFiles,
}

pub(super) struct Listing {
    pub entries: Vec<DirEntry>,
    pub is_truncated: bool,
    pub ignored_file_count: usize,
}

/// One entry found, before it is named as the model sees it.
struct Found {
    path: PathBuf,
    entry: DirEntry,
}

/// Paths in the order of a walk: a folder, then what it holds.
fn walk_order(a: &Path, b: &Path) -> Ordering {
    a.components()
        .map(|component| component.as_os_str().to_owned())
        .collect::<Vec<OsString>>()
        .cmp(
            &b.components()
                .map(|component| component.as_os_str().to_owned())
                .collect(),
        )
}

/// The entries of a folder, `depth` levels down.
pub(super) fn list(target: &Resolved<'_>, options: &ListOptions<'_>) -> Result<Listing, AppError> {
    let depth = options.depth.unwrap_or(1).clamp(1, MAX_LIST_DEPTH);
    let matcher = options.pattern.map(glob).transpose()?;
    let sensitive = options.sensitive;
    let is_sensitive = |path: &Path| is_sensitive_entry(target, sensitive, path);
    let matches_pattern = |path: &Path| match (&matcher, options.pattern) {
        (Some(matcher), Some(pattern)) => matches_name(matcher, pattern, path, &target.path),
        _ => true,
    };
    let entry_of = |path: &Path, meta: &std::fs::Metadata| {
        let mut shown = virtual_path(target.root, &target.root_dir, path);
        if meta.is_dir() {
            shown.push('/');
            DirEntry {
                is_sensitive: is_sensitive(path),
                ..DirEntry::new(shown, EntryKind::Dir)
            }
        } else {
            DirEntry {
                size: Some(meta.len()),
                modified_at: modified_at(meta),
                is_sensitive: is_sensitive(path),
                ..DirEntry::new(shown, EntryKind::File)
            }
        }
    };

    let mut found = Vec::new();
    let mut walked = HashSet::new();
    // the folders whose content the walk listed, to find what it left out
    let mut opened = vec![target.path.clone()];
    let mut is_cut = false;
    for entry in walker(target, Some(depth), options.include_ignored).flatten() {
        if entry.depth() == 0 {
            continue;
        }
        if found.len() > MAX_LIST_ENTRIES {
            is_cut = true;
            break;
        }
        walked.insert(entry.path().to_path_buf());
        let Some(meta) = entry_metadata(target, &entry) else {
            continue;
        };
        if meta.is_dir() {
            if entry.depth() < depth && !entry.path_is_symlink() {
                opened.push(entry.path().to_path_buf());
            }
            if matcher.is_some() {
                continue;
            }
            let mut listed = entry_of(entry.path(), &meta);
            if entry.depth() == depth {
                listed.item_count = item_count(target, entry.path());
            }
            found.push(Found {
                path: entry.path().to_path_buf(),
                entry: listed,
            });
        } else if matches_pattern(entry.path()) {
            found.push(Found {
                path: entry.path().to_path_buf(),
                entry: entry_of(entry.path(), &meta),
            });
        }
    }

    // what the walk left out of the folders it opened: the generated and
    // ignored folders are named, the ignored files counted, the files that may
    // hold secrets named, so that the model does not think them missing
    let mut ignored_file_count = 0;
    for dir in &opened {
        let Ok(children) = std::fs::read_dir(dir) else {
            continue;
        };
        for child in children.flatten() {
            if found.len() > 2 * MAX_LIST_ENTRIES {
                is_cut = true;
                break;
            }
            let path = child.path();
            if walked.contains(&path) || is_hidden_entry(target, &path) {
                continue;
            }
            let is_link = child.file_type().is_ok_and(|kind| kind.is_symlink());
            let Some(meta) = path_metadata(target, &path, is_link) else {
                continue;
            };
            if meta.is_dir() {
                if matcher.is_some() {
                    continue;
                }
                let is_generated = is_generated_folder(&child.file_name().to_string_lossy());
                found.push(Found {
                    entry: DirEntry {
                        item_count: item_count(target, &path),
                        skipped: Some(if is_generated {
                            SkippedFolder::Generated
                        } else {
                            SkippedFolder::Ignored
                        }),
                        ..entry_of(&path, &meta)
                    },
                    path,
                });
            } else if is_sensitive(&path) {
                if matches_pattern(&path) {
                    found.push(Found {
                        entry: entry_of(&path, &meta),
                        path,
                    });
                }
            } else if matches_pattern(&path) {
                ignored_file_count += 1;
            }
        }
    }

    found.sort_by(|a, b| walk_order(&a.path, &b.path));
    let is_truncated = is_cut || found.len() > MAX_LIST_ENTRIES;
    let entries = found
        .into_iter()
        .take(MAX_LIST_ENTRIES)
        .map(|found| found.entry)
        .collect();
    Ok(Listing {
        entries,
        is_truncated,
        ignored_file_count,
    })
}

/// Files by name and lines by content, in one folder or in every root the
/// profile may read.
pub(super) fn search(
    files: &ConversationFiles,
    path: &str,
    query: Option<&str>,
    name_pattern: Option<&str>,
    is_regex: bool,
) -> Result<AiFileToolOutput, AppError> {
    let query = query.filter(|query| !query.is_empty());
    let name_pattern = name_pattern.filter(|pattern| !pattern.is_empty());
    if query.is_none() && name_pattern.is_none() {
        return Err(AppError::InvalidInput(
            "Give a query, a namePattern, or both".into(),
        ));
    }
    let name_matcher = name_pattern.map(glob).transpose()?;
    let content_matcher = query
        .map(|query| {
            RegexMatcherBuilder::new()
                .case_smart(true)
                .build(&if is_regex {
                    query.to_string()
                } else {
                    regex::escape(query)
                })
                .map_err(|error| AppError::InvalidInput(format!("Invalid query: {error}")))
        })
        .transpose()?;

    let is_everywhere = path
        .split(['/', '\\'])
        .all(|part| part.is_empty() || part == ".");
    let is_attachment = super::files::attachment_part_of(path);
    let attached = if is_everywhere || is_attachment {
        files.searched_attachments(path)?
    } else {
        Vec::new()
    };
    let targets: Vec<Resolved<'_>> = if is_attachment {
        Vec::new()
    } else if is_everywhere {
        files
            .roots()
            .iter()
            .filter(|root: &&AiFileRoot| root.read != ProjectAccessMode::Deny)
            .filter_map(|root| files.resolve(&root.path, Access::Read, true).ok())
            .collect()
    } else {
        vec![files.resolve(path, Access::Read, true)?]
    };

    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .line_number(true)
        .build();
    let sensitive = files.sensitive();
    let mut skipped_sensitive = Vec::new();
    let mut matches = Vec::new();
    for (shown, bytes) in &attached {
        let name = shown.rsplit('/').next().unwrap_or_default();
        if name_matcher
            .as_ref()
            .is_some_and(|matcher| !matcher.is_match(name))
        {
            continue;
        }
        let Some(matcher) = &content_matcher else {
            if matches.len() == MAX_SEARCH_MATCHES {
                return Ok(AiFileToolOutput::SearchFiles {
                    matches,
                    is_truncated: true,
                    skipped_sensitive,
                });
            }
            matches.push(SearchMatch {
                path: shown.clone(),
                line: None,
                text: None,
            });
            continue;
        };
        if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES
            || file_format(Path::new(name)) != FileFormat::Text
        {
            continue;
        }
        let mut is_full = false;
        let result = searcher.search_slice(
            matcher,
            bytes,
            sinks::Lossy(|line_number, line| {
                if matches.len() == MAX_SEARCH_MATCHES {
                    is_full = true;
                    return Ok(false);
                }
                matches.push(SearchMatch {
                    path: shown.clone(),
                    line: Some(line_number),
                    text: Some(
                        line.trim_end()
                            .chars()
                            .take(MAX_MATCH_LINE_CHARACTERS)
                            .collect(),
                    ),
                });
                Ok(true)
            }),
        );
        if let Err(error) = result {
            log::debug!("Skipping {shown} in a file search: {error}");
        }
        if is_full {
            return Ok(AiFileToolOutput::SearchFiles {
                matches,
                is_truncated: true,
                skipped_sensitive,
            });
        }
    }
    for target in &targets {
        for entry in walker(target, None, false).flatten() {
            let Some(meta) = entry_metadata(target, &entry).filter(|meta| meta.is_file()) else {
                continue;
            };
            if let (Some(matcher), Some(pattern)) = (&name_matcher, name_pattern) {
                if !matches_name(matcher, pattern, entry.path(), &target.path) {
                    continue;
                }
            }
            let shown = virtual_path(target.root, &target.root_dir, entry.path());
            let Some(matcher) = &content_matcher else {
                if matches.len() == MAX_SEARCH_MATCHES {
                    return Ok(AiFileToolOutput::SearchFiles {
                        matches,
                        is_truncated: true,
                        skipped_sensitive,
                    });
                }
                matches.push(SearchMatch {
                    path: shown,
                    line: None,
                    text: None,
                });
                continue;
            };
            if meta.len() > MAX_SEARCH_FILE_BYTES || file_format(entry.path()) != FileFormat::Text {
                continue;
            }
            // what a file that may hold secrets contains is not searched: a
            // match would show it, or tell it, without asking the user
            if sensitive.hides_content() && is_sensitive_entry(target, sensitive, entry.path()) {
                if sensitive.access == SensitiveFileAccess::Ask
                    && skipped_sensitive.len() < MAX_SKIPPED_SENSITIVE
                {
                    skipped_sensitive.push(shown);
                }
                continue;
            }
            let mut is_full = false;
            let result = std::fs::canonicalize(entry.path()).and_then(|canonical| {
                let relative = canonical
                    .strip_prefix(&target.root_dir)
                    .map_err(|_| std::io::Error::other("path outside root"))?;
                let file =
                    crate::services::platform::filesystem::open_read(&target.directory, relative)?;
                if !file.metadata()?.is_file() {
                    return Ok(());
                }
                let reader = std::io::Read::take(file, MAX_SEARCH_FILE_BYTES);
                searcher.search_reader(
                    matcher,
                    reader,
                    sinks::Lossy(|line_number, line| {
                        if matches.len() == MAX_SEARCH_MATCHES {
                            is_full = true;
                            return Ok(false);
                        }
                        matches.push(SearchMatch {
                            path: shown.clone(),
                            line: Some(line_number),
                            text: Some(
                                line.trim_end()
                                    .chars()
                                    .take(MAX_MATCH_LINE_CHARACTERS)
                                    .collect(),
                            ),
                        });
                        Ok(true)
                    }),
                )
            });
            if let Err(error) = result {
                log::debug!(
                    "Skipping {} in a file search: {error}",
                    entry.path().display()
                );
            }
            if is_full {
                return Ok(AiFileToolOutput::SearchFiles {
                    matches,
                    is_truncated: true,
                    skipped_sensitive,
                });
            }
        }
    }
    Ok(AiFileToolOutput::SearchFiles {
        matches,
        is_truncated: false,
        skipped_sensitive,
    })
}
