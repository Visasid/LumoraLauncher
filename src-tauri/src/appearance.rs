use crate::{
    artwork::owned_name,
    audio::Playlist,
    db::{Database, Result},
    library::text_error,
    with_database, AppState,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Seek},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Appearance {
    pub accent: Option<String>,
    pub parallax: Option<u8>,
    pub live_background: Option<bool>,
    pub zoom: Option<u8>,
    pub background_x: Option<u8>,
    pub background_y: Option<u8>,
    pub darkness: Option<u8>,
    pub logo_size: Option<u8>,
    pub center_logo: bool,
    pub launch_mode: Option<crate::db::StartupMode>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct GameAppearance {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atmosphere: Option<serde_json::Value>,
    pub options: Appearance,
    pub video: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub music: Option<Playlist>,
}

impl Appearance {
    fn validate(&self) -> Result<()> {
        let accent_ok = self.accent.as_deref().is_none_or(|value| {
            value.len() == 7
                && value.starts_with('#')
                && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        });
        if !accent_ok
            || self.parallax.is_some_and(|n| n > 100)
            || self.zoom.is_some_and(|n| !(100..=150).contains(&n))
            || self.background_x.is_some_and(|n| n > 100)
            || self.background_y.is_some_and(|n| n > 100)
            || self.darkness.is_some_and(|n| n > 65)
            || self.logo_size.is_some_and(|n| !(60..=140).contains(&n))
        {
            return Err("Параметры оформления выходят за допустимый диапазон.".into());
        }
        Ok(())
    }
}

fn video_name(value: &str) -> bool {
    value.rsplit_once('.').is_some_and(|(stem, ext)| {
        matches!(ext, "mp4" | "webm")
            && stem.len() == 32
            && stem.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

impl Database {
    pub fn appearances(&self) -> Result<BTreeMap<String, GameAppearance>> {
        let mut statement = self
            .connection
            .prepare("SELECT game_id,overrides FROM game_appearance")
            .map_err(text_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(text_error)?;
        let mut result = BTreeMap::new();
        for row in rows {
            let (id, raw) = row.map_err(text_error)?;
            if let Ok(mut appearance) = serde_json::from_str::<GameAppearance>(&raw) {
                if appearance.options.validate().is_err() {
                    continue;
                }
                appearance.video = appearance.video.filter(|name| video_name(name));
                result.insert(id, appearance);
            }
        }
        Ok(result)
    }

    fn update_appearance(
        &self,
        id: &str,
        options: Option<Appearance>,
        video: Option<Option<String>>,
    ) -> Result<GameAppearance> {
        self.write_appearance(id, move |value| {
            if let Some(options) = options {
                options.validate()?;
                value.options = options;
            }
            if let Some(video) = video {
                value.video = video;
            }
            Ok(())
        })
    }

    pub fn update_game_music(&self, id: &str, playlist: Playlist) -> Result<GameAppearance> {
        self.write_appearance(id, move |value| {
            playlist.validate()?;
            value.music = (!playlist.tracks.is_empty()).then_some(playlist);
            Ok(())
        })
    }

    pub fn game_music(&self, id: &str) -> Result<Option<Playlist>> {
        let playlist = self.read_appearance(id)?.music;
        if let Some(value) = &playlist {
            value.validate()?;
        }
        Ok(playlist)
    }

    fn read_appearance(&self, id: &str) -> Result<GameAppearance> {
        let raw: Option<String> = self
            .connection
            .query_row(
                "SELECT overrides FROM game_appearance WHERE game_id=?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(text_error)?;
        Ok(raw
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default())
    }

    fn write_appearance(
        &self,
        id: &str,
        change: impl FnOnce(&mut GameAppearance) -> Result<()>,
    ) -> Result<GameAppearance> {
        self.require_game(id)?;
        let mut value = self.read_appearance(id)?;
        change(&mut value)?;
        value.video = value.video.filter(|name| video_name(name));
        if value == GameAppearance::default() {
            self.connection
                .execute("DELETE FROM game_appearance WHERE game_id=?1", [id])
                .map_err(text_error)?;
        } else {
            let raw = serde_json::to_string(&value).map_err(text_error)?;
            self.connection
                .execute(
                    "INSERT INTO game_appearance(game_id,overrides) VALUES (?1,?2)
                ON CONFLICT(game_id) DO UPDATE SET overrides=excluded.overrides",
                    params![id, raw],
                )
                .map_err(text_error)?;
        }
        Ok(value)
    }

    fn palette_files(&self, id: &str) -> Result<Vec<String>> {
        let mut query = self
            .connection
            .prepare(
                "SELECT thumbnail_path FROM media WHERE game_id=?1 AND owned_cache=1 AND
            artwork_slot IN ('hero','wide','grid') AND thumbnail_path IS NOT NULL
            ORDER BY CASE artwork_slot WHEN 'wide' THEN 0 WHEN 'hero' THEN 1 ELSE 2 END",
            )
            .map_err(text_error)?;
        let rows = query
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(text_error)?;
        let files = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(text_error)?;
        Ok(files.into_iter().filter(|name| owned_name(name)).collect())
    }
}

fn import_video(path: &Path, root: &Path) -> Result<String> {
    const MAX_VIDEO: u64 = 150 * 1024 * 1024;
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut source = File::open(path).map_err(text_error)?;
    if source.metadata().map_err(text_error)?.len() > MAX_VIDEO {
        return Err("Видеофон должен занимать не больше 150 МБ.".into());
    }
    let mut header = [0; 12];
    source
        .read_exact(&mut header)
        .map_err(|_| "Файл видео повреждён.".to_string())?;
    let valid = match ext.as_str() {
        "mp4" => &header[4..8] == b"ftyp",
        "webm" => header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        _ => false,
    };
    if !valid {
        return Err("Выберите видео MP4 или WebM.".into());
    }
    source.rewind().map_err(text_error)?;
    fs::create_dir_all(root).map_err(text_error)?;
    let hash = uuid::Uuid::new_v4().simple().to_string();
    let name = format!("{hash}.{ext}");
    let staging = root.join(format!(".{hash}.tmp"));
    let result = (|| {
        let mut out = File::create_new(&staging).map_err(text_error)?;
        if std::io::copy(&mut source.take(MAX_VIDEO + 1), &mut out).map_err(text_error)? > MAX_VIDEO
        {
            return Err("Видеофон должен занимать не больше 150 МБ.".into());
        }
        out.sync_data().map_err(text_error)?;
        drop(out);
        fs::rename(&staging, root.join(&name)).map_err(text_error)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(staging);
        return Err(error);
    }
    Ok(name)
}

fn palette(path: PathBuf) -> Option<String> {
    let mut image = image::ImageReader::open(path).ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(1024);
    limits.max_image_height = Some(1024);
    limits.max_alloc = Some(8 * 1024 * 1024);
    image.limits(limits);
    let sample = image.decode().ok()?.thumbnail(56, 56).into_rgba8();
    let mut buckets = [(0.0_f32, 0.0_f32, 0.0_f32); 12];
    for [r, g, b, a] in sample.pixels().map(|pixel| pixel.0) {
        let [r, g, b] = [r, g, b].map(|n| f32::from(n) / 255.0);
        let high = r.max(g).max(b);
        let low = r.min(g).min(b);
        let delta = high - low;
        let light = (high + low) / 2.0;
        if a < 160 || delta < 0.10 || !(0.14..=0.89).contains(&light) {
            continue;
        }
        let sector = if high == r {
            (g - b) / delta
        } else if high == g {
            (b - r) / delta + 2.0
        } else {
            (r - g) / delta + 4.0
        };
        let hue = (sector * 60.0).rem_euclid(360.0);
        let weight = delta * (1.0 - (light - 0.53).abs());
        let angle = hue.to_radians();
        let bucket = &mut buckets[((hue + 15.0) / 30.0) as usize % 12];
        bucket.0 += weight;
        bucket.1 += angle.cos() * weight;
        bucket.2 += angle.sin() * weight;
    }
    let (weight, x, y) = buckets.into_iter().max_by(|a, b| a.0.total_cmp(&b.0))?;
    (weight >= 1.0).then(|| {
        format!(
            "hsl({:.0} 73% 75%)",
            y.atan2(x).to_degrees().rem_euclid(360.0)
        )
    })
}

#[tauri::command]
pub async fn atmosphere_save(
    state: State<'_, AppState>,
    id: String,
    profile: Option<serde_json::Value>,
) -> Result<()> {
    if profile
        .as_ref()
        .is_some_and(|v| v["version"] != 1 || v.to_string().len() > 32768)
    {
        return Err("Проверьте версию и размер профиля.".into());
    }
    with_database(state.inner().clone(), move |db| {
        db.write_appearance(&id, |game| {
            game.atmosphere = profile;
            Ok(())
        })
        .map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn atmosphere_library(
    state: State<'_, AppState>,
    themes: Option<Vec<serde_json::Value>>,
) -> Result<Vec<serde_json::Value>> {
    const KEY: &str = "atmosphere_presets";
    with_database(state.inner().clone(), move |db| {
        if let Some(items) = themes {
            if items.len() > 50
                || items
                    .iter()
                    .any(|v| v["version"] != 1 || v.to_string().len() > 32768)
            {
                return Err("Проверьте размер и версию стилей.".into());
            }
            db.write_json(KEY, &items)?;
            Ok(items)
        } else {
            Ok(db.read_json(KEY)?.unwrap_or_default())
        }
    })
    .await
}

#[tauri::command]
pub async fn atmosphere_export(app: AppHandle, content: String) -> Result<bool> {
    if content.len() > 32768 {
        return Err("Слишком большой профиль.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("Атмосфера Lumora", &["lumoratheme"])
            .set_file_name("Atmosphere.lumoratheme")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(text_error)?;
        if !crate::library::extension(&path, "lumoratheme") {
            return Err("Выберите файл .lumoratheme.".into());
        }
        fs::write(path, content).map_err(text_error)?;
        Ok(true)
    })
    .await
    .map_err(text_error)?
}

#[tauri::command]
pub async fn appearance_save(
    state: State<'_, AppState>,
    id: String,
    options: Appearance,
) -> Result<GameAppearance> {
    with_database(state.inner().clone(), move |db| {
        db.update_appearance(&id, Some(options), None)
    })
    .await
}

#[tauri::command]
pub async fn appearance_palette(state: State<'_, AppState>, id: String) -> Result<Option<String>> {
    let state = state.inner().clone();
    let files = with_database(state.clone(), move |db| db.palette_files(&id)).await?;
    if files.is_empty() {
        return Ok(None);
    }
    let root = state.directory.join("artwork");
    tauri::async_runtime::spawn_blocking(move || asset_palette(&root, &files))
        .await
        .map_err(text_error)
}

fn asset_palette(root: &Path, files: &[String]) -> Option<String> {
    files.iter().find_map(|file| palette(root.join(file)))
}

#[tauri::command]
pub async fn appearance_video(
    state: State<'_, AppState>,
    app: AppHandle,
    id: String,
    remove: bool,
) -> Result<Option<GameAppearance>> {
    let state = state.inner().clone();
    if remove {
        return with_database(state, move |db| {
            db.update_appearance(&id, None, Some(None)).map(Some)
        })
        .await;
    }
    let key = id.clone();
    with_database(state.clone(), move |db| db.require_game(&key)).await?;
    let folder = state.directory.join("backgrounds");
    let root = folder.clone();
    let name = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Видео", &["mp4", "webm"])
            .blocking_pick_file()
            .map(|path| import_video(&path.into_path().map_err(text_error)?, &folder))
            .transpose()
    })
    .await
    .map_err(text_error)??;
    let Some(name) = name else {
        return Ok(None);
    };
    let candidate = name.clone();
    let saved = with_database(state, move |db| {
        db.update_appearance(&id, None, Some(Some(candidate)))
    })
    .await;
    if saved.is_err() {
        let _ = fs::remove_file(root.join(name));
    }
    saved.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artwork::{Origin, Picture, Slot};
    use std::io::Cursor;

    #[test]
    fn appearance_palette_prefers_the_banner_and_falls_back_to_the_hero() {
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let root = std::env::temp_dir().join(format!("lumora-banner-{}", uuid::Uuid::new_v4()));
        let set_art = |slot, color| {
            let mut png = Cursor::new(Vec::new());
            image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(40, 30, image::Rgb(color)))
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
            db.set_picture(
                &root,
                "rpg",
                slot,
                Picture::prepare(png.into_inner(), slot).unwrap(),
                Origin {
                    provider: "local",
                    provider_id: None,
                    credit: None,
                },
            )
            .unwrap()
        };
        set_art(Slot::Hero, [231, 143, 45]);
        let banner = set_art(Slot::Wide, [33, 118, 230]);
        let paths = db.palette_files("rpg").unwrap();
        assert_eq!(paths[0], banner["rpg"].assets[&Slot::Wide].thumbnail);
        assert_eq!(
            asset_palette(&root, &paths).as_deref(),
            Some("hsl(214 73% 75%)")
        );

        set_art(Slot::Wide, [80, 80, 80]);
        assert_eq!(
            asset_palette(&root, &db.palette_files("rpg").unwrap()).as_deref(),
            Some("hsl(32 73% 75%)")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atmosphere_survives_appearance_updates_and_restart() {
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let profile = serde_json::json!({"version":1,"enabled":true,"layers":[{"kind":"rain"}]});
        db.write_appearance("rpg", |game| {
            game.atmosphere = Some(profile.clone());
            Ok(())
        })
        .unwrap();
        db.update_appearance("rpg", Some(Appearance::default()), None)
            .unwrap();
        let db = Database::initialize(db.connection).unwrap();
        assert_eq!(db.appearances().unwrap()["rpg"].atmosphere, Some(profile));
    }

    #[test]
    fn appearance_persistence_keeps_video_when_options_change() {
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let name = format!("{}.mp4", "a".repeat(32));
        db.update_appearance("rpg", None, Some(Some(name.clone())))
            .unwrap();
        let options = Appearance {
            accent: Some("#ac98ed".into()),
            parallax: Some(0),
            zoom: Some(120),
            ..Default::default()
        };
        db.update_appearance("rpg", Some(options.clone()), None)
            .unwrap();
        let db = Database::initialize(db.connection).unwrap();
        assert_eq!(
            db.appearances().unwrap()["rpg"],
            GameAppearance {
                atmosphere: None,
                options,
                video: Some(name),
                music: None,
            }
        );
        assert!(db
            .update_appearance(
                "rpg",
                Some(Appearance {
                    zoom: Some(42),
                    ..Default::default()
                }),
                None
            )
            .is_err());
        db.update_appearance("rpg", Some(Appearance::default()), Some(None))
            .unwrap();
        assert!(db.appearances().unwrap().is_empty());
    }
}
