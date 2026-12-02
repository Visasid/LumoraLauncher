use crate::{
    db::{Database, Result},
    library::text_error,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
pub const INDIVIDUAL_BASE: u64 = 76561197960265728;
pub fn valid_account(value: &str) -> bool {
    value.len() == 17
        && value.bytes().all(|c| c.is_ascii_digit())
        && value
            .parse::<u64>()
            .is_ok_and(|id| (INDIVIDUAL_BASE + 1..=INDIVIDUAL_BASE + u32::MAX as u64).contains(&id))
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Preferences {
    pub enabled: bool,
    pub automatic: bool,
    pub session_minutes: u32,
    pub cache_hours: u32,
    pub rarity_days: u32,
    pub rarity: bool,
    pub spoilers: bool,
    pub rare_effects: bool,
    pub frames: bool,
    pub card_progress: bool,
    pub hide_empty: bool,
    pub notifications: bool,
    pub toast_seconds: u32,
    pub toast_position: String,
    pub sound: bool,
    pub volume: u32,
    pub minimum_rarity: u32,
    pub mute_when_playing: bool,
    pub system_when_hidden: bool,
    pub retry_offline: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            automatic: true,
            session_minutes: 10,
            cache_hours: 12,
            rarity_days: 7,
            rarity: true,
            spoilers: true,
            rare_effects: true,
            frames: true,
            card_progress: true,
            hide_empty: false,
            notifications: true,
            toast_seconds: 6,
            toast_position: "bottomRight".into(),
            sound: true,
            volume: 45,
            minimum_rarity: 0,
            mute_when_playing: false,
            system_when_hidden: false,
            retry_offline: true,
        }
    }
}
impl Preferences {
    pub fn validate(&self) -> Result<()> {
        if !(2..=120).contains(&self.session_minutes)
            || !(1..=168).contains(&self.cache_hours)
            || !(1..=30).contains(&self.rarity_days)
            || !(3..=15).contains(&self.toast_seconds)
            || !matches!(
                self.toast_position.as_str(),
                "bottomRight" | "bottomLeft" | "topRight" | "topLeft"
            )
            || self.volume > 100
            || self.minimum_rarity > 4
        {
            return Err("Некорректные настройки достижений.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConnectionConfig {
    pub account: String,
    pub enabled: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Manual,
    Automatic,
}
impl Mode {
    pub fn db(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Automatic => "automatic",
        }
    }
    fn parse(value: &str) -> Self {
        if value == "automatic" {
            Self::Automatic
        } else {
            Self::Manual
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub app_id: Option<u32>,
    pub mode: Mode,
    pub auto_minutes: Option<u32>,
    pub widget: bool,
    pub spoilers: Option<bool>,
}
impl Default for Binding {
    fn default() -> Self {
        Self {
            app_id: None,
            mode: Mode::Manual,
            auto_minutes: None,
            widget: true,
            spoilers: None,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub total: u32,
    pub earned: u32,
    pub official_total: u32,
    pub official_earned: u32,
    pub customized: bool,
    pub completed_at: Option<i64>,
    pub widget: bool,
}
impl Summary {
    pub fn complete(&self) -> bool {
        self.total > 0 && self.total == self.earned
    }
    pub fn official(&self) -> bool {
        self.official_total > 0 && self.official_total == self.official_earned
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Achievement {
    pub id: i64,
    pub source: String,
    pub title: String,
    pub description: String,
    pub requirement: String,
    pub category: String,
    pub secret: bool,
    pub excluded: bool,
    pub rarity: Option<f64>,
    pub position: i64,
    pub earned: bool,
    pub earned_at: Option<i64>,
    pub method: String,
    pub has_icon: bool,
}
#[derive(Default, Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncInfo {
    pub schema_at: Option<i64>,
    pub rarity_at: Option<i64>,
    pub progress_at: Option<i64>,
    pub attempt_at: Option<i64>,
    pub error: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub binding: Binding,
    pub summary: Summary,
    pub entries: Vec<Achievement>,
    pub sync: SyncInfo,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: i64,
    pub title: String,
    pub has_icon: bool,
    pub rarity: Option<f64>,
}
pub enum AchievementIconSource {
    Local(String),
    Steam { app: u32, url: String },
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Award {
    pub game_id: String,
    pub game_title: String,
    pub id: i64,
    pub title: String,
    pub description: String,
    pub rarity: Option<f64>,
    pub completed: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Custom {
    pub title: String,
    pub description: String,
    pub requirement: String,
    pub category: String,
    pub secret: bool,
}
impl Custom {
    fn validated(mut self) -> Result<Self> {
        self.title = self.title.trim().to_string();
        self.category = self.category.trim().to_string();
        if self.title.is_empty()
            || self.title.chars().count() > 160
            || self.description.chars().count() > 3000
            || self.requirement.chars().count() > 3000
            || self.category.chars().count() > 80
        {
            return Err("Проверьте название и длину полей достижения.".into());
        }
        Ok(self)
    }
}
#[derive(Debug, Clone)]
pub struct Definition {
    pub external_id: String,
    pub title: String,
    pub description: String,
    pub secret: bool,
    pub icon: Option<String>,
    pub locked_icon: Option<String>,
}
#[derive(Debug, Clone)]
pub struct PlayerState {
    pub external_id: String,
    pub earned: bool,
    pub earned_at: Option<i64>,
}
pub struct Import {
    pub definitions: Option<Vec<Definition>>,
    pub rarity: Option<HashMap<String, f64>>,
    pub progress: Option<Vec<PlayerState>>,
    pub error: Option<String>,
}
#[derive(Clone, Debug)]
pub struct Target {
    pub game: String,
    pub app: u32,
    pub account: String,
    pub mode: Mode,
    pub interval: u32,
    pub sync: SyncInfo,
    pub active: bool,
    pub has_entries: bool,
}
impl Target {
    pub fn progress_account(&self) -> &str {
        if self.mode == Mode::Automatic {
            &self.account
        } else {
            ""
        }
    }
}

const ROWS:&str="WITH marks AS (
 SELECT a.*, CASE WHEN a.source='custom' THEN 'custom' ELSE coalesce(b.mode,'manual') END AS method,
 p.achievement_id IS NOT NULL AS earned,p.earned_at
 FROM achievements a LEFT JOIN achievement_games b ON b.game_id=a.game_id
 LEFT JOIN achievement_progress p ON p.achievement_id=a.id AND p.method=CASE WHEN a.source='custom' THEN 'custom' ELSE coalesce(b.mode,'manual') END
 AND p.account=CASE WHEN a.source='steam' AND b.mode='automatic' THEN ?1 ELSE '' END
 WHERE a.retired=0 AND (a.source='custom' OR a.external_app=b.steam_app) AND (?2 IS NULL OR a.game_id=?2)
)";

fn row(item: &rusqlite::Row<'_>) -> rusqlite::Result<Achievement> {
    Ok(Achievement {
        id: item.get(0)?,
        source: item.get(1)?,
        title: item.get(2)?,
        description: item.get(3)?,
        requirement: item.get(4)?,
        category: item.get(5)?,
        secret: item.get(6)?,
        excluded: item.get(7)?,
        rarity: item.get(8)?,
        position: item.get(9)?,
        earned: item.get(10)?,
        earned_at: item.get(11)?,
        method: item.get(12)?,
        has_icon: item.get(13)?,
    })
}
fn marks(db: &Connection, game: &str, account: &str) -> Result<Vec<Achievement>> {
    let mut query=db.prepare(&format!("{ROWS} SELECT id,source,title,description,requirement,category,secret,excluded,rarity,position,earned,earned_at,method,coalesce(local_icon,icon,locked_icon) IS NOT NULL FROM marks ORDER BY position,id")).map_err(text_error)?;
    let rows = query
        .query_map(params![account, game], row)
        .map_err(text_error)?;
    rows.collect::<rusqlite::Result<_>>().map_err(text_error)
}
fn summaries(
    db: &Connection,
    game: Option<&str>,
    account: &str,
) -> Result<BTreeMap<String, Summary>> {
    let mut query=db.prepare(&format!("{ROWS} SELECT m.game_id,
        sum(CASE WHEN NOT m.excluded THEN 1 ELSE 0 END),sum(CASE WHEN m.earned AND NOT m.excluded THEN 1 ELSE 0 END),
        sum(m.source='steam'),sum(m.source='steam' AND m.earned),
        max(m.source='custom' OR m.excluded),
        (SELECT earned_at FROM achievement_completion c WHERE c.game_id=m.game_id AND c.ended_at IS NULL
            ORDER BY (c.kind='customized') DESC LIMIT 1),
        coalesce((SELECT widget FROM achievement_games b WHERE b.game_id=m.game_id),1)
        FROM marks m GROUP BY m.game_id")).map_err(text_error)?;
    let rows = query
        .query_map(params![account, game], |r| {
            Ok((
                r.get(0)?,
                Summary {
                    total: r.get(1)?,
                    earned: r.get(2)?,
                    official_total: r.get(3)?,
                    official_earned: r.get(4)?,
                    customized: r.get(5)?,
                    completed_at: r.get(6)?,
                    widget: r.get(7)?,
                },
            ))
        })
        .map_err(text_error)?;
    rows.collect::<rusqlite::Result<_>>().map_err(text_error)
}
fn binding(db: &Connection, game: &str) -> Result<Binding> {
    db.query_row("SELECT steam_app,mode,auto_minutes,widget,spoilers FROM achievement_games WHERE game_id=?1",[game],|r|
        Ok(Binding{app_id:r.get(0)?,mode:Mode::parse(&r.get::<_,String>(1)?),auto_minutes:r.get(2)?,widget:r.get(3)?,spoilers:r.get(4)?}))
        .optional().map(|v|v.unwrap_or_default()).map_err(text_error)
}
fn sync_info(db: &Connection, game: &str, app: u32, account: &str) -> Result<SyncInfo> {
    db.query_row("SELECT schema_at,rarity_at,progress_at,attempt_at,error FROM achievement_sync WHERE game_id=?1 AND app=?2 AND account=?3",
        params![game,app,account],|r|Ok(SyncInfo{schema_at:r.get(0)?,rarity_at:r.get(1)?,progress_at:r.get(2)?,attempt_at:r.get(3)?,error:r.get(4)?}))
        .optional().map(|v|v.unwrap_or_default()).map_err(text_error)
}

impl Database {
    pub fn achievement_preferences(&self) -> Result<Preferences> {
        Ok(self.read_json("achievements")?.unwrap_or_default())
    }
    pub fn steam_connection(&self) -> Result<ConnectionConfig> {
        Ok(self.read_json("steam_achievements")?.unwrap_or_default())
    }
    pub fn achievement_summaries(&self) -> Result<BTreeMap<String, Summary>> {
        let mut result = summaries(&self.connection, None, &self.steam_connection()?.account)?;
        let mut query = self
            .connection
            .prepare("SELECT game_id FROM achievement_games WHERE widget=0")
            .map_err(text_error)?;
        let ids = query
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(text_error)?;
        for id in ids {
            result.entry(id.map_err(text_error)?).or_default();
        }
        Ok(result)
    }
    pub fn achievement_preview(&self, game: &str) -> Result<Vec<Preview>> {
        let account = self.steam_connection()?.account;
        let mut query=self.connection.prepare(&format!("{ROWS} SELECT id,title,coalesce(local_icon,icon,locked_icon) IS NOT NULL,rarity
            FROM marks WHERE earned AND excluded=0 ORDER BY earned_at DESC,coalesce(rarity,101),id DESC LIMIT 3")).map_err(text_error)?;
        let rows = query
            .query_map(params![account, game], |r| {
                Ok(Preview {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    has_icon: r.get(2)?,
                    rarity: r.get(3)?,
                })
            })
            .map_err(text_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text_error)
    }
    pub fn achievement_detail(&self, game: &str) -> Result<Detail> {
        self.require_game(game)?;
        let b = binding(&self.connection, game)?;
        let config = self.steam_connection()?;
        let sync = if let Some(app) = b.app_id {
            sync_info(
                &self.connection,
                game,
                app,
                if b.mode == Mode::Automatic {
                    &config.account
                } else {
                    ""
                },
            )?
        } else {
            SyncInfo::default()
        };
        let summary = summaries(&self.connection, Some(game), &config.account)?
            .remove(game)
            .unwrap_or(Summary {
                widget: b.widget,
                ..Default::default()
            });
        Ok(Detail {
            binding: b,
            summary,
            entries: marks(&self.connection, game, &config.account)?,
            sync,
        })
    }

    pub fn configure_achievements(&self, game: &str, b: Binding) -> Result<()> {
        self.require_game(game)?;
        if b.app_id == Some(0)
            || b.auto_minutes.is_some_and(|n| !(2..=120).contains(&n))
            || b.app_id.is_none() && b.mode == Mode::Automatic
        {
            return Err(
                "Для автоматического режима нужен Steam AppID. Интервал — от 2 до 120 минут."
                    .into(),
            );
        }
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        tx.execute("INSERT INTO achievement_games(game_id,steam_app,mode,auto_minutes,widget,spoilers) VALUES(?1,?2,?3,?4,?5,?6)
         ON CONFLICT(game_id) DO UPDATE SET steam_app=excluded.steam_app,mode=excluded.mode,auto_minutes=excluded.auto_minutes,widget=excluded.widget,spoilers=excluded.spoilers",
         params![game,b.app_id,b.mode.db(),b.auto_minutes,b.widget,b.spoilers]).map_err(text_error)?;
        completion(&tx, game, &account)?;
        tx.commit().map_err(text_error)
    }

    pub fn mark_achievement(
        &self,
        game: &str,
        id: i64,
        earned: bool,
        time: Option<i64>,
        unknown: bool,
    ) -> Result<Option<Award>> {
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let before = summaries(&tx, Some(game), &account)?
            .remove(game)
            .unwrap_or_default()
            .complete();
        let target = marks(&tx, game, &account)?
            .into_iter()
            .find(|item| item.id == id)
            .ok_or("Достижение не найдено.")?;
        if target.method == "automatic" {
            return Err("Прогресс Steam изменяется только при синхронизации.".into());
        }
        if time.is_some_and(|t| t < 0 || t > epoch() + 300) {
            return Err("Укажите прошедшую дату получения.".into());
        }
        let value = if unknown {
            None
        } else {
            Some(time.unwrap_or_else(epoch))
        };
        if earned {
            write_progress(&tx, id, &target.method, "", value)?;
            if !target.earned {
                record_unlock(&tx, id, &target.method, "", value)?;
            } else {
                correct_unlock_date(&tx, id, &target.method, "", value)?;
            }
        } else {
            tx.execute("DELETE FROM achievement_progress WHERE achievement_id=?1 AND method=?2 AND account=''",params![id,target.method]).map_err(text_error)?;
        }
        let after = completion(&tx, game, &account)?;
        let award = if earned && !target.earned {
            Some(award(&tx, game, &target, !before && after.complete())?)
        } else {
            None
        };
        tx.commit().map_err(text_error)?;
        Ok(award)
    }

    pub fn custom_achievement(&self, game: &str, id: Option<i64>, value: Custom) -> Result<i64> {
        let value = value.validated()?;
        self.require_game(game)?;
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let id = if let Some(id) = id {
            if tx.execute("UPDATE achievements SET title=?3,description=?4,requirement=?5,category=?6,secret=?7 WHERE game_id=?1 AND id=?2 AND source='custom'",
            params![game,id,value.title,value.description,value.requirement,value.category,value.secret]).map_err(text_error)?==0 {
                return Err("Пользовательское достижение не найдено.".into());
            }
            id
        } else {
            tx.execute("INSERT INTO achievements(game_id,source,external_id,title,description,requirement,category,secret,position)
                SELECT ?1,'custom',?2,?3,?4,?5,?6,?7,coalesce(max(position),99999)+1 FROM achievements WHERE game_id=?1 AND source='custom'",
                params![game,uuid::Uuid::new_v4().to_string(),value.title,value.description,value.requirement,value.category,value.secret]).map_err(text_error)?;
            tx.last_insert_rowid()
        };
        completion(&tx, game, &account)?;
        tx.commit().map_err(text_error)?;
        Ok(id)
    }
    pub fn remove_custom_achievement(&self, game: &str, id: i64) -> Result<()> {
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        tx.execute(
            "DELETE FROM achievements WHERE game_id=?1 AND id=?2 AND source='custom'",
            params![game, id],
        )
        .map_err(text_error)?;
        completion(&tx, game, &account)?;
        tx.commit().map_err(text_error)
    }
    pub fn move_custom_achievement(&self, game: &str, id: i64, direction: i32) -> Result<()> {
        if !matches!(direction, -1 | 1) {
            return Err("Некорректное изменение порядка.".into());
        }
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let position: i64 = tx
            .query_row(
                "SELECT position FROM achievements WHERE game_id=?1 AND id=?2 AND source='custom'",
                params![game, id],
                |r| r.get(0),
            )
            .map_err(text_error)?;
        let sql = if direction < 0 {
            "SELECT id,position FROM achievements WHERE game_id=?1 AND source='custom' AND position<?2 ORDER BY position DESC LIMIT 1"
        } else {
            "SELECT id,position FROM achievements WHERE game_id=?1 AND source='custom' AND position>?2 ORDER BY position LIMIT 1"
        };
        if let Some((other, slot)) = tx
            .query_row(sql, params![game, position], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()
            .map_err(text_error)?
        {
            tx.execute(
                "UPDATE achievements SET position=?2 WHERE id=?1",
                params![id, slot],
            )
            .map_err(text_error)?;
            tx.execute(
                "UPDATE achievements SET position=?2 WHERE id=?1",
                params![other, position],
            )
            .map_err(text_error)?;
        }
        tx.commit().map_err(text_error)
    }
    pub fn exclude_achievement(&self, game: &str, id: i64, excluded: bool) -> Result<()> {
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        if !marks(&tx, game, &account)?.iter().any(|item| item.id == id) {
            return Err("Достижение не найдено.".into());
        }
        tx.execute(
            "UPDATE achievements SET excluded=?2 WHERE id=?1",
            params![id, excluded],
        )
        .map_err(text_error)?;
        completion(&tx, game, &account)?;
        tx.commit().map_err(text_error)
    }
    pub fn set_custom_icon(&self, game: &str, id: i64, name: Option<String>) -> Result<()> {
        if self.connection.execute("UPDATE achievements SET local_icon=?3 WHERE game_id=?1 AND id=?2 AND source='custom'",params![game,id,name]).map_err(text_error)?==0 {
            return Err("Пользовательское достижение не найдено.".into());
        }
        Ok(())
    }
    pub fn achievement_icon(&self, id: i64, locked: bool) -> Result<Option<AchievementIconSource>> {
        self.connection
            .query_row(
                "SELECT external_app, local_icon, CASE WHEN ?2 THEN coalesce(locked_icon,icon)
             ELSE coalesce(icon,locked_icon) END FROM achievements WHERE id=?1",
                params![id, locked],
                |row| {
                    if let Some(name) = row.get(1)? {
                        return Ok(Some(AchievementIconSource::Local(name)));
                    }
                    let app = row.get(0)?;
                    let url: Option<String> = row.get(2)?;
                    Ok(url.map(|url| AchievementIconSource::Steam { app, url }))
                },
            )
            .map_err(text_error)
    }
    pub fn recalculate_after_account_change(&self) -> Result<()> {
        let account = self.steam_connection()?.account;
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let ids = {
            let mut query = tx
                .prepare("SELECT game_id FROM achievement_games WHERE mode='automatic'")
                .map_err(text_error)?;
            let rows = query
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(text_error)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(text_error)?
        };
        for id in ids {
            completion(&tx, &id, &account)?;
        }
        tx.commit().map_err(text_error)
    }
    pub fn target(&self, game: &str) -> Result<Option<Target>> {
        let b = binding(&self.connection, game)?;
        let Some(app) = b.app_id else {
            return Ok(None);
        };
        let account = self.steam_connection()?.account;
        let prefs = self.achievement_preferences()?;
        let (active,has_entries)=self.connection.query_row("SELECT
            EXISTS(SELECT 1 FROM sessions WHERE game_id=?1 AND status='active'),
            EXISTS(SELECT 1 FROM achievements WHERE game_id=?1 AND source='steam' AND external_app=?2 AND retired=0)",
            params![game,app],|r|Ok((r.get(0)?,r.get(1)?))).map_err(text_error)?;
        let sync = sync_info(
            &self.connection,
            game,
            app,
            if b.mode == Mode::Automatic {
                &account
            } else {
                ""
            },
        )?;
        Ok(Some(Target {
            game: game.into(),
            app,
            account,
            mode: b.mode,
            interval: b.auto_minutes.unwrap_or(prefs.session_minutes),
            sync,
            active,
            has_entries,
        }))
    }
    pub fn unknown_steam_progress(&self, target: &Target, entries: &[PlayerState]) -> Result<bool> {
        let mut query=self.connection.prepare("SELECT external_id FROM achievements WHERE game_id=?1 AND source='steam' AND external_app=?2").map_err(text_error)?;
        let known = query
            .query_map(params![target.game, target.app], |r| r.get::<_, String>(0))
            .map_err(text_error)?
            .collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(text_error)?;
        Ok(entries
            .iter()
            .any(|entry| entry.earned && !known.contains(&entry.external_id)))
    }
    pub fn scheduled(&self) -> Result<Vec<String>> {
        let mut query=self.connection.prepare("SELECT b.game_id FROM achievement_games b JOIN sessions s ON s.game_id=b.game_id
           WHERE b.mode='automatic' AND b.steam_app IS NOT NULL AND (s.status='active' OR unixepoch(s.ended_at)>=unixepoch()-3600)
           GROUP BY b.game_id ORDER BY max(s.status='active') DESC,max(s.id) DESC LIMIT 6").map_err(text_error)?;
        let rows = query.query_map([], |r| r.get(0)).map_err(text_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text_error)
    }
    pub fn recently_ended(&self, game: &str) -> Result<Option<i64>> {
        self.connection.query_row("SELECT max(unixepoch(ended_at)) FROM sessions WHERE game_id=?1 AND status='completed'",[game],|r|r.get(0)).map_err(text_error)
    }

    pub fn apply_import(&self, target: &Target, payload: Import) -> Result<Vec<Award>> {
        let config = self.steam_connection()?;
        let Some(current) = self.target(&target.game)? else {
            return Ok(vec![]);
        };
        if !config.enabled
            || !self.achievement_preferences()?.enabled
            || current.app != target.app
            || current.account != target.account
            || current.mode != target.mode
        {
            return Ok(vec![]);
        }
        let tx = self
            .connection
            .unchecked_transaction()
            .map_err(text_error)?;
        let game = target.game.as_str();
        let account = target.progress_account();
        let now = epoch();
        let before = summaries(&tx, Some(game), &config.account)?
            .remove(game)
            .unwrap_or_default()
            .complete();
        let refreshed_schema = payload.definitions.is_some();
        let refreshed_rarity = payload.rarity.is_some();
        let refreshed_progress = payload.progress.is_some();
        if let Some(definitions) = payload.definitions {
            tx.execute("UPDATE achievements SET retired=1 WHERE game_id=?1 AND source='steam' AND external_app=?2",params![game,target.app]).map_err(text_error)?;
            for (index, def) in definitions.into_iter().enumerate() {
                tx.execute("INSERT INTO achievements(game_id,source,external_app,external_id,title,description,secret,position,icon,locked_icon)
                  VALUES(?1,'steam',?2,?3,?4,?5,?6,?7,?8,?9)
                  ON CONFLICT(game_id,source,external_app,external_id) DO UPDATE SET title=excluded.title,description=excluded.description,secret=excluded.secret,
                  position=excluded.position,icon=excluded.icon,locked_icon=excluded.locked_icon,retired=0",
                  params![game,target.app,def.external_id,def.title,def.description,def.secret,index as i64,def.icon,def.locked_icon]).map_err(text_error)?;
            }
        }
        if let Some(rarity) = payload.rarity {
            for (stable, percent) in rarity {
                if percent.is_finite() && (0.0..=100.0).contains(&percent) {
                    tx.execute("UPDATE achievements SET rarity=?4 WHERE game_id=?1 AND source='steam' AND external_app=?2 AND external_id=?3",params![game,target.app,stable,percent]).map_err(text_error)?;
                }
            }
        }
        let mut new = HashSet::new();
        if let Some(progress) = payload.progress {
            for progress in progress {
                let id=tx.query_row("SELECT id FROM achievements WHERE game_id=?1 AND source='steam' AND external_app=?2 AND external_id=?3",
                    params![game,target.app,progress.external_id],|r|r.get::<_,i64>(0)).optional().map_err(text_error)?;
                let Some(id) = id else {
                    continue;
                };
                if progress.earned {
                    let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM achievement_progress WHERE achievement_id=?1 AND method='automatic' AND account=?2)",params![id,account],|r|r.get(0)).map_err(text_error)?;
                    write_progress(&tx, id, "automatic", account, progress.earned_at)?;
                    if !exists {
                        record_unlock(&tx, id, "automatic", account, progress.earned_at)?;
                        new.insert(id);
                    } else if progress.earned_at.is_some() {
                        correct_unlock_date(&tx, id, "automatic", account, progress.earned_at)?;
                    }
                } else {
                    tx.execute("DELETE FROM achievement_progress WHERE achievement_id=?1 AND method='automatic' AND account=?2",params![id,account]).map_err(text_error)?;
                }
            }
        }
        tx.execute("INSERT INTO achievement_sync(game_id,app,account,schema_at,rarity_at,progress_at,attempt_at,error)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(game_id,app,account) DO UPDATE SET schema_at=coalesce(excluded.schema_at,achievement_sync.schema_at),
          rarity_at=coalesce(excluded.rarity_at,achievement_sync.rarity_at),progress_at=coalesce(excluded.progress_at,achievement_sync.progress_at),
          attempt_at=excluded.attempt_at,error=excluded.error",params![game,target.app,account,refreshed_schema.then_some(now),refreshed_rarity.then_some(now),refreshed_progress.then_some(now),now,payload.error]).map_err(text_error)?;
        tx.execute("INSERT INTO achievement_sync_history(game_id,app,account,attempted_at,error) VALUES(?1,?2,?3,?4,?5)",params![game,target.app,account,now,payload.error]).map_err(text_error)?;
        tx.execute("DELETE FROM achievement_sync_history WHERE game_id=?1 AND id < (SELECT id FROM achievement_sync_history WHERE game_id=?1 ORDER BY id DESC LIMIT 1 OFFSET 89)",[game]).map_err(text_error)?;
        let after = completion(&tx, game, &config.account)?;
        let mut awards = vec![];
        if target.sync.progress_at.is_some() && !new.is_empty() {
            for item in marks(&tx, game, &config.account)?
                .into_iter()
                .filter(|item| new.contains(&item.id))
            {
                awards.push(award(&tx, game, &item, false)?);
            }
            if !before && after.complete() {
                if let Some(last) = awards.last_mut() {
                    last.completed = true;
                }
            }
        }
        tx.commit().map_err(text_error)?;
        Ok(awards)
    }
}

fn write_progress(
    db: &Connection,
    id: i64,
    method: &str,
    account: &str,
    date: Option<i64>,
) -> Result<()> {
    db.execute("INSERT INTO achievement_progress(achievement_id,method,account,earned_at) VALUES(?1,?2,?3,?4)
        ON CONFLICT(achievement_id,method,account) DO UPDATE SET earned_at=CASE WHEN excluded.method='automatic'
        THEN coalesce(excluded.earned_at,achievement_progress.earned_at) ELSE excluded.earned_at END",params![id,method,account,date]).map_err(text_error)?;
    Ok(())
}
fn record_unlock(
    db: &Connection,
    id: i64,
    method: &str,
    account: &str,
    date: Option<i64>,
) -> Result<()> {
    db.execute("INSERT INTO achievement_unlock_history(achievement_id,method,account,earned_at,discovered_at) VALUES(?1,?2,?3,?4,?5)",
        params![id,method,account,date,epoch()]).map_err(text_error)?;
    Ok(())
}
fn correct_unlock_date(
    db: &Connection,
    id: i64,
    method: &str,
    account: &str,
    date: Option<i64>,
) -> Result<()> {
    db.execute(
        "UPDATE achievement_unlock_history SET earned_at=?4 WHERE id=(SELECT max(id)
        FROM achievement_unlock_history WHERE achievement_id=?1 AND method=?2 AND account=?3)
        AND earned_at IS NOT ?4",
        params![id, method, account, date],
    )
    .map_err(text_error)?;
    Ok(())
}
fn award(db: &Connection, game: &str, item: &Achievement, completed: bool) -> Result<Award> {
    let game_title = db
        .query_row("SELECT title FROM games WHERE id=?1", [game], |r| r.get(0))
        .map_err(text_error)?;
    Ok(Award {
        game_id: game.into(),
        game_title,
        id: item.id,
        title: item.title.clone(),
        description: item.description.clone(),
        rarity: item.rarity,
        completed,
    })
}
fn completion(db: &Connection, game: &str, account: &str) -> Result<Summary> {
    let summary = summaries(db, Some(game), account)?
        .remove(game)
        .unwrap_or_default();
    let b = binding(db, game)?;
    let app = b.app_id.unwrap_or(0);
    let scoped_account = if b.mode == Mode::Automatic {
        account
    } else {
        ""
    };
    let time = epoch();
    for (kind, done) in [
        ("official", summary.official()),
        ("customized", summary.customized && summary.complete()),
    ] {
        db.execute("UPDATE achievement_completion SET ended_at=?2 WHERE game_id=?1 AND kind=?3 AND ended_at IS NULL
            AND (?4=0 OR app<>?5 OR mode<>?6 OR account<>?7)",params![game,time,kind,done,app,b.mode.db(),scoped_account]).map_err(text_error)?;
        if !done {
            continue;
        }
        let condition = if kind == "official" {
            "source='steam'"
        } else {
            "excluded=0"
        };
        let date:Option<i64>=db.query_row(&format!("{ROWS} SELECT CASE WHEN count(*)=count(earned_at) THEN max(earned_at) END FROM marks WHERE {condition}"),
            params![account,game],|r|r.get(0)).map_err(text_error)?;
        db.execute("INSERT INTO achievement_completion(game_id,kind,app,mode,account,earned_at,detected_at) VALUES(?1,?2,?3,?4,?5,?6,?7)
          ON CONFLICT(game_id,kind) WHERE ended_at IS NULL DO UPDATE SET earned_at=excluded.earned_at
          WHERE achievement_completion.earned_at IS NOT excluded.earned_at",
            params![game,kind,app,b.mode.db(),scoped_account,date,time]).map_err(text_error)?;
    }
    Ok(summary)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Statistics {
    pub totals: Vec<MethodStats>,
    pub rarest: Vec<Rarest>,
    pub recent: Vec<Recent>,
    pub rarity_counts: [u32; 5],
    pub chart: Vec<Bucket>,
    pub history: Vec<Finished>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodStats {
    pub method: String,
    pub earned: u32,
    pub unknown_date: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rarest {
    pub game: String,
    pub title: String,
    pub rarity: f64,
    pub date: Option<i64>,
}
#[derive(Serialize)]
pub struct Recent {
    pub game: String,
    pub title: String,
    pub rarity: Option<f64>,
    pub date: i64,
}
#[derive(Serialize)]
pub struct Bucket {
    pub label: String,
    pub count: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    pub game: String,
    pub kind: String,
    pub mode: String,
    pub date: Option<i64>,
    pub detected_at: i64,
    pub active: bool,
}

impl Database {
    pub fn achievement_stats(&self, method: &str, period: &str) -> Result<Statistics> {
        let account = self.steam_connection()?.account;
        if !matches!(method, "all" | "automatic" | "manual" | "custom") {
            return Err("Неизвестный источник.".into());
        }
        let (bucket, days) = match period {
            "day" => ("%Y-%m-%d", 30),
            "week" => ("%Y-%W", 168),
            "month" => ("%Y-%m", 730),
            _ => return Err("Неизвестный период.".into()),
        };
        let mut totals = self
            .connection
            .prepare(
                "SELECT method,count(*),sum(earned_at IS NULL) FROM achievement_progress
            WHERE (method<>'automatic' OR account=?1) AND (?2='all' OR method=?2) GROUP BY method",
            )
            .map_err(text_error)?;
        let totals = totals
            .query_map(params![account, method], |r| {
                Ok(MethodStats {
                    method: r.get(0)?,
                    earned: r.get(1)?,
                    unknown_date: r.get(2)?,
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let mut rarest=self.connection.prepare("SELECT g.title,a.title,a.rarity,p.earned_at FROM achievement_progress p JOIN achievements a ON a.id=p.achievement_id
            JOIN games g ON g.id=a.game_id WHERE a.rarity IS NOT NULL AND (p.method<>'automatic' OR p.account=?1) AND (?2='all' OR p.method=?2)
            ORDER BY a.rarity,p.earned_at DESC LIMIT 8").map_err(text_error)?;
        let rarest = rarest
            .query_map(params![account, method], |r| {
                Ok(Rarest {
                    game: r.get(0)?,
                    title: r.get(1)?,
                    rarity: r.get(2)?,
                    date: r.get(3)?,
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let mut recent=self.connection.prepare("SELECT g.title,a.title,a.rarity,max(p.earned_at) FROM achievement_progress p JOIN achievements a ON a.id=p.achievement_id
            JOIN games g ON g.id=a.game_id WHERE p.earned_at IS NOT NULL AND (p.method<>'automatic' OR p.account=?1) AND (?2='all' OR p.method=?2)
            GROUP BY a.id ORDER BY max(p.earned_at) DESC,a.id DESC LIMIT 8").map_err(text_error)?;
        let recent = recent
            .query_map(params![account, method], |r| {
                Ok(Recent {
                    game: r.get(0)?,
                    title: r.get(1)?,
                    rarity: r.get(2)?,
                    date: r.get(3)?,
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let rarity_counts=self.connection.query_row("SELECT coalesce(sum(rarity>=50),0),coalesce(sum(rarity>=10 AND rarity<50),0),
            coalesce(sum(rarity>=5 AND rarity<10),0),coalesce(sum(rarity>=1 AND rarity<5),0),coalesce(sum(rarity<1),0)
            FROM achievements a WHERE rarity IS NOT NULL AND EXISTS(SELECT 1 FROM achievement_progress p WHERE p.achievement_id=a.id AND
            (p.method<>'automatic' OR p.account=?1) AND (?2='all' OR p.method=?2))",params![account,method],|r|Ok([r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?])).map_err(text_error)?;
        let mut chart=self.connection.prepare("SELECT strftime(?3,earned_at,'unixepoch','localtime'),count(*) FROM achievement_unlock_history
            WHERE (method<>'automatic' OR account=?1) AND (?2='all' OR method=?2) AND earned_at>=unixepoch()-?4*86400 GROUP BY 1 ORDER BY 1").map_err(text_error)?;
        let chart = chart
            .query_map(params![account, method, bucket, days], |r| {
                Ok(Bucket {
                    label: r.get(0)?,
                    count: r.get(1)?,
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        let mut history=self.connection.prepare("SELECT g.title,c.kind,c.mode,c.earned_at,c.detected_at,c.ended_at IS NULL FROM achievement_completion c JOIN games g ON g.id=c.game_id
            WHERE (c.mode<>'automatic' OR c.account=?1) AND (?2='all' OR c.mode=?2 OR (?2='custom' AND c.kind='customized')) ORDER BY c.id DESC LIMIT 100").map_err(text_error)?;
        let history = history
            .query_map(params![account, method], |r| {
                Ok(Finished {
                    game: r.get(0)?,
                    kind: r.get(1)?,
                    mode: r.get(2)?,
                    date: r.get(3)?,
                    detected_at: r.get(4)?,
                    active: r.get(5)?,
                })
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text_error)?;
        Ok(Statistics {
            totals,
            rarest,
            recent,
            rarity_counts,
            chart,
            history,
        })
    }
}
