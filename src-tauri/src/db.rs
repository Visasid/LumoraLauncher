use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

pub(crate) type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Game {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub description: String,
    pub genre: String,
    pub year: String,
    pub accent: String,
    pub hero: String,
    pub cover: String,
    pub favorite: bool,
    pub wordmark: String,
    pub chapter: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub startup: StartupMode,
    pub reduced_motion: bool,
    pub transitions: bool,
    pub adaptive_colors: bool,
    pub glass: bool,
    #[serde(default)]
    pub glass_materials: crate::glass::Preferences,
    #[serde(default)]
    pub home_sort: HomeSort,
    pub show_widgets: bool,
    #[serde(default = "sound_enabled")]
    pub startup_sound: bool,
    #[serde(default)]
    pub cover_motion: CoverMotion,
    #[serde(default = "default_parallax")]
    pub parallax: u8,
    #[serde(default = "sound_enabled")]
    pub live_backgrounds: bool,
    pub ui_scale: u16,
    #[serde(default)]
    pub game_launch: crate::game_launch::Preferences,
    #[serde(default)]
    pub gamepad_shortcut: GamepadShortcut,
    #[serde(default)]
    pub search_shortcut: SearchShortcut,
    #[serde(default)]
    pub visual: VisualPreferences,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atmosphere: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum AmbientBackground {
    #[default]
    Animated,
    Static,
    Solid,
    Custom,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum HeadingFont {
    #[default]
    Classic,
    Manrope,
    Golos,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum CardTitles {
    #[default]
    Overlay,
    Below,
    Focus,
    Hidden,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
struct CardDisplay {
    titles: CardTitles,
    genre: bool,
    source: bool,
    favorite: bool,
    time: bool,
    progress: bool,
    completed: bool,
}

impl Default for CardDisplay {
    fn default() -> Self {
        Self {
            titles: CardTitles::Overlay,
            genre: true,
            source: false,
            favorite: true,
            time: false,
            progress: true,
            completed: true,
        }
    }
}

fn home_cards() -> CardDisplay {
    CardDisplay {
        genre: false,
        progress: false,
        ..Default::default()
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Carousel {
    #[default]
    Wide,
    Poster,
    Icon,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct VisualPreferences {
    carousel: Carousel,
    #[serde(rename = "carouselScale")]
    carousel_scale: u8,
    background: AmbientBackground,
    headings: HeadingFont,
    library: CardDisplay,
    home: CardDisplay,
}

impl Default for VisualPreferences {
    fn default() -> Self {
        Self {
            carousel: Default::default(),
            carousel_scale: 100,
            background: Default::default(),
            headings: Default::default(),
            library: Default::default(),
            home: home_cards(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GamepadShortcut {
    F8,
    F9,
    #[default]
    F10,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SearchShortcut {
    #[default]
    CtrlF,
    CtrlK,
    F3,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StartupMode {
    Full,
    Fast,
    Off,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HomeSort {
    #[default]
    Recent,
    Added,
    Alphabetical,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CoverMotion {
    Off,
    #[default]
    Selected,
    Visible,
}

fn sound_enabled() -> bool {
    true
}
fn default_parallax() -> u8 {
    25
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            startup: StartupMode::Full,
            reduced_motion: false,
            transitions: true,
            adaptive_colors: true,
            glass: true,
            glass_materials: Default::default(),
            home_sort: HomeSort::Recent,
            show_widgets: true,
            startup_sound: true,
            cover_motion: CoverMotion::Selected,
            parallax: default_parallax(),
            live_backgrounds: true,
            ui_scale: 100,
            game_launch: Default::default(),
            gamepad_shortcut: Default::default(),
            search_shortcut: Default::default(),
            visual: Default::default(),
            atmosphere: None,
        }
    }
}

impl Settings {
    pub fn validate(&self) -> Result<()> {
        if !(75..=140).contains(&self.visual.carousel_scale) {
            return Err("Размер карточек должен быть от 75 до 140%.".into());
        }
        if !(85..=115).contains(&self.ui_scale) {
            return Err("Масштаб интерфейса должен быть от 85 до 115 %.".into());
        }
        if self.parallax > 100 {
            return Err("Интенсивность параллакса должна быть от 0 до 100 %.".into());
        }
        self.glass_materials.validate()?;
        self.game_launch.validate()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub games: Vec<Game>,
    pub settings: Settings,
    pub selected_id: String,
    pub library: crate::library::Library,
    pub artwork: crate::artwork::ArtworkIndex,
    pub appearance: std::collections::BTreeMap<String, crate::appearance::GameAppearance>,
}

pub(crate) const SCHEMA_VERSION: i64 = 8;
pub(crate) const MIGRATION_1: &str = include_str!("../migrations/001_initial.sql");
pub(crate) const MIGRATION_2: &str = include_str!("../migrations/002_library.sql");
pub(crate) const MIGRATION_3: &str = include_str!("../migrations/003_artwork.sql");
pub(crate) const MIGRATION_4: &str = include_str!("../migrations/004_achievements.sql");
pub(crate) const MIGRATION_5: &str = include_str!("../migrations/005_session_recaps.sql");
pub(crate) const MIGRATION_6: &str = include_str!("../migrations/006_music_files.sql");
pub(crate) const MIGRATION_7: &str = include_str!("../migrations/007_music_providers.sql");
pub(crate) const MIGRATION_8: &str = include_str!("../migrations/008_manual_playtime.sql");

pub struct Database {
    pub connection: Connection,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        let connection = Connection::open(path).map_err(|e| e.to_string())?;
        Self::initialize(connection)
    }

    pub(crate) fn initialize(mut connection: Connection) -> Result<Self> {
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        connection
            .execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
            .map_err(|e| e.to_string())?;
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if version > SCHEMA_VERSION {
            return Err("База создана более новой версией Lumora. Обновите приложение.".into());
        }
        if version < 1 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_1)
                .map_err(|e| e.to_string())?;
            let games: Vec<Game> =
                serde_json::from_str(include_str!("../../src/lib/demo-library.json"))
                    .map_err(|e| e.to_string())?;
            for game in games {
                transaction.execute("INSERT INTO games(id,title,description,source,presentation) VALUES (?1,?2,?3,'demo',?4)",
                    params![game.id, game.title, game.description, serde_json::to_string(&game).map_err(|e| e.to_string())?])
                    .map_err(|e| e.to_string())?;
            }
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 2 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_2)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 3 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_3)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 4 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_4)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 5 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_5)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 6 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_6)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 7 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_7)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        if version < 8 {
            let transaction = connection.transaction().map_err(|e| e.to_string())?;
            transaction
                .execute_batch(MIGRATION_8)
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())?;
        }
        Ok(Self { connection })
    }

    pub fn bootstrap(&self) -> Result<Bootstrap> {
        let mut statement = self
            .connection
            .prepare("SELECT presentation,favorite FROM games ORDER BY rowid")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut games = Vec::new();
        for row in rows {
            let (json, favorite) = row.map_err(|e| e.to_string())?;
            let mut game: Game = serde_json::from_str(&json).map_err(|e| e.to_string())?;
            game.favorite = favorite;
            games.push(game);
        }
        let settings: Settings = self.read_json("appearance")?.unwrap_or_default();
        settings.validate()?;
        let requested: Option<String> = self.read_json("selected_game")?;
        let selected_id = requested
            .filter(|id| games.iter().any(|g| &g.id == id))
            .or_else(|| games.first().map(|g| g.id.clone()))
            .unwrap_or_default();
        Ok(Bootstrap {
            games,
            settings,
            selected_id,
            library: self.library()?,
            artwork: self.artwork()?,
            appearance: self.appearances()?,
        })
    }

    pub(crate) fn read_json<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        let value: Option<String> = self
            .connection
            .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        value
            .map(|v| serde_json::from_str(&v).map_err(|e| e.to_string()))
            .transpose()
    }

    pub(crate) fn write_json<T: Serialize>(&self, key: &str, value: &T) -> Result<()> {
        let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
        self.connection.execute("INSERT INTO settings(key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, json])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn select_game(&self, id: &str) -> Result<()> {
        self.require_game(id)?;
        self.write_json("selected_game", &id)
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        self.require_game(id)?;
        self.connection
            .execute(
                "UPDATE games SET favorite=?2 WHERE id=?1",
                params![id, favorite],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(crate) fn require_game(&self, id: &str) -> Result<()> {
        if id.is_empty() || id.len() > 128 {
            return Err("Некорректный идентификатор игры.".into());
        }
        let exists: bool = self
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM games WHERE id=?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("Игра не найдена в библиотеке.".into());
        }
        Ok(())
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        settings.validate()?;
        self.write_json("appearance", settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Database {
        Database::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }
    #[test]
    fn migration_seeds_eight_games_without_fabricating_sessions() {
        let db = database();
        assert_eq!(db.bootstrap().unwrap().games.len(), 8);
        let count: i64 = db
            .connection
            .query_row("SELECT count(*) FROM sessions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
        let version: i64 = db
            .connection
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }
    #[test]
    fn selection_favorites_and_settings_survive_reopen() {
        let db = database();
        db.select_game("space").unwrap();
        db.set_favorite("space", true).unwrap();
        let settings = Settings {
            startup: StartupMode::Fast,
            ui_scale: 110,
            visual: VisualPreferences {
                carousel: Carousel::Icon,
                carousel_scale: 125,
                ..Default::default()
            },
            ..Settings::default()
        };
        db.save_settings(&settings).unwrap();
        let reopened = Database::initialize(db.connection).unwrap();
        let data = reopened.bootstrap().unwrap();
        assert_eq!(data.selected_id, "space");
        assert!(
            data.games
                .iter()
                .find(|g| g.id == "space")
                .unwrap()
                .favorite
        );
        assert_eq!(data.settings, settings);
        assert_eq!(data.games.len(), 8);
    }
    #[test]
    fn unknown_game_and_invalid_settings_do_not_change_state() {
        let db = database();
        assert!(db.select_game("'; DROP TABLE games; --").is_err());
        assert!(db.set_favorite("missing", true).is_err());
        let invalid = Settings {
            ui_scale: 900,
            ..Settings::default()
        };
        assert!(db.save_settings(&invalid).is_err());
        assert_eq!(db.bootstrap().unwrap().settings, Settings::default());
    }
    #[test]
    fn migration_is_not_reapplied_and_does_not_recreate_deleted_demo() {
        let db = database();
        db.connection
            .execute("DELETE FROM games WHERE id='rpg'", [])
            .unwrap();
        let reopened = Database::initialize(db.connection).unwrap();
        assert_eq!(reopened.bootstrap().unwrap().games.len(), 7);
    }
    #[test]
    fn refuses_future_database_schema() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("PRAGMA user_version = 99;")
            .unwrap();
        assert!(Database::initialize(connection).is_err());
    }
    #[test]
    fn game_relations_enforce_foreign_keys() {
        let db = database();
        assert!(db
            .connection
            .execute(
                "INSERT INTO sessions(game_id,started_at) VALUES ('missing','2026-12-02')",
                []
            )
            .is_err());
    }
}
