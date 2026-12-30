//! The microphone and the sound the computer plays together, so that a
//! transcription hears both sides of a call.
//!
//! `StreamMixer` keeps the two in step and does not wait for playback while
//! nothing plays. They are then summed into one stream (`MixLayout::Summed`),
//! or kept apart as the two channels of a stereo stream
//! (`MixLayout::Separate`), the microphone first, with the echo of the
//! speakers lowered in the microphone, see `EchoGate`.
//!
//! Both layouts bring each source to a common loudness: a quiet microphone
//! next to a loud call, or a call played far below the microphone, would
//! otherwise leave one side to the speech model as a murmur. Both channels
//! are levelled after the echo gate, which compares the original levels.
//! A `PeakLimiter` keeps either layout from clipping.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::audio_processing::{compute_audio_level_f32, sanitize_sample, Biquad};
use super::echo_gate::EchoGate;
use super::limiter::PeakLimiter;
use super::mixer::StreamMixer;
use super::{join_within, silence_gap, CaptureFailureKind, OpenedCapture, StreamContext};
use crate::errors::AppError;
use crate::locks::MutexExt;

/// The loudness speech is brought to: about -22 dBFS, leaving headroom for
/// both sources speaking at once.
const TARGET_RMS: f32 = 0.08;
/// Below about -40 dBFS a microphone hears silence or room noise (a fan,
/// keys): the gain holds, so that noise is not raised to the loudness of
/// speech.
const GATE_RMS: f32 = 0.01;
/// Playback is digital: its silence is silence, and a call played at a low
/// application volume speaks at -50 dBFS. Below about -65 dBFS it holds.
const PLAYBACK_GATE_RMS: f32 = 0.000_56;
/// Louder noise is told from speech by the noise floor: speech is at least
/// about 10 dB above it.
const SPEECH_OVER_NOISE: f32 = 3.16;
/// How fast the noise floor follows a quieter moment, a pause between
/// words...
const NOISE_FALL_S: f32 = 0.1;
/// ...and how slowly it rises with a louder one, in dB per second: speech
/// falls back to the floor between words long before it gets there.
const NOISE_RISE_DB_PER_S: f32 = 3.0;
/// A loud source is lowered at most this much...
const MIN_GAIN: f32 = 0.1;
/// ...and a quiet one raised at most this much, +12 dB: enough for a quiet
/// microphone without raising its noise far.
const MAX_GAIN: f32 = 4.0;
/// Playback has no room noise to raise: +30 dB lifts a call played quietly.
const PLAYBACK_MAX_GAIN: f32 = 31.6;
/// The window of the short-term loudness that is compared with the gate.
const POWER_WINDOW_S: f32 = 0.05;
/// How fast the speech level follows a louder voice...
const LEVEL_RISE_S: f32 = 0.4;
/// ...and how slowly a quieter one, so that pauses inside a sentence are no
/// reason to raise the gain.
const LEVEL_FALL_S: f32 = 1.5;
/// How fast the applied gain moves to a new value, so that it does not click.
const GAIN_SMOOTHING_S: f32 = 0.05;

/// How far one source may run ahead before the other is not waited for:
/// playback delivers nothing while nothing plays.
const MAX_LAG_MS: u64 = 300;
const PUMP_INTERVAL: Duration = Duration::from_millis(20);
/// The pump mixes what is left and ends within a few steps.
const MIX_STOP_TIMEOUT: Duration = Duration::from_secs(2);

const MICROPHONE: u32 = 0;
const PLAYBACK: u32 = 1;

/// How a mix hands the two sources on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MixLayout {
    /// Summed into one mono stream.
    Summed,
    /// Two interleaved channels: the microphone, then playback.
    Separate,
}

impl MixLayout {
    fn channel_count(self) -> u16 {
        match self {
            Self::Summed => 1,
            Self::Separate => 2,
        }
    }
}

/// A one-pole smoothing coefficient for a time constant at a sample rate.
fn coefficient(time_s: f32, sample_rate_hz: u32) -> f32 {
    1.0 - (-1.0 / (time_s * sample_rate_hz as f32)).exp()
}

/// How far a `LoudnessNormalizer` trusts its source.
#[derive(Clone, Copy, Debug)]
pub(crate) struct LoudnessProfile {
    /// Below it the gain holds.
    gate_rms: f32,
    max_gain: f32,
}

impl LoudnessProfile {
    /// A microphone: room noise must not be raised.
    pub(crate) const MICROPHONE: Self = Self {
        gate_rms: GATE_RMS,
        max_gain: MAX_GAIN,
    };
    /// What the computer plays: quiet, but clean.
    pub(crate) const PLAYBACK: Self = Self {
        gate_rms: PLAYBACK_GATE_RMS,
        max_gain: PLAYBACK_MAX_GAIN,
    };
}

/// Brings speech to `TARGET_RMS` with a slowly moving gain.
pub(crate) struct LoudnessNormalizer {
    profile: LoudnessProfile,
    power: f32,
    noise_floor: f32,
    speech_level: f32,
    gain: f32,
    power_coefficient: f32,
    rise_coefficient: f32,
    fall_coefficient: f32,
    gain_coefficient: f32,
    noise_fall_coefficient: f32,
    noise_rise_factor: f32,
}

/// Lower bound for `LoudnessNormalizer::noise_floor` so digital silence
/// cannot underflow it to `0.0` and permanently disable noise adaptation.
const NOISE_FLOOR_MIN: f32 = 1e-6;

impl LoudnessNormalizer {
    pub(crate) fn new(sample_rate_hz: u32, profile: LoudnessProfile) -> Self {
        Self {
            profile,
            power: 0.0,
            // starts as if speech were at the target: unity gain
            speech_level: TARGET_RMS,
            // at first the fixed gate decides
            noise_floor: profile.gate_rms / SPEECH_OVER_NOISE,
            gain: 1.0,
            noise_fall_coefficient: coefficient(NOISE_FALL_S, sample_rate_hz),
            noise_rise_factor: 10_f32.powf(NOISE_RISE_DB_PER_S / 20.0 / sample_rate_hz as f32),
            power_coefficient: coefficient(POWER_WINDOW_S, sample_rate_hz),
            rise_coefficient: coefficient(LEVEL_RISE_S, sample_rate_hz),
            fall_coefficient: coefficient(LEVEL_FALL_S, sample_rate_hz),
            gain_coefficient: coefficient(GAIN_SMOOTHING_S, sample_rate_hz),
        }
    }

    pub(crate) fn process(&mut self, samples: &mut [f32]) {
        self.process_with_hold(samples, false);
    }

    /// Normalizes `samples`; when `hold_level` is true (e.g. while `EchoGate`
    /// is suppressing echo), the speech level and noise floor are frozen so
    /// attenuated echo is not amplified back up.
    pub(crate) fn process_with_hold(&mut self, samples: &mut [f32], hold_level: bool) {
        for sample in samples {
            let clean = sanitize_sample(*sample);
            if !hold_level {
                self.power += self.power_coefficient * (clean * clean - self.power);
                let rms = self.power.max(0.0).sqrt();
                if rms < self.noise_floor {
                    self.noise_floor = (self.noise_floor
                        + self.noise_fall_coefficient * (rms - self.noise_floor))
                        .max(NOISE_FLOOR_MIN);
                } else {
                    self.noise_floor = (self.noise_floor * self.noise_rise_factor)
                        .min(rms)
                        .max(NOISE_FLOOR_MIN);
                }
                // while it is not speech the level, and with it the gain, holds
                if rms
                    > self
                        .profile
                        .gate_rms
                        .max(self.noise_floor * SPEECH_OVER_NOISE)
                {
                    let rate = if rms > self.speech_level {
                        self.rise_coefficient
                    } else {
                        self.fall_coefficient
                    };
                    self.speech_level += rate * (rms - self.speech_level);
                }
            }
            let wanted = (TARGET_RMS / self.speech_level).clamp(MIN_GAIN, self.profile.max_gain);
            self.gain += self.gain_coefficient * (wanted - self.gain);
            *sample = clean * self.gain;
        }
    }
}

/// Resamples a microphone stream to match the playback clock by linear
/// interpolation: handles both lower microphone rates (e.g. 8 kHz HFP headset)
/// and small ±0.5% clock-drift adjustments between independent hardware clocks.
pub(super) struct Upsampler {
    /// Base input samples per output sample, at most 1.
    base_step: f64,
    /// Current effective step including clock-drift adjustment.
    step: f64,
    /// Where the next output sample lies after `previous`, in input samples.
    position: f64,
    previous: f32,
    /// True after the unity-rate fast path already emitted `previous`, so
    /// leaving the fast path advances by `step` instead of duplicating it.
    previous_emitted: bool,
}

impl Upsampler {
    pub(super) fn new(input_sample_rate_hz: u32, output_sample_rate_hz: u32) -> Self {
        let base_step =
            (f64::from(input_sample_rate_hz) / f64::from(output_sample_rate_hz)).min(1.0);
        Self {
            base_step,
            step: base_step,
            position: 0.0,
            previous: 0.0,
            previous_emitted: false,
        }
    }

    fn set_drift_ratio(&mut self, ratio: f64) {
        self.step = self.base_step * ratio.clamp(0.995, 1.005);
    }

    pub(super) fn push(&mut self, input: &[f32], output: &mut Vec<f32>) {
        if (self.step - 1.0).abs() < 1e-9 && self.position == 0.0 {
            output.reserve(input.len());
            for &raw in input {
                output.push(sanitize_sample(raw));
            }
            if let Some(&last) = output.last() {
                self.previous = last;
                self.previous_emitted = true;
            }
            return;
        }
        if self.previous_emitted {
            self.position = self.step;
            self.previous_emitted = false;
        }
        for &raw in input {
            let sample = sanitize_sample(raw);
            while self.position < 1.0 {
                let share = self.position as f32;
                output.push(self.previous + (sample - self.previous) * share);
                self.position += self.step;
            }
            self.position -= 1.0;
            self.previous = sample;
        }
    }
}

/// The parts of the mixed stream's `StreamContext` the mixing writes to.
struct MixOutput {
    pending: Arc<Mutex<Vec<f32>>>,
    /// `MixLayout::Separate` only, when an unprocessed recording was requested:
    /// the two channels before the echo gate and the limiters.
    unprocessed: Option<Arc<Mutex<Vec<f32>>>>,
    level: Arc<Mutex<(f32, f32)>>,
    stream_error: Arc<Mutex<Option<String>>>,
    stream_error_kind: Arc<Mutex<Option<CaptureFailureKind>>>,
}

impl MixOutput {
    /// Records the first failure of the mixed stream with what it means.
    fn fail(&self, kind: CaptureFailureKind, message: impl FnOnce() -> String) {
        let mut error = self.stream_error.locked();
        if error.is_none() {
            *error = Some(message());
            *self.stream_error_kind.locked() = Some(kind);
        }
    }
}

/// Deadband before clock-drift compensation nudges the microphone rate (30 ms).
const DRIFT_DEADBAND_MS: f64 = 30.0;
/// Maximum clock-drift adjustment (±0.5% = ±5000 ppm, inaudible).
const MAX_DRIFT_ADJUST: f64 = 0.005;

/// Moves what both sources recorded to the mixed stream.
struct Mix {
    microphone: StreamContext,
    playback: StreamContext,
    output: MixOutput,
    mixer: StreamMixer,
    upsampler: Upsampler,
    /// Anti-imaging low-pass when upsampling a low-rate (e.g. 8 kHz) mic.
    anti_imaging: Option<Biquad>,
    /// Smoothed signed frame offset `mic - playback` for clock-drift tracking.
    drift_ema: f64,
    rate_hz: u32,
    is_microphone_muted: Arc<AtomicBool>,
    /// The microphone, then playback, after the echo gate.
    loudness: (LoudnessNormalizer, LoudnessNormalizer),
    layout: MixLayout,
    echo_gate: EchoGate,
    /// One per channel of the output.
    limiters: Vec<PeakLimiter>,
    /// Reusable scratch buffer for resampled microphone frames.
    mic_scratch: Vec<f32>,
    /// A dialog can keep capturing while its microphone is closed.
    dialog_clock: Option<DialogClock>,
}

struct DialogClock {
    started: Instant,
    microphone_attached: bool,
}

impl Mix {
    fn new(
        microphone: StreamContext,
        playback: StreamContext,
        output: MixOutput,
        layout: MixLayout,
        is_microphone_muted: Arc<AtomicBool>,
    ) -> Self {
        let rate = playback.output_sample_rate_hz;
        let max_lag = u64::from(rate) * MAX_LAG_MS / 1_000;
        let mut mixer = StreamMixer::with_lanes(max_lag, 2).unclipped();
        mixer.add_stream_to_lane(MICROPHONE, 0);
        mixer.add_stream_to_lane(PLAYBACK, 1);
        let anti_imaging = (microphone.output_sample_rate_hz < rate).then(|| {
            Biquad::low_pass(
                f64::from(rate),
                f64::from(microphone.output_sample_rate_hz) * 0.45,
                std::f64::consts::FRAC_1_SQRT_2,
            )
        });
        Self {
            upsampler: Upsampler::new(microphone.output_sample_rate_hz, rate),
            anti_imaging,
            drift_ema: 0.0,
            rate_hz: rate,
            is_microphone_muted,
            microphone,
            playback,
            output,
            mixer,
            loudness: (
                LoudnessNormalizer::new(rate, LoudnessProfile::MICROPHONE),
                LoudnessNormalizer::new(rate, LoudnessProfile::PLAYBACK),
            ),
            layout,
            echo_gate: EchoGate::new(rate),
            limiters: (0..layout.channel_count())
                .map(|_| PeakLimiter::new(rate))
                .collect(),
            mic_scratch: Vec::new(),
            dialog_clock: None,
        }
    }

    /// Mixes what is ready; `is_final` also lets out what waits for the
    /// other source.
    fn step(&mut self, is_final: bool) {
        // If downstream is stalled, bound both PCM queues. Failing explicitly
        // keeps the saved recording marked incomplete and preserves its tail.
        const MAX_BUFFER_SECONDS: usize = 30;
        let max_samples =
            self.rate_hz as usize * usize::from(self.layout.channel_count()) * MAX_BUFFER_SECONDS;
        // playback first: when it resumes after silence it joins at the
        // present, which is where the microphone's batch of the same
        // moment begins
        let (playback, playback_timestamp) = self.playback.take_timed_input();
        let has_playback = !playback.is_empty();

        let (recorded, microphone_timestamp) = self.microphone.take_timed_input();
        let has_mic = !recorded.is_empty();
        self.mic_scratch.clear();
        self.upsampler.push(&recorded, &mut self.mic_scratch);
        if let Some(filter) = self.anti_imaging.as_mut() {
            for sample in &mut self.mic_scratch {
                *sample = filter.process(*sample);
            }
        }
        let is_muted = self.is_microphone_muted.load(Ordering::Relaxed);
        if is_muted {
            self.mic_scratch.fill(0.0);
        }
        if let Some(clock) = self.dialog_clock.as_mut() {
            if is_muted && clock.microphone_attached {
                self.mixer.remove_stream(MICROPHONE);
                clock.microphone_attached = false;
            } else if !is_muted && has_mic && !clock.microphone_attached {
                self.mixer.add_stream_to_lane(MICROPHONE, 0);
                clock.microphone_attached = true;
            }
        }
        let first_timestamp = [
            playback_timestamp.filter(|_| has_playback),
            microphone_timestamp.filter(|_| has_mic && !is_muted),
        ]
        .into_iter()
        .flatten()
        .min();
        self.mixer.anchor_capture_clock(first_timestamp);
        self.mixer
            .push_timed(PLAYBACK, &playback, playback_timestamp, self.rate_hz);
        if !is_muted || self.dialog_clock.is_none() {
            self.mixer.push_timed(
                MICROPHONE,
                &self.mic_scratch,
                microphone_timestamp,
                self.rate_hz,
            );
        }

        // Compensate hardware clock drift only while both streams are actively
        // delivering audio so silence pauses never skew or latch the rate.
        if has_playback && has_mic && microphone_timestamp.zip(playback_timestamp).is_none() {
            if let Some(offset) = self.mixer.cursor_offset(MICROPHONE, PLAYBACK) {
                self.drift_ema += 0.05 * (offset as f64 - self.drift_ema);
                let deadband = f64::from(self.rate_hz) * DRIFT_DEADBAND_MS / 1_000.0;
                if self.drift_ema.abs() > deadband {
                    let adjust = (self.drift_ema / (f64::from(self.rate_hz) * 10.0))
                        .clamp(-MAX_DRIFT_ADJUST, MAX_DRIFT_ADJUST);
                    self.upsampler.set_drift_ratio(1.0 + adjust);
                } else {
                    self.upsampler.set_drift_ratio(1.0);
                }
            }
        } else {
            self.drift_ema = 0.0;
            self.upsampler.set_drift_ratio(1.0);
        }

        // the microphone's errors are the mixed stream's own; playback's
        // are handed over
        if let Some(message) = self.playback.stream_error.locked().take() {
            self.output.fail(CaptureFailureKind::Playback, || message);
        }

        let mut mixed = if is_final {
            self.mixer.finish()
        } else {
            self.mixer.drain()
        };
        if let Some(clock) = &self.dialog_clock {
            if !has_mic && !has_playback {
                let expected = (clock.started.elapsed().as_micros() * u128::from(self.rate_hz)
                    / 1_000_000) as u64;
                if silence_gap(expected, self.mixer.emitted_frames(), self.rate_hz) > 0 {
                    mixed.extend(self.mixer.flush());
                    let gap = silence_gap(expected, self.mixer.emitted_frames(), self.rate_hz);
                    self.mixer.append_silence(gap, &mut mixed);
                }
            }
        }
        if let Some(unprocessed) = &self.output.unprocessed {
            let mut raw = unprocessed.locked();
            if raw.len() + mixed.len() > max_samples {
                self.output
                    .fail(CaptureFailureKind::Backlog, audio_backlog_error);
                return;
            }
            raw.extend_from_slice(&mixed);
        }
        let (microphone, playback): (Vec<f32>, Vec<f32>) = mixed
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[microphone, playback]| (microphone, playback))
            .unzip();
        let (mut microphone, mut playback) = self.echo_gate.process(&microphone, &playback);
        if is_final {
            let (microphone_tail, playback_tail) = self.echo_gate.finish();
            microphone.extend(microphone_tail);
            playback.extend(playback_tail);
        }
        let suppress = is_muted || self.echo_gate.is_suppressing();
        self.loudness.0.process_with_hold(&mut microphone, suppress);
        self.loudness.1.process(&mut playback);
        let mixed = match self.layout {
            MixLayout::Summed => {
                for (microphone, playback) in microphone.iter_mut().zip(playback) {
                    *microphone += playback;
                }
                limit(&mut self.limiters[0], &microphone, is_final)
            }
            MixLayout::Separate => {
                let microphone = limit(&mut self.limiters[0], &microphone, is_final);
                let playback = limit(&mut self.limiters[1], &playback, is_final);
                microphone
                    .into_iter()
                    .zip(playback)
                    .flat_map(|(microphone, playback)| [microphone, playback])
                    .collect()
            }
        };
        if mixed.is_empty() {
            return;
        }
        {
            let (rms, peak) = compute_audio_level_f32(&mixed);
            let mut level = self.output.level.locked();
            *level = (level.0.max(rms), level.1.max(peak));
        }
        let mut pending = self.output.pending.locked();
        if pending.len() + mixed.len() > max_samples {
            drop(pending);
            self.output
                .fail(CaptureFailureKind::Backlog, audio_backlog_error);
            return;
        }
        pending.extend_from_slice(&mixed);
    }
}

fn audio_backlog_error() -> String {
    "The mixed audio buffer is full".into()
}

fn limit(limiter: &mut PeakLimiter, samples: &[f32], is_final: bool) -> Vec<f32> {
    let mut limited = limiter.process(samples);
    if is_final {
        limited.extend(limiter.finish());
    }
    limited
}

/// Both captures and the thread that mixes them; dropping it stops the
/// captures and mixes what they recorded last.
pub(crate) struct MixedStream<M, P> {
    streams: Option<(M, P)>,
    quit: Arc<AtomicBool>,
    pump: Option<thread::JoinHandle<()>>,
}

impl<M, P> Drop for MixedStream<M, P> {
    fn drop(&mut self) {
        // no sample may arrive after the final mix
        drop(self.streams.take());
        self.quit.store(true, Ordering::SeqCst);
        if let Some(pump) = self.pump.take() {
            join_within(pump, MIX_STOP_TIMEOUT, "microphone mix");
        }
    }
}

/// One capture of the microphone and playback together. The microphone
/// keeps time: it delivers silence too, so the mixed stream needs no gaps
/// filled, and a microphone that stops delivering ends the capture.
pub(crate) fn mix_captures<M, P>(
    microphone: OpenedCapture<M>,
    playback: OpenedCapture<P>,
    stop_flag: &Arc<AtomicBool>,
    layout: MixLayout,
    want_unprocessed: bool,
    is_dynamic_microphone: bool,
    is_microphone_muted: Arc<AtomicBool>,
) -> Result<OpenedCapture<MixedStream<M, P>>, AppError> {
    let rate = playback.output_sample_rate_hz;
    if microphone.output_sample_rate_hz > rate {
        return Err(AppError::Failed(
            "The microphone records at a higher rate than the computer sound".into(),
        ));
    }
    let context = StreamContext {
        pending_timestamp_ns: Arc::default(),
        pending_samples: Arc::default(),
        missed_input_samples: Arc::default(),
        stream_error: Arc::clone(&microphone.context.stream_error),
        recoverable_error: Arc::clone(&microphone.context.recoverable_error),
        microphone_error: Arc::clone(&microphone.context.microphone_error),
        current_level: Arc::default(),
        callback_count: Arc::clone(if is_dynamic_microphone {
            &playback.context.callback_count
        } else {
            &microphone.context.callback_count
        }),
        stop_flag: Arc::clone(stop_flag),
        device_sample_rate_hz: rate,
        output_sample_rate_hz: rate,
        fills_gaps: false,
        channel_count: layout.channel_count(),
        status: Arc::clone(&playback.context.status),
        allows_idle: is_dynamic_microphone,
        unprocessed_samples: (layout == MixLayout::Separate && want_unprocessed).then(Arc::default),
        // a dialog lives on the computer sound, its microphone may come and go
        failure_kind: if is_dynamic_microphone {
            CaptureFailureKind::Playback
        } else {
            CaptureFailureKind::Microphone
        },
        stream_error_kind: Arc::clone(&microphone.context.stream_error_kind),
        microphone_restored: Arc::clone(&microphone.context.microphone_restored),
    };
    let output = MixOutput {
        pending: Arc::clone(&context.pending_samples),
        unprocessed: context.unprocessed_samples.clone(),
        level: Arc::clone(&context.current_level),
        stream_error: Arc::clone(&context.stream_error),
        stream_error_kind: Arc::clone(&context.stream_error_kind),
    };
    let mut mix = Mix::new(
        microphone.context,
        playback.context,
        output,
        layout,
        is_microphone_muted,
    );
    let quit = Arc::new(AtomicBool::new(false));
    let thread_quit = Arc::clone(&quit);
    let pump = thread::Builder::new()
        .name("tyco-microphone-mix".into())
        .spawn(move || {
            if is_dynamic_microphone {
                mix.mixer.remove_stream(MICROPHONE);
                mix.dialog_clock = Some(DialogClock {
                    started: Instant::now(),
                    microphone_attached: false,
                });
            }
            while !thread_quit.load(Ordering::SeqCst) {
                mix.step(false);
                thread::sleep(PUMP_INTERVAL);
            }
            mix.step(true);
        })
        .map_err(|error| AppError::Failed(format!("cannot start the mixing thread: {error}")))?;
    Ok(OpenedCapture {
        stream: MixedStream {
            streams: Some((microphone.stream, playback.stream)),
            quit,
            pump: Some(pump),
        },
        context,
        output_sample_rate_hz: rate,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 16_000;

    fn tone(amplitude: f32, seconds: f32) -> Vec<f32> {
        (0..(RATE as f32 * seconds) as usize)
            .map(|index| {
                let time = index as f32 / RATE as f32;
                (std::f32::consts::TAU * 440.0 * time).sin() * amplitude
            })
            .collect()
    }

    /// A tone whose loudness rises and falls like syllables, down to silence.
    fn syllables(amplitude: f32, seconds: f32) -> Vec<f32> {
        tone(amplitude, seconds)
            .into_iter()
            .enumerate()
            .map(|(index, sample)| {
                let time = index as f32 / RATE as f32;
                let envelope = (std::f32::consts::PI * 4.0 * time).sin().abs();
                sample * envelope
            })
            .collect()
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32).sqrt()
    }

    fn normalized_rms(amplitude: f32) -> f32 {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut samples = syllables(amplitude, 8.0);
        normalizer.process(&mut samples);
        // once the level has settled
        rms(&samples[samples.len() - RATE as usize..])
    }

    #[test]
    fn quiet_and_loud_speech_come_out_alike() {
        let quiet = normalized_rms(0.1);
        let loud = normalized_rms(0.6);
        // the level follows the loud parts of syllables: the average of
        // speech with its dips lies a little below the target
        assert!((quiet - loud).abs() < loud * 0.15, "{quiet} {loud}");
        assert!(loud > TARGET_RMS * 0.5 && loud < TARGET_RMS * 1.2, "{loud}");
    }

    #[test]
    fn silence_and_noise_are_not_raised() {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut noise = tone(0.001, 4.0);
        normalizer.process(&mut noise);
        assert!(rms(&noise) <= 0.001, "{}", rms(&noise));
    }

    #[test]
    fn room_noise_after_speech_is_not_raised() {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut speech = tone(0.1, 4.0);
        normalizer.process(&mut speech);
        // a fan at about -43 dBFS for long pauses
        let mut noise = tone(0.01, 6.0);
        let before = rms(&noise);
        normalizer.process(&mut noise);
        let after = rms(&noise[noise.len() - RATE as usize..]);
        // speech near the target keeps the gain near unity: the noise stays
        // far below speech instead of being raised towards it
        assert!(after < before * 1.3, "{after}");
    }

    #[test]
    fn room_noise_above_the_gate_is_not_raised() {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut speech = syllables(0.06, 4.0);
        normalizer.process(&mut speech);
        // a fan at about -35 dBFS, above the fixed gate, for a long pause
        let mut noise = tone(0.018, 8.0);
        let before = rms(&noise);
        normalizer.process(&mut noise);
        let after = rms(&noise[noise.len() - RATE as usize..]);
        // the gain of the quiet speech holds: the noise is not pulled up to
        // the loudness of speech
        assert!(after < TARGET_RMS * 0.6, "{after}");
        assert!(after < before * MAX_GAIN, "{after}");
    }

    #[test]
    fn a_loud_sum_is_limited_instead_of_clipped() {
        let (mut mix, pending, _) = mix();
        record(&mix.microphone, &[30_000; 1_600]);
        record(&mix.playback, &[30_000; 1_600]);
        mix.step(true);
        let mixed = std::mem::take(&mut *pending.locked());
        assert_eq!(mixed.len(), 1_600);
        assert!(mixed.iter().all(|&sample| sample <= 0.9001));
    }

    #[test]
    fn separate_channels_keep_microphone_noise_as_recorded() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        // a constant level below the gate is noise, not speech: not raised
        record(&mix.microphone, &[300; 16_000]);
        record(&mix.playback, &[0; 16_000]);
        mix.step(true);
        let frames = std::mem::take(&mut *pending.locked());
        let expected = 300.0 / 32768.0;
        assert!(frames
            .as_chunks::<2>()
            .0
            .iter()
            .all(|frame| (frame[0] - expected).abs() < 1e-5));
    }

    #[test]
    fn separate_channels_raise_a_quiet_call() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        // a call played at about -48 dBFS while the user is silent
        let quiet = syllables(0.006, 8.0);
        mix.playback
            .pending_samples
            .locked()
            .extend_from_slice(&quiet);
        mix.microphone
            .pending_samples
            .locked()
            .extend(std::iter::repeat_n(0.0, quiet.len()));
        mix.step(true);
        let frames = std::mem::take(&mut *pending.locked());
        let playback: Vec<f32> = frames
            .as_chunks::<2>()
            .0
            .iter()
            .map(|frame| frame[1])
            .collect();
        let settled = rms(&playback[playback.len() - RATE as usize..]);
        assert!(settled > TARGET_RMS * 0.4, "{settled}");
    }

    #[test]
    fn the_playback_profile_raises_further_than_the_microphone() {
        let raised = |profile| {
            let mut normalizer = LoudnessNormalizer::new(RATE, profile);
            let mut samples = syllables(0.006, 8.0);
            normalizer.process(&mut samples);
            rms(&samples[samples.len() - RATE as usize..])
        };
        let microphone = raised(LoudnessProfile::MICROPHONE);
        let playback = raised(LoudnessProfile::PLAYBACK);
        assert!(playback > microphone * 4.0, "{microphone} {playback}");
    }

    #[test]
    fn playback_that_resumes_after_silence_stays_in_step_with_the_microphone() {
        let (mut mix, pending, _) = mix();
        // half a second of speech while nothing plays
        record(&mix.microphone, &[1_000; 8_000]);
        mix.step(false);
        // playback starts now: it belongs after the speech, not 300 ms into it
        record(&mix.playback, &[2_000; 1_600]);
        record(&mix.microphone, &[0; 1_600]);
        mix.step(true);
        let mixed = std::mem::take(&mut *pending.locked());
        assert_eq!(mixed.len(), 9_600);
        let threshold = 1_500.0 / 32768.0;
        assert!(mixed[..8_000].iter().all(|&sample| sample < threshold));
        assert!(mixed[8_000..].iter().all(|&sample| sample > threshold));
    }

    #[test]
    fn a_whisper_is_raised_no_more_than_the_limit() {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut samples = tone(0.008, 4.0);
        let before = rms(&samples);
        normalizer.process(&mut samples);
        let after = rms(&samples[samples.len() - RATE as usize..]);
        assert!(after <= before * MAX_GAIN * 1.01, "{after}");
    }

    #[test]
    fn a_lower_microphone_rate_is_raised_to_the_playback_rate() {
        let mut upsampler = Upsampler::new(8_000, 16_000);
        let mut output = Vec::new();
        upsampler.push(&[0.2, 0.4], &mut output);
        upsampler.push(&[0.6], &mut output);
        assert_eq!(output.len(), 6);
        for (sample, expected) in output.iter().zip([0.0, 0.1, 0.2, 0.3, 0.4, 0.5]) {
            assert!((sample - expected).abs() < 1e-6, "{output:?}");
        }
    }

    #[test]
    fn an_equal_rate_passes_through() {
        let mut upsampler = Upsampler::new(RATE, RATE);
        let mut output = Vec::new();
        upsampler.push(&[0.1, 0.2], &mut output);
        assert_eq!(output, vec![0.1, 0.2]);
    }

    fn context(rate: u32) -> StreamContext {
        StreamContext::new(&Arc::default(), rate, rate)
    }

    type Samples = Arc<Mutex<Vec<f32>>>;
    type Error = Arc<Mutex<Option<String>>>;

    fn mix() -> (Mix, Samples, Error) {
        mix_as(MixLayout::Summed)
    }

    fn mix_as(layout: MixLayout) -> (Mix, Samples, Error) {
        let pending: Arc<Mutex<Vec<f32>>> = Arc::default();
        let stream_error: Arc<Mutex<Option<String>>> = Arc::default();
        let output = MixOutput {
            pending: Arc::clone(&pending),
            unprocessed: None,
            level: Arc::default(),
            stream_error: Arc::clone(&stream_error),
            stream_error_kind: Arc::default(),
        };
        (
            Mix::new(
                context(RATE),
                context(RATE),
                output,
                layout,
                Arc::new(AtomicBool::new(false)),
            ),
            pending,
            stream_error,
        )
    }

    fn record(context: &StreamContext, samples: &[i16]) {
        context
            .pending_samples
            .locked()
            .extend(samples.iter().map(|&s| f32::from(s) / 32768.0));
    }

    #[test]
    fn both_sources_are_heard_in_one_stream() {
        let (mut mix, pending, _) = mix();
        record(&mix.microphone, &[8_000; 1_600]);
        record(&mix.playback, &[-4_000; 1_600]);
        mix.step(false);
        let mixed = std::mem::take(&mut *pending.locked());
        let lookahead = PeakLimiter::new(RATE).lookahead();
        assert_eq!(mixed.len(), 1_600 - lookahead);
        // both start at unity gain: the sum of the two
        assert!(
            (mixed[0] - 4_000.0 / 32768.0).abs() < 50.0 / 32768.0,
            "{}",
            mixed[0]
        );
    }

    #[test]
    fn the_microphone_is_not_held_back_while_nothing_plays() {
        let (mut mix, pending, _) = mix();
        // a second of speech and no playback at all
        record(&mix.microphone, &[1_000; 16_000]);
        mix.step(false);
        let lag = (RATE as u64 * MAX_LAG_MS / 1_000) as usize;
        let lookahead = PeakLimiter::new(RATE).lookahead();
        assert_eq!(pending.locked().len(), 16_000 - lag - lookahead);
        mix.step(true);
        assert_eq!(pending.locked().len(), 16_000);
    }

    #[test]
    fn a_playback_failure_ends_the_mixed_stream() {
        let (mut mix, _, stream_error) = mix();
        *mix.playback.stream_error.locked() = Some("PipeWire capture failed".into());
        mix.step(false);
        assert_eq!(
            stream_error.locked().as_deref(),
            Some("PipeWire capture failed")
        );
        // told as the computer sound, not as the microphone
        assert_eq!(
            *mix.output.stream_error_kind.locked(),
            Some(CaptureFailureKind::Playback)
        );
    }

    #[test]
    fn dropping_the_stream_mixes_what_was_recorded_last() {
        let stop = Arc::new(AtomicBool::new(false));
        let microphone = OpenedCapture {
            stream: (),
            context: context(RATE),
            output_sample_rate_hz: RATE,
        };
        let playback = OpenedCapture {
            stream: (),
            context: context(RATE),
            output_sample_rate_hz: RATE,
        };
        let microphone_pending = Arc::clone(&microphone.context.pending_samples);
        let opened = mix_captures(
            microphone,
            playback,
            &stop,
            MixLayout::Summed,
            false,
            false,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        microphone_pending
            .locked()
            .extend_from_slice(&[500.0 / 32768.0; 100]);
        let output = Arc::clone(&opened.context.pending_samples);
        drop(opened.stream);
        assert_eq!(output.locked().len(), 100);
    }

    #[test]
    fn a_microphone_faster_than_playback_is_refused() {
        let microphone = OpenedCapture {
            stream: (),
            context: context(48_000),
            output_sample_rate_hz: 48_000,
        };
        let playback = OpenedCapture {
            stream: (),
            context: context(RATE),
            output_sample_rate_hz: RATE,
        };
        assert!(mix_captures(
            microphone,
            playback,
            &Arc::default(),
            MixLayout::Summed,
            false,
            false,
            Arc::new(AtomicBool::new(false)),
        )
        .is_err());
    }

    #[test]
    fn separate_channels_are_interleaved_microphone_first() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        record(&mix.microphone, &[8_000; 1_600]);
        record(&mix.playback, &[-4_000; 1_600]);
        mix.step(true);
        let frames = std::mem::take(&mut *pending.locked());
        assert_eq!(frames.len(), 3_200);
        // not summed: each channel keeps its own sign
        assert!(frames
            .as_chunks::<2>()
            .0
            .iter()
            .all(|frame| frame[0] > 0.0 && frame[1] < 0.0));
    }

    #[test]
    fn separate_channels_use_the_first_capture_timestamp() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        record(&mix.microphone, &[8_000; 1_600]);
        record(&mix.playback, &[-4_000; 1_600]);
        *mix.microphone.pending_timestamp_ns.locked() = Some(1_000_000_000);
        *mix.playback.pending_timestamp_ns.locked() = Some(1_050_000_000);
        mix.step(true);
        let output = pending.locked();
        let (frames, remainder) = output.as_chunks::<2>();
        assert!(remainder.is_empty());
        let offset = RATE as usize / 20;
        assert_eq!(frames.len(), 1_600 + offset);
        assert!(frames[..offset]
            .iter()
            .all(|frame| frame[0] > 0.0 && frame[1] == 0.0));
        assert!(frames[offset..1_600]
            .iter()
            .all(|frame| frame[0] > 0.0 && frame[1] < 0.0));
        assert!(frames[1_600..]
            .iter()
            .all(|frame| frame[0] == 0.0 && frame[1] < 0.0));
    }

    #[test]
    fn separate_channels_are_also_held_aside_unprocessed() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        let unprocessed: Samples = Arc::default();
        mix.output.unprocessed = Some(Arc::clone(&unprocessed));
        // the microphone hears the speakers: the gate would lower it
        record(&mix.microphone, &[4_000; 1_600]);
        record(&mix.playback, &[8_000; 1_600]);
        mix.step(true);
        let raw = std::mem::take(&mut *unprocessed.locked());
        assert_eq!(raw.len(), 3_200);
        assert!(raw.as_chunks::<2>().0.iter().all(|frame| {
            (frame[0] - 4_000.0 / 32768.0).abs() < 1e-4
                && (frame[1] - 8_000.0 / 32768.0).abs() < 1e-4
        }));
        assert_eq!(pending.locked().len(), raw.len());
    }

    #[test]
    fn separate_channels_stay_aligned_when_playback_resumes() {
        let (mut mix, pending, _) = mix_as(MixLayout::Separate);
        record(&mix.microphone, &[1_000; 8_000]);
        mix.step(false);
        record(&mix.playback, &[2_000; 1_600]);
        record(&mix.microphone, &[0; 1_600]);
        mix.step(true);
        let frames = std::mem::take(&mut *pending.locked());
        assert_eq!(frames.len(), 2 * 9_600);
        let playback: Vec<f32> = frames
            .as_chunks::<2>()
            .0
            .iter()
            .map(|frame| frame[1])
            .collect();
        assert!(playback[..8_000].iter().all(|&sample| sample == 0.0));
        assert!(playback[8_000..]
            .iter()
            .all(|&sample| sample > 1_500.0 / 32768.0));
    }

    #[test]
    fn a_separate_capture_reports_two_channels() {
        let microphone = OpenedCapture {
            stream: (),
            context: context(RATE),
            output_sample_rate_hz: RATE,
        };
        let playback = OpenedCapture {
            stream: (),
            context: context(RATE),
            output_sample_rate_hz: RATE,
        };
        let opened = mix_captures(
            microphone,
            playback,
            &Arc::default(),
            MixLayout::Separate,
            false,
            false,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_eq!(opened.context.channel_count, 2);
        assert!(opened.context.unprocessed_samples.is_none());
    }

    #[test]
    fn nan_samples_do_not_poison_normalizer_or_mix() {
        let mut normalizer = LoudnessNormalizer::new(RATE, LoudnessProfile::MICROPHONE);
        let mut samples = vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.2, 0.2, 0.2];
        normalizer.process(&mut samples);
        assert!(samples.iter().all(|s| s.is_finite()));
        assert!(samples[5] > 0.0);
    }

    #[test]
    fn upsampler_fast_path_sanitizes_non_finite_samples() {
        let mut upsampler = Upsampler::new(RATE, RATE);
        let mut output = Vec::new();
        upsampler.push(
            &[0.25, f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
            &mut output,
        );
        assert_eq!(output, vec![0.25, 0.0, 0.0, 0.0]);
        assert!(upsampler.previous.is_finite());
    }
}
