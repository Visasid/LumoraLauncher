use crate::{
    achievement_commands::{self, Trigger},
    achievements::{Mode, Preview},
    db::{Database, Result, StartupMode},
    library::{text_error, MIN_SESSION_SECONDS},
    with_database, AppState,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Preferences {
    pub mode: StartupMode,
    pub animate_return: bool,
    pub zoom: bool,
    pub dim: bool,
    pub vignette: bool,
    pub indicator: bool,
    pub launch_sound: bool,
    pub return_sound: bool,
    pub launch_volume: u8,
    pub return_volume: u8,
    pub show_recaps: bool,
    pub recap_seconds: u16,
    pub minimize: bool,
    pub auto_open: bool,
    pub timeout: u64,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            mode: StartupMode::Full,
            animate_return: true,
            zoom: true,
            dim: true,
            vignette: true,
            indicator: true,
            launch_sound: true,
            return_sound: true,
            launch_volume: 55,
            return_volume: 46,
            show_recaps: true,
            recap_seconds: 22,
            minimize: false,
            auto_open: false,
            timeout: 60,
        }
    }
}

impl Preferences {
    pub fn validate(&self) -> Result<()> {
        if self.launch_volume > 100
            || self.return_volume > 100
            || !(5..=120).contains(&self.recap_seconds)
            || !(5..=300).contains(&self.timeout)
        {
            return Err("Параметры запуска выходят за допустимый диапазон.".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "phase"
)]
pub enum Status {
    HandedOff,
    WaitingForProcess { session_id: i64 },
    Running { session_id: i64 },
    Returning { session_id: i64, counted: bool },
    Failed { message: String },
    Cancelled,
}

// Keep the launch protocol tied to the same rows that drive the process monitor.
fn status(db: &Database, id: i64, game: &str, failure: Option<String>) -> Result<Status> {
    let state = db
        .connection
        .query_row(
            "SELECT status,seen_at IS NOT NULL,duration_seconds FROM sessions WHERE id=?1 AND game_id=?2",
            params![id, game],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, i64>(2)?)),
        )
        .optional()
        .map_err(text_error)?;
    Ok(match state.as_ref().map(|(s, seen, seconds)| (s.as_str(), *seen, *seconds)) {
        Some(("active", false, _)) => Status::WaitingForProcess { session_id: id },
        Some(("active", true, _)) => Status::Running { session_id: id },
        Some((_, _, seconds)) => Status::Returning { session_id: id, counted: seconds >= MIN_SESSION_SECONDS },
        None => Status::Failed {
            message: failure.unwrap_or_else(|| "Lumora не обнаружила игровой процесс за отведённое время. Проверьте путь к EXE и клиент магазина.".into()),
        },
    })
}

#[tauri::command]
pub async fn begin_game_launch(
    state: State<'_, AppState>,
    app: AppHandle,
    id: String,
) -> Result<Status> {
    let monitor = state.monitor.clone();
    let game = id.clone();
    let receipt = with_database(state.inner().clone(), move |db| {
        let settings = db
            .read_json::<crate::db::Settings>("appearance")?
            .unwrap_or_default();
        let session = monitor.lock().map_err(text_error)?.start(
            db,
            &id,
            settings.game_launch.timeout,
            true,
        )?;
        session
            .map(|session| status(db, session, &id, None))
            .unwrap_or(Ok(Status::HandedOff))
    })
    .await?;
    if matches!(receipt, Status::Running { .. } | Status::HandedOff) {
        state.audio.handoff();
        achievement_commands::queue(state.inner().clone(), app, game, Trigger::Started);
    }
    Ok(receipt)
}

#[tauri::command]
pub async fn game_launch_status(
    state: State<'_, AppState>,
    game: String,
    session: i64,
) -> Result<Status> {
    let monitor = state.monitor.clone();
    with_database(state.inner().clone(), move |db| {
        status(
            db,
            session,
            &game,
            monitor.lock().map_err(text_error)?.failure(session, &game),
        )
    })
    .await
}

#[tauri::command]
pub async fn cancel_game_wait(
    state: State<'_, AppState>,
    app: AppHandle,
    game: String,
    session: i64,
) -> Result<Status> {
    let monitor = state.monitor.clone();
    let result = with_database(state.inner().clone(), move |db| {
        let mut monitor = monitor.lock().map_err(text_error)?;
        cancel_wait(db, &mut monitor, session, &game)
    })
    .await?;
    if matches!(result, Status::Cancelled) {
        state.audio.handoff();
        let _ = app.emit("library-changed", ());
    }
    Ok(result)
}

fn cancel_wait(
    db: &Database,
    monitor: &mut crate::process::Monitor,
    session: i64,
    game: &str,
) -> Result<Status> {
    let removed = db.connection.execute(
        "DELETE FROM sessions WHERE id=?1 AND game_id=?2 AND status='active' AND seen_at IS NULL",
        params![session, game],
    ).map_err(text_error)?;
    if removed == 0 {
        status(db, session, game, monitor.failure(session, game))
    } else {
        monitor.forget_wait(session);
        Ok(Status::Cancelled)
    }
}

pub struct Baseline {
    account: String,
    steam_app: Option<u32>,
    earned: u32,
    total: u32,
    known_unlock: i64,
}

impl Baseline {
    pub fn read(db: &Database, game: &str) -> Result<Self> {
        let detail = db.achievement_detail(game)?;
        let automatic = detail.binding.mode == Mode::Automatic;
        let known_unlock = db
            .connection
            .query_row(
                "SELECT coalesce(max(id),0) FROM achievement_unlock_history",
                [],
                |r| r.get(0),
            )
            .map_err(text_error)?;
        Ok(Self {
            account: if automatic {
                db.steam_connection()?.account
            } else {
                String::new()
            },
            steam_app: detail.binding.app_id,
            earned: detail.summary.earned,
            total: detail.summary.total,
            known_unlock,
        })
    }

    pub fn insert(&self, conn: &Connection, id: i64) -> Result<()> {
        conn.execute(
            "INSERT INTO session_recaps(session_id,account,steam_app,earned_before,total_before,known_unlock)
            VALUES(?1,?2,?3,?4,?5,?6)",
            params![id, self.account, self.steam_app, self.earned, self.total, self.known_unlock],
        ).map_err(text_error)?;
        Ok(())
    }
}

// The earned timestamp, Steam game/account, and pre-launch history are all required.
// A late response can enrich the recap without attributing old or undated unlocks.
const RECAP_AWARDS: &str = "
    FROM session_recaps r JOIN sessions s ON s.id=r.session_id
    JOIN achievements a ON a.game_id=s.game_id
    JOIN achievement_unlock_history h ON h.achievement_id=a.id
    WHERE h.id>r.known_unlock AND h.earned_at>=unixepoch(s.started_at)
    AND (s.ended_at IS NULL OR h.earned_at<=unixepoch(s.ended_at))
    AND (h.method='custom' OR (a.external_app=r.steam_app AND
        ((h.method='automatic' AND h.account=r.account AND r.account<>'')
         OR (h.method='manual' AND r.account=''))))";

pub fn capture_awards(db: &Database, game: &str, session: Option<i64>) -> Result<()> {
    db.connection.execute(&format!(
        "INSERT INTO session_recap_awards(session_id,achievement_id,title,has_icon,rarity,counted,earned_at)
        SELECT s.id,a.id,a.title,coalesce(a.local_icon,a.icon,a.locked_icon) IS NOT NULL,
        a.rarity,NOT a.excluded,min(h.earned_at)
        {RECAP_AWARDS} AND s.game_id=?1 AND s.ended_at IS NOT NULL AND (?2 IS NULL OR s.id=?2)
        AND s.duration_seconds>=?3
        GROUP BY s.id,a.id
        ON CONFLICT(session_id,achievement_id) DO UPDATE SET
        rarity=coalesce(excluded.rarity, session_recap_awards.rarity),
        has_icon=excluded.has_icon, earned_at=excluded.earned_at
        WHERE (excluded.rarity IS NOT NULL AND excluded.rarity IS NOT session_recap_awards.rarity)
           OR excluded.has_icon IS NOT session_recap_awards.has_icon
           OR excluded.earned_at IS NOT session_recap_awards.earned_at"
    ), params![game, session, MIN_SESSION_SECONDS]).map_err(text_error)?;
    Ok(())
}

pub fn pending_award(db: &Database, game: &str, achievement: i64) -> Result<bool> {
    let prefs = db
        .read_json::<crate::db::Settings>("appearance")?
        .unwrap_or_default();
    if !prefs.game_launch.show_recaps {
        return Ok(false);
    }
    db.connection
        .query_row(
            &format!(
        "SELECT EXISTS(SELECT 1 {RECAP_AWARDS} AND s.game_id=?1 AND a.id=?2 AND r.dismissed=0
         AND s.duration_seconds>=?3)"
    ),
            params![game, achievement, MIN_SESSION_SECONDS],
            |r| r.get(0),
        )
        .map_err(text_error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    id: i64,
    game_id: String,
    ended_at: String,
    seconds: i64,
    total_seconds: i64,
    awards: Vec<Preview>,
    earned_before: u32,
    earned_after: u32,
    total: u32,
    completed: bool,
    manual: bool,
    syncing: bool,
    sync_error: Option<String>,
}

fn recap(db: &Database, id: i64) -> Result<Recap> {
    let (game_id, ended_at, seconds, total_seconds, account, steam_app, baseline) = db
        .connection
        .query_row(
            "SELECT s.game_id,s.ended_at,s.duration_seconds,
        max(0,g.playtime_adjustment_seconds+(SELECT coalesce(sum(prior.duration_seconds),0) FROM sessions prior
        WHERE prior.game_id=s.game_id AND prior.id<=s.id AND prior.status<>'active' AND prior.duration_seconds>=?2)),
        r.account,r.steam_app,CASE WHEN r.session_id IS NULL THEN NULL ELSE r.earned_before END
        FROM sessions s JOIN games g ON g.id=s.game_id LEFT JOIN session_recaps r ON r.session_id=s.id
        WHERE s.id=?1 AND s.status<>'active' AND s.ended_at IS NOT NULL AND s.duration_seconds>=?2",
            [id, MIN_SESSION_SECONDS],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<u32>>(5)?,
                    r.get::<_, Option<u32>>(6)?,
                ))
            },
        )
        .optional()
        .map_err(text_error)?
        .ok_or("Итоги этой сессии недоступны.")?;
    let prefs = db.achievement_preferences()?;
    let detail = prefs
        .enabled
        .then(|| db.achievement_detail(&game_id))
        .transpose()?;
    let mut total = 0;
    let mut earned_before = 0;
    let mut earned_after = 0;
    let mut completed = false;
    let mut manual = false;
    let mut syncing = false;
    let mut sync_error = None;
    let mut awards = vec![];
    if let Some(detail) = detail {
        manual = detail.binding.mode == Mode::Manual
            || detail.entries.iter().any(|item| item.source == "custom");
        if let Some(baseline) = baseline {
            capture_awards(db, &game_id, Some(id))?;
            let mut query = db
                .connection
                .prepare(
                    "SELECT achievement_id,title,has_icon,rarity,counted FROM session_recap_awards
                WHERE session_id=?1 ORDER BY earned_at,achievement_id",
                )
                .map_err(text_error)?;
            let rows = query
                .query_map([id], |r| {
                    Ok((
                        Preview {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            has_icon: r.get(2)?,
                            rarity: r.get(3)?,
                        },
                        r.get::<_, bool>(4)?,
                    ))
                })
                .map_err(text_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(text_error)?;
            let end: i64 = db
                .connection
                .query_row("SELECT unixepoch(?1)", [&ended_at], |r| r.get(0))
                .map_err(text_error)?;
            let matching_account = steam_app == detail.binding.app_id
                && account.as_deref()
                    == Some(
                        if detail.binding.mode == Mode::Automatic {
                            db.steam_connection()?.account
                        } else {
                            String::new()
                        }
                        .as_str(),
                    );
            total = db
                .connection
                .query_row(
                    "SELECT total_before FROM session_recaps WHERE session_id=?1",
                    [id],
                    |r| r.get(0),
                )
                .map_err(text_error)?;
            if matching_account && total == 0 {
                total = detail.summary.total;
            }
            earned_before = baseline;
            earned_after = (earned_before
                + rows.iter().filter(|(_, counted)| *counted).count() as u32)
                .min(total.max(earned_before));
            completed = total > 0 && earned_before < total && earned_after == total;
            awards = rows.into_iter().map(|(award, _)| award).collect();
            if matching_account
                && steam_app.is_some()
                && detail.binding.mode == Mode::Automatic
                && prefs.automatic
                && db.steam_connection()?.enabled
                && detail.sync.progress_at.is_none_or(|last| last < end)
            {
                syncing = crate::achievements::epoch().saturating_sub(end) < 3600;
                sync_error = detail.sync.error;
            }
        }
    }
    Ok(Recap {
        id,
        game_id,
        ended_at,
        seconds,
        total_seconds,
        awards,
        earned_before,
        earned_after,
        total,
        completed,
        manual,
        syncing,
        sync_error,
    })
}

#[tauri::command]
pub async fn session_recap(state: State<'_, AppState>, session: i64) -> Result<Recap> {
    with_database(state.inner().clone(), move |db| recap(db, session)).await
}

#[tauri::command]
pub async fn pending_recaps(state: State<'_, AppState>) -> Result<Vec<i64>> {
    with_database(state.inner().clone(), |db| {
        let mut query = db.connection.prepare(
            "SELECT s.id FROM session_recaps r JOIN sessions s ON s.id=r.session_id
            WHERE r.dismissed=0 AND s.status IN ('completed','interrupted') AND s.ended_at IS NOT NULL
            AND s.duration_seconds>=?1
            ORDER BY s.id DESC LIMIT 20"
        ).map_err(text_error)?;
        let rows = query.query_map([MIN_SESSION_SECONDS], |r| r.get(0)).map_err(text_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(text_error)
    }).await
}

#[tauri::command]
pub async fn dismiss_recap(state: State<'_, AppState>, session: i64) -> Result<()> {
    with_database(state.inner().clone(), move |db| {
        db.connection
            .execute(
                "UPDATE session_recaps SET dismissed=1 WHERE session_id=?1",
                [session],
            )
            .map_err(text_error)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn session_history(
    state: State<'_, AppState>,
    before: i64,
) -> Result<Vec<crate::library::Session>> {
    with_database(state.inner().clone(), move |db| {
        db.sessions_before(Some(before))
    })
    .await
}

pub async fn reopen_after_game(state: AppState, app: AppHandle) -> Result<()> {
    let open = with_database(state, |db| {
        let settings = db
            .read_json::<crate::db::Settings>("appearance")?
            .unwrap_or_default();
        Ok(settings.game_launch.auto_open)
    })
    .await?;
    if open {
        if let Some(window) = app.get_webview_window("main") {
            if !window.is_focused().unwrap_or(false) {
                window.show().map_err(text_error)?;
                window.unminimize().map_err(text_error)?;
                window.set_focus().map_err(text_error)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Database {
        Database::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    #[test]
    fn minute_threshold_keeps_launch_status_separate_from_statistics() {
        let db = database();
        db.connection.execute_batch("
            INSERT INTO sessions(id,game_id,started_at,seen_at,ended_at,duration_seconds,status) VALUES
                (1,'rpg',datetime(100,'unixepoch'),datetime(160,'unixepoch'),datetime(160,'unixepoch'),60,'completed'),
                (2,'rpg',datetime(200,'unixepoch'),datetime(259,'unixepoch'),datetime(259,'unixepoch'),59,'completed');"
        ).unwrap();
        let library = db.library().unwrap();
        assert_eq!(library.session_count, 1);
        assert_eq!(library.total_seconds, 60);
        assert_eq!(
            library
                .sessions
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [1]
        );
        assert_eq!(library.last_launched["rpg"], "1970-01-01 00:03:20");
        assert!(matches!(
            status(&db, 2, "rpg", None).unwrap(),
            Status::Returning { counted: false, .. }
        ));
        assert!(matches!(
            status(&db, 1, "rpg", None).unwrap(),
            Status::Returning { counted: true, .. }
        ));
        assert!(recap(&db, 2).is_err());
        assert_eq!(recap(&db, 1).unwrap().total_seconds, 60);
    }

    #[test]
    fn recap_attributes_dated_unlocks_to_the_original_session_and_account() {
        let db = database();
        db.connection.execute_batch("
            INSERT INTO sessions(id,game_id,started_at,seen_at,ended_at,duration_seconds,status)
            VALUES(40,'rpg',datetime(100,'unixepoch'),datetime(160,'unixepoch'),datetime(160,'unixepoch'),60,'completed');
            INSERT INTO session_recaps(session_id,account,steam_app,earned_before,total_before,known_unlock)
            VALUES(40,'76561198000000001',480,4,6,1);
            INSERT INTO achievements(id,game_id,source,external_app,external_id,title,rarity)
            VALUES (1,'rpg','steam',480,'win','Рубеж',0.4),
                   (2,'rpg','steam',480,'old','Старое',12),
                   (3,'rpg','steam',480,'other','Другая учётная запись',2),
                   (4,'rpg','steam',480,'unknown','Неизвестная дата',2),
                   (5,'rpg','steam',480,'after','После выхода',8),
                   (6,'rpg','custom',0,'manual','Вручную',NULL);
            INSERT INTO achievement_unlock_history(id,achievement_id,method,account,earned_at,discovered_at)
            VALUES (1,2,'automatic','76561198000000001',110,95),
                   (2,2,'automatic','76561198000000001',99,130),
                   (3,3,'automatic','76561198000000002',125,160),
                   (4,4,'automatic','76561198000000001',NULL,160),
                   (5,5,'automatic','76561198000000001',165,170),
                   (6,1,'automatic','76561198000000001',125,170),
                   (7,6,'custom','',140,180);"
        ).unwrap();
        assert!(pending_award(&db, "rpg", 1).unwrap());
        assert!(!pending_award(&db, "rpg", 3).unwrap());
        let summary = recap(&db, 40).unwrap();
        assert_eq!(
            summary
                .awards
                .iter()
                .map(|award| award.id)
                .collect::<Vec<_>>(),
            [1, 6]
        );
        assert_eq!(
            (summary.earned_before, summary.earned_after, summary.total),
            (4, 6, 6)
        );
        assert!(summary.completed);
        db.connection
            .execute_batch(
                "UPDATE session_recaps SET dismissed=1; DELETE FROM achievements WHERE id=6;",
            )
            .unwrap();
        assert!(!pending_award(&db, "rpg", 1).unwrap());
        let archived = recap(&db, 40).unwrap();
        assert_eq!(archived.awards.len(), 2);
        assert!(archived.completed);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "started by the process-lifecycle fixture"]
    fn windows_child_fixture() {
        std::thread::sleep(std::time::Duration::from_millis(1900));
    }

    #[cfg(windows)]
    #[test]
    fn native_process_phases_and_cancel_leave_the_external_child_alive() {
        use crate::library::{GameInput, LaunchKind};
        use std::time::{Duration, Instant};
        use sysinfo::{Pid, ProcessesToUpdate, System};

        let db = database();
        let process = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let id = db
            .save_game(
                None,
                GameInput {
                    title: "Lumora launch lifecycle".into(),
                    description: String::new(),
                    genre: String::new(),
                    kind: LaunchKind::Exe,
                    target: process,
                    arguments: [
                        "--exact",
                        "game_launch::tests::windows_child_fixture",
                        "--ignored",
                    ]
                    .iter()
                    .map(|arg| (*arg).into())
                    .collect(),
                    directory: String::new(),
                    tracking_path: String::new(),
                },
            )
            .unwrap();
        let mut monitor = crate::process::Monitor::new().unwrap();
        let cancelled = monitor.start(&db, &id, 10, true).unwrap().unwrap();
        assert!(matches!(
            status(&db, cancelled, &id, None).unwrap(),
            Status::WaitingForProcess { .. }
        ));
        let pid: u32 = db
            .connection
            .query_row(
                "SELECT json_extract(process_identity,'$.root_pid') FROM sessions WHERE id=?1",
                [cancelled],
                |r| r.get(0),
            )
            .unwrap();
        assert!(matches!(
            cancel_wait(&db, &mut monitor, cancelled, &id).unwrap(),
            Status::Cancelled
        ));
        let mut system = System::new().unwrap();
        let pid = Pid::from_u32(pid);
        system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
        assert!(system.process(pid).is_some());
        let session = monitor.start(&db, &id, 10, true).unwrap().unwrap();
        let wait_for = |monitor: &mut crate::process::Monitor, expected: fn(Status) -> bool| {
            let limit = Instant::now() + Duration::from_secs(8);
            while Instant::now() < limit {
                monitor.poll(&db, false).unwrap();
                if expected(status(&db, session, &id, None).unwrap()) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(55));
            }
            panic!("Native process did not transition to the expected phase");
        };
        wait_for(&mut monitor, |status| {
            matches!(status, Status::Running { .. })
        });
        assert!(matches!(
            cancel_wait(&db, &mut monitor, session, &id).unwrap(),
            Status::Running { .. }
        ));
        wait_for(&mut monitor, |status| {
            matches!(status, Status::Returning { counted: false, .. })
        });
        assert!(recap(&db, session).is_err());
    }
}
