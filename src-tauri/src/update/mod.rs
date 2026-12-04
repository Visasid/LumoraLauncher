mod release;
mod windows;
pub use windows::apply_mode;

use crate::{with_database, AppState};
use release::{current, err, Candidate, Manifest, Trust, MANIFEST_LIMIT};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;
use windows::Files;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    phase: &'static str,
    received: u64,
    total: u64,
    bytes_per_second: u64,
}

impl Progress {
    fn stage(phase: &'static str) -> Self {
        Self {
            phase,
            received: 0,
            total: 0,
            bytes_per_second: 0,
        }
    }
}

#[derive(Default)]
struct Activity {
    checking: bool,
    preparing: bool,
    checked_at: Option<u64>,
    query: Option<(bool, Option<String>)>,
    retry_at: u64,
    candidate: Option<Candidate>,
    ready: Option<Arc<Files>>,
    cancel: Option<Arc<tokio::sync::Notify>>,
    progress: Option<Progress>,
}

#[derive(Clone, Default)]
pub struct Runtime {
    activity: Arc<Mutex<Activity>>,
    pub installing: Arc<AtomicBool>,
    confirmed: Arc<AtomicBool>,
}

impl Runtime {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Activity>, String> {
        self.activity.lock().map_err(err)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    version: &'static str,
    commit: Option<&'static str>,
    build_date: Option<&'static str>,
    releases: Option<String>,
}

#[tauri::command]
pub fn update_info() -> Info {
    Info {
        version: env!("CARGO_PKG_VERSION"),
        commit: option_env!("LUMORA_BUILD_COMMIT"),
        build_date: option_env!("LUMORA_BUILD_DATE"),
        releases: Trust::configured().map(|trust| trust.releases_url()),
    }
}

#[tauri::command]
pub fn update_open(version: Option<String>) -> Result<(), String> {
    let trust = Trust::configured().ok_or("Источник обновлений не настроен.")?;
    let url = match version {
        Some(value) => {
            let version = release::parse(&value).ok_or("Некорректный номер версии.")?;
            format!("{}/tag/v{version}", trust.releases_url())
        }
        None => trust.releases_url(),
    };
    crate::process::open_browser(&url)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "status", content = "update")]
pub enum Check {
    Busy,
    Unconfigured,
    Current { checked_at: u64 },
    Found { checked_at: u64, manifest: Manifest },
}

#[tauri::command]
pub async fn update_check(
    state: tauri::State<'_, AppState>,
    beta: bool,
    skipped: Option<String>,
) -> Result<Check, String> {
    let Some(trust) = Trust::configured() else {
        return Ok(Check::Unconfigured);
    };
    let runtime = &state.updates;
    let query = (beta, skipped.filter(|value| value.len() <= 64));
    let now = release::seconds();
    {
        let mut activity = runtime.lock()?;
        if activity.checking || activity.cancel.is_some() || activity.ready.is_some() {
            return Ok(Check::Busy);
        }
        if activity.retry_at > now {
            return Err(format!(
                "Повторная проверка доступна через {} с.",
                activity.retry_at - now
            ));
        }
        if activity.query.as_ref() == Some(&query) {
            if let Some(checked_at) = activity
                .checked_at
                .filter(|at| now.saturating_sub(*at) < 180)
            {
                return Ok(check_result(checked_at, activity.candidate.as_ref()));
            }
        }
        activity.checking = true;
        activity.candidate = None;
    }
    let result = async {
        let client = release::client()?;
        release::discover(&client, &trust, query.0, query.1.clone()).await
    }
    .await;
    let mut activity = runtime.lock()?;
    activity.checking = false;
    match result {
        Ok(candidate) => {
            let checked = release::seconds();
            let result = check_result(checked, candidate.as_ref());
            activity.checked_at = Some(checked);
            activity.candidate = candidate;
            activity.query = Some(query);
            Ok(result)
        }
        Err(error) => {
            activity.query = None;
            activity.retry_at = release::seconds().saturating_add(error.retry_after);
            Err(error.message)
        }
    }
}

fn check_result(checked_at: u64, candidate: Option<&Candidate>) -> Check {
    match candidate {
        Some(candidate) => Check::Found {
            checked_at,
            manifest: candidate.manifest.clone(),
        },
        None => Check::Current { checked_at },
    }
}

#[tauri::command]
pub fn update_cancel(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if let Some(cancel) = &state.updates.lock()?.cancel {
        cancel.notify_one();
    }
    Ok(())
}

#[tauri::command]
pub fn update_progress(state: tauri::State<'_, AppState>) -> Result<Option<Progress>, String> {
    Ok(state.updates.lock()?.progress.clone())
}

#[tauri::command]
pub async fn update_download(
    state: tauri::State<'_, AppState>,
    version: String,
) -> Result<bool, String> {
    let runtime = &state.updates;
    let files = Arc::new(Files::for_current(Uuid::new_v4())?);
    let cancel = Arc::new(tokio::sync::Notify::new());
    let candidate = {
        let mut activity = runtime.lock()?;
        if activity.checking || activity.cancel.is_some() || activity.ready.is_some() {
            return Err("Операция обновления уже выполняется.".into());
        }
        let candidate = activity
            .candidate
            .clone()
            .filter(|candidate| candidate.manifest.version == version)
            .ok_or("Сначала проверьте наличие обновления.")?;
        activity.cancel = Some(cancel.clone());
        activity.progress = Some(Progress {
            total: candidate.manifest.size,
            ..Progress::stage("download")
        });
        candidate
    };
    let mut created = false;
    let result = async {
        let target_bytes = fs::metadata(&files.target).map_err(err)?.len();
        windows::free_space(files.target.parent().unwrap(), candidate.manifest.size + target_bytes + 2 * 1024 * 1024)?;
        fs::create_dir(&files.root).map_err(|e| format!("Не удалось создать папку рядом с Lumora. Для этой папки доступно ручное обновление. {e}"))?;
        created = true;
        download(runtime, &files, &candidate, &cancel).await
    }.await;
    let mut activity = runtime.lock()?;
    activity.cancel = None;
    activity.progress = None;
    match result {
        Ok(true) => {
            activity.ready = Some(files);
            Ok(true)
        }
        result => {
            if created {
                files.discard_download();
            }
            result
        }
    }
}

async fn download(
    runtime: &Runtime,
    files: &Arc<Files>,
    candidate: &Candidate,
    cancel: &tokio::sync::Notify,
) -> Result<bool, String> {
    let client = release::client()?;
    let mut response = tokio::select! {
        _ = cancel.notified() => return Ok(false),
        result = release::response(client.get(&candidate.manifest.url)) => result.map_err(|e| e.message)?,
    };
    let total = candidate.manifest.size;
    if response.content_length().is_some_and(|size| size != total) {
        return Err("Размер файла отличается от подписанного манифеста.".into());
    }

    let mut file = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(files.next())
        .await
        .map_err(err)?;
    let mut received = 0;
    let start = Instant::now();
    loop {
        let chunk = tokio::select! {
            _ = cancel.notified() => return Ok(false),
            result = response.chunk() => result.map_err(|_| "Загрузка прервалась. Повторите попытку.")?,
        };
        let Some(chunk) = chunk else {
            break;
        };
        received += chunk.len() as u64;
        if received > total {
            return Err("Получено больше данных, чем указано в манифесте.".into());
        }
        file.write_all(&chunk).await.map_err(err)?;
        runtime.lock()?.progress = Some(Progress {
            phase: "download",
            total,
            received,
            bytes_per_second: (received as f64 / start.elapsed().as_secs_f64().max(0.1)) as u64,
        });
    }
    file.sync_all().await.map_err(err)?;
    drop(file);
    runtime.lock()?.progress = Some(Progress {
        total,
        received,
        ..Progress::stage("verify")
    });
    let files = files.clone();
    let candidate = candidate.clone();
    tauri::async_runtime::spawn_blocking(move || {
        candidate.manifest.verify_file(&files.next())?;
        files.write("latest.json", &candidate.envelope)?;
        Ok(true)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn update_discard(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut activity = state.updates.lock()?;
    if activity.preparing {
        return Err("Установка уже началась.".into());
    }
    if let Some(files) = activity.ready.take() {
        files.discard_download();
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resume {
    page: Page,
    gamepad: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Page {
    Home,
    Library,
    Collections,
    Stats,
    Settings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Startup {
    resume: Resume,
    manifest: Option<Manifest>,
    failure: Option<String>,
}

#[tauri::command]
pub fn update_resume(state: tauri::State<'_, AppState>) -> Result<Option<Startup>, String> {
    if state.updates.confirmed.load(Ordering::Acquire) {
        return Ok(None);
    }
    resume_from_args()
}

fn resume_from_args() -> Result<Option<Startup>, String> {
    let mut args = std::env::args_os().skip(1);
    let action = args.next();
    let Some(action) = action.as_ref().and_then(|value| value.to_str()) else {
        return Ok(None);
    };
    if !matches!(action, "--lumora-updated" | "--lumora-recovered") {
        return Ok(None);
    }
    let ticket = args
        .next()
        .and_then(|value| Uuid::parse_str(&value.to_string_lossy()).ok())
        .ok_or("Не удалось восстановить состояние окна после обновления.")?;
    let files = Files::for_current(ticket)?;
    let resume = serde_json::from_slice(&files.read("resume.json", 1024)?).map_err(err)?;
    let (manifest, failure) = if action == "--lumora-updated" {
        let trust = Trust::configured().ok_or("Эта сборка не содержит настройки обновлений.")?;
        let manifest = Manifest::verify(&files.read("latest.json", MANIFEST_LIMIT)?, &trust)?;
        if manifest.version != current().to_string() || manifest.schema != crate::db::SCHEMA_VERSION
        {
            return Err("Новая версия Lumora не соответствует манифесту установки.".into());
        }
        (Some(manifest), None)
    } else {
        (
            None,
            Some(String::from_utf8(files.read("failure.txt", 64 * 1024)?).map_err(err)?),
        )
    };
    Ok(Some(Startup {
        resume,
        manifest,
        failure,
    }))
}

#[tauri::command]
pub async fn update_confirm(state: tauri::State<'_, AppState>) -> Result<(), String> {
    if state.updates.confirmed.load(Ordering::Acquire) {
        return Ok(());
    }
    let Some(startup) = resume_from_args()? else {
        return Ok(());
    };
    let ticket = std::env::args_os()
        .nth(2)
        .and_then(|arg| Uuid::parse_str(&arg.to_string_lossy()).ok())
        .ok_or("Не удалось подтвердить перезапуск.")?;
    let files = Files::for_current(ticket)?;
    with_database(state.inner().clone(), |db| db.bootstrap().map(|_| ())).await?;
    if !state.updates.confirmed.swap(true, Ordering::AcqRel) {
        if startup.manifest.is_some() {
            if let Err(error) = files.write("ready", b"") {
                state.updates.confirmed.store(false, Ordering::Release);
                return Err(error);
            }
        }
        windows::cleanup(files);
    }
    Ok(())
}

#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    resume: Resume,
) -> Result<(), String> {
    let runtime = state.updates.clone();
    let (files, candidate) = {
        let mut activity = runtime.lock()?;
        if activity.preparing {
            return Err("Установка уже началась.".into());
        }
        let files = activity
            .ready
            .clone()
            .ok_or("Сначала скачайте обновление.")?;
        let candidate = activity
            .candidate
            .clone()
            .ok_or("Отсутствует проверенный манифест обновления.")?;
        activity.preparing = true;
        (files, candidate)
    };
    let directory = state.directory.clone();
    let gate = runtime.installing.clone();
    let monitor = state.monitor.clone();
    let result = with_database(state.inner().clone(), move |db| {
        let _monitor = monitor.lock().map_err(err)?;
        let active: bool = db
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE status='active')",
                [],
                |row| row.get(0),
            )
            .map_err(err)?;
        if active {
            return Err("Обновление можно установить после завершения игры.".into());
        }
        let trust = Trust::configured().ok_or("Источник обновлений не настроен.")?;
        let manifest = Manifest::verify(&candidate.envelope, &trust)?;
        manifest.check_upgrade(&current())?;
        manifest.verify_file(&files.next())?;
        if manifest.schema > crate::db::SCHEMA_VERSION {
            let backups = directory.join("update-backups");
            fs::create_dir_all(&backups).map_err(err)?;
            let path = backups.join(format!(
                "before-{}-{}.sqlite3",
                manifest.version, files.ticket
            ));
            let mut snapshot = rusqlite::Connection::open(&path).map_err(err)?;
            let backup =
                rusqlite::backup::Backup::new(&db.connection, &mut snapshot).map_err(err)?;
            backup
                .run_to_completion(64, Duration::from_millis(20), None)
                .map_err(err)?;
        }
        windows::start_helper(&files, &resume)?;
        gate.store(true, Ordering::Release);
        Ok(())
    })
    .await;
    if result.is_err() {
        runtime.lock()?.preparing = false;
        return result;
    }

    app.exit(0);
    Ok(())
}
