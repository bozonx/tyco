//! What a capture records, and the wire types of the sound sources.
use serde::{Deserialize, Serialize};

/// Where the audio of a capture comes from.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CaptureSource {
    /// The default input device: the user's own speech.
    #[default]
    Microphone,
    /// The microphone meter in Settings, with no capture takeover.
    MicrophoneTest,
    /// Everything the computer plays, without Tyco's own sounds where the
    /// platform can leave them out.
    SystemMix,
    /// The microphone and everything the computer plays, each brought to a
    /// common loudness and summed into one stream: both sides of a call.
    MicrophoneAndSystemMix,
    /// Every stream one application plays.
    #[serde(rename_all = "camelCase")]
    Application { app_id: AudioAppId },
    /// Both sides of a call for the dialog: with the microphone, a stereo
    /// stream of the microphone and of everything the computer plays, kept
    /// apart; without it, the computer sound alone. A dialog capture is not
    /// taken over by another capture, see `voice::start_capture`.
    #[serde(rename_all = "camelCase")]
    Dialog { is_microphone_enabled: bool },
}

impl CaptureSource {
    /// Whether the source records what the computer plays. A source of
    /// playback alone is silent, without callbacks, while nothing plays, see
    /// `silence_gap`; with the microphone, the microphone keeps time.
    pub fn is_playback(&self) -> bool {
        !matches!(self, Self::Microphone | Self::MicrophoneTest)
    }

    pub fn is_dialog(&self) -> bool {
        matches!(self, Self::Dialog { .. })
    }
}

/// The identity of an application that stays the same between runs, so that
/// it can be kept in the settings: the binary name, see `dev_docs`.
pub type AudioAppId = String;

/// An application that plays sound right now.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AudioApp {
    pub id: AudioAppId,
    pub label: String,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_name: Option<String>,
    /// The loudest of its streams, from 0 to 1.
    pub level: f32,
}

/// An input device (microphone) available on this machine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AudioInputDevice {
    pub id: String,
    pub label: String,
    pub is_default: bool,
}

/// What a playback source reports about itself while it records.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SourceStatus {
    /// The application of the source plays nothing yet: its streams are
    /// waited for.
    pub is_waiting: bool,
    /// The application of the source has quit: the capture waits for it
    /// without broadening the recorded source.
    pub is_lost: bool,
    /// One playback stream failed while another still works.
    pub is_partial: bool,
}

/// How far behind real time a playback source may fall before silence
/// stands in for its samples.
const GAP_TOLERANCE_MS: u64 = 300;
/// What stays unfilled of a gap: samples a stream delivers late still fit.
const GAP_SLACK_MS: u64 = 100;

/// Cap silence filled in one poll so waking from system sleep never allocates
/// an unbounded buffer in a single step.
const MAX_GAP_STEP_MS: u64 = 5_000;

/// The samples of silence that keep a playback source in step with real time.
///
/// A sink monitor or an application stream delivers nothing while nothing
/// plays. A speech provider closes an idle connection and stamps the words by
/// the audio received, so the gap is filled with silence once it is clearly
/// one and not a late buffer.
pub fn silence_gap(expected_samples: u64, delivered_samples: u64, sample_rate_hz: u32) -> usize {
    let tolerance = u64::from(sample_rate_hz) * GAP_TOLERANCE_MS / 1_000;
    let slack = u64::from(sample_rate_hz) * GAP_SLACK_MS / 1_000;
    let max_step = u64::from(sample_rate_hz) * MAX_GAP_STEP_MS / 1_000;
    let behind = expected_samples.saturating_sub(delivered_samples);
    if behind <= tolerance {
        return 0;
    }
    usize::try_from((behind - slack).min(max_step)).unwrap_or(usize::MAX)
}

/// How far a playback source runs ahead of real time beyond the tolerance:
/// samples that came late, after silence already stood in for them. Gap
/// filling only adds silence; this is what is taken back out of it.
pub fn silence_excess(expected_samples: u64, delivered_samples: u64, sample_rate_hz: u32) -> usize {
    let tolerance = u64::from(sample_rate_hz) * GAP_TOLERANCE_MS / 1_000;
    let slack = u64::from(sample_rate_hz) * GAP_SLACK_MS / 1_000;
    let ahead = delivered_samples.saturating_sub(expected_samples);
    if ahead <= tolerance {
        return 0;
    }
    usize::try_from(ahead - slack).unwrap_or(usize::MAX)
}

/// Removes up to `limit` samples from runs of digital silence of at least
/// `min_run` samples, keeping half a run of each so that what surrounds it
/// stays apart. Returns how many were removed.
pub fn trim_silence(samples: &mut Vec<f32>, limit: usize, min_run: usize) -> usize {
    if limit == 0 || min_run == 0 {
        return 0;
    }
    let keep = min_run / 2;
    let mut removed = 0;
    let mut trimmed = Vec::with_capacity(samples.len());
    let mut index = 0;
    while index < samples.len() {
        if samples[index] != 0.0 {
            trimmed.push(samples[index]);
            index += 1;
            continue;
        }
        let end = samples[index..]
            .iter()
            .position(|sample| *sample != 0.0)
            .map_or(samples.len(), |offset| index + offset);
        let run = end - index;
        let cut = if run >= min_run {
            (run - keep).min(limit - removed)
        } else {
            0
        };
        trimmed.extend(std::iter::repeat_n(0.0, run - cut));
        removed += cut;
        index = end;
    }
    if removed > 0 {
        *samples = trimmed;
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_keep_their_wire_names() {
        assert_eq!(
            serde_json::to_value(CaptureSource::SystemMix).unwrap(),
            serde_json::json!({"kind": "systemMix"})
        );
        assert_eq!(
            serde_json::to_value(CaptureSource::MicrophoneAndSystemMix).unwrap(),
            serde_json::json!({"kind": "microphoneAndSystemMix"})
        );
        assert_eq!(
            serde_json::to_value(CaptureSource::Application {
                app_id: "telegram-desktop".into()
            })
            .unwrap(),
            serde_json::json!({"kind": "application", "appId": "telegram-desktop"})
        );
        assert_eq!(
            serde_json::to_value(CaptureSource::Dialog {
                is_microphone_enabled: true
            })
            .unwrap(),
            serde_json::json!({"kind": "dialog", "isMicrophoneEnabled": true})
        );
        let parsed: CaptureSource = serde_json::from_value(serde_json::json!({
            "kind": "microphone"
        }))
        .unwrap();
        assert_eq!(parsed, CaptureSource::Microphone);
    }

    #[test]
    fn only_the_microphone_delivers_callbacks_in_silence() {
        assert!(!CaptureSource::Microphone.is_playback());
        assert!(CaptureSource::SystemMix.is_playback());
        assert!(CaptureSource::MicrophoneAndSystemMix.is_playback());
    }

    #[test]
    fn a_late_buffer_is_not_a_gap() {
        assert_eq!(silence_gap(16_000, 12_000, 16_000), 0);
        assert_eq!(silence_gap(16_000, 16_000, 16_000), 0);
        assert_eq!(silence_gap(16_000, 20_000, 16_000), 0);
    }

    #[test]
    fn a_stream_ahead_of_real_time_gives_back_its_silence() {
        assert_eq!(silence_excess(16_000, 16_000, 16_000), 0);
        assert_eq!(silence_excess(16_000, 20_000, 16_000), 0);
        assert_eq!(silence_excess(16_000, 32_000, 16_000), 16_000 - 1_600);
    }

    #[test]
    fn only_long_runs_of_silence_are_shortened() {
        let mut samples = [
            vec![0.5; 4],
            vec![0.0; 3],
            vec![0.5; 4],
            vec![0.0; 10],
            vec![0.5],
        ]
        .concat();
        // the short run stays, the long one keeps half of a minimum run
        assert_eq!(trim_silence(&mut samples, 100, 8), 6);
        assert_eq!(
            samples,
            [
                vec![0.5; 4],
                vec![0.0; 3],
                vec![0.5; 4],
                vec![0.0; 4],
                vec![0.5]
            ]
            .concat()
        );
        let mut samples = vec![0.0; 10];
        assert_eq!(trim_silence(&mut samples, 2, 8), 2);
        assert_eq!(samples.len(), 8);
    }

    #[test]
    fn a_gap_is_filled_up_to_the_slack() {
        // a second behind: all but the 100 ms of slack become silence
        assert_eq!(silence_gap(32_000, 16_000, 16_000), 16_000 - 1_600);
    }
}
