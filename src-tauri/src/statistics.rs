use crate::{
    db::{Database, Result},
    library::{text_error, MIN_SESSION_SECONDS},
    with_database, AppState,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Day {
    start: i64,
    bands: [i64; 4],
}

impl Day {
    fn end(self) -> i64 {
        self.bands[3]
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityDay {
    seconds: i64,
    starts: u32,
    earned: u32,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ranked {
    seconds: i64,
    sessions: u32,
    last_start: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LongestSession {
    id: i64,
    game_id: String,
    start: i64,
    seconds: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    days: Vec<ActivityDay>,
    games: BTreeMap<String, Ranked>,
    seconds: i64,
    sessions: u32,
    first_launches: u32,
    bands: [i64; 4],
    longest: Vec<LongestSession>,
    current_streak: usize,
    longest_streak: usize,
}

fn valid_range(start: i64, end: i64) -> bool {
    start >= -62_135_596_800 && start < end && end <= 253_402_300_799
}

fn valid_method(method: &str) -> bool {
    matches!(method, "all" | "automatic" | "manual" | "custom")
}

fn activity(db: &Database, days: &[Day], include_awards: bool, method: &str) -> Result<Activity> {
    let start = days.first().ok_or("Выберите период статистики.")?.start;
    let end = days.last().unwrap().end();
    if !valid_method(method)
        || days.len() > 40_000
        || !valid_range(start, end)
        || days.iter().any(|day| {
            day.start >= day.end()
                || day.end() - day.start > 28 * 3600
                || day.bands[0] < day.start
                || day.bands.windows(2).any(|pair| pair[0] > pair[1])
        })
        || days.windows(2).any(|pair| pair[0].end() != pair[1].start)
    {
        return Err("Не удалось прочитать даты статистики.".into());
    }

    let mut result = Activity {
        days: (0..days.len()).map(|_| ActivityDay::default()).collect(),
        games: BTreeMap::new(),
        seconds: 0,
        sessions: 0,
        first_launches: 0,
        bands: [0; 4],
        longest: Vec::new(),
        current_streak: 0,
        longest_streak: 0,
    };
    let mut statement = db
        .connection
        .prepare(
            "SELECT id, game_id, unixepoch(started_at), duration_seconds FROM sessions
         WHERE status<>'active' AND duration_seconds>=?1
           AND unixepoch(started_at) < ?3 AND unixepoch(started_at)+duration_seconds > ?2",
        )
        .map_err(text_error)?;
    let mut rows = statement
        .query(params![MIN_SESSION_SECONDS, start, end])
        .map_err(text_error)?;
    while let Some(row) = rows.next().map_err(text_error)? {
        let id = row.get(0).map_err(text_error)?;
        let game_id: String = row.get(1).map_err(text_error)?;
        let started: i64 = row.get(2).map_err(text_error)?;
        let duration: i64 = row.get(3).map_err(text_error)?;
        let from = started.max(start);
        let until = started.saturating_add(duration).min(end);
        let seconds = until - from;
        result.seconds += seconds;
        result.sessions += 1;
        let rank = result.games.entry(game_id.clone()).or_default();
        rank.seconds += seconds;
        rank.sessions += 1;
        rank.last_start = if rank.sessions == 1 {
            started
        } else {
            rank.last_start.max(started)
        };

        if result.longest.len() < 5
            || result
                .longest
                .last()
                .is_some_and(|item| seconds > item.seconds)
        {
            result.longest.push(LongestSession {
                id,
                game_id,
                start: started,
                seconds,
            });
            result
                .longest
                .sort_by_key(|item| (std::cmp::Reverse(item.seconds), item.id));
            result.longest.truncate(5);
        }

        let first = days.partition_point(|day| day.end() <= from);
        if started >= start {
            result.days[first].starts += 1;
        }
        for (offset, day) in days[first..]
            .iter()
            .take_while(|day| day.start < until)
            .enumerate()
        {
            result.days[first + offset].seconds += until.min(day.end()) - from.max(day.start);
            let mut band_start = day.start;
            for (index, band_end) in day.bands.iter().copied().enumerate() {
                result.bands[index] += (until.min(band_end) - from.max(band_start)).max(0);
                band_start = band_end;
            }
        }
    }

    result.first_launches = db
        .connection
        .query_row(
            "SELECT count(*) FROM (
            SELECT min(unixepoch(started_at)) AS first_start FROM sessions
            WHERE status<>'active' AND duration_seconds>=?1 GROUP BY game_id
         ) WHERE first_start>=?2 AND first_start<?3",
            params![MIN_SESSION_SECONDS, start, end],
            |row| row.get(0),
        )
        .map_err(text_error)?;
    let mut streak = 0;
    for day in &result.days {
        streak = if day.seconds > 0 { streak + 1 } else { 0 };
        result.longest_streak = result.longest_streak.max(streak);
    }
    // The last day can still be in progress.
    let now: i64 = db
        .connection
        .query_row("SELECT unixepoch()", [], |row| row.get(0))
        .map_err(text_error)?;
    let most_recent_empty =
        usize::from(end > now && result.days.last().is_some_and(|day| day.seconds == 0));
    result.current_streak = result
        .days
        .iter()
        .rev()
        .skip(most_recent_empty)
        .take_while(|day| day.seconds > 0)
        .count();

    if include_awards {
        let account = db.steam_connection()?.account;
        let mut statement = db
            .connection
            .prepare(
                "SELECT DISTINCT achievement_id,earned_at FROM achievement_unlock_history
             WHERE earned_at>=?1 AND earned_at<?2 AND (method<>'automatic' OR account=?3)
               AND (?4='all' OR method=?4)",
            )
            .map_err(text_error)?;
        let mut rows = statement
            .query(params![start, end, account, method])
            .map_err(text_error)?;
        while let Some(row) = rows.next().map_err(text_error)? {
            let mark: i64 = row.get(1).map_err(text_error)?;
            result.days[days.partition_point(|day| day.end() <= mark)].earned += 1;
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn statistics_origin(state: tauri::State<'_, AppState>) -> Result<Option<i64>> {
    with_database(state.inner().clone(), |db| {
        let account = db.steam_connection()?.account;
        db.connection
            .query_row(
                "SELECT min(start) FROM (
                SELECT min(unixepoch(started_at)) AS start FROM sessions
                 WHERE status<>'active' AND duration_seconds>=?1
                UNION ALL SELECT min(earned_at) FROM achievement_unlock_history
                 WHERE method<>'automatic' OR account=?2
            )",
                params![MIN_SESSION_SECONDS, account],
                |row| row.get(0),
            )
            .map_err(text_error)
    })
    .await
}

#[tauri::command]
pub async fn statistics_activity(
    state: tauri::State<'_, AppState>,
    days: Vec<Day>,
    include_awards: bool,
    method: String,
) -> Result<Activity> {
    with_database(state.inner().clone(), move |db| {
        activity(db, &days, include_awards, &method)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFilter {
    start: i64,
    end: i64,
    before: Option<[i64; 2]>,
    games: Option<Vec<String>>,
    status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    id: i64,
    game_id: String,
    start: i64,
    seconds: i64,
    status: String,
    award_count: u32,
    award_titles: Vec<String>,
    can_recap: bool,
}

const PAGE_SIZE: usize = 80;

#[derive(Serialize)]
pub struct History {
    entries: Vec<HistoryEntry>,
    next: Option<[i64; 2]>,
}

#[tauri::command]
pub async fn statistics_history(
    state: tauri::State<'_, AppState>,
    filter: HistoryFilter,
) -> Result<History> {
    if !valid_range(filter.start, filter.end)
        || !matches!(
            filter.status.as_deref(),
            None | Some("completed" | "interrupted" | "adjusted" | "active")
        )
        || filter
            .games
            .as_ref()
            .is_some_and(|games| games.iter().any(|id| id.len() > 160))
    {
        return Err("Неверные фильтры истории.".into());
    }
    with_database(state.inner().clone(), move |db| {
        let games = filter.games.map(|ids| serde_json::to_string(&ids)).transpose().map_err(text_error)?;
        let [before_date, before_id] = filter.before.unwrap_or([i64::MAX, i64::MAX]);
        let mut statement = db.connection.prepare(
            "WITH selected AS (
                SELECT id,game_id,unixepoch(started_at) AS start,duration_seconds,status,ended_at
                FROM sessions WHERE (status='active' OR duration_seconds>=?1)
                 AND (?4 IS NULL OR game_id IN (SELECT value FROM json_each(?4)))
                 AND (?5 IS NULL OR status=?5)
            )
            SELECT id,game_id,start,duration_seconds,status,
                (SELECT count(*) FROM session_recap_awards a WHERE a.session_id=selected.id AND a.counted=1),
                status<>'active' AND ended_at IS NOT NULL,
                (SELECT json_group_array(title) FROM (
                    SELECT title FROM session_recap_awards a WHERE a.session_id=selected.id AND a.counted=1
                    ORDER BY a.earned_at,a.achievement_id LIMIT 6
                ))
            FROM selected WHERE start<?3 AND start+max(duration_seconds, 1)>?2
              AND (start,id)<(?6,?7)
            ORDER BY start DESC,id DESC LIMIT ?8",
        ).map_err(text_error)?;
        let mut entries = statement.query_map(
            params![MIN_SESSION_SECONDS, filter.start, filter.end, games, filter.status, before_date, before_id, PAGE_SIZE as i64 + 1],
            |r| Ok(HistoryEntry {
                id: r.get(0)?, game_id: r.get(1)?, start: r.get(2)?, seconds: r.get(3)?,
                status: r.get(4)?, award_count: r.get(5)?, can_recap: r.get(6)?,
                award_titles: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or_default(),
            }),
        ).map_err(text_error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(text_error)?;
        let next = if entries.len() > PAGE_SIZE {
            entries.truncate(PAGE_SIZE);
            entries.last().map(|entry| [entry.start, entry.id])
        } else { None };
        Ok(History { entries, next })
    }).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Earned {
    id: i64,
    game_id: String,
    title: String,
    rarity: Option<f64>,
    date: Option<i64>,
    has_icon: bool,
}

#[tauri::command]
pub async fn statistics_earned(
    state: tauri::State<'_, AppState>,
    start: i64,
    end: i64,
    rare: bool,
    method: String,
) -> Result<Vec<Earned>> {
    if !valid_range(start, end) || !valid_method(&method) {
        return Err("Неверные даты достижений.".into());
    }
    with_database(state.inner().clone(), move |db| {
        let account = db.steam_connection()?.account;
        let mut statement = db.connection.prepare(
            "SELECT a.id,a.game_id,a.title,a.rarity,max(h.earned_at),a.icon IS NOT NULL OR a.local_icon IS NOT NULL
             FROM achievement_unlock_history h JOIN achievements a ON h.achievement_id=a.id
             WHERE h.earned_at>=?1 AND h.earned_at<?2 AND (h.method<>'automatic' OR h.account=?3)
               AND (?4=0 OR a.rarity IS NOT NULL)
               AND (?5='all' OR h.method=?5)
             GROUP BY a.id ORDER BY CASE WHEN ?4 THEN a.rarity END,max(h.earned_at) DESC,a.id DESC LIMIT 40",
        ).map_err(text_error)?;
        let rows = statement.query_map(params![start, end, account, rare, method], |r| Ok(Earned {
            id: r.get(0)?, game_id: r.get(1)?, title: r.get(2)?, rarity: r.get(3)?, date: r.get(4)?, has_icon: r.get(5)?,
        })).map_err(text_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(text_error)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statistics_splits_session_across_a_short_local_day() {
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let start = 1_772_946_000_i64;
        let midnight = start + 23 * 3600;
        let days = [
            Day {
                start,
                bands: [
                    start + 5 * 3600,
                    start + 11 * 3600,
                    start + 17 * 3600,
                    midnight,
                ],
            },
            Day {
                start: midnight,
                bands: [
                    midnight + 6 * 3600,
                    midnight + 12 * 3600,
                    midnight + 18 * 3600,
                    midnight + 24 * 3600,
                ],
            },
        ];
        let played = midnight - 30 * 60;
        db.connection.execute(
            "INSERT INTO sessions(game_id,started_at,ended_at,duration_seconds,status)
             VALUES ('rpg',datetime(?1,'unixepoch'),datetime(?1+5400,'unixepoch'),5400,'completed')",
            [played],
        ).unwrap();
        let result = activity(&db, &days, false, "all").unwrap();
        assert_eq!(result.sessions, 1);
        assert_eq!(result.seconds, 5_400);
        assert_eq!(
            result
                .days
                .iter()
                .map(|day| day.seconds)
                .collect::<Vec<_>>(),
            [1_800, 3_600]
        );
        assert_eq!(result.days.iter().map(|day| day.starts).sum::<u32>(), 1);
        assert_eq!(result.bands, [3_600, 0, 0, 1_800]);
        assert_eq!(result.longest_streak, 2);
    }
}
