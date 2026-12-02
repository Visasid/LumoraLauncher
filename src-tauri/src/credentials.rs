use crate::db::Result;

pub fn valid_key(secret: &str) -> bool {
    (24..=128).contains(&secret.len())
        && secret
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

#[cfg(windows)]
mod platform {
    use super::Result;
    use windows::{
        core::{w, HRESULT, PCWSTR, PWSTR},
        Win32::{
            Foundation::ERROR_NOT_FOUND,
            Security::Credentials::{
                CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW,
                CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            },
        },
    };
    const TARGET: PCWSTR = w!("Lumora/SteamGridDB");
    const STEAM_ACHIEVEMENTS: PCWSTR = w!("Lumora/SteamWebAPI");
    fn missing(error: &windows::core::Error) -> bool {
        error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0)
    }
    pub fn read() -> Result<Option<String>> {
        read_target(TARGET)
    }
    pub fn update(value: Option<&str>) -> Result<()> {
        update_target(TARGET, value)
    }
    pub fn read_steam() -> Result<Option<String>> {
        read_target(STEAM_ACHIEVEMENTS)
    }
    pub fn update_steam(value: Option<&str>) -> Result<()> {
        update_target(STEAM_ACHIEVEMENTS, value)
    }
    fn read_target(target: PCWSTR) -> Result<Option<String>> {
        let mut pointer = std::ptr::null_mut();
        // SAFETY: target is null-terminated; successful CredReadW returns a CredFree allocation.
        unsafe {
            match CredReadW(target, CRED_TYPE_GENERIC, None, &mut pointer) {
                Ok(()) => {}
                Err(e) if missing(&e) => return Ok(None),
                Err(_) => {
                    return Err(
                        "Не удалось прочитать ключ из диспетчера учётных данных Windows.".into(),
                    )
                }
            }
            let credential = &*pointer;
            let result = if credential.CredentialBlobSize == 0 {
                Ok(None)
            } else {
                let bytes = std::slice::from_raw_parts(
                    credential.CredentialBlob,
                    credential.CredentialBlobSize as usize,
                );
                std::str::from_utf8(bytes)
                    .map(|text| Some(text.to_owned()))
                    .map_err(|_| "Ключ в диспетчере Windows повреждён.".to_string())
            };
            CredFree(pointer.cast());
            result
        }
    }
    fn update_target(target: PCWSTR, value: Option<&str>) -> Result<()> {
        // SAFETY: the null-terminated target and key buffer outlive the Win32 call.
        unsafe {
            if let Some(value) = value {
                let credential = CREDENTIALW {
                    Type: CRED_TYPE_GENERIC,
                    TargetName: PWSTR(target.0.cast_mut()),
                    Persist: CRED_PERSIST_LOCAL_MACHINE,
                    CredentialBlob: value.as_ptr().cast_mut(),
                    CredentialBlobSize: value.len() as u32,
                    ..Default::default()
                };
                CredWriteW(&credential, 0)
                    .map_err(|_| "Диспетчер учётных данных Windows не сохранил ключ.".into())
            } else {
                match CredDeleteW(target, CRED_TYPE_GENERIC, None) {
                    Ok(()) => Ok(()),
                    Err(e) if missing(&e) => Ok(()),
                    Err(_) => Err("Диспетчер учётных данных Windows не удалил ключ.".into()),
                }
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn credential_round_trip_uses_an_isolated_target() {
            let target: Vec<u16> = format!("Lumora/test/{}", uuid::Uuid::new_v4())
                .encode_utf16()
                .chain(Some(0))
                .collect();
            let target = PCWSTR(target.as_ptr());
            let dummy = "fixture-NotARealSteamGridDBKey";
            assert!(read_target(target).unwrap().is_none());
            update_target(target, Some(dummy)).unwrap();
            let value = read_target(target);
            update_target(target, None).unwrap();
            assert_eq!(value.unwrap().as_deref(), Some(dummy));
            assert!(read_target(target).unwrap().is_none());
        }
    }
}
#[cfg(not(windows))]
mod platform {
    use super::Result;
    pub fn read() -> Result<Option<String>> {
        Ok(None)
    }
    pub fn update(_: Option<&str>) -> Result<()> {
        Err("Системное хранилище ключей доступно в Windows.".into())
    }
    pub fn read_steam() -> Result<Option<String>> {
        Ok(None)
    }
    pub fn update_steam(value: Option<&str>) -> Result<()> {
        update(value)
    }
}
pub use platform::{read, read_steam, update, update_steam};
