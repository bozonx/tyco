//! Pure conversion and metering of microphone samples.
use cpal::Sample;

/// Replaces `NaN` and `±Inf` from misbehaving audio drivers with silence so
/// IIR filters, normalizers and limiters can never be poisoned.
#[inline]
pub(crate) fn sanitize_sample(sample: f32) -> f32 {
    if sample.is_finite() {
        sample
    } else {
        0.0
    }
}

/// One second-order section of an IIR filter (RBJ cookbook, direct form I)
/// using `f64` coefficients and state for numerical stability at high rates.
#[derive(Clone, Copy)]
pub(super) struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl Biquad {
    pub(super) fn low_pass(sample_rate_hz: f64, cutoff_hz: f64, q: f64) -> Self {
        let omega = std::f64::consts::TAU * cutoff_hz / sample_rate_hz;
        let alpha = omega.sin() / (2.0 * q);
        let cos = omega.cos();
        let a0 = 1.0 + alpha;
        Self {
            b0: (1.0 - cos) / 2.0 / a0,
            b1: (1.0 - cos) / a0,
            b2: (1.0 - cos) / 2.0 / a0,
            a1: -2.0 * cos / a0,
            a2: (1.0 - alpha) / a0,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    pub(super) fn process(&mut self, x: f32) -> f32 {
        let x = f64::from(sanitize_sample(x));
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y as f32
    }
}

/// Q of the three sections of a sixth-order Butterworth low-pass.
const BUTTERWORTH_Q: [f64; 3] = [0.517_638_1, std::f64::consts::FRAC_1_SQRT_2, 1.931_851_7];
/// Where the low-pass sets in, as a share of the output rate: comfortably
/// below Nyquist so aliased sibilants are strongly damped.
const CUTOFF_SHARE: f64 = 0.40;

/// Ramps the beginning of a stream from silence to unity gain so that an
/// input device waking from power-saving mode (a DC pop or startup transient
/// in the first ~25 ms) or a loopback stream attaching mid-waveform does not
/// start with an audible click.
pub(crate) struct StartupFadeIn {
    position: usize,
    total_samples: usize,
}

impl StartupFadeIn {
    pub(crate) fn new(sample_rate_hz: u32, duration_ms: u32) -> Self {
        Self {
            position: 0,
            total_samples: (sample_rate_hz as usize * duration_ms as usize) / 1_000,
        }
    }

    pub(crate) fn apply_f32(&mut self, sample: f32) -> f32 {
        if self.position >= self.total_samples {
            return sample;
        }
        let gain = self.position as f32 / self.total_samples as f32;
        self.position += 1;
        sample * gain
    }
}

/// Ramps the tail of a stream (interleaved `channels`) down to silence over
/// the last `duration_ms`, so stopping a capture while someone speaks or
/// sound plays does not leave a step discontinuity at the end of the file.
pub(crate) fn apply_fade_out_pcm16(
    samples: &mut [i16],
    channels: usize,
    sample_rate_hz: u32,
    duration_ms: u32,
) {
    let channels = channels.max(1);
    let fade_frames = (sample_rate_hz as usize * duration_ms as usize) / 1_000;
    let total_frames = samples.len() / channels;
    let count = fade_frames.min(total_frames);
    if count == 0 {
        return;
    }
    let start_frame = total_frames - count;
    for index in 0..count {
        let gain = (count - 1 - index) as f32 / count as f32;
        let base = (start_frame + index) * channels;
        for sample in &mut samples[base..base + channels] {
            *sample = (*sample as f32 * gain).round() as i16;
        }
    }
}

/// Lowers the sample rate for speech recognition. A sixth-order low-pass
/// first removes what the new rate cannot hold: left in, sibilants above it
/// would fold back into the speech band as noise. Output samples are then
/// linearly interpolated at the exact fractional phase to avoid phase jitter
/// on non-integer ratios such as 44.1 kHz -> 16 kHz.
pub(super) struct Downsampler {
    /// Input samples per output sample, at least 1.
    step: f64,
    /// Distance in input samples from the current input to the next output.
    next_pos: f64,
    prev_filtered: f32,
    has_prev: bool,
    /// Empty when the rate stays as it is
    low_pass: Vec<Biquad>,
}

impl Downsampler {
    pub(super) fn new(input_sample_rate_hz: u32, output_sample_rate_hz: u32) -> Self {
        let step = (f64::from(input_sample_rate_hz) / f64::from(output_sample_rate_hz)).max(1.0);
        let low_pass = if step > 1.0 {
            let cutoff_hz = f64::from(output_sample_rate_hz) * CUTOFF_SHARE;
            BUTTERWORTH_Q
                .iter()
                .map(|&q| Biquad::low_pass(f64::from(input_sample_rate_hz), cutoff_hz, q))
                .collect()
        } else {
            Vec::new()
        };
        Self {
            step,
            next_pos: 0.0,
            prev_filtered: 0.0,
            has_prev: false,
            low_pass,
        }
    }

    pub(super) fn push_f32(&mut self, sample: f32, output: &mut Vec<f32>) {
        let sample = sanitize_sample(sample);
        if self.step <= 1.0 {
            output.push(sample);
            return;
        }
        let filtered = self
            .low_pass
            .iter_mut()
            .fold(sample, |value, section| section.process(value));
        if self.has_prev {
            self.next_pos -= 1.0;
        }
        while self.next_pos <= 0.0 {
            let interpolated = if !self.has_prev {
                filtered
            } else {
                let frac = (1.0 + self.next_pos).clamp(0.0, 1.0) as f32;
                self.prev_filtered + (filtered - self.prev_filtered) * frac
            };
            output.push(interpolated);
            self.next_pos += self.step;
        }
        self.prev_filtered = filtered;
        self.has_prev = true;
    }

    #[cfg(test)]
    pub(super) fn push(&mut self, sample: f32, output: &mut Vec<i16>) {
        let mut float_out = Vec::with_capacity(1);
        self.push_f32(sample, &mut float_out);
        output.extend(float_out.into_iter().map(float_to_pcm16));
    }
}

/// Block-wide mono weights keep unused channels from attenuating an input
/// and preserve duplicate audio when one channel has reversed polarity.
pub(crate) struct ChannelDownmix {
    power: Vec<f64>,
    weights: Vec<f64>,
    /// The weights the previous block ended with, see `next_frame`.
    previous_weights: Vec<f64>,
    has_previous: bool,
    /// Frames of the prepared block, and how many `next_frame` has mixed.
    block_frames: usize,
    block_index: usize,
}

impl ChannelDownmix {
    pub(crate) fn new(channels: usize) -> Self {
        Self {
            power: vec![0.0; channels],
            weights: vec![1.0; channels],
            previous_weights: vec![1.0; channels],
            has_previous: false,
            block_frames: 0,
            block_index: 0,
        }
    }

    pub(crate) fn prepare<T>(&mut self, samples: &[T])
    where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        let channels = self.weights.len();
        if channels < 2 {
            return;
        }
        if self.has_previous {
            // where the ramp of the previous block ended
            if self.block_index < self.block_frames {
                let share = self.block_index as f64 / self.block_frames.max(1) as f64;
                for (previous, &target) in self.previous_weights.iter_mut().zip(&self.weights) {
                    *previous += (target - *previous) * share;
                }
            } else {
                self.previous_weights.clone_from(&self.weights);
            }
        }
        self.block_frames = samples.len() / channels;
        self.block_index = 0;
        self.power.fill(0.0);
        for frame in samples.chunks_exact(channels) {
            for (&sample, power) in frame.iter().zip(&mut self.power) {
                let sample = f64::from(sanitize_sample(f32::from_sample(sample)));
                *power += sample * sample;
            }
        }
        let max_power = self.power.iter().copied().fold(0.0, f64::max);
        if max_power <= f64::EPSILON {
            self.weights.fill(1.0 / channels as f64);
            return;
        }
        // Prefer a consistent reference when the two sides have similar levels.
        let reference = self
            .power
            .iter()
            .position(|&power| power >= max_power * 0.5)
            .unwrap_or(0);
        let reference_power = self.power[reference];
        self.weights.fill(0.0);
        for frame in samples.chunks_exact(channels) {
            let anchor = f64::from(sanitize_sample(f32::from_sample(frame[reference])));
            for (&sample, cross_power) in frame.iter().zip(&mut self.weights) {
                *cross_power += anchor * f64::from(sanitize_sample(f32::from_sample(sample)));
            }
        }
        let total_power = self.power.iter().sum::<f64>();
        for (power, weight) in self.power.iter().zip(&mut self.weights) {
            let sign = if *weight < -0.7 * (power * reference_power).sqrt() {
                -1.0
            } else {
                1.0
            };
            *weight = sign * power / total_power;
        }
    }

    /// One frame mixed with the weights of the prepared block, for a
    /// downmix shared by several streams.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) fn frame<T>(&self, frame: &[T]) -> f32
    where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        Self::mix(frame, &self.weights)
    }

    /// The next frame of the prepared block of one stream, with the weights
    /// moving from those of the previous block to the new ones across the
    /// block: a change of balance between blocks does not step the level.
    pub(crate) fn next_frame<T>(&mut self, frame: &[T]) -> f32
    where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        if self.weights.len() < 2 {
            return Self::mix(frame, &self.weights);
        }
        self.block_index += 1;
        let mixed = if self.has_previous && self.block_index < self.block_frames {
            let share = self.block_index as f64 / self.block_frames.max(1) as f64;
            Self::mix_ramped(frame, &self.previous_weights, &self.weights, share)
        } else {
            Self::mix(frame, &self.weights)
        };
        if self.block_index >= self.block_frames {
            self.has_previous = true;
        }
        mixed
    }

    fn mix_ramped<T>(frame: &[T], previous: &[f64], target: &[f64], share: f64) -> f32
    where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        frame
            .iter()
            .zip(previous.iter().zip(target.iter()))
            .map(|(&sample, (&prev, &curr))| {
                let weight = prev + (curr - prev) * share;
                f64::from(sanitize_sample(f32::from_sample(sample))) * weight
            })
            .sum::<f64>() as f32
    }

    fn mix<T>(frame: &[T], weights: &[f64]) -> f32
    where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        frame
            .iter()
            .zip(weights)
            .map(|(&sample, weight)| f64::from(sanitize_sample(f32::from_sample(sample))) * weight)
            .sum::<f64>() as f32
    }
}

pub(super) fn float_to_pcm16(sample: f32) -> i16 {
    let clamped = sanitize_sample(sample).clamp(-1.0, 1.0);
    let value = if clamped < 0.0 {
        clamped * 32768.0
    } else {
        clamped * 32767.0
    };
    value.round() as i16
}

pub(super) fn pcm16_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect()
}

pub(crate) fn compute_audio_level_f32(samples: &[f32]) -> (f32, f32) {
    if samples.is_empty() {
        return (0.0, 0.0);
    }
    let mut sum_sq = 0.0_f32;
    let mut peak = 0.0_f32;
    for &sample in samples {
        let norm = sanitize_sample(sample).abs();
        if norm > peak {
            peak = norm;
        }
        sum_sq += norm * norm;
    }
    let rms = (sum_sq / samples.len() as f32).sqrt();
    (rms.clamp(0.0, 1.0), peak.clamp(0.0, 1.0))
}

#[cfg(test)]
pub fn compute_audio_level(samples: &[i16]) -> (f32, f32) {
    if samples.is_empty() {
        return (0.0, 0.0);
    }
    let mut sum_sq = 0.0_f32;
    let mut peak = 0.0_f32;
    for &sample in samples {
        let norm = (sample as f32 / 32768.0).abs();
        if norm > peak {
            peak = norm;
        }
        sum_sq += norm * norm;
    }
    let rms = (sum_sq / samples.len() as f32).sqrt();
    (rms.clamp(0.0, 1.0), peak.clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_float_samples_without_overflow() {
        assert_eq!(float_to_pcm16(-2.0), i16::MIN);
        assert_eq!(float_to_pcm16(0.0), 0);
        assert_eq!(float_to_pcm16(2.0), i16::MAX);
    }

    #[test]
    fn mono_mix_preserves_a_single_active_channel_and_reversed_duplicates() {
        let mut downmix = ChannelDownmix::new(2);
        let single = [0.5_f32, 0.0, -0.5, 0.0];
        downmix.prepare(&single);
        assert_eq!(downmix.frame(&single[..2]), 0.5);
        let reversed = [0.5_f32, -0.5, -0.5, 0.5];
        downmix.prepare(&reversed);
        assert_eq!(downmix.frame(&reversed[..2]), 0.5);
        assert_eq!(downmix.frame(&reversed[2..]), -0.5);
        let independent = [0.5_f32, 0.0, 0.0, 0.5];
        downmix.prepare(&independent);
        assert_eq!(downmix.frame(&independent[..2]), 0.25);
        assert_eq!(downmix.frame(&independent[2..]), 0.25);
    }

    #[test]
    fn mono_mix_moves_to_a_new_balance_across_a_block() {
        let mut downmix = ChannelDownmix::new(2);
        let left = [0.5_f32, 0.0, 0.5, 0.0];
        downmix.prepare(&left);
        // the first block starts at its own weights
        assert_eq!(downmix.next_frame(&left[..2]), 0.5);
        assert_eq!(downmix.next_frame(&left[2..]), 0.5);
        let right = [0.0_f32, 0.5, 0.0, 0.5, 0.0, 0.5, 0.0, 0.5];
        downmix.prepare(&right);
        let ramp: Vec<f32> = right
            .as_chunks::<2>()
            .0
            .iter()
            .map(|frame| downmix.next_frame(frame))
            .collect();
        assert_eq!(ramp, vec![0.125, 0.25, 0.375, 0.5]);
    }

    /// RMS of a sine at `frequency_hz` after downsampling 48 kHz to 16 kHz
    fn downsampled_rms(frequency_hz: f64) -> f32 {
        let mut downsampler = Downsampler::new(48_000, 16_000);
        let mut output = Vec::new();
        for index in 0..48_000 {
            let time = f64::from(index) / 48_000.0;
            let sample = (std::f64::consts::TAU * frequency_hz * time).sin() as f32 * 0.5;
            downsampler.push(sample, &mut output);
        }
        // past the filter's settling
        compute_audio_level(&output[1_600..]).0
    }

    #[test]
    fn keeps_speech_and_removes_what_would_fold_back_when_downsampling() {
        let input_rms = 0.5 / std::f32::consts::SQRT_2;
        // speech passes nearly untouched
        assert!(downsampled_rms(1_000.0) > input_rms * 0.9);
        // 12 kHz would alias to 4 kHz at 16 kHz: it is damped far down
        assert!(downsampled_rms(12_000.0) < input_rms * 0.05);
    }

    #[test]
    fn keeps_a_constant_level_when_downsampling() {
        let mut downsampler = Downsampler::new(48_000, 16_000);
        let mut output = Vec::new();
        for _ in 0..4_800 {
            downsampler.push(0.5, &mut output);
        }
        assert_eq!(output.len(), 1_600);
        assert_eq!(*output.last().unwrap(), float_to_pcm16(0.5));
    }

    #[test]
    fn keeps_the_output_rate_for_fractional_ratios() {
        let mut downsampler = Downsampler::new(44_100, 16_000);
        let mut output = Vec::new();
        for _ in 0..44_100 {
            downsampler.push(0.0, &mut output);
        }
        // the step is not exact in binary, so one sample either way is fine
        assert!(output.len().abs_diff(16_000) <= 1);
    }

    #[test]
    fn passes_audio_through_at_or_below_the_target_rate() {
        let mut downsampler = Downsampler::new(8_000, 8_000);
        let mut output = Vec::new();
        downsampler.push(0.5, &mut output);
        downsampler.push(-0.5, &mut output);
        assert_eq!(output, vec![float_to_pcm16(0.5), float_to_pcm16(-0.5)]);
    }

    #[test]
    fn encodes_pcm16_little_endian() {
        assert_eq!(pcm16_to_le_bytes(&[1, -2]), vec![1, 0, 0xfe, 0xff]);
    }

    #[test]
    fn computes_audio_level_for_empty_slice() {
        assert_eq!(compute_audio_level(&[]), (0.0, 0.0));
    }

    #[test]
    fn computes_audio_level_for_silence_and_signals() {
        assert_eq!(compute_audio_level(&[0, 0, 0]), (0.0, 0.0));

        let (level, peak) = compute_audio_level(&[16_384, -16_384]);
        assert!((peak - 0.5).abs() < 1e-3);
        assert!((level - 0.5).abs() < 1e-3);
    }

    #[test]
    fn startup_fade_in_ramps_from_zero_to_unity() {
        let mut fade = StartupFadeIn::new(1_000, 4);
        let ramped: Vec<f32> = (0..6).map(|_| fade.apply_f32(1.0)).collect();
        assert_eq!(ramped, vec![0.0, 0.25, 0.5, 0.75, 1.0, 1.0]);
    }

    #[test]
    fn fade_out_ramps_the_tail_frames_to_zero_across_channels() {
        let mut stereo = vec![1_000, -1_000, 1_000, -1_000, 1_000, -1_000, 1_000, -1_000];
        apply_fade_out_pcm16(&mut stereo, 2, 1_000, 3);
        // 3 frames (6 samples) at the tail are ramped by 2/3, 1/3, 0/3; the first frame stays untouched
        assert_eq!(stereo, vec![1_000, -1_000, 667, -667, 333, -333, 0, 0]);
    }
}
