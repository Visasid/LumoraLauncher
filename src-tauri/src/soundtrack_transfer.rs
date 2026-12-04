use crate::{
    audio::{Track, FILE_LIMIT, TRACK_LIMIT},
    audio_engine::{CachedAudio, PreviewAction},
    db::Result,
    library::text_error,
    soundtrack_catalog::{download_url, retry_after, until_cancelled, AudioId, Source, Variant},
    soundtrack_library::{self as library, Origin, Preferences},
    with_database, AppState,
};
use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::State;
use tokio::{
    io::AsyncWriteExt,
    sync::{watch, Mutex as AsyncMutex},
    task::JoinSet,
};

pub const PREVIEW: &str = "music-preview";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    id: AudioId,
    phase: &'static str,
    received: u64,
    total: Option<u64>,
}

#[derive(Default)]
pub struct Transfers {
    active: AsyncMutex<()>,
    progress: Mutex<Option<(String, Vec<Progress>)>>,
    media_backoff: Mutex<Option<Instant>>,
}

impl Transfers {
    fn report(&self, index: usize, update: impl FnOnce(&mut Progress)) {
        if let Ok(mut guard) = self.progress.lock() {
            if let Some(value) = guard
                .as_mut()
                .and_then(|(_, current)| current.get_mut(index))
            {
                update(value);
            }
        }
    }

    fn check_rate(&self) -> Result<()> {
        if let Some(until) = *self.media_backoff.lock().map_err(text_error)? {
            let remaining = until.saturating_duration_since(Instant::now());
            if !remaining.is_zero() {
                return Err(format!(
                    "Internet Archive ограничил загрузки. Повторите через {} с.",
                    remaining.as_secs() + 1
                ));
            }
        }
        Ok(())
    }
}

async fn permissions(state: &AppState) -> Result<Preferences> {
    let prefs = with_database(state.clone(), library::preferences).await?;
    if !prefs.enabled(Source::Archive) {
        return Err("Internet Archive отключён.".into());
    }
    Ok(prefs)
}

async fn resolve(state: &AppState, id: &AudioId) -> Result<(Variant, Origin)> {
    let album_page = state.soundtracks.archive_album(&id.item).await?;
    let album = album_page.album;
    for song in album_page.tracks {
        if let Some(variant) = song.variants.into_iter().find(|variant| variant.id == *id) {
            if variant.restricted {
                return Err("Internet Archive ограничивает доступ к этому файлу.".into());
            }
            let license = variant.license.clone();
            return Ok((
                variant,
                Origin {
                    url: album.url,
                    album: album.title,
                    title: song.title,
                    album_id: id.item.clone(),
                    track_id: id.file.clone(),
                    artist: song.artist.or(album.artist),
                    license,
                },
            ));
        }
    }
    Err("Этой композиции больше нет в альбоме.".into())
}

#[cfg(windows)]
fn space(path: &Path, needed: u64) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{core::PCWSTR, Win32::UI::Shell::SHGetDiskFreeSpaceExW};
    let path: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0;
    // The directory string is null-terminated and both pointers live through the call.
    let read =
        unsafe { SHGetDiskFreeSpaceExW(PCWSTR(path.as_ptr()), Some(&mut available), None, None) };
    if !read.as_bool() {
        return Err("Не удалось проверить свободное место для музыки.".into());
    }
    if available < needed + 8 * 1024 * 1024 {
        return Err("Недостаточно места для музыкального файла.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn space(_path: &Path, _needed: u64) -> Result<()> {
    Ok(())
}

async fn receive(
    state: &AppState,
    variant: &Variant,
    staging: &Path,
    limit: u64,
    update: impl FnMut(u64, Option<u64>),
) -> Result<Arc<CachedAudio>> {
    let url = download_url(&variant.id)?;
    receive_http(
        &state.soundtracks.http,
        &state.transfers,
        url,
        variant.bytes,
        staging,
        limit,
        update,
    )
    .await
}

async fn receive_http(
    http: &Client,
    transfers: &Transfers,
    url: Url,
    expected_bytes: Option<u64>,
    staging: &Path,
    limit: u64,
    mut update: impl FnMut(u64, Option<u64>),
) -> Result<Arc<CachedAudio>> {
    if expected_bytes.is_some_and(|bytes| bytes > limit) {
        return Err("Файл превышает выбранный предел размера.".into());
    }
    transfers.check_rate()?;
    tokio::fs::create_dir_all(staging)
        .await
        .map_err(text_error)?;
    let folder = staging.to_path_buf();
    let needed = expected_bytes.unwrap_or(limit);
    tokio::task::spawn_blocking(move || space(&folder, needed))
        .await
        .map_err(text_error)??;
    let mut attempts = [Duration::from_millis(500), Duration::from_millis(1200)].into_iter();
    let mut response = loop {
        let result = http
            .get(url.clone())
            .timeout(Duration::from_secs(90))
            .send()
            .await;
        match result {
            Ok(response) if !response.status().is_server_error() => break response,
            last => {
                if let Some(delay) = attempts.next() {
                    tokio::time::sleep(delay).await;
                } else {
                    break last.map_err(|_| "Не удалось загрузить аудио из Internet Archive.")?;
                }
            }
        }
    };
    let status = response.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        let wait = retry_after(response.headers());
        *transfers.media_backoff.lock().map_err(text_error)? = Some(Instant::now() + wait);
        return Err(format!(
            "Internet Archive ограничил загрузки. Повторите через {} с.",
            wait.as_secs()
        ));
    }
    if status != StatusCode::OK {
        return Err(format!(
            "Файл Internet Archive недоступен (HTTP {}).",
            status.as_u16()
        ));
    }
    if response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            !value.starts_with("audio/")
                && !value.starts_with("application/octet-stream")
                && !value.starts_with("application/ogg")
        })
    {
        return Err("Вместо аудиофайла Internet Archive вернул другой тип данных.".into());
    }
    let total = response.content_length().or(expected_bytes);
    if total.is_some_and(|bytes| bytes == 0 || bytes > limit) {
        return Err("Файл пуст или превышает предел размера.".into());
    }
    let path = staging.join(format!("{}.part", uuid::Uuid::new_v4().simple()));
    let staged = Arc::new(CachedAudio(path));
    let mut output = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staged.0)
        .await
        .map_err(text_error)?;
    let mut bytes = 0;
    update(0, total);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Загрузка аудио прервалась.")?
    {
        bytes += chunk.len() as u64;
        if bytes > limit {
            return Err("Файл превышает выбранный предел размера.".into());
        }
        output.write_all(&chunk).await.map_err(text_error)?;
        update(bytes, total);
    }
    if bytes == 0
        || total.is_some_and(|total| total != bytes)
        || expected_bytes.is_some_and(|size| size != bytes)
    {
        return Err("Аудиофайл скачан не полностью или изменился на источнике.".into());
    }
    output.sync_data().await.map_err(text_error)?;
    Ok(staged)
}

fn cleanup(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .ok()
            .and_then(|data| data.modified().ok())
            .and_then(|time| time.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(86400));
        if !old || !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        if entry.file_name().to_str().is_some_and(|file| {
            file.strip_suffix(".part")
                .is_some_and(|stem| stem.len() == 32 && stem.bytes().all(|b| b.is_ascii_hexdigit()))
        }) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlinePreview {
    id: AudioId,
    owner: String,
    start_ms: u64,
    volume: u8,
    repeat: bool,
}

#[tauri::command]
pub async fn soundtrack_preview(
    state: State<'_, AppState>,
    request: OnlinePreview,
) -> Result<String> {
    if request.owner.is_empty() || request.owner.len() > 64 {
        return Err("Неверный идентификатор плеера.".into());
    }
    let op = state.soundtracks.operations.begin(PREVIEW.into())?;
    state
        .audio
        .preview(request.owner.clone(), PreviewAction::Stop)?;
    let path = state.directory.join("music-preview");
    let (file, cached) = until_cancelled(op.stop.clone(), async {
        let prefs = permissions(state.inner()).await?;
        let (variant, origin) = resolve(state.inner(), &request.id).await?;
        if prefs.auto_cleanup {
            let path = path.clone();
            tokio::task::spawn_blocking(move || cleanup(&path))
                .await
                .map_err(text_error)?;
        }
        let cached = receive(
            state.inner(),
            &variant,
            &path,
            u64::from(prefs.cache_mib) * 1024 * 1024,
            |_, _| {},
        )
        .await?;
        let verify = Arc::clone(&cached);
        tokio::task::spawn_blocking(move || library::decode(&verify.0, &origin.title))
            .await
            .map_err(text_error)??;
        Ok((uuid::Uuid::new_v4().to_string(), cached))
    })
    .await?;
    if *op.stop.borrow() {
        return Err("Операция отменена.".into());
    }
    state.audio.preview(
        request.owner,
        PreviewAction::PlayCached {
            file: file.clone(),
            start_ms: request.start_ms,
            volume: request.volume,
            repeat: request.repeat,
            cached,
        },
    )?;
    Ok(file)
}

#[tauri::command]
pub fn soundtrack_stop_preview(state: State<'_, AppState>, owner: String) -> Result<()> {
    state.soundtracks.operations.cancel(PREVIEW);
    state.audio.preview(owner, PreviewAction::Stop)
}

#[derive(Clone, Serialize)]
pub struct Downloaded {
    id: AudioId,
    track: Option<Track>,
    error: Option<String>,
}

async fn download_one(
    state: &AppState,
    id: AudioId,
    index: usize,
    mut stop: watch::Receiver<bool>,
) -> Result<Track> {
    let root = state.directory.join("music");
    let staging = state.directory.join("music-downloads");
    let lookup = id.clone();
    let saved_root = root.clone();
    if let Some(track) = with_database(state.clone(), move |db| {
        library::saved(db, &saved_root, &lookup.item, &lookup.file)
    })
    .await?
    {
        return Ok(track);
    }
    let (cache, variant, origin) = until_cancelled(stop.clone(), async {
        let (variant, origin) = resolve(state, &id).await?;
        let mut last = Instant::now() - Duration::from_secs(1);
        let cache = receive(state, &variant, &staging, FILE_LIMIT, |received, total| {
            if last.elapsed() >= Duration::from_millis(140) || total == Some(received) {
                state.transfers.report(index, |status| {
                    status.received = received;
                    status.total = total;
                });
                last = Instant::now();
            }
        })
        .await?;
        Ok((cache, variant, origin))
    })
    .await?;
    let prepared = tokio::task::spawn_blocking(move || {
        let path = cache.0.clone();
        let staged = library::prepare_received(path, &variant.format, &origin.title)?;
        // Prepared owns the validated staging file until registration. Drop the cache handle only
        // after registration, including when the duplicate already exists.
        Ok::<_, String>((staged, origin, cache))
    })
    .await
    .map_err(text_error)??;
    if *stop.borrow_and_update() {
        return Err("Операция отменена.".into());
    }
    let (prepared, origin, _cache) = prepared;
    with_database(state.clone(), move |db| {
        if *stop.borrow() {
            return Err("Операция отменена.".into());
        }
        std::fs::create_dir_all(&root).map_err(text_error)?;
        library::register(db, &root, prepared, Some(&origin))
    })
    .await
}

#[tauri::command]
pub async fn soundtrack_download(
    state: State<'_, AppState>,
    ticket: String,
    files: Vec<AudioId>,
) -> Result<Vec<Downloaded>> {
    if files.is_empty() || files.len() > TRACK_LIMIT {
        return Err("Выберите от 1 до 32 композиций.".into());
    }
    let prefs = permissions(state.inner()).await?;
    let queue = &state.transfers;
    let _active = queue
        .active
        .try_lock()
        .map_err(|_| "Сейчас уже работает очередь загрузок.")?;
    let op = state.soundtracks.operations.begin(ticket.clone())?;
    let mut unique = vec![];
    for file in files {
        download_url(&file)?;
        if !unique.contains(&file) {
            unique.push(file);
        }
    }
    let progress = unique
        .iter()
        .cloned()
        .map(|id| Progress {
            id,
            phase: "waiting",
            received: 0,
            total: None,
        })
        .collect();
    *queue.progress.lock().map_err(text_error)? = Some((ticket, progress));
    if prefs.auto_cleanup {
        let folder = state.directory.join("music-downloads");
        tokio::task::spawn_blocking(move || cleanup(&folder))
            .await
            .map_err(text_error)?;
    }
    let mut jobs = unique.into_iter().enumerate();
    let mut running = JoinSet::new();
    let mut finished = vec![];
    loop {
        while running.len() < usize::from(prefs.parallel_downloads) {
            let Some((index, id)) = jobs.next() else {
                break;
            };
            if *op.stop.borrow() {
                queue.report(index, |status| status.phase = "cancelled");
                finished.push((
                    index,
                    Downloaded {
                        id,
                        track: None,
                        error: Some("Операция отменена.".into()),
                    },
                ));
                continue;
            }
            queue.report(index, |status| status.phase = "downloading");
            let app = state.inner().clone();
            let stop = op.stop.clone();
            running.spawn(async move {
                let result = download_one(&app, id.clone(), index, stop.clone()).await;
                let phase = if result.is_ok() {
                    "done"
                } else if *stop.borrow() {
                    "cancelled"
                } else {
                    "failed"
                };
                app.transfers.report(index, |status| status.phase = phase);
                let (track, error) = match result {
                    Ok(track) => (Some(track), None),
                    Err(error) => (None, Some(error)),
                };
                (index, Downloaded { id, track, error })
            });
        }
        let Some(result) = running.join_next().await else {
            break;
        };
        finished.push(result.map_err(text_error)?);
    }
    finished.sort_by_key(|(index, _)| *index);
    Ok(finished.into_iter().map(|(_, result)| result).collect())
}

#[tauri::command]
pub fn soundtrack_progress(state: State<'_, AppState>, ticket: String) -> Result<Vec<Progress>> {
    Ok(state
        .transfers
        .progress
        .lock()
        .map_err(text_error)?
        .as_ref()
        .filter(|(current, _)| *current == ticket)
        .map(|(_, values)| values.clone())
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    #[tokio::test]
    async fn soundtrack_transfer_reads_one_http_file_and_preserves_old_library() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let bytes = include_bytes!("../../public/sound/startup.wav");
        let server = std::thread::spawn(move || {
            let (mut connection, _) = server.accept().unwrap();
            connection
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = vec![];
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0u8; 1];
                connection.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            assert!(request.starts_with(b"GET /one.wav "));
            write!(&mut connection, "HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
            connection.write_all(bytes).unwrap();
        });
        let root = std::env::temp_dir().join(format!("lumora-transfer-{}", uuid::Uuid::new_v4()));
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch(crate::db::MIGRATION_6).unwrap();
        connection
            .execute(
                "INSERT INTO music_files(file,title,sha256,format,bytes,provider,source_url)
            VALUES('old.wav','Old','fixture','wav',10,'khinsider','https://example.org/archive')",
                [],
            )
            .unwrap();
        connection.execute_batch(crate::db::MIGRATION_7).unwrap();
        let (provider, url): (String, String) = connection
            .query_row(
                "SELECT provider,source_url FROM music_files WHERE file='old.wav'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (provider.as_str(), url.as_str()),
            ("local", "https://example.org/archive")
        );
        let prior: Track = serde_json::from_str(
            r#"{"file":"old.wav","title":"Old","start":12,"volume":19,"provider":"khinsider"}"#,
        )
        .unwrap();
        assert_eq!(
            (prior.start, prior.volume, prior.provider),
            (12, 19, library::Provider::Local)
        );

        let file = receive_http(
            &Client::new(),
            &Transfers::default(),
            Url::parse(&format!("http://{address}/one.wav")).unwrap(),
            Some(bytes.len() as u64),
            &root,
            FILE_LIMIT,
            |_, _| {},
        )
        .await
        .unwrap();
        assert!(library::decode(&file.0, "Звуковой тест").is_ok());
        let path = file.0.clone();
        drop(file);
        assert!(!path.exists());
        std::fs::remove_dir(root).unwrap();
        server.join().unwrap();
    }
}
