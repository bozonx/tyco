//! A lossless copy of what a capture sends, for debugging speech
//! recognition: with `TYCO_DUMP_STT_AUDIO=<folder>` set, every capture also
//! writes a WAV of the very PCM16 bytes it hands the webview.
//!
//! The header's sizes are patched after every write, so a crash leaves a
//! file that plays up to its last chunk. A failed write only ends the dump.
use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};

const ENV_VAR: &str = "TYCO_DUMP_STT_AUDIO";
const HEADER_BYTES: u32 = 44;
/// Tells apart the dumps of captures started within the same second.
static NEXT_DUMP: AtomicU64 = AtomicU64::new(1);

/// Writes interleaved PCM16 as a WAV file.
pub(crate) struct WavDump<W: Write + Seek> {
    writer: Option<W>,
    data_bytes: u32,
    bytes_since_patch: u32,
}

/// Patch the WAV header roughly once per second of 16 kHz mono audio (and on
/// drop/finish) instead of seeking and flushing on every 100 ms capture chunk.
const PATCH_INTERVAL_BYTES: u32 = 32_000;

impl WavDump<BufWriter<File>> {
    /// A dump in the folder `TYCO_DUMP_STT_AUDIO` names, if it is set.
    fn open(folder: &Path, sample_rate_hz: u32, channels: u16) -> Option<Self> {
        let path = dump_path(folder, NEXT_DUMP.fetch_add(1, Ordering::Relaxed));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let opened = std::fs::create_dir_all(folder)
            .and_then(|()| options.open(&path))
            .and_then(|file| Self::new(BufWriter::new(file), sample_rate_hz, channels));
        match opened {
            Ok(dump) => {
                log::info!("Dumping the capture's audio to {}", path.display());
                Some(dump)
            }
            Err(error) => {
                log::warn!(
                    "Cannot dump the capture's audio to {}: {error}",
                    path.display()
                );
                None
            }
        }
    }
}

fn dump_path(folder: &Path, index: u64) -> PathBuf {
    let local_time = chrono::Local::now().format("%Y-%m-%d %H-%M-%S");
    folder.join(format!(
        "{local_time} capture-{}-{index}.wav",
        std::process::id()
    ))
}

impl<W: Write + Seek> WavDump<W> {
    pub(crate) fn new(mut writer: W, sample_rate_hz: u32, channels: u16) -> io::Result<Self> {
        let block_align = channels * 2;
        let mut header = Vec::with_capacity(HEADER_BYTES as usize);
        header.extend_from_slice(b"RIFF");
        header.extend_from_slice(&(HEADER_BYTES - 8).to_le_bytes());
        header.extend_from_slice(b"WAVEfmt ");
        header.extend_from_slice(&16u32.to_le_bytes());
        header.extend_from_slice(&1u16.to_le_bytes());
        header.extend_from_slice(&channels.to_le_bytes());
        header.extend_from_slice(&sample_rate_hz.to_le_bytes());
        header.extend_from_slice(&(sample_rate_hz * u32::from(block_align)).to_le_bytes());
        header.extend_from_slice(&block_align.to_le_bytes());
        header.extend_from_slice(&16u16.to_le_bytes());
        header.extend_from_slice(b"data");
        header.extend_from_slice(&0u32.to_le_bytes());
        writer.write_all(&header)?;
        writer.flush()?;
        Ok(Self {
            writer: Some(writer),
            data_bytes: 0,
            bytes_since_patch: 0,
        })
    }

    /// Appends little-endian PCM16 bytes, as sent.
    pub(crate) fn push(&mut self, bytes: &[u8]) -> io::Result<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        let len = u32::try_from(bytes.len()).map_err(io::Error::other)?;
        let next_size = self
            .data_bytes
            .checked_add(len)
            .filter(|size| *size <= u32::MAX - (HEADER_BYTES - 8))
            .ok_or_else(|| io::Error::other("The WAV dump reached the RIFF size limit"))?;
        if let Some(writer) = self.writer.as_mut() {
            writer.write_all(bytes)?;
        }
        self.data_bytes = next_size;
        self.bytes_since_patch = self.bytes_since_patch.saturating_add(len);
        if self.bytes_since_patch >= PATCH_INTERVAL_BYTES {
            self.patch_sizes()?;
            self.bytes_since_patch = 0;
        }
        Ok(())
    }

    fn patch_sizes(&mut self) -> io::Result<()> {
        let Some(writer) = self.writer.as_mut() else {
            return Ok(());
        };
        let end = writer.stream_position()?;
        writer.seek(SeekFrom::Start(4))?;
        writer.write_all(
            &(HEADER_BYTES - 8)
                .saturating_add(self.data_bytes)
                .to_le_bytes(),
        )?;
        writer.seek(SeekFrom::Start(40))?;
        writer.write_all(&self.data_bytes.to_le_bytes())?;
        writer.seek(SeekFrom::Start(end))?;
        writer.flush()
    }

    #[cfg(test)]
    fn into_inner(mut self) -> W {
        let _ = self.patch_sizes();
        self.bytes_since_patch = 0;
        self.writer.take().unwrap()
    }
}

impl<W: Write + Seek> Drop for WavDump<W> {
    fn drop(&mut self) {
        if self.bytes_since_patch > 0 {
            let _ = self.patch_sizes();
        }
    }
}

/// The diagnostic writer never blocks the capture or buffers indefinitely.
pub(crate) struct CaptureDump(Option<SyncSender<Vec<u8>>>);

impl CaptureDump {
    pub(crate) fn from_env(sample_rate_hz: u32, channels: u16) -> Self {
        let Some(folder) = std::env::var_os(ENV_VAR).filter(|value| !value.is_empty()) else {
            return Self(None);
        };
        let (send, chunks) = mpsc::sync_channel::<Vec<u8>>(16);
        let started = std::thread::Builder::new()
            .name("tyco-audio-dump".into())
            .spawn(move || {
                if let Some(mut dump) = WavDump::open(Path::new(&folder), sample_rate_hz, channels)
                {
                    for bytes in chunks {
                        if let Err(error) = dump.push(&bytes) {
                            log::warn!("The audio dump stopped: {error}");
                            break;
                        }
                    }
                }
            });
        if let Err(error) = started {
            log::warn!("Could not start the audio dump: {error}");
            return Self(None);
        }
        Self(Some(send))
    }

    pub(crate) fn push(&mut self, bytes: &[u8]) {
        if let Some(send) = &self.0 {
            if let Err(error) = send.try_send(bytes.to_vec()) {
                if matches!(error, mpsc::TrySendError::Full(_)) {
                    log::warn!("The audio dump stopped because the disk did not keep up");
                }
                self.0 = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn the_file_holds_the_bytes_sent_with_matching_sizes() {
        let mut dump = WavDump::new(Cursor::new(Vec::new()), 16_000, 2).unwrap();
        dump.push(&[1, 0, 2, 0]).unwrap();
        dump.push(&[3, 0, 4, 0]).unwrap();
        let bytes = dump.into_inner().into_inner();
        assert_eq!(bytes.len(), 44 + 8);
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()), 36 + 8);
        assert_eq!(u16::from_le_bytes(bytes[22..24].try_into().unwrap()), 2);
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            16_000
        );
        assert_eq!(
            u32::from_le_bytes(bytes[28..32].try_into().unwrap()),
            64_000
        );
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 8);
        assert_eq!(&bytes[44..], &[1, 0, 2, 0, 3, 0, 4, 0]);
    }

    #[test]
    fn without_the_variable_nothing_is_dumped() {
        if std::env::var_os(ENV_VAR).is_none() {
            assert!(CaptureDump::from_env(16_000, 1).0.is_none());
        }
    }
}
