mod achievement_commands;
mod achievement_steam;
#[cfg(test)]
mod achievement_tests;
mod achievements;
mod appearance;
mod art_commands;
mod artwork;
mod audio;
mod audio_engine;
mod credentials;
mod db;
mod game_launch;
mod glass;
mod imports;
mod library;
mod library_commands;
mod loudness;
mod music_positions;
mod process;
mod soundtrack_catalog;
mod soundtrack_library;
mod soundtrack_transfer;
mod statistics;
mod steam_originals;
mod steamgrid;
#[cfg(windows)]
mod update;
mod windows_startup;

use db::{Bootstrap, Database, Settings};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[derive(Clone)]
struct AppState {
    import_queue: Arc<tokio::sync::Mutex<()>>,
    database: Arc<Mutex<Option<Database>>>,
    directory: std::path::PathBuf,
    monitor: Arc<Mutex<process::Monitor>>,
    catalog: steamgrid::Catalog,
    achievements: achievement_commands::Runtime,
    audio: audio_engine::Runtime,
    soundtracks: soundtrack_catalog::Catalog,
    transfers: Arc<soundtrack_transfer::Transfers>,
    #[cfg(windows)]
    updates: update::Runtime,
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
        #[cfg(windows)]
        if state
            .updates
            .installing
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err("Lumora готовится к перезапуску.".into());
        }
        if guard.is_none() {
            std::fs::create_dir_all(&state.directory).map_err(|e| e.to_string())?;
            let db = Database::open(&state.directory.join("lumora.sqlite3"))?;
            state
                .monitor
                .lock()
                .map_err(|e| e.to_string())?
                .poll(&db, true)?;
            *guard = Some(db);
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
async fn select_game(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    id: String,
) -> Result<(), String> {
    let game = id.clone();
    with_database(state.inner().clone(), move |db| db.select_game(&id)).await?;
    achievement_commands::queue(
        state.inner().clone(),
        app,
        game,
        achievement_commands::Trigger::Selected,
    );
    Ok(())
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

#[derive(serde::Serialize)]
struct PreferenceDefaults {
    audio: audio::Settings,
    achievements: achievements::Preferences,
    archive: soundtrack_library::Preferences,
}

#[tauri::command]
fn preference_defaults() -> PreferenceDefaults {
    PreferenceDefaults {
        audio: Default::default(),
        achievements: Default::default(),
        archive: Default::default(),
    }
}

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PreferenceScope {
    All,
    Music,
    Achievements,
}

#[tauri::command]
async fn reset_preferences(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    scope: PreferenceScope,
) -> Result<Option<audio::AudioConfig>, String> {
    let reset_achievements = scope != PreferenceScope::Music;
    let config = with_database(state.inner().clone(), move |db| {
        let transaction = db
            .connection
            .unchecked_transaction()
            .map_err(library::text_error)?;
        if scope == PreferenceScope::All {
            db.save_settings(&Settings::default())?;
            db.write_json(imports::PREFS, &imports::Preferences::default())?;
        }
        if reset_achievements {
            db.write_json("achievements", &achievements::Preferences::default())?;
        }
        let audio = if scope != PreferenceScope::Achievements {
            let mut config = db.audio_config()?;
            config.settings = audio::Settings::default();
            db.write_json(audio::CONFIG_KEY, &config)?;
            db.write_json(
                soundtrack_library::SETTINGS,
                &soundtrack_library::Preferences::default(),
            )?;
            Some(config)
        } else {
            None
        };
        transaction.commit().map_err(library::text_error)?;
        Ok(audio)
    })
    .await?;
    if reset_achievements {
        achievement_commands::emit(&app, None, vec![]);
    }
    Ok(config)
}

pub fn run() {
    #[cfg(windows)]
    if update::apply_mode() {
        return;
    }
    #[cfg(windows)]
    let _instance = match process::Instance::acquire() {
        Ok(Some(instance)) => instance,
        Ok(None) => return,
        Err(e) => {
            eprintln!("Lumora could not start: {e}");
            return;
        }
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            let state = AppState {
                import_queue: Default::default(),
                database: Arc::new(Mutex::new(None)),
                audio: audio_engine::Runtime::new(
                    directory.join("music"),
                    directory.join("music-positions.json"),
                )
                .map_err(std::io::Error::other)?,
                directory,
                catalog: steamgrid::Catalog::new().map_err(std::io::Error::other)?,
                soundtracks: soundtrack_catalog::Catalog::new().map_err(std::io::Error::other)?,
                transfers: Arc::default(),
                #[cfg(windows)]
                updates: update::Runtime::default(),
                achievements: achievement_commands::Runtime::new()
                    .map_err(std::io::Error::other)?,
                monitor: Arc::new(Mutex::new(
                    process::Monitor::new().map_err(std::io::Error::other)?,
                )),
            };
            app.manage(state.clone());
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(achievement_commands::background(
                state.clone(),
                app_handle.clone(),
            ));
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                let updates = (|| {
                    let database = state.database.lock().ok()?;
                    #[cfg(windows)]
                    if state
                        .updates
                        .installing
                        .load(std::sync::atomic::Ordering::Acquire)
                    {
                        return None;
                    }
                    let db = database.as_ref()?;
                    state.monitor.lock().ok()?.poll_updates(db, false).ok()
                })();
                if let Some(updates) = updates {
                    if !updates.started.is_empty() {
                        state.audio.handoff();
                    }
                    if updates.changed {
                        let _ = app_handle.emit("library-changed", ());
                    }
                    if !updates.finished.is_empty() {
                        let state = state.clone();
                        let window_app = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = game_launch::reopen_after_game(state, window_app).await;
                        });
                    }
                    for game in updates.started {
                        achievement_commands::queue(
                            state.clone(),
                            app_handle.clone(),
                            game,
                            achievement_commands::Trigger::Started,
                        );
                    }
                    for game in updates.finished {
                        achievement_commands::queue(
                            state.clone(),
                            app_handle.clone(),
                            game,
                            achievement_commands::Trigger::Finished,
                        );
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            update::update_info,
            #[cfg(windows)]
            update::update_open,
            #[cfg(windows)]
            update::update_check,
            #[cfg(windows)]
            update::update_cancel,
            #[cfg(windows)]
            update::update_progress,
            #[cfg(windows)]
            update::update_download,
            #[cfg(windows)]
            update::update_discard,
            #[cfg(windows)]
            update::update_resume,
            #[cfg(windows)]
            update::update_confirm,
            #[cfg(windows)]
            update::update_install,
            bootstrap,
            select_game,
            set_favorite,
            save_settings,
            preference_defaults,
            reset_preferences,
            appearance::appearance_save,
            appearance::atmosphere_save,
            appearance::atmosphere_library,
            appearance::atmosphere_export,
            appearance::appearance_palette,
            appearance::appearance_video,
            audio::audio_config,
            audio::audio_save,
            audio::audio_save_settings,
            audio::audio_save_game,
            audio::audio_pick,
            audio::audio_scene,
            audio::audio_window_covered,
            audio::audio_cue,
            windows_startup::windows_startup,
            audio::audio_status,
            soundtrack_catalog::soundtrack_find,
            soundtrack_catalog::soundtrack_album,
            soundtrack_catalog::soundtrack_health,
            soundtrack_catalog::soundtrack_cancel,
            soundtrack_catalog::soundtrack_open,
            soundtrack_transfer::soundtrack_preview,
            soundtrack_transfer::soundtrack_stop_preview,
            soundtrack_transfer::soundtrack_download,
            soundtrack_transfer::soundtrack_progress,
            soundtrack_library::music_library,
            soundtrack_library::music_provider_settings,
            soundtrack_library::music_assign,
            soundtrack_library::music_remove,
            soundtrack_library::music_folder,
            soundtrack_library::music_preview,
            imports::scan_steam,
            imports::import_artwork,
            imports::import_steam,
            imports::import_preferences,
            imports::ignore_steam,
            library_commands::change_library,
            library_commands::launch_game,
            game_launch::begin_game_launch,
            game_launch::game_launch_status,
            game_launch::cancel_game_wait,
            game_launch::session_recap,
            game_launch::pending_recaps,
            game_launch::dismiss_recap,
            game_launch::session_history,
            statistics::statistics_origin,
            statistics::statistics_activity,
            statistics::statistics_history,
            statistics::statistics_earned,
            library_commands::read_game_file,
            library_commands::pick_library_path,
            library_commands::transfer_library,
            art_commands::art_key_status,
            art_commands::art_set_key,
            art_commands::art_test_key,
            art_commands::art_search,
            art_commands::art_gallery,
            art_commands::art_cancel,
            art_commands::art_bind,
            art_commands::art_apply,
            art_commands::art_recommend,
            art_commands::art_pick_local,
            art_commands::art_remove,
            art_commands::art_clean,
            achievement_commands::achievement_overview,
            achievement_commands::achievement_detail,
            achievement_commands::achievement_stats,
            achievement_commands::achievement_preview,
            achievement_commands::achievement_preferences,
            achievement_commands::achievement_connection,
            achievement_commands::open_steam_api_key_page,
            achievement_commands::achievement_connect,
            achievement_commands::achievement_change,
            achievement_commands::achievement_candidates,
            achievement_commands::achievement_refresh,
            achievement_commands::achievement_infer,
            achievement_commands::achievement_icon,
            achievement_commands::achievement_pick_icon
        ])
        .build(tauri::generate_context!())
        .expect("Lumora could not initialize the desktop runtime")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<AppState>().audio.flush();
            }
        });
}
