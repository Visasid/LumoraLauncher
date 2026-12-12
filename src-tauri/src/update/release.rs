use base64::{engine::general_purpose::STANDARD, Engine};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const APP_ID: &str = "com.lumora.launcher";
pub const EXE_LIMIT: u64 = 512 * 1024 * 1024;
pub const MANIFEST_LIMIT: usize = 96 * 1024;
pub const EXE_NAME: &str = "Lumora.exe";
pub const MANIFEST_NAME: &str = "latest.json";

#[derive(Clone)]
pub struct Trust {
    pub repository: &'static str,
    pub key: Vec<u8>,
}

impl Trust {
    pub fn configured() -> Option<Self> {
        let repository = option_env!("LUMORA_RELEASE_REPOSITORY").unwrap_or("Visasid/LumoraLauncher");
        let key = STANDARD
            .decode(option_env!("LUMORA_UPDATE_PUBLIC_KEY").unwrap_or(
                "EJDY8pskI/g0CLets/SnuH/Rw+Qv1rBBdeTJGHjLpZYrDhjcxqj9Os667+sA+0VMXCHUuqNlE2nXbNEySvlaOw==",
            ))
            .ok()?;
        let (owner, name) = repository.split_once('/')?;
        let valid = |part: &str| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        };
        (valid(owner) && valid(name) && key.len() == 64).then_some(Self { repository, key })
    }

    pub fn releases_url(&self) -> String {
        format!("https://github.com/{}/releases", self.repository)
    }

    fn asset_url(&self, version: &Version, name: &str) -> String {
        format!("{}/download/v{version}/{name}", self.releases_url())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub format: u8,
    pub app_id: String,
    pub version: String,
    pub channel: String,
    pub os: String,
    pub arch: String,
    pub published_at: String,
    pub url: String,
    pub release_url: String,
    pub size: u64,
    pub sha256: String,
    pub changelog: String,
    pub min_version: Option<String>,
    pub schema: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

fn malformed() -> String {
    "Некорректные метаданные обновления.".into()
}

impl Manifest {
    pub fn verify(bytes: &[u8], trust: &Trust) -> Result<Self, String> {
        if bytes.len() > MANIFEST_LIMIT {
            return Err(malformed());
        }
        let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| malformed())?;
        let payload = STANDARD.decode(envelope.payload).map_err(|_| malformed())?;
        let signature = STANDARD
            .decode(envelope.signature)
            .map_err(|_| malformed())?;
        if !super::windows::verify_signature(&trust.key, &payload, &signature) {
            return Err("Цифровая подпись обновления недействительна.".into());
        }
        let result: Self = serde_json::from_slice(&payload).map_err(|_| malformed())?;
        let version = parse(&result.version).ok_or_else(malformed)?;
        let expected = if version.pre.is_empty() {
            "stable"
        } else {
            "beta"
        };
        if result.format != 1
            || result.app_id != APP_ID
            || result.os != "windows"
            || result.arch != std::env::consts::ARCH
            || result.channel != expected
            || result.url != trust.asset_url(&version, EXE_NAME)
            || result.release_url != format!("{}/tag/v{version}", trust.releases_url())
            || result.size == 0
            || result.size > EXE_LIMIT
            || result.sha256.len() != 64
            || !result
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || result.schema < 1
            || result.changelog.len() > 30_000
            || time::OffsetDateTime::parse(
                &result.published_at,
                &time::format_description::well_known::Rfc3339,
            )
            .is_err()
            || result
                .min_version
                .as_ref()
                .is_some_and(|v| parse(v).is_none())
        {
            return Err(malformed());
        }
        Ok(result)
    }

    pub fn check_upgrade(&self, current: &Version) -> Result<(), String> {
        let version = parse(&self.version).ok_or_else(malformed)?;
        if version <= *current {
            return Err("Эта версия не новее установленной.".into());
        }
        if self
            .min_version
            .as_deref()
            .and_then(parse)
            .is_some_and(|min| *current < min)
            || self.schema < crate::db::SCHEMA_VERSION
        {
            return Err(
                "Для перехода на эту версию требуется ручное обновление. Откройте страницу релиза."
                    .into(),
            );
        }
        Ok(())
    }

    pub fn verify_file(&self, path: &std::path::Path) -> Result<(), String> {
        let (size, digest) = hash_file(path)?;
        if size != self.size || digest != self.sha256 {
            return Err("Размер или SHA-256 скачанного файла не совпадает.".into());
        }
        super::windows::verify_exe(path, &self.version)
    }
}

pub fn hash_file(path: &std::path::Path) -> Result<(u64, String), String> {
    use std::io::Read;
    let mut file = super::windows::open_regular(path)?;
    let initial = file.metadata().map_err(err)?.len();
    if initial > EXE_LIMIT {
        return Err("Исполняемый файл слишком большой.".into());
    }
    let mut buffer = vec![0u8; 128 * 1024];
    let mut size = 0;
    let mut hash = Sha256::new();
    loop {
        let count = file.read(&mut buffer).map_err(err)?;
        if count == 0 {
            break;
        }
        size += count as u64;
        if size > initial {
            return Err("Размер исполняемого файла изменился.".into());
        }
        hash.update(&buffer[..count]);
    }
    use std::fmt::Write;
    let mut digest = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(digest, "{byte:02x}").expect("write to String");
    }
    Ok((size, digest))
}

pub fn current() -> Version {
    Version::parse(env!("CARGO_PKG_VERSION")).expect("Cargo package version")
}

pub fn parse(value: &str) -> Option<Version> {
    let version = Version::parse(value).ok()?;
    (version.build.is_empty()
        && [version.major, version.minor, version.patch]
            .into_iter()
            .all(|part| part <= u16::MAX.into()))
    .then_some(version)
}

pub fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[derive(Clone)]
pub struct Candidate {
    pub manifest: Manifest,
    pub envelope: Vec<u8>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    size: u64,
}

pub fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("Lumora/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(std::time::Duration::from_secs(10))
        .read_timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let target = attempt.url();
            let from = attempt.previous().last().and_then(|u| u.host_str());
            let host = target.host_str();
            if attempt.previous().len() < 5
                && target.scheme() == "https"
                && target.port().is_none()
                && target.username().is_empty()
                && target.password().is_none()
                && matches!(
                    from,
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
                && matches!(
                    host,
                    Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(err)
}

pub struct NetworkError {
    pub message: String,
    pub retry_after: u64,
}

pub fn seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl From<String> for NetworkError {
    fn from(message: String) -> Self {
        Self {
            message,
            retry_after: 0,
        }
    }
}

pub async fn response(request: reqwest::RequestBuilder) -> Result<reqwest::Response, NetworkError> {
    let response = request
        .send()
        .await
        .map_err(|_| "Не удалось связаться с GitHub. Проверьте подключение.".to_string())?;
    if response.status().is_success() {
        return Ok(response);
    }
    let status = response.status().as_u16();
    let header = |key| response.headers().get(key).and_then(|v| v.to_str().ok());
    let limit = status == 429
        || status == 403
            && (header("x-ratelimit-remaining") == Some("0") || header("retry-after").is_some());
    if limit {
        let retry_after = header("retry-after")
            .and_then(|v| v.parse::<u64>().ok())
            .or_else(|| {
                header("x-ratelimit-reset")
                    .and_then(|v| v.parse::<u64>().ok())
                    .map(|epoch| epoch.saturating_sub(seconds()))
            })
            .unwrap_or(60)
            .max(1);
        return Err(NetworkError {
            message: "GitHub временно ограничил запросы.".into(),
            retry_after,
        });
    }
    Err(format!("GitHub вернул HTTP {status}.").into())
}

async fn bounded(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Ответ GitHub прервался.")?
    {
        if chunk.len() > limit - bytes.len() {
            return Err("Ответ GitHub слишком большой.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn discover(
    client: &reqwest::Client,
    trust: &Trust,
    beta: bool,
    skipped: Option<String>,
) -> Result<Option<Candidate>, NetworkError> {
    let list = response(
        client
            .get(format!(
                "https://api.github.com/repos/{}/releases?per_page=100",
                trust.repository
            ))
            .timeout(std::time::Duration::from_secs(30))
            .header("accept", "application/vnd.github+json"),
    )
    .await?;
    let releases: Vec<Release> = serde_json::from_slice(&bounded(list, 8 * 1024 * 1024).await?)
        .map_err(|_| "Не удалось прочитать список релизов GitHub.".to_string())?;
    let candidates = candidates(&releases, &current(), beta, skipped.as_deref());
    let Some((version, release)) = candidates.first() else {
        return Ok(None);
    };
    let matching_asset = |name, size_limit| {
        release.assets.iter().find(|a| {
            a.name == name
                && a.browser_download_url == trust.asset_url(version, name)
                && a.size > 0
                && a.size <= size_limit
        })
    };
    let manifest = matching_asset(MANIFEST_NAME, MANIFEST_LIMIT as u64)
        .ok_or("В новом релизе отсутствует подписанный манифест обновления.".to_string())?;
    let exe = matching_asset(EXE_NAME, EXE_LIMIT)
        .ok_or("В новом релизе отсутствует portable EXE.".to_string())?;
    let envelope = bounded(
        response(
            client
                .get(&manifest.browser_download_url)
                .timeout(std::time::Duration::from_secs(30)),
        )
        .await?,
        MANIFEST_LIMIT,
    )
    .await?;
    let manifest = Manifest::verify(&envelope, trust)?;
    if manifest.version != version.to_string() || manifest.size != exe.size {
        return Err(malformed().into());
    }
    manifest.check_upgrade(&current())?;
    Ok(Some(Candidate { manifest, envelope }))
}

fn candidates<'a>(
    releases: &'a [Release],
    current: &Version,
    beta: bool,
    skipped: Option<&str>,
) -> Vec<(Version, &'a Release)> {
    let floor = skipped.and_then(parse).filter(|version| version > current);
    let mut matches: Vec<_> = releases
        .iter()
        .filter_map(|release| {
            let tag = release.tag_name.strip_prefix('v')?;
            let version = parse(tag)?;
            (!release.draft
                && release.prerelease != version.pre.is_empty()
                && (beta || !release.prerelease)
                && version > *current
                && floor.as_ref().is_none_or(|skipped| version > *skipped))
            .then_some((version, release))
        })
        .collect();
    matches.sort_by(|a, b| b.0.cmp(&a.0));
    matches
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Requires a supplied release directory and the previous client version"]
    fn verify_release_artifacts() {
        let dir = std::path::PathBuf::from(std::env::var_os("LUMORA_TEST_RELEASE").unwrap());
        let from = parse(&std::env::var("LUMORA_TEST_FROM").unwrap()).unwrap();
        let trust = Trust::configured().unwrap();
        let manifest =
            Manifest::verify(&std::fs::read(dir.join(MANIFEST_NAME)).unwrap(), &trust).unwrap();
        assert_eq!(manifest.version, current().to_string());
        manifest.check_upgrade(&from).unwrap();
        manifest.verify_file(&dir.join(EXE_NAME)).unwrap();
    }

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn update_native_verifier_accepts_node_signature_and_rejects_tampering() {
        // Public fixture only. Signed offline with Node.js, P-256 and IEEE P1363 encoding.
        let trust = Trust {
            repository: "example/lumora-releases",
            key: STANDARD.decode("tqwNJNXkdarMsEIEWnyDZgWb3xB3C64xi7I3R2EziOVNLNhSgkCmXhoda3i3acL7IGyBvj+bhJLUHWi8Hy2BCQ==").unwrap(),
        };
        let mut manifest = Manifest {
            format: 1,
            app_id: APP_ID.into(),
            version: "0.2.10".into(),
            channel: "stable".into(),
            os: "windows".into(),
            arch: "x86_64".into(),
            published_at: "2026-12-04T12:00:00Z".into(),
            url: trust.asset_url(&Version::parse("0.2.10").unwrap(), EXE_NAME),
            release_url: format!("{}/tag/v0.2.10", trust.releases_url()),
            size: 12,
            sha256: "a".repeat(64),
            changelog: "## Добавлено\n- Обновление".into(),
            min_version: None,
            schema: 7,
        };
        let verify = |value: &Manifest, signature: &str| {
            let envelope = serde_json::json!({
                "payload": STANDARD.encode(serde_json::to_vec(value).unwrap()),
                "signature": signature,
            });
            Manifest::verify(&serde_json::to_vec(&envelope).unwrap(), &trust)
        };
        let valid = "YYWLi7jqnakTHDk5M37LZBRCw3N1BVeP2L0O/o+krBV6FBtnCou5jG9S3mUOhY5YeKdDekIQLE99a/CCPKZajw==";
        let signed = verify(&manifest, valid).unwrap();
        assert!(signed
            .check_upgrade(&Version::parse("0.2.11").unwrap())
            .is_err());
        let file =
            std::env::temp_dir().join(format!("lumora-corrupt-{}.exe", uuid::Uuid::new_v4()));
        std::fs::write(&file, b"wrong").unwrap();
        let failure = signed.verify_file(&file).unwrap_err();
        std::fs::remove_file(file).unwrap();
        assert!(failure.contains("SHA-256"));
        manifest.arch = "wrong".into();
        assert!(verify(&manifest, valid).unwrap_err().contains("подпись"));
        assert_eq!(verify(&manifest, "n5fN1/hf6+RPj8fmwDQadsQ4Fjh5J35/l7atYH77dsaSb7E/IxWhfe/7V+e4O43BNuAqM4/chKjFDVUEc+I3vQ==").unwrap_err(), malformed());
        manifest.arch = "x86_64".into();
        manifest.url = "https://example.org/Lumora.exe".into();
        assert_eq!(verify(&manifest, "UMn/mwzlVYMYUbdx7vAWld3XGFT/AX8HA7f5Oqm76X+mxzRQJJ3GYcYXilxjexXobbFmQDkRQ+3Q5v7Fp4pqbA==").unwrap_err(), malformed());
    }

    #[test]
    fn update_selects_semver_channel_without_draft_or_downgrade() {
        let release = |tag: &str, draft, prerelease| Release {
            tag_name: format!("v{tag}"),
            draft,
            prerelease,
            assets: Vec::new(),
        };
        let releases = [
            release("0.2.0", false, false),
            release("0.2.10", false, false),
            release("0.2.9", false, false),
            release("0.3.0-beta.2", false, true),
            release("0.3.0", true, false),
            release("0.9.0-rc.1", false, false),
        ];
        let installed = Version::parse("0.2.1").unwrap();
        assert_eq!(
            candidates(&releases, &installed, false, None)[0]
                .0
                .to_string(),
            "0.2.10"
        );
        assert_eq!(
            candidates(&releases, &installed, true, None)[0]
                .0
                .to_string(),
            "0.3.0-beta.2"
        );
        assert!(candidates(&releases, &installed, false, Some("0.2.10")).is_empty());
        assert_eq!(
            candidates(&releases, &installed, true, Some("0.2.10"))[0]
                .0
                .to_string(),
            "0.3.0-beta.2"
        );
        assert!(candidates(
            &releases,
            &Version::parse("0.3.0-rc.1").unwrap(),
            false,
            None
        )
        .is_empty());
    }
}
