//! The change journal of a profile's memory. The memory files hold what is
//! true now; the journal tells when each change came and what it added and
//! removed, for the user to look through. The model never reads it.
//!
//! A device writes only its own file of the month, `journal/<YYYY-MM>_<device>.log`,
//! so that two synced devices never write one file. Files of months older
//! than [`MEMORY_JOURNAL_RETENTION_MONTHS`] are removed when a change is written.
//!
//! An entry is a header line and the changed lines, as in a diff:
//!
//! ```text
//! === 2026-11-28T14:03:12+03:00 add core.md chat=1f2e3d
//! + - Prefers short answers
//! ```

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Datelike, FixedOffset, SecondsFormat};

use super::types::{ProfileMemoryChangeKind, ProfileMemoryJournalEntry, ProfileMemoryJournalFile};
use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::atomic_file::{create_private_dir, write_private};

pub const MEMORY_JOURNAL_DIR: &str = "journal";
/// Journal files of older months are removed.
pub const MEMORY_JOURNAL_RETENTION_MONTHS: i32 = 12;
const ENTRY_HEADER: &str = "=== ";
const JOURNAL_EXTENSION: &str = ".log";
/// The forgotten things of a device: `forgotten_<device>.txt`.
const TOMBSTONE_PREFIX: &str = "forgotten_";
const TOMBSTONE_EXTENSION: &str = ".txt";
const MAX_DEVICE_NAME_LEN: usize = 32;
/// Above this many line pairs a diff gives up matching lines and lists the
/// whole old and new text.
const MAX_DIFF_CELLS: usize = 4_000_000;

/// Serializes the read-modify-write of journal files within the process.
static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

/// A change of a memory file to write to the journal.
#[derive(Debug, Clone, Copy)]
pub struct MemoryJournalChange<'a> {
    pub kind: ProfileMemoryChangeKind,
    pub file: &'a str,
    /// The chat whose model made the change; a safe key, see `safe_chat_key`.
    pub chat_key: Option<&'a str>,
    /// The file before the change; none when it did not exist.
    pub before: Option<&'a str>,
    /// The file after the change; none when it was removed.
    pub after: Option<&'a str>,
    /// Writes the entry without the changed lines: what was removed is
    /// being forgotten.
    pub omit_text: bool,
}

pub fn memory_journal_dir(memory_dir: &Path) -> PathBuf {
    memory_dir.join(MEMORY_JOURNAL_DIR)
}

/// Writes a change to the journal of this device. A change that changed no
/// line writes nothing.
pub fn record_memory_change(
    memory_dir: &Path,
    change: MemoryJournalChange<'_>,
) -> Result<(), AppError> {
    let now = chrono::Local::now().fixed_offset();
    record_memory_change_at(memory_dir, change, now, &journal_device_name())
}

pub(crate) fn record_memory_change_at(
    memory_dir: &Path,
    change: MemoryJournalChange<'_>,
    now: DateTime<FixedOffset>,
    device: &str,
) -> Result<(), AppError> {
    let lines = diff_lines(change.before.unwrap_or(""), change.after.unwrap_or(""));
    if lines.is_empty() {
        return Ok(());
    }
    let lines = if change.omit_text { Vec::new() } else { lines };
    let mut entry = format!(
        "{ENTRY_HEADER}{} {} {}",
        now.to_rfc3339_opts(SecondsFormat::Secs, false),
        change.kind.as_str(),
        change.file
    );
    if let Some(chat) = change.chat_key {
        entry.push_str(" chat=");
        entry.push_str(chat);
    }
    entry.push('\n');
    for (sign, line) in lines {
        entry.push(sign);
        entry.push(' ');
        entry.push_str(line);
        entry.push('\n');
    }

    let _guard = JOURNAL_LOCK.locked();
    let dir = memory_journal_dir(memory_dir);
    create_private_dir(&dir)?;
    prune_old_journals(&dir, now);
    // a sync may have brought back what this device forgot elsewhere
    scrub_own_journals(&dir, device)?;
    let path = dir.join(journal_file_name(now, device));
    let mut content = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.into()),
    };
    if !content.is_empty() {
        if !content.ends_with('\n') {
            content.push('\n');
        }
        content.push('\n');
    }
    content.push_str(&entry);
    write_private(&path, &content)
}

/// The journal files of every device, the newest month first.
pub fn list_memory_journal_files(
    memory_dir: &Path,
) -> Result<Vec<ProfileMemoryJournalFile>, AppError> {
    let dir = memory_journal_dir(memory_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !is_journal_file_name(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let updated_at = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        files.push(ProfileMemoryJournalFile {
            file: name,
            bytes: meta.len(),
            updated_at,
        });
    }
    files.sort_by(|a, b| {
        journal_month(&b.file)
            .cmp(&journal_month(&a.file))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| a.file.cmp(&b.file))
    });
    Ok(files)
}

/// The latest `limit` changes of all journals, the newest first.
pub fn recent_memory_changes(
    memory_dir: &Path,
    limit: usize,
) -> Result<Vec<ProfileMemoryJournalEntry>, AppError> {
    let dir = memory_journal_dir(memory_dir);
    let files = list_memory_journal_files(memory_dir)?;
    let mut entries = Vec::new();
    let mut index = 0;
    while index < files.len() && entries.len() < limit {
        // the files of one month go together: devices interleave in time
        let month = journal_month(&files[index].file);
        while index < files.len() && journal_month(&files[index].file) == month {
            let name = &files[index].file;
            match fs::read_to_string(dir.join(name)) {
                Ok(content) => entries.extend(parse_journal(name, &content)),
                Err(error) => log::warn!("Could not read the memory journal {name}: {error}"),
            }
            index += 1;
        }
    }
    // a file of another device may still hold what was forgotten on this one
    let tombstones = read_tombstones(&dir);
    if !tombstones.is_empty() {
        for entry in &mut entries {
            let (file, at) = (Some(entry.file.as_str()), Some(entry.timestamp_ms));
            entry
                .added
                .retain(|text| !tombstones.erases(file, at, text));
            entry
                .removed
                .retain(|text| !tombstones.erases(file, at, text));
        }
    }
    // a later line of a file is the later change within one second
    entries.reverse();
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.timestamp_ms));
    entries.truncate(limit);
    Ok(entries)
}

/// The path of a journal file named by the webview; only names of the
/// journal's own format are accepted.
pub fn memory_journal_file_path(memory_dir: &Path, file: &str) -> Result<PathBuf, AppError> {
    if !is_journal_file_name(file) {
        return Err(AppError::InvalidInput(format!(
            "Not a memory journal file: {file}"
        )));
    }
    let path = memory_journal_dir(memory_dir).join(file);
    if !path.is_file() {
        return Err(AppError::NotFound(format!(
            "Memory journal file not found: {file}"
        )));
    }
    Ok(path)
}

/// Removes the journal files of every device older than the retention, for a
/// profile that writes nothing for a long time, and erases from the files of
/// this device what another one forgot.
pub fn prune_memory_journal(memory_dir: &Path) {
    let dir = memory_journal_dir(memory_dir);
    if !dir.is_dir() {
        return;
    }
    let _guard = JOURNAL_LOCK.locked();
    prune_old_journals(&dir, chrono::Local::now().fixed_offset());
    if let Err(error) = scrub_own_journals(&dir, &journal_device_name()) {
        log::warn!("Could not erase forgotten memory from the journal: {error}");
    }
}

/// What to erase from the journals.
#[derive(Debug, Clone, Copy)]
pub enum JournalErasure<'a> {
    /// The changed lines equal to one of these, in every entry; blank lines
    /// are never erased.
    Lines(&'a [&'a str]),
    /// Every changed line of the entries of this memory file written until now.
    File(&'a str),
}

/// What was forgotten, as the tombstone files of every device list it: the
/// hashes of forgotten lines, never their text, and the memory files whose
/// entries until a time were erased.
#[derive(Debug, Default)]
struct Tombstones {
    /// The latest forgetting of each line hash, in milliseconds.
    lines: HashMap<String, i64>,
    /// The latest erasure of each memory file, in milliseconds.
    files: HashMap<String, i64>,
}

/// Keeps the later of two times of one key.
fn keep_latest(map: &mut HashMap<String, i64>, key: &str, until: i64) {
    let latest = map.entry(key.to_owned()).or_insert(until);
    *latest = (*latest).max(until);
}

impl Tombstones {
    fn is_empty(&self) -> bool {
        self.lines.is_empty() && self.files.is_empty()
    }

    /// Whether a changed line of an entry of `file` at `timestamp_ms` is
    /// forgotten. What was saved again after it was forgotten stays.
    fn erases(&self, file: Option<&str>, timestamp_ms: Option<i64>, text: &str) -> bool {
        if text.trim().is_empty() {
            return false;
        }
        let until = |time: Option<&i64>| {
            time.is_some_and(|until| timestamp_ms.is_none_or(|at| at <= *until))
        };
        until(file.and_then(|file| self.files.get(file))) || until(self.lines.get(&line_hash(text)))
    }
}

fn line_hash(text: &str) -> String {
    crate::services::sha256::sha256_hex(text.as_bytes())
}

fn tombstone_file_name(device: &str) -> String {
    format!("{TOMBSTONE_PREFIX}{device}{TOMBSTONE_EXTENSION}")
}

fn is_tombstone_file_name(name: &str) -> bool {
    name.strip_prefix(TOMBSTONE_PREFIX)
        .and_then(|rest| rest.strip_suffix(TOMBSTONE_EXTENSION))
        .is_some_and(|device| !device.is_empty())
}

/// The tombstones of every device. A line it cannot read is skipped.
fn read_tombstones(dir: &Path) -> Tombstones {
    let mut tombstones = Tombstones::default();
    let Ok(entries) = fs::read_dir(dir) else {
        return tombstones;
    };
    for entry in entries.flatten() {
        let is_tombstone = entry
            .file_name()
            .to_str()
            .is_some_and(is_tombstone_file_name);
        if !is_tombstone {
            continue;
        }
        let Ok(content) = fs::read_to_string(entry.path()) else {
            continue;
        };
        for line in content.lines() {
            let mut parts = line.split_whitespace().skip(1);
            let (Some(kind), Some(key), Some(Ok(until))) = (
                parts.next(),
                parts.next(),
                parts.next().map(str::parse::<i64>),
            ) else {
                continue;
            };
            match kind {
                "line" => keep_latest(&mut tombstones.lines, key, until),
                "file" => keep_latest(&mut tombstones.files, key, until),
                _ => {}
            }
        }
    }
    tombstones
}

/// Adds tombstones to the file of this device, dropping those of months past
/// the retention: no journal file is that old.
fn add_tombstones(
    dir: &Path,
    device: &str,
    now: DateTime<FixedOffset>,
    lines: &[String],
) -> Result<(), AppError> {
    let path = dir.join(tombstone_file_name(device));
    let current = now.year() * 12 + now.month0() as i32;
    let existing = fs::read_to_string(&path).unwrap_or_default();
    let mut content = String::new();
    for line in existing.lines() {
        let is_recent = line
            .split_whitespace()
            .next()
            .and_then(parse_month)
            .is_some_and(|(year, month)| {
                current - (year * 12 + month as i32 - 1) <= MEMORY_JOURNAL_RETENTION_MONTHS
            });
        if is_recent {
            content.push_str(line);
            content.push('\n');
        }
    }
    let month = format!("{:04}-{:02}", now.year(), now.month());
    for line in lines {
        content.push_str(&month);
        content.push(' ');
        content.push_str(line);
        content.push('\n');
    }
    write_private(&path, &content)
}

/// Whether `name` is a sync tool's copy of a journal file, such as
/// `2026-11_desk.sync-conflict-….log` or `2026-11_desk (conflicted copy).log`.
fn is_journal_copy_name(name: &str) -> bool {
    !is_journal_file_name(name)
        && !name.starts_with(crate::services::atomic_file::TEMPORARY_FILE_PREFIX)
        && name
            .split_once('_')
            .is_some_and(|(month, _)| parse_month(month).is_some())
}

/// Rewrites the journal files `pick` names without what the tombstones
/// forget.
fn scrub_journal_files(
    dir: &Path,
    tombstones: &Tombstones,
    pick: impl Fn(&str) -> bool,
) -> Result<(), AppError> {
    if tombstones.is_empty() {
        return Ok(());
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !pick(&name) || !entry.path().is_file() {
            continue;
        }
        let content = match fs::read_to_string(entry.path()) {
            Ok(content) => content,
            Err(error) => {
                log::warn!("Skipping unreadable memory journal {name}: {error}");
                continue;
            }
        };
        let scrubbed = erase_lines(&content, |file, at, text| tombstones.erases(file, at, text));
        if scrubbed != content {
            write_private(&entry.path(), &scrubbed)?;
        }
    }
    Ok(())
}

/// Erases text from the journals of every device, and keeps a tombstone of
/// it, so that a device whose file a sync brings back with the text erases it
/// again. The files of other devices are rewritten at once as well: what is
/// forgotten must not wait for them to start.
pub fn erase_memory_journal(
    memory_dir: &Path,
    erasure: JournalErasure<'_>,
) -> Result<(), AppError> {
    let now = chrono::Local::now().fixed_offset();
    erase_memory_journal_at(memory_dir, erasure, now, &journal_device_name())
}

pub(crate) fn erase_memory_journal_at(
    memory_dir: &Path,
    erasure: JournalErasure<'_>,
    now: DateTime<FixedOffset>,
    device: &str,
) -> Result<(), AppError> {
    let until = now.timestamp_millis();
    let lines: Vec<String> = match erasure {
        JournalErasure::Lines(lines) => lines
            .iter()
            .filter(|line| !line.trim().is_empty())
            .map(|line| format!("line {} {until}", line_hash(line)))
            .collect::<HashSet<_>>()
            .into_iter()
            .collect(),
        JournalErasure::File(file) => vec![format!("file {file} {until}")],
    };
    if lines.is_empty() {
        return Ok(());
    }
    let dir = memory_journal_dir(memory_dir);
    let _guard = JOURNAL_LOCK.locked();
    create_private_dir(&dir)?;
    add_tombstones(&dir, device, now, &lines)?;
    let tombstones = read_tombstones(&dir);
    scrub_journal_files(&dir, &tombstones, |name| {
        is_journal_file_name(name) || is_journal_copy_name(name)
    })
}

/// Erases what the tombstones forget from the files of this device and from
/// the copies sync tools made, which no device writes.
fn scrub_own_journals(dir: &Path, device: &str) -> Result<(), AppError> {
    let tombstones = read_tombstones(dir);
    let own = format!("_{device}{JOURNAL_EXTENSION}");
    scrub_journal_files(dir, &tombstones, |name| {
        (is_journal_file_name(name) && name.ends_with(&own)) || is_journal_copy_name(name)
    })
}

/// The journal text without the changed lines `erase` picks, given the file
/// and the time of their entry and their text.
fn erase_lines(content: &str, erase: impl Fn(Option<&str>, Option<i64>, &str) -> bool) -> String {
    let mut out = String::with_capacity(content.len());
    let mut file: Option<&str> = None;
    let mut at: Option<i64> = None;
    for line in content.lines() {
        if let Some(header) = line.strip_prefix(ENTRY_HEADER) {
            let mut parts = header.split_whitespace();
            at = parts
                .next()
                .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
                .map(|time| time.timestamp_millis());
            file = parts.nth(1);
        } else if let Some(text) = changed_line(line, '+').or_else(|| changed_line(line, '-')) {
            if erase(file, at, text) {
                continue;
            }
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Removes the journals of every device.
pub fn clear_memory_journal(memory_dir: &Path) -> Result<(), AppError> {
    let dir = memory_journal_dir(memory_dir);
    let _guard = JOURNAL_LOCK.locked();
    if !dir.exists() {
        return Ok(());
    }
    crate::services::storage::watcher::remove_tree(&dir)
}

/// The entries of one journal file; lines it cannot read are skipped.
pub(crate) fn parse_journal(journal_file: &str, content: &str) -> Vec<ProfileMemoryJournalEntry> {
    let mut entries: Vec<ProfileMemoryJournalEntry> = Vec::new();
    let mut current: Option<ProfileMemoryJournalEntry> = None;
    for line in content.lines() {
        if let Some(header) = line.strip_prefix(ENTRY_HEADER) {
            entries.extend(current.take());
            current = parse_header(journal_file, header);
            continue;
        }
        let Some(entry) = current.as_mut() else {
            continue;
        };
        if let Some(text) = changed_line(line, '+') {
            entry.added.push(text.to_owned());
        } else if let Some(text) = changed_line(line, '-') {
            entry.removed.push(text.to_owned());
        }
    }
    entries.extend(current);
    entries
}

fn changed_line(line: &str, sign: char) -> Option<&str> {
    let rest = line.strip_prefix(sign)?;
    if rest.is_empty() {
        return Some("");
    }
    rest.strip_prefix(' ')
}

fn parse_header(journal_file: &str, header: &str) -> Option<ProfileMemoryJournalEntry> {
    let mut parts = header.split_whitespace();
    let timestamp = DateTime::parse_from_rfc3339(parts.next()?).ok()?;
    let kind = ProfileMemoryChangeKind::parse(parts.next()?)?;
    let file = parts.next()?.to_owned();
    let chat_id = parts
        .find_map(|part| part.strip_prefix("chat="))
        .filter(|chat| !chat.is_empty())
        .map(str::to_owned);
    Some(ProfileMemoryJournalEntry {
        journal_file: journal_file.to_owned(),
        timestamp_ms: timestamp.timestamp_millis(),
        kind,
        file,
        chat_id,
        added: Vec::new(),
        removed: Vec::new(),
    })
}

fn journal_file_name(now: DateTime<FixedOffset>, device: &str) -> String {
    format!(
        "{:04}-{:02}_{device}{JOURNAL_EXTENSION}",
        now.year(),
        now.month()
    )
}

/// `YYYY-MM_<device>.log`, the device in lowercase letters, digits and `-`.
fn is_journal_file_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(JOURNAL_EXTENSION) else {
        return false;
    };
    let Some((month, device)) = stem.split_once('_') else {
        return false;
    };
    parse_month(month).is_some()
        && !device.is_empty()
        && device.len() <= MAX_DEVICE_NAME_LEN
        && device
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn parse_month(month: &str) -> Option<(i32, u32)> {
    let (year, month) = month.split_once('-')?;
    if year.len() != 4 || month.len() != 2 {
        return None;
    }
    let year = year.parse::<i32>().ok()?;
    let month = month.parse::<u32>().ok()?;
    (1..=12).contains(&month).then_some((year, month))
}

fn journal_month(name: &str) -> Option<(i32, u32)> {
    name.split_once('_')
        .and_then(|(month, _)| parse_month(month))
}

/// Removes the journal files of months older than the retention period.
fn prune_old_journals(dir: &Path, now: DateTime<FixedOffset>) {
    let current = now.year() * 12 + now.month0() as i32;
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !is_journal_file_name(&name) {
            continue;
        }
        let Some((year, month)) = journal_month(&name) else {
            continue;
        };
        let age = current - (year * 12 + month as i32 - 1);
        if age <= MEMORY_JOURNAL_RETENTION_MONTHS {
            continue;
        }
        let path = entry.path();
        if crate::services::storage::user_data::ensure_write_allowed(&path).is_err() {
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => crate::services::storage::watcher::deleted(&path),
            Err(error) => log::warn!("Could not remove the memory journal {name}: {error}"),
        }
    }
}

/// The host name in the characters of a journal file name.
fn journal_device_name() -> String {
    crate::services::platform::machine::host_name()
        .map(|name| device_name_of(&name))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "device".to_owned())
}

pub(crate) fn device_name_of(host: &str) -> String {
    let mut name = String::new();
    for c in host.chars().flat_map(char::to_lowercase) {
        if name.len() >= MAX_DEVICE_NAME_LEN {
            break;
        }
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            name.push(c);
        } else if !name.is_empty() && !name.ends_with('-') {
            name.push('-');
        }
    }
    name.trim_end_matches('-').to_owned()
}

/// The lines removed (`-`) and added (`+`) from `before` to `after`, in the
/// order of the files; equal lines are left out.
pub(crate) fn diff_lines<'a>(before: &'a str, after: &'a str) -> Vec<(char, &'a str)> {
    let old: Vec<&str> = before.lines().collect();
    let new: Vec<&str> = after.lines().collect();
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let old = &old[prefix..old.len() - suffix];
    let new = &new[prefix..new.len() - suffix];

    let mut out = Vec::new();
    if old.len().saturating_mul(new.len()) > MAX_DIFF_CELLS {
        out.extend(old.iter().map(|line| ('-', *line)));
        out.extend(new.iter().map(|line| ('+', *line)));
        return out;
    }
    // lengths of the longest common subsequences of the suffixes
    let width = new.len() + 1;
    let mut lcs = vec![0u32; (old.len() + 1) * width];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            lcs[i * width + j] = if old[i] == new[j] {
                lcs[(i + 1) * width + j + 1] + 1
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < old.len() && j < new.len() {
        if old[i] == new[j] {
            i += 1;
            j += 1;
        } else if lcs[(i + 1) * width + j] >= lcs[i * width + j + 1] {
            out.push(('-', old[i]));
            i += 1;
        } else {
            out.push(('+', new[j]));
            j += 1;
        }
    }
    out.extend(old[i..].iter().map(|line| ('-', *line)));
    out.extend(new[j..].iter().map(|line| ('+', *line)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::test_support::TestDir;

    fn at(text: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(text).unwrap()
    }

    fn change<'a>(
        kind: ProfileMemoryChangeKind,
        before: Option<&'a str>,
        after: Option<&'a str>,
    ) -> MemoryJournalChange<'a> {
        MemoryJournalChange {
            kind,
            file: "core.md",
            chat_key: Some("chat-1"),
            before,
            after,
            omit_text: false,
        }
    }

    #[test]
    fn a_forgotten_line_leaves_every_journal() {
        let dir = TestDir::new("tyco_memory_journal_forget_");
        let now = at("2026-11-01T00:00:00+00:00");
        for device in ["desk", "laptop"] {
            record_memory_change_at(
                &dir,
                change(
                    ProfileMemoryChangeKind::Add,
                    Some(""),
                    Some("- secret\n- kept\n"),
                ),
                now,
                device,
            )
            .unwrap();
        }
        let mut forget = change(
            ProfileMemoryChangeKind::Forget,
            Some("- secret\n"),
            Some(""),
        );
        forget.omit_text = true;
        record_memory_change_at(&dir, forget, now, "desk").unwrap();
        erase_memory_journal(&dir, JournalErasure::Lines(&["- secret", ""])).unwrap();

        let entries = recent_memory_changes(&dir, 10).unwrap();
        assert_eq!(entries.len(), 3);
        assert!(entries
            .iter()
            .all(|entry| !entry.added.contains(&"- secret".to_owned())));
        assert!(entries.iter().any(|entry| entry.added == ["- kept"]));
        let forgotten = entries
            .iter()
            .find(|entry| entry.kind == ProfileMemoryChangeKind::Forget)
            .unwrap();
        assert!(forgotten.removed.is_empty());
    }

    #[test]
    fn a_forgetting_outlives_a_sync_that_brings_the_text_back() {
        let dir = TestDir::new("tyco_memory_journal_tombstones_");
        let journal = memory_journal_dir(&dir);
        let before = at("2026-11-01T00:00:00+00:00");
        let forgotten_at = at("2026-11-02T00:00:00+00:00");
        record_memory_change_at(
            &dir,
            change(ProfileMemoryChangeKind::Add, None, Some("- secret\n")),
            before,
            "laptop",
        )
        .unwrap();
        let old_laptop = fs::read_to_string(journal.join("2026-11_laptop.log")).unwrap();
        erase_memory_journal_at(
            &dir,
            JournalErasure::Lines(&["- secret"]),
            forgotten_at,
            "desk",
        )
        .unwrap();
        let tombstones = fs::read_to_string(journal.join("forgotten_desk.txt")).unwrap();
        assert!(
            !tombstones.contains("secret"),
            "a tombstone keeps only a hash"
        );

        // the laptop wrote at the same time: its old text comes back, and a
        // sync tool keeps a conflicting copy of it too
        fs::write(journal.join("2026-11_laptop.log"), &old_laptop).unwrap();
        fs::write(
            journal.join("2026-11_laptop.sync-conflict-1.log"),
            &old_laptop,
        )
        .unwrap();
        // readers never show it
        let entries = recent_memory_changes(&dir, 10).unwrap();
        assert!(entries.iter().all(|entry| entry.added.is_empty()));
        // the laptop erases it from its own file when it next writes, and
        // the copy goes with it
        record_memory_change_at(
            &dir,
            change(
                ProfileMemoryChangeKind::Add,
                None,
                Some("- secret\n- new\n"),
            ),
            at("2026-11-03T00:00:00+00:00"),
            "laptop",
        )
        .unwrap();
        let laptop = fs::read_to_string(journal.join("2026-11_laptop.log")).unwrap();
        let copy = fs::read_to_string(journal.join("2026-11_laptop.sync-conflict-1.log")).unwrap();
        assert_eq!(
            laptop.matches("secret").count(),
            1,
            "saved again later, it stays: {laptop}"
        );
        assert!(!copy.contains("secret"));
    }

    #[test]
    fn erasing_for_one_file_keeps_the_others() {
        let dir = TestDir::new("tyco_memory_journal_erase_file_");
        let now = at("2026-11-01T00:00:00+00:00");
        let mut topic = change(ProfileMemoryChangeKind::Add, None, Some("- same\n"));
        topic.file = "notes.md";
        record_memory_change_at(&dir, topic, now, "desk").unwrap();
        record_memory_change_at(
            &dir,
            change(ProfileMemoryChangeKind::Add, None, Some("- same\n")),
            now,
            "desk",
        )
        .unwrap();
        erase_memory_journal(&dir, JournalErasure::File("notes.md")).unwrap();
        let entries = recent_memory_changes(&dir, 10).unwrap();
        let of = |file: &str| entries.iter().find(|entry| entry.file == file).unwrap();
        assert!(of("notes.md").added.is_empty());
        assert_eq!(of("core.md").added, ["- same"]);
    }

    #[test]
    fn diff_lists_only_changed_lines_in_order() {
        let before = "# Core\n- a\n- b\n- c\n";
        let after = "# Core\n- a\n- B\n- c\n- d\n";
        assert_eq!(
            diff_lines(before, after),
            vec![('-', "- b"), ('+', "- B"), ('+', "- d")]
        );
        assert!(diff_lines("same\n", "same\n").is_empty());
        assert_eq!(diff_lines("", "x\n"), vec![('+', "x")]);
    }

    #[test]
    fn writes_an_entry_per_change_and_reads_it_back() {
        let dir = TestDir::new("tyco_memory_journal_");
        let now = at("2026-11-28T14:03:12+03:00");
        record_memory_change_at(
            &dir,
            change(
                ProfileMemoryChangeKind::Add,
                Some("# Core\n"),
                Some("# Core\n- fact\n"),
            ),
            now,
            "laptop",
        )
        .unwrap();
        record_memory_change_at(
            &dir,
            change(
                ProfileMemoryChangeKind::Replace,
                Some("# Core\n- fact\n"),
                Some("# Core\n- new\n"),
            ),
            at("2026-11-28T15:00:00+03:00"),
            "laptop",
        )
        .unwrap();
        // nothing changed: nothing written
        record_memory_change_at(
            &dir,
            change(ProfileMemoryChangeKind::Rewrite, Some("x\n"), Some("x\n")),
            now,
            "laptop",
        )
        .unwrap();

        let raw = fs::read_to_string(dir.join("journal/2026-11_laptop.log")).unwrap();
        assert_eq!(
            raw,
            "=== 2026-11-28T14:03:12+03:00 add core.md chat=chat-1\n+ - fact\n\n\
             === 2026-11-28T15:00:00+03:00 replace core.md chat=chat-1\n- - fact\n+ - new\n"
        );

        let recent = recent_memory_changes(&dir, 5).unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].kind, ProfileMemoryChangeKind::Replace);
        assert_eq!(recent[0].removed, vec!["- fact"]);
        assert_eq!(recent[0].added, vec!["- new"]);
        assert_eq!(recent[0].chat_id.as_deref(), Some("chat-1"));
        assert_eq!(recent[0].journal_file, "2026-11_laptop.log");
        assert_eq!(recent[1].kind, ProfileMemoryChangeKind::Add);
        assert_eq!(recent_memory_changes(&dir, 1).unwrap().len(), 1);
    }

    #[test]
    fn merges_the_journals_of_devices_by_time() {
        let dir = TestDir::new("tyco_memory_journal_devices_");
        for (time, device) in [
            ("2026-10-30T10:00:00+00:00", "desk"),
            ("2026-11-01T10:00:00+00:00", "laptop"),
            ("2026-11-02T10:00:00+00:00", "desk"),
        ] {
            record_memory_change_at(
                &dir,
                change(ProfileMemoryChangeKind::Add, None, Some(time)),
                at(time),
                device,
            )
            .unwrap();
        }
        let files: Vec<_> = list_memory_journal_files(&dir)
            .unwrap()
            .into_iter()
            .map(|file| file.file)
            .collect();
        assert_eq!(files.len(), 3);
        assert_eq!(files[2], "2026-10_desk.log");
        let recent = recent_memory_changes(&dir, 2).unwrap();
        assert_eq!(recent[0].added, vec!["2026-11-02T10:00:00+00:00"]);
        assert_eq!(recent[1].added, vec!["2026-11-01T10:00:00+00:00"]);
    }

    #[test]
    fn removes_journals_older_than_the_retention() {
        let dir = TestDir::new("tyco_memory_journal_prune_");
        let journal = memory_journal_dir(&dir);
        fs::create_dir_all(&journal).unwrap();
        for name in ["2025-10_desk.log", "2025-11_desk.log", "notes.txt"] {
            fs::write(journal.join(name), "").unwrap();
        }
        record_memory_change_at(
            &dir,
            change(ProfileMemoryChangeKind::Edit, None, Some("x")),
            at("2026-11-01T00:00:00+00:00"),
            "desk",
        )
        .unwrap();
        assert!(!journal.join("2025-10_desk.log").exists());
        assert!(journal.join("2025-11_desk.log").exists());
        assert!(journal.join("notes.txt").exists());
    }

    #[test]
    fn accepts_only_journal_names() {
        let dir = TestDir::new("tyco_memory_journal_names_");
        record_memory_change_at(
            &dir,
            change(ProfileMemoryChangeKind::Add, None, Some("x")),
            at("2026-11-01T00:00:00+00:00"),
            "desk",
        )
        .unwrap();
        assert!(memory_journal_file_path(&dir, "2026-11_desk.log").is_ok());
        for bad in [
            "../core.md",
            "2026-11_desk.md",
            "2026-13_desk.log",
            "2026-11_Desk.log",
            "2026-11_.log",
        ] {
            assert!(memory_journal_file_path(&dir, bad).is_err(), "{bad}");
        }
        clear_memory_journal(&dir).unwrap();
        assert!(list_memory_journal_files(&dir).unwrap().is_empty());
    }

    #[test]
    fn parses_what_a_person_left_in_the_file() {
        let entries = parse_journal(
            "2026-11_desk.log",
            "stray line\n=== not-a-date add core.md\n+ skipped\n\
             === 2026-11-01T00:00:00Z delete topics.md\n- gone\n-\nnote\n",
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, ProfileMemoryChangeKind::Delete);
        assert_eq!(entries[0].removed, vec!["gone", ""]);
        assert_eq!(entries[0].chat_id, None);
    }

    #[test]
    fn device_names_fit_file_names() {
        assert_eq!(
            device_name_of("Ivan's MacBook.local"),
            "ivan-s-macbook-local"
        );
        assert_eq!(device_name_of("ПК"), "");
        assert!(device_name_of(&"a".repeat(80)).len() <= MAX_DEVICE_NAME_LEN);
    }
}
