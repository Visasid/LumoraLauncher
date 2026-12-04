use crate::{
    appearance::GameAppearance,
    audio::{owned_track, AudioConfig, Picked, Track, CONFIG_KEY, FILE_LIMIT, TRACK_LIMIT},
    audio_engine::PreviewAction,
    db::{Database, Result},
    library::text_error,
    soundtrack_catalog::Source,
    with_database, AppState,
};
use rodio::Source as _;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const SETTINGS: &str = "music_providers";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    #[default]
    #[serde(alias = "khinsider")]
    Local,
    Archive,
}

impl Provider {
    pub(crate) fn is_local(&self) -> bool {
        *self == Self::Local
    }
    fn code(self) -> &'static str {
        if self.is_local() {
            "local"
        } else {
            "archive"
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub archive: bool,
    pub ostdb: bool,
    pub preview_volume: u8,
    pub preferred_format: String,
    pub parallel_downloads: u8,
    pub cache_mib: u16,
    pub auto_cleanup: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            archive: true,
            ostdb: true,
            preview_volume: 55,
            preferred_format: "mp3".into(),
            parallel_downloads: 2,
            cache_mib: 48,
            auto_cleanup: true,
        }
    }
}

impl Preferences {
    pub fn enabled(&self, source: Source) -> bool {
        match source {
            Source::Archive => self.archive,
            Source::Ostdb => self.ostdb,
        }
    }
}

pub fn preferences(db: &Database) -> Result<Preferences> {
    Ok(db.read_json(SETTINGS)?.unwrap_or_default())
}

pub(crate) struct Origin {
    pub url: String,
    pub album: String,
    pub title: String,
    pub album_id: String,
    pub track_id: String,
    pub artist: Option<String>,
    pub license: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicFile {
    file: String,
    title: String,
    format: String,
    bytes: u64,
    duration_ms: Option<u64>,
    provider: Provider,
    album: Option<String>,
    source_url: Option<String>,
    album_id: Option<String>,
    track_id: Option<String>,
    license_url: Option<String>,
    artist: Option<String>,
    added_at: String,
    used_by: Vec<String>,
    global: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicLibrary {
    files: Vec<MusicFile>,
    games: BTreeMap<String, String>,
    bytes: u64,
    folder: String,
}

#[derive(Default)]
struct Use {
    titles: BTreeMap<String, String>,
    games: BTreeMap<String, BTreeSet<String>>,
    global: BTreeSet<String>,
}

fn usage(db: &Database) -> Result<Use> {
    let mut uses = Use::default();
    for track in db.audio_config()?.playlist.tracks {
        uses.global.insert(track.file.clone());
        uses.titles.insert(track.file, track.title);
    }
    for (game, appearance) in db.appearances()? {
        if let Some(playlist) = appearance.music {
            for track in playlist.tracks {
                uses.games
                    .entry(track.file.clone())
                    .or_default()
                    .insert(game.clone());
                uses.titles.entry(track.file).or_insert(track.title);
            }
        }
    }
    Ok(uses)
}

struct FileInfo {
    file: String,
    title: String,
    format: String,
    hash: String,
    bytes: u64,
    duration_ms: Option<i64>,
}

pub(crate) struct Prepared {
    staging: PathBuf,
    info: FileInfo,
}

impl Drop for Prepared {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.staging);
    }
}

fn title(value: &str) -> String {
    let text: String = value
        .chars()
        .filter(|c| !c.is_control())
        .take(140)
        .collect();
    if text.trim().is_empty() {
        "Композиция".into()
    } else {
        text.trim().into()
    }
}

pub(crate) fn decode(path: &Path, name: &str) -> Result<Option<i64>> {
    let mut decoder = rodio::Decoder::try_from(File::open(path).map_err(text_error)?)
        .map_err(|_| format!("Не удалось прочитать «{name}»."))?;
    let duration = decoder
        .total_duration()
        .and_then(|length| i64::try_from(length.as_millis()).ok());
    if decoder.next().is_none() {
        return Err(format!("В файле «{name}» нет аудио."));
    }
    Ok(duration)
}

fn copy_hash(mut input: impl Read, mut output: impl Write) -> Result<(u64, String)> {
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 32768];
    let mut bytes = 0u64;
    loop {
        let count = input.read(&mut buffer).map_err(text_error)?;
        if count == 0 {
            break;
        }
        bytes += count as u64;
        if bytes > FILE_LIMIT {
            return Err("Файл превышает 100 МБ.".into());
        }
        digest.update(&buffer[..count]);
        output.write_all(&buffer[..count]).map_err(text_error)?;
    }
    let hash = digest.finalize();
    Ok((
        bytes,
        hash.iter().map(|byte| format!("{byte:02x}")).collect(),
    ))
}

pub(crate) fn prepare(path: &Path, root: &Path) -> Result<Prepared> {
    let format = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let name = format!("{token}.{format}");
    if !owned_track(&name) {
        return Err("Поддерживаются MP3, WAV, OGG и FLAC.".into());
    }
    let source = File::open(path).map_err(text_error)?;
    if source.metadata().map_err(text_error)?.len() > FILE_LIMIT {
        return Err("Файл превышает 100 МБ.".into());
    }
    fs::create_dir_all(root).map_err(text_error)?;
    let staging = root.join(format!(".{token}.tmp"));
    let mut output = File::create_new(&staging).map_err(text_error)?;
    let mut item = Prepared {
        staging,
        info: FileInfo {
            file: name,
            title: title(
                path.file_stem()
                    .and_then(|value| value.to_str())
                    .unwrap_or(""),
            ),
            format,
            hash: String::new(),
            bytes: 0,
            duration_ms: None,
        },
    };
    let copied = copy_hash(source, &mut output).and_then(|info| {
        output.sync_data().map_err(text_error)?;
        Ok(info)
    });
    drop(output);
    let (bytes, hash) = copied?;
    item.info.duration_ms = decode(&item.staging, &item.info.title)?;
    item.info.bytes = bytes;
    item.info.hash = hash;
    Ok(item)
}

pub(crate) fn prepare_received(path: PathBuf, format: &str, name: &str) -> Result<Prepared> {
    let file = format!("{}.{format}", uuid::Uuid::new_v4().simple());
    if !owned_track(&file) {
        return Err("Этот формат аудио не поддерживается.".into());
    }
    let mut item = Prepared {
        staging: path,
        info: FileInfo {
            file,
            title: title(name),
            format: format.into(),
            hash: String::new(),
            bytes: 0,
            duration_ms: None,
        },
    };
    let (bytes, hash) = copy_hash(
        File::open(&item.staging).map_err(text_error)?,
        std::io::sink(),
    )?;
    item.info.duration_ms = decode(&item.staging, name)?;
    item.info.bytes = bytes;
    item.info.hash = hash;
    Ok(item)
}

fn track(file: String, title: String, provider: Provider) -> Track {
    Track {
        file,
        title,
        start: 0,
        volume: 100,
        provider,
    }
}

pub(crate) fn register(
    db: &Database,
    root: &Path,
    prepared: Prepared,
    origin: Option<&Origin>,
) -> Result<Track> {
    let info = &prepared.info;
    let (album_id, source_id) = origin.map_or((None, None), |origin| {
        (Some(&origin.album_id), Some(&origin.track_id))
    });
    let album = origin.map(|origin| title(&origin.album));
    let given_title = origin
        .map(|origin| title(&origin.title))
        .unwrap_or_else(|| info.title.clone());
    let mut existing = db
        .connection
        .prepare(
            "SELECT file,title,provider FROM music_files WHERE format=?1
         AND (sha256=?2 OR (provider='archive' AND album_id=?3 AND track_id=?4))
         ORDER BY provider='archive' DESC,added_at",
        )
        .map_err(text_error)?;
    let rows = existing
        .query_map(
            params![info.format, info.hash, album_id, source_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .map_err(text_error)?;
    for row in rows {
        let (file, current_title, provider) = row.map_err(text_error)?;
        if !owned_track(&file) || !root.join(&file).is_file() {
            continue;
        }
        if provider == "archive" {
            return Ok(track(file, current_title, Provider::Archive));
        }
        if let Some(origin) = origin {
            db.connection.execute(
                "UPDATE music_files SET title=?2,provider='archive',album=?3,album_id=?4,track_id=?5,source_url=?6,artist=?7,license_url=?8 WHERE file=?1",
                params![file, given_title, album, album_id, source_id,origin.url,origin.artist,origin.license]
            ).map_err(text_error)?;
            return Ok(track(file, given_title, Provider::Archive));
        }
        return Ok(track(file, current_title, Provider::Local));
    }
    let final_path = root.join(&info.file);
    fs::rename(&prepared.staging, &final_path).map_err(text_error)?;
    let provider = if origin.is_some() {
        Provider::Archive
    } else {
        Provider::Local
    };
    let inserted = db.connection.execute(
        "INSERT INTO music_files(file,title,sha256,format,bytes,duration_ms,provider,album,album_id,track_id,source_url,artist,license_url)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![info.file, given_title, info.hash, info.format, info.bytes as i64,
            info.duration_ms, provider.code(), album, album_id, source_id, origin.map(|o| &o.url),
            origin.and_then(|o| o.artist.as_ref()), origin.map(|o| &o.license)]
    );
    if let Err(error) = inserted {
        let _ = fs::remove_file(&final_path);
        return Err(text_error(error));
    }
    Ok(track(info.file.clone(), given_title, provider))
}

pub(crate) fn saved(db: &Database, root: &Path, item: &str, file: &str) -> Result<Option<Track>> {
    let found = db.connection.query_row(
        "SELECT file,title FROM music_files WHERE provider='archive' AND album_id=?1 AND track_id=?2 ORDER BY added_at LIMIT 1",
        params![item, file],
        |row| Ok(track(row.get(0)?, row.get(1)?, Provider::Archive)),
    ).optional().map_err(text_error)?;
    Ok(found.filter(|track| owned_track(&track.file) && root.join(&track.file).is_file()))
}

async fn discover(state: &AppState) -> Result<()> {
    let (known, names) = with_database(state.clone(), |db| {
        let mut statement = db
            .connection
            .prepare("SELECT file FROM music_files")
            .map_err(text_error)?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(text_error)?;
        let known = rows
            .collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(text_error)?;
        Ok((known, usage(db)?.titles))
    })
    .await?;
    let root = state.directory.join("music");
    let files = tauri::async_runtime::spawn_blocking(move || {
        let Ok(entries) = fs::read_dir(&root) else {
            return vec![];
        };
        entries
            .filter_map(|entry| {
                let entry = entry.ok()?;
                if !entry.file_type().ok()?.is_file() {
                    return None;
                }
                let file = entry.file_name().into_string().ok()?;
                if file.starts_with('.')
                    && file.ends_with(".tmp")
                    && file.len() == 37
                    && file.as_bytes()[1..33].iter().all(u8::is_ascii_hexdigit)
                {
                    if entry.metadata().ok()?.modified().ok()?.elapsed().ok()?
                        > Duration::from_secs(86400)
                    {
                        let _ = fs::remove_file(entry.path());
                    }
                    return None;
                }
                if known.contains(&file) || !owned_track(&file) {
                    return None;
                }
                let name = names
                    .get(&file)
                    .cloned()
                    .unwrap_or_else(|| "Композиция".into());
                let path = entry.path();
                let duration_ms = decode(&path, &name).ok()?;
                let (bytes, hash) = copy_hash(File::open(&path).ok()?, std::io::sink()).ok()?;
                let format = file.rsplit_once('.')?.1.to_owned();
                Some(FileInfo {
                    file,
                    title: name,
                    format,
                    bytes,
                    hash,
                    duration_ms,
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(text_error)?;
    if files.is_empty() {
        return Ok(());
    }
    let root = state.directory.join("music");
    with_database(state.clone(), move |db| {
        for item in files {
            if !root.join(&item.file).is_file() { continue; }
            db.connection.execute(
                "INSERT OR IGNORE INTO music_files(file,title,format,sha256,bytes,duration_ms) VALUES(?1,?2,?3,?4,?5,?6)",
                params![item.file,item.title,item.format,item.hash,item.bytes as i64,item.duration_ms],
            ).map_err(text_error)?;
        }
        Ok(())
    }).await
}

pub async fn pick_files(state: AppState, app: AppHandle, remaining: usize) -> Result<Picked> {
    let remaining = remaining.min(TRACK_LIMIT);
    let root = state.directory.join("music");
    let (prepared, mut failures) = tauri::async_runtime::spawn_blocking(move || {
        let mut output = vec![];
        let mut failures = vec![];
        let picker = app
            .dialog()
            .file()
            .add_filter("Музыка", &["mp3", "wav", "ogg", "flac"]);
        let files = if remaining == 1 {
            picker.blocking_pick_file().map(|file| vec![file])
        } else {
            picker.blocking_pick_files()
        };
        let Some(files) = files else {
            return (output, failures);
        };
        if files.len() > remaining {
            failures.push("Достигнут предел в 32 композиции на плейлист.".into());
        }
        for file in files.into_iter().take(remaining) {
            match file
                .into_path()
                .map_err(text_error)
                .and_then(|path| prepare(&path, &root))
            {
                Ok(item) => output.push(item),
                Err(error) => failures.push(error),
            }
        }
        (output, failures)
    })
    .await
    .map_err(text_error)?;
    if prepared.is_empty() {
        return Ok(Picked {
            tracks: vec![],
            failures,
        });
    }
    discover(&state).await?;
    let root = state.directory.join("music");
    with_database(state, move |db| {
        let mut tracks = vec![];
        for item in prepared {
            match register(db, &root, item, None) {
                Ok(track) => tracks.push(track),
                Err(error) => failures.push(error),
            }
        }
        Ok(Picked { tracks, failures })
    })
    .await
}

#[tauri::command]
pub async fn music_library(state: State<'_, AppState>) -> Result<MusicLibrary> {
    discover(state.inner()).await?;
    let root = state.directory.join("music");
    with_database(state.inner().clone(), move |db| {
        let uses = usage(db)?;
        let mut query = db.connection.prepare(
            "SELECT file,title,format,bytes,duration_ms,provider,album,source_url,artist,added_at,album_id,track_id,license_url FROM music_files ORDER BY added_at DESC,title"
        ).map_err(text_error)?;
        let files = query.query_map([], |row| {
            let file: String = row.get(0)?;
            let provider: String = row.get(5)?;
            Ok(MusicFile {
                title: row.get(1)?, format: row.get(2)?, bytes: row.get::<_, i64>(3)?.max(0) as u64,
                duration_ms: row.get::<_, Option<i64>>(4)?.and_then(|ms| u64::try_from(ms).ok()),
                provider: if provider == "archive" { Provider::Archive } else { Provider::Local },
                album: row.get(6)?, source_url: row.get(7)?, artist: row.get(8)?, added_at: row.get(9)?,
                album_id: row.get(10)?, track_id: row.get(11)?, license_url: row.get(12)?,
                used_by: uses.games.get(&file).into_iter().flatten().cloned().collect(),
                global: uses.global.contains(&file), file,
            })
        }).map_err(text_error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(text_error)?
            .into_iter().filter(|item| owned_track(&item.file) && root.join(&item.file).is_file()).collect::<Vec<_>>();
        let mut query = db.connection.prepare("SELECT id,title FROM games ORDER BY title COLLATE NOCASE").map_err(text_error)?;
        let games = query.query_map([], |row| Ok((row.get(0)?,row.get(1)?))).map_err(text_error)?
            .collect::<rusqlite::Result<_>>().map_err(text_error)?;
        let bytes = files.iter().map(|item| item.bytes).sum();
        Ok(MusicLibrary { files, games, bytes, folder: root.to_string_lossy().into_owned() })
    }).await
}

#[tauri::command]
pub async fn music_provider_settings(
    state: State<'_, AppState>,
    value: Option<Preferences>,
) -> Result<Preferences> {
    with_database(state.inner().clone(), move |db| {
        if let Some(value) = value {
            if value.preview_volume > 100 {
                return Err("Громкость должна быть от 0 до 100 %.".into());
            }
            if !matches!(
                value.preferred_format.as_str(),
                "mp3" | "flac" | "ogg" | "wav"
            ) || !(1..=3).contains(&value.parallel_downloads)
                || !(8..=100).contains(&value.cache_mib)
            {
                return Err("Проверьте формат, число загрузок и размер кеша.".into());
            }
            db.write_json(SETTINGS, &value)?;
            Ok(value)
        } else {
            preferences(db)
        }
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assignment {
    appearance: Option<GameAppearance>,
    config: Option<AudioConfig>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Placement {
    file: String,
    title: String,
    #[serde(default)]
    provider: Provider,
    start: Option<u32>,
}

#[tauri::command]
pub async fn music_assign(
    state: State<'_, AppState>,
    game: Option<String>,
    tracks: Vec<Placement>,
) -> Result<Assignment> {
    let root = state.directory.join("music");
    with_database(state.inner().clone(), move |db| {
        if tracks.len() > TRACK_LIMIT {
            return Err("В плейлисте может быть до 32 композиций.".into());
        }
        let mut config = db.audio_config()?;
        let mut playlist = if let Some(game) = &game {
            db.game_music(game)?.unwrap_or_default()
        } else {
            config.playlist.clone()
        };
        for candidate in tracks {
            if !owned_track(&candidate.file) || !root.join(&candidate.file).is_file() {
                return Err("Один из музыкальных файлов недоступен.".into());
            }
            if let Some(current) = playlist
                .tracks
                .iter_mut()
                .find(|current| current.file == candidate.file)
            {
                if let Some(start) = candidate.start {
                    current.start = start;
                }
            } else {
                let mut item = track(candidate.file, candidate.title, candidate.provider);
                item.start = candidate.start.unwrap_or(0);
                playlist.tracks.push(item);
            }
        }
        playlist.validate()?;
        if let Some(id) = game {
            return Ok(Assignment {
                appearance: Some(db.update_game_music(&id, playlist)?),
                config: None,
            });
        }
        config.playlist = playlist;
        db.write_json(CONFIG_KEY, &config)?;
        Ok(Assignment {
            appearance: None,
            config: Some(config),
        })
    })
    .await
}

#[tauri::command]
pub async fn music_remove(state: State<'_, AppState>, files: Vec<String>) -> Result<u32> {
    let root = state.directory.join("music");
    with_database(state.inner().clone(), move |db| {
        let uses = usage(db)?;
        let mut removed = 0;
        for file in files.into_iter().take(1000) {
            if !owned_track(&file) || uses.global.contains(&file) || uses.games.contains_key(&file)
            {
                continue;
            }
            if db
                .connection
                .query_row("SELECT 1 FROM music_files WHERE file=?1", [&file], |_| {
                    Ok(())
                })
                .optional()
                .map_err(text_error)?
                .is_none()
            {
                continue;
            }
            match fs::remove_file(root.join(&file)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(text_error(error)),
            }
            db.connection
                .execute("DELETE FROM music_files WHERE file=?1", [&file])
                .map_err(text_error)?;
            removed += 1;
        }
        Ok(removed)
    })
    .await
}

#[tauri::command]
pub fn music_folder(state: State<'_, AppState>) -> Result<()> {
    let path = state.directory.join("music");
    fs::create_dir_all(&path).map_err(text_error)?;
    crate::process::open_browser(&path.to_string_lossy())
}

#[tauri::command]
pub fn music_preview(
    state: State<'_, AppState>,
    owner: String,
    action: PreviewAction,
) -> Result<()> {
    if owner.is_empty() || owner.len() > 64 {
        return Err("Неверный идентификатор плеера.".into());
    }
    if matches!(&action, PreviewAction::Play { file, .. } if !owned_track(file)) {
        return Err("Выберите композицию из музыкальной библиотеки Lumora.".into());
    }
    state.audio.preview(owner, action)
}
