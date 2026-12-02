mod db;

use db::{Bootstrap, Database, Settings};
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[derive(Clone)]
struct AppState {
    database: Arc<Mutex<Option<Database>>>,
    directory: std::path::PathBuf,
}

async fn with_database<T: Send + 'static>(
    state: AppState,
    operation: impl FnOnce(&Database) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = state
            .database
            .lock()
            .map_err(|_| "Хранилище временно недоступно.".to_string())?;
        if guard.is_none() {
            std::fs::create_dir_all(&state.directory).map_err(|e| e.to_string())?;
            *guard = Some(Database::open(&state.directory.join("lumora.sqlite3"))?);
        }
        let db = guard.as_ref().ok_or("Не удалось открыть библиотеку.")?;
        operation(db)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn bootstrap(state: tauri::State<'_, AppState>) -> Result<Bootstrap, String> {
    with_database(state.inner().clone(), |db| db.bootstrap()).await
}

#[tauri::command]
async fn select_game(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    with_database(state.inner().clone(), move |db| db.select_game(&id)).await
}

#[tauri::command]
async fn set_favorite(
    state: tauri::State<'_, AppState>,
    id: String,
    favorite: bool,
) -> Result<(), String> {
    with_database(state.inner().clone(), move |db| {
        db.set_favorite(&id, favorite)
    })
    .await
}

#[tauri::command]
async fn save_settings(
    state: tauri::State<'_, AppState>,
    settings: Settings,
) -> Result<(), String> {
    with_database(state.inner().clone(), move |db| db.save_settings(&settings)).await
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(AppState {
                database: Arc::new(Mutex::new(None)),
                directory: app.path().app_data_dir()?,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            select_game,
            set_favorite,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("Lumora could not initialize the desktop runtime");
}
