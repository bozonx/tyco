//! Manages the optional Dialog microphone independently from playback capture.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use crate::errors::AppError;
use crate::locks::MutexExt;

use super::audio_processing::Biquad;
use super::microphone_mix::Upsampler;
use super::session::{MicrophoneSwitch, MicrophoneSwitchSlot};
use super::{join_within, OpenedCapture, StreamContext, CALLBACK_TIMEOUT, STREAM_ERROR_GRACE};

const PUMP_INTERVAL: Duration = Duration::from_millis(20);

/// Owns the microphone on its own thread. Opening a device can block without
/// delaying playback, and a disabled microphone never opens a device.
pub(crate) struct DialogMicrophone {
    quit: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for DialogMicrophone {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            join_within(thread, Duration::from_secs(1), "dialog microphone");
        }
    }
}

/// How long the worker waits before it tries a microphone that failed
/// again, at first...
const FIRST_RETRY_DELAY: Duration = if cfg!(test) {
    Duration::from_millis(20)
} else {
    Duration::from_secs(2)
};
/// ...and at most, while it keeps failing.
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);

/// When a microphone the user wants is opened again after it failed.
struct Retry {
    at: Instant,
    delay: Duration,
}

impl Retry {
    fn first() -> Self {
        Self {
            at: Instant::now() + FIRST_RETRY_DELAY,
            delay: FIRST_RETRY_DELAY,
        }
    }

    fn after_failure(&self) -> Self {
        let delay = (self.delay * 2).min(MAX_RETRY_DELAY);
        Self {
            at: Instant::now() + delay,
            delay,
        }
    }
}

pub(crate) fn open_dialog_microphone<M>(
    open: impl Fn(&Arc<AtomicBool>) -> Result<OpenedCapture<M>, AppError> + Send + 'static,
    rate: u32,
    stop_flag: &Arc<AtomicBool>,
    muted: Arc<AtomicBool>,
    switch: &MicrophoneSwitchSlot,
) -> Result<OpenedCapture<DialogMicrophone>, AppError> {
    let context = StreamContext::new(stop_flag, rate, rate);
    let pending = Arc::clone(&context.pending_samples);
    let pending_timestamp = Arc::clone(&context.pending_timestamp_ns);
    let microphone_error = Arc::clone(&context.microphone_error);
    let microphone_restored = Arc::clone(&context.microphone_restored);
    let stop = Arc::clone(stop_flag);
    let quit = Arc::new(AtomicBool::new(false));
    let worker_quit = Arc::clone(&quit);
    let (sender, requests) = mpsc::channel::<MicrophoneSwitch>();
    let thread = thread::Builder::new()
        .name("tyco-dialog-microphone".into())
        .spawn(move || {
            // A fatal CPAL microphone error must only stop the microphone.
            let open_input = || {
                open(&Arc::new(AtomicBool::new(false)))
                    .and_then(|opened| LiveMicrophone::new(opened, rate))
            };
            // A microphone the user wants but that failed is tried again
            // until it records or the user turns it off: a headset that
            // reconnects comes back by itself.
            let mut retry: Option<Retry> = None;
            let mut active = if muted.load(Ordering::SeqCst) {
                None
            } else {
                match open_input() {
                    Ok(microphone) => Some(microphone),
                    Err(error) => {
                        *microphone_error.locked() = Some(error.to_string());
                        retry = Some(Retry::first());
                        None
                    }
                }
            };
            let mut converted = Vec::new();
            let mut is_restoring = false;
            while !worker_quit.load(Ordering::SeqCst) {
                match requests.recv_timeout(PUMP_INTERVAL) {
                    Ok(request) => {
                        // the user decided: no retry behind their back
                        retry = None;
                        is_restoring = false;
                        let result = if request.is_muted {
                            muted.store(true, Ordering::SeqCst);
                            pending.locked().clear();
                            drop(active.take());
                            Ok(())
                        } else if Instant::now() >= request.deadline || stop.load(Ordering::SeqCst)
                        {
                            Err(AppError::Stale("The microphone switch expired".into()))
                        } else if active.is_some() {
                            muted.store(false, Ordering::SeqCst);
                            Ok(())
                        } else {
                            open_input().and_then(|microphone| {
                                if Instant::now() >= request.deadline || stop.load(Ordering::SeqCst)
                                {
                                    return Err(AppError::Stale(
                                        "The microphone switch expired".into(),
                                    ));
                                }
                                active = Some(microphone);
                                microphone_error.locked().take();
                                muted.store(false, Ordering::SeqCst);
                                Ok(())
                            })
                        };
                        let _ = request.reply.send(result);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if active.is_none() && !muted.load(Ordering::SeqCst) && !stop.load(Ordering::SeqCst)
                {
                    if let Some(due) = retry.take() {
                        if Instant::now() < due.at {
                            retry = Some(due);
                        } else {
                            match open_input() {
                                Ok(microphone)
                                    if !muted.load(Ordering::SeqCst)
                                        && !stop.load(Ordering::SeqCst) =>
                                {
                                    active = Some(microphone);
                                    is_restoring = true;
                                }
                                Ok(_) => {}
                                Err(error) => {
                                    log::debug!(
                                        "The dialog microphone is still unavailable: {error}"
                                    );
                                    retry = Some(due.after_failure());
                                }
                            }
                        }
                    }
                }
                if let Some(microphone) = active.as_mut() {
                    converted.clear();
                    match microphone.read(&mut converted) {
                        Err(message) => {
                            pending.locked().clear();
                            is_restoring = false;
                            *microphone_error.locked() = Some(message);
                            drop(active.take());
                            retry = Some(Retry::first());
                        }
                        Ok(timestamp) if !converted.is_empty() && !muted.load(Ordering::SeqCst) => {
                            if is_restoring {
                                is_restoring = false;
                                log::info!("The dialog microphone records again");
                                microphone_error.locked().take();
                                microphone_restored.store(true, Ordering::SeqCst);
                            }
                            let mut samples = pending.locked();
                            if samples.is_empty() {
                                *pending_timestamp.locked() = timestamp;
                            }
                            samples.extend_from_slice(&converted);
                        }
                        Ok(_) => {}
                    }
                }
            }
            if let Some(mut microphone) = active {
                // Stop the device before draining what it recorded last.
                drop(microphone.stream.take());
                converted.clear();
                if let Ok(timestamp) = microphone.read(&mut converted) {
                    let mut samples = pending.locked();
                    if samples.is_empty() {
                        *pending_timestamp.locked() = timestamp;
                    }
                    samples.extend_from_slice(&converted);
                }
            }
        })
        .map_err(|error| {
            AppError::Failed(format!(
                "Cannot start the dialog microphone worker: {error}"
            ))
        })?;
    let stream = DialogMicrophone {
        quit,
        thread: Some(thread),
    };
    *switch.locked() = Some(sender);
    Ok(OpenedCapture {
        stream,
        context,
        output_sample_rate_hz: rate,
    })
}

struct LiveMicrophone<M> {
    stream: Option<M>,
    context: StreamContext,
    resampler: Upsampler,
    low_pass: Option<Biquad>,
    last_input: Instant,
    recoverable_error_since: Option<Instant>,
}

impl<M> LiveMicrophone<M> {
    fn new(opened: OpenedCapture<M>, rate: u32) -> Result<Self, AppError> {
        let input_rate = opened.output_sample_rate_hz;
        if input_rate > rate {
            return Err(AppError::Failed(
                "The microphone rate exceeds the dialog rate".into(),
            ));
        }
        Ok(Self {
            stream: Some(opened.stream),
            context: opened.context,
            resampler: Upsampler::new(input_rate, rate),
            low_pass: (input_rate < rate).then(|| {
                Biquad::low_pass(
                    f64::from(rate),
                    f64::from(input_rate) * 0.45,
                    std::f64::consts::FRAC_1_SQRT_2,
                )
            }),
            last_input: Instant::now(),
            recoverable_error_since: None,
        })
    }

    fn read(&mut self, output: &mut Vec<f32>) -> Result<Option<i128>, String> {
        if let Some(error) = self.context.stream_error.locked().take() {
            return Err(error);
        }
        let (samples, timestamp) = self.context.take_timed_input();
        if samples.is_empty() {
            if self.context.recoverable_error.locked().is_some() {
                let since = *self
                    .recoverable_error_since
                    .get_or_insert_with(Instant::now);
                if since.elapsed() >= STREAM_ERROR_GRACE {
                    if let Some(error) = self.context.recoverable_error.locked().take() {
                        return Err(error);
                    }
                }
            } else {
                self.recoverable_error_since = None;
            }
            if self.last_input.elapsed() >= CALLBACK_TIMEOUT {
                return Err("The dialog microphone stopped delivering samples".into());
            }
        } else {
            self.last_input = Instant::now();
            self.recoverable_error_since = None;
            self.context.recoverable_error.locked().take();
            self.resampler.push(&samples, output);
            if let Some(filter) = self.low_pass.as_mut() {
                for sample in output {
                    *sample = filter.process(*sample);
                }
            }
        }
        Ok(timestamp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 16_000;

    #[test]
    fn dialog_microphone_opens_only_when_enabled_and_releases_on_mute() {
        use std::sync::atomic::AtomicUsize;

        struct Device(Arc<AtomicUsize>);
        impl Drop for Device {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }

        let active_count = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&active_count);
        let stop = Arc::default();
        let muted = Arc::new(AtomicBool::new(true));
        let slot = MicrophoneSwitchSlot::default();
        let opened = open_dialog_microphone(
            move |_stop| {
                count.fetch_add(1, Ordering::SeqCst);
                Ok(OpenedCapture {
                    stream: Device(Arc::clone(&count)),
                    context: StreamContext::new(&Arc::default(), RATE, RATE),
                    output_sample_rate_hz: RATE,
                })
            },
            RATE,
            &stop,
            Arc::clone(&muted),
            &slot,
        )
        .unwrap();
        let request = |is_muted| {
            let (reply, result) = mpsc::sync_channel(1);
            slot.locked()
                .as_ref()
                .unwrap()
                .send(MicrophoneSwitch {
                    is_muted,
                    deadline: Instant::now() + Duration::from_secs(2),
                    reply,
                })
                .unwrap();
            result
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap();
        };
        assert_eq!(active_count.load(Ordering::SeqCst), 0);
        request(false);
        assert!(!muted.load(Ordering::SeqCst));
        assert_eq!(active_count.load(Ordering::SeqCst), 1);
        request(true);
        assert!(muted.load(Ordering::SeqCst));
        assert_eq!(active_count.load(Ordering::SeqCst), 0);
        drop(opened);
    }

    #[test]
    fn a_failed_microphone_is_opened_again_until_it_records() {
        use std::sync::atomic::AtomicUsize;

        let attempts = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&attempts);
        let stop = Arc::default();
        let muted = Arc::new(AtomicBool::new(false));
        let slot = MicrophoneSwitchSlot::default();
        let opened = open_dialog_microphone(
            move |_stop| {
                // unplugged at first, back on the third attempt
                if count.fetch_add(1, Ordering::SeqCst) < 2 {
                    return Err(AppError::ServiceUnavailable("not connected".into()));
                }
                let context = StreamContext::new(&Arc::default(), RATE, RATE);
                context.pending_samples.locked().push(0.25);
                Ok(OpenedCapture {
                    stream: (),
                    context,
                    output_sample_rate_hz: RATE,
                })
            },
            RATE,
            &stop,
            Arc::clone(&muted),
            &slot,
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !opened.context.microphone_restored.load(Ordering::SeqCst) {
            assert!(
                Instant::now() < deadline,
                "the microphone was not tried again"
            );
            thread::sleep(Duration::from_millis(5));
        }
        assert!(!muted.load(Ordering::SeqCst));
        assert!(opened.context.microphone_error.locked().is_none());
        assert_eq!(attempts.load(Ordering::SeqCst), 3);
    }
    #[test]
    fn mute_during_automatic_open_keeps_the_worker_from_restoring_the_microphone() {
        let (entered, opening) = mpsc::sync_channel(1);
        let (release, proceed) = mpsc::sync_channel(1);
        let proceed = std::sync::Mutex::new(proceed);
        let attempts = std::sync::atomic::AtomicUsize::new(0);
        let muted = Arc::new(AtomicBool::new(false));
        let slot = MicrophoneSwitchSlot::default();
        let opened = open_dialog_microphone(
            move |_| {
                if attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    return Err(AppError::ServiceUnavailable("not connected".into()));
                }
                let _ = entered.send(());
                proceed
                    .locked()
                    .recv_timeout(Duration::from_secs(2))
                    .unwrap();
                Ok(OpenedCapture {
                    stream: (),
                    context: StreamContext::new(&Arc::default(), RATE, RATE),
                    output_sample_rate_hz: RATE,
                })
            },
            RATE,
            &Arc::default(),
            Arc::clone(&muted),
            &slot,
        )
        .unwrap();
        opening.recv_timeout(Duration::from_secs(2)).unwrap();
        muted.store(true, Ordering::SeqCst);
        let (reply, result) = mpsc::sync_channel(1);
        slot.locked()
            .as_ref()
            .unwrap()
            .send(MicrophoneSwitch {
                is_muted: true,
                deadline: Instant::now() + Duration::from_secs(2),
                reply,
            })
            .unwrap();
        release.send(()).unwrap();
        result
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap();
        assert!(muted.load(Ordering::SeqCst));
        assert!(!opened.context.microphone_restored.load(Ordering::SeqCst));
    }
}
