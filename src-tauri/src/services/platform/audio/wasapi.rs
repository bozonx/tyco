//! WASAPI capture: the microphones (capture endpoints, by their endpoint id),
//! process or render-endpoint loopback for system sound and process loopback for
//! application capture. Application support is probed at runtime.
//! Streams request float32 stereo at 48 kHz, then mix down and resample.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{implement, Interface, Ref, GUID, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, PROPERTYKEY, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, ActivateAudioInterfaceAsync, AudioSessionStateActive, EDataFlow,
    IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
    IActivateAudioInterfaceCompletionHandler_Impl, IAudioCaptureClient, IAudioClient,
    IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY, AUDCLNT_BUFFERFLAGS_SILENT,
    AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    DEVICE_STATE_ACTIVE, PROCESS_LOOPBACK_MODE, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::{
    PropVariantClear, PropVariantToStringAlloc, PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0,
    PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, BLOB, CLSCTX_ALL,
    COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    CreateEventW, OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::VT_BLOB;

use super::process_tree::{app_label, app_root, app_roots, is_in_tree, ProcessEntry};
use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::voice::audio_processing::ChannelDownmix;
use crate::services::voice::mixer::StreamMixer;
use crate::services::voice::{
    join_within, AudioApp, AudioInputDevice, CaptureFailureKind, CaptureSource, FrameConverter,
    OpenedCapture, StreamContext, TARGET_SAMPLE_RATE_HZ,
};

/// `WAVE_FORMAT_IEEE_FLOAT` of `mmreg.h`.
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
const LOOPBACK_RATE_HZ: u32 = 48_000;
const LOOPBACK_CHANNELS: u16 = 2;
/// The buffer of the loopback stream, in 100 ns units: 200 ms.
const BUFFER_DURATION: i64 = 2_000_000;
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(5);
const WAIT_INTERVAL_MS: u32 = 100;
/// How often a capture of an application looks for its process and session.
const APP_CHECK_INTERVAL: Duration = Duration::from_millis(500);
const APPS_EMIT_INTERVAL: Duration = Duration::from_millis(250);
/// `PKEY_Device_FriendlyName` of `functiondiscoverykeys_devpkey.h`: the name
/// the sound settings show, "Microphone (USB Audio)".
const FRIENDLY_NAME_KEY: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
    pid: 14,
};

/// Probe activation and initialization instead of guessing from the OS build.
pub(super) fn has_process_loopback() -> bool {
    static CACHE: OnceLock<Mutex<Option<(Instant, bool)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.locked();
        if let Some((checked_at, available)) = *guard {
            if available || checked_at.elapsed() < Duration::from_secs(30) {
                return available;
            }
        }
    }
    // A negative probe may only mean the audio service is temporarily down.
    let available = thread::spawn(|| {
        let Ok(_com) = ComScope::enter() else {
            return false;
        };
        activate_process_loopback(
            std::process::id(),
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
        )
        .and_then(WasapiStream::loopback)
        .is_ok()
    })
    .join()
    .unwrap_or(false);
    *cache.locked() = Some((Instant::now(), available));
    available
}

fn com_error(error: windows::core::Error) -> AppError {
    AppError::ServiceUnavailable(format!("WASAPI: {error}"))
}

/// COM for the thread it is created on, until it is dropped.
struct ComScope;

impl ComScope {
    fn enter() -> Result<Self, AppError> {
        // SAFETY: balanced by `CoUninitialize` in `drop`
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(com_error)?;
        Ok(Self)
    }
}

impl Drop for ComScope {
    fn drop(&mut self) {
        // SAFETY: this thread entered COM in `enter`
        unsafe { CoUninitialize() };
    }
}

/// The full image paths of the running processes, kept between snapshots:
/// a process is opened once instead of on every poll. An id that comes back
/// with another parent or executable belongs to a new process and is looked
/// up again.
#[derive(Default)]
struct ProcessImages {
    known: HashMap<u32, (u32, String, String)>,
}

impl ProcessImages {
    /// Every running process, for the trees of the applications.
    fn snapshot(&mut self) -> Vec<ProcessEntry> {
        let mut processes = Vec::new();
        let mut seen = HashMap::new();
        // Reuse a single path buffer across all processes instead of allocating
        // 64 KiB per process every poll cycle.
        let mut path_buffer = vec![0u16; 32768];
        // SAFETY: the snapshot handle is closed below; the entry size is set
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return processes;
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut found = Process32FirstW(snapshot, &mut entry).is_ok();
            while found {
                let pid = entry.th32ProcessID;
                let parent_pid = entry.th32ParentProcessID;
                let exe_file = wide_name(&entry.szExeFile);
                let image = match self.known.get(&pid) {
                    Some((parent, file, image)) if *parent == parent_pid && *file == exe_file => {
                        image.clone()
                    }
                    _ => process_image(pid, &mut path_buffer).unwrap_or_default(),
                };
                seen.insert(pid, (parent_pid, exe_file, image.clone()));
                processes.push(ProcessEntry {
                    pid,
                    parent_pid,
                    exe_name: image,
                });
                found = Process32NextW(snapshot, &mut entry).is_ok();
            }
            let _ = CloseHandle(snapshot);
        }
        self.known = seen;
        processes
    }
}

/// A zero-terminated UTF-16 name of a fixed buffer.
fn wide_name(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

/// Resolve an executable without falling back to an ambiguous basename.
fn process_image(pid: u32, buffer: &mut [u16]) -> Option<String> {
    // SAFETY: the process handle is closed after the query; the buffer stays valid.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut length = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

pub(super) fn has_device_loopback() -> bool {
    static CACHE: OnceLock<Mutex<Option<(Instant, bool)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.locked();
        if let Some((checked_at, available)) = *guard {
            let ttl = if available {
                Duration::from_secs(30)
            } else {
                Duration::from_secs(5)
            };
            if checked_at.elapsed() < ttl {
                return available;
            }
        }
    }
    let available = thread::spawn(|| {
        let Ok(_com) = ComScope::enter() else {
            return false;
        };
        render_devices().is_ok_and(|devices| {
            devices
                .values()
                .any(|device| device_stream(device, false).is_ok())
        })
    })
    .join()
    .unwrap_or(false);
    *cache.locked() = Some((Instant::now(), available));
    available
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivationHandler {
    done: Mutex<Option<mpsc::SyncSender<()>>>,
    // The asynchronous activation may outlive the caller's timeout.
    _params: Box<AUDIOCLIENT_ACTIVATION_PARAMS>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationHandler_Impl {
    fn ActivateCompleted(
        &self,
        _operation: Ref<IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        if let Some(done) = self.done.locked().take() {
            let _ = done.send(());
        }
        Ok(())
    }
}

struct PendingActivation {
    operation: IActivateAudioInterfaceAsyncOperation,
    finished: mpsc::Receiver<()>,
    deadline: Instant,
}

impl PendingActivation {
    fn client(&self) -> Result<IAudioClient, AppError> {
        let mut result = HRESULT(0);
        let mut interface = None;
        // SAFETY: the activation completed: its result can be read.
        unsafe {
            self.operation
                .GetActivateResult(&mut result, &mut interface)
        }
        .map_err(com_error)?;
        result.ok().map_err(com_error)?;
        interface
            .ok_or_else(|| AppError::ServiceUnavailable("No audio client was activated".into()))?
            .cast()
            .map_err(com_error)
    }

    fn poll(&self) -> Option<Result<IAudioClient, AppError>> {
        match self.finished.try_recv() {
            Ok(()) => Some(self.client()),
            Err(mpsc::TryRecvError::Empty) if Instant::now() < self.deadline => None,
            Err(_) => Some(Err(activation_timeout())),
        }
    }
}

fn activation_timeout() -> AppError {
    AppError::ServiceUnavailable("Process loopback did not activate".into())
}

/// Requests a client for the process tree of `pid`, or everything but it.
fn begin_process_loopback(
    pid: u32,
    mode: PROCESS_LOOPBACK_MODE,
) -> Result<PendingActivation, AppError> {
    let mut params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: mode,
            },
        },
    });
    // SAFETY: `ManuallyDrop` prevents `PROPVARIANT::drop` from calling
    // `PropVariantClear` -> `CoTaskMemFree` on the Rust-owned allocation.
    let variant = std::mem::ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: (&raw mut *params).cast(),
                    },
                },
            }),
        },
    });
    let (done, finished) = mpsc::sync_channel(1);
    let handler: IActivateAudioInterfaceCompletionHandler = ActivationHandler {
        done: Mutex::new(Some(done)),
        _params: params,
    }
    .into();
    // SAFETY: the handler owns the allocation referenced by the activation variant.
    let operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*variant),
            &handler,
        )
    }
    .map_err(com_error)?;
    Ok(PendingActivation {
        operation,
        finished,
        deadline: Instant::now() + ACTIVATION_TIMEOUT,
    })
}

fn activate_process_loopback(
    pid: u32,
    mode: PROCESS_LOOPBACK_MODE,
) -> Result<IAudioClient, AppError> {
    let pending = begin_process_loopback(pid, mode)?;
    pending
        .finished
        .recv_timeout(ACTIVATION_TIMEOUT)
        .map_err(|_| activation_timeout())?;
    pending.client()
}

/// A started capture stream, loopback or input: an event signals each buffer.
struct WasapiStream {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: HANDLE,
    sample_rate_hz: u32,
    channels: u16,
    scratch: Vec<f32>,
    next_device_frame: Option<u64>,
}

impl WasapiStream {
    /// Records what `client` plays: a render endpoint or a process tree.
    fn loopback(client: IAudioClient) -> Result<Self, AppError> {
        Self::start(
            client,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            LOOPBACK_RATE_HZ,
            LOOPBACK_CHANNELS,
        )
    }

    /// Records a capture endpoint: a microphone, resampled by the audio
    /// engine at its better quality.
    fn input(client: IAudioClient, sample_rate_hz: u32, channels: u16) -> Result<Self, AppError> {
        Self::start(
            client,
            AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            sample_rate_hz,
            channels,
        )
    }

    fn start(
        client: IAudioClient,
        mode_flags: u32,
        sample_rate_hz: u32,
        channels: u16,
    ) -> Result<Self, AppError> {
        let block_align = channels * 4;
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
            nChannels: channels,
            nSamplesPerSec: sample_rate_hz,
            nAvgBytesPerSec: sample_rate_hz * u32::from(block_align),
            nBlockAlign: block_align,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        // SAFETY: plain COM calls on a client this thread activated; the
        // event is closed in `drop`
        unsafe {
            client
                .Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    mode_flags
                        | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                        | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
                    BUFFER_DURATION,
                    0,
                    &format,
                    None,
                )
                .map_err(com_error)?;
            let capture = client.GetService().map_err(com_error)?;
            let event = CreateEventW(None, false, false, None).map_err(com_error)?;
            let stream = Self {
                capture,
                client,
                event,
                sample_rate_hz,
                channels,
                scratch: Vec::new(),
                next_device_frame: None,
            };
            stream
                .client
                .SetEventHandle(stream.event)
                .map_err(com_error)?;
            stream.client.Start().map_err(com_error)?;
            Ok(stream)
        }
    }

    /// Waits for the next buffer and hands its frames to `deliver`.
    fn read(
        &mut self,
        wait_ms: u32,
        mut deliver: impl FnMut(&[f32], Option<i128>),
    ) -> Result<(), AppError> {
        // SAFETY: the buffer is read within GetBuffer and ReleaseBuffer
        unsafe {
            match WaitForSingleObject(self.event, wait_ms) {
                WAIT_OBJECT_0 => {}
                WAIT_TIMEOUT => return Ok(()),
                _ => return Err(com_error(windows::core::Error::from_thread())),
            }
            loop {
                let packet = self.capture.GetNextPacketSize().map_err(com_error)?;
                if packet == 0 {
                    return Ok(());
                }
                let mut data = std::ptr::null_mut();
                let mut frames = 0;
                let mut flags = 0;
                let mut device_frame = 0;
                let mut qpc = 0;
                self.capture
                    .GetBuffer(
                        &mut data,
                        &mut frames,
                        &mut flags,
                        Some(&mut device_frame),
                        Some(&mut qpc),
                    )
                    .map_err(com_error)?;
                let has_timestamp = flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0;
                if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 {
                    let missing = self
                        .next_device_frame
                        .filter(|_| has_timestamp)
                        .map_or(0, |next| device_frame.saturating_sub(next));
                    log::warn!("WASAPI reported an audio discontinuity ({missing} measurable missing frames)");
                    if missing > u64::from(self.sample_rate_hz) * 5 {
                        self.capture.ReleaseBuffer(frames).map_err(com_error)?;
                        return Err(AppError::ServiceUnavailable(
                            "The WASAPI capture clock jumped".into(),
                        ));
                    }
                    let channels = usize::from(self.channels);
                    let mut remaining = missing as usize;
                    while remaining > 0 {
                        let chunk = remaining.min(self.sample_rate_hz as usize / 10);
                        self.scratch.clear();
                        self.scratch.resize(chunk * channels, 0.0);
                        deliver(&self.scratch, None);
                        remaining -= chunk;
                    }
                }
                self.next_device_frame =
                    has_timestamp.then(|| device_frame.saturating_add(u64::from(frames)));
                let pts = (has_timestamp && qpc != 0).then(|| i128::from(qpc) * 100);
                let samples = frames as usize * usize::from(self.channels);
                // AUDCLNT_BUFFERFLAGS_SILENT: the data is to be read as silence
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                    self.scratch.clear();
                    self.scratch.resize(samples, 0.0);
                    deliver(&self.scratch, pts);
                } else if data.cast::<f32>().is_aligned() {
                    deliver(std::slice::from_raw_parts(data.cast::<f32>(), samples), pts);
                } else {
                    let bytes = std::slice::from_raw_parts(data.cast::<u8>(), samples * 4);
                    self.scratch.clear();
                    self.scratch.extend(
                        bytes.chunks_exact(4).map(|chunk| {
                            f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
                        }),
                    );
                    deliver(&self.scratch, pts);
                }
                self.capture.ReleaseBuffer(frames).map_err(com_error)?;
            }
        }
    }
}

impl Drop for WasapiStream {
    fn drop(&mut self) {
        // SAFETY: the client was started and the event created in `start`
        unsafe {
            let _ = self.client.Stop();
            let _ = CloseHandle(self.event);
        }
    }
}

/// The handle of a capture thread; dropping it ends the capture.
pub(super) struct CaptureThread {
    quit: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for CaptureThread {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            join_within(thread, Duration::from_secs(1), "WASAPI audio");
        }
    }
}

/// Starts recording a playback source.
pub(super) fn open_playback(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureThread>, AppError> {
    let target = match source {
        CaptureSource::Application { app_id } if has_process_loopback() => {
            Target::Application(app_id.clone())
        }
        CaptureSource::Application { .. } => {
            return Err(AppError::ServiceUnavailable(
                "Process loopback is unavailable on this Windows system".into(),
            ))
        }
        _ if has_process_loopback() => Target::SystemExcludingSelf,
        _ => Target::SystemEndpoints,
    };
    let mut context = StreamContext::new(stop_flag, LOOPBACK_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
    context.fills_gaps = true;
    context.failure_kind = CaptureFailureKind::Playback;
    spawn_capture(target, context)
}

/// Starts recording the microphone with the endpoint id `microphone_id`, or
/// the default one, followed as it changes, when it is `None`.
pub(super) fn open_microphone(
    microphone_id: Option<&str>,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureThread>, AppError> {
    let endpoint = match microphone_id {
        Some(id) => Endpoint::Input(id.to_owned()),
        None => Endpoint::DefaultInput,
    };
    let context = StreamContext::new(stop_flag, LOOPBACK_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
    spawn_capture(Target::Device(endpoint), context)
}

fn spawn_capture(
    target: Target,
    context: StreamContext,
) -> Result<OpenedCapture<CaptureThread>, AppError> {
    let shared = SharedContext::of(&context);
    let quit = Arc::new(AtomicBool::new(false));
    let thread_quit = Arc::clone(&quit);
    let (setup_tx, setup_rx) = mpsc::sync_channel(1);
    let thread = thread::Builder::new()
        .name("tyco-wasapi-capture".into())
        .spawn(move || run_capture(target, shared, &thread_quit, &setup_tx))
        .map_err(|error| AppError::Failed(format!("cannot start the capture thread: {error}")))?;
    let handle = CaptureThread {
        quit,
        thread: Some(thread),
    };
    let deadline = Instant::now() + ACTIVATION_TIMEOUT * 2;
    loop {
        if context.stop_flag.load(Ordering::SeqCst) {
            return Err(AppError::Stale("WASAPI capture setup was cancelled".into()));
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        match setup_rx.recv_timeout(remaining.min(Duration::from_millis(20))) {
            Ok(result) => {
                result?;
                return Ok(OpenedCapture {
                    stream: handle,
                    context,
                    output_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                });
            }
            Err(mpsc::RecvTimeoutError::Timeout) if !remaining.is_zero() => {}
            Err(_) => {
                return Err(AppError::ServiceUnavailable(
                    "The audio capture did not start in time".into(),
                ))
            }
        }
    }
}

enum Target {
    Application(String),
    SystemExcludingSelf,
    SystemEndpoints,
    Device(Endpoint),
}

/// The endpoint a device capture records.
#[derive(Clone, Debug, PartialEq)]
enum Endpoint {
    /// The default microphone, followed as it changes.
    DefaultInput,
    /// One microphone by its endpoint id.
    Input(String),
}

fn device_enumerator() -> Result<IMMDeviceEnumerator, AppError> {
    // SAFETY: the caller has entered COM
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.map_err(com_error)
}

/// The endpoint id of `device`, which stays the same between runs.
fn endpoint_id(device: &IMMDevice) -> Result<String, AppError> {
    // SAFETY: the caller has entered COM; GetId allocates with CoTaskMemAlloc.
    unsafe {
        let raw_id = device.GetId().map_err(com_error)?;
        let id = raw_id.to_string();
        CoTaskMemFree(Some(raw_id.0.cast()));
        id.map_err(|error| AppError::Failed(format!("Invalid audio device id: {error}")))
    }
}

fn default_device(
    enumerator: &IMMDeviceEnumerator,
    flow: EDataFlow,
) -> Result<(String, IMMDevice), AppError> {
    // SAFETY: the caller has entered COM
    let device =
        unsafe { enumerator.GetDefaultAudioEndpoint(flow, eConsole) }.map_err(com_error)?;
    Ok((endpoint_id(&device)?, device))
}

fn render_devices() -> Result<HashMap<String, IMMDevice>, AppError> {
    let enumerator = device_enumerator()?;
    let mut devices = HashMap::new();
    // SAFETY: the caller entered COM on this thread.
    unsafe {
        let collection = enumerator
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .map_err(com_error)?;
        for index in 0..collection.GetCount().map_err(com_error)? {
            if let Ok(device) = collection.Item(index) {
                if let Ok(id) = endpoint_id(&device) {
                    devices.insert(id, device);
                }
            }
        }
    }
    Ok(devices)
}

/// The microphone with the endpoint id `id` while it is plugged in.
fn input_device(id: &str) -> Result<IMMDevice, AppError> {
    let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: the caller has entered COM; `wide` is null-terminated and
    // outlives the call
    unsafe {
        let device = device_enumerator()?
            .GetDevice(PCWSTR(wide.as_ptr()))
            .map_err(com_error)?;
        if device.GetState().map_err(com_error)? != DEVICE_STATE_ACTIVE {
            return Err(AppError::ServiceUnavailable(format!(
                "The selected microphone is not connected: {id}"
            )));
        }
        Ok(device)
    }
}

/// The name the sound settings show for `device`.
fn friendly_name(device: &IMMDevice) -> Option<String> {
    // SAFETY: the caller has entered COM; the variant is cleared and the
    // string freed once read
    unsafe {
        let store = device.OpenPropertyStore(STGM_READ).ok()?;
        let mut value = store.GetValue(&FRIENDLY_NAME_KEY).ok()?;
        let text = PropVariantToStringAlloc(&value);
        let _ = PropVariantClear(&mut value);
        let text = text.ok()?;
        let name = text.to_string().ok();
        CoTaskMemFree(Some(text.0.cast()));
        name
    }
}

/// Lists the connected microphones by their endpoint ids, the default one
/// first.
pub(super) fn list_microphones() -> Result<Vec<AudioInputDevice>, AppError> {
    thread::spawn(|| -> Result<Vec<AudioInputDevice>, AppError> {
        let _com = ComScope::enter()?;
        let enumerator = device_enumerator()?;
        let mut devices = Vec::new();
        // SAFETY: plain COM calls on this thread, which entered COM
        unsafe {
            let collection = enumerator
                .EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
                .map_err(com_error)?;
            for index in 0..collection.GetCount().map_err(com_error)? {
                let Ok(device) = collection.Item(index) else {
                    continue;
                };
                let Ok(id) = endpoint_id(&device) else {
                    continue;
                };
                let label = friendly_name(&device).unwrap_or_default();
                devices.push((id, label));
            }
        }
        let default_id = default_device(&enumerator, eCapture).ok().map(|(id, _)| id);
        Ok(super::microphone::collect_input_devices(
            devices,
            default_id.as_deref(),
        ))
    })
    .join()
    .map_err(|_| AppError::Failed("The microphone list failed".into()))?
}

/// Resolves `endpoint` and starts recording it.
fn open_endpoint(endpoint: &Endpoint) -> Result<(String, WasapiStream), AppError> {
    let (id, device) = match endpoint {
        Endpoint::DefaultInput => default_device(&device_enumerator()?, eCapture)?,
        Endpoint::Input(id) => (id.clone(), input_device(id)?),
    };
    let stream = device_stream(&device, true)?;
    Ok((id, stream))
}

/// The id of the current default endpoint, when `endpoint` follows one.
fn current_default_id(endpoint: &Endpoint) -> Option<Result<String, AppError>> {
    matches!(endpoint, Endpoint::DefaultInput).then(|| {
        device_enumerator()
            .and_then(|enumerator| default_device(&enumerator, eCapture).map(|(id, _)| id))
    })
}

fn device_stream(device: &IMMDevice, is_input: bool) -> Result<WasapiStream, AppError> {
    if is_input {
        // Prefer mono at the target speech rate so Windows avoids upmixing a
        // mono mic to 48 kHz stereo only for us to downmix/downsample back.
        let speech_client =
            // SAFETY: plain COM calls on this capture thread.
            unsafe { device.Activate::<IAudioClient>(CLSCTX_ALL, None) }.map_err(com_error)?;
        if let Ok(stream) = WasapiStream::input(speech_client, TARGET_SAMPLE_RATE_HZ, 1) {
            return Ok(stream);
        }
        let fallback_client =
            // SAFETY: plain COM calls on this capture thread.
            unsafe { device.Activate::<IAudioClient>(CLSCTX_ALL, None) }.map_err(com_error)?;
        WasapiStream::input(fallback_client, LOOPBACK_RATE_HZ, LOOPBACK_CHANNELS)
    } else {
        // SAFETY: plain COM calls on this capture thread.
        let client =
            unsafe { device.Activate::<IAudioClient>(CLSCTX_ALL, None) }.map_err(com_error)?;
        WasapiStream::loopback(client)
    }
}

fn microphone_converter(stream: &WasapiStream) -> FrameConverter {
    FrameConverter::microphone(
        stream.sample_rate_hz,
        TARGET_SAMPLE_RATE_HZ,
        usize::from(stream.channels),
    )
}

/// Retries reopening `endpoint` briefly on transient device transitions (such
/// as Bluetooth A2DP/HFP profile switches or wake from sleep).
fn reopen_endpoint(
    endpoint: &Endpoint,
    quit: &AtomicBool,
) -> Result<(String, WasapiStream), AppError> {
    let mut last_error = None;
    for attempt in 0..5 {
        if attempt > 0 {
            if quit.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(200));
        }
        match open_endpoint(endpoint) {
            Ok(opened) => return Ok(opened),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| AppError::ServiceUnavailable("Audio endpoint lost".into())))
}

/// Records `endpoint`. A default one is reopened when the default changes
/// or its device disappears. A chosen microphone is that one alone: missing,
/// it does not start, and removed, it ends the capture instead of moving to
/// another microphone, such as a Bluetooth headset the user chose against.
fn run_device_capture(
    endpoint: Endpoint,
    context: &StreamContext,
    quit: &AtomicBool,
    setup_tx: &mpsc::SyncSender<Result<(), AppError>>,
) {
    let opened = open_endpoint(&endpoint);
    let (mut id, mut stream) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            let _ = setup_tx.send(Err(error));
            return;
        }
    };
    let _ = setup_tx.send(Ok(()));
    let mut converter = microphone_converter(&stream);
    let mut checked = Instant::now();
    while !quit.load(Ordering::SeqCst) {
        if checked.elapsed() >= APP_CHECK_INTERVAL {
            checked = Instant::now();
            match current_default_id(&endpoint) {
                Some(Ok(next_id)) if next_id != id => match reopen_endpoint(&endpoint, quit) {
                    Ok((next_id, next)) => {
                        converter = microphone_converter(&next);
                        stream = next;
                        id = next_id;
                    }
                    Err(error) => {
                        *context.stream_error.locked() = Some(error.to_string());
                        return;
                    }
                },
                Some(Err(_)) => match reopen_endpoint(&endpoint, quit) {
                    Ok((next_id, next)) => {
                        converter = microphone_converter(&next);
                        stream = next;
                        id = next_id;
                    }
                    Err(error) => {
                        *context.stream_error.locked() = Some(error.to_string());
                        return;
                    }
                },
                _ => {}
            }
        }
        if let Err(error) = stream.read(WAIT_INTERVAL_MS, |frames, pts| {
            converter.deliver(context, frames, pts)
        }) {
            // An endpoint can disappear before the next default-device poll or
            // during a Bluetooth profile switch; retry briefly before failing.
            match reopen_endpoint(&endpoint, quit) {
                Ok((next_id, next)) => {
                    converter = microphone_converter(&next);
                    id = next_id;
                    stream = next;
                }
                Err(_) => {
                    *context.stream_error.locked() = Some(error.to_string());
                    return;
                }
            }
        }
    }
}

/// The parts of `StreamContext` the capture thread writes to.
struct SharedContext {
    context: StreamContext,
}

impl SharedContext {
    fn of(context: &StreamContext) -> Self {
        Self {
            context: StreamContext {
                pending_timestamp_ns: Arc::clone(&context.pending_timestamp_ns),
                pending_samples: Arc::clone(&context.pending_samples),
                missed_input_samples: Arc::clone(&context.missed_input_samples),
                stream_error: Arc::clone(&context.stream_error),
                recoverable_error: Arc::clone(&context.recoverable_error),
                microphone_error: Arc::clone(&context.microphone_error),
                current_level: Arc::clone(&context.current_level),
                callback_count: Arc::clone(&context.callback_count),
                stop_flag: Arc::clone(&context.stop_flag),
                device_sample_rate_hz: context.device_sample_rate_hz,
                output_sample_rate_hz: context.output_sample_rate_hz,
                fills_gaps: context.fills_gaps,
                allows_idle: context.allows_idle,
                channel_count: context.channel_count,
                status: Arc::clone(&context.status),
                unprocessed_samples: context.unprocessed_samples.clone(),
                failure_kind: context.failure_kind,
                stream_error_kind: Arc::clone(&context.stream_error_kind),
                microphone_restored: Arc::clone(&context.microphone_restored),
            },
        }
    }
}

fn run_capture(
    target: Target,
    shared: SharedContext,
    quit: &AtomicBool,
    setup_tx: &mpsc::SyncSender<Result<(), AppError>>,
) {
    let _com = match ComScope::enter() {
        Ok(com) => com,
        Err(error) => {
            let _ = setup_tx.send(Err(error));
            return;
        }
    };
    let context = &shared.context;
    match target {
        Target::Device(endpoint) => run_device_capture(endpoint, context, quit, setup_tx),
        Target::SystemExcludingSelf => run_system_excluding_self(context, quit, setup_tx),
        Target::SystemEndpoints => run_system_endpoints(context, quit, setup_tx),
        Target::Application(app_id) => {
            context.status.locked().is_waiting = true;
            let _ = setup_tx.send(Ok(()));
            run_application_capture(&app_id, context, quit);
        }
    }
}

fn reopen_system_excluding_self(quit: &AtomicBool) -> Result<WasapiStream, AppError> {
    let mut last_error = None;
    for attempt in 0..5 {
        if attempt > 0 {
            if quit.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_millis(200));
        }
        match activate_process_loopback(
            std::process::id(),
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
        )
        .and_then(WasapiStream::loopback)
        {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| AppError::ServiceUnavailable("System loopback lost".into())))
}

/// Captures system playback while excluding TyCo's own process tree so the
/// app's own sounds/playback are not captured back into the dialog. Falls back
/// to render endpoint loopback if process loopback activation fails.
fn run_system_excluding_self(
    context: &StreamContext,
    quit: &AtomicBool,
    setup_tx: &mpsc::SyncSender<Result<(), AppError>>,
) {
    let stream = activate_process_loopback(
        std::process::id(),
        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    )
    .and_then(WasapiStream::loopback);
    let mut stream = match stream {
        Ok(stream) => stream,
        Err(error) => {
            log::warn!(
                "Process-excluding system loopback failed ({error}); falling back to render endpoint loopback"
            );
            return run_system_endpoints(context, quit, setup_tx);
        }
    };
    let _ = setup_tx.send(Ok(()));
    let mut converter = FrameConverter::new(
        stream.sample_rate_hz,
        TARGET_SAMPLE_RATE_HZ,
        usize::from(stream.channels),
    );
    while !quit.load(Ordering::SeqCst) {
        if let Err(error) = stream.read(WAIT_INTERVAL_MS, |frames, pts| {
            converter.deliver(context, frames, pts)
        }) {
            log::warn!("Process-excluding system loopback read failed, reopening: {error}");
            match reopen_system_excluding_self(quit) {
                Ok(next) => {
                    converter = FrameConverter::new(
                        next.sample_rate_hz,
                        TARGET_SAMPLE_RATE_HZ,
                        usize::from(next.channels),
                    );
                    stream = next;
                }
                Err(_) => {
                    *context.stream_error.locked() = Some(error.to_string());
                    return;
                }
            }
        }
    }
}

/// How often an endpoint may fail before it is left out while present.
const MAX_ENDPOINT_ATTEMPTS: u8 = 6;

struct RenderCapture {
    mixer_id: u32,
    stream: WasapiStream,
    converter: FrameConverter,
    context: StreamContext,
}

/// Compatible loopback for Windows without process loopback. Follow all
/// active render endpoints, including those selected per application.
fn run_system_endpoints(
    context: &StreamContext,
    quit: &AtomicBool,
    setup_tx: &mpsc::SyncSender<Result<(), AppError>>,
) {
    let mut captures = HashMap::<String, RenderCapture>::new();
    let mut failed_attempts = HashMap::<String, u8>::new();
    let mut mixer = StreamMixer::new(u64::from(TARGET_SAMPLE_RATE_HZ) / 5).unclipped();
    let mut output = FrameConverter::new(TARGET_SAMPLE_RATE_HZ, TARGET_SAMPLE_RATE_HZ, 1);
    let mut next_id = 0;
    let mut last_check: Option<Instant> = None;
    let mut last_audio: Option<Instant> = None;
    while !quit.load(Ordering::SeqCst) {
        if last_check.is_none_or(|checked| checked.elapsed() >= APP_CHECK_INTERVAL) {
            let devices = match render_devices() {
                Ok(devices) => devices,
                Err(error) => {
                    if last_check.is_none() {
                        let _ = setup_tx.send(Err(error));
                    } else {
                        *context.stream_error.locked() = Some(error.to_string());
                    }
                    return;
                }
            };
            captures.retain(|id, capture| {
                let present = devices.contains_key(id);
                if !present {
                    mixer.remove_stream(capture.mixer_id);
                }
                present
            });
            failed_attempts.retain(|id, _| devices.contains_key(id));
            for (id, device) in devices {
                if quit.load(Ordering::SeqCst) {
                    return;
                }
                // an endpoint that keeps failing is left out while present
                if captures.contains_key(&id)
                    || failed_attempts
                        .get(&id)
                        .is_some_and(|&count| count >= MAX_ENDPOINT_ATTEMPTS)
                {
                    continue;
                }
                match device_stream(&device, false) {
                    Ok(stream) => {
                        let converter = FrameConverter::new(
                            stream.sample_rate_hz,
                            TARGET_SAMPLE_RATE_HZ,
                            usize::from(stream.channels),
                        );
                        mixer.add_stream(next_id);
                        captures.insert(
                            id,
                            RenderCapture {
                                mixer_id: next_id,
                                stream,
                                converter,
                                context: StreamContext::new(
                                    &context.stop_flag,
                                    TARGET_SAMPLE_RATE_HZ,
                                    TARGET_SAMPLE_RATE_HZ,
                                ),
                            },
                        );
                        next_id += 1;
                    }
                    Err(error) => {
                        log::warn!("Could not open WASAPI render endpoint {id}: {error}");
                        *failed_attempts.entry(id).or_default() += 1;
                    }
                }
            }
            if last_check.is_none() {
                if captures.is_empty() {
                    let _ = setup_tx.send(Err(AppError::ServiceUnavailable(
                        "No Windows playback endpoint could be captured".into(),
                    )));
                    return;
                }
                let _ = setup_tx.send(Ok(()));
            }
            last_check = Some(Instant::now());
        }
        captures.retain(|id, capture| {
            let mut has_audio = false;
            let result = capture.stream.read(0, |frames, pts| {
                capture.converter.deliver(&capture.context, frames, pts);
                let (samples, pts) = capture.context.take_timed_input();
                has_audio |= !samples.is_empty();
                mixer.push_timed(capture.mixer_id, &samples, pts, TARGET_SAMPLE_RATE_HZ);
            });
            if has_audio {
                last_audio = Some(Instant::now());
            }
            if let Err(error) = result {
                log::warn!("WASAPI render endpoint {id} stopped: {error}");
                *failed_attempts.entry(id.clone()).or_default() += 1;
                mixer.remove_stream(capture.mixer_id);
                false
            } else {
                if has_audio {
                    failed_attempts.remove(id);
                }
                true
            }
        });
        if last_audio.is_some_and(|last| last.elapsed() >= Duration::from_millis(60)) {
            last_audio = None;
            let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
            output.deliver(context, &mixer.flush(), pts);
        } else {
            let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
            output.deliver(context, &mixer.drain(), pts);
        }
        context.status.locked().is_partial = !captures.is_empty() && !failed_attempts.is_empty();
        // one broken endpoint does not end the capture: only none working
        if captures.is_empty()
            && !failed_attempts.is_empty()
            && failed_attempts
                .values()
                .all(|&count| count >= MAX_ENDPOINT_ATTEMPTS)
        {
            *context.stream_error.locked() =
                Some("WASAPI could not capture any playback endpoint".into());
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let pts = mixer.output_timestamp_ns(TARGET_SAMPLE_RATE_HZ);
    output.deliver(context, &mixer.finish(), pts);
}

/// How long a process tree whose loopback failed waits before it is tried
/// again, at first and at most.
const APP_RETRY_DELAY: Duration = Duration::from_millis(500);
const MAX_APP_RETRY_DELAY: Duration = Duration::from_secs(10);

/// Schedules the next attempt at the loopback of tree `pid`, later each
/// time it fails again.
fn fail_tree(retries: &mut HashMap<u32, (Instant, Duration)>, pid: u32) {
    let delay = retries.get(&pid).map_or(APP_RETRY_DELAY, |(_, delay)| {
        (*delay * 2).min(MAX_APP_RETRY_DELAY)
    });
    retries.insert(pid, (Instant::now() + delay, delay));
}

/// Records the tree of `app_id` while it runs: waits for it to start and
/// reports when it quits, see `SourceStatus`.
fn run_application_capture(app_id: &str, context: &StreamContext, quit: &AtomicBool) {
    let sessions = match SessionMeter::new() {
        Ok(sessions) => sessions,
        Err(error) => {
            *context.stream_error.locked() = Some(error.to_string());
            return;
        }
    };
    let mut recordings: HashMap<u32, WasapiStream> = HashMap::new();
    let mut activations: HashMap<u32, PendingActivation> = HashMap::new();
    let mut mixer = StreamMixer::new(u64::from(LOOPBACK_RATE_HZ) / 5);
    let mut converter = FrameConverter::new(LOOPBACK_RATE_HZ, TARGET_SAMPLE_RATE_HZ, 1);
    let channels = usize::from(LOOPBACK_CHANNELS);
    let mut downmix = ChannelDownmix::new(channels);
    let mut mono = Vec::new();
    let mut has_seen = false;
    let mut images = ProcessImages::default();
    // trees whose loopback failed: when to try again, and the next delay
    let mut retries: HashMap<u32, (Instant, Duration)> = HashMap::new();
    let mut last_check: Option<Instant> = None;
    while !quit.load(Ordering::SeqCst) {
        if last_check.is_none_or(|checked| checked.elapsed() >= APP_CHECK_INTERVAL) {
            last_check = Some(Instant::now());
            let processes = images.snapshot();
            let roots = app_roots(&processes, app_id);
            recordings.retain(|pid, _| {
                if roots.contains(pid) {
                    true
                } else {
                    mixer.remove_stream(*pid);
                    false
                }
            });
            if roots.is_empty() {
                if has_seen {
                    context.status.locked().is_lost = true;
                }
                has_seen = false;
            } else {
                has_seen = true;
            }
            activations.retain(|pid, _| roots.contains(pid));
            retries.retain(|pid, _| roots.contains(pid));
            for root in roots {
                if recordings.contains_key(&root)
                    || retries
                        .get(&root)
                        .is_some_and(|(at, _)| Instant::now() < *at)
                {
                    continue;
                }
                if let std::collections::hash_map::Entry::Vacant(entry) = activations.entry(root) {
                    match begin_process_loopback(
                        root,
                        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
                    ) {
                        Ok(activation) => {
                            entry.insert(activation);
                        }
                        Err(error) => {
                            log::warn!(
                                "Could not request process loopback for {app_id} (pid {root}): {error}"
                            );
                            fail_tree(&mut retries, root);
                        }
                    }
                }
            }
            match sessions.active_pids() {
                Ok(pids) => {
                    context.status.locked().is_waiting = !pids.into_iter().any(|pid| {
                        recordings
                            .keys()
                            .any(|root| is_in_tree(&processes, pid, *root))
                    })
                }
                Err(error) => {
                    *context.stream_error.locked() = Some(error.to_string());
                    return;
                }
            }
        }
        activations.retain(|&pid, activation| {
            let Some(result) = activation.poll() else {
                return true;
            };
            match result.and_then(WasapiStream::loopback) {
                Ok(stream) => {
                    recordings.insert(pid, stream);
                    mixer.add_stream(pid);
                }
                Err(error) => {
                    log::warn!(
                        "Could not activate process loopback for {app_id} (pid {pid}): {error}"
                    );
                    fail_tree(&mut retries, pid);
                }
            }
            false
        });
        let mut failed_pids = Vec::new();
        for (&pid, stream) in &mut recordings {
            // Poll every tree without a per-tree wait, so a silent instance
            // cannot make another instance overrun its 200 ms capture buffer.
            if let Err(error) = stream.read(0, |frames, pts| {
                downmix.prepare(frames);
                mono.clear();
                mono.extend(
                    frames
                        .chunks_exact(channels)
                        .map(|frame| downmix.frame(frame)),
                );
                mixer.push_timed(pid, &mono, pts, LOOPBACK_RATE_HZ);
            }) {
                // Drop and re-activate on the next poll (e.g. after a device
                // switch or when one process of the app exits).
                log::warn!("Process loopback stream for {app_id} (pid {pid}) failed, will re-check: {error}");
                failed_pids.push(pid);
            }
        }
        for pid in failed_pids {
            recordings.remove(&pid);
            mixer.remove_stream(pid);
            // tried again after a delay that grows while it keeps failing
            fail_tree(&mut retries, pid);
        }
        context.status.locked().is_partial =
            !recordings.is_empty() && retries.keys().any(|pid| !recordings.contains_key(pid));
        let pts = mixer.output_timestamp_ns(LOOPBACK_RATE_HZ);
        converter.deliver(context, &mixer.drain(), pts);
        thread::sleep(Duration::from_millis(10));
    }
    let pts = mixer.output_timestamp_ns(LOOPBACK_RATE_HZ);
    converter.deliver(context, &mixer.finish(), pts);
}

/// All active render endpoints, re-enumerated on each poll to follow routing
/// changes and newly attached devices without keeping stale session managers.
struct SessionMeter {
    enumerator: IMMDeviceEnumerator,
}

struct ActiveSession {
    pid: u32,
    peak: f32,
}

impl SessionMeter {
    fn new() -> Result<Self, AppError> {
        // SAFETY: the caller has entered COM on this thread.
        let enumerator = unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
            .map_err(com_error)?;
        Ok(Self { enumerator })
    }

    fn active_sessions(&self) -> Result<Vec<ActiveSession>, AppError> {
        let mut sessions = Vec::new();
        // SAFETY: these interfaces belong to the current COM thread.
        unsafe {
            let devices = self
                .enumerator
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                .map_err(com_error)?;
            for index in 0..devices.GetCount().map_err(com_error)? {
                let device = devices.Item(index).map_err(com_error)?;
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                    continue;
                };
                let Ok(list) = manager.GetSessionEnumerator() else {
                    continue;
                };
                for index in 0..list.GetCount().unwrap_or(0) {
                    let Ok(control) = list.GetSession(index) else {
                        continue;
                    };
                    if control.GetState().ok() != Some(AudioSessionStateActive) {
                        continue;
                    }
                    let Ok(control) = control.cast::<IAudioSessionControl2>() else {
                        continue;
                    };
                    if control.IsSystemSoundsSession() == HRESULT(0) {
                        continue;
                    }
                    let Ok(pid) = control.GetProcessId() else {
                        continue;
                    };
                    let peak = control
                        .cast::<IAudioMeterInformation>()
                        .and_then(|meter| meter.GetPeakValue())
                        .unwrap_or(0.0);
                    sessions.push(ActiveSession { pid, peak });
                }
            }
        }
        Ok(sessions)
    }

    fn active_pids(&self) -> Result<Vec<u32>, AppError> {
        Ok(self
            .active_sessions()?
            .into_iter()
            .map(|session| session.pid)
            .collect())
    }
}

/// The applications of the active sessions, by the root of their tree.
fn playing_apps(
    sessions: &[ActiveSession],
    processes: &[ProcessEntry],
    own_pid: u32,
) -> Vec<AudioApp> {
    let mut apps: Vec<AudioApp> = Vec::new();
    for session in sessions {
        if is_in_tree(processes, session.pid, own_pid) {
            continue;
        }
        let Some(root) = app_root(processes, session.pid) else {
            continue;
        };
        match apps
            .iter_mut()
            .find(|app| app.id.eq_ignore_ascii_case(&root.exe_name))
        {
            Some(app) => app.level = app.level.max(session.peak.clamp(0.0, 1.0)),
            None => apps.push(AudioApp {
                id: root.exe_name.clone(),
                label: app_label(&root.exe_name),
                icon_name: None,
                level: session.peak.clamp(0.0, 1.0),
            }),
        }
    }
    apps.sort_by_key(|app| app.label.to_lowercase());
    apps
}

/// Reports the applications that play sound, with their levels, until the
/// returned handle is dropped or `on_change` returns `false`.
pub(super) fn watch_apps(
    on_change: Box<dyn Fn(Vec<AudioApp>) -> bool + Send>,
) -> Result<AppsWatch, AppError> {
    let quit = Arc::new(AtomicBool::new(false));
    let thread_quit = Arc::clone(&quit);
    let (setup_tx, setup_rx) = mpsc::sync_channel::<Result<(), AppError>>(1);
    let thread = thread::Builder::new()
        .name("tyco-wasapi-apps".into())
        .spawn(move || {
            let meter = ComScope::enter().and_then(|com| Ok((com, SessionMeter::new()?)));
            let (_com, meter) = match meter {
                Ok(meter) => meter,
                Err(error) => {
                    let _ = setup_tx.send(Err(error));
                    return;
                }
            };
            let _ = setup_tx.send(Ok(()));
            let mut last: Option<Vec<AudioApp>> = None;
            let mut images = ProcessImages::default();
            while !thread_quit.load(Ordering::SeqCst) {
                let sessions = match meter.active_sessions() {
                    Ok(sessions) => sessions,
                    Err(error) => {
                        log::warn!("Could not enumerate audio sessions: {error}");
                        Vec::new()
                    }
                };
                let apps = playing_apps(&sessions, &images.snapshot(), std::process::id());
                if last.as_ref() != Some(&apps) {
                    if !on_change(apps.clone()) {
                        break;
                    }
                    last = Some(apps);
                }
                thread::sleep(APPS_EMIT_INTERVAL);
            }
        })
        .map_err(|error| AppError::Failed(format!("cannot start the apps thread: {error}")))?;
    let watch = AppsWatch {
        _thread: CaptureThread {
            quit,
            thread: Some(thread),
        },
    };
    match setup_rx.recv_timeout(ACTIVATION_TIMEOUT) {
        Ok(Ok(())) => Ok(watch),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(AppError::ServiceUnavailable(
            "The audio sessions did not answer in time".into(),
        )),
    }
}

/// Watches the applications; dropping it stops watching.
pub(super) struct AppsWatch {
    _thread: CaptureThread,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires a Windows render endpoint and an independent tone player"]
    fn integration_captures_timestamped_system_audio() {
        assert!(
            std::env::var_os("TYCO_TEST_WASAPI").is_some(),
            "Run with a Windows render endpoint and a tone playing in a separate process"
        );
        assert!(
            has_process_loopback(),
            "The fixture requires process loopback"
        );
        let stop = Arc::new(AtomicBool::new(false));
        let system = open_playback(&CaptureSource::SystemMix, &stop).unwrap();
        let endpoint_context = StreamContext::new(&stop, LOOPBACK_RATE_HZ, TARGET_SAMPLE_RATE_HZ);
        let endpoints = spawn_capture(Target::SystemEndpoints, endpoint_context).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut system_samples = 0;
        let mut endpoint_samples = 0;
        loop {
            for (capture, count) in [
                (&system, &mut system_samples),
                (&endpoints, &mut endpoint_samples),
            ] {
                let (samples, timestamp) = capture.context.take_timed_input();
                if timestamp.is_some() {
                    *count += samples.iter().filter(|sample| sample.abs() >= 0.01).count();
                }
            }
            if (system_samples > 8_000 && endpoint_samples > 8_000) || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            system_samples > 8_000,
            "Timestamped system samples: {system_samples}"
        );
        assert!(
            endpoint_samples > 8_000,
            "Timestamped endpoint samples: {endpoint_samples}"
        );
    }

    #[test]
    fn groups_render_sessions_by_application_and_excludes_tyco() {
        let process = |pid, parent_pid, path: &str| ProcessEntry {
            pid,
            parent_pid,
            exe_name: path.into(),
        };
        let processes = [
            process(1, 0, r"C:\Player\player.exe"),
            process(2, 1, r"C:\Player\helper.exe"),
            process(3, 0, r"C:\Tyco\tyco.exe"),
            process(4, 3, r"C:\Other\renderer.exe"),
        ];
        let sessions = [
            ActiveSession { pid: 1, peak: 0.25 },
            ActiveSession { pid: 2, peak: 1.5 },
            ActiveSession { pid: 4, peak: 0.75 },
            ActiveSession {
                pid: 999,
                peak: 0.5,
            },
        ];
        let apps = playing_apps(&sessions, &processes, 3);
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].id, processes[0].exe_name);
        assert_eq!(apps[0].level, 1.0);
    }

    #[test]
    fn decodes_a_fixed_wide_name_through_the_first_nul() {
        assert_eq!(wide_name(&[0x03a9, 0, 0x0041]), "Ω");
        assert_eq!(wide_name(&[0xd800]), "�");
        assert!(wide_name(&[]).is_empty());
    }

    #[test]
    fn failed_application_trees_back_off_independently() {
        let mut retries = HashMap::new();
        fail_tree(&mut retries, 1);
        assert_eq!(retries[&1].1, APP_RETRY_DELAY);
        for _ in 0..32 {
            fail_tree(&mut retries, 1);
        }
        fail_tree(&mut retries, 2);
        assert_eq!(retries[&1].1, MAX_APP_RETRY_DELAY);
        assert_eq!(retries[&2].1, APP_RETRY_DELAY);
    }
}
