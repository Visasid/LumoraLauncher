use crate::db::{Database, Game, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GameInput {
    pub title: String,
    pub description: String,
    pub genre: String,
    pub kind: LaunchKind,
    pub target: String,
    pub arguments: Vec<String>,
    pub directory: String,
    pub tracking_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LaunchKind {
    Exe,
    Uri,
}

impl LaunchKind {
    fn db(self) -> &'static str {
        match self {
            Self::Exe => "exe",
            Self::Uri => "uri",
        }
    }
    fn read(value: &str) -> Result<Self> {
        match value {
            "exe" => Ok(Self::Exe),
            "uri" => Ok(Self::Uri),
            _ => Err("Неизвестный тип запуска.".into()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    id: String,
    name: String,
    game_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: i64,
    pub game_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub seconds: i64,
    pub status: String,
    pub seen: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub steam: BTreeMap<String, crate::imports::Install>,
    pub entries: BTreeMap<String, GameInput>,
    pub collections: Vec<Collection>,
    pub sessions: Vec<Session>,
    pub total_seconds: i64,
    pub session_count: i64,
    pub totals: BTreeMap<String, GameTotals>,
    pub last_launched: BTreeMap<String, String>,
    pub hidden: Vec<String>,
    pub pinned: Vec<String>,
}

pub(crate) const MIN_SESSION_SECONDS: i64 = 60;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameTotals {
    seconds: i64,
    count: i64,
    last_played: String,
}

pub(crate) fn text_error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn exe_path(value: &str) -> Result<PathBuf> {
    let path = Path::new(value.trim());
    if !path.is_absolute() || !extension(path, "exe") || !path.is_file() {
        return Err("Укажите полный путь к существующему EXE-файлу.".into());
    }
    let canonical = dunce_path(path)?;
    if !extension(&canonical, "exe") {
        return Err("Целевой файл должен иметь расширение EXE.".into());
    }
    Ok(canonical)
}

fn dunce_path(path: &Path) -> Result<PathBuf> {
    // Keep the extended Windows path for File/Command operations, including long paths.
    path.canonicalize().map_err(text_error)
}

pub(crate) fn extension(path: &Path, value: &str) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(value))
}

pub(crate) fn approved_uri(value: &str) -> bool {
    // Fixed grammar for store game-launch commands. No arbitrary scheme, URL or query.
    if let Some(id) = value
        .strip_prefix("steam://rungameid/")
        .or_else(|| value.strip_prefix("steam://run/"))
    {
        return !id.is_empty()
            && id.len() <= 20
            && id.bytes().all(|b| b.is_ascii_digit())
            && id.parse::<u64>().is_ok_and(|n| n > 0);
    }
    if let Some(id) = value
        .strip_prefix("com.epicgames.launcher://apps/")
        .and_then(|uri| uri.strip_suffix("?action=launch&silent=true"))
    {
        return !id.is_empty()
            && id.len() <= 400
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':'));
    }
    false
}

impl GameInput {
    pub fn validated(mut self) -> Result<Self> {
        self.title = self.title.trim().to_owned();
        self.genre = self.genre.trim().to_owned();
        self.target = self.target.trim().to_owned();
        self.directory = self.directory.trim().to_owned();
        self.tracking_path = self.tracking_path.trim().to_owned();
        if self.title.is_empty()
            || self.title.chars().count() > 120
            || self.genre.chars().count() > 72
            || self.description.chars().count() > 4000
            || self.arguments.len() > 64
            || self.arguments.iter().any(|arg| arg.contains('\0'))
            || self
                .arguments
                .iter()
                .map(|s| s.encode_utf16().count())
                .sum::<usize>()
                > 12000
        {
            return Err("Проверьте название, длину описания и параметры запуска.".into());
        }
        match self.kind {
            LaunchKind::Exe => {
                exe_path(&self.target)?;
                if !self.directory.is_empty() {
                    let dir = Path::new(&self.directory);
                    if !dir.is_absolute() || !dir.is_dir() {
                        return Err("Рабочая папка должна существовать и иметь полный путь.".into());
                    }
                }
            }
            LaunchKind::Uri => {
                if !approved_uri(&self.target) {
                    return Err("Введите ссылку запуска Steam (steam://rungameid/123) или Epic Games в поддерживаемом формате.".into());
                }
                if !self.arguments.is_empty() || !self.directory.is_empty() {
                    return Err("Для ссылки магазина аргументы и рабочая папка недоступны.".into());
                }
            }
        }
        if !self.tracking_path.is_empty() {
            exe_path(&self.tracking_path)?;
        }
        Ok(self)
    }
}

pub(crate) fn from_path(path: &Path) -> Result<GameInput> {
    let mut input = GameInput {
        title: path
            .file_stem()
            .and_then(|n| n.to_str())
            .unwrap_or("Новая игра")
            .into(),
        description: String::new(),
        genre: String::new(),
        kind: LaunchKind::Exe,
        target: path.to_string_lossy().into_owned(),
        arguments: vec![],
        directory: String::new(),
        tracking_path: String::new(),
    };
    if extension(path, "lnk") {
        let (target, arguments, directory) = crate::process::resolve_shortcut(path)?;
        input.target = target;
        input.arguments = arguments;
        input.directory = directory;
    } else if extension(path, "url") && path.is_absolute() {
        let file = std::fs::File::open(path).map_err(text_error)?;
        use std::io::Read;
        let mut contents = Vec::new();
        file.take(16385)
            .read_to_end(&mut contents)
            .map_err(text_error)?;
        if contents.len() > 16384 {
            return Err("Файл ярлыка слишком большой.".into());
        }
        let decoded;
        let text = if contents.starts_with(&[255, 254]) {
            decoded = String::from_utf16_lossy(
                &contents[2..]
                    .chunks_exact(2)
                    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                    .collect::<Vec<_>>(),
            );
            decoded.as_str()
        } else {
            std::str::from_utf8(&contents).map_err(text_error)?
        };
        let uri = text
            .lines()
            .find_map(|line| line.trim().strip_prefix("URL="))
            .ok_or("Ссылка в ярлыке отсутствует.")?;
        input.kind = LaunchKind::Uri;
        input.target = uri.into();
    }
    input.validated()
}

impl Database {
    pub fn sessions_before(&self, before: Option<i64>) -> Result<Vec<Session>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id,game_id,started_at,ended_at,duration_seconds,status,seen_at IS NOT NULL
            FROM sessions WHERE id < ?1 AND (status='active' OR duration_seconds>=?2)
            ORDER BY id DESC LIMIT 100",
            )
            .map_err(text_error)?;
        let rows = statement
            .query_map([before.unwrap_or(i64::MAX), MIN_SESSION_SECONDS], |r| {
                Ok(Session {
                    id: r.get(0)?,
                    game_id: r.get(1)?,
                    started_at: r.get(2)?,
                    ended_at: r.get(3)?,
                    seconds: r.get(4)?,
                    status: r.get(5)?,
                    seen: r.get(6)?,
                })
            })
            .map_err(text_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text_error)
    }

    pub fn library(&self) -> Result<Library> {
        let mut statement = self.connection.prepare("SELECT id,title,description,presentation,launch_kind,launch_target,launch_arguments,working_directory,tracking_path FROM games WHERE launch_target IS NOT NULL").map_err(text_error)?;
        let mut rows = statement.query([]).map_err(text_error)?;
        let mut entries = BTreeMap::new();
        while let Some(row) = rows.next().map_err(text_error)? {
            let game: Game = serde_json::from_str(&row.get::<_, String>(3).map_err(text_error)?)
                .map_err(text_error)?;
            entries.insert(
                row.get(0).map_err(text_error)?,
                GameInput {
                    title: row.get(1).map_err(text_error)?,
                    description: row.get(2).map_err(text_error)?,
                    genre: game.genre,
                    kind: LaunchKind::read(&row.get::<_, String>(4).map_err(text_error)?)?,
                    target: row.get(5).map_err(text_error)?,
                    arguments: serde_json::from_str(&row.get::<_, String>(6).map_err(text_error)?)
                        .map_err(text_error)?,
                    directory: row
                        .get::<_, Option<String>>(7)
                        .map_err(text_error)?
                        .unwrap_or_default(),
                    tracking_path: row
                        .get::<_, Option<String>>(8)
                        .map_err(text_error)?
                        .unwrap_or_default(),
                },
            );
        }
        let mut statement = self
            .connection
            .prepare("SELECT id,name FROM collections ORDER BY name COLLATE NOCASE")
            .map_err(text_error)?;
        let mut collections = statement
            .query_map([], |r| {
                Ok(Collection {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    game_ids: vec![],
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(text_error)?;
        let mut members = self
            .connection
            .prepare("SELECT game_id FROM collection_games WHERE collection_id=?1")
            .map_err(text_error)?;
        for collection in &mut collections {
            collection.game_ids = members
                .query_map([&collection.id], |r| r.get(0))
                .map_err(text_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(text_error)?;
        }
        let sessions = self.sessions_before(None)?;
        let mut statement = self
            .connection
            .prepare(
                "WITH tracked AS (
                    SELECT game_id, sum(duration_seconds) AS seconds, count(*) AS sessions, max(started_at) AS last_played
                    FROM sessions WHERE duration_seconds>=?1 GROUP BY game_id
                )
                SELECT g.id, max(0, coalesce(t.seconds, 0) + g.playtime_adjustment_seconds),
                    coalesce(t.sessions, 0), coalesce(t.last_played, '')
                FROM games g LEFT JOIN tracked t ON t.game_id=g.id
                WHERE t.sessions IS NOT NULL OR g.playtime_adjustment_seconds <> 0",
            )
            .map_err(text_error)?;
        let totals: BTreeMap<String, GameTotals> = statement
            .query_map([MIN_SESSION_SECONDS], |r| {
                Ok((
                    r.get(0)?,
                    GameTotals {
                        seconds: r.get(1)?,
                        count: r.get(2)?,
                        last_played: r.get(3)?,
                    },
                ))
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let total_seconds = totals.values().map(|t| t.seconds).sum();
        let session_count = totals.values().map(|t| t.count).sum();
        let mut launches = self.connection.prepare(
            "SELECT game_id,max(started_at) FROM sessions WHERE seen_at IS NOT NULL GROUP BY game_id"
        ).map_err(text_error)?;
        let last_launched = launches
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let mut flags = self
            .connection
            .prepare("SELECT id,hidden,pinned FROM games WHERE hidden OR pinned")
            .map_err(text_error)?;
        let mut hidden = Vec::new();
        let mut pinned = Vec::new();
        let rows = flags
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            })
            .map_err(text_error)?;
        for row in rows {
            let (id, hide, pin) = row.map_err(text_error)?;
            if hide {
                hidden.push(id.clone());
            }
            if pin {
                pinned.push(id);
            }
        }
        Ok(Library {
            steam: crate::imports::installed(self)?,
            entries,
            collections,
            sessions,
            total_seconds,
            session_count,
            totals,
            last_launched,
            hidden,
            pinned,
        })
    }

    pub fn set_playtime(&self, id: &str, seconds: i64) -> Result<()> {
        if !(0..360_000_000).contains(&seconds) {
            return Err("Укажите наигранное время от 0 до 99 999 часов 59 минут.".into());
        }
        let changed = self.connection.execute(
            "UPDATE games SET playtime_adjustment_seconds=?2-coalesce((
                SELECT sum(duration_seconds) FROM sessions WHERE game_id=?1 AND duration_seconds>=?3
            ),0) WHERE id=?1",
            params![id, seconds, MIN_SESSION_SECONDS],
        ).map_err(text_error)?;
        if changed == 0 { return Err("Игра не найдена.".into()); }
        Ok(())
    }

    pub fn save_game(&self, id: Option<String>, input: GameInput) -> Result<String> {
        let input = input.validated()?;
        let picture = "/art/local-game.svg".to_string();
        let game = Game {
            id: id.clone().unwrap_or_else(|| Uuid::new_v4().to_string()),
            title: input.title.clone(),
            description: input.description.clone(),
            genre: input.genre.clone(),
            subtitle: "Локальная библиотека".into(),
            year: String::new(),
            accent: "#c4b5fd".into(),
            hero: picture.clone(),
            cover: picture,
            favorite: false,
            wordmark: "local".into(),
            chapter: String::new(),
        };
        let presentation = serde_json::to_string(&game).map_err(text_error)?;
        let arguments = serde_json::to_string(&input.arguments).map_err(text_error)?;
        let fields = params![
            game.id,
            game.title,
            game.description,
            presentation,
            input.kind.db(),
            input.target,
            arguments,
            nonempty(&input.directory),
            nonempty(&input.tracking_path)
        ];
        if id.is_some() {
            if self.connection.execute("UPDATE games SET title=?2,description=?3,presentation=?4,launch_kind=?5,launch_target=?6,launch_arguments=?7,working_directory=?8,tracking_path=?9 WHERE id=?1 AND source='manual'",fields).map_err(text_error)? == 0 {
                return Err("Игра не найдена или входит в демонстрационную коллекцию.".into());
            }
        } else {
            self.connection.execute("INSERT INTO games(id,title,description,presentation,launch_kind,launch_target,launch_arguments,working_directory,tracking_path) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",fields).map_err(text_error)?;
        }
        Ok(game.id)
    }

    pub fn remove_game(&self, id: &str) -> Result<()> {
        let count = self.connection.execute("DELETE FROM games WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM sessions WHERE game_id=?1 AND status='active')",[id]).map_err(text_error)?;
        if count == 0 {
            return Err("Остановите игру перед удалением её записи.".into());
        }
        Ok(())
    }

    pub fn save_collection(
        &self,
        id: Option<String>,
        name: String,
        game_ids: Vec<String>,
    ) -> Result<()> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 72 || game_ids.len() > 20000 {
            return Err("Проверьте название и состав коллекции.".into());
        }
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let collection_id = id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
        if id.is_some() {
            if transaction
                .execute(
                    "UPDATE collections SET name=?2 WHERE id=?1",
                    params![collection_id, name],
                )
                .map_err(text_error)?
                == 0
            {
                return Err("Коллекция не найдена.".into());
            }
            transaction
                .execute(
                    "DELETE FROM collection_games WHERE collection_id=?1",
                    [&collection_id],
                )
                .map_err(text_error)?;
        } else {
            transaction
                .execute(
                    "INSERT INTO collections(id,name) VALUES(?1,?2)",
                    params![collection_id, name],
                )
                .map_err(text_error)?;
        }
        for game in game_ids {
            transaction
                .execute(
                    "INSERT OR IGNORE INTO collection_games VALUES(?1,?2)",
                    params![collection_id, game],
                )
                .map_err(text_error)?;
        }
        transaction.commit().map_err(text_error)
    }

    pub fn remove_collection(&self, id: &str) -> Result<()> {
        self.connection
            .execute("DELETE FROM collections WHERE id=?1", [id])
            .map_err(text_error)?;
        Ok(())
    }

    pub fn game_to_launch(&self, id: &str) -> Result<GameInput> {
        // Get configuration only for the requested saved game.
        let row = self.connection.query_row("SELECT title,description,launch_kind,launch_target,launch_arguments,working_directory,tracking_path FROM games WHERE id=?1 AND launch_target IS NOT NULL", [id],
            |r| Ok((r.get(0)?,r.get(1)?,r.get::<_,String>(2)?,r.get(3)?,r.get::<_,String>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,Option<String>>(6)?)))
            .optional().map_err(text_error)?.ok_or("Для этой игры запуск не задан.")?;
        GameInput {
            title: row.0,
            description: row.1,
            genre: String::new(),
            kind: LaunchKind::read(&row.2)?,
            target: row.3,
            arguments: serde_json::from_str(&row.4).map_err(text_error)?,
            directory: row.5.unwrap_or_default(),
            tracking_path: row.6.unwrap_or_default(),
        }
        .validated()
    }
}

fn nonempty(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}
