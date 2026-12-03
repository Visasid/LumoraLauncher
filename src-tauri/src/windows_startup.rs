use crate::db::Result;

#[tauri::command]
pub fn windows_startup(enabled: Option<bool>) -> Result<bool> {
    #[cfg(windows)]
    {
        use std::{ffi::OsString, io::ErrorKind, os::windows::ffi::OsStrExt};
        use winreg::{
            enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
            RegKey,
        };

        const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
        const NAME: &str = "Lumora";
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let failure = |error: std::io::Error| {
            format!("Не удалось изменить или прочитать автозапуск Windows. {error}")
        };
        if enabled == Some(true) {
            let path = std::env::current_exe().map_err(failure)?;
            let mut command = OsString::from("\"");
            command.push(path.as_os_str());
            command.push("\"");
            if command.encode_wide().count() > 260 {
                return Err("Путь к Lumora слишком длинный для автозапуска Windows.".into());
            }
            let (key, _) = user
                .create_subkey_with_flags(RUN, KEY_SET_VALUE)
                .map_err(failure)?;
            key.set_value(NAME, &command).map_err(failure)?;
            return Ok(true);
        }
        let access = if enabled == Some(false) {
            KEY_SET_VALUE
        } else {
            KEY_QUERY_VALUE
        };
        let key = match user.open_subkey_with_flags(RUN, access) {
            Ok(key) => key,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(failure(error)),
        };
        if enabled == Some(false) {
            match key.delete_value(NAME) {
                Ok(()) => Ok(false),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
                Err(error) => Err(failure(error)),
            }
        } else {
            match key.get_raw_value(NAME) {
                Ok(_) => Ok(true),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
                Err(error) => Err(failure(error)),
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Автозапуск поддерживается только в Windows.".into())
    }
}
