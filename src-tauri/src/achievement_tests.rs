use crate::{
    achievements::{
        epoch, AchievementIconSource, Binding, ConnectionConfig, Custom, Definition, Import, Mode,
        PlayerState,
    },
    db::{Database, MIGRATION_1, MIGRATION_2, MIGRATION_3, SCHEMA_VERSION},
};
use rusqlite::{params, Connection};
use std::collections::HashMap;

const GAME: &str = "rpg";
const ACCOUNT: &str = "76561198000000001";
const OTHER: &str = "76561198000000002";
const APP: u32 = 1233570;

fn configured(mode: Mode) -> Database {
    let db = Database::initialize(Connection::open_in_memory().unwrap()).unwrap();
    connect(&db, ACCOUNT);
    bind(&db, mode);
    db
}
fn connect(db: &Database, account: &str) {
    db.write_json(
        "steam_achievements",
        &ConnectionConfig {
            account: account.into(),
            enabled: true,
        },
    )
    .unwrap();
    db.recalculate_after_account_change().unwrap();
}
fn bind(db: &Database, mode: Mode) {
    db.configure_achievements(
        GAME,
        Binding {
            app_id: Some(APP),
            mode,
            ..Default::default()
        },
    )
    .unwrap();
}
fn definition(name: &str) -> Definition {
    Definition {
        external_id: name.into(),
        title: format!("Title {name}"),
        description: "Description".into(),
        secret: name == "SECRET",
        icon: None,
        locked_icon: None,
    }
}
fn status(name: &str, at: Option<i64>) -> PlayerState {
    PlayerState {
        external_id: name.into(),
        earned: true,
        earned_at: at,
    }
}
fn sync(
    db: &Database,
    definitions: Option<Vec<Definition>>,
    progress: Option<Vec<PlayerState>>,
) -> Vec<crate::achievements::Award> {
    let target = db.target(GAME).unwrap().unwrap();
    db.apply_import(
        &target,
        Import {
            definitions,
            rarity: None,
            progress,
            error: None,
        },
    )
    .unwrap()
}
fn custom(title: &str) -> Custom {
    Custom {
        title: title.into(),
        description: String::new(),
        requirement: "At the summit".into(),
        category: "Exploration".into(),
        secret: true,
    }
}

#[test]
fn achievement_icons_resolve_steam_variants_and_custom_files() {
    let db = configured(Mode::Manual);
    let color = "https://shared.steamstatic.com/community_assets/images/apps/1233570/11111111.jpg";
    let gray = "https://shared.steamstatic.com/community_assets/images/apps/1233570/22222222.jpg";
    let with_icon = Definition {
        icon: Some(color.into()),
        locked_icon: Some(gray.into()),
        ..definition("SAMPLE")
    };
    sync(&db, Some(vec![with_icon, definition("PLAIN")]), None);
    let detail = db.achievement_detail(GAME).unwrap();
    let steam = detail.entries[0].id;
    assert!(detail.entries[0].has_icon);
    assert!(db
        .achievement_icon(detail.entries[1].id, false)
        .unwrap()
        .is_none());
    for (locked, expected) in [(false, color), (true, gray)] {
        assert!(matches!(
            db.achievement_icon(steam, locked).unwrap(),
            Some(AchievementIconSource::Steam { app: APP, url }) if url == expected
        ));
    }
    db.mark_achievement(GAME, steam, true, None, false).unwrap();
    assert!(db.achievement_preview(GAME).unwrap()[0].has_icon);
    let custom_id = db
        .custom_achievement(GAME, None, custom("Custom icon"))
        .unwrap();
    let local = format!("{}-full.webp", "a".repeat(64));
    db.set_custom_icon(GAME, custom_id, Some(local.clone()))
        .unwrap();
    assert!(matches!(
        db.achievement_icon(custom_id, false).unwrap(),
        Some(AchievementIconSource::Local(name)) if name == local
    ));
}

#[test]
fn achievement_migration_preserves_v3_games_and_reopens() {
    let connection = Connection::open_in_memory().unwrap();
    for migration in [MIGRATION_1, MIGRATION_2, MIGRATION_3] {
        connection.execute_batch(migration).unwrap();
    }
    connection.execute("INSERT INTO games(id,title,description,source,launch_target,pinned) VALUES(?1,'Original','Description','manual','C:/test.exe',1)", [GAME]).unwrap();
    let db = Database::initialize(connection).unwrap();
    let id = db.custom_achievement(GAME, None, custom("Vista")).unwrap();
    db.mark_achievement(GAME, id, true, Some(44), false)
        .unwrap();
    let db = Database::initialize(db.connection).unwrap();
    let game: (String, String, bool) = db
        .connection
        .query_row(
            "SELECT title,launch_target,pinned FROM games WHERE id=?1",
            [GAME],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(game, ("Original".into(), "C:/test.exe".into(), true));
    let version: i64 = db
        .connection
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, SCHEMA_VERSION);
    assert_eq!(
        db.achievement_detail(GAME).unwrap().entries[0].earned_at,
        Some(44)
    );
}

#[test]
fn achievement_manual_dates_custom_order_and_exclusion() {
    let db = configured(Mode::Manual);
    let now = epoch();
    sync(&db, Some(vec![definition("A"), definition("SECRET")]), None);
    let detail = db.achievement_detail(GAME).unwrap();
    let a = detail.entries[0].id;
    let locked = detail.entries[1].id;
    assert!(detail.entries[1].secret);
    assert_eq!(detail.entries[1].rarity, None);
    db.exclude_achievement(GAME, locked, true).unwrap();
    let first = db.custom_achievement(GAME, None, custom("One")).unwrap();
    let second = db.custom_achievement(GAME, None, custom("Two")).unwrap();
    db.move_custom_achievement(GAME, second, -1).unwrap();
    db.custom_achievement(GAME, Some(first), custom("Renamed"))
        .unwrap();
    let ids: Vec<_> = db
        .achievement_detail(GAME)
        .unwrap()
        .entries
        .iter()
        .filter(|e| e.source == "custom")
        .map(|e| e.id)
        .collect();
    assert_eq!(ids, vec![second, first]);
    assert!(db
        .mark_achievement(GAME, a, true, Some(now - 20), false)
        .unwrap()
        .is_some());
    db.mark_achievement(GAME, first, true, None, true).unwrap();
    assert!(
        db.mark_achievement(GAME, second, true, Some(now - 10), false)
            .unwrap()
            .unwrap()
            .completed
    );
    assert_eq!(
        db.achievement_detail(GAME).unwrap().summary.completed_at,
        None
    );
    assert!(db
        .mark_achievement(GAME, first, true, Some(now - 5), false)
        .unwrap()
        .is_none());
    let s = db.achievement_detail(GAME).unwrap().summary;
    assert_eq!(s.completed_at, Some(now - 5));
    assert!(s.complete() && !s.official());
    assert_eq!(db.achievement_preview(GAME).unwrap().len(), 3);
    assert_eq!(
        db.achievement_stats("custom", "day")
            .unwrap()
            .chart
            .iter()
            .map(|x| x.count)
            .sum::<u32>(),
        2
    );
    db.mark_achievement(GAME, first, false, None, false)
        .unwrap();
    assert!(!db.achievement_detail(GAME).unwrap().summary.complete());
    db.remove_custom_achievement(GAME, first).unwrap();
    assert!(db.achievement_detail(GAME).unwrap().summary.complete());
    assert!(db
        .achievement_stats("all", "week")
        .unwrap()
        .history
        .iter()
        .any(|row| !row.active));
}

#[test]
fn achievement_steam_upgrade_silent_initial_import_awards_and_account_isolation() {
    let db = configured(Mode::Manual);
    let now = epoch();
    assert!(!db.achievement_detail(GAME).unwrap().summary.complete());
    sync(&db, Some(vec![definition("A")]), None);
    let id = db.achievement_detail(GAME).unwrap().entries[0].id;
    db.mark_achievement(GAME, id, true, Some(now - 30), false)
        .unwrap();
    bind(&db, Mode::Automatic);
    assert!(db.mark_achievement(GAME, id, true, None, false).is_err());
    assert!(sync(&db, None, Some(vec![status("A", None)])).is_empty());
    let summary = db.achievement_detail(GAME).unwrap().summary;
    assert!(summary.official());
    assert_eq!(summary.completed_at, None);
    let target = db.target(GAME).unwrap().unwrap();
    assert!(db
        .unknown_steam_progress(&target, &[status("B", None)])
        .unwrap());
    assert!(sync(
        &db,
        Some(vec![definition("A"), definition("B"), definition("SECRET")]),
        None
    )
    .is_empty());
    assert!(!db.achievement_detail(GAME).unwrap().summary.complete());
    let awards = sync(
        &db,
        None,
        Some(vec![
            status("A", Some(now - 22)),
            status("B", Some(now - 12)),
            status("SECRET", Some(now - 3)),
        ]),
    );
    assert_eq!(awards.len(), 2);
    assert_eq!(awards.iter().filter(|award| award.completed).count(), 1);
    let history = db.achievement_stats("automatic", "month").unwrap().history;
    assert!(history
        .iter()
        .any(|row| row.active && row.date == Some(now - 3)));
    assert!(history.iter().any(|row| !row.active));
    connect(&db, OTHER);
    assert_eq!(db.achievement_detail(GAME).unwrap().summary.earned, 0);
    assert!(db
        .apply_import(
            &target,
            Import {
                definitions: None,
                progress: Some(vec![status("A", None)]),
                rarity: None,
                error: None
            }
        )
        .unwrap()
        .is_empty());
    bind(&db, Mode::Manual);
    assert_eq!(
        db.achievement_detail(GAME)
            .unwrap()
            .entries
            .iter()
            .find(|e| e.id == id)
            .unwrap()
            .earned_at,
        Some(now - 30)
    );
    connect(&db, ACCOUNT);
    bind(&db, Mode::Automatic);
    assert_eq!(db.achievement_detail(GAME).unwrap().summary.earned, 3);
}

#[test]
fn achievement_large_catalog_retired_rows_and_offline_cache() {
    let db = configured(Mode::Manual);
    sync(
        &db,
        Some((0..1250).map(|i| definition(&i.to_string())).collect()),
        None,
    );
    let entries = db.achievement_detail(GAME).unwrap().entries;
    assert_eq!(entries.len(), 1250);
    let earned = entries[0].id;
    db.mark_achievement(GAME, earned, true, None, false)
        .unwrap();
    let target = db.target(GAME).unwrap().unwrap();
    db.apply_import(
        &target,
        Import {
            definitions: None,
            progress: None,
            rarity: Some(HashMap::from([("0".into(), 0.2)])),
            error: Some("offline".into()),
        },
    )
    .unwrap();
    assert_eq!(
        db.achievement_stats("manual", "week")
            .unwrap()
            .rarity_counts[4],
        1
    );
    assert_eq!(db.achievement_detail(GAME).unwrap().entries.len(), 1250);
    sync(&db, Some(vec![]), None);
    assert!(!db.target(GAME).unwrap().unwrap().has_entries);
    assert!(!db.achievement_detail(GAME).unwrap().summary.complete());
    sync(&db, Some(vec![definition("0")]), None);
    assert_eq!(db.achievement_detail(GAME).unwrap().entries[0].id, earned);
    assert!(db.achievement_detail(GAME).unwrap().summary.complete());
    let count: i64 = db
        .connection
        .query_row(
            "SELECT count(*) FROM achievement_sync_history WHERE game_id=?1 AND app=?2",
            params![GAME, APP],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 4);
}
