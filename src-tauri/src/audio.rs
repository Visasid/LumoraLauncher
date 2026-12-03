use crate::{
    audio_engine::Scene,
    db::{Database, Result},
    library::text_error,
    with_database, AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const CONFIG_KEY: &str = "soundscape";
const TRACK_LIMIT: usize = 32;
const FILE_LIMIT: u64 = 100 * 1024 * 1024;
pub(crate) const BUILTIN_TRACK: &str = "lumora-ambient.wav";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Track {
    pub file: String,
    pub title: String,
    pub start: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Order {
    #[default]
    Sequence,
    Shuffle,
    RepeatTrack,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Playlist {
    pub tracks: Vec<Track>,
    pub order: Order,
    pub repeat: bool,
    pub volume: u8,
}
impl Default for Playlist {
    fn default() -> Self {
        Self {
            tracks: vec![],
            order: Order::Sequence,
            repeat: true,
            volume: 100,
        }
    }
}
impl Playlist {
    pub fn validate(&self) -> Result<()> {
        if self.tracks.len() > TRACK_LIMIT
            || self.volume > 100
            || self.tracks.iter().any(|track| {
                !owned_track(&track.file)
                    || track.title.trim().is_empty()
                    || track.title.chars().count() > 140
                    || track.start > 21600
                    || track.title.chars().any(char::is_control)
            })
        {
            return Err("Проверьте файлы, громкость и время начала в плейлисте.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Settings {
    pub music_enabled: bool,
    pub builtin_music: bool,
    pub music_volume: u8,
    pub normalize_volume: bool,
    pub ui_enabled: bool,
    pub ui_volume: u8,
    pub startup_volume: u8,
    pub fade_ms: u16,
    pub pause_minimized: bool,
    pub remember_position: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            music_enabled: true,
            builtin_music: true,
            music_volume: 30,
            normalize_volume: true,
            ui_enabled: true,
            ui_volume: 22,
            startup_volume: 42,
            fade_ms: 1000,
            pause_minimized: true,
            remember_position: true,
        }
    }
}
impl Settings {
    fn validate(&self) -> Result<()> {
        if self.music_volume > 100
            || self.ui_volume > 100
            || self.startup_volume > 100
            || self.fade_ms > 3500
        {
            return Err("Проверьте громкость и длительность перехода.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AudioConfig {
    pub settings: Settings,
    pub playlist: Playlist,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Cue {
    Startup,
    Select,
    Page,
    Menu,
    Confirm,
    Back,
    Navigation,
    ToggleOn,
    ToggleOff,
    GameLaunch,
    GameReturn,
    Error,
    Achievement,
    RareAchievement,
    EpicAchievement,
    LegendaryAchievement,
    GameCompletion,
}

impl Cue {
    pub fn priority(self) -> u8 {
        match self {
            Self::GameCompletion => 5,
            Self::LegendaryAchievement | Self::GameLaunch | Self::Error => 4,
            Self::EpicAchievement | Self::GameReturn | Self::Startup => 3,
            Self::RareAchievement | Self::Achievement => 2,
            _ => 1,
        }
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub track: Option<String>,
    pub playing: bool,
    pub position_ms: u64,
    pub music_gain: f32,
    pub startup_count: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct Picked {
    tracks: Vec<Track>,
    failures: Vec<String>,
}

impl Database {
    fn audio_config(&self) -> Result<AudioConfig> {
        let value: AudioConfig = self.read_json(CONFIG_KEY)?.unwrap_or_default();
        value.settings.validate()?;
        value.playlist.validate()?;
        Ok(value)
    }
}

pub(crate) fn owned_track(file: &str) -> bool {
    file.rsplit_once('.').is_some_and(|(id, ext)| {
        id.len() == 32
            && id.bytes().all(|b| b.is_ascii_hexdigit())
            && matches!(ext, "mp3" | "wav" | "ogg" | "flac")
    })
}

fn import_track(path: &Path, root: &Path) -> Result<Track> {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let title: String = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Композиция")
        .chars()
        .filter(|char| !char.is_control())
        .take(140)
        .collect();
    let title = if title.trim().is_empty() {
        "Композиция".into()
    } else {
        title
    };
    let token = uuid::Uuid::new_v4().simple().to_string();
    let file = format!("{token}.{ext}");
    if !owned_track(&file) {
        return Err("Поддерживаются MP3, WAV, OGG и FLAC.".into());
    }
    let source = File::open(path).map_err(text_error)?;
    if source.metadata().map_err(text_error)?.len() > FILE_LIMIT {
        return Err(format!("Файл «{title}» превышает 100 МБ."));
    }
    fs::create_dir_all(root).map_err(text_error)?;
    let staging = root.join(format!(".{token}.tmp"));
    let result = (|| {
        let mut out = File::create_new(&staging).map_err(text_error)?;
        if std::io::copy(&mut source.take(FILE_LIMIT + 1), &mut out).map_err(text_error)?
            > FILE_LIMIT
        {
            return Err(format!("Файл «{title}» превышает 100 МБ."));
        }
        out.sync_data().map_err(text_error)?;
        drop(out);
        let file_handle = File::open(&staging).map_err(text_error)?;
        let mut decoder = rodio::Decoder::try_from(file_handle)
            .map_err(|_| format!("Не удалось прочитать «{title}»."))?;
        if decoder.next().is_none() {
            return Err(format!("В файле «{title}» нет аудио."));
        }
        drop(decoder);
        fs::rename(&staging, root.join(&file)).map_err(text_error)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(staging);
        return Err(error);
    }
    Ok(Track {
        file,
        title,
        start: 0,
    })
}

fn validate_files(root: &Path, playlist: &Playlist) -> Result<()> {
    playlist.validate()?;
    if let Some(track) = playlist
        .tracks
        .iter()
        .find(|track| !root.join(&track.file).is_file())
    {
        return Err(format!("Файл «{}» не найден.", track.title));
    }
    Ok(())
}

#[tauri::command]
pub async fn audio_config(state: State<'_, AppState>) -> Result<AudioConfig> {
    with_database(state.inner().clone(), |db| db.audio_config()).await
}

#[tauri::command]
pub async fn audio_save(state: State<'_, AppState>, value: AudioConfig) -> Result<()> {
    value.settings.validate()?;
    let root = state.directory.join("music");
    with_database(state.inner().clone(), move |db| {
        validate_files(&root, &value.playlist)?;
        db.write_json(CONFIG_KEY, &value)
    })
    .await
}

#[tauri::command]
pub async fn audio_save_game(
    state: State<'_, AppState>,
    id: String,
    playlist: Playlist,
) -> Result<crate::appearance::GameAppearance> {
    let root = state.directory.join("music");
    with_database(state.inner().clone(), move |db| {
        validate_files(&root, &playlist)?;
        db.update_game_music(&id, playlist)
    })
    .await
}

#[tauri::command]
pub async fn audio_pick(
    state: State<'_, AppState>,
    app: AppHandle,
    remaining: usize,
) -> Result<Picked> {
    let remaining = remaining.min(TRACK_LIMIT);
    let root = state.directory.join("music");
    tauri::async_runtime::spawn_blocking(move || {
        let mut output = Picked {
            tracks: vec![],
            failures: vec![],
        };
        let Some(files) = app
            .dialog()
            .file()
            .add_filter("Музыка", &["mp3", "wav", "ogg", "flac"])
            .blocking_pick_files()
        else {
            return output;
        };
        if files.len() > remaining {
            output
                .failures
                .push("Достигнут предел в 32 композиции на плейлист.".into());
        }
        for file in files.into_iter().take(remaining) {
            match file
                .into_path()
                .map_err(text_error)
                .and_then(|path| import_track(&path, &root))
            {
                Ok(track) => output.tracks.push(track),
                Err(error) => output.failures.push(error),
            }
        }
        output
    })
    .await
    .map_err(text_error)
}

#[tauri::command]
pub async fn audio_scene(
    state: State<'_, AppState>,
    id: Option<String>,
    minimized: bool,
    running: bool,
    boot: bool,
) -> Result<()> {
    let state = state.inner().clone();
    let request = state.audio.request();
    let scene = with_database(state.clone(), move |db| {
        let config = db.audio_config()?;
        let game_playlist = if let Some(id) = &id {
            db.game_music(id)?
        } else {
            None
        };
        let (key, playlist) = choose_playlist(
            id,
            game_playlist,
            config.playlist,
            config.settings.builtin_music,
        );
        let paused = boot || running || (minimized && config.settings.pause_minimized);
        Ok(Scene {
            key,
            playlist,
            settings: config.settings,
            paused,
        })
    })
    .await?;
    state.audio.scene(request, scene)
}

fn choose_playlist(
    id: Option<String>,
    game: Option<Playlist>,
    global: Playlist,
    use_builtin: bool,
) -> (String, Playlist) {
    match (id, game) {
        (Some(id), Some(playlist)) if !playlist.tracks.is_empty() => (id, playlist),
        _ if global.tracks.is_empty() && use_builtin => (
            "lumora-theme".into(),
            Playlist {
                tracks: vec![Track {
                    file: BUILTIN_TRACK.into(),
                    title: "Ночное свечение".into(),
                    start: 0,
                }],
                order: Order::RepeatTrack,
                volume: 55,
                ..Playlist::default()
            },
        ),
        _ => ("global".into(), global),
    }
}

#[tauri::command]
pub async fn audio_cue(
    state: State<'_, AppState>,
    cue: Cue,
    level: Option<u8>,
    timeline_ms: Option<u16>,
) -> Result<()> {
    let state = state.inner().clone();
    let volume = match cue {
        Cue::Achievement
        | Cue::RareAchievement
        | Cue::EpicAchievement
        | Cue::LegendaryAchievement
        | Cue::GameCompletion => level.unwrap_or(40).min(100),
        Cue::GameLaunch | Cue::GameReturn | Cue::Error => level.unwrap_or(55).min(100),
        _ => {
            with_database(state.clone(), move |db| {
                let settings = db.audio_config()?.settings;
                Ok(match cue {
                    Cue::Startup => settings.startup_volume,
                    _ if settings.ui_enabled => settings.ui_volume,
                    _ => 0,
                })
            })
            .await?
        }
    };
    let tempo = if matches!(cue, Cue::GameLaunch) {
        660.0 / f32::from(timeline_ms.unwrap_or(660).clamp(300, 660))
    } else {
        1.0
    };
    state.audio.cue(cue, volume, tempo)
}

#[tauri::command]
pub fn audio_status(state: State<'_, AppState>) -> AudioStatus {
    state.audio.status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_builtin_theme_fills_an_empty_playlist_and_is_optional() {
        let (key, fallback) = choose_playlist(
            None,
            None,
            Playlist::default(),
            Settings::default().builtin_music,
        );
        assert_eq!(key, "lumora-theme");
        assert_eq!(fallback.tracks[0].file, BUILTIN_TRACK);
        assert_eq!(fallback.order, Order::RepeatTrack);
        assert!(!owned_track(BUILTIN_TRACK));
        assert!(choose_playlist(None, None, Playlist::default(), false)
            .1
            .tracks
            .is_empty());
        let custom = Playlist {
            tracks: vec![Track {
                file: format!("{}.wav", "a".repeat(32)),
                title: "Custom".into(),
                start: 0,
            }],
            ..Playlist::default()
        };
        assert_eq!(choose_playlist(None, None, custom.clone(), true).1, custom);
        assert_eq!(
            choose_playlist(
                Some("game".into()),
                Some(custom.clone()),
                Playlist::default(),
                true
            ),
            ("game".into(), custom)
        );
    }

    #[test]
    fn audio_import_uses_real_decoder_and_rejects_invalid_files() {
        let root = std::env::temp_dir().join(format!("lumora-audio-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("Chime.wav");
        fs::write(&source, include_bytes!("../../public/sound/startup.wav")).unwrap();
        let music = root.join("music");
        let track = import_track(&source, &music).unwrap();
        assert!(owned_track(&track.file));
        assert_eq!(track.title, "Chime");
        assert!(crate::audio_engine::decode(&music, &track)
            .unwrap()
            .next()
            .is_some());
        fs::write(&source, b"invalid").unwrap();
        assert!(import_track(&source, &music).is_err());
        assert!(!owned_track("../startup.wav"));
        assert_eq!(fs::read_dir(&music).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
