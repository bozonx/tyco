#[test]
fn capture_info_preserves_the_frontend_wire_names() {
    let info = super::VoiceCaptureInfo {
        sample_rate_hz: 16_000,
        channels: 2,
        session_id: 7,
        recording_file: None,
    };
    assert_eq!(
        serde_json::to_value(info).unwrap(),
        serde_json::json!({"sampleRate": 16_000, "channels": 2, "sessionId": 7})
    );
}

use super::*;

/// The capture loop of a microphone that nobody switches.
fn run_capture<A: AudioSource, L: AudioLevelSink, S: EventSink>(
    source: &A,
    levels: &L,
    clock: &impl MonotonicClock,
    sink: &S,
    stop_flag: &Arc<AtomicBool>,
    superseded: &AtomicBool,
    setup_tx: &std_mpsc::SyncSender<Result<CaptureFormat, AppError>>,
) -> Result<(), AppError> {
    let switch = SourceSwitchSlot::default();
    let is_mic_muted = AtomicBool::new(false);
    let setup_cancelled = AtomicBool::new(false);
    let control = CaptureControl {
        session_id: 1,
        activation: None,
        stop_flag,
        setup_cancelled: &setup_cancelled,
        superseded,
        switch: &switch,
        is_microphone_muted: &is_mic_muted,
        recording: None,
    };
    run_capture_thread(
        source,
        CaptureSource::Microphone,
        levels,
        clock,
        sink,
        &control,
        setup_tx,
    )
}

#[derive(Default)]
struct RecordingSink {
    chunks: Mutex<Vec<Vec<u8>>>,
    events: Mutex<Vec<String>>,
    closed: bool,
}

impl EventSink for RecordingSink {
    fn send_event<T: Serialize>(&self, event: &T) -> bool {
        self.events
            .lock()
            .unwrap()
            .push(serde_json::to_string(event).unwrap());
        !self.closed
    }

    fn send_bytes(&self, bytes: Vec<u8>) -> bool {
        self.chunks.lock().unwrap().push(bytes);
        !self.closed
    }
}

#[derive(Clone, Default)]
struct Trace(Arc<Mutex<Vec<String>>>);

impl Trace {
    fn push(&self, value: impl Into<String>) {
        self.0.lock().unwrap().push(value.into());
    }
    fn values(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

impl AudioLevelSink for Trace {
    fn publish(&self, payload: VoiceAudioLevelPayload) {
        self.push(format!("level:{}", payload.level));
    }
}

impl EventSink for Trace {
    fn send_event<T: Serialize>(&self, event: &T) -> bool {
        self.push(serde_json::to_string(event).unwrap());
        true
    }
    fn send_bytes(&self, bytes: Vec<u8>) -> bool {
        self.push(format!("bytes:{}", bytes.len()));
        true
    }
}

struct TestStream {
    pending_samples: Arc<Mutex<Vec<f32>>>,
    trace: Trace,
}

impl Drop for TestStream {
    fn drop(&mut self) {
        self.trace.push("drop-stream");
        // Simulate the last callback completing when the stream shuts down.
        self.pending_samples.lock().unwrap().push(7.0 / 32768.0);
    }
}

#[derive(Default)]
struct TestSource {
    trace: Trace,
    fail: bool,
    stop_on_open: bool,
    missed_input_samples: u64,
    stream_error: Option<String>,
}

impl AudioSource for TestSource {
    type Stream = TestStream;
    fn open(
        &self,
        _source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<TestStream>, AppError> {
        self.trace.push("open");
        if self.fail {
            return Err(AppError::Failed("device unavailable".into()));
        }
        stop_flag.store(self.stop_on_open, Ordering::SeqCst);
        let pending_samples = Arc::new(Mutex::new(vec![1.0 / 32768.0; 1600]));
        Ok(OpenedCapture {
            stream: TestStream {
                pending_samples: Arc::clone(&pending_samples),
                trace: self.trace.clone(),
            },
            output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            context: StreamContext {
                pending_timestamp_ns: Arc::default(),
                pending_samples,
                missed_input_samples: Arc::new(AtomicU64::new(self.missed_input_samples)),
                stream_error: Arc::new(Mutex::new(self.stream_error.clone())),
                recoverable_error: Arc::new(Mutex::new(None)),
                microphone_error: Arc::default(),
                current_level: Arc::new(Mutex::new((0.5, 0.75))),
                callback_count: Arc::new(AtomicU64::new(0)),
                stop_flag: Arc::clone(stop_flag),
                device_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                fills_gaps: false,
                allows_idle: false,
                channel_count: 1,
                status: Arc::default(),
                unprocessed_samples: None,
                failure_kind: CaptureFailureKind::Microphone,
                stream_error_kind: Arc::default(),
                microphone_restored: Arc::default(),
            },
        })
    }
}

struct TestRuntime {
    now: std::cell::Cell<Instant>,
    stop: Arc<AtomicBool>,
}

impl MonotonicClock for TestRuntime {
    fn now(&self) -> Instant {
        self.now.get()
    }
    fn sleep(&self, _duration: Duration) {
        self.now.set(self.now.get() + LEVEL_INTERVAL);
        self.stop.store(true, Ordering::SeqCst);
    }
}

#[test]
fn stream_stops_before_final_samples_and_end_and_resets_the_audio_level() {
    let trace = Trace::default();
    let source = TestSource {
        trace: trace.clone(),
        ..TestSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let (tx, rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &trace,
        &runtime,
        &trace,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert_eq!(
        rx.try_recv().unwrap().unwrap(),
        CaptureFormat {
            sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            channels: 1
        }
    );
    assert_eq!(
        trace.values(),
        [
            "open",
            "bytes:3200",
            "level:0.5",
            "drop-stream",
            "level:0",
            "bytes:2",
            r#"{"type":"end"}"#
        ]
    );
}

#[test]
fn final_flush_emits_all_native_overflow_silence() {
    let missed = u64::from(TARGET_SAMPLE_RATE_HZ) * 6;
    let source = TestSource {
        stop_on_open: true,
        missed_input_samples: missed,
        ..TestSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let clock = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let sink = RecordingSink::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &source.trace,
        &clock,
        &sink,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    let chunks = sink.chunks.locked();
    assert_eq!(
        chunks.iter().map(Vec::len).sum::<usize>(),
        (missed as usize + 1_601) * 2
    );
    let events = sink.events.locked();
    assert!(events.last().is_some_and(|event| event.contains("backlog")));
}

#[test]
fn stream_failure_sends_the_final_audio_then_an_error_instead_of_end() {
    let trace = Trace::default();
    let source = TestSource {
        trace: trace.clone(),
        stop_on_open: true,
        stream_error: Some("stream failed".into()),
        ..TestSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &trace,
        &runtime,
        &trace,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert_eq!(
        trace.values(),
        [
            "open",
            "drop-stream",
            "level:0",
            "bytes:3202",
            r#"{"type":"error","message":"stream failed","kind":"microphone"}"#
        ]
    );
}

#[test]
fn a_superseded_capture_sends_its_final_audio_then_superseded() {
    let trace = Trace::default();
    let source = TestSource {
        trace: trace.clone(),
        stop_on_open: true,
        ..TestSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &trace,
        &runtime,
        &trace,
        &stop,
        &AtomicBool::new(true),
        &tx,
    )
    .unwrap();
    assert_eq!(
        trace.values(),
        [
            "open",
            "drop-stream",
            "level:0",
            "bytes:3202",
            r#"{"type":"superseded"}"#
        ]
    );
}

#[test]
fn a_device_that_stops_callbacks_emits_error_and_releases_the_stream() {
    struct StalledRuntime(std::cell::Cell<Instant>);
    impl MonotonicClock for StalledRuntime {
        fn now(&self) -> Instant {
            self.0.get()
        }
        fn sleep(&self, _duration: Duration) {
            self.0.set(self.0.get() + CALLBACK_TIMEOUT);
        }
    }
    let trace = Trace::default();
    let source = TestSource {
        trace: trace.clone(),
        ..TestSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &trace,
        &StalledRuntime(std::cell::Cell::new(Instant::now())),
        &trace,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert!(stop.load(Ordering::SeqCst));
    assert_eq!(
        trace.values(),
        [
            "open",
            "drop-stream",
            "level:0",
            "bytes:3202",
            r#"{"type":"error","message":"Audio input stopped delivering samples","kind":"microphone"}"#
        ]
    );
}

#[test]
fn recurring_callbacks_keep_capture_alive_even_when_samples_are_silent() {
    struct SilentSource(Arc<AtomicU64>);
    impl AudioSource for SilentSource {
        type Stream = TestStream;
        fn open(
            &self,
            source: &CaptureSource,
            stop: &Arc<AtomicBool>,
        ) -> Result<OpenedCapture<TestStream>, AppError> {
            let mut opened = TestSource::default().open(source, stop)?;
            opened.context.callback_count = Arc::clone(&self.0);
            opened.context.pending_samples.locked().fill(0.0);
            Ok(opened)
        }
    }
    struct SilentRuntime {
        now: std::cell::Cell<Instant>,
        callbacks: Arc<AtomicU64>,
        stop: Arc<AtomicBool>,
    }
    impl MonotonicClock for SilentRuntime {
        fn now(&self) -> Instant {
            self.now.get()
        }
        fn sleep(&self, _duration: Duration) {
            self.now.set(self.now.get() + CALLBACK_TIMEOUT);
            if self.callbacks.fetch_add(1, Ordering::Relaxed) == 3 {
                self.stop.store(true, Ordering::SeqCst);
            }
        }
    }
    let callbacks = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = SilentRuntime {
        now: std::cell::Cell::new(Instant::now()),
        callbacks: Arc::clone(&callbacks),
        stop: Arc::clone(&stop),
    };
    let sink = RecordingSink::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &SilentSource(callbacks),
        &Trace::default(),
        &runtime,
        &sink,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert_eq!(*sink.events.locked(), [r#"{"type":"end"}"#]);
    assert!(sink.chunks.locked()[0].iter().all(|byte| *byte == 0));
}

#[test]
fn a_closed_listener_stops_capture_without_sending_end() {
    let trace = Trace::default();
    let source = TestSource {
        trace: trace.clone(),
        ..TestSource::default()
    };
    let sink = RecordingSink {
        closed: true,
        ..RecordingSink::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &source,
        &trace,
        &runtime,
        &sink,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert!(stop.load(Ordering::SeqCst));
    assert!(sink.events.lock().unwrap().is_empty());
    assert_eq!(trace.values(), ["open", "drop-stream", "level:0"]);
}

#[test]
fn device_setup_errors_are_returned_without_a_tauri_runtime() {
    let source = TestSource {
        fail: true,
        ..TestSource::default()
    };
    let error = create_capture_session(
        Arc::new(source),
        CaptureSource::Microphone,
        Trace::default(),
        Trace::default(),
        CaptureSessionOptions {
            activation: None,
            id: 1,
            setup_timeout: Duration::from_secs(1),
            is_microphone_muted: Arc::new(AtomicBool::new(false)),
            recording: None,
        },
    )
    .err()
    .unwrap();
    assert_eq!(error.to_string(), "device unavailable");
}

#[test]
fn setup_timeout_signals_stop_without_joining_a_blocked_device() {
    struct BlockedSource {
        release: Mutex<std_mpsc::Receiver<()>>,
        done: std_mpsc::Sender<bool>,
    }
    impl AudioSource for BlockedSource {
        type Stream = ();
        fn open(
            &self,
            _source: &CaptureSource,
            stop: &Arc<AtomicBool>,
        ) -> Result<OpenedCapture<()>, AppError> {
            self.release.lock().unwrap().recv().unwrap();
            self.done.send(stop.load(Ordering::SeqCst)).unwrap();
            Err(AppError::Failed("device released".into()))
        }
    }
    let (release_tx, release_rx) = std_mpsc::channel();
    let (done_tx, done_rx) = std_mpsc::channel();
    let source = BlockedSource {
        release: Mutex::new(release_rx),
        done: done_tx,
    };
    let error = create_capture_session(
        Arc::new(source),
        CaptureSource::Microphone,
        Trace::default(),
        Trace::default(),
        CaptureSessionOptions {
            activation: None,
            id: 1,
            setup_timeout: Duration::ZERO,
            is_microphone_muted: Arc::new(AtomicBool::new(false)),
            recording: None,
        },
    )
    .err()
    .unwrap();
    assert!(error.to_string().contains("did not start in time"));
    release_tx.send(()).unwrap();
    assert!(done_rx.recv_timeout(Duration::from_secs(1)).unwrap());
}

#[tokio::test]
async fn new_capture_replaces_the_old_one_and_a_stale_stop_leaves_it_running() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    let first = start_capture_with(
        TestSource {
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Microphone,
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    let second = start_capture_with(
        TestSource {
            stop_on_open: true,
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Microphone,
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    assert_ne!(first.session_id, second.session_id);
    stop_capture(&state, Some(first.session_id)).await.unwrap();
    let session = state
        .take(Some(second.session_id))
        .expect("new capture was stopped");
    assert!(state.install(session).is_ok());
    stop_capture(&state, Some(second.session_id)).await.unwrap();
    assert!(state.take(None).is_none());
    let values = trace.values();
    let second_open = values
        .iter()
        .enumerate()
        .filter(|(_, value)| *value == "open")
        .nth(1)
        .unwrap()
        .0;
    let first_end = values
        .iter()
        .position(|value| value == r#"{"type":"superseded"}"# || value == r#"{"type":"end"}"#)
        .unwrap();
    assert!(second_open < first_end);
}

/// A device that opens only once at a time, like a bare ALSA device.
struct ExclusiveSource {
    open_count: Arc<std::sync::atomic::AtomicUsize>,
    trace: Trace,
}

struct ExclusiveStream {
    _stream: TestStream,
    open_count: Arc<std::sync::atomic::AtomicUsize>,
}

impl Drop for ExclusiveStream {
    fn drop(&mut self) {
        self.open_count.fetch_sub(1, Ordering::SeqCst);
    }
}

impl AudioSource for ExclusiveSource {
    type Stream = ExclusiveStream;
    fn open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<ExclusiveStream>, AppError> {
        if self.open_count.load(Ordering::SeqCst) > 0 {
            self.trace.push("busy");
            return Err(AppError::Busy("Device or resource busy".into()));
        }
        let opened = TestSource {
            trace: self.trace.clone(),
            ..TestSource::default()
        }
        .open(source, stop_flag)?;
        self.open_count.fetch_add(1, Ordering::SeqCst);
        Ok(OpenedCapture {
            stream: ExclusiveStream {
                _stream: opened.stream,
                open_count: Arc::clone(&self.open_count),
            },
            context: opened.context,
            output_sample_rate_hz: opened.output_sample_rate_hz,
        })
    }
}

#[tokio::test]
async fn a_device_busy_with_the_current_capture_opens_once_it_is_released() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    let open_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let start = || {
        start_capture_with(
            ExclusiveSource {
                open_count: Arc::clone(&open_count),
                trace: trace.clone(),
            },
            CaptureSource::Microphone,
            trace.clone(),
            &state,
            None,
            Arc::new(AtomicBool::new(false)),
            trace.clone(),
        )
    };
    let first = start().await.unwrap();
    let second = start().await.unwrap();
    assert_ne!(first.session_id, second.session_id);
    let values = trace.values();
    // the first attempt met the busy device, the second opened it
    assert_eq!(values.iter().filter(|value| *value == "busy").count(), 1);
    assert!(values.iter().any(|value| value.contains("superseded")));
    assert_eq!(open_count.load(Ordering::SeqCst), 1);
    stop_capture(&state, Some(second.session_id)).await.unwrap();
    assert_eq!(open_count.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_replacement_that_cannot_open_leaves_the_current_capture_running() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    let start = |source| {
        start_capture_with(
            source,
            CaptureSource::Microphone,
            trace.clone(),
            &state,
            None,
            Arc::new(AtomicBool::new(false)),
            trace.clone(),
        )
    };
    let first = start(TestSource::default()).await.unwrap();
    assert!(start(TestSource {
        fail: true,
        ..TestSource::default()
    })
    .await
    .is_err());
    assert!(state.has_session());
    stop_capture(&state, Some(first.session_id)).await.unwrap();
}

#[test]
fn a_microphone_of_digital_silence_is_reported_once() {
    let mut watch = DigitalSilenceWatch::new(1_000);
    assert!(!watch.feed(std::iter::repeat_n(0.0, 2_000)));
    assert!(watch.feed(std::iter::repeat_n(0.0, 1_000)));
    assert!(!watch.feed(std::iter::repeat_n(0.0, 5_000)));
    // unmuted again: watched anew
    watch.reset();
    assert!(watch.feed(std::iter::repeat_n(0.0, 3_000)));
}

#[test]
fn a_microphone_that_hears_its_noise_is_never_reported() {
    let mut watch = DigitalSilenceWatch::new(1_000);
    assert!(!watch.feed([0.0, 0.0, 0.000_1].into_iter()));
    assert!(!watch.feed(std::iter::repeat_n(0.0, 10_000)));
}

#[test]
fn flushes_only_full_chunks_until_forced() {
    let sink = RecordingSink::default();
    let context = pending_context(vec![1_i16, 2, 3]);
    let pending_samples = &context.pending_samples;

    assert!(flush_pending(&context, &sink, 4, None, None, false, 1).is_some());
    assert!(sink.chunks.lock().unwrap().is_empty());

    assert!(flush_pending(&context, &sink, 1, None, None, false, 1).is_some());
    assert_eq!(sink.chunks.lock().unwrap().len(), 1);
    assert!(pending_samples.lock().unwrap().is_empty());

    // nothing left: no empty frame goes out
    assert!(flush_pending(&context, &sink, 1, None, None, false, 1).is_some());
    assert_eq!(sink.chunks.lock().unwrap().len(), 1);
}

#[test]
fn reports_a_gone_listener() {
    let sink = RecordingSink {
        closed: true,
        ..RecordingSink::default()
    };
    assert!(flush_pending(
        &pending_context(vec![1_i16]),
        &sink,
        1,
        None,
        None,
        false,
        1
    )
    .is_none());
}

fn pending_context(samples: Vec<i16>) -> StreamContext {
    let context = StreamContext::new(
        &Arc::default(),
        TARGET_SAMPLE_RATE_HZ,
        TARGET_SAMPLE_RATE_HZ,
    );
    *context.pending_samples.locked() = samples
        .into_iter()
        .map(|s| f32::from(s) / 32768.0)
        .collect();
    context
}

#[test]
fn serializes_control_events() {
    assert_eq!(
        serde_json::to_string(&CaptureEvent::End).unwrap(),
        r#"{"type":"end"}"#
    );
    assert_eq!(
        serde_json::to_string(&CaptureEvent::Superseded).unwrap(),
        r#"{"type":"superseded"}"#
    );
    assert_eq!(
        serde_json::to_string(&CaptureEvent::Error {
            message: "boom".into(),
            kind: CaptureFailureKind::Playback,
        })
        .unwrap(),
        r#"{"type":"error","message":"boom","kind":"playback"}"#
    );
    assert_eq!(
        serde_json::to_string(&CaptureEvent::InputSilent).unwrap(),
        r#"{"type":"inputSilent"}"#
    );
}

#[tokio::test]
async fn a_running_capture_is_told_when_a_new_one_takes_the_microphone() {
    let state = VoiceSessionState::default();
    let first_sink = Trace::default();
    start_capture_with(
        TestSource::default(),
        CaptureSource::Microphone,
        Trace::default(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        first_sink.clone(),
    )
    .await
    .unwrap();
    let second = start_capture_with(
        TestSource {
            stop_on_open: true,
            ..TestSource::default()
        },
        CaptureSource::Microphone,
        Trace::default(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        Trace::default(),
    )
    .await
    .unwrap();
    assert_eq!(
        first_sink.values().last().map(String::as_str),
        Some(r#"{"type":"superseded"}"#)
    );
    stop_capture(&state, Some(second.session_id)).await.unwrap();
}

/// A source whose stream has just reported a recoverable error
struct RecoverableErrorSource {
    callbacks: Arc<AtomicU64>,
    trace: Trace,
}

impl AudioSource for RecoverableErrorSource {
    type Stream = TestStream;
    fn open(
        &self,
        source: &CaptureSource,
        stop: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<TestStream>, AppError> {
        let mut opened = TestSource {
            trace: self.trace.clone(),
            ..TestSource::default()
        }
        .open(source, stop)?;
        opened.context.callback_count = Arc::clone(&self.callbacks);
        *opened.context.recoverable_error.locked() = Some("Audio input stream failed: read".into());
        Ok(opened)
    }
}

#[test]
fn a_stream_error_followed_by_samples_does_not_end_the_capture() {
    struct RecoveringRuntime {
        now: std::cell::Cell<Instant>,
        callbacks: Arc<AtomicU64>,
        stop: Arc<AtomicBool>,
    }
    impl MonotonicClock for RecoveringRuntime {
        fn now(&self) -> Instant {
            self.now.get()
        }
        fn sleep(&self, _duration: Duration) {
            self.now.set(self.now.get() + STREAM_ERROR_GRACE);
            if self.callbacks.fetch_add(1, Ordering::Relaxed) == 3 {
                self.stop.store(true, Ordering::SeqCst);
            }
        }
    }
    let callbacks = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let runtime = RecoveringRuntime {
        now: std::cell::Cell::new(Instant::now()),
        callbacks: Arc::clone(&callbacks),
        stop: Arc::clone(&stop),
    };
    let sink = RecordingSink::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &RecoverableErrorSource {
            callbacks,
            trace: Trace::default(),
        },
        &Trace::default(),
        &runtime,
        &sink,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert_eq!(*sink.events.locked(), [r#"{"type":"end"}"#]);
}

#[test]
fn a_stream_error_without_samples_after_it_ends_the_capture_with_that_error() {
    struct StalledRuntime(std::cell::Cell<Instant>);
    impl MonotonicClock for StalledRuntime {
        fn now(&self) -> Instant {
            self.0.get()
        }
        fn sleep(&self, _duration: Duration) {
            // far less than `CALLBACK_TIMEOUT`: the error cuts the wait short
            self.0.set(self.0.get() + STREAM_ERROR_GRACE);
        }
    }
    let sink = RecordingSink::default();
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture(
        &RecoverableErrorSource {
            callbacks: Arc::new(AtomicU64::new(0)),
            trace: Trace::default(),
        },
        &Trace::default(),
        &StalledRuntime(std::cell::Cell::new(Instant::now())),
        &sink,
        &stop,
        &AtomicBool::new(false),
        &tx,
    )
    .unwrap();
    assert!(stop.load(Ordering::SeqCst));
    assert_eq!(
        *sink.events.locked(),
        [r#"{"type":"error","message":"Audio input stream failed: read","kind":"microphone"}"#]
    );
}

#[test]
fn only_a_lost_device_is_a_fatal_stream_error() {
    assert!(is_fatal_stream_error(
        &cpal::StreamError::DeviceNotAvailable
    ));
    assert!(!is_fatal_stream_error(
        &cpal::StreamError::BackendSpecific {
            err: cpal::BackendSpecificError {
                description: "read failed".into(),
            },
        }
    ));
}

/// A playback source that records which source it opened and delivers
/// nothing, as a sink monitor does while nothing plays.
#[derive(Default)]
struct PlaybackSource {
    trace: Trace,
    /// Marks the source of the first open as lost, as when its app quits.
    lose_first: bool,
    overlap_samples: bool,
}

impl AudioSource for PlaybackSource {
    type Stream = ();
    fn open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<()>, AppError> {
        let opens = self.trace.values().len();
        self.trace
            .push(format!("open:{}", serde_json::to_string(source).unwrap()));
        let mut context =
            StreamContext::new(stop_flag, TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
        context.fills_gaps = true;
        context.status.locked().is_waiting = matches!(source, CaptureSource::Application { .. });
        context.status.locked().is_lost = self.lose_first && opens == 0;
        if self.overlap_samples {
            context
                .pending_samples
                .locked()
                .extend(std::iter::repeat_n((opens as f32 + 1.0) / 32768.0, 100));
        }
        Ok(OpenedCapture {
            stream: (),
            context,
            output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
        })
    }
}

/// A clock that moves on by the poll interval and stops after `polls`.
struct PollClock {
    now: std::cell::Cell<Instant>,
    polls: std::cell::Cell<u32>,
    stop: Arc<AtomicBool>,
    on_poll: Box<dyn Fn(u32)>,
}

impl MonotonicClock for PollClock {
    fn now(&self) -> Instant {
        self.now.get()
    }
    fn sleep(&self, duration: Duration) {
        self.now.set(self.now.get() + duration);
        let left = self.polls.get().saturating_sub(1);
        self.polls.set(left);
        (self.on_poll)(left);
        if left == 0 {
            self.stop.store(true, Ordering::SeqCst);
        }
    }
}

fn poll_clock(polls: u32, stop: &Arc<AtomicBool>, on_poll: impl Fn(u32) + 'static) -> PollClock {
    PollClock {
        now: std::cell::Cell::new(Instant::now()),
        polls: std::cell::Cell::new(polls),
        stop: Arc::clone(stop),
        on_poll: Box::new(on_poll),
    }
}

fn sent_samples(sink: &RecordingSink) -> usize {
    sink.chunks
        .lock()
        .unwrap()
        .iter()
        .map(|chunk| chunk.len() / 2)
        .sum()
}

#[test]
fn silence_keeps_a_silent_playback_source_in_step_with_real_time() {
    let source = PlaybackSource::default();
    let stop = Arc::new(AtomicBool::new(false));
    let sink = RecordingSink::default();
    // a second of polls without a single callback
    let clock = poll_clock(50, &stop, |_| {});
    let switch = SourceSwitchSlot::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture_thread(
        &source,
        CaptureSource::SystemMix,
        &Trace::default(),
        &clock,
        &sink,
        &CaptureControl {
            session_id: 1,
            activation: None,
            stop_flag: &stop,
            setup_cancelled: &AtomicBool::new(false),
            superseded: &AtomicBool::new(false),
            switch: &switch,
            is_microphone_muted: &AtomicBool::new(false),
            recording: None,
        },
        &tx,
    )
    .unwrap();
    // no error for the missing callbacks, and most of the second as silence
    let events = sink.events.lock().unwrap().clone();
    assert_eq!(
        events,
        [
            r#"{"type":"sourceStatus","isWaiting":false}"#,
            r#"{"type":"end"}"#
        ]
    );
    let samples = sent_samples(&sink);
    assert!((12_000..=16_000).contains(&samples), "{samples}");
}

#[test]
fn a_switch_of_the_source_keeps_one_stream_and_reports_the_wait() {
    let trace = Trace::default();
    let source = PlaybackSource {
        trace: trace.clone(),
        ..PlaybackSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let sink = RecordingSink::default();
    let switch = SourceSwitchSlot::default();
    let (reply, replied) = std_mpsc::sync_channel(1);
    let request_slot = Arc::clone(&switch);
    let request = std::cell::RefCell::new(Some(SourceSwitch {
        deadline: Instant::now() + Duration::from_secs(10),
        source: CaptureSource::Application {
            app_id: "telegram-desktop".into(),
        },
        reply,
    }));
    let clock = poll_clock(10, &stop, move |left| {
        if left == 5 {
            *request_slot.locked() = request.borrow_mut().take();
        }
    });
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture_thread(
        &source,
        CaptureSource::SystemMix,
        &Trace::default(),
        &clock,
        &sink,
        &CaptureControl {
            session_id: 1,
            activation: None,
            stop_flag: &stop,
            setup_cancelled: &AtomicBool::new(false),
            superseded: &AtomicBool::new(false),
            switch: &switch,
            is_microphone_muted: &AtomicBool::new(false),
            recording: None,
        },
        &tx,
    )
    .unwrap();
    assert!(replied.try_recv().unwrap().is_ok());
    assert_eq!(
        trace.values(),
        [
            r#"open:{"kind":"systemMix"}"#,
            r#"open:{"kind":"application","appId":"telegram-desktop"}"#,
        ]
    );
    let events = sink.events.lock().unwrap().clone();
    assert_eq!(
        events,
        [
            r#"{"type":"sourceStatus","isWaiting":false}"#,
            r#"{"type":"sourceStatus","isWaiting":true}"#,
            r#"{"type":"end"}"#
        ]
    );
}

#[test]
fn a_lost_application_waits_without_expanding_the_recorded_source() {
    let trace = Trace::default();
    let source = PlaybackSource {
        trace: trace.clone(),
        lose_first: true,
        ..PlaybackSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let sink = RecordingSink::default();
    let clock = poll_clock(3, &stop, |_| {});
    let switch = SourceSwitchSlot::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture_thread(
        &source,
        CaptureSource::Application {
            app_id: "telegram-desktop".into(),
        },
        &Trace::default(),
        &clock,
        &sink,
        &CaptureControl {
            session_id: 1,
            activation: None,
            stop_flag: &stop,
            setup_cancelled: &AtomicBool::new(false),
            superseded: &AtomicBool::new(false),
            switch: &switch,
            is_microphone_muted: &AtomicBool::new(false),
            recording: None,
        },
        &tx,
    )
    .unwrap();
    assert_eq!(trace.values().len(), 1);
    let events = sink.events.lock().unwrap().clone();
    assert_eq!(
        events,
        [
            r#"{"type":"sourceLost","source":{"kind":"application","appId":"telegram-desktop"}}"#,
            r#"{"type":"sourceStatus","isWaiting":true}"#,
            r#"{"type":"end"}"#
        ]
    );
}

#[tokio::test]
async fn only_playback_sources_are_switched_to() {
    let state = VoiceSessionState::default();
    let error = switch_capture_source(&state, 1, CaptureSource::Microphone)
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::InvalidInput(_)));
    let error = switch_capture_source(&state, 1, CaptureSource::SystemMix)
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::Stale(_)));
}

#[test]
fn a_source_switch_discards_audio_recorded_twice_during_setup() {
    let source = PlaybackSource {
        overlap_samples: true,
        ..PlaybackSource::default()
    };
    let stop = Arc::new(AtomicBool::new(false));
    let sink = RecordingSink::default();
    let switch = SourceSwitchSlot::default();
    let slot = Arc::clone(&switch);
    let (reply, _replied) = std_mpsc::sync_channel(1);
    *slot.locked() = Some(SourceSwitch {
        deadline: Instant::now() + Duration::from_secs(10),
        source: CaptureSource::Application {
            app_id: "app".into(),
        },
        reply,
    });
    let clock = poll_clock(3, &stop, |_| {});
    let (tx, _rx) = std_mpsc::sync_channel(1);
    run_capture_thread(
        &source,
        CaptureSource::SystemMix,
        &Trace::default(),
        &clock,
        &sink,
        &CaptureControl {
            session_id: 1,
            activation: None,
            stop_flag: &stop,
            setup_cancelled: &AtomicBool::new(false),
            superseded: &AtomicBool::new(false),
            switch: &switch,
            is_microphone_muted: &AtomicBool::new(false),
            recording: None,
        },
        &tx,
    )
    .unwrap();
    let samples: Vec<i16> = sink
        .chunks
        .locked()
        .iter()
        .flat_map(|chunk| {
            chunk
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        })
        .collect();
    assert_eq!(samples, vec![1; 100]);
}

#[tokio::test]
async fn a_running_dialog_is_not_taken_over_by_dictation() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    let dialog = start_capture_with(
        TestSource {
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Dialog {
            is_microphone_enabled: true,
        },
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    let error = start_capture_with(
        TestSource::default(),
        CaptureSource::Microphone,
        Trace::default(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        Trace::default(),
    )
    .await
    .err()
    .unwrap();
    assert!(matches!(error, AppError::CaptureBusy(_)), "{error}");
    assert!(state.is_dialog_running());
    // the refused start opened nothing and ended nothing
    assert_eq!(
        trace
            .values()
            .iter()
            .filter(|value| *value == "open")
            .count(),
        1
    );
    stop_capture(&state, Some(dialog.session_id)).await.unwrap();
    assert!(!state.is_dialog_running());
}

#[tokio::test]
async fn a_dialog_takes_the_sound_over_from_dictation() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    start_capture_with(
        TestSource {
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Microphone,
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    let dialog = start_capture_with(
        TestSource {
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Dialog {
            is_microphone_enabled: false,
        },
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    assert!(state.is_dialog_running());
    assert!(trace
        .values()
        .iter()
        .any(|value| value.contains("superseded")));
    stop_capture(&state, Some(dialog.session_id)).await.unwrap();
}

#[test]
fn a_stereo_capture_reports_its_channels_and_their_levels() {
    struct StereoSource;
    impl AudioSource for StereoSource {
        type Stream = ();
        fn open(
            &self,
            _source: &CaptureSource,
            stop_flag: &Arc<AtomicBool>,
        ) -> Result<OpenedCapture<()>, AppError> {
            let mut context =
                StreamContext::new(stop_flag, TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
            context.channel_count = 2;
            // the microphone loud, the computer silent
            context
                .pending_samples
                .locked()
                .extend([16_000.0 / 32768.0, 0.0].repeat(1_600));
            Ok(OpenedCapture {
                stream: (),
                context,
                output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            })
        }
    }
    #[derive(Default)]
    struct Levels(Mutex<Vec<VoiceAudioLevelPayload>>);
    impl AudioLevelSink for Levels {
        fn publish(&self, payload: VoiceAudioLevelPayload) {
            self.0.lock().unwrap().push(payload);
        }
    }
    let stop = Arc::new(AtomicBool::new(false));
    let clock = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let sink = RecordingSink::default();
    let levels = Levels::default();
    let (tx, rx) = std_mpsc::sync_channel(1);
    let switch = SourceSwitchSlot::default();
    let control = CaptureControl {
        session_id: 1,
        activation: None,
        stop_flag: &stop,
        setup_cancelled: &AtomicBool::new(false),
        superseded: &AtomicBool::new(false),
        switch: &switch,
        is_microphone_muted: &AtomicBool::new(false),
        recording: None,
    };
    run_capture_thread(
        &StereoSource,
        CaptureSource::Dialog {
            is_microphone_enabled: true,
        },
        &levels,
        &clock,
        &sink,
        &control,
        &tx,
    )
    .unwrap();
    assert_eq!(rx.try_recv().unwrap().unwrap().channels, 2);
    let published = levels.0.lock().unwrap();
    let channels = published[0].channels.clone().unwrap();
    assert!(channels[0] > 0.3 && channels[1] == 0.0, "{channels:?}");
    // whole frames only
    let bytes: usize = sink.chunks.lock().unwrap().iter().map(Vec::len).sum();
    assert_eq!(bytes, 2 * 2 * 1_600);
}

/// Records a dialog whose capture sends 100 ms of stereo and holds 50 ms
/// unprocessed; the samples per channel in the file, and the bytes sent.
fn record_dialog(is_processed: bool) -> (u64, usize) {
    struct GatedSource;
    impl AudioSource for GatedSource {
        type Stream = ();
        fn open(
            &self,
            _source: &CaptureSource,
            stop_flag: &Arc<AtomicBool>,
        ) -> Result<OpenedCapture<()>, AppError> {
            let mut context =
                StreamContext::new(stop_flag, TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
            context.channel_count = 2;
            context
                .pending_samples
                .locked()
                .extend([1_000.0 / 32768.0, 2_000.0 / 32768.0].repeat(1_600));
            context.unprocessed_samples = Some(Arc::new(Mutex::new(
                [3_000.0 / 32768.0, 4_000.0 / 32768.0].repeat(800),
            )));
            Ok(OpenedCapture {
                stream: (),
                context,
                output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            })
        }
    }
    let folder = crate::services::test_support::TestDir::new("dialog-recording");
    let name = if is_processed {
        "2026-11-21 10-00-00 a1b2c3.opus"
    } else {
        "2026-11-21 10-00-00 a1b2c4.opus"
    }
    .to_owned();
    let dialog_id = String::from("2026-11-21_10-00-00_a1b2c3");
    let recording = crate::services::storage::recordings::NewRecording {
        active_path: folder.join("active").join(&dialog_id).join(&name),
        shared_path: folder.join("shared").join(&dialog_id).join(&name),
        dialog_id,
        name,
    };
    let path = recording.shared_path.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let clock = TestRuntime {
        now: std::cell::Cell::new(Instant::now()),
        stop: Arc::clone(&stop),
    };
    let sink = RecordingSink::default();
    let (tx, _rx) = std_mpsc::sync_channel(1);
    let switch = SourceSwitchSlot::default();
    let is_mic_muted = AtomicBool::new(false);
    let setup_cancelled = AtomicBool::new(false);
    let control = CaptureControl {
        session_id: 1,
        activation: None,
        stop_flag: &stop,
        setup_cancelled: &setup_cancelled,
        superseded: &AtomicBool::new(false),
        switch: &switch,
        is_microphone_muted: &is_mic_muted,
        recording: Some(RecordingRequest {
            target: recording,
            is_mixed_down: false,
            is_processed,
        }),
    };
    run_capture_thread(
        &GatedSource,
        CaptureSource::Dialog {
            is_microphone_enabled: true,
        },
        &Trace::default(),
        &clock,
        &sink,
        &control,
        &tx,
    )
    .unwrap();
    let bytes = std::fs::read(&path).unwrap();
    // the granule of the last page: the pre-skip and the 100 ms sent, at 48 kHz
    let last = bytes
        .windows(4)
        .rposition(|window| window == b"OggS")
        .unwrap();
    let granule = u64::from_le_bytes(bytes[last + 6..last + 14].try_into().unwrap());
    let pre_skip = u64::from(u16::from_le_bytes(bytes[38..40].try_into().unwrap()));
    assert_eq!(bytes[37], 2, "two channels");
    let delivered: usize = sink.chunks.lock().unwrap().iter().map(Vec::len).sum();
    ((granule - pre_skip) / 3, delivered)
}

#[test]
fn a_recorded_dialog_keeps_what_the_speech_provider_was_sent() {
    // 100 ms at 16 kHz, whatever is held aside
    assert_eq!(record_dialog(true), (1_600, 2 * 2 * 1_600));
}

#[test]
fn an_unprocessed_recording_takes_the_samples_held_aside() {
    // the provider still gets the processed samples
    assert_eq!(record_dialog(false), (800, 2 * 2 * 1_600));
}

#[tokio::test]
async fn microphone_muting_updates_session_state() {
    let state = VoiceSessionState::default();
    let trace = Trace::default();
    let dialog = start_capture_with(
        TestSource {
            trace: trace.clone(),
            ..TestSource::default()
        },
        CaptureSource::Dialog {
            is_microphone_enabled: true,
        },
        trace.clone(),
        &state,
        None,
        Arc::new(AtomicBool::new(false)),
        trace.clone(),
    )
    .await
    .unwrap();
    assert!(set_microphone_muted(&state, Some(dialog.session_id), true)
        .await
        .is_ok());
    assert!(set_microphone_muted(&state, Some(dialog.session_id), false)
        .await
        .is_ok());
    stop_capture(&state, Some(dialog.session_id)).await.unwrap();
}

#[test]
fn switching_keeps_the_timestamped_suffix_after_the_outgoing_tail() {
    let mut tail = vec![1.0, 2.0, 3.0, 4.0];
    splice_capture_tail(&mut tail, &[8.0, 9.0, 5.0, 6.0], 1_000_000, 1_000, 2);
    assert_eq!(tail, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);

    let mut tail = vec![1.0];
    splice_capture_tail(&mut tail, &[2.0], 3_000_000, 1_000, 1);
    assert_eq!(tail, [1.0, 0.0, 0.0, 2.0]);
}
