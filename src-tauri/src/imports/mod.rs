mod kv;
mod steam;
use crate::{
    achievement_commands as ach,
    db::{Bootstrap, Database, Result},
    library::{text_error, GameInput, LaunchKind},
    with_database, AppState,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
use steam::SteamImportProvider;
use tauri::{AppHandle, Emitter, State};

trait GameImportProvider {
    fn scan(&self, prefs: &Preferences, images: bool) -> Scan;
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    path: String,
    detect: bool,
    startup: bool,
    hide_programs: bool,
    hide_system: bool,
    art: bool,
    achievements: bool,
    refresh: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            path: String::new(),
            detect: true,
            startup: false,
            hide_programs: true,
            hide_system: true,
            art: true,
            achievements: true,
            refresh: true,
        }
    }
}
pub const PREFS: &str = "steam_import";
fn preferences(db: &Database) -> Result<Preferences> {
    Ok(db.read_json(PREFS)?.unwrap_or_default())
}
#[tauri::command]
pub async fn import_preferences(
    state: State<'_, AppState>,
    value: Option<Preferences>,
) -> Result<Preferences> {
    with_database(state.inner().clone(), move |db| {
        if let Some(p) = value {
            if !p.path.is_empty()
                && p.path != preferences(db)?.path
                && (!Path::new(&p.path).is_absolute()
                    || !Path::new(&p.path).join("steamapps").is_dir())
            {
                return Err("Выберите каталог Steam с папкой steamapps.".into());
            }
            db.write_json(PREFS, &p)?;
        }
        preferences(db)
    })
    .await
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Install {
    app: u32,
    title: String,
    kind: String,
    library: PathBuf,
    path: PathBuf,
    size: u64,
    build: String,
    status: String,
    tracking: String,
}
#[derive(Default, Serialize)]
struct Row {
    #[serde(flatten)]
    item: Install,
    icon: Option<String>,
    added: bool,
    matches: BTreeMap<String, String>,
}
#[derive(Default)]
struct Scan {
    items: BTreeMap<u32, Row>,
    online: BTreeSet<String>,
    invalid: BTreeSet<u32>,
    unavailable: usize,
}
fn normal(p: &Path) -> String {
    p.to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}
pub fn installed(db: &Database) -> Result<BTreeMap<String, Install>> {
    let mut q = db
        .connection
        .prepare("SELECT game_id,external_id FROM external_ids WHERE provider='steam-install'")
        .map_err(text_error)?;
    let mut map = BTreeMap::new();
    for row in q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(text_error)?
    {
        let (id, raw) = row.map_err(text_error)?;
        map.insert(id, serde_json::from_str(&raw).map_err(text_error)?);
    }
    Ok(map)
}
fn save(db: &Database, id: &str, item: &Install) -> Result<()> {
    db.connection.execute("INSERT INTO external_ids(game_id,provider,external_id) VALUES(?1,'steam-install',?2) ON CONFLICT(game_id,provider) DO UPDATE SET external_id=excluded.external_id",
 params![id,serde_json::to_string(item).map_err(text_error)?]).map_err(text_error)?;
    Ok(())
}
fn reconcile(db: &Database, scan: &mut Scan, refresh: bool) -> Result<()> {
    let links = installed(db)?;
    for (id, old) in &links {
        let row = scan.items.entry(old.app).or_insert_with(|| {
            let mut item = old.clone();
            item.status = if scan.invalid.contains(&old.app) {
                "invalid"
            } else if scan.online.contains(&normal(&old.library)) {
                "missing"
            } else {
                "offline"
            }
            .into();
            Row {
                item,
                ..Default::default()
            }
        });
        row.added = true;
        if !refresh {
            continue;
        }
        let mut item = if row.item.status == "installed" {
            row.item.clone()
        } else {
            Install {
                status: row.item.status.clone(),
                ..old.clone()
            }
        };
        if old.tracking.is_empty() {
            item.tracking.clear()
        }
        if item != *old {
            if old.tracking != item.tracking && !old.tracking.is_empty() {
                db.connection.execute("UPDATE games SET tracking_path=NULLIF(?1,'') WHERE id=?2 AND tracking_path=?3 AND launch_target=?4",params![item.tracking,id,old.tracking,format!("steam://rungameid/{}",old.app)]).map_err(text_error)?;
            }
            save(db, id, &item)?;
        }
    }
    let mut q=db.connection.prepare("SELECT g.id,g.title,g.launch_target,g.tracking_path,a.steam_app,e.external_id FROM games g LEFT JOIN achievement_games a ON g.id=a.game_id LEFT JOIN external_ids e ON g.id=e.game_id AND e.provider='steam' WHERE g.launch_target IS NOT NULL").map_err(text_error)?;
    let mut entries = q.query([]).map_err(text_error)?;
    let paths: BTreeMap<_, _> = scan
        .items
        .iter()
        .map(|(&app, r)| (normal(&r.item.path), app))
        .collect();
    while let Some(r) = entries.next().map_err(text_error)? {
        let id: String = r.get(0).map_err(text_error)?;
        if links.contains_key(&id) {
            continue;
        }
        let target: String = r.get(2).map_err(text_error)?;
        let track: Option<String> = r.get(3).map_err(text_error)?;
        let aid: Option<u32> = r.get(4).map_err(text_error)?;
        let external: Option<String> = r.get(5).map_err(text_error)?;
        let by_path = |s: &str| {
            Path::new(s)
                .ancestors()
                .find_map(|p| paths.get(&normal(p)).copied())
        };
        let app = ach::steam_uri(&target)
            .or(aid)
            .or_else(|| external?.parse().ok())
            .or_else(|| by_path(&target))
            .or_else(|| by_path(track.as_deref()?));
        if let Some(row) = app.and_then(|a| scan.items.get_mut(&a)) {
            row.matches.insert(id, r.get(1).map_err(text_error)?);
        }
    }
    Ok(())
}
#[derive(Serialize)]
pub struct Report {
    rows: Vec<Row>,
    online: usize,
    unavailable: usize,
    invalid: usize,
    links: BTreeMap<String, Install>,
    new: Vec<u32>,
}
async fn discover(state: &AppState, images: bool) -> Result<(Scan, Preferences)> {
    let prefs = with_database(state.clone(), preferences).await?;
    tauri::async_runtime::spawn_blocking(move || (SteamImportProvider.scan(&prefs, images), prefs))
        .await
        .map_err(text_error)
}
#[tauri::command]
pub async fn scan_steam(state: State<'_, AppState>, startup: bool) -> Result<Report> {
    let (mut scan, prefs) = discover(&state, !startup).await?;
    with_database(state.inner().clone(), move |db| {
        let tx = db.connection.unchecked_transaction().map_err(text_error)?;
        reconcile(db, &mut scan, prefs.refresh)?;
        let ignore: BTreeSet<u32> = db.read_json("steam_ignored")?.unwrap_or_default();
        let new = scan
            .items
            .values()
            .filter(|r| {
                !r.added
                    && r.matches.is_empty()
                    && r.item.kind == "game"
                    && r.item.status == "installed"
                    && !ignore.contains(&r.item.app)
            })
            .map(|r| r.item.app)
            .collect();
        let report = Report {
            rows: scan.items.into_values().collect(),
            online: scan.online.len(),
            unavailable: scan.unavailable,
            invalid: scan.invalid.len(),
            links: installed(db)?,
            new,
        };
        tx.commit().map_err(text_error)?;
        Ok(report)
    })
    .await
}
#[tauri::command]
pub async fn ignore_steam(state: State<'_, AppState>, ids: Vec<u32>) -> Result<()> {
    with_database(state.inner().clone(), move |db| {
        let mut ignore: BTreeSet<u32> = db.read_json("steam_ignored")?.unwrap_or_default();
        ignore.extend(ids);
        db.write_json("steam_ignored", &ignore)
    })
    .await
}
#[derive(Deserialize)]
pub struct Selection {
    app: u32,
    link: Option<String>,
    separate: bool,
}
fn commit(
    db: &Database,
    mut scan: Scan,
    selected: Vec<Selection>,
    prefs: &Preferences,
) -> Result<(Bootstrap, Vec<(String, u32)>)> {
    if selected.is_empty() {
        return Err("Выберите игры для импорта.".into());
    }
    let tx = db.connection.unchecked_transaction().map_err(text_error)?;
    reconcile(db, &mut scan, prefs.refresh)?;
    let mut jobs = vec![];
    for choice in selected {
        let row = scan
            .items
            .remove(&choice.app)
            .filter(|r| !r.added && r.item.status == "installed")
            .ok_or("Список установок изменился. Повторите сканирование.")?;
        let mut item = row.item;
        let id = if let Some(id) = choice.link {
            if !row.matches.contains_key(&id) {
                return Err("Совпадение устарело. Повторите сканирование.".into());
            }
            item.tracking.clear();
            id
        } else {
            if !row.matches.is_empty() && !choice.separate {
                return Err("Выберите, как поступить с совпадением.".into());
            }
            db.save_game(
                None,
                GameInput {
                    title: item.title.chars().take(120).collect(),
                    genre: "Steam".into(),
                    description: String::new(),
                    kind: LaunchKind::Uri,
                    target: format!("steam://rungameid/{}", item.app),
                    tracking_path: item.tracking.clone(),
                    arguments: vec![],
                    directory: String::new(),
                },
            )?
        };
        save(db, &id, &item)?;
        db.connection.execute("INSERT OR IGNORE INTO external_ids(game_id,provider,external_id) VALUES(?1,'steam',?2)",params![id,item.app.to_string()]).map_err(text_error)?;
        db.connection.execute("INSERT INTO achievement_games(game_id,steam_app,mode) VALUES(?1,?2,'automatic') ON CONFLICT(game_id) DO UPDATE SET steam_app=excluded.steam_app WHERE achievement_games.steam_app IS NULL",params![id,item.app]).map_err(text_error)?;
        jobs.push((id, item.app));
    }
    let data = db.bootstrap()?;
    tx.commit().map_err(text_error)?;
    Ok((data, jobs))
}
#[tauri::command]
pub async fn import_steam(
    state: State<'_, AppState>,
    app: AppHandle,
    selected: Vec<Selection>,
) -> Result<Bootstrap> {
    let state = state.inner().clone();
    let (scan, prefs) = discover(&state, false).await?;
    let settings = prefs.clone();
    let (data, jobs) = with_database(state.clone(), move |db| {
        commit(db, scan, selected, &settings)
    })
    .await?;
    tauri::async_runtime::spawn(async move {
        let _guard = state.import_queue.lock().await;
        let roots = steam::roots(&prefs);
        let total = jobs.len();
        let _ = app.emit("import-progress", (0, total));
        for (id, appid) in &jobs {
            if cache_art(&state, &roots, id, *appid).await {
                let _ = app.emit("import-art", id);
            }
        }
        for (index, (id, appid)) in jobs.into_iter().enumerate() {
            if prefs.achievements {
                let _ = ach::synchronize(
                    state.clone(),
                    app.clone(),
                    id.clone(),
                    ach::Trigger::Selected,
                )
                .await;
            }
            if prefs.art
                && crate::art_commands::import_art(state.clone(), id.clone(), appid)
                    .await
                    .is_ok()
            {
                let _ = app.emit("import-art", id);
            }
            let _ = app.emit("import-progress", (index + 1, total));
        }
    });
    Ok(data)
}
async fn cache_art(state: &AppState, roots: &[PathBuf], id: &str, appid: u32) -> bool {
    use crate::artwork::{self, Origin, Picture, Slot};
    let root = artwork::cache_root(&state.directory);
    let roots = roots.to_vec();
    let paths = tauri::async_runtime::spawn_blocking(move || {
        Slot::ALL
            .into_iter()
            .filter_map(|s| steam::art(&roots, appid, s).map(|p| (s, p)))
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    let mut changed = false;
    for (slot, path) in paths {
        let Ok(Ok(picture)) =
            tauri::async_runtime::spawn_blocking(move || Picture::read(&path, slot)).await
        else {
            continue;
        };
        let key = id.to_owned();
        let root = root.clone();
        changed |= with_database(state.clone(), move |db| {
            if db
                .artwork()?
                .get(&key)
                .is_some_and(|a| a.assets.contains_key(&slot))
            {
                return Ok(false);
            }
            db.set_picture(
                &root,
                &key,
                slot,
                picture,
                Origin {
                    provider: "local",
                    provider_id: None,
                    credit: Some("Steam".into()),
                },
            )?;
            Ok(true)
        })
        .await
        .unwrap_or(false);
    }
    changed
}

#[tauri::command]
pub async fn import_artwork(state: State<'_, AppState>) -> Result<crate::artwork::ArtworkIndex> {
    with_database(state.inner().clone(), Database::artwork).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    #[ignore = "Local Steam, read only"]
    fn local_scan() {
        let s = SteamImportProvider.scan(&Preferences::default(), true);
        println!(
            "libraries={} apps={} games={} installed_games={} typed={} tracking={} icons={} invalid={}",
            s.online.len(),
            s.items.len(),
            s.items.values().filter(|r| r.item.kind == "game").count(),
            s.items.values().filter(|r| r.item.kind == "game" && r.item.status == "installed").count(),
            s.items
                .values()
                .filter(|r| r.item.kind != "unknown")
                .count(),
            s.items
                .values()
                .filter(|r| !r.item.tracking.is_empty())
                .count(),
            s.items.values().filter(|r| r.icon.is_some()).count(),
            s.invalid.len()
        );
        assert!(!s.items.is_empty());
    }
    #[test]
    fn selective_import() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let other = root.join("second");
        for path in [&root, &other] {
            fs::create_dir_all(path.join("steamapps/common/Example")).unwrap();
            fs::write(path.join("steamapps/common/Example/test.exe"), "fixture").unwrap();
        }
        fs::write(
            root.join("steamapps/libraryfolders.vdf"),
            format!(
                r#""libraryfolders" {{ "1" {{ "path" "{}" }} }}"#,
                other.display().to_string().replace('\\', r"\\")
            ),
        )
        .unwrap();
        let file = other.join("steamapps/appmanifest_123.acf");
        for (id, t, flag, path) in [
            (123, "Game", 4, &other),
            (456, "", 4, &root),
            (998, "Game", 2, &root),
            (365670, "Application", 4, &root),
            (250820, "Tool", 4, &root),
            (228980, "Tool", 4, &root),
        ] {
            fs::write(path.join(format!("steamapps/appmanifest_{id}.acf")),format!(r#""AppState"{{"appid" "{id}" "type" "{t}" "name" "Example" "StateFlags" "{flag}" "installdir" "Example"}}"#)).unwrap();
        }
        let prefs = Preferences {
            detect: false,
            path: root.display().to_string(),
            ..Default::default()
        };
        let scan = || SteamImportProvider.scan(&prefs, false);
        let s = scan();
        assert_eq!(s.online.len(), 2);
        assert_eq!(s.items[&456].item.kind, "unknown");
        assert_eq!(s.items[&998].item.status, "partial");
        assert_eq!(s.items[&365670].item.kind, "software");
        for id in [228980, 250820] {
            assert_eq!(s.items[&id].item.kind, "system")
        }
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let choice = || Selection {
            app: 123,
            link: None,
            separate: false,
        };
        let (data, jobs) = commit(&db, s, vec![choice()], &prefs).unwrap();
        assert_eq!(data.library.steam.len(), 1);
        let id = &jobs[0].0;
        let mut input = db.game_to_launch(id).unwrap();
        assert_eq!(input.target, "steam://rungameid/123");
        assert!(commit(&db, scan(), vec![choice()], &prefs).is_err());
        input.target = "steam://run/456".into();
        input.title = "Custom".into();
        let manual = db.save_game(None, input).unwrap();
        let link = Selection {
            app: 456,
            link: Some(manual.clone()),
            separate: false,
        };
        commit(&db, scan(), vec![link], &prefs).unwrap();
        assert_eq!(
            db.game_to_launch(&manual).unwrap().target,
            "steam://run/456"
        );
        let status = || {
            reconcile(&db, &mut scan(), true).unwrap();
            installed(&db).unwrap()[id].status.clone()
        };
        fs::rename(&other, root.join("offline")).unwrap();
        assert_eq!(status(), "offline");
        fs::rename(root.join("offline"), &other).unwrap();
        let raw = fs::read(&file).unwrap();
        fs::remove_file(file).unwrap();
        assert_eq!(status(), "missing");
        fs::write(root.join("steamapps/appmanifest_123.acf"), raw).unwrap();
        assert_eq!(status(), "installed");
        assert_eq!(installed(&db).unwrap()[id].library, root);
        fs::remove_dir_all(root).unwrap();
    }
}
