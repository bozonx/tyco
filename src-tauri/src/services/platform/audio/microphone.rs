//! The microphone list shared by the platforms, and the CPAL adapter: the
//! microphone where no native one exists (Linux without PipeWire, macOS).
//! Capture policy and delivery live in the voice service.
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::errors::AppError;
use crate::services::voice::{
    build_input_stream, AudioInputDevice, OpenedCapture, StreamContext, TARGET_SAMPLE_RATE_HZ,
};

/// The microphones of `devices`, `(id, label)` pairs, without duplicates and
/// with the system default first.
pub(super) fn collect_input_devices(
    devices: impl IntoIterator<Item = (String, String)>,
    default_id: Option<&str>,
) -> Vec<AudioInputDevice> {
    let mut seen = HashSet::new();
    let mut collected = Vec::new();
    for (raw_id, raw_label) in devices {
        let id = raw_id.trim();
        if id.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        let label = raw_label.trim();
        collected.push(AudioInputDevice {
            id: id.to_owned(),
            label: if label.is_empty() { id } else { label }.to_owned(),
            is_default: default_id == Some(id),
        });
    }
    collected.sort_by_key(|device| !device.is_default);
    collected
}

/// Lists the CPAL input devices, placing the system default first.
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub(super) fn list_input_devices() -> Result<Vec<AudioInputDevice>, AppError> {
    let host = cpal::default_host();
    let default_name = host
        .default_input_device()
        .and_then(|device| device.name().ok());
    let devices = host
        .input_devices()
        .map_err(|error| AppError::ServiceUnavailable(error.to_string()))?;
    let names = devices
        .filter_map(|device| device.name().ok())
        .map(|name| (name.clone(), name));
    Ok(collect_input_devices(names, default_name.as_deref()))
}

/// Opens `device_id` when given and present, otherwise the default input device.
/// A chosen microphone that is missing fails rather than silently falling back.
pub(super) fn open_microphone(
    device_id: Option<&str>,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<cpal::Stream>, AppError> {
    let host = cpal::default_host();
    let requested = device_id.map(str::trim).filter(|id| !id.is_empty());
    let device = match requested {
        Some(id) => host
            .input_devices()
            .map_err(|error| AppError::ServiceUnavailable(error.to_string()))?
            .find(|device| {
                device
                    .name()
                    .ok()
                    .map(|name| name.trim().to_owned())
                    .as_deref()
                    == Some(id)
            })
            .ok_or_else(|| {
                AppError::ServiceUnavailable(format!(
                    "The selected microphone is not connected: {id}"
                ))
            })?,
        None => host
            .default_input_device()
            .ok_or_else(|| AppError::ServiceUnavailable("No default input device found".into()))?,
    };
    open_input_device(&device, stop_flag)
}

/// Opens a microphone device for input.
pub(super) fn open_input_device(
    device: &cpal::Device,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<cpal::Stream>, AppError> {
    let default_config = device
        .default_input_config()
        .map_err(|error| AppError::ServiceUnavailable(error.to_string()))?;
    // the device or the sound server converts better than our filter, and
    // a mono stream is mixed down properly by it
    let speech = device
        .supported_input_configs()
        .ok()
        .and_then(|configs| speech_config(configs, &default_config));
    if let Some(config) = speech {
        match open_with(device, config, stop_flag) {
            Ok(opened) => return Ok(opened),
            // a device may list a rate it then refuses
            Err(error) => log::warn!(
                "Could not record at {TARGET_SAMPLE_RATE_HZ} Hz, using the default: {error}"
            ),
        }
    }
    if READABLE_FORMATS.contains(&default_config.sample_format()) {
        return open_with(device, default_config, stop_flag);
    }
    if let Ok(configs) = device.supported_input_configs() {
        if let Some(fallback) = configs
            .filter(|range| {
                range.channels() > 0 && READABLE_FORMATS.contains(&range.sample_format())
            })
            .min_by_key(|range| range.channels())
        {
            let rate = fallback
                .min_sample_rate()
                .max(fallback.max_sample_rate().min(default_config.sample_rate()));
            return open_with(device, fallback.with_sample_rate(rate), stop_flag);
        }
    }
    open_with(device, default_config, stop_flag)
}

fn open_with(
    device: &cpal::Device,
    supported_config: cpal::SupportedStreamConfig,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<cpal::Stream>, AppError> {
    let device_sample_rate_hz = supported_config.sample_rate().0;
    if device_sample_rate_hz == 0 {
        return Err(AppError::ServiceUnavailable(
            "The input device reports a zero sample rate".into(),
        ));
    }
    let output_sample_rate_hz = device_sample_rate_hz.min(TARGET_SAMPLE_RATE_HZ);
    let context = StreamContext::new(stop_flag, device_sample_rate_hz, output_sample_rate_hz);
    let config = supported_config.config();
    let stream = match supported_config.sample_format() {
        cpal::SampleFormat::F32 => build_input_stream::<f32>(device, &config, &context)?,
        cpal::SampleFormat::I16 => build_input_stream::<i16>(device, &config, &context)?,
        cpal::SampleFormat::U16 => build_input_stream::<u16>(device, &config, &context)?,
        cpal::SampleFormat::I32 => build_input_stream::<i32>(device, &config, &context)?,
        format => {
            return Err(AppError::ServiceUnavailable(format!(
                "Unsupported sample format: {format:?}"
            )))
        }
    };
    stream
        .play()
        .map_err(|error| AppError::ServiceUnavailable(error.to_string()))?;
    Ok(OpenedCapture {
        stream,
        context,
        output_sample_rate_hz,
    })
}

/// Sample formats the capture can read, see `build_input_stream`
const READABLE_FORMATS: [cpal::SampleFormat; 4] = [
    cpal::SampleFormat::F32,
    cpal::SampleFormat::I16,
    cpal::SampleFormat::U16,
    cpal::SampleFormat::I32,
];

/// A configuration that records at the speech rate itself, mono where the
/// device offers it; `None` leaves the default one.
fn speech_config(
    configs: impl Iterator<Item = cpal::SupportedStreamConfigRange>,
    default_config: &cpal::SupportedStreamConfig,
) -> Option<cpal::SupportedStreamConfig> {
    let target = cpal::SampleRate(TARGET_SAMPLE_RATE_HZ);
    configs
        .filter(|range| {
            range.min_sample_rate() <= target
                && target <= range.max_sample_rate()
                && range.channels() > 0
                && READABLE_FORMATS.contains(&range.sample_format())
        })
        .min_by_key(|range| {
            (
                range.channels(),
                range.sample_format() != default_config.sample_format(),
            )
        })
        .map(|range| range.with_sample_rate(target))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cpal::{SampleFormat, SampleRate, SupportedBufferSize, SupportedStreamConfigRange};

    fn range(
        channels: u16,
        min: u32,
        max: u32,
        format: SampleFormat,
    ) -> SupportedStreamConfigRange {
        SupportedStreamConfigRange::new(
            channels,
            SampleRate(min),
            SampleRate(max),
            SupportedBufferSize::Unknown,
            format,
        )
    }

    fn default_config() -> cpal::SupportedStreamConfig {
        cpal::SupportedStreamConfig::new(
            2,
            SampleRate(48_000),
            SupportedBufferSize::Unknown,
            SampleFormat::F32,
        )
    }

    #[test]
    fn prefers_mono_at_the_speech_rate() {
        let config = speech_config(
            [
                range(2, 8_000, 48_000, SampleFormat::F32),
                range(1, 8_000, 48_000, SampleFormat::I16),
            ]
            .into_iter(),
            &default_config(),
        )
        .unwrap();
        assert_eq!(config.channels(), 1);
        assert_eq!(config.sample_rate(), SampleRate(TARGET_SAMPLE_RATE_HZ));
    }

    #[test]
    fn keeps_the_default_when_the_speech_rate_is_not_offered() {
        assert!(speech_config(
            [range(2, 44_100, 48_000, SampleFormat::F32)].into_iter(),
            &default_config(),
        )
        .is_none());
    }

    #[test]
    fn skips_formats_the_capture_cannot_read() {
        assert!(speech_config(
            [range(1, 8_000, 48_000, SampleFormat::U8)].into_iter(),
            &default_config(),
        )
        .is_none());
    }

    fn pair(id: &str, label: &str) -> (String, String) {
        (id.to_owned(), label.to_owned())
    }

    #[test]
    fn deduplicates_input_devices_and_puts_default_first() {
        let devices = collect_input_devices(
            [
                pair("alsa_input.pci", "Built-in Mic"),
                pair(" ", "Blank"),
                pair("alsa_input.usb", "USB Headset"),
                pair("alsa_input.pci", "Built-in Mic again"),
            ],
            Some("alsa_input.usb"),
        );
        assert_eq!(
            devices,
            vec![
                AudioInputDevice {
                    id: "alsa_input.usb".into(),
                    label: "USB Headset".into(),
                    is_default: true,
                },
                AudioInputDevice {
                    id: "alsa_input.pci".into(),
                    label: "Built-in Mic".into(),
                    is_default: false,
                },
            ]
        );
    }

    #[test]
    fn a_device_without_a_label_shows_its_id() {
        let devices = collect_input_devices([pair("mic-1", "  ")], None);
        assert_eq!(devices[0].label, "mic-1");
        assert!(!devices[0].is_default);
    }
}
