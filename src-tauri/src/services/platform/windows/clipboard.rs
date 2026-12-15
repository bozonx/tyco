//! Clipboard snapshots preserve every available HGLOBAL-backed format.
//! Formats backed by GDI or metafile handles are left out: Windows
//! synthesizes most of them again from the formats that are kept, e.g. a
//! bitmap from its DIB.
use crate::errors::AppError;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{GlobalFree, HWND};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, CountClipboardFormats, EmptyClipboard, EnumClipboardFormats, GetClipboardData,
    GetClipboardFormatNameW, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE};

const CF_TEXT: u32 = 1;
const CF_BITMAP: u32 = 2;
const CF_METAFILEPICT: u32 = 3;
const CF_OEMTEXT: u32 = 7;
const CF_PALETTE: u32 = 9;
const CF_UNICODETEXT: u32 = 13;
const CF_ENHMETAFILE: u32 = 14;
const CF_DSP_FIRST: u32 = 0x0080;
const CF_DSP_LAST: u32 = 0x008E;
const CF_PRIVATE_FIRST: u32 = 0x0200;
const CF_PRIVATE_LAST: u32 = 0x02FF;
const CF_GDIOBJ_FIRST: u32 = 0x0300;
const CF_GDIOBJ_LAST: u32 = 0x03FF;
const UNICODE_TEXT: u32 = CF_UNICODETEXT;
/// How long to wait for another application to release the clipboard.
const OPEN_TIMEOUT: Duration = Duration::from_millis(250);
const OPEN_RETRY_INTERVAL: Duration = Duration::from_millis(10);
/// Registered formats that keep the text Tyco moves through the clipboard
/// out of clipboard managers, the clipboard history and its cloud sync.
const EXCLUDE_FROM_MONITORS: &str = "ExcludeClipboardContentFromMonitorProcessing";
const CAN_INCLUDE_IN_HISTORY: &str = "CanIncludeInClipboardHistory";
const CAN_UPLOAD_TO_CLOUD: &str = "CanUploadToCloudClipboard";
const MAX_SNAPSHOT_BYTES: usize = 16 * 1024 * 1024;
/// OLE formats that link or embed the copied object in its source. Reading
/// one makes the source render the whole object, e.g. Excel a workbook of a
/// large range, which takes seconds; once the source no longer owns the
/// clipboard they point at nothing, and the data formats kept beside them
/// paste the content.
const OLE_OBJECT_FORMATS: [&str; 10] = [
    "Embed Source",
    "Embedded Object",
    "Link Source",
    "Link Source Descriptor",
    "Object Descriptor",
    "Link",
    "ObjectLink",
    "OwnerLink",
    "Native",
    "Ole Private Data",
];

/// Formats whose handle may be no global memory: GDI and metafile handles,
/// and the private formats, which may hold any handle the owner likes.
fn is_non_global_memory_format(format: u32) -> bool {
    matches!(
        format,
        CF_BITMAP
            | CF_METAFILEPICT
            | CF_PALETTE
            | CF_ENHMETAFILE
            | CF_DSP_FIRST..=CF_DSP_LAST
            | CF_PRIVATE_FIRST..=CF_PRIVATE_LAST
            | CF_GDIOBJ_FIRST..=CF_GDIOBJ_LAST
    )
}

struct WindowsClipboardLock(HWND);
impl WindowsClipboardLock {
    fn open() -> Result<Self, AppError> {
        let class: Vec<u16> = "STATIC".encode_utf16().chain(Some(0)).collect();
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        if window.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let deadline = Instant::now() + OPEN_TIMEOUT;
        loop {
            if unsafe { OpenClipboard(window) } != 0 {
                return Ok(Self(window));
            }
            if Instant::now() >= deadline {
                unsafe {
                    DestroyWindow(window);
                }
                return Err(AppError::Busy("Clipboard is busy".into()));
            }
            std::thread::sleep(OPEN_RETRY_INTERVAL);
        }
    }
}
impl Drop for WindowsClipboardLock {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
            DestroyWindow(self.0);
        }
    }
}

#[derive(Clone)]
pub struct ClipboardSnapshot(Vec<(u32, Vec<u8>)>);

pub fn snapshot() -> Result<ClipboardSnapshot, AppError> {
    let _clipboard = WindowsClipboardLock::open()?;
    let has_unicode_text = unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) } != 0;
    let mut formats = Vec::new();
    let mut format = 0;
    let mut total = 0;
    loop {
        format = unsafe { EnumClipboardFormats(format) };
        if format == 0 {
            break;
        }
        // GDI and metafile handles are no global memory; see `is_skipped_format`
        if is_non_global_memory_format(format) || is_skipped_format(format, has_unicode_text) {
            continue;
        }
        let handle = unsafe { GetClipboardData(format) };
        if handle.is_null() {
            // a delayed rendering the owner did not provide
            continue;
        }
        let size = unsafe { GlobalSize(handle) };
        if size == 0 {
            continue;
        }
        total += size;
        if total > MAX_SNAPSHOT_BYTES {
            return Err(AppError::ResourceLimit(
                "Clipboard content is too large to be preserved".into(),
            ));
        }
        let pointer = unsafe { GlobalLock(handle) };
        if pointer.is_null() {
            continue;
        }
        let bytes = unsafe { std::slice::from_raw_parts(pointer.cast::<u8>(), size).to_vec() };
        unsafe {
            GlobalUnlock(handle);
        }
        formats.push((format, bytes));
    }
    if formats.is_empty() && unsafe { CountClipboardFormats() } != 0 {
        return Err(AppError::Failed(
            "Clipboard holds no format that can be preserved".into(),
        ));
    }
    Ok(ClipboardSnapshot(formats))
}

fn set_bytes(format: u32, bytes: &[u8]) -> Result<(), AppError> {
    let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    let pointer = unsafe { GlobalLock(handle) };
    if pointer.is_null() {
        unsafe {
            GlobalFree(handle);
        }
        return Err(std::io::Error::last_os_error().into());
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer.cast(), bytes.len());
        GlobalUnlock(handle);
    }
    if unsafe { SetClipboardData(format, handle) }.is_null() {
        unsafe {
            GlobalFree(handle);
        }
        return Err(std::io::Error::last_os_error().into());
    }
    // Windows owns the handle after SetClipboardData succeeds.
    Ok(())
}

/// Formats a snapshot leaves out besides those of other handles: text
/// Windows synthesizes again from the Unicode text, and the OLE formats of
/// `OLE_OBJECT_FORMATS`.
fn is_skipped_format(format: u32, has_unicode_text: bool) -> bool {
    if has_unicode_text && matches!(format, CF_TEXT | CF_OEMTEXT) {
        return true;
    }
    format >= 0xC000 && is_ole_object_format(&format_name(format))
}

fn is_ole_object_format(name: &str) -> bool {
    OLE_OBJECT_FORMATS.contains(&name)
}

/// The name of a registered format; empty for a standard one.
fn format_name(format: u32) -> String {
    let mut buffer = [0u16; 256];
    let length =
        unsafe { GetClipboardFormatNameW(format, buffer.as_mut_ptr(), buffer.len() as i32) };
    usize::try_from(length)
        .ok()
        .and_then(|length| buffer.get(..length))
        .map(String::from_utf16_lossy)
        .unwrap_or_default()
}

/// Puts the snapshot back, marked like the texts Tyco moves through the
/// clipboard: the content is in the history already, from when the user
/// copied it.
pub fn restore(snapshot: &ClipboardSnapshot) -> Result<(), AppError> {
    let _clipboard = WindowsClipboardLock::open()?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    for (format, bytes) in &snapshot.0 {
        set_bytes(*format, bytes)?;
    }
    mark_out_of_history(&snapshot.0);
    Ok(())
}

/// Adds the formats that keep the content out of clipboard managers, the
/// clipboard history and its cloud sync, unless `present` has them already.
/// The clipboard is open.
fn mark_out_of_history(present: &[(u32, Vec<u8>)]) {
    for (name, value) in [
        (EXCLUDE_FROM_MONITORS, 0u32),
        (CAN_INCLUDE_IN_HISTORY, 0),
        (CAN_UPLOAD_TO_CLOUD, 0),
    ] {
        let format = registered_format(name);
        if format == 0 || present.iter().any(|(kept, _)| *kept == format) {
            continue;
        }
        if set_bytes(format, &value.to_ne_bytes()).is_err() {
            log::debug!("Could not mark the clipboard content with {name}");
        }
    }
}

pub fn clear() -> Result<(), AppError> {
    let _clipboard = WindowsClipboardLock::open()?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

/// Puts `text` into the clipboard; a `transient` one, a probe, a selection
/// or a result, stays out of the history, which would keep it for good.
pub fn write_text(text: &str, transient: bool) -> Result<(), AppError> {
    let _clipboard = WindowsClipboardLock::open()?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let bytes: Vec<u8> = text
        .encode_utf16()
        .chain(Some(0))
        .flat_map(u16::to_ne_bytes)
        .collect();
    set_bytes(UNICODE_TEXT, &bytes)?;
    if transient {
        mark_out_of_history(&[]);
    }
    Ok(())
}

/// Publishes a top-down BITMAPV5HEADER followed by BGRA pixels.
pub(in crate::services::platform) fn write_image(
    width: u32,
    height: u32,
    pixels: Vec<u8>,
) -> Result<(), AppError> {
    const CF_DIBV5: u32 = 17;
    let dib = encode_dibv5(width, height, pixels);
    let _clipboard = WindowsClipboardLock::open()?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    set_bytes(CF_DIBV5, &dib)
}

fn encode_dibv5(width: u32, height: u32, mut pixels: Vec<u8>) -> Vec<u8> {
    const HEADER_BYTES: usize = 124;
    const BI_BITFIELDS: u32 = 3;
    const LCS_SRGB: u32 = 0x7352_4742;
    const LCS_GM_IMAGES: u32 = 4;

    let mut header = [0; HEADER_BYTES];
    for (offset, value) in [
        (0, HEADER_BYTES as u32),
        (4, width),
        (8, (-(height as i32)) as u32),
        (16, BI_BITFIELDS),
        (20, pixels.len() as u32),
        (40, 0x00ff_0000),
        (44, 0x0000_ff00),
        (48, 0x0000_00ff),
        (52, 0xff00_0000),
        (56, LCS_SRGB),
        (108, LCS_GM_IMAGES),
    ] {
        header[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    header[12..14].copy_from_slice(&1u16.to_le_bytes());
    header[14..16].copy_from_slice(&32u16.to_le_bytes());
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    let mut dib = Vec::with_capacity(header.len() + pixels.len());
    dib.extend_from_slice(&header);
    dib.append(&mut pixels);

    dib
}

/// Whether the clipboard offers the registered format `name`; needs no lock.
pub fn has_format(name: &str) -> bool {
    let format = registered_format(name);
    format != 0 && unsafe { IsClipboardFormatAvailable(format) } != 0
}

/// Whether the clipboard offers text; needs no lock, so polling it leaves
/// the clipboard free for the application that copies.
pub fn has_text() -> bool {
    (unsafe { IsClipboardFormatAvailable(UNICODE_TEXT) }) != 0
}

/// The bytes of the registered format `name`, if the clipboard offers it.
pub fn read_format(name: &str) -> Option<Vec<u8>> {
    if !has_format(name) {
        return None;
    }
    let format = registered_format(name);
    let _clipboard = WindowsClipboardLock::open().ok()?;
    let handle = unsafe { GetClipboardData(format) };
    if handle.is_null() {
        return None;
    }
    let size = unsafe { GlobalSize(handle) };
    if size == 0 || size > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let pointer = unsafe { GlobalLock(handle) };
    if pointer.is_null() {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(pointer.cast::<u8>(), size).to_vec() };
    unsafe {
        GlobalUnlock(handle);
    }
    Some(bytes)
}

fn registered_format(name: &str) -> u32 {
    let name: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe { RegisterClipboardFormatW(name.as_ptr()) }
}

/// Changes with every change of the clipboard; reading it takes no lock, so
/// waiting on it leaves the clipboard free for the application that copies.
pub fn sequence_number() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

pub fn read_text() -> Option<String> {
    let _clipboard = WindowsClipboardLock::open().ok()?;
    let handle = unsafe { GetClipboardData(UNICODE_TEXT) };
    if handle.is_null() {
        return None;
    }
    let size = unsafe { GlobalSize(handle) };
    if size == 0 || size > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let pointer = unsafe { GlobalLock(handle) };
    if pointer.is_null() {
        return None;
    }
    let words = unsafe { std::slice::from_raw_parts(pointer.cast::<u16>(), size / 2) };
    let length = words
        .iter()
        .position(|word| *word == 0)
        .unwrap_or(words.len());
    // lossy: a lone surrogate must not make a copied selection look absent
    let text = words.get(..length).map(String::from_utf16_lossy);
    unsafe {
        GlobalUnlock(handle);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_top_down_bgra_and_preserves_alpha() {
        let dib = encode_dibv5(1, 2, vec![10, 20, 30, 40, 50, 60, 70, 80]);
        assert_eq!(dib.len(), 124 + 8);
        assert_eq!(&dib[0..4], &124_u32.to_le_bytes());
        assert_eq!(&dib[4..8], &1_u32.to_le_bytes());
        assert_eq!(&dib[8..12], &(-2_i32).to_le_bytes());
        assert_eq!(&dib[124..], &[30, 20, 10, 40, 70, 60, 50, 80]);
    }

    #[test]
    fn leaves_out_the_ole_object_formats_only() {
        assert!(is_ole_object_format("Embed Source"));
        assert!(is_ole_object_format("Link Source Descriptor"));
        assert!(!is_ole_object_format("HTML Format"));
        assert!(!is_ole_object_format("Biff12"));
    }

    #[test]
    fn leaves_out_synthesized_text_only_beside_unicode_text() {
        assert!(is_skipped_format(CF_TEXT, true));
        assert!(is_skipped_format(CF_OEMTEXT, true));
        assert!(!is_skipped_format(CF_TEXT, false));
        assert!(!is_skipped_format(CF_UNICODETEXT, true));
    }
}
