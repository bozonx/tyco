//! Mixes the streams of one application into one: a browser plays a stream
//! per tab, a messenger one per voice message. With several lanes it keeps
//! sources apart instead, in step: the channels of a dialog.
use std::collections::{HashMap, VecDeque};

/// Where a stream writes next, and to which lane.
#[derive(Clone, Copy)]
struct Cursor {
    /// An absolute frame position.
    position: u64,
    lane: usize,
    has_timestamp: bool,
}

/// Samples of several streams in step. Each stream writes from where it
/// joined into its lane, summed with the other streams of that lane; what
/// every stream has written goes out, and a stream that falls too far behind
/// is not waited for. Frames of several lanes come out interleaved.
pub struct StreamMixer {
    /// Interleaved frames of `lanes` samples.
    buffer: VecDeque<f32>,
    /// The absolute frame position of the first frame of `buffer`.
    base: u64,
    cursors: HashMap<u32, Cursor>,
    lanes: usize,
    max_lag_samples: u64,
    /// Whether the sum is cut at full scale; off when a limiter follows.
    clips: bool,
    capture_clock: Option<(i128, u64)>,
}

impl StreamMixer {
    /// One lane: every stream is summed into it.
    pub fn new(max_lag_samples: u64) -> Self {
        Self::with_lanes(max_lag_samples, 1)
    }

    /// `lanes` channels kept apart; `max_lag_samples` counts frames.
    pub fn with_lanes(max_lag_samples: u64, lanes: usize) -> Self {
        Self {
            buffer: VecDeque::new(),
            base: 0,
            cursors: HashMap::new(),
            lanes: lanes.max(1),
            max_lag_samples,
            clips: true,
            capture_clock: None,
        }
    }

    /// Hands the sum on past full scale, for a limiter that follows.
    pub fn unclipped(mut self) -> Self {
        self.clips = false;
        self
    }

    pub(super) fn emitted_frames(&self) -> u64 {
        self.base
    }

    fn head(&self) -> u64 {
        self.base + (self.buffer.len() / self.lanes) as u64
    }

    /// A stream joins at the present: the newest sample written so far.
    pub fn add_stream(&mut self, id: u32) {
        self.add_stream_to_lane(id, 0);
    }

    pub fn add_stream_to_lane(&mut self, id: u32, lane: usize) {
        let head = self.head();
        self.cursors.entry(id).or_insert(Cursor {
            position: head,
            lane: lane.min(self.lanes - 1),
            has_timestamp: false,
        });
    }

    pub fn remove_stream(&mut self, id: u32) {
        self.cursors.remove(&id);
    }

    /// Signed frame offset `cursor(a) - cursor(b)` when both streams are
    /// registered and active past `base`. Used for clock-drift compensation.
    pub fn cursor_offset(&self, a: u32, b: u32) -> Option<i64> {
        let ca = self.cursors.get(&a)?;
        let cb = self.cursors.get(&b)?;
        if ca.position < self.base || cb.position < self.base {
            return None;
        }
        Some(ca.position as i64 - cb.position as i64)
    }

    #[cfg(test)]
    pub fn stream_count(&self) -> usize {
        self.cursors.len()
    }

    pub fn push(&mut self, id: u32, samples: &[f32]) {
        if samples.is_empty() {
            return;
        }
        let Some(cursor) = self.cursors.get(&id) else {
            return;
        };
        let start = if cursor.position < self.base {
            self.head()
        } else {
            cursor.position
        };
        self.write(id, start, samples);
    }

    /// Maps a packet timestamp from the backend's common clock into the mix.
    /// Packets that arrive after their frames were emitted cannot be shifted
    /// into newer audio. A discontinuity cannot allocate an unbounded gap.
    pub(crate) fn push_timed(
        &mut self,
        id: u32,
        samples: &[f32],
        timestamp_ns: Option<i128>,
        rate: u32,
    ) {
        let Some(timestamp_ns) = timestamp_ns else {
            self.push(id, samples);
            return;
        };
        if samples.is_empty() {
            return;
        }
        let head = self.head();
        let (origin, origin_frame) = *self.capture_clock.get_or_insert((timestamp_ns, head));
        let offset = (timestamp_ns - origin) * i128::from(rate);
        let start =
            i128::from(origin_frame) + (offset + offset.signum() * 500_000_000) / 1_000_000_000;
        if start > i128::from(head) + i128::from(rate) {
            self.capture_clock = Some((timestamp_ns, head));
            for cursor in self.cursors.values_mut() {
                cursor.has_timestamp = false;
            }
            self.push(id, samples);
            return;
        }
        let Some(cursor) = self.cursors.get_mut(&id) else {
            return;
        };
        let first_allowed = if cursor.has_timestamp {
            self.base.max(cursor.position)
        } else {
            self.base
        };
        cursor.has_timestamp = true;
        let skipped = (i128::from(first_allowed) - start).max(0) as usize;
        if skipped >= samples.len() {
            return;
        }
        self.write(id, (start + skipped as i128) as u64, &samples[skipped..]);
    }

    fn write(&mut self, id: u32, start: u64, samples: &[f32]) {
        let head = self.head();
        let base = self.base;
        let Some(cursor) = self.cursors.get_mut(&id) else {
            return;
        };
        let end = start + samples.len() as u64;
        cursor.position = end;
        let lane = cursor.lane;
        if end > head {
            self.buffer
                .extend(std::iter::repeat_n(0.0, (end - head) as usize * self.lanes));
        }
        for (offset, sample) in samples.iter().enumerate() {
            let frame = (start - base) as usize + offset;
            self.buffer[frame * self.lanes + lane] += sample;
        }
    }

    pub(crate) fn anchor_capture_clock(&mut self, timestamp_ns: Option<i128>) {
        if let Some(timestamp) = timestamp_ns {
            let head = self.head();
            self.capture_clock.get_or_insert((timestamp, head));
        }
    }

    pub(crate) fn output_timestamp_ns(&self, rate: u32) -> Option<i128> {
        let (origin, frame) = self.capture_clock?;
        Some(
            origin + (i128::from(self.base) - i128::from(frame)) * 1_000_000_000 / i128::from(rate),
        )
    }

    pub fn finish(&mut self) -> Vec<f32> {
        self.cursors.clear();
        self.flush()
    }

    /// Releases frames still in the buffer before clock-driven silence.
    pub fn flush(&mut self) -> Vec<f32> {
        self.drain_until(self.head())
    }

    /// Appends clock-driven silence after all staged frames. The same frame
    /// position is used when inactive inputs subsequently rejoin the mix.
    pub(super) fn append_silence(&mut self, frames: usize, output: &mut Vec<f32>) {
        debug_assert!(self.buffer.is_empty());
        self.base += frames as u64;
        for cursor in self.cursors.values_mut() {
            cursor.position = self.base;
        }
        output.extend(std::iter::repeat_n(0.0, frames * self.lanes));
    }

    pub fn drain(&mut self) -> Vec<f32> {
        let head = self.head();
        let slowest = self
            .cursors
            .values()
            .map(|cursor| cursor.position)
            .min()
            .unwrap_or(head);
        let ready_until = slowest.max(head.saturating_sub(self.max_lag_samples));
        self.drain_until(ready_until)
    }

    fn drain_until(&mut self, ready_until: u64) -> Vec<f32> {
        let count = ready_until.saturating_sub(self.base) as usize;
        self.base += count as u64;
        let clips = self.clips;
        self.buffer
            .drain(..count * self.lanes)
            .map(|sample| {
                if clips {
                    sample.clamp(-1.0, 1.0)
                } else {
                    sample
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamped_packets_align_independently_of_arrival_and_drop_expired_frames() {
        let mut mixer = StreamMixer::with_lanes(10, 2);
        mixer.add_stream_to_lane(0, 0);
        mixer.add_stream_to_lane(1, 1);
        mixer.push_timed(0, &[1.0, 1.0], Some(100_000_000), 1000);
        mixer.push_timed(1, &[0.5], Some(101_000_000), 1000);
        assert_eq!(mixer.drain(), [1.0, 0.0, 1.0, 0.5]);
        mixer.push_timed(1, &[0.9, 0.25], Some(101_000_000), 1000);
        mixer.push_timed(0, &[0.75], Some(102_000_000), 1000);
        assert_eq!(mixer.drain(), [0.75, 0.25]);
    }

    #[test]
    fn sources_rejoin_on_the_same_clock_after_inserted_silence() {
        let mut mix = StreamMixer::with_lanes(2, 2);
        mix.add_stream_to_lane(0, 0);
        mix.add_stream_to_lane(1, 1);
        mix.push(1, &[0.25, 0.5]);
        let mut samples = mix.flush();
        mix.append_silence(100, &mut samples);
        assert_eq!(mix.emitted_frames(), 102);
        assert_eq!(samples.len(), 204);
        mix.remove_stream(0);
        mix.add_stream_to_lane(0, 0);
        mix.push(0, &[0.5]);
        mix.push(1, &[-0.5]);
        assert_eq!(mix.drain(), [0.5, -0.5]);
        assert_eq!(mix.emitted_frames(), 103);
    }

    #[test]
    fn finishing_releases_the_tail_held_for_a_silent_stream() {
        let mut mixer = StreamMixer::new(3200);
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &vec![0.5; 16000]);
        assert_eq!(mixer.drain().len(), 12800);
        assert_eq!(mixer.finish(), vec![0.5; 3200]);
        assert!(mixer.finish().is_empty());
    }

    #[test]
    fn a_single_stream_passes_through() {
        let mut mixer = StreamMixer::new(1_000);
        mixer.add_stream(1);
        mixer.push(1, &[0.1, 0.2]);
        assert_eq!(mixer.drain(), vec![0.1, 0.2]);
        mixer.push(1, &[0.3]);
        assert_eq!(mixer.drain(), vec![0.3]);
    }

    #[test]
    fn two_streams_are_summed_in_step() {
        let mut mixer = StreamMixer::new(1_000);
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &[0.25, 0.25, 0.25]);
        // the second stream has not written yet: nothing is final
        assert!(mixer.drain().is_empty());
        mixer.push(2, &[0.5, 0.5]);
        assert_eq!(mixer.drain(), vec![0.75, 0.75]);
        mixer.push(2, &[0.5]);
        assert_eq!(mixer.drain(), vec![0.75]);
    }

    #[test]
    fn a_stalled_stream_is_not_waited_for() {
        let mut mixer = StreamMixer::new(2);
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &[0.1, 0.1, 0.1, 0.1]);
        assert_eq!(mixer.drain(), vec![0.1, 0.1]);
        // the stalled stream resumes at the present, after what the other
        // stream wrote, not over the samples still held for it
        mixer.push(2, &[0.5, 0.5, 0.5]);
        mixer.remove_stream(1);
        assert_eq!(mixer.drain(), vec![0.1, 0.1, 0.5, 0.5, 0.5]);
    }

    #[test]
    fn a_stream_that_joins_later_starts_at_the_present() {
        let mut mixer = StreamMixer::new(1_000);
        mixer.add_stream(1);
        mixer.push(1, &[0.1, 0.1]);
        mixer.add_stream(2);
        mixer.push(2, &[0.2]);
        mixer.push(1, &[0.1]);
        assert_eq!(mixer.drain(), vec![0.1, 0.1, 0.3]);
    }

    #[test]
    fn the_sum_is_clipped() {
        let mut mixer = StreamMixer::new(1_000);
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &[0.8]);
        mixer.push(2, &[0.8]);
        assert_eq!(mixer.drain(), vec![1.0]);
    }

    #[test]
    fn an_unclipped_sum_goes_past_full_scale() {
        let mut mixer = StreamMixer::new(1_000).unclipped();
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &[0.8]);
        mixer.push(2, &[0.8]);
        assert_eq!(mixer.drain(), vec![1.6]);
    }

    #[test]
    fn lanes_stay_apart_and_in_step() {
        let mut mixer = StreamMixer::with_lanes(1_000, 2);
        mixer.add_stream_to_lane(1, 0);
        mixer.add_stream_to_lane(2, 1);
        mixer.push(1, &[0.1, 0.2, 0.3]);
        mixer.push(2, &[0.5, 0.6]);
        assert_eq!(mixer.drain(), vec![0.1, 0.5, 0.2, 0.6]);
        mixer.push(2, &[0.7]);
        assert_eq!(mixer.drain(), vec![0.3, 0.7]);
    }

    #[test]
    fn a_silent_lane_is_filled_with_silence_past_the_lag() {
        let mut mixer = StreamMixer::with_lanes(2, 2);
        mixer.add_stream_to_lane(1, 0);
        mixer.add_stream_to_lane(2, 1);
        mixer.push(1, &[0.1, 0.1, 0.1, 0.1]);
        assert_eq!(mixer.drain(), vec![0.1, 0.0, 0.1, 0.0]);
        // the silent lane resumes at the present, after what went out
        mixer.push(2, &[0.5]);
        mixer.push(1, &[0.2]);
        assert_eq!(mixer.finish(), vec![0.1, 0.0, 0.1, 0.0, 0.2, 0.5]);
    }

    #[test]
    fn empty_batches_do_not_move_the_cursor_of_a_silent_stream() {
        let mut mixer = StreamMixer::with_lanes(4_800, 2);
        mixer.add_stream_to_lane(1, 0);
        mixer.add_stream_to_lane(2, 1);
        let mut output = Vec::new();
        for _ in 0..95 {
            mixer.push(2, &[]);
            mixer.push(1, &[0.0; 320]);
            output.extend(mixer.drain());
        }
        mixer.push(2, &[0.5; 320]);
        mixer.push(1, &[0.0; 320]);
        output.extend(mixer.finish());
        assert_eq!(
            output
                .as_chunks::<2>()
                .0
                .iter()
                .position(|frame| frame[1] != 0.0),
            Some(95 * 320)
        );
    }

    #[test]
    fn a_removed_stream_releases_the_others() {
        let mut mixer = StreamMixer::new(1_000);
        mixer.add_stream(1);
        mixer.add_stream(2);
        mixer.push(1, &[0.1]);
        mixer.remove_stream(2);
        assert_eq!(mixer.drain(), vec![0.1]);
        assert_eq!(mixer.stream_count(), 1);
    }
}
