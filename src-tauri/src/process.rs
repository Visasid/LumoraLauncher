use crate::{
    db::{Database, Result},
    library::{approved_uri, exe_path, text_error, GameInput, LaunchKind},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
    process::{Child, Command},
    time::{SystemTime, UNIX_EPOCH},
};
use sysinfo::{Process, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
struct Identity {
    pid: u32,
    born: u64,
}

impl Identity {
    fn current(p: &Process) -> Self {
        Self {
            pid: p.pid().as_u32(),
            born: p.start_time(),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Tracking {
    root: Option<Identity>,
    root_pid: Option<u32>,
    expected: Option<String>,
    existing: HashSet<Identity>,
    known: HashSet<Identity>,
    requested: u64,
    seen: Option<u64>,
    #[serde(default = "default_timeout")]
    timeout: u64,
}

fn default_timeout() -> u64 {
    60
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy();
    let value = value.strip_prefix(r"\\?\").unwrap_or(&value);
    if let Some(unc) = value.strip_prefix("UNC\\") {
        return format!(r"\\{}", unc.to_lowercase());
    }
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value.into()
    }
}

pub struct Monitor {
    system: System,
    starting: HashMap<i64, Child>,
    failures: VecDeque<(i64, String, String)>,
}
#[derive(Default)]
pub struct Updates {
    pub changed: bool,
    pub started: Vec<String>,
    pub finished: Vec<String>,
}
impl Monitor {
    pub fn new() -> Result<Self> {
        Ok(Self {
            system: System::new().map_err(text_error)?,
            starting: HashMap::new(),
            failures: VecDeque::new(),
        })
    }
    pub fn failure(&self, session: i64, game: &str) -> Option<String> {
        self.failures
            .iter()
            .find(|(id, key, _)| *id == session && key == game)
            .map(|(_, _, message)| message.clone())
    }

    pub fn forget_wait(&mut self, id: i64) {
        // Dropping the handle does not terminate the external process.
        self.starting.remove(&id);
    }

    fn refresh(&mut self, paths: bool) {
        let kind = ProcessRefreshKind::nothing().with_exe(if paths {
            UpdateKind::OnlyIfNotSet
        } else {
            UpdateKind::Never
        });
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    }

    pub fn launch(&mut self, db: &Database, id: &str) -> Result<bool> {
        self.start(db, id, default_timeout(), false)
            .map(|id| id.is_some())
    }

    pub fn start(
        &mut self,
        db: &Database,
        id: &str,
        timeout: u64,
        recap: bool,
    ) -> Result<Option<i64>> {
        let input = db.game_to_launch(id)?;
        let active: bool = db
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE game_id=?1 AND status='active')",
                [id],
                |r| r.get(0),
            )
            .map_err(text_error)?;
        if active {
            return Err("Эта игра уже отслеживается.".into());
        }
        let expected = if input.tracking_path.is_empty() {
            None
        } else {
            Some(path_key(&exe_path(&input.tracking_path)?))
        };
        if input.kind == LaunchKind::Uri && expected.is_none() {
            open_store(&input.target)?;
            return Ok(None);
        }
        let baseline = recap
            .then(|| crate::game_launch::Baseline::read(db, id))
            .transpose()?;
        self.refresh(expected.is_some());
        let existing = self
            .system
            .processes()
            .values()
            .filter(|p| {
                expected
                    .as_ref()
                    .is_some_and(|path| p.exe().is_some_and(|exe| path_key(exe) == *path))
            })
            .map(Identity::current)
            .collect();
        let mut track = Tracking {
            root: None,
            root_pid: None,
            expected,
            existing,
            known: HashSet::new(),
            requested: now(),
            seen: None,
            timeout,
        };
        let child = if input.kind == LaunchKind::Exe {
            let mut child = spawn_exe(&input)?;
            if let Ok(Some(exit)) = child.try_wait() {
                if !exit.success() {
                    return Err(format!("Процесс завершился сразу после запуска ({exit})."));
                }
            }
            track.root_pid = Some(child.id());
            self.refresh(false);
            track.root = self
                .system
                .processes()
                .values()
                .find(|p| p.pid().as_u32() == child.id())
                .map(Identity::current);
            // The child handle was obtained from CreateProcess even if it exited before the first sample.
            if track.expected.is_none() && !recap {
                track.seen = Some(now());
            }
            (recap && track.expected.is_none()).then_some(child)
        } else {
            open_store(&input.target)?;
            None
        };
        let details = serde_json::to_string(&track).map_err(text_error)?;
        let tx = db.connection.unchecked_transaction().map_err(text_error)?;
        tx.execute("INSERT INTO sessions(game_id,started_at,seen_at,process_identity) VALUES(?1,datetime(?2,'unixepoch'),datetime(?3,'unixepoch'),?4)",
            params![id,track.requested as i64,track.seen.map(|s| s as i64),details]).map_err(text_error)?;
        let session_id = tx.last_insert_rowid();
        if let Some(baseline) = baseline {
            baseline.insert(&tx, session_id)?;
        }
        tx.commit().map_err(text_error)?;
        self.failures.retain(|(key, _, _)| *key != session_id);
        if let Some(child) = child {
            self.starting.insert(session_id, child);
        }
        Ok(Some(session_id))
    }

    pub fn poll(&mut self, db: &Database, recovering: bool) -> Result<bool> {
        self.poll_updates(db, recovering)
            .map(|updates| updates.changed)
    }

    pub fn poll_updates(&mut self, db: &Database, recovering: bool) -> Result<Updates> {
        let mut query = db
            .connection
            .prepare("SELECT id,process_identity,game_id FROM sessions WHERE status='active'")
            .map_err(text_error)?;
        let sessions = query
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(text_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(text_error)?;
        if sessions.is_empty() {
            return Ok(Updates::default());
        }
        let tracks = sessions
            .into_iter()
            .map(|(id, json, game)| serde_json::from_str::<Tracking>(&json).map(|t| (id, t, game)))
            .collect::<serde_json::Result<Vec<_>>>()
            .map_err(text_error)?;
        self.refresh(tracks.iter().any(|(_, t, _)| t.expected.is_some()));
        let time = now();
        let mut updates = Updates::default();
        for (id, mut track, game) in tracks {
            let prior_seen = track.seen;
            let alive = track.observe(&self.system, recovering);
            if !alive && prior_seen.is_none() {
                let exit = self
                    .starting
                    .get_mut(&id)
                    .and_then(|child| child.try_wait().ok().flatten());
                if let Some(exit) = exit {
                    db.connection
                        .execute("DELETE FROM sessions WHERE id=?1", [id])
                        .map_err(text_error)?;
                    self.forget_wait(id);
                    if self.failures.len() >= 32 {
                        self.failures.pop_front();
                    }
                    self.failures.push_back((id, game, format!(
                        "Процесс завершился до подтверждения запуска ({exit}). Если используется отдельный лаунчер, укажите EXE самой игры."
                    )));
                    updates.changed = true;
                    continue;
                }
            }
            let continuing = alive && (!recovering || prior_seen.is_some());
            if continuing {
                track.seen = Some(time);
                let first = prior_seen.is_none();
                db.connection.execute("UPDATE sessions SET started_at=CASE WHEN ?2 THEN datetime(?3,'unixepoch') ELSE started_at END,seen_at=datetime(?3,'unixepoch'), duration_seconds=CASE WHEN ?2 THEN 0 ELSE MAX(0,?3-unixepoch(started_at)) END,process_identity=?4 WHERE id=?1",
                    params![id,first,time as i64,serde_json::to_string(&track).map_err(text_error)?]).map_err(text_error)?;
                if first {
                    self.forget_wait(id);
                    updates.changed = true;
                    updates.started.push(game);
                }
            } else if recovering
                || time.saturating_sub(prior_seen.unwrap_or(track.requested))
                    >= if prior_seen.is_some() {
                        3
                    } else {
                        track.timeout
                    }
            {
                if prior_seen.is_some() {
                    db.connection
                        .execute(
                            "UPDATE sessions SET ended_at=seen_at,status=?2 WHERE id=?1",
                            params![
                                id,
                                if recovering {
                                    "interrupted"
                                } else {
                                    "completed"
                                }
                            ],
                        )
                        .map_err(text_error)?;
                    if !recovering {
                        let _ = crate::game_launch::capture_awards(db, &game, Some(id));
                        updates.finished.push(game);
                    }
                } else {
                    db.connection
                        .execute("DELETE FROM sessions WHERE id=?1", [id])
                        .map_err(text_error)?;
                    self.forget_wait(id);
                }
                updates.changed = true;
            }
        }
        Ok(updates)
    }
}

impl Tracking {
    fn observe(&mut self, system: &System, recovering: bool) -> bool {
        if let Some(expected) = &self.expected {
            return system.processes().values().any(|p| {
                let identity = Identity::current(p);
                !self.existing.contains(&identity)
                    && (!recovering || self.known.contains(&identity))
                    && p.exe().is_some_and(|exe| path_key(exe) == *expected)
                    && {
                        self.known.insert(identity);
                        true
                    }
            });
        }
        let mut live: HashSet<_> = system.processes().values().map(Identity::current).collect();
        if let Some(root) = self.root {
            self.known.insert(root);
        }
        if !recovering {
            // Windows retains the parent PID on surviving children even after their parent exits.
            let mut parents: std::collections::HashMap<_, _> = self
                .known
                .iter()
                .filter(|id| {
                    !live
                        .iter()
                        .any(|current| current.pid == id.pid && current.born != id.born)
                })
                .map(|id| (id.pid, id.born))
                .collect();
            if self.root.is_none() && now().saturating_sub(self.requested) <= 3 {
                if let Some(pid) = self.root_pid {
                    parents.entry(pid).or_insert(self.requested);
                }
            }
            loop {
                let mut added = false;
                for p in system.processes().values() {
                    let id = Identity::current(p);
                    if id.born > 0
                        && p.parent()
                            .and_then(|parent| parents.get(&parent.as_u32()))
                            .is_some_and(|born| id.born >= *born)
                        && self.known.insert(id)
                    {
                        parents.insert(id.pid, id.born);
                        added = true;
                    }
                }
                if !added {
                    break;
                }
            }
        }
        live.retain(|id| self.known.contains(id));
        !live.is_empty()
    }
}

fn spawn_exe(input: &GameInput) -> Result<std::process::Child> {
    let path = exe_path(&input.target)?;
    let directory = if input.directory.is_empty() {
        path.parent().ok_or("У файла нет рабочей папки.")?
    } else {
        Path::new(&input.directory)
    };
    if !directory.is_dir() {
        return Err(format!("Рабочая папка недоступна: {}", directory.display()));
    }
    Command::new(&path)
        .args(&input.arguments)
        .current_dir(directory)
        .spawn()
        .map_err(text_error)
}

#[cfg(windows)]
fn open_store(uri: &str) -> Result<()> {
    if !approved_uri(uri) {
        return Err("Ссылка запуска недопустима.".into());
    }
    let code = shell_open(uri)?;
    if code <= 32 {
        let hint = match code {
            2 | 3 | 31 => "Проверьте, установлен ли клиент магазина и привязана ли к нему ссылка.",
            5 => "Windows отказала в доступе.",
            _ => "Проверьте установку и состояние клиента магазина.",
        };
        return Err(format!("Windows не открыла ссылку запуска (код {code}). {hint}"));
    }
    Ok(())
}

pub(crate) fn open_browser(target: &str) -> Result<()> {
    #[cfg(windows)]
    {
        if shell_open(target)? > 32 { Ok(()) }
        else { Err("Windows не удалось открыть эту страницу или папку.".into()) }
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Открытие поддерживается только в Windows.".into())
    }
}

#[cfg(windows)]
fn shell_open(target: &str) -> Result<isize> {
    use windows::{
        core::{w, PCWSTR},
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };
    with_com(|| {
        let uri: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
        // SAFETY: UTF-16 input is null-terminated and valid until the call returns.
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(uri.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        Ok(result.0 as isize)
    })
}
#[cfg(not(windows))]
fn open_store(_: &str) -> Result<()> {
    Err("Ссылки магазина поддерживаются только в Windows.".into())
}

#[cfg(windows)]
fn with_com<T>(run: impl FnOnce() -> Result<T>) -> Result<T> {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    // SAFETY: initializes COM for this worker thread. Apartment guard balances successful calls.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .map_err(text_error)?;
    let _apartment = Apartment;
    run()
}

#[cfg(windows)]
pub(crate) fn resolve_shortcut(path: &Path) -> Result<(String, Vec<String>, String)> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::{Interface, PCWSTR},
        Win32::{
            Foundation::{LocalFree, HLOCAL},
            System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ},
            UI::Shell::{CommandLineToArgvW, IShellLinkW, ShellLink},
        },
    };
    if !path.is_absolute() {
        return Err("Укажите полный путь к ярлыку.".into());
    }
    with_com(|| {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut target = vec![0; 32768];
        let mut args = vec![0; 32768];
        let mut folder = vec![0; 32768];
        fn string(v: &[u16]) -> String {
            String::from_utf16_lossy(&v[..v.iter().position(|x| *x == 0).unwrap_or(v.len())])
        }
        // SAFETY: COM is initialized and buffers remain valid for all calls.
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(text_error)?;
            link.cast::<IPersistFile>()
                .map_err(text_error)?
                .Load(PCWSTR(wide.as_ptr()), STGM_READ)
                .map_err(text_error)?;
            link.GetPath(&mut target, std::ptr::null_mut(), 0)
                .map_err(text_error)?;
            link.GetArguments(&mut args).map_err(text_error)?;
            link.GetWorkingDirectory(&mut folder).map_err(text_error)?;
            let command: Vec<u16> = format!("lumora {}", string(&args))
                .encode_utf16()
                .chain(Some(0))
                .collect();
            let mut count = 0;
            let items = CommandLineToArgvW(PCWSTR(command.as_ptr()), &mut count);
            if items.is_null() {
                return Err("Не удалось прочитать аргументы ярлыка.".into());
            }
            let parsed = std::slice::from_raw_parts(items, count as usize)
                .iter()
                .skip(1)
                .map(|arg| arg.to_string())
                .collect::<std::result::Result<Vec<_>, _>>();
            let _ = LocalFree(Some(HLOCAL(items.cast())));
            Ok((
                string(&target),
                parsed.map_err(text_error)?,
                string(&folder),
            ))
        }
    })
}
#[cfg(not(windows))]
pub(crate) fn resolve_shortcut(_: &Path) -> Result<(String, Vec<String>, String)> {
    Err("Ярлыки LNK поддерживаются только в Windows.".into())
}

#[cfg(windows)]
pub struct Instance(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Instance {
    pub fn acquire() -> Result<Option<Self>> {
        use windows::{
            core::w,
            Win32::{
                Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
                System::Threading::CreateMutexW,
            },
        };
        // Keep one monitor per interactive Windows session.
        let instance = Self(
            unsafe { CreateMutexW(None, false, w!("Local\\LumoraLauncher-5f055347")) }
                .map_err(text_error)?,
        );
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            Ok(None)
        } else {
            Ok(Some(instance))
        }
    }
}
#[cfg(windows)]
impl Drop for Instance {
    fn drop(&mut self) {
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(self.0) };
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::library::GameInput;

    fn ping() -> std::path::PathBuf {
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("PING.EXE")
    }
    fn game(target: &Path, args: Vec<String>) -> GameInput {
        GameInput {
            title: "Lumora test".into(),
            description: String::new(),
            genre: String::new(),
            kind: LaunchKind::Exe,
            target: target.to_string_lossy().into_owned(),
            arguments: args,
            directory: String::new(),
            tracking_path: String::new(),
        }
    }
    #[test]
    fn child_fixture() {
        if !std::env::args().any(|arg| arg == "process::tests::child_fixture") {
            return;
        }
        let _child = Command::new(ping())
            .args(["-n", "5", "127.0.0.1"])
            .spawn()
            .unwrap();
    }
    #[test]
    fn resumes_live_child_then_finishes_without_the_launcher() {
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let exe = std::env::current_exe().unwrap();
        let id = db
            .save_game(
                None,
                game(
                    &exe,
                    vec!["--exact".into(), "process::tests::child_fixture".into()],
                ),
            )
            .unwrap();
        let mut monitor = Monitor::new().unwrap();
        assert!(monitor.launch(&db, &id).unwrap());
        assert!(monitor.launch(&db, &id).is_err());
        std::thread::sleep(std::time::Duration::from_millis(850));
        monitor.poll(&db, false).unwrap();
        let mut resumed = Monitor::new().unwrap();
        resumed.poll(&db, true).unwrap();
        assert_eq!(
            db.library().unwrap().sessions[0].status,
            "active",
            "live descendant should resume after launcher exits"
        );
        for _ in 0..18 {
            std::thread::sleep(std::time::Duration::from_millis(500));
            resumed.poll(&db, false).unwrap();
            if db.library().unwrap().sessions.is_empty() {
                break;
            }
        }
        let (status, ended): (String, bool) = db
            .connection
            .query_row(
                "SELECT status,ended_at IS NOT NULL FROM sessions WHERE game_id=?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "completed");
        assert!(ended);
    }
    #[test]
    fn reads_real_windows_shortcut_arguments_and_folder() {
        use std::os::windows::ffi::OsStrExt;
        use windows::{
            core::{w, Interface, PCWSTR},
            Win32::{
                System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER},
                UI::Shell::{IShellLinkW, ShellLink},
            },
        };
        let file = std::env::temp_dir().join(format!("lumora-{}.lnk", uuid::Uuid::new_v4()));
        let target = ping();
        let folder = target.parent().unwrap();
        let path_w: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
        let target_w: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        let folder_w: Vec<u16> = folder.as_os_str().encode_wide().chain(Some(0)).collect();
        with_com(|| unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(text_error)?;
            link.SetPath(PCWSTR(target_w.as_ptr()))
                .map_err(text_error)?;
            link.SetArguments(w!("-n \"2\" \"127.0.0.1\""))
                .map_err(text_error)?;
            link.SetWorkingDirectory(PCWSTR(folder_w.as_ptr()))
                .map_err(text_error)?;
            link.cast::<IPersistFile>()
                .map_err(text_error)?
                .Save(PCWSTR(path_w.as_ptr()), true)
                .map_err(text_error)
        })
        .unwrap();
        let parsed = crate::library::from_path(&file);
        std::fs::remove_file(&file).unwrap();
        let input = parsed.unwrap();
        assert_eq!(input.arguments, ["-n", "2", "127.0.0.1"]);
        assert_eq!(
            path_key(&exe_path(&input.target).unwrap()),
            path_key(&target)
        );
        assert_eq!(path_key(Path::new(&input.directory)), path_key(folder));
    }

    #[test]
    fn rejects_other_protocol_commands() {
        assert!(approved_uri("steam://rungameid/123"));
        assert!(approved_uri(
            "com.epicgames.launcher://apps/foo:bar?action=launch&silent=true"
        ));
        assert!(!approved_uri("steam://open/console"));
        assert!(!approved_uri("steam://rungameid/24?run=bad"));
        assert!(!approved_uri("file:///C:/Windows"));
    }
}
