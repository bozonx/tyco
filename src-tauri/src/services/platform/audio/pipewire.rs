//! The sound the computer plays, through PipeWire: the monitors of the
//! hardware sinks for the whole sound, the output streams of one application for it
//! alone. CPAL reaches neither. Plain PulseAudio is not supported, see
//! `dev_docs/cross-platform.md`.
//!
//! Each capture and each watch of the applications runs a PipeWire main loop
//! on a thread of its own; dropping its handle quits the loop.
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use pipewire as pw;
use pw::properties::properties;
use pw::spa;
use pw::spa::utils::dict::DictRef;
use pw::types::ObjectType;

use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::voice::mixer::StreamMixer;
use crate::services::voice::{
    join_within, AudioApp, AudioAppId, AudioInputDevice, CaptureFailureKind, CaptureSource,
    FrameConverter, OpenedCapture, SourceStatus, StreamContext, TARGET_SAMPLE_RATE_HZ,
};

const SETUP_TIMEOUT: Duration = Duration::from_secs(5);
/// How far one stream of an application may run ahead of a stalled one.
const MIX_MAX_LAG_MS: u64 = 200;
/// The rate of the peak streams that meter the applications.
const PEAK_RATE_HZ: u32 = 25;
const APPS_EMIT_INTERVAL: Duration = Duration::from_millis(250);
const OUTPUT_STREAM_CLASS: &str = "Stream/Output/Audio";
const SINK_CLASS: &str = "Audio/Sink";
const MAX_CAPTURE_ATTEMPTS: u8 = 6;

/// Probe the server, caching the result briefly so back-to-back checks during
/// capture startup do not spawn multiple PipeWire threads and connections.
pub(super) fn is_available() -> bool {
    static CACHE: OnceLock<Mutex<Option<(Instant, bool)>>> = OnceLock::new();
    /// One probe at a time: callers that come meanwhile take its answer.
    static PROBE: Mutex<()> = Mutex::new(());
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    let cached = || {
        let (checked_at, available) = (*cache.locked())?;
        let ttl = if available {
            Duration::from_secs(5)
        } else {
            Duration::from_secs(2)
        };
        (checked_at.elapsed() < ttl).then_some(available)
    };
    if let Some(available) = cached() {
        return available;
    }
    let _probe = PROBE.locked();
    if let Some(available) = cached() {
        return available;
    }
    let available = probe_available();
    *cache.locked() = Some((Instant::now(), available));
    available
}

/// How long a probe may take, connecting included: a server that hangs is
/// one that is not available.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

fn probe_available() -> bool {
    let (reply, answer) = mpsc::sync_channel(1);
    let spawned = thread::Builder::new()
        .name("tyco-pw-probe".into())
        .spawn(move || {
            let _ = reply.send(probe_server());
        });
    if spawned.is_err() {
        return false;
    }
    // a probe stuck connecting is left to end on its own
    answer.recv_timeout(PROBE_TIMEOUT).unwrap_or(false)
}

fn probe_server() -> bool {
    pw::init();
    let Ok(main_loop) = pw::main_loop::MainLoopRc::new(None) else {
        return false;
    };
    let Ok(context) = pw::context::ContextRc::new(&main_loop, None) else {
        return false;
    };
    let Ok(core) = context.connect_rc(None) else {
        return false;
    };
    let available = Rc::new(std::cell::Cell::new(false));
    let done_available = Rc::clone(&available);
    let done_loop = main_loop.downgrade();
    let error_loop = main_loop.downgrade();
    let _listener = core
        .add_listener_local()
        .done(move |_, _| {
            done_available.set(true);
            if let Some(main_loop) = done_loop.upgrade() {
                main_loop.quit();
            }
        })
        .error(move |_, _, _, _| {
            if let Some(main_loop) = error_loop.upgrade() {
                main_loop.quit();
            }
        })
        .register();
    let timeout_loop = main_loop.downgrade();
    let timer = main_loop.loop_().add_timer(move |_| {
        if let Some(main_loop) = timeout_loop.upgrade() {
            main_loop.quit();
        }
    });
    if timer
        .update_timer(Some(Duration::from_secs(1)), None)
        .into_result()
        .is_err()
        || core.sync(0).is_err()
    {
        return false;
    }
    main_loop.run();
    available.get()
}

/// The identity of the application a node or client belongs to, see
/// `AudioAppId`: a Flatpak app id, else the binary, else the name.
pub(super) fn app_id_of(get: impl Fn(&str) -> Option<String>) -> Option<AudioAppId> {
    [
        "pipewire.access.portal.app_id",
        "application.process.binary",
        "application.name",
    ]
    .into_iter()
    .find_map(|key| {
        get(key)
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    })
}

fn app_id_in(props: &DictRef) -> Option<AudioAppId> {
    app_id_of(|key| props.get(key).map(str::to_owned))
}

/// Whether the object belongs to this process: Tyco does not list or record
/// itself.
fn is_own(props: &DictRef) -> bool {
    let own = std::process::id().to_string();
    [*pw::keys::APP_PROCESS_ID, *pw::keys::SEC_PID]
        .into_iter()
        .any(|key| props.get(key) == Some(own.as_str()))
}

/// The handle of a PipeWire loop thread; dropping it quits the loop.
pub(super) struct LoopThread {
    quit: Option<pw::channel::Sender<()>>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for LoopThread {
    fn drop(&mut self) {
        if let Some(quit) = self.quit.take() {
            let _ = quit.send(());
        }
        if let Some(thread) = self.thread.take() {
            join_within(thread, Duration::from_secs(1), "PipeWire audio");
        }
    }
}

/// Runs `body` on a thread with a PipeWire loop until the handle is dropped.
/// `body` sets the loop up, calls `ready` and runs the loop; an error before
/// `ready` is the error of the setup.
fn spawn_loop<F>(name: &str, stop: Option<&AtomicBool>, body: F) -> Result<LoopThread, AppError>
where
    F: FnOnce(&pw::main_loop::MainLoopRc, &pw::core::CoreRc, &dyn Fn()) -> Result<(), AppError>
        + Send
        + 'static,
{
    let (quit, quit_rx) = pw::channel::channel::<()>();
    let (setup_tx, setup_rx) = mpsc::sync_channel::<Result<(), AppError>>(1);
    let thread = thread::Builder::new()
        .name(name.to_owned())
        .spawn(move || {
            let failed = |error: AppError| {
                let _ = setup_tx.send(Err(error));
            };
            pw::init();
            let main_loop = match pw::main_loop::MainLoopRc::new(None) {
                Ok(main_loop) => main_loop,
                Err(error) => return failed(pipewire_error(error)),
            };
            let context = match pw::context::ContextRc::new(&main_loop, None) {
                Ok(context) => context,
                Err(error) => return failed(pipewire_error(error)),
            };
            let core = match context.connect_rc(None) {
                Ok(core) => core,
                Err(error) => return failed(pipewire_error(error)),
            };
            let weak_loop = main_loop.downgrade();
            let _quit = quit_rx.attach(main_loop.loop_(), move |()| {
                if let Some(main_loop) = weak_loop.upgrade() {
                    main_loop.quit();
                }
            });
            let ready = || {
                let _ = setup_tx.send(Ok(()));
            };
            if let Err(error) = body(&main_loop, &core, &ready) {
                log::warn!("PipeWire loop failed: {error}");
                failed(error);
            }
        })
        .map_err(|error| AppError::Failed(format!("cannot start the PipeWire thread: {error}")))?;
    let handle = LoopThread {
        quit: Some(quit),
        thread: Some(thread),
    };
    let deadline = Instant::now() + SETUP_TIMEOUT;
    loop {
        if stop.is_some_and(|stop| stop.load(std::sync::atomic::Ordering::SeqCst)) {
            return Err(AppError::Stale(
                "PipeWire capture setup was cancelled".into(),
            ));
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        match setup_rx.recv_timeout(remaining.min(Duration::from_millis(20))) {
            Ok(result) => return result.map(|()| handle),
            Err(mpsc::RecvTimeoutError::Timeout) if !remaining.is_zero() => {}
            Err(_) => {
                return Err(AppError::ServiceUnavailable(
                    "PipeWire did not answer in time".into(),
                ))
            }
        }
    }
}

fn pipewire_error(error: pw::Error) -> AppError {
    AppError::ServiceUnavailable(format!("PipeWire: {error}"))
}

/// The format every stream asks for: PipeWire converts and mixes down.
fn format_param(rate_hz: u32) -> Vec<u8> {
    let mut info = spa::param::audio::AudioInfoRaw::new();
    info.set_format(spa::param::audio::AudioFormat::F32LE);
    info.set_rate(rate_hz);
    info.set_channels(1);
    let mut position = [0; spa::sys::SPA_AUDIO_MAX_CHANNELS as usize];
    position[0] = spa::sys::SPA_AUDIO_CHANNEL_MONO;
    info.set_position(position);
    let object = spa::pod::Object {
        type_: spa::utils::SpaTypes::ObjectParamFormat.as_raw(),
        id: spa::param::ParamType::EnumFormat.as_raw(),
        properties: info.into(),
    };
    spa::pod::serialize::PodSerializer::serialize(
        std::io::Cursor::new(Vec::new()),
        &spa::pod::Value::Object(object),
    )
    .map(|(cursor, _)| cursor.into_inner())
    .unwrap_or_default()
}

/// Reads the f32 samples of the next buffer of `stream`.
fn take_samples(stream: &pw::stream::Stream, samples: &mut Vec<f32>) -> Option<i128> {
    samples.clear();
    let mut buffer = stream.dequeue_buffer()?;
    let pts = buffer
        .find_meta::<spa::buffer::meta::MetaHeader>()
        .map(|header| header.pts())
        .filter(|pts| *pts > 0)
        .map(i128::from);
    let data = buffer.datas_mut().first_mut()?;
    let chunk = data.chunk();
    if chunk.flags().contains(spa::buffer::ChunkFlags::CORRUPTED) {
        return None;
    }
    let offset = chunk.offset() as usize;
    let size = chunk.size() as usize;
    if let Some(bytes) = data.data() {
        let end = offset.saturating_add(size).min(bytes.len());
        let start = offset.min(end);
        samples.extend(
            bytes[start..end]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|sample| f32::from_le_bytes(*sample)),
        );
    }
    pts
}

fn request_capture_timestamps(stream: &pw::stream::Stream, id: u32, has_format: bool) {
    if id != spa::param::ParamType::Format.as_raw() || !has_format {
        return;
    }
    let header = spa::pod::Object {
        type_: spa::utils::SpaTypes::ObjectParamMeta.as_raw(),
        id: spa::param::ParamType::Meta.as_raw(),
        properties: vec![
            spa::pod::Property::new(
                spa::sys::SPA_PARAM_META_type,
                spa::pod::Value::Id(spa::utils::Id(spa::sys::SPA_META_Header)),
            ),
            spa::pod::Property::new(
                spa::sys::SPA_PARAM_META_size,
                spa::pod::Value::Int(std::mem::size_of::<spa::sys::spa_meta_header>() as i32),
            ),
        ],
    };
    if let Ok((serialized, _)) = spa::pod::serialize::PodSerializer::serialize(
        std::io::Cursor::new(Vec::new()),
        &spa::pod::Value::Object(header),
    ) {
        if let Some(param) = spa::pod::Pod::from_bytes(serialized.get_ref()) {
            if let Err(error) = stream.update_params(&mut [param]) {
                log::debug!("Could not request PipeWire buffer timestamps: {error}");
            }
        }
    }
}

fn connect_capture(stream: &pw::stream::Stream, rate_hz: u32) -> Result<(), AppError> {
    let format = format_param(rate_hz);
    let pod = spa::pod::Pod::from_bytes(&format)
        .ok_or_else(|| AppError::Failed("cannot build the PipeWire format".into()))?;
    stream
        .connect(
            spa::utils::Direction::Input,
            None,
            pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS,
            &mut [pod],
        )
        .map_err(pipewire_error)
}

/// A capture stream of `target`, a node serial or name; one that never falls
/// back to another node, such as the microphone, once its target is gone.
fn stream_of_target(
    core: &pw::core::CoreRc,
    name: &str,
    target: &str,
    extra: &[(&str, &str)],
) -> Result<pw::stream::StreamRc, AppError> {
    let mut props = properties! {
        *pw::keys::MEDIA_TYPE => "Audio",
        *pw::keys::MEDIA_CATEGORY => "Capture",
        "target.object" => target,
        *pw::keys::NODE_DONT_RECONNECT => "true",
        "node.dont-fallback" => "true",
        "node.dont-move" => "true",
    };
    for (key, value) in extra {
        props.insert(*key, *value);
    }
    pw::stream::StreamRc::new(core.clone(), name, props).map_err(pipewire_error)
}

/// Starts recording a playback source.
pub(super) fn open_playback(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<LoopThread>, AppError> {
    let mut context = StreamContext::new(stop_flag, TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
    context.fills_gaps = true;
    context.failure_kind = CaptureFailureKind::Playback;
    let output = Output::of(
        &context,
        FrameConverter::new(TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ, 1),
    );
    let source = source.clone();
    let stream = spawn_loop(
        "tyco-pw-capture",
        Some(stop_flag),
        move |main_loop, core, ready| {
            let app_id = match source {
                CaptureSource::Application { app_id } => Some(app_id),
                _ => None,
            };
            capture_playback(main_loop, core, app_id, output, ready)
        },
    )?;
    Ok(OpenedCapture {
        stream,
        context,
        output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
    })
}

/// The parts of `StreamContext` the loop thread writes to.
#[derive(Clone)]
struct Output {
    pending: Arc<Mutex<Vec<f32>>>,
    pending_timestamp_ns: Arc<Mutex<Option<i128>>>,
    missed_input_samples: Arc<std::sync::atomic::AtomicU64>,
    level: Arc<Mutex<(f32, f32)>>,
    callback_count: Arc<std::sync::atomic::AtomicU64>,
    stream_error: Arc<Mutex<Option<String>>>,
    status: Arc<Mutex<SourceStatus>>,
    converter: Arc<Mutex<FrameConverter>>,
}

impl Output {
    fn of(context: &StreamContext, converter: FrameConverter) -> Self {
        Self {
            pending: Arc::clone(&context.pending_samples),
            pending_timestamp_ns: Arc::clone(&context.pending_timestamp_ns),
            missed_input_samples: Arc::clone(&context.missed_input_samples),
            level: Arc::clone(&context.current_level),
            callback_count: Arc::clone(&context.callback_count),
            stream_error: Arc::clone(&context.stream_error),
            status: Arc::clone(&context.status),
            converter: Arc::new(Mutex::new(converter)),
        }
    }

    fn deliver(&self, samples: &[f32], timestamp: Option<i128>) {
        self.converter.locked().deliver_to(
            &self.pending,
            &self.missed_input_samples,
            &self.level,
            &self.callback_count,
            samples,
            Some((&self.pending_timestamp_ns, timestamp)),
        );
    }

    fn fail(&self, message: String) {
        *self.stream_error.locked() = Some(message);
    }
}

/// Core protocol errors also report requests for objects removed meanwhile.
/// Those races do not mean the server connection or capture stream failed.
fn handle_core_error(output: &Output, id: u32, result: i32, message: &str) {
    if id != 0 {
        return;
    }
    if result == -libc::ENOENT || result == -libc::ENODEV {
        log::debug!("PipeWire object disappeared during a request: {message}");
        return;
    }
    output.fail(format!("PipeWire connection failed: {message}"));
}

fn on_core_error(core: &pw::core::CoreRc, output: Output) -> pw::core::Listener {
    core.add_listener_local()
        .error(move |id, _seq, res, message| {
            handle_core_error(&output, id, res, message);
        })
        .register()
}

/// Starts recording the microphone `node_name`, or the default source when
/// `None`. PipeWire converts the format and follows the default source as it
/// changes. A chosen source is that one alone: missing, it does not start,
/// and removed, it ends the capture instead of moving to another source, such
/// as a Bluetooth headset the user chose against.
pub(super) fn open_microphone(
    node_name: Option<&str>,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<LoopThread>, AppError> {
    let context = StreamContext::new(stop_flag, TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
    let output = Output::of(
        &context,
        FrameConverter::microphone(TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ, 1),
    );
    if let Some(name) = node_name {
        if !list_microphones()?.iter().any(|device| device.id == name) {
            return Err(AppError::ServiceUnavailable(format!(
                "The selected microphone is not connected: {name}"
            )));
        }
    }
    let target = node_name.map(str::to_owned);
    let stream = spawn_loop(
        "tyco-pw-microphone",
        Some(stop_flag),
        move |main_loop, core, ready| {
            let state = capture_microphone(core, target.as_deref(), output)?;
            ready();
            main_loop.run();
            drop(state);
            Ok(())
        },
    )?;
    let deadline = Instant::now() + SETUP_TIMEOUT;
    while context
        .callback_count
        .load(std::sync::atomic::Ordering::Relaxed)
        == 0
    {
        if let Some(message) = context.stream_error.locked().take() {
            return Err(AppError::ServiceUnavailable(message));
        }
        if stop_flag.load(std::sync::atomic::Ordering::Relaxed) || Instant::now() >= deadline {
            return Err(AppError::ServiceUnavailable(
                "The PipeWire microphone did not deliver audio".into(),
            ));
        }
        thread::sleep(Duration::from_millis(20));
    }
    Ok(OpenedCapture {
        stream,
        context,
        output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
    })
}

fn capture_microphone(
    core: &pw::core::CoreRc,
    target: Option<&str>,
    output: Output,
) -> Result<Box<dyn std::any::Any>, AppError> {
    let stream = match target {
        Some(target) => stream_of_target(core, "tyco-microphone", target, &[])?,
        None => pw::stream::StreamRc::new(
            core.clone(),
            "tyco-microphone",
            properties! {
                *pw::keys::MEDIA_TYPE => "Audio",
                *pw::keys::MEDIA_CATEGORY => "Capture",
            },
        )
        .map_err(pipewire_error)?,
    };
    let process_output = output.clone();
    let error_output = output.clone();
    let is_chosen = target.is_some();
    let mut samples = Vec::new();
    let listener = stream
        .add_local_listener::<()>()
        .state_changed(move |_, _, old, state| match state {
            pw::stream::StreamState::Error(message) => {
                error_output.fail(format!("PipeWire microphone failed: {message}"));
            }
            // the chosen source is gone, and the stream may not move on
            pw::stream::StreamState::Unconnected
                if is_chosen && !matches!(old, pw::stream::StreamState::Unconnected) =>
            {
                error_output.fail("The selected microphone was disconnected".into());
            }
            _ => {}
        })
        .param_changed(|stream, _, id, param| {
            request_capture_timestamps(stream, id, param.is_some())
        })
        .process(move |stream, _| {
            let pts = take_samples(stream, &mut samples);
            if !samples.is_empty() {
                process_output.deliver(&samples, pts);
            }
        })
        .register()
        .map_err(pipewire_error)?;
    connect_capture(&stream, TARGET_SAMPLE_RATE_HZ)?;
    let core_listener = on_core_error(core, output);
    // Drop listeners before `stream` so normal teardown does not fire a
    // spurious `StreamState::Unconnected` error callback.
    Ok(Box::new((listener, core_listener, stream)))
}

/// Media classes of the nodes that record: microphones, the virtual sources
/// of filters such as noise suppression, and pro-audio duplex devices.
const SOURCE_CLASSES: [&str; 3] = ["Audio/Source", "Audio/Source/Virtual", "Audio/Duplex"];
const DEFAULT_SOURCE_KEY: &str = "default.audio.source";

/// The microphone a node is, by its props: `node.name` is stable between
/// runs, the description is what the system settings show.
fn microphone_of(get: impl Fn(&str) -> Option<String>) -> Option<(String, String)> {
    let class = get(*pw::keys::MEDIA_CLASS)?;
    if !SOURCE_CLASSES.contains(&class.as_str()) {
        return None;
    }
    let name = get(*pw::keys::NODE_NAME)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())?;
    let label = [*pw::keys::NODE_DESCRIPTION, *pw::keys::NODE_NICK]
        .into_iter()
        .find_map(|key| {
            get(key)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| name.clone());
    Some((name, label))
}

/// The node name in a `default.audio.source` metadata value,
/// `{"name":"alsa_input.…"}`.
fn default_source_name(value: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(value)
        .ok()?
        .get("name")?
        .as_str()
        .map(str::to_owned)
}

#[derive(Default)]
struct MicrophoneList {
    nodes: Vec<(String, String)>,
    default_name: Option<String>,
}

/// Lists the sources of the PipeWire graph, the default one first.
pub(super) fn list_microphones() -> Result<Vec<AudioInputDevice>, AppError> {
    let (result_tx, result_rx) = mpsc::sync_channel(1);
    // `spawn_loop` runs until dropped; this listing quits its own loop.
    thread::Builder::new()
        .name("tyco-pw-devices".into())
        .spawn(move || {
            let _ = result_tx.send(read_microphones());
        })
        .map_err(|error| AppError::Failed(format!("cannot start the PipeWire thread: {error}")))?;
    let list = result_rx
        .recv_timeout(SETUP_TIMEOUT)
        .map_err(|_| AppError::ServiceUnavailable("PipeWire did not answer in time".into()))??;
    Ok(super::microphone::collect_input_devices(
        list.nodes,
        list.default_name.as_deref(),
    ))
}

/// Two roundtrips: the first brings the globals, the second the properties
/// of the default metadata bound on the way.
fn read_microphones() -> Result<MicrophoneList, AppError> {
    pw::init();
    let main_loop = pw::main_loop::MainLoopRc::new(None).map_err(pipewire_error)?;
    let context = pw::context::ContextRc::new(&main_loop, None).map_err(pipewire_error)?;
    let core = context.connect_rc(None).map_err(pipewire_error)?;
    let registry = core.get_registry_rc().map_err(pipewire_error)?;
    let list = Rc::new(RefCell::new(MicrophoneList::default()));
    let metadata = Rc::new(RefCell::new(None));
    let failed = Rc::new(RefCell::new(None));

    let global_list = Rc::clone(&list);
    let global_metadata = Rc::clone(&metadata);
    let bind_registry = registry.downgrade();
    let _registry_listener = registry
        .add_listener_local()
        .global(move |global| {
            let Some(props) = global.props else {
                return;
            };
            match global.type_ {
                ObjectType::Node if !is_own(props) => {
                    if let Some(node) = microphone_of(|key| props.get(key).map(str::to_owned)) {
                        global_list.borrow_mut().nodes.push(node);
                    }
                }
                ObjectType::Metadata if props.get("metadata.name") == Some("default") => {
                    let Some(registry) = bind_registry.upgrade() else {
                        return;
                    };
                    let Ok(proxy) = registry.bind::<pw::metadata::Metadata, _>(global) else {
                        return;
                    };
                    let property_list = Rc::clone(&global_list);
                    let listener = proxy
                        .add_listener_local()
                        .property(move |_, key, _, value| {
                            if key == Some(DEFAULT_SOURCE_KEY) {
                                property_list.borrow_mut().default_name =
                                    value.and_then(default_source_name);
                            }
                            0
                        })
                        .register();
                    *global_metadata.borrow_mut() = Some((proxy, listener));
                }
                _ => {}
            }
        })
        .register();

    let pending_seq = Rc::new(std::cell::Cell::new(
        None::<pw::spa::utils::result::AsyncSeq>,
    ));
    let done_count = Rc::new(std::cell::Cell::new(0u8));
    let done_seq = Rc::clone(&pending_seq);
    let done_loop = main_loop.downgrade();
    let sync_core = core.downgrade();
    let error_loop = main_loop.downgrade();
    let error_failed = Rc::clone(&failed);
    let _core_listener = core
        .add_listener_local()
        .done(move |id, seq| {
            if id != pw::core::PW_ID_CORE || done_seq.get() != Some(seq) {
                return;
            }
            done_count.set(done_count.get() + 1);
            let next_seq = (done_count.get() == 1)
                .then(|| sync_core.upgrade())
                .flatten()
                .and_then(|core| core.sync(0).ok());
            if let Some(next_seq) = next_seq {
                done_seq.set(Some(next_seq));
            } else if let Some(main_loop) = done_loop.upgrade() {
                main_loop.quit();
            }
        })
        .error(move |id, _, res, message| {
            if id == 0 && res != -libc::ENOENT && res != -libc::ENODEV {
                *error_failed.borrow_mut() = Some(format!("PipeWire: {message}"));
                if let Some(main_loop) = error_loop.upgrade() {
                    main_loop.quit();
                }
            }
        })
        .register();

    let timeout_loop = main_loop.downgrade();
    let timed_out = Rc::new(std::cell::Cell::new(false));
    let timer_timed_out = Rc::clone(&timed_out);
    let timer = main_loop.loop_().add_timer(move |_| {
        timer_timed_out.set(true);
        if let Some(main_loop) = timeout_loop.upgrade() {
            main_loop.quit();
        }
    });
    timer
        .update_timer(Some(Duration::from_secs(2)), None)
        .into_result()
        .map_err(|error| AppError::Failed(format!("PipeWire timer: {error}")))?;
    pending_seq.set(Some(core.sync(0).map_err(pipewire_error)?));
    main_loop.run();

    if let Some(message) = failed.borrow_mut().take() {
        return Err(AppError::ServiceUnavailable(message));
    }
    if timed_out.get() {
        return Err(AppError::ServiceUnavailable(
            "PipeWire did not list the microphones in time".into(),
        ));
    }
    drop(metadata.borrow_mut().take());
    let list = std::mem::take(&mut *list.borrow_mut());
    Ok(list)
}

/// The application behind a PipeWire client. Only the client knows it: a
/// stream node carries no binary, and its name may differ (`pw-play` plays
/// as client `pw-cat`).
#[derive(Clone, Debug, PartialEq)]
struct ClientApp {
    app_id: AudioAppId,
    label: String,
    icon_name: Option<String>,
    is_own: bool,
}

impl ClientApp {
    fn from_props(props: &DictRef) -> Option<Self> {
        let app_id = app_id_in(props)?;
        Some(Self {
            label: props
                .get(*pw::keys::APP_NAME)
                .map(str::to_owned)
                .unwrap_or_else(|| app_id.clone()),
            icon_name: props.get(*pw::keys::APP_ICON_NAME).map(str::to_owned),
            is_own: is_own(props),
            app_id,
        })
    }
}

struct ClientEntry {
    /// `None` until the client's info arrives.
    app: Rc<RefCell<Option<ClientApp>>>,
    _proxy: pw::client::Client,
    _listener: pw::client::ClientListener,
}

/// An output stream node: what plays sound.
struct NodeEntry {
    client_id: Option<u32>,
    serial: String,
    icon_name: Option<String>,
}

/// The clients and output streams of the PipeWire graph, kept up to date.
/// Whoever owns it reconciles what it records with them in `on_change`.
struct Directory {
    clients: RefCell<HashMap<u32, ClientEntry>>,
    nodes: RefCell<HashMap<u32, NodeEntry>>,
    sinks: RefCell<HashMap<u32, SinkEntry>>,
    links: RefCell<HashMap<u32, (u32, u32)>>,
    on_change: RefCell<Option<Box<dyn Fn()>>>,
}

struct SinkEntry {
    serial: String,
    /// A sink of a device (`device.id`), not a virtual one.
    is_hardware: bool,
}

impl Directory {
    fn notify(&self) {
        if let Some(on_change) = self.on_change.borrow().as_ref() {
            on_change();
        }
    }

    fn app_of_client(&self, client_id: u32) -> Option<ClientApp> {
        self.clients
            .borrow()
            .get(&client_id)
            .and_then(|client| client.app.borrow().clone())
    }

    /// The output nodes whose application is known, with that application.
    fn playing_nodes(&self) -> Vec<(u32, String, ClientApp, Option<String>)> {
        self.nodes
            .borrow()
            .iter()
            .filter_map(|(id, node)| {
                let app = self.app_of_client(node.client_id?)?;
                (!app.is_own).then(|| (*id, node.serial.clone(), app, node.icon_name.clone()))
            })
            .collect()
    }

    /// The sinks whose monitors are the sound of the computer, see
    /// `system_sinks`.
    fn system_sinks(&self) -> HashMap<u32, String> {
        system_sinks(&self.sinks.borrow(), &self.links.borrow())
    }

    fn has_client_of(&self, app_id: &str) -> bool {
        self.clients.borrow().values().any(|client| {
            client
                .app
                .borrow()
                .as_ref()
                .is_some_and(|app| app.app_id == app_id)
        })
    }
}

/// Follows the graph of `core`; the listeners live as long as the result.
fn follow_graph(
    core: &pw::core::CoreRc,
) -> Result<(Rc<Directory>, Box<dyn std::any::Any>), AppError> {
    let registry = core.get_registry_rc().map_err(pipewire_error)?;
    let directory = Rc::new(Directory {
        clients: RefCell::default(),
        nodes: RefCell::default(),
        sinks: RefCell::default(),
        links: RefCell::default(),
        on_change: RefCell::new(None),
    });
    let on_global = Rc::downgrade(&directory);
    let on_remove = Rc::downgrade(&directory);
    let bind_registry = registry.downgrade();
    let listener = registry
        .add_listener_local()
        .global(move |global| {
            let (Some(directory), Some(props)) = (on_global.upgrade(), global.props) else {
                return;
            };
            match global.type_ {
                ObjectType::Client => {
                    let Some(registry) = bind_registry.upgrade() else {
                        return;
                    };
                    let Ok(proxy) = registry.bind::<pw::client::Client, _>(global) else {
                        return;
                    };
                    // the global props lack the binary: the app is known from the info
                    let app = Rc::new(RefCell::new(None));
                    let info_app = Rc::clone(&app);
                    let info_directory = Rc::downgrade(&directory);
                    let listener = proxy
                        .add_listener_local()
                        .info(move |info| {
                            let Some(props) = info.props() else {
                                return;
                            };
                            let next = ClientApp::from_props(props);
                            if *info_app.borrow() != next {
                                *info_app.borrow_mut() = next;
                                if let Some(directory) = info_directory.upgrade() {
                                    directory.notify();
                                }
                            }
                        })
                        .register();
                    directory.clients.borrow_mut().insert(
                        global.id,
                        ClientEntry {
                            app,
                            _proxy: proxy,
                            _listener: listener,
                        },
                    );
                    directory.notify();
                }
                ObjectType::Link => {
                    let output = props.get("link.output.node").and_then(|id| id.parse().ok());
                    let input = props.get("link.input.node").and_then(|id| id.parse().ok());
                    if let (Some(output), Some(input)) = (output, input) {
                        directory
                            .links
                            .borrow_mut()
                            .insert(global.id, (output, input));
                        directory.notify();
                    }
                }
                ObjectType::Node if props.get(*pw::keys::MEDIA_CLASS) == Some(SINK_CLASS) => {
                    if let Some(serial) = props.get("object.serial") {
                        directory.sinks.borrow_mut().insert(
                            global.id,
                            SinkEntry {
                                serial: serial.to_owned(),
                                is_hardware: props.get(*pw::keys::DEVICE_ID).is_some(),
                            },
                        );
                        directory.notify();
                    }
                }
                ObjectType::Node
                    if props.get(*pw::keys::MEDIA_CLASS) == Some(OUTPUT_STREAM_CLASS) =>
                {
                    let Some(serial) = props.get("object.serial") else {
                        return;
                    };
                    directory.nodes.borrow_mut().insert(
                        global.id,
                        NodeEntry {
                            client_id: props
                                .get(*pw::keys::CLIENT_ID)
                                .and_then(|id| id.parse().ok()),
                            serial: serial.to_owned(),
                            icon_name: props.get(*pw::keys::APP_ICON_NAME).map(str::to_owned),
                        },
                    );
                    directory.notify();
                }
                _ => {}
            }
        })
        .global_remove(move |id| {
            let Some(directory) = on_remove.upgrade() else {
                return;
            };
            let client = directory.clients.borrow_mut().remove(&id);
            let node = directory.nodes.borrow_mut().remove(&id);
            let sink = directory.sinks.borrow_mut().remove(&id);
            let link = directory.links.borrow_mut().remove(&id);
            if client.is_some() || node.is_some() || sink.is_some() || link.is_some() {
                directory.notify();
            }
            drop(client);
        })
        .register();
    Ok((directory, Box::new((registry, listener))))
}

type CaptureStreamEntry = (pw::stream::StreamRc, pw::stream::StreamListener<()>);

struct PlaybackCapture {
    app_id: Option<AudioAppId>,
    core: pw::core::CoreRc,
    output: Output,
    mixer: RefCell<StreamMixer>,
    streams: RefCell<HashMap<u32, CaptureStreamEntry>>,
    failed_streams: RefCell<HashSet<u32>>,
    failed_attempts: RefCell<HashMap<u32, u8>>,
    /// The nodes the capture should record now.
    wanted: RefCell<HashSet<u32>>,
    /// Nodes that failed too often to try again while they exist.
    given_up: RefCell<HashSet<u32>>,
    has_seen_client: Cell<bool>,
    last_audio: Cell<Option<Instant>>,
}

impl Drop for PlaybackCapture {
    fn drop(&mut self) {
        let mixer = self.mixer.get_mut();
        let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
        self.output.deliver(&mixer.finish(), pts);
    }
}

impl PlaybackCapture {
    /// Records every stream of the application and lets go of those gone.
    fn reconcile(self: &Rc<Self>, directory: &Directory) {
        let wanted: HashMap<u32, String> = if let Some(app_id) = &self.app_id {
            directory
                .playing_nodes()
                .into_iter()
                .filter(|(_, _, app, _)| &app.app_id == app_id)
                .map(|(id, serial, _, _)| (id, serial))
                .collect()
        } else {
            directory.system_sinks()
        };
        *self.wanted.borrow_mut() = wanted.keys().copied().collect();
        self.given_up
            .borrow_mut()
            .retain(|id| wanted.contains_key(id));
        self.failed_attempts
            .borrow_mut()
            .retain(|id, _| wanted.contains_key(id));
        let gone: Vec<u32> = self
            .streams
            .borrow()
            .keys()
            .filter(|id| !wanted.contains_key(id))
            .copied()
            .collect();
        for id in gone {
            self.failed_streams.borrow_mut().remove(&id);
            self.remove(id);
        }
        for (id, serial) in wanted {
            if !self.streams.borrow().contains_key(&id)
                && !self.failed_streams.borrow().contains(&id)
                && !self.given_up.borrow().contains(&id)
            {
                self.add(id, &serial);
            }
        }
        self.report_waiting();
        let Some(app_id) = &self.app_id else {
            return;
        };
        if directory.has_client_of(app_id) {
            self.has_seen_client.set(true);
        } else if self.has_seen_client.replace(false) {
            self.output.status.locked().is_lost = true;
        }
    }

    fn flush_idle_tail(&self) {
        if self
            .last_audio
            .get()
            .is_some_and(|last| last.elapsed() >= Duration::from_millis(60))
        {
            self.last_audio.set(None);
            let mut mixer = self.mixer.borrow_mut();
            let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
            self.output.deliver(&mixer.flush(), pts);
        }
    }

    fn report_waiting(&self) {
        let failed = self.failed_streams.borrow();
        let mut status = self.output.status.locked();
        status.is_waiting = self.streams.borrow().keys().all(|id| failed.contains(id));
        status.is_partial =
            !status.is_waiting && (!failed.is_empty() || !self.failed_attempts.borrow().is_empty());
    }

    fn mark_failed(&self, id: u32) {
        if !self.failed_streams.borrow_mut().insert(id) {
            return;
        }
        let mut attempts = self.failed_attempts.borrow_mut();
        let count = attempts.entry(id).or_default();
        *count += 1;
        if *count >= MAX_CAPTURE_ATTEMPTS {
            // one broken node is left out; the capture fails only when
            // nothing it should record can be recorded
            log::warn!("Giving up on PipeWire playback node {id} after {count} attempts");
            let mut given_up = self.given_up.borrow_mut();
            given_up.insert(id);
            if self.wanted.borrow().iter().all(|id| given_up.contains(id)) {
                self.output.fail(format!(
                    "Cannot capture PipeWire playback node {id} after {count} attempts"
                ));
            }
        }
        drop(attempts);
        self.report_waiting();
    }

    fn add(self: &Rc<Self>, id: u32, serial: &str) {
        let monitor = &[(*pw::keys::STREAM_CAPTURE_SINK, "true")];
        let properties: &[(&str, &str)] = if self.app_id.is_none() { monitor } else { &[] };
        let Ok(stream) = stream_of_target(&self.core, "tyco-listen", serial, properties) else {
            log::warn!("Could not create a capture stream for PipeWire node {id}");
            self.mark_failed(id);
            return;
        };
        let failed_capture = Rc::downgrade(self);
        let weak = Rc::downgrade(self);
        let mut samples = Vec::new();
        let listener = stream
            .add_local_listener::<()>()
            .state_changed(move |_, _, old, state| {
                let failed = match state {
                    pw::stream::StreamState::Error(message) => {
                        log::warn!("PipeWire playback stream {id} failed: {message}");
                        true
                    }
                    pw::stream::StreamState::Unconnected => {
                        !matches!(old, pw::stream::StreamState::Unconnected)
                    }
                    _ => false,
                };
                if failed {
                    if let Some(capture) = failed_capture.upgrade() {
                        capture.mark_failed(id);
                    }
                }
            })
            .param_changed(|stream, _, id, param| {
                request_capture_timestamps(stream, id, param.is_some())
            })
            .process(move |stream, _| {
                let pts = take_samples(stream, &mut samples);
                if let Some(capture) = weak.upgrade() {
                    if !samples.is_empty() {
                        capture.last_audio.set(Some(Instant::now()));
                        capture.failed_attempts.borrow_mut().remove(&id);
                    }
                    let (mixed, pts) = {
                        let mut mixer = capture.mixer.borrow_mut();
                        mixer.push_timed(id, &samples, pts, TARGET_SAMPLE_RATE_HZ);
                        let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
                        (mixer.drain(), pts)
                    };
                    capture.output.deliver(&mixed, pts);
                }
            })
            .register();
        let Ok(listener) = listener else {
            log::warn!("Could not observe PipeWire capture stream {id}");
            self.mark_failed(id);
            return;
        };
        if let Err(error) = connect_capture(&stream, TARGET_SAMPLE_RATE_HZ) {
            log::warn!("Could not connect to PipeWire node {id}: {error}");
            self.mark_failed(id);
            return;
        }
        self.mixer.borrow_mut().add_stream(id);
        self.streams.borrow_mut().insert(id, (stream, listener));
    }

    fn remove(&self, id: u32) {
        let removed = self.streams.borrow_mut().remove(&id);
        if let Some((stream, listener)) = removed {
            drop(listener);
            let _ = stream.disconnect();
            let (mixed, pts) = {
                let mut mixer = self.mixer.borrow_mut();
                mixer.remove_stream(id);
                let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
                (mixer.drain(), pts)
            };
            self.output.deliver(&mixed, pts);
        }
    }
}

fn wait_for_playback_graph(
    main_loop: &pw::main_loop::MainLoopRc,
    core: &pw::core::CoreRc,
) -> Result<(), AppError> {
    let sequence = core.sync(0).map_err(pipewire_error)?;
    let is_ready = Rc::new(std::cell::Cell::new(false));
    let completed = Rc::clone(&is_ready);
    let weak_loop = main_loop.downgrade();
    let _listener = core
        .add_listener_local()
        .done(move |id, seq| {
            if id == pw::core::PW_ID_CORE && seq == sequence {
                completed.set(true);
                if let Some(main_loop) = weak_loop.upgrade() {
                    main_loop.quit();
                }
            }
        })
        .register();
    let weak_loop = main_loop.downgrade();
    let timeout = main_loop.loop_().add_timer(move |_| {
        if let Some(main_loop) = weak_loop.upgrade() {
            main_loop.quit();
        }
    });
    timeout
        .update_timer(Some(Duration::from_secs(2)), None)
        .into_result()
        .map_err(|error| {
            AppError::Failed(format!("Cannot schedule PipeWire graph timeout: {error}"))
        })?;
    main_loop.run();
    if is_ready.get() {
        Ok(())
    } else {
        Err(AppError::ServiceUnavailable(
            "PipeWire playback graph did not answer".into(),
        ))
    }
}

/// The monitors of the hardware sinks, or every output stream of one application.
fn capture_playback(
    main_loop: &pw::main_loop::MainLoopRc,
    core: &pw::core::CoreRc,
    app_id: Option<AudioAppId>,
    output: Output,
    ready: &dyn Fn(),
) -> Result<(), AppError> {
    output.status.locked().is_waiting = true;
    let (directory, graph) = follow_graph(core)?;
    let capture = Rc::new(PlaybackCapture {
        app_id,
        core: core.clone(),
        output: output.clone(),
        mixer: RefCell::new(
            StreamMixer::new(u64::from(TARGET_SAMPLE_RATE_HZ) * MIX_MAX_LAG_MS / 1_000).unclipped(),
        ),
        streams: RefCell::default(),
        failed_streams: RefCell::default(),
        failed_attempts: RefCell::default(),
        wanted: RefCell::default(),
        given_up: RefCell::default(),
        has_seen_client: Cell::new(false),
        last_audio: Cell::new(None),
    });
    let weak_capture = Rc::downgrade(&capture);
    let weak_directory = Rc::downgrade(&directory);
    *directory.on_change.borrow_mut() = Some(Box::new(move || {
        if let (Some(capture), Some(directory)) = (weak_capture.upgrade(), weak_directory.upgrade())
        {
            capture.reconcile(&directory);
        }
    }));
    let weak_capture = Rc::downgrade(&capture);
    let weak_directory = Rc::downgrade(&directory);
    let no_outputs_since = Cell::new(None::<Instant>);
    let timer = main_loop.loop_().add_timer(move |_| {
        if let (Some(capture), Some(directory)) = (weak_capture.upgrade(), weak_directory.upgrade())
        {
            let failed = std::mem::take(&mut *capture.failed_streams.borrow_mut());
            for id in failed {
                capture.remove(id);
            }
            capture.reconcile(&directory);
            if capture.app_id.is_none() && capture.wanted.borrow().is_empty() {
                let since = no_outputs_since.get().unwrap_or_else(Instant::now);
                no_outputs_since.set(Some(since));
                if since.elapsed() >= SETUP_TIMEOUT {
                    capture
                        .output
                        .fail("No PipeWire playback output is available".into());
                }
            } else {
                no_outputs_since.set(None);
            }
        }
    });
    let retry_interval = Duration::from_millis(500);
    timer
        .update_timer(Some(retry_interval), Some(retry_interval))
        .into_result()
        .map_err(|error| {
            AppError::Failed(format!("Cannot schedule PipeWire capture retries: {error}"))
        })?;
    // Idle monitors should not hold the last syllable from a playing output.
    let flush_capture = Rc::downgrade(&capture);
    let flush_timer = main_loop.loop_().add_timer(move |_| {
        if let Some(capture) = flush_capture.upgrade() {
            capture.flush_idle_tail();
        }
    });
    let flush_interval = Duration::from_millis(20);
    flush_timer
        .update_timer(Some(flush_interval), Some(flush_interval))
        .into_result()
        .map_err(|error| {
            AppError::Failed(format!("Cannot schedule PipeWire mixer drain: {error}"))
        })?;
    let core_listener = on_core_error(core, output);
    if capture.app_id.is_none() {
        wait_for_playback_graph(main_loop, core)?;
        if capture.streams.borrow().is_empty() {
            return Err(AppError::ServiceUnavailable(
                "No PipeWire playback output could be captured".into(),
            ));
        }
    }
    ready();
    main_loop.run();
    drop((timer, flush_timer, graph, directory, capture, core_listener));
    Ok(())
}

/// The applications of `nodes`, the loudest stream of each giving its level.
/// A virtual sink that feeds a device sink has already been captured there.
fn system_sinks(
    sinks: &HashMap<u32, SinkEntry>,
    links: &HashMap<u32, (u32, u32)>,
) -> HashMap<u32, String> {
    let mut downstream = HashMap::<u32, Vec<u32>>::new();
    for &(output, input) in links.values() {
        downstream.entry(output).or_default().push(input);
    }
    let reaches_device = |id| {
        let mut pending = vec![id];
        let mut seen = HashSet::new();
        while let Some(node) = pending.pop() {
            if !seen.insert(node) {
                continue;
            }
            if sinks.get(&node).is_some_and(|sink| sink.is_hardware) {
                return true;
            }
            pending.extend(downstream.get(&node).into_iter().flatten().copied());
        }
        false
    };
    sinks
        .iter()
        .filter(|(id, sink)| sink.is_hardware || !reaches_device(**id))
        .map(|(id, sink)| (*id, sink.serial.clone()))
        .collect()
}

fn group_apps<'a>(
    nodes: impl Iterator<Item = (&'a AudioAppId, &'a str, Option<&'a str>, f32)>,
) -> Vec<AudioApp> {
    let mut apps: Vec<AudioApp> = Vec::new();
    for (id, label, icon_name, level) in nodes {
        match apps.iter_mut().find(|app| &app.id == id) {
            Some(app) => {
                app.level = app.level.max(level);
                if app.icon_name.is_none() {
                    app.icon_name = icon_name.map(str::to_owned);
                }
            }
            None => apps.push(AudioApp {
                id: id.clone(),
                label: label.to_owned(),
                icon_name: icon_name.map(str::to_owned),
                level,
            }),
        }
    }
    apps.sort_by_key(|app| app.label.to_lowercase());
    apps
}

/// The peak meter of one playing node.
struct Meter {
    peak: Rc<std::cell::Cell<f32>>,
    _stream: CaptureStreamEntry,
}

/// Reports the applications that play sound, with their levels, until the
/// returned handle is dropped or `on_change` returns `false`.
pub(super) fn watch_apps(
    on_change: Box<dyn Fn(Vec<AudioApp>) -> bool + Send>,
) -> Result<LoopThread, AppError> {
    spawn_loop("tyco-pw-apps", None, move |main_loop, core, ready| {
        let (directory, graph) = follow_graph(core)?;
        let error_loop = main_loop.downgrade();
        let core_listener = core
            .add_listener_local()
            .error(move |id, _seq, res, message| {
                if id == 0 && res != -libc::ENOENT && res != -libc::ENODEV {
                    log::warn!("PipeWire apps watch connection failed: {message}");
                    if let Some(main_loop) = error_loop.upgrade() {
                        main_loop.quit();
                    }
                }
            })
            .register();
        let meters: Rc<RefCell<HashMap<u32, Meter>>> = Rc::default();
        let reconcile_meters = Rc::clone(&meters);
        let weak_directory = Rc::downgrade(&directory);
        let meter_core = core.clone();
        *directory.on_change.borrow_mut() = Some(Box::new(move || {
            let Some(directory) = weak_directory.upgrade() else {
                return;
            };
            let playing = directory.playing_nodes();
            let mut meters = reconcile_meters.borrow_mut();
            meters.retain(|id, _| playing.iter().any(|(node, ..)| node == id));
            for (id, serial, _, _) in playing {
                if let std::collections::hash_map::Entry::Vacant(entry) = meters.entry(id) {
                    let peak = Rc::new(std::cell::Cell::new(0.0_f32));
                    if let Some(stream) = peak_stream(&meter_core, &serial, Rc::clone(&peak)) {
                        entry.insert(Meter {
                            _stream: stream,
                            peak,
                        });
                    }
                }
            }
        }));

        let timer_directory = Rc::clone(&directory);
        let timer_meters = Rc::clone(&meters);
        let timer_loop = main_loop.downgrade();
        let last: RefCell<Option<Vec<AudioApp>>> = RefCell::new(None);
        let timer = main_loop.loop_().add_timer(move |_| {
            let playing = timer_directory.playing_nodes();
            let meters = timer_meters.borrow();
            let levels: Vec<f32> = playing
                .iter()
                .map(|(id, ..)| meters.get(id).map_or(0.0, |meter| meter.peak.replace(0.0)))
                .collect();
            let apps = group_apps(playing.iter().zip(levels).map(
                |((_, _, app, node_icon), level)| {
                    (
                        &app.app_id,
                        app.label.as_str(),
                        app.icon_name.as_deref().or(node_icon.as_deref()),
                        level,
                    )
                },
            ));
            if last.borrow().as_ref() != Some(&apps) {
                if !on_change(apps.clone()) {
                    if let Some(main_loop) = timer_loop.upgrade() {
                        main_loop.quit();
                    }
                    return;
                }
                *last.borrow_mut() = Some(apps);
            }
        });
        timer
            .update_timer(Some(Duration::from_millis(50)), Some(APPS_EMIT_INTERVAL))
            .into_result()
            .map_err(|error| AppError::Failed(format!("PipeWire timer: {error}")))?;
        ready();
        main_loop.run();
        drop((timer, core_listener, meters, directory, graph));
        Ok(())
    })
}

/// A stream of the peaks of `serial`: PipeWire's resampler hands out the
/// loudest sample of each period instead of an average.
fn peak_stream(
    core: &pw::core::CoreRc,
    serial: &str,
    peak: Rc<std::cell::Cell<f32>>,
) -> Option<CaptureStreamEntry> {
    let stream = stream_of_target(
        core,
        "tyco-listen-meter",
        serial,
        &[
            ("resample.peaks", "true"),
            (*pw::keys::NODE_PASSIVE, "true"),
        ],
    )
    .ok()?;
    let mut samples = Vec::new();
    let listener = stream
        .add_local_listener::<()>()
        .process(move |stream, _| {
            take_samples(stream, &mut samples);
            let loudest = samples
                .iter()
                .fold(0.0_f32, |max, sample| max.max(sample.abs()));
            peak.set(peak.get().max(loudest.min(1.0)));
        })
        .register()
        .ok()?;
    connect_capture(&stream, PEAK_RATE_HZ).ok()?;
    Some((stream, listener))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_virtual_sinks_routed_to_a_device_are_left_out() {
        let sink = |serial: &str, is_hardware| SinkEntry {
            serial: serial.into(),
            is_hardware,
        };
        let sinks = HashMap::from([
            (1, sink("speakers", true)),
            (2, sink("headset", true)),
            (3, sink("easyeffects", false)),
            (4, sink("virtual-call", false)),
        ]);
        let links = HashMap::from([(10, (3, 8)), (11, (8, 1)), (12, (4, 9)), (13, (9, 4))]);
        let mut chosen: Vec<String> = system_sinks(&sinks, &links).into_values().collect();
        chosen.sort();
        assert_eq!(chosen, ["headset", "speakers", "virtual-call"]);
        let only_virtual = HashMap::from([(3, sink("null", false))]);
        assert_eq!(system_sinks(&only_virtual, &HashMap::new()).len(), 1);
    }

    fn lookup(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |key| {
            pairs
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[test]
    fn a_source_node_is_a_microphone_with_its_description() {
        assert_eq!(
            microphone_of(lookup(&[
                ("media.class", "Audio/Source"),
                ("node.name", "alsa_input.usb-Blue_Yeti-00.analog-stereo"),
                ("node.nick", "Yeti"),
                ("node.description", "Yeti Stereo Microphone Analog Stereo"),
            ])),
            Some((
                "alsa_input.usb-Blue_Yeti-00.analog-stereo".into(),
                "Yeti Stereo Microphone Analog Stereo".into(),
            ))
        );
        assert_eq!(
            microphone_of(lookup(&[
                ("media.class", "Audio/Source/Virtual"),
                ("node.name", "rnnoise_source"),
            ])),
            Some(("rnnoise_source".into(), "rnnoise_source".into()))
        );
    }

    #[test]
    fn sinks_and_streams_are_not_microphones() {
        for class in ["Audio/Sink", "Stream/Input/Audio", "Stream/Output/Audio"] {
            let props = [("media.class", class), ("node.name", "node")];
            let get = |key: &str| {
                props
                    .iter()
                    .find(|(name, _)| *name == key)
                    .map(|(_, value)| (*value).to_owned())
            };
            assert_eq!(microphone_of(get), None, "{class}");
        }
        assert_eq!(
            microphone_of(lookup(&[("media.class", "Audio/Source")])),
            None
        );
    }

    #[test]
    fn the_default_source_is_read_from_its_metadata_value() {
        assert_eq!(
            default_source_name(r#"{ "name": "alsa_input.pci-0000_00_1f.3.analog-stereo" }"#),
            Some("alsa_input.pci-0000_00_1f.3.analog-stereo".into())
        );
        assert_eq!(default_source_name("not json"), None);
        assert_eq!(default_source_name(r#"{"name": 3}"#), None);
    }

    #[test]
    fn the_binary_identifies_an_application() {
        assert_eq!(
            app_id_of(lookup(&[
                ("application.name", "Telegram Desktop"),
                ("application.process.binary", "telegram-desktop"),
            ])),
            Some("telegram-desktop".into())
        );
    }

    #[test]
    fn a_flatpak_app_id_wins_over_the_binary() {
        assert_eq!(
            app_id_of(lookup(&[
                ("application.process.binary", "Telegram"),
                ("pipewire.access.portal.app_id", "org.telegram.desktop"),
            ])),
            Some("org.telegram.desktop".into())
        );
    }

    #[test]
    fn empty_portal_metadata_does_not_hide_a_native_application() {
        assert_eq!(
            app_id_of(lookup(&[
                ("pipewire.access.portal.app_id", "  "),
                ("application.process.binary", "firefox"),
            ])),
            Some("firefox".into())
        );
    }

    #[test]
    fn the_name_stands_in_for_a_missing_binary() {
        assert_eq!(
            app_id_of(lookup(&[("application.name", "Firefox")])),
            Some("Firefox".into())
        );
        assert_eq!(app_id_of(lookup(&[("application.name", "  ")])), None);
    }

    #[test]
    fn streams_of_one_application_are_one_entry_at_their_loudest() {
        let firefox = "firefox".to_owned();
        let telegram = "telegram-desktop".to_owned();
        let apps = group_apps(
            [
                (&telegram, "Telegram", None, 0.2),
                (&firefox, "Firefox", Some("firefox"), 0.1),
                (&firefox, "Firefox", Some("firefox"), 0.7),
            ]
            .into_iter(),
        );
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].id, "firefox");
        assert_eq!(apps[0].level, 0.7);
        assert_eq!(apps[0].icon_name.as_deref(), Some("firefox"));
        assert_eq!(apps[1].label, "Telegram");
    }
}

/// Uses the virtual sink from `pnpm test:platform:linux pipewire`.
#[cfg(test)]
mod live_tests {
    use super::*;

    fn tone_wav(path: &std::path::Path, frequency_hz: f64) {
        let rate: u32 = 48_000;
        let samples: Vec<u8> = (0..rate * 12)
            .flat_map(|i| {
                let phase = f64::from(i) * frequency_hz * std::f64::consts::TAU / f64::from(rate);
                ((phase.sin() * 8_000.0) as i16).to_le_bytes()
            })
            .collect();
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + samples.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16_u32.to_le_bytes());
        wav.extend_from_slice(&1_u16.to_le_bytes());
        wav.extend_from_slice(&1_u16.to_le_bytes());
        wav.extend_from_slice(&rate.to_le_bytes());
        wav.extend_from_slice(&(rate * 2).to_le_bytes());
        wav.extend_from_slice(&2_u16.to_le_bytes());
        wav.extend_from_slice(&16_u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(samples.len() as u32).to_le_bytes());
        wav.extend_from_slice(&samples);
        std::fs::write(path, wav).unwrap();
    }

    fn tone_amplitude(capture: &OpenedCapture<LoopThread>, frequency_hz: f64) -> f64 {
        let samples = capture.context.pending_samples.locked();
        let count = (TARGET_SAMPLE_RATE_HZ / 4) as usize;
        if samples.len() < count {
            return 0.0;
        }
        let radians = frequency_hz * std::f64::consts::TAU / f64::from(TARGET_SAMPLE_RATE_HZ);
        let (sine, cosine) = samples[samples.len() - count..].iter().enumerate().fold(
            (0.0, 0.0),
            |(sine, cosine), (index, &sample)| {
                let (phase_sine, phase_cosine) = (index as f64 * radians).sin_cos();
                (
                    sine + f64::from(sample) * phase_sine,
                    cosine + f64::from(sample) * phase_cosine,
                )
            },
        );
        2.0 * sine.hypot(cosine) / count as f64
    }

    #[test]
    #[ignore = "requires the isolated PipeWire fixture"]
    fn integration_records_the_system_sound_and_one_application() {
        assert!(
            std::env::var_os("TYCO_TEST_PIPEWIRE").is_some(),
            "Run pnpm test:platform:linux pipewire with the fixture"
        );
        let directory = crate::services::test_support::TestDir::new("pipewire-playback");
        let wav = directory.join("tone.wav");
        let other_wav = directory.join("other-tone.wav");
        tone_wav(&wav, 440.0);
        tone_wav(&other_wav, 880.0);
        let stop = Arc::new(AtomicBool::new(false));
        let listed = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&listed);
        let _watch = watch_apps(Box::new(move |apps| {
            *seen.locked() = apps;
            true
        }))
        .unwrap();

        let mix = open_playback(&CaptureSource::SystemMix, &stop).unwrap();
        let app = open_playback(
            &CaptureSource::Application {
                app_id: "pw-cat".into(),
            },
            &stop,
        )
        .unwrap();
        // PipeWire derives the application ID from the client executable.
        let second_player = directory.join("tyco-other-player");
        let player_binary = std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .map(|path| path.join("pw-cat"))
            .find(|path| path.is_file())
            .unwrap();
        std::fs::copy(player_binary, &second_player).unwrap();
        let player = |executable: &std::path::Path, file: &std::path::Path| {
            let mut command = std::process::Command::new(executable);
            if let Some(target) = std::env::var_os("TYCO_TEST_PLAYBACK_TARGET") {
                command.arg("--target").arg(target);
            }
            command.arg("--playback").arg(file).spawn().unwrap()
        };
        let mut other = player(&second_player, &other_wav);
        let mut play = player(std::path::Path::new("pw-cat"), &wav);
        let captured = |capture: &OpenedCapture<LoopThread>| {
            capture
                .context
                .pending_samples
                .locked()
                .iter()
                .filter(|sample| sample.abs() >= 0.01)
                .count()
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        let (mix_samples, app_samples, app_level, mix_tone, app_tone, leaked_tone) = loop {
            let mix_samples = captured(&mix);
            let app_samples = captured(&app);
            let app_level = listed
                .locked()
                .iter()
                .find(|entry| entry.id == "pw-cat")
                .map(|entry| entry.level);
            let mix_tone = tone_amplitude(&mix, 880.0);
            let app_tone = tone_amplitude(&app, 440.0);
            let leaked_tone = tone_amplitude(&app, 880.0);
            if (mix_samples > 8_000
                && mix_tone > 0.03
                && app_tone > 0.03
                && app_samples > 8_000
                && app_level.is_some_and(|level| level > 0.0))
                || std::time::Instant::now() >= deadline
            {
                break (
                    mix_samples,
                    app_samples,
                    app_level,
                    mix_tone,
                    app_tone,
                    leaked_tone,
                );
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        let _ = play.kill();
        let _ = play.wait();
        let deadline = std::time::Instant::now() + Duration::from_secs(4);
        let status = loop {
            let status = *app.context.status.locked();
            if (status.is_waiting && status.is_lost) || std::time::Instant::now() >= deadline {
                break status;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        let _ = other.kill();
        let _ = other.wait();
        assert!(
            mix_tone > 0.03,
            "System mix is missing the second tone: {mix_tone}"
        );
        assert!(
            app_tone > 0.03,
            "Application is missing its own tone: {app_tone}"
        );
        assert!(
            leaked_tone < app_tone * 0.1,
            "Second application leaked into the capture: {leaked_tone}"
        );
        assert!(mix_samples > 8_000, "{mix_samples}");
        assert!(app_samples > 8_000, "{app_samples}");
        assert!(app_level.is_some_and(|level| level > 0.0), "{app_level:?}");
        assert!(status.is_waiting && status.is_lost, "{status:?}");
    }
}

#[cfg(test)]
mod core_error_tests {
    use super::*;

    #[test]
    fn disappearing_objects_do_not_end_capture_but_connection_failures_do() {
        let context = StreamContext::new(&Arc::new(AtomicBool::new(false)), 16000, 16000);
        let output = Output {
            pending_timestamp_ns: Arc::clone(&context.pending_timestamp_ns),
            pending: Arc::clone(&context.pending_samples),
            missed_input_samples: Arc::clone(&context.missed_input_samples),
            level: Arc::clone(&context.current_level),
            callback_count: Arc::clone(&context.callback_count),
            stream_error: Arc::clone(&context.stream_error),
            status: Arc::clone(&context.status),
            converter: Arc::new(Mutex::new(FrameConverter::new(
                TARGET_SAMPLE_RATE_HZ,
                TARGET_SAMPLE_RATE_HZ,
                1,
            ))),
        };
        handle_core_error(&output, 0, -libc::ENOENT, "unknown resource 15 op:7");
        handle_core_error(&output, 0, -libc::ENODEV, "node removed");
        handle_core_error(&output, 15, -libc::EPIPE, "object failed");
        assert!(context.stream_error.locked().is_none());
        handle_core_error(&output, 0, -libc::EPIPE, "connection closed");
        assert!(context
            .stream_error
            .locked()
            .as_ref()
            .unwrap()
            .contains("connection closed"));
    }
}
