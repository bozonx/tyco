//! Streams seekable recordings to the webview media player.
//! Only this app's unguessable URL prefix grants access to finished
//! dialog recordings, and the listener is bound to the IPv4 loopback address.
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty, StreamBody};
use hyper::body::{Bytes, Frame, Incoming};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::{OnceCell, Semaphore};

use super::{
    base_response, header, parse_range, recording_target, recordings, AppError, Method,
    RecordingDirs, Request, Response, StatusCode, RECORDING_TYPE,
};

const MAX_CONNECTIONS: usize = 8;
const READ_BYTES: usize = 64 * 1024;
const MEDIA_PATH: &str = "tyco-call-recording";

type MediaBody = UnsyncBoxBody<Bytes, std::io::Error>;

struct LocalAddress {
    host: String,
    prefix: String,
}

static ADDRESS: OnceCell<Arc<LocalAddress>> = OnceCell::const_new();

pub async fn recording_url(
    app: tauri::AppHandle,
    dialog_id: &str,
    file: &str,
) -> Result<String, AppError> {
    recordings::playable_file_in_any(&RecordingDirs::search_dirs(&app), dialog_id, file)?;
    let address = ADDRESS
        .get_or_try_init(|| {
            start(move |dialog_id, name| {
                recordings::playable_file_in_any(&RecordingDirs::search_dirs(&app), dialog_id, name)
                    .ok()
            })
        })
        .await?;
    media_url(address, dialog_id, file)
}

fn media_url(address: &LocalAddress, dialog_id: &str, file: &str) -> Result<String, AppError> {
    let mut url = url::Url::parse(&format!("http://{}", address.host))
        .map_err(|error| AppError::Failed(error.to_string()))?;
    url.path_segments_mut()
        .map_err(|()| AppError::Failed("Cannot build a recording URL".into()))?
        .extend([
            MEDIA_PATH,
            address.prefix.as_str(),
            "recording",
            dialog_id,
            file,
        ]);
    Ok(url.into())
}

async fn start(
    locate: impl Fn(&str, &str) -> Option<std::path::PathBuf> + Send + Sync + 'static,
) -> Result<Arc<LocalAddress>, AppError> {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
    let mut secret = [0_u8; 32];
    rustls::crypto::ring::default_provider()
        .secure_random
        .fill(&mut secret)
        .map_err(|_| AppError::Failed("Cannot generate a recording stream token".into()))?;
    let address = Arc::new(LocalAddress {
        host: listener.local_addr()?.to_string(),
        prefix: base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, secret),
    });
    let service_address = Arc::clone(&address);
    let locate = Arc::new(locate);
    tokio::spawn(async move {
        let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else {
                continue;
            };
            let locate = Arc::clone(&locate);
            let address = Arc::clone(&service_address);
            tokio::spawn(async move {
                let handler = service_fn(|request| async {
                    Ok::<_, std::convert::Infallible>(
                        respond(locate.as_ref(), &address, request).await,
                    )
                });
                let _ = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(5))
                    .keep_alive(false)
                    .serve_connection(TokioIo::new(stream), handler)
                    .await;
                drop(slot);
            });
        }
    });
    Ok(address)
}

fn authorized_target<B>(address: &LocalAddress, request: &Request<B>) -> Option<(String, String)> {
    if request.headers().get(header::HOST)?.to_str().ok()? != address.host {
        return None;
    }
    let path = request
        .uri()
        .path()
        .strip_prefix('/')?
        .strip_prefix(MEDIA_PATH)?
        .strip_prefix('/')?
        .strip_prefix(&address.prefix)?;
    recording_target(path)
}

async fn respond(
    locate: &impl Fn(&str, &str) -> Option<std::path::PathBuf>,
    address: &LocalAddress,
    request: Request<Incoming>,
) -> Response<MediaBody> {
    let Some((dialog_id, name)) = authorized_target(address, &request) else {
        return empty_response(StatusCode::NOT_FOUND);
    };
    let is_head = match *request.method() {
        Method::GET => false,
        Method::HEAD => true,
        _ => return empty_response(StatusCode::METHOD_NOT_ALLOWED),
    };
    let Some(path) = locate(&dialog_id, &name) else {
        return empty_response(StatusCode::NOT_FOUND);
    };
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    file_response(&path, range, is_head)
        .await
        .unwrap_or_else(|error| {
            log::warn!("Could not stream a call recording: {error}");
            empty_response(StatusCode::NOT_FOUND)
        })
}

async fn file_response(
    path: &std::path::Path,
    range: Option<&str>,
    is_head: bool,
) -> std::io::Result<Response<MediaBody>> {
    let mut file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let range = match parse_range(range, size) {
        Ok(range) => range,
        Err(()) => {
            return Ok(base_response(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(empty_body())
                .expect("static range response"))
        }
    };
    let (status, length) = range.map_or((StatusCode::OK, size), |range| {
        (StatusCode::PARTIAL_CONTENT, range.end - range.start + 1)
    });
    let mut response = base_response(status)
        .header(header::CONTENT_TYPE, RECORDING_TYPE)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, length);
    if let Some(range) = range {
        response = response.header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{size}", range.start, range.end),
        );
        if !is_head {
            file.seek(std::io::SeekFrom::Start(range.start)).await?;
        }
    }
    let body = if is_head {
        empty_body()
    } else {
        StreamBody::new(stream::try_unfold(file.take(length), |mut file| async {
            let mut data = Vec::with_capacity(READ_BYTES);
            let count = file.read_buf(&mut data).await?;
            Ok((count > 0).then(|| (Frame::data(Bytes::from(data)), file)))
        }))
        .boxed_unsync()
    };
    Ok(response.body(body).expect("static streaming response"))
}

fn empty_body() -> MediaBody {
    Empty::new().map_err(|never| match never {}).boxed_unsync()
}

fn empty_response(status: StatusCode) -> Response<MediaBody> {
    base_response(status)
        .body(empty_body())
        .expect("static empty response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn streams_large_recording_ranges_past_the_old_whole_file_limit() {
        use std::io::{Seek, Write};
        let path =
            std::env::temp_dir().join(format!("tyco-test-media-range-{}", std::process::id()));
        let mut file = std::fs::File::create(&path).unwrap();
        let offset = 65 * 1024 * 1024;
        file.seek(std::io::SeekFrom::Start(offset)).unwrap();
        file.write_all(b"opus").unwrap();
        drop(file);
        let response = file_response(&path, Some(&format!("bytes={offset}-")), false)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "4");
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            "opus"
        );
        let head = file_response(&path, None, true).await.unwrap();
        assert_eq!(
            head.headers()[header::CONTENT_LENGTH],
            (offset + 4).to_string()
        );
        assert!(head
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .is_empty());
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn integration_streams_and_seeks_a_real_call_recording_over_http() {
        use crate::services::test_support::TestDir;
        use crate::services::voice::recording::OggOpusWriter;
        let dir = TestDir::new("call-media-http");
        let file = "2026-11-21 10-00-00 a1b2c3.opus";
        let id = "2026-11-21_10-00-00_a1b2c3";
        let path = dir.join(file);
        let mut writer = OggOpusWriter::new(Vec::new(), 16_000, 1).unwrap();
        let samples: Vec<i16> = (0..16_000)
            .map(|frame| {
                (6000.0 * (frame as f32 / 16_000.0 * 440.0 * std::f32::consts::TAU).sin()) as i16
            })
            .collect();
        writer.push(&samples).unwrap();
        let expected = writer.finish().unwrap();
        std::fs::write(&path, &expected).unwrap();

        let address =
            start(move |dialog, name| (dialog == id && name == file).then(|| path.clone()))
                .await
                .unwrap();
        let url = media_url(&address, id, file).unwrap();
        let client = crate::services::net::client_builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let content = response.bytes().await.unwrap();
        assert_eq!(content.as_ref(), expected.as_slice());

        let mut packets = ogg::reading::PacketReader::new(std::io::Cursor::new(content));
        assert!(packets
            .read_packet_expected()
            .unwrap()
            .data
            .starts_with(b"OpusHead"));
        assert!(packets
            .read_packet_expected()
            .unwrap()
            .data
            .starts_with(b"OpusTags"));
        let mut decoder = opus::Decoder::new(16_000, opus::Channels::Mono).unwrap();
        let mut audio = [0_i16; 320];
        let mut has_signal = false;
        while let Some(packet) = packets.read_packet().unwrap() {
            let samples = decoder.decode(&packet.data, &mut audio, false).unwrap();
            has_signal |= audio[..samples]
                .iter()
                .any(|sample| sample.unsigned_abs() > 1000);
        }
        assert!(has_signal);

        let start = expected.len() / 2;
        let response = client
            .get(&url)
            .header(header::RANGE, format!("bytes={start}-"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.bytes().await.unwrap().as_ref(), &expected[start..]);
    }

    #[test]
    fn requires_the_bound_host_and_exact_capability_prefix() {
        let address = LocalAddress {
            host: "127.0.0.1:8000".into(),
            prefix: "token".into(),
        };
        let target = |host: &str, path: &str| {
            authorized_target(
                &address,
                &Request::builder()
                    .uri(path)
                    .header(header::HOST, host)
                    .body(())
                    .unwrap(),
            )
        };
        assert_eq!(
            target(
                &address.host,
                "/tyco-call-recording/token/recording/id/a%20b.opus"
            ),
            Some(("id".into(), "a b.opus".into()))
        );
        assert_eq!(
            target(
                "example.org",
                "/tyco-call-recording/token/recording/id/a.opus"
            ),
            None
        );
        assert_eq!(
            target(
                &address.host,
                "/tyco-call-recording/token2/recording/id/a.opus"
            ),
            None
        );
        assert_eq!(target(&address.host, "/token/recording/id/a.opus"), None);
    }
}
