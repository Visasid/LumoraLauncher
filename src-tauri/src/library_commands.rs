use crate::{
    db::{Bootstrap, Database, Result},
    library::{from_path, text_error, GameInput},
    with_database, AppState,
};
use serde::Deserialize;
use std::{path::PathBuf, time::Duration};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Change {
    GameFlags {
        id: String,
        pinned: bool,
        hidden: bool,
    },
    SaveGame {
        id: Option<String>,
        game: GameInput,
    },
    RemoveGame {
        id: String,
    },
    SetPlaytime {
        id: String,
        seconds: i64,
    },
    SaveCollection {
        id: Option<String>,
        name: String,
        #[serde(rename = "gameIds")]
        game_ids: Vec<String>,
    },
    RemoveCollection {
        id: String,
    },
}

#[tauri::command]
pub async fn change_library(
    state: tauri::State<'_, AppState>,
    change: Change,
) -> Result<Bootstrap> {
    with_database(state.inner().clone(), move |db| {
        match change {
            Change::GameFlags { id, pinned, hidden } => {
                let changed = db
                    .connection
                    .execute(
                        "UPDATE games SET pinned=?2, hidden=?3 WHERE id=?1",
                        rusqlite::params![id, pinned, hidden],
                    )
                    .map_err(text_error)?;
                if changed == 0 {
                    return Err("Игра не найдена.".into());
                }
            }
            Change::SaveGame { id, game } => {
                let key = db.save_game(id, game)?;
                db.select_game(&key)?;
            }
            Change::RemoveGame { id } => db.remove_game(&id)?,
            Change::SetPlaytime { id, seconds } => db.set_playtime(&id, seconds)?,
            Change::SaveCollection { id, name, game_ids } => {
                db.save_collection(id, name, game_ids)?
            }
            Change::RemoveCollection { id } => db.remove_collection(&id)?,
        }
        db.bootstrap()
    })
    .await
}

#[tauri::command]
pub async fn launch_game(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    id: String,
) -> Result<bool> {
    let monitor = state.monitor.clone();
    let game = id.clone();
    let tracked = with_database(state.inner().clone(), move |db| {
        monitor.lock().map_err(text_error)?.launch(db, &id)
    })
    .await?;
    crate::achievement_commands::queue(
        state.inner().clone(),
        app,
        game,
        crate::achievement_commands::Trigger::Started,
    );
    Ok(tracked)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Picker {
    Game,
    Exe,
    Directory,
}

#[tauri::command]
pub async fn pick_library_path(app: tauri::AppHandle, kind: Picker) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let picker = app.dialog().file();
        let path = match kind {
            Picker::Game => picker
                .add_filter("Игры и ярлыки", &["exe", "lnk", "url"])
                .blocking_pick_file(),
            Picker::Exe => picker
                .add_filter("Исполняемые файлы", &["exe"])
                .blocking_pick_file(),
            Picker::Directory => picker.blocking_pick_folder(),
        };
        path.map(|p| {
            p.into_path()
                .map(|p| p.to_string_lossy().into_owned())
                .map_err(text_error)
        })
        .transpose()
    })
    .await
    .map_err(text_error)?
}

#[tauri::command]
pub async fn read_game_file(path: String) -> Result<GameInput> {
    tauri::async_runtime::spawn_blocking(move || from_path(&PathBuf::from(path)))
        .await
        .map_err(text_error)?
}

#[tauri::command]
pub async fn transfer_library(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    restore: bool,
) -> Result<Option<Bootstrap>> {
    let path = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app
            .dialog()
            .file()
            .add_filter("Копия библиотеки Lumora", &["lumora"]);
        if restore {
            dialog.blocking_pick_file()
        } else {
            dialog
                .set_file_name("Lumora-library.lumora")
                .blocking_save_file()
        }
    })
    .await
    .map_err(text_error)?;
    let Some(path) = path else {
        return Ok(None);
    };
    let path = path.into_path().map_err(text_error)?;
    if !crate::library::extension(&path, "lumora") {
        return Err("Выберите файл с расширением .lumora.".into());
    }
    with_database(state.inner().clone(), move |db| {
        if restore {
            restore_copy(db, &path).map(Some)
        } else {
            export_copy(db, &path)?;
            db.bootstrap().map(Some)
        }
    })
    .await
}

fn restore_copy(db: &Database, path: &std::path::Path) -> Result<Bootstrap> {
    let active: bool = db
        .connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE status='active')",
            [],
            |r| r.get(0),
        )
        .map_err(text_error)?;
    if active {
        return Err("Завершите игровые сессии перед восстановлением копии.".into());
    }
    if std::fs::metadata(path).map_err(text_error)?.len() > 256 * 1024 * 1024 {
        return Err("Копия библиотеки слишком большая.".into());
    }
    let source =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(text_error)?;
    let mut staged = rusqlite::Connection::open_in_memory().map_err(text_error)?;
    copy(&source, &mut staged)?;
    let version: i64 = staged
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(text_error)?;
    if (2..crate::db::SCHEMA_VERSION).contains(&version) {
        let expected = rusqlite::Connection::open_in_memory().map_err(text_error)?;
        let migrations = [
            crate::db::MIGRATION_1,
            crate::db::MIGRATION_2,
            crate::db::MIGRATION_3,
            crate::db::MIGRATION_4,
            crate::db::MIGRATION_5,
            crate::db::MIGRATION_6,
            crate::db::MIGRATION_7,
        ];
        for migration in &migrations[..version as usize] {
            expected.execute_batch(migration).map_err(text_error)?;
        }
        if schema(&staged)? != schema(&expected)? {
            return Err("Формат копии библиотеки не поддерживается.".into());
        }
        for migration in &migrations[version as usize..] {
            staged.execute_batch(migration).map_err(text_error)?;
        }
    }
    let candidate = Database { connection: staged };
    if !(2..=crate::db::SCHEMA_VERSION).contains(&version)
        || schema(&candidate.connection)? != schema(&db.connection)?
    {
        return Err("Формат копии библиотеки не поддерживается.".into());
    }
    let valid: String = candidate
        .connection
        .query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))
        .map_err(text_error)?;
    let orphan: bool = candidate
        .connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |r| r.get(0),
        )
        .map_err(text_error)?;
    if valid != "ok" || orphan {
        return Err("Копия библиотеки повреждена.".into());
    }
    candidate.connection.execute_batch("PRAGMA foreign_keys=ON; DELETE FROM sessions WHERE status='active' AND seen_at IS NULL; UPDATE sessions SET status='interrupted',ended_at=seen_at WHERE status='active';").map_err(text_error)?;
    let snapshot = candidate.bootstrap()?;
    // Restore with SQLite's atomic backup operation while the application holds its DB lock.
    let main = db.connection.path().ok_or("База библиотеки недоступна.")?;
    let mut destination = rusqlite::Connection::open(main).map_err(text_error)?;
    copy(&candidate.connection, &mut destination)?;
    Ok(snapshot)
}

fn export_copy(db: &Database, path: &std::path::Path) -> Result<()> {
    let reserved = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "Файл уже существует. Укажите новое имя копии.".into()
            } else {
                text_error(e)
            }
        })?;
    drop(reserved);
    let result = (|| {
        let mut destination = rusqlite::Connection::open(path).map_err(text_error)?;
        copy(&db.connection, &mut destination)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(path);
    }
    result
}

fn copy(source: &rusqlite::Connection, destination: &mut rusqlite::Connection) -> Result<()> {
    rusqlite::backup::Backup::new(source, destination)
        .map_err(text_error)?
        .run_to_completion(4096, Duration::from_millis(20), None)
        .map_err(text_error)
}
fn schema(connection: &rusqlite::Connection) -> Result<Vec<String>> {
    let mut statement = connection
        .prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name")
        .map_err(text_error)?;
    let rows = statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(text_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(text_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_preserves_catalog_and_rejects_incompatible_sqlite() {
        let base = std::env::temp_dir().join(format!("lumora-backup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&base).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                for name in [
                    "live.sqlite3",
                    "live.sqlite3-shm",
                    "live.sqlite3-wal",
                    "backup.lumora",
                    "wrong.lumora",
                ] {
                    let _ = std::fs::remove_file(self.0.join(name));
                }
                let _ = std::fs::remove_dir(&self.0);
            }
        }
        let _cleanup = Cleanup(base.clone());
        let db = Database::open(&base.join("live.sqlite3")).unwrap();
        let archive = base.join("backup.lumora");
        db.set_favorite("rpg", true).unwrap();
        db.save_collection(None, "Коллекция".into(), vec!["rpg".into()])
            .unwrap();
        export_copy(&db, &archive).unwrap();
        assert!(export_copy(&db, &archive).is_err());
        db.set_favorite("rpg", false).unwrap();
        db.remove_game("space").unwrap();
        restore_copy(&db, &archive).unwrap();
        let restored = db.bootstrap().unwrap();
        assert_eq!(restored.games.len(), 8);
        assert!(restored.games[0].favorite);
        assert_eq!(restored.library.collections.len(), 1);
        let wrong = base.join("wrong.lumora");
        rusqlite::Connection::open(&wrong)
            .unwrap()
            .execute_batch("CREATE TABLE wrong(x); PRAGMA user_version=2;")
            .unwrap();
        assert!(restore_copy(&db, &wrong).is_err());
        assert_eq!(db.bootstrap().unwrap().games.len(), 8);
    }
}
