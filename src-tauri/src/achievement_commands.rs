use crate::{
    achievement_steam::{self, AccountStatus, AchievementProvider, LocalAccount, Steam},
    achievements::{
        self, AchievementIconSource, Award, Binding, ConnectionConfig, Custom, Detail, Import,
        Mode, Preferences, Statistics, Summary,
    },
    artwork::{Picture, Slot},
    credentials,
    db::Result,
    library::text_error,
    with_database, AppState,
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

#[derive(Clone)]
pub struct Runtime {
    steam: Steam,
    pending: Arc<Mutex<HashSet<String>>>,
    network: Arc<Semaphore>,
    icons: Arc<AsyncMutex<()>>,
    connection: Arc<AsyncMutex<()>>,
}
impl Runtime {
    pub fn new() -> Result<Self> {
        Ok(Self {
            steam: Steam::new()?,
            pending: Default::default(),
            network: Arc::new(Semaphore::new(2)),
            icons: Default::default(),
            connection: Default::default(),
        })
    }
}
struct Pending(Arc<Mutex<HashSet<String>>>, String);
impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.0.lock() {
            pending.remove(&self.1);
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    game: Option<String>,
    awards: Vec<Award>,
}

pub(crate) fn emit(app: &AppHandle, game: Option<String>, awards: Vec<Award>) {
    let _ = app.emit("achievements-changed", Update { game, awards });
}
fn rarity(percent: Option<f64>) -> u32 {
    match percent {
        Some(p) if p < 1.0 => 4,
        Some(p) if p < 5.0 => 3,
        Some(p) if p < 10.0 => 2,
        Some(p) if p < 50.0 => 1,
        _ => 0,
    }
}
async fn notify(state: AppState, app: &AppHandle, game: String, mut awards: Vec<Award>) {
    let game_key = game.clone();
    let _ = with_database(state.clone(), move |db| {
        crate::game_launch::capture_awards(db, &game_key, None)
    })
    .await;
    if !awards.is_empty() {
        let game_key = game.clone();
        let award_ids: Vec<_> = awards.iter().map(|award| award.id).collect();
        let allowed = with_database(state, move |db| {
            let prefs = db.achievement_preferences()?;
            let playing = prefs.mute_when_playing
                && db
                    .connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM sessions WHERE status='active')",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(text_error)?;
            let mut recap_ids = HashSet::new();
            for id in award_ids {
                if crate::game_launch::pending_award(db, &game_key, id)? {
                    recap_ids.insert(id);
                }
            }
            Ok((prefs, playing, recap_ids))
        })
        .await;
        if let Ok((prefs, false, recap_ids)) = allowed {
            awards.retain(|award| {
                prefs.enabled
                    && prefs.notifications
                    && !recap_ids.contains(&award.id)
                    && (award.completed || rarity(award.rarity) >= prefs.minimum_rarity)
            });
            if prefs.system_when_hidden
                && app.get_webview_window("main").is_none_or(|window| {
                    window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true)
                })
            {
                if let Some(first) = awards.first() {
                    let body = if awards.len() == 1 {
                        first.title.clone()
                    } else {
                        format!("{} и ещё {}", first.title, awards.len() - 1)
                    };
                    let _ = app
                        .notification()
                        .builder()
                        .title(format!("Lumora · {}", first.game_title))
                        .body(body)
                        .show();
                    awards.clear();
                }
            }
        } else {
            awards.clear();
        }
    }
    emit(app, Some(game), awards);
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    preferences: Preferences,
    summaries: BTreeMap<String, Summary>,
}

#[tauri::command]
pub async fn achievement_overview(state: State<'_, AppState>) -> Result<Overview> {
    with_database(state.inner().clone(), |db| {
        Ok(Overview {
            preferences: db.achievement_preferences()?,
            summaries: db.achievement_summaries()?,
        })
    })
    .await
}
#[tauri::command]
pub async fn achievement_detail(state: State<'_, AppState>, game: String) -> Result<Detail> {
    with_database(state.inner().clone(), move |db| {
        db.achievement_detail(&game)
    })
    .await
}
#[tauri::command]
pub async fn achievement_preview(
    state: State<'_, AppState>,
    game: String,
) -> Result<Vec<achievements::Preview>> {
    with_database(state.inner().clone(), move |db| {
        db.achievement_preview(&game)
    })
    .await
}
#[tauri::command]
pub async fn achievement_stats(
    state: State<'_, AppState>,
    method: String,
    period: String,
) -> Result<Statistics> {
    with_database(state.inner().clone(), move |db| {
        db.achievement_stats(&method, &period)
    })
    .await
}
#[tauri::command]
pub async fn achievement_preferences(
    state: State<'_, AppState>,
    app: AppHandle,
    value: Preferences,
) -> Result<()> {
    value.validate()?;
    with_database(state.inner().clone(), move |db| {
        db.write_json("achievements", &value)
    })
    .await?;
    emit(&app, None, vec![]);
    Ok(())
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    config: ConnectionConfig,
    has_key: bool,
    local_accounts: Vec<LocalAccount>,
}
#[tauri::command]
pub fn open_steam_api_key_page() -> Result<()> {
    crate::process::open_browser("https://steamcommunity.com/dev/apikey")
}

#[tauri::command]
pub async fn achievement_connection(state: State<'_, AppState>) -> Result<Connection> {
    with_database(state.inner().clone(), |db| {
        Ok(Connection {
            config: db.steam_connection()?,
            has_key: credentials::read_steam()?.is_some(),
            local_accounts: achievement_steam::local_accounts(),
        })
    })
    .await
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ConnectionChange {
    Check {
        account: String,
        key: Option<String>,
    },
    Connect {
        account: String,
        key: Option<String>,
    },
    Disconnect,
}
#[tauri::command]
pub async fn achievement_connect(
    state: State<'_, AppState>,
    app: AppHandle,
    change: ConnectionChange,
) -> Result<Option<AccountStatus>> {
    let state = state.inner().clone();
    let _lock = state.achievements.connection.lock().await;
    let (account, supplied, save) = match change {
        ConnectionChange::Check { account, key } => (account, key, false),
        ConnectionChange::Connect { account, key } => (account, key, true),
        ConnectionChange::Disconnect => {
            with_database(state.clone(), |db| {
                let previous = db.steam_connection()?;
                db.write_json(
                    "steam_achievements",
                    &ConnectionConfig {
                        enabled: false,
                        ..previous.clone()
                    },
                )?;
                if let Err(problem) = credentials::update_steam(None) {
                    db.write_json("steam_achievements", &previous)?;
                    return Err(problem);
                }
                Ok(())
            })
            .await?;
            emit(&app, None, vec![]);
            return Ok(None);
        }
    };
    let account = account.trim().to_string();
    if !achievements::valid_account(&account) {
        return Err("Укажите SteamID64 личного аккаунта из 17 цифр.".into());
    }
    let supplied = supplied
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let previous = credentials::read_steam()?;
    let secret = supplied
        .as_ref()
        .or(previous.as_ref())
        .ok_or("Укажите ключ Steam Web API.")?;
    if !credentials::valid_key(secret) {
        return Err("Ключ Steam Web API должен содержать 32 шестнадцатеричных символа.".into());
    }
    let status = state.achievements.steam.account(secret, &account).await?;
    if save {
        with_database(state.clone(), move |db| {
            let config = db.steam_connection()?;
            if let Some(key) = &supplied {
                credentials::update_steam(Some(key))?;
            }
            let written = db
                .write_json(
                    "steam_achievements",
                    &ConnectionConfig {
                        account,
                        enabled: true,
                    },
                )
                .and_then(|_| db.recalculate_after_account_change());
            if written.is_err() {
                db.write_json("steam_achievements", &config)?;
                if supplied.is_some() {
                    credentials::update_steam(previous.as_deref())?;
                }
            }
            written
        })
        .await?;
        emit(&app, None, vec![]);
    }
    Ok(Some(status))
}
#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Configure {
        value: Binding,
    },
    Mark {
        id: i64,
        earned: bool,
        date: Option<i64>,
        unknown: bool,
    },
    Custom {
        id: Option<i64>,
        value: Custom,
    },
    Exclude {
        id: i64,
        excluded: bool,
    },
    Remove {
        id: i64,
    },
    Move {
        id: i64,
        direction: i32,
    },
    RemoveIcon {
        id: i64,
    },
}
#[derive(Serialize)]
pub struct Changed {
    id: Option<i64>,
    detail: Detail,
}

#[tauri::command]
pub async fn achievement_change(
    state: State<'_, AppState>,
    app: AppHandle,
    game: String,
    change: Change,
) -> Result<Changed> {
    let state = state.inner().clone();
    let key = game.clone();
    let (result, award) = with_database(state.clone(), move |db| {
        let mut award = None;
        let id = match change {
            Change::Configure { value } => {
                db.configure_achievements(&key, value)?;
                None
            }
            Change::Mark {
                id,
                earned,
                date,
                unknown,
            } => {
                award = db.mark_achievement(&key, id, earned, date, unknown)?;
                None
            }
            Change::Custom { id, value } => Some(db.custom_achievement(&key, id, value)?),
            Change::Exclude { id, excluded } => {
                db.exclude_achievement(&key, id, excluded)?;
                None
            }
            Change::Remove { id } => {
                db.remove_custom_achievement(&key, id)?;
                None
            }
            Change::Move { id, direction } => {
                db.move_custom_achievement(&key, id, direction)?;
                None
            }
            Change::RemoveIcon { id } => {
                db.set_custom_icon(&key, id, None)?;
                None
            }
        };
        Ok((
            Changed {
                id,
                detail: db.achievement_detail(&key)?,
            },
            award,
        ))
    })
    .await?;
    notify(state, &app, game, award.into_iter().collect()).await;
    Ok(result)
}

pub fn steam_uri(value: &str) -> Option<u32> {
    let url = reqwest::Url::parse(value).ok()?;
    if url.scheme() != "steam"
        || !matches!(url.host_str(), Some("run" | "rungameid"))
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.path()
        .trim_matches('/')
        .parse::<u32>()
        .ok()
        .filter(|app| *app != 0)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidates {
    app_ids: Vec<u32>,
    source: &'static str,
}

async fn identify(state: &AppState, game: String) -> Result<Candidates> {
    let key = game.clone();
    let (launch, matched) = with_database(state.clone(), move |db| {
        let launch: Option<String> = db
            .connection
            .query_row("SELECT launch_target FROM games WHERE id=?1", [&key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(text_error)?
            .flatten();
        Ok((
            launch.and_then(|link| steam_uri(&link)),
            db.art_match(&key)?,
        ))
    })
    .await?;
    if let Some(app) = launch {
        return Ok(Candidates {
            app_ids: vec![app],
            source: "launch",
        });
    }
    if let (Some(matched), Some(key)) = (matched, credentials::read()?) {
        let app_ids = state.catalog.steam_app_ids(&key, matched).await?;
        return Ok(Candidates {
            app_ids,
            source: "steamGridDb",
        });
    }
    Ok(Candidates {
        app_ids: vec![],
        source: "none",
    })
}
#[tauri::command]
pub async fn achievement_candidates(
    state: State<'_, AppState>,
    game: String,
) -> Result<Candidates> {
    identify(state.inner(), game).await
}
pub async fn infer(state: AppState, app: AppHandle, game: String) -> Result<()> {
    let key = game.clone();
    let already_configured = with_database(state.clone(), move |db| {
        db.connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM achievement_games WHERE game_id=?1)",
                [&key],
                |r| r.get(0),
            )
            .map_err(text_error)
    })
    .await?;
    if already_configured {
        return Ok(());
    }
    let candidates = identify(&state, game.clone()).await?;
    if let [app_id] = candidates.app_ids.as_slice() {
        let app_id = *app_id;
        let mode = if candidates.source == "launch" {
            Mode::Automatic
        } else {
            Mode::Manual
        };
        let key = game.clone();
        let changed = with_database(state, move |db| {
            db.connection.execute("INSERT OR IGNORE INTO achievement_games(game_id,steam_app,mode) SELECT id,?2,?3 FROM games WHERE id=?1",
                rusqlite::params![key,app_id,mode.db()]).map_err(text_error)
        }).await?;
        if changed != 0 {
            emit(&app, Some(game), vec![]);
        }
    }
    Ok(())
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    Manual,
    Selected,
    Started,
    Scheduled,
    Finished,
}

pub(crate) async fn synchronize(
    state: AppState,
    app: AppHandle,
    game: String,
    trigger: Trigger,
) -> Result<()> {
    {
        let mut pending = state.achievements.pending.lock().map_err(text_error)?;
        if !pending.insert(game.clone()) {
            return Ok(());
        }
    }
    let _pending = Pending(state.achievements.pending.clone(), game.clone());
    let _network = state
        .achievements
        .network
        .acquire()
        .await
        .map_err(text_error)?;
    let key = game.clone();
    let input = with_database(state.clone(), move |db| {
        let prefs = db.achievement_preferences()?;
        let cfg = db.steam_connection()?;
        if !prefs.enabled || !cfg.enabled || (trigger != Trigger::Manual && !prefs.automatic) {
            return Ok(None);
        }
        let Some(target) = db.target(&key)? else {
            return Ok(None);
        };
        Ok(Some((target, prefs, db.recently_ended(&key)?)))
    })
    .await?;
    let Some((target, prefs, ended)) = input else {
        return if trigger == Trigger::Manual {
            Err("Подключите Steam и укажите AppID этой игры.".into())
        } else {
            Ok(())
        };
    };
    if matches!(trigger, Trigger::Scheduled | Trigger::Finished) && target.mode != Mode::Automatic {
        return Ok(());
    }
    let now = achievements::epoch();
    let elapsed = |time: Option<i64>, seconds: i64| {
        time.is_none_or(|time| now.saturating_sub(time) >= seconds)
    };
    if trigger != Trigger::Manual
        && target.sync.error.is_some()
        && (!prefs.retry_offline || !elapsed(target.sync.attempt_at, 120))
    {
        return Ok(());
    }
    let refresh_schema = trigger == Trigger::Manual
        || elapsed(target.sync.schema_at, i64::from(prefs.cache_hours) * 3600);
    if !refresh_schema && !target.has_entries {
        return Ok(());
    }
    let refresh_rarity = elapsed(target.sync.rarity_at, i64::from(prefs.rarity_days) * 86400);
    let after_exit = ended.is_some_and(|ended| {
        now.saturating_sub(ended) <= 3600 && target.sync.progress_at.is_none_or(|last| ended > last)
    });
    if trigger == Trigger::Scheduled && !target.active && !after_exit {
        return Ok(());
    }
    let refresh_progress = target.mode == Mode::Automatic
        && (trigger == Trigger::Manual
            || (trigger == Trigger::Started && elapsed(target.sync.progress_at, 60))
            || (trigger == Trigger::Finished && !target.active)
            || after_exit
            || elapsed(
                target.sync.progress_at,
                if target.active {
                    i64::from(target.interval) * 60
                } else {
                    i64::from(prefs.cache_hours) * 3600
                },
            ));
    if !(refresh_schema || refresh_rarity || refresh_progress) {
        return Ok(());
    }
    let key = credentials::read_steam()?
        .ok_or("Ключ Steam Web API не найден. Подключите Steam в настройках.")?;
    let mut payload = Import {
        definitions: None,
        rarity: None,
        progress: None,
        error: None,
    };
    let provider = &state.achievements.steam;
    if refresh_schema {
        match provider.definitions(&key, target.app).await {
            Ok(entries) => payload.definitions = Some(entries),
            Err(error) => payload.error = Some(error),
        }
    }
    let schema_available = payload
        .definitions
        .as_ref()
        .map_or(target.has_entries, |entries| !entries.is_empty());
    let mut new_schema = false;
    if refresh_progress && schema_available {
        match provider.progress(&key, target.app, &target.account).await {
            Ok(progress) => {
                if !refresh_schema {
                    let request_target = target.clone();
                    let check = progress.clone();
                    new_schema = with_database(state.clone(), move |db| {
                        db.unknown_steam_progress(&request_target, &check)
                    })
                    .await?;
                    if new_schema {
                        match provider.definitions(&key, target.app).await {
                            Ok(definitions) => payload.definitions = Some(definitions),
                            Err(error) => {
                                payload.error.get_or_insert(error);
                            }
                        }
                    }
                }
                payload.progress = Some(progress);
            }
            Err(error) => {
                payload.error.get_or_insert(error);
            }
        }
    }
    if (refresh_rarity || new_schema) && schema_available {
        match provider.rarity(target.app).await {
            Ok(rarity) => payload.rarity = Some(rarity),
            Err(error) => {
                payload.error.get_or_insert(error);
            }
        }
    }
    let awards = with_database(state.clone(), move |db| db.apply_import(&target, payload)).await?;
    notify(state.clone(), &app, game, awards).await;
    Ok(())
}
pub fn queue(state: AppState, app: AppHandle, game: String, trigger: Trigger) {
    tauri::async_runtime::spawn(async move {
        if trigger == Trigger::Finished {
            let _ = synchronize(state.clone(), app.clone(), game.clone(), trigger).await;
            // Steam can publish unlocks after its first response following exit.
            tokio::time::sleep(Duration::from_secs(90)).await;
        } else if trigger != Trigger::Scheduled {
            let _ = infer(state.clone(), app.clone(), game.clone()).await;
        }
        let _ = synchronize(state, app, game, trigger).await;
    });
}
pub async fn background(state: AppState, app: AppHandle) {
    loop {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let ids = with_database(state.clone(), |db| {
            let prefs = db.achievement_preferences()?;
            if prefs.enabled && prefs.automatic && db.steam_connection()?.enabled {
                db.scheduled()
            } else {
                Ok(vec![])
            }
        })
        .await
        .unwrap_or_default();
        for id in ids {
            let _ = synchronize(state.clone(), app.clone(), id, Trigger::Scheduled).await;
        }
    }
}
#[tauri::command]
pub async fn achievement_refresh(
    state: State<'_, AppState>,
    app: AppHandle,
    game: String,
) -> Result<()> {
    synchronize(state.inner().clone(), app, game, Trigger::Manual).await
}
#[tauri::command]
pub async fn achievement_infer(
    state: State<'_, AppState>,
    app: AppHandle,
    game: String,
) -> Result<()> {
    infer(state.inner().clone(), app.clone(), game.clone()).await?;
    synchronize(state.inner().clone(), app, game, Trigger::Selected).await
}

#[tauri::command]
pub async fn achievement_icon(
    state: State<'_, AppState>,
    id: i64,
    locked: bool,
) -> Result<Option<PathBuf>> {
    let state = state.inner().clone();
    let source = with_database(state.clone(), move |db| db.achievement_icon(id, locked)).await?;
    let root = state.directory.join("achievement-assets");
    let safe_name = |file: &str| {
        file.len() == 74
            && file.ends_with("-full.webp")
            && file.as_bytes()[..64].iter().all(|b| b.is_ascii_hexdigit())
    };
    let (app, remote) = match source {
        Some(AchievementIconSource::Steam { app, url }) => (app, url),
        Some(AchievementIconSource::Local(file)) if safe_name(&file) => {
            let path = root.join(file);
            return Ok(path.is_file().then_some(path));
        }
        _ => return Ok(None),
    };
    let link = achievement_steam::icon_url(app, &remote).ok_or("Иконка Steam недоступна.")?;
    let hash = Sha256::digest(link.as_str().as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let pointer = root.join(format!("remote-{hash}.txt"));
    if let Some(name) = std::fs::read_to_string(&pointer)
        .ok()
        .filter(|name| safe_name(name))
    {
        let path = root.join(name);
        if path.is_file() {
            return Ok(Some(path));
        }
    }
    let _permit = state.achievements.icons.lock().await;
    if let Some(name) = std::fs::read_to_string(&pointer)
        .ok()
        .filter(|name| safe_name(name))
    {
        let path = root.join(name);
        if path.is_file() {
            return Ok(Some(path));
        }
    }
    let bytes = state.achievements.steam.icon(app, &remote).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let picture = Picture::prepare(bytes, Slot::Icon)?;
        picture.store(&root)?;
        std::fs::write(pointer, &picture.file).map_err(text_error)?;
        Ok(Some(root.join(picture.file)))
    })
    .await
    .map_err(text_error)?
}
#[tauri::command]
pub async fn achievement_pick_icon(
    state: State<'_, AppState>,
    app: AppHandle,
    game: String,
    id: i64,
) -> Result<()> {
    let state = state.inner().clone();
    let root = state.directory.join("achievement-assets");
    let picker = app.clone();
    let name = tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = picker
            .dialog()
            .file()
            .add_filter("Изображения", &["png", "jpg", "jpeg", "webp", "gif", "ico"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let picture = Picture::read(&path.into_path().map_err(text_error)?, Slot::Icon)?;
        picture.store(&root)?;
        Ok::<_, String>(Some(picture.file))
    })
    .await
    .map_err(text_error)??;
    if let Some(name) = name {
        let key = game.clone();
        with_database(state, move |db| db.set_custom_icon(&key, id, Some(name))).await?;
        emit(&app, Some(game), vec![]);
    }
    Ok(())
}
