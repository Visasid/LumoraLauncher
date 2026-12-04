use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    process::{Child, Command},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{CloseHandle, WAIT_OBJECT_0},
        Security::Cryptography::{
            BCryptDestroyKey, BCryptImportKeyPair, BCryptVerifySignature, BCRYPT_ECCPUBLIC_BLOB,
            BCRYPT_ECDSA_P256_ALG_HANDLE, BCRYPT_ECDSA_PUBLIC_P256_MAGIC, BCRYPT_FLAGS,
            BCRYPT_KEY_HANDLE,
        },
        Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetFileVersionInfoSizeW, GetFileVersionInfoW, ReplaceFileW,
            VerQueryValueW, REPLACE_FILE_FLAGS,
        },
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR},
    },
};

use super::{
    release::{err, hash_file, Manifest, Trust, MANIFEST_LIMIT},
    Resume,
};

const RETRY: Duration = Duration::from_millis(150);
const REPARSE_POINT: u32 = 0x400;
const OPEN_REPARSE_POINT: u32 = 0x0020_0000;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

pub fn verify_signature(key: &[u8], payload: &[u8], signature: &[u8]) -> bool {
    use sha2::{Digest, Sha256};
    if key.len() != 64 || signature.len() != 64 {
        return false;
    }
    let mut blob = Vec::with_capacity(72);
    blob.extend_from_slice(&BCRYPT_ECDSA_PUBLIC_P256_MAGIC.to_le_bytes());
    blob.extend_from_slice(&32_u32.to_le_bytes());
    blob.extend_from_slice(key);
    let mut handle = BCRYPT_KEY_HANDLE::default();
    unsafe {
        if BCryptImportKeyPair(
            BCRYPT_ECDSA_P256_ALG_HANDLE,
            None,
            BCRYPT_ECCPUBLIC_BLOB,
            &mut handle,
            &blob,
            0,
        )
        .is_err()
        {
            return false;
        }
        let result = BCryptVerifySignature(
            handle,
            None,
            &Sha256::digest(payload),
            signature,
            BCRYPT_FLAGS(0),
        )
        .is_ok();
        let _ = BCryptDestroyKey(handle);
        result
    }
}

pub fn open_regular(path: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .map_err(err)?;
    let meta = file.metadata().map_err(err)?;
    if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 {
        return Err("Путь обновления не является обычным файлом.".into());
    }
    Ok(file)
}

fn verify_directory(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(err)?;
    if !meta.is_dir() || meta.file_attributes() & REPARSE_POINT != 0 {
        return Err("Недопустимая временная папка обновления.".into());
    }
    Ok(())
}

fn version_value(data: &[u8], query: PCWSTR) -> Option<String> {
    let mut value = std::ptr::null_mut();
    let mut count = 0;
    unsafe {
        if !VerQueryValueW(data.as_ptr().cast(), query, &mut value, &mut count).as_bool()
            || count == 0
            || value.is_null()
        {
            return None;
        }
        String::from_utf16(std::slice::from_raw_parts(value.cast(), count as usize - 1)).ok()
    }
}

fn translation(data: &[u8]) -> Option<(u16, u16)> {
    let mut value = std::ptr::null_mut();
    let mut count = 0;
    unsafe {
        if !VerQueryValueW(
            data.as_ptr().cast(),
            w!("\\VarFileInfo\\Translation"),
            &mut value,
            &mut count,
        )
        .as_bool()
            || count < 4
            || value.is_null()
        {
            return None;
        }
        let words = value.cast::<u16>();
        Some((words.read_unaligned(), words.add(1).read_unaligned()))
    }
}

pub fn verify_exe(path: &Path, version: &str) -> Result<(), String> {
    let bad = || "Исполняемый файл не соответствует версии или платформе Lumora.".to_owned();
    let mut file = open_regular(path)?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos).map_err(|_| bad())?;
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    if &dos[..2] != b"MZ" || offset < 64 {
        return Err(bad());
    }
    let mut header = [0; 6];
    file.seek(SeekFrom::Start(offset.into())).map_err(err)?;
    file.read_exact(&mut header).map_err(|_| bad())?;
    let machine = match std::env::consts::ARCH {
        "x86_64" => 0x8664,
        "aarch64" => 0xaa64,
        "x86" => 0x014c,
        _ => return Err(bad()),
    };
    if &header[..4] != b"PE\0\0" || u16::from_le_bytes([header[4], header[5]]) != machine {
        return Err(bad());
    }
    let path = wide(path);
    let size = unsafe { GetFileVersionInfoSizeW(PCWSTR(path.as_ptr()), None) };
    if size == 0 || size > 128 * 1024 {
        return Err(bad());
    }
    let mut data = vec![0; size as usize];
    unsafe { GetFileVersionInfoW(PCWSTR(path.as_ptr()), None, size, data.as_mut_ptr().cast()) }
        .map_err(|_| bad())?;
    let (language, codepage) = translation(&data).ok_or_else(bad)?;
    let value = |name| {
        let query: Vec<_> = format!("\\StringFileInfo\\{language:04x}{codepage:04x}\\{name}")
            .encode_utf16()
            .chain([0])
            .collect();
        version_value(&data, PCWSTR(query.as_ptr()))
    };
    if value("ProductName").as_deref() != Some("Lumora")
        || value("FileVersion").as_deref() != Some(version)
    {
        return Err(bad());
    }
    Ok(())
}

pub fn free_space(directory: &Path, required: u64) -> Result<(), String> {
    let directory = wide(directory);
    let mut available = 0;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(directory.as_ptr()), Some(&mut available), None, None) }
        .map_err(err)?;
    if available < required {
        return Err("На диске с файлом Lumora недостаточно места для обновления.".into());
    }
    Ok(())
}

pub struct Files {
    pub root: PathBuf,
    pub target: PathBuf,
    pub ticket: Uuid,
}

impl Files {
    pub fn from_target(target: PathBuf, ticket: Uuid) -> Result<Self, String> {
        let parent = target
            .parent()
            .ok_or("Не удалось определить папку Lumora.")?;
        let root = parent.join(format!(".lumora-update-{ticket}"));
        Ok(Self {
            root,
            target,
            ticket,
        })
    }

    pub fn for_current(ticket: Uuid) -> Result<Self, String> {
        Self::from_target(
            fs::canonicalize(std::env::current_exe().map_err(err)?).map_err(err)?,
            ticket,
        )
    }

    pub fn helper(&self) -> PathBuf {
        self.root.join("helper.exe")
    }

    pub fn next(&self) -> PathBuf {
        self.root.join("incoming.exe")
    }

    pub fn previous(&self) -> PathBuf {
        self.root.join("previous.exe")
    }

    pub fn read(&self, name: &str, limit: usize) -> Result<Vec<u8>, String> {
        verify_directory(&self.root)?;
        let mut bytes = Vec::new();
        open_regular(&self.root.join(name))?
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if bytes.len() > limit {
            return Err("Служебный файл обновления слишком большой.".into());
        }
        Ok(bytes)
    }

    pub fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        verify_directory(&self.root)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(self.root.join(name))
            .map_err(err)?;
        file.write_all(bytes).map_err(err)?;
        file.sync_all().map_err(err)
    }

    pub fn discard_download(&self) {
        let _ = fs::remove_file(self.next());
        let _ = fs::remove_file(self.root.join("latest.json"));
        let _ = fs::remove_dir(&self.root);
    }
}

fn replace(target: &Path, incoming: &Path, backup: Option<&Path>) -> Result<(), String> {
    let target = wide(target);
    let incoming = wide(incoming);
    let backup = backup.map(wide);
    unsafe {
        ReplaceFileW(
            PCWSTR(target.as_ptr()),
            PCWSTR(incoming.as_ptr()),
            backup
                .as_ref()
                .map_or(PCWSTR::null(), |path| PCWSTR(path.as_ptr())),
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    }
    .map_err(err)
}

pub fn start_helper(files: &Files, resume: &Resume) -> Result<(), String> {
    // Copy through create_new so collisions and links never overwrite existing files.
    let mut source = open_regular(&files.target)?;
    let mut copy = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(files.helper())
        .map_err(err)?;
    let prepared = (|| {
        std::io::copy(&mut source, &mut copy).map_err(err)?;
        copy.sync_all().map_err(err)?;
        drop(copy);
        files.write("resume.json", &serde_json::to_vec(resume).map_err(err)?)?;
        let name = files
            .target
            .file_name()
            .ok_or("Недопустимое имя файла Lumora.")?;
        let mut child = Command::new(files.helper())
            .arg("--apply-update")
            .arg(files.ticket.to_string())
            .arg(std::process::id().to_string())
            .arg(name)
            .current_dir(&files.root)
            .spawn()
            .map_err(err)?;
        let until = Instant::now() + Duration::from_secs(8);
        while Instant::now() < until && child.try_wait().map_err(err)?.is_none() {
            if open_regular(&files.root.join("waiting")).is_ok() {
                return Ok(());
            }
            thread::sleep(RETRY);
        }
        let _ = child.kill();
        let _ = child.wait();
        Err(
            "Не удалось подготовить перезапуск. Проверьте права записи и настройки антивируса."
                .into(),
        )
    })();
    if prepared.is_err() {
        for name in ["helper.exe", "resume.json", "waiting"] {
            let _ = fs::remove_file(files.root.join(name));
        }
    }
    prepared
}

fn wait_for_parent(files: &Files, pid: u32) -> Result<(), String> {
    let parent = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }.map_err(err)?;
    let result = files.write("waiting", b"").and_then(|_| {
        let wait = unsafe { WaitForSingleObject(parent, 30_000) };
        if wait != WAIT_OBJECT_0 {
            return Err("Lumora не завершилась вовремя.".into());
        }
        Ok(())
    });
    let _ = unsafe { CloseHandle(parent) };
    result
}

fn restore(files: &Files, previous_hash: &(u64, String)) -> Result<(), String> {
    if hash_file(&files.target).ok().as_ref() == Some(previous_hash) {
        return Ok(());
    }
    if hash_file(&files.previous()).ok().as_ref() != Some(previous_hash) {
        return Err("Резервная копия EXE недоступна.".into());
    }
    if fs::symlink_metadata(&files.target).is_ok() {
        open_regular(&files.target)?;
        replace(&files.target, &files.previous(), None)
    } else {
        fs::rename(files.previous(), &files.target).map_err(err)
    }
}

fn launch(files: &Files, flag: &str) -> Result<Child, String> {
    Command::new(&files.target)
        .arg(flag)
        .arg(files.ticket.to_string())
        .current_dir(files.target.parent().unwrap())
        .spawn()
        .map_err(err)
}

fn launch_and_confirm(files: &Files) -> Result<(), String> {
    let mut child = launch(files, "--lumora-updated")?;
    let until = Instant::now() + Duration::from_secs(45);
    while Instant::now() < until {
        if open_regular(&files.root.join("ready")).is_ok()
            && child.try_wait().map_err(err)?.is_none()
        {
            return Ok(());
        }
        if child.try_wait().map_err(err)?.is_some() {
            break;
        }
        thread::sleep(RETRY);
    }
    if child.try_wait().map_err(err)?.is_none() {
        child.kill().map_err(err)?;
        child.wait().map_err(err)?;
    }
    Err("Новая версия не подтвердила запуск.".into())
}

fn apply(files: &Files, pid: u32) -> Result<(), String> {
    let trust = Trust::configured().ok_or("Источник обновлений не настроен.")?;
    verify_directory(&files.root)?;
    wait_for_parent(files, pid)?;
    let current = hash_file(&files.target)?;
    if hash_file(&files.helper())? != current {
        return Err("Исходный файл Lumora изменился до установки.".into());
    }
    let mut new_started = false;
    let mut schema_changed = false;
    let installation = (|| {
        let manifest = Manifest::verify(&files.read("latest.json", MANIFEST_LIMIT)?, &trust)?;
        manifest.check_upgrade(&super::release::current())?;
        manifest.verify_file(&files.next())?;
        if fs::symlink_metadata(files.previous()).is_ok() {
            return Err("Папка установки уже содержит резервный файл Lumora.".into());
        }
        replace(&files.target, &files.next(), Some(&files.previous()))?;
        manifest.verify_file(&files.target)?;
        schema_changed = manifest.schema > crate::db::SCHEMA_VERSION;
        new_started = true;
        launch_and_confirm(files)
    })();
    if let Err(message) = installation {
        // If a migration can have committed, keep the new EXE and both backup files for manual recovery.
        if new_started && schema_changed {
            return Err(format!("{message}\nВозможна смена схемы SQLite. EXE и резервная копия сохранены. Обратитесь к инструкции по восстановлению."));
        }
        restore(files, &current)?;
        files.write("failure.txt", message.as_bytes())?;
        launch(files, "--lumora-recovered")?;
    }
    let _ = files.write("finished", b"");
    Ok(())
}

pub fn apply_mode() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--apply-update")) {
        return false;
    }
    let result = (|| {
        let ticket = args
            .next()
            .and_then(|arg| Uuid::parse_str(&arg.to_string_lossy()).ok())
            .ok_or("Некорректный идентификатор установки.")?;
        let pid = args
            .next()
            .and_then(|arg| arg.to_string_lossy().parse::<u32>().ok())
            .filter(|pid| *pid != std::process::id())
            .ok_or("Некорректный процесс приложения.")?;
        let name = PathBuf::from(args.next().ok_or("Отсутствует имя файла Lumora.")?);
        if args.next().is_some()
            || name.file_name().is_none()
            || name.components().count() != 1
            || !name
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            return Err("Недопустимое имя файла Lumora.".into());
        }
        let me = fs::canonicalize(std::env::current_exe().map_err(err)?).map_err(err)?;
        let folder = me
            .parent()
            .ok_or("Не удалось определить папку обновления.")?;
        let target = folder
            .parent()
            .ok_or("Не удалось определить папку Lumora.")?
            .join(name);
        let files = Files::from_target(target, ticket)?;
        if files.root != folder || files.helper() != me {
            return Err("Вспомогательный процесс запущен из неверной папки.".into());
        }
        apply(&files, pid)
            .map_err(|e| format!("{e}\n\nФайлы обновления:\n{}", files.root.display()))
    })();
    if let Err(message) = result {
        let message: Vec<_> = message.encode_utf16().chain([0]).collect();
        unsafe {
            MessageBoxW(
                None,
                PCWSTR(message.as_ptr()),
                w!("Обновление Lumora"),
                MB_ICONERROR,
            );
        }
    }
    true
}

pub fn cleanup(files: Files) {
    thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if open_regular(&files.root.join("finished")).is_ok()
                && fs::remove_file(files.helper()).is_ok()
            {
                for name in [
                    "incoming.exe",
                    "latest.json",
                    "ready",
                    "resume.json",
                    "waiting",
                    "finished",
                    "failure.txt",
                ] {
                    let _ = fs::remove_file(files.root.join(name));
                }
                // The previous EXE remains available as a manual backup.
                let _ = fs::remove_dir(&files.root);
                break;
            }
            thread::sleep(RETRY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_windows_replace_preserves_previous_file_and_can_restore() {
        let directory = std::env::temp_dir().join(format!("Lumora обновление {}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("Lumora portable.exe");
        let files = Files::from_target(target, Uuid::new_v4()).unwrap();
        fs::create_dir(&files.root).unwrap();
        fs::write(&files.target, b"original").unwrap();
        fs::write(files.next(), b"new").unwrap();
        let original = hash_file(&files.target).unwrap();
        replace(&files.target, &files.next(), Some(&files.previous())).unwrap();
        assert_eq!(fs::read(&files.target).unwrap(), b"new");
        assert_eq!(fs::read(files.previous()).unwrap(), b"original");
        restore(&files, &original).unwrap();
        assert_eq!(fs::read(&files.target).unwrap(), b"original");
        fs::remove_dir(&files.root).unwrap();
        fs::remove_file(&files.target).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
