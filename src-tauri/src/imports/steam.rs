use super::*;
use crate::artwork::Slot;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, io::Read, path::Component};

pub struct SteamImportProvider;
pub fn roots(settings: &Preferences) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if !settings.path.is_empty() {
        roots.push(PathBuf::from(&settings.path));
    }
    if settings.detect {
        #[cfg(windows)]
        {
            use winreg::{
                enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
                RegKey,
            };
            for (base, path, key) in [
                (HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
                (
                    HKEY_LOCAL_MACHINE,
                    r"SOFTWARE\WOW6432Node\Valve\Steam",
                    "InstallPath",
                ),
            ] {
                if let Ok(dir) = RegKey::predef(base)
                    .open_subkey(path)
                    .and_then(|keydir| keydir.get_value::<String, _>(key))
                {
                    roots.push(dir.into());
                }
            }
        }
        for key in ["ProgramFiles(x86)", "ProgramFiles"] {
            if let Some(dir) = std::env::var_os(key) {
                roots.push(PathBuf::from(dir).join("Steam"))
            }
        }
    }
    roots.retain(|p| p.is_absolute() && p.join("steamapps").is_dir());
    let mut seen = BTreeSet::new();
    roots.retain(|p| seen.insert(normal(p)));
    roots
}
fn libraries(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut paths = roots.to_vec();
    for root in roots {
        for f in ["steamapps/libraryfolders.vdf", "config/libraryfolders.vdf"] {
            if let Some(v) = kv::read(&root.join(f), "libraryfolders") {
                for (key, n) in v.children {
                    if key.parse::<u32>().is_err() {
                        continue;
                    }
                    let path = PathBuf::from(if n.value.is_empty() {
                        n.get("path")
                    } else {
                        &n.value
                    });
                    if path.is_absolute() {
                        paths.push(path)
                    }
                }
            }
        }
    }
    let mut seen = BTreeSet::new();
    paths.retain(|p| seen.insert(normal(p)));
    paths
}
fn classify(id: u32, title: &str, t: &str) -> &'static str {
    let name = title.to_ascii_lowercase();
    if matches!(id, 228980 | 250820 | 1070560 | 1391110 | 1628350)
        || name.starts_with("steam linux runtime")
        || name.starts_with("proton ")
    {
        return "system";
    }
    if id == 365670 {
        return "software";
    }
    if name.contains("dedicated server")
        || name.contains("test server")
        || name.contains("playtest")
        || name.ends_with(" public test")
    {
        return "test";
    }
    if name.ends_with(" sdk") || name.starts_with("source sdk") {
        return "sdk";
    }
    match t {
        "game" => "game",
        "application" | "software" | "video" | "movie" => "software",
        "tool" | "config" => "tool",
        "dlc" => "dlc",
        "demo" => "demo",
        "music" | "soundtrack" => "music",
        "beta" => "test",
        "driver" | "depot" => "system",
        _ if name.contains("soundtrack") => "music",
        _ if name.ends_with(" demo") => "demo",
        _ => "unknown",
    }
}
fn manifest(id: u32, library: &Path, v: kv::Node) -> Option<Install> {
    if v.get("appid").parse::<u32>().ok()? != id || v.get("name").trim().is_empty() {
        return None;
    }
    let dir = v.get("installdir");
    if dir.contains(['/', '\\', ':'])
        || !matches!(
            Path::new(dir).components().next(),
            Some(Component::Normal(_))
        )
    {
        return None;
    }
    let path = library.join("steamapps/common").join(dir);
    let flags = v.get("stateflags").parse::<u32>().ok()?;
    let mut status = "installed";
    // Download counters may describe a pending patch for an already installed build.
    let has_build = v
        .child("installeddepots")
        .is_some_and(|n| !n.children.is_empty())
        && v.get("buildid").parse::<u64>().is_ok_and(|id| id > 0);
    let unfinished = [
        ("bytestodownload", "bytesdownloaded"),
        ("bytestostage", "bytesstaged"),
    ]
    .iter()
    .any(|(total, done)| {
        v.get(total).parse::<u64>().unwrap_or(0) > v.get(done).parse::<u64>().unwrap_or(0)
    });
    if flags & 4 == 0
        || flags & (1 | 32 | 128 | 512 | 1024 | 2048 | 0x0008_0000 | 0x0010_0000) != 0
        || (unfinished && !has_build)
    {
        status = "partial"
    } else {
        match fs::read_dir(&path) {
            Ok(mut list) => {
                if !matches!(list.next(), Some(Ok(_))) {
                    status = "partial"
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => status = "missing",
            Err(_) => status = "offline",
        }
    }
    Some(Install {
        app: id,
        title: v.get("name").trim().to_owned(),
        size: v.get("sizeondisk").parse().unwrap_or(0),
        build: v.get("buildid").into(),
        path,
        library: library.to_owned(),
        kind: classify(id, v.get("name"), &v.get("type").to_lowercase()).into(),
        status: status.into(),
        tracking: String::new(),
    })
}
fn tracking(item: &Install, info: &kv::Info) -> Option<String> {
    if info.launches.len() != 1 || item.kind != "game" || item.status != "installed" {
        return None;
    }
    let exe = Path::new(info.launches.first()?);
    if !exe.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let name = exe.file_name()?.to_str()?.to_lowercase();
    if name == "steam.exe"
        || ["launcher", "setup", "unins", "anticheat", "crashhandler"]
            .iter()
            .any(|s| name.contains(s))
    {
        return None;
    }
    let full = item.path.join(exe);
    if !full.is_file()
        || !full
            .canonicalize()
            .ok()?
            .starts_with(item.path.canonicalize().ok()?)
    {
        return None;
    }
    Some(full.to_string_lossy().into_owned())
}
pub fn art(roots: &[PathBuf], id: u32, slot: Slot) -> Option<PathBuf> {
    let file = match slot {
        Slot::Grid => "library_600x900.jpg",
        Slot::Wide => "header.jpg",
        Slot::Hero => "library_hero.jpg",
        Slot::Icon => "icon.jpg",
        Slot::Logo => "logo.png",
    };
    for root in roots {
        let base = root.join("appcache/librarycache");
        let dir = base.join(id.to_string());
        for path in [dir.join(file), base.join(format!("{id}_{file}"))] {
            if path.is_file() {
                return Some(path);
            }
        }
        if slot == Slot::Icon {
            if let Ok(files) = fs::read_dir(&dir) {
                for f in files.flatten().take(80) {
                    let p = f.path();
                    if p.extension().is_some_and(|e| e == "jpg")
                        && p.file_stem().and_then(|s| s.to_str()).is_some_and(|s| {
                            s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                    {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}
fn preview(roots: &[PathBuf], id: u32) -> Option<String> {
    let file = art(roots, id, Slot::Icon).or_else(|| art(roots, id, Slot::Wide))?;
    let mut bytes = Vec::new();
    fs::File::open(file)
        .ok()?
        .take(65537)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= 65536 && bytes.starts_with(&[255, 216]))
        .then(|| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}
impl GameImportProvider for SteamImportProvider {
    fn scan(&self, prefs: &Preferences, images: bool) -> Scan {
        let roots = roots(prefs);
        let mut scan = Scan::default();
        for library in libraries(&roots) {
            let Ok(list) = fs::read_dir(library.join("steamapps")) else {
                scan.unavailable += 1;
                continue;
            };
            let mut complete = true;
            for file in list {
                let Ok(f) = file else {
                    complete = false;
                    continue;
                };
                let name = f.file_name().to_string_lossy().to_lowercase();
                let Some(id) = name
                    .strip_prefix("appmanifest_")
                    .and_then(|s| s.strip_suffix(".acf"))
                    .and_then(|s| s.parse::<u32>().ok())
                    .filter(|i| *i > 0)
                else {
                    continue;
                };
                let Some(item) =
                    kv::read(&f.path(), "appstate").and_then(|v| manifest(id, &library, v))
                else {
                    scan.invalid.insert(id);
                    continue;
                };
                if scan
                    .items
                    .get(&id)
                    .is_none_or(|row| row.item.status != "installed")
                {
                    scan.items.insert(
                        id,
                        Row {
                            item,
                            ..Default::default()
                        },
                    );
                }
            }
            if complete {
                scan.online.insert(normal(&library));
            }
        }
        let ids = scan.items.keys().copied().collect();
        let mut info = BTreeMap::new();
        for root in &roots {
            info.extend(kv::metadata(root, &ids))
        }
        let mut budget = 8 * 1024 * 1024;
        for (&id, row) in &mut scan.items {
            if let Some(metadata) = info.get(&id) {
                let item = &mut row.item;
                item.kind = classify(id, &item.title, &metadata.kind).into();
                item.tracking = tracking(item, metadata).unwrap_or_default();
            }
            if images && budget > 0 {
                row.icon = preview(&roots, id);
                budget -= row.icon.as_ref().map_or(0, |s| s.len() as i32);
            }
        }
        scan
    }
}
