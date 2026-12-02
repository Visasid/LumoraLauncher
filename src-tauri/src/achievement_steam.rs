use crate::{
    achievements::{valid_account, Definition, PlayerState},
    db::Result,
};
use reqwest::{Client, Response, Url};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

#[cfg(test)]
#[path = "achievement_steam_tests.rs"]
mod tests;

const BASE: &str = "https://api.steampowered.com/";
const DEFAULT_LANGUAGE: &str = "russian";

pub trait AchievementProvider {
    async fn definitions(&self, key: &str, app: u32) -> Result<Vec<Definition>>;
    async fn progress(&self, key: &str, app: u32, account: &str) -> Result<Vec<PlayerState>>;
    async fn rarity(&self, app: u32) -> Result<HashMap<String, f64>>;
}

#[derive(Clone)]
pub struct Steam {
    client: Client,
    base: Url,
}
impl Steam {
    pub fn new() -> Result<Self> {
        Self::with_base(Url::parse(BASE).expect("fixed public Steam host"))
    }
    fn with_base(base: Url) -> Result<Self> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(18))
            .user_agent(concat!("Lumora/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| "Не удалось настроить соединение со Steam.")?;
        Ok(Self { client, base })
    }
    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        key: Option<&str>,
        params: &[(&str, String)],
        player: bool,
    ) -> Result<T> {
        let mut url = self.base.join(path).expect("fixed endpoint");
        {
            let mut query = url.query_pairs_mut();
            if let Some(key) = key {
                query.append_pair("key", key);
            }
            for (name, value) in params {
                query.append_pair(name, value);
            }
        }
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| "Steam недоступен. Локальный кеш сохранён.".to_string())?;
        let status = response.status().as_u16();
        if status == 429 || status == 503 {
            return Err("Steam ограничил частоту запросов. Повторите попытку позже.".into());
        }
        if !response.status().is_success() {
            if player && matches!(status, 400 | 403 | 404) {
                return Err("Steam не предоставил игровой прогресс. Проверьте настройку «Игровая информация», доступность игры и SteamID64.".into());
            }
            if matches!(status, 401 | 403) {
                return Err("Steam отклонил ключ Web API.".into());
            }
            return Err(format!("Запрос Steam завершился с HTTP {status}."));
        }
        let body = bounded(response, 8 * 1024 * 1024).await?;
        serde_json::from_slice(&body)
            .map_err(|_| "Ответ Steam имеет неизвестный формат.".to_string())
    }
    async fn schema(&self, key: &str, app: u32, language: &str) -> Result<Vec<RawDefinition>> {
        let response: Schema = self
            .get(
                "ISteamUserStats/GetSchemaForGame/v2/",
                Some(key),
                &[("appid", app.to_string()), ("l", language.into())],
                false,
            )
            .await?;
        let game = response
            .game
            .ok_or("Steam не предоставил список достижений для этого AppID.")?;
        let entries = game.available_game_stats.map(|s| s.achievements);
        if entries.is_none()
            && game.game_name.as_deref().unwrap_or_default().is_empty()
            && game.game_version.is_none()
        {
            return Err("Steam не предоставил список достижений для этого AppID.".into());
        }
        Ok(entries.unwrap_or_default())
    }
    pub async fn account(&self, key: &str, id: &str) -> Result<AccountStatus> {
        let response: Summaries = self
            .get(
                "ISteamUser/GetPlayerSummaries/v2/",
                Some(key),
                &[("steamids", id.into())],
                false,
            )
            .await?;
        let p = response
            .response
            .players
            .into_iter()
            .find(|p| p.steamid == id)
            .ok_or("SteamID64 не найден.")?;
        Ok(AccountStatus {
            name: p.personaname,
            public: p.communityvisibilitystate == Some(3),
        })
    }
    pub async fn icon(&self, app: u32, value: &str) -> Result<Vec<u8>> {
        let url = icon_url(app, value).ok_or("Иконка Steam недоступна.")?;
        let response = self
            .client
            .get(url)
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|_| "Иконка Steam недоступна.")?;
        if !response.status().is_success() {
            return Err("Иконка Steam недоступна.".into());
        }
        bounded(response, 2 * 1024 * 1024).await
    }
}
impl AchievementProvider for Steam {
    async fn definitions(&self, key: &str, app: u32) -> Result<Vec<Definition>> {
        let (raw, english) = match self.schema(key, app, DEFAULT_LANGUAGE).await {
            Ok(raw) => {
                let missing = raw.iter().any(|r| {
                    r.display_name.as_deref().unwrap_or_default().is_empty()
                        || r.description.is_none()
                });
                let fallback = if missing {
                    self.schema(key, app, "english").await.unwrap_or_default()
                } else {
                    vec![]
                };
                (raw, fallback)
            }
            Err(e) if e.contains("не предоставил") => {
                (self.schema(key, app, "english").await?, vec![])
            }
            Err(e) => return Err(e),
        };
        let fallback: HashMap<_, _> = english.into_iter().map(|d| (d.name.clone(), d)).collect();
        let mut unique = HashSet::new();
        Ok(raw
            .into_iter()
            .take(10000)
            .filter(|r| !r.name.is_empty() && r.name.len() <= 240 && unique.insert(r.name.clone()))
            .map(|r| {
                let english = fallback.get(&r.name);
                let title = r
                    .display_name
                    .filter(|text| !text.trim().is_empty())
                    .or_else(|| english.and_then(|e| e.display_name.clone()))
                    .unwrap_or_else(|| r.name.clone());
                let description = r
                    .description
                    .or_else(|| english.and_then(|e| e.description.clone()))
                    .unwrap_or_default();
                Definition {
                    external_id: r.name,
                    title,
                    description,
                    secret: r.hidden.unwrap_or(0) != 0,
                    icon: r.icon.filter(|value| icon_url(app, value).is_some()),
                    locked_icon: r.icongray.filter(|value| icon_url(app, value).is_some()),
                }
            })
            .collect())
    }
    async fn progress(&self, key: &str, app: u32, account: &str) -> Result<Vec<PlayerState>> {
        let response: Player = self
            .get(
                "ISteamUserStats/GetPlayerAchievements/v1/",
                Some(key),
                &[
                    ("appid", app.to_string()),
                    ("steamid", account.to_string()),
                    ("l", DEFAULT_LANGUAGE.into()),
                ],
                true,
            )
            .await?;
        if response.playerstats.success != Some(true) {
            return Err("Прогресс недоступен. Проверьте «Игровую информацию» профиля Steam и наличие игры у выбранного аккаунта.".into());
        }
        Ok(response
            .playerstats
            .achievements
            .into_iter()
            .take(10000)
            .map(|r| PlayerState {
                external_id: r.apiname,
                earned: r.achieved != 0,
                earned_at: r
                    .unlocktime
                    .filter(|&time| time > 0 && time <= crate::achievements::epoch() + 300),
            })
            .collect())
    }
    async fn rarity(&self, app: u32) -> Result<HashMap<String, f64>> {
        let response: Percentages = self
            .get(
                "ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/",
                None,
                &[("gameid", app.to_string())],
                false,
            )
            .await?;
        Ok(response
            .achievementpercentages
            .achievements
            .into_iter()
            .take(10000)
            .map(|p| (p.name, p.percent))
            .collect())
    }
}
#[derive(Deserialize)]
struct Schema {
    game: Option<GameSchema>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GameSchema {
    game_name: Option<String>,
    game_version: Option<serde_json::Value>,
    available_game_stats: Option<GameStats>,
}
#[derive(Deserialize)]
struct GameStats {
    #[serde(default)]
    achievements: Vec<RawDefinition>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDefinition {
    name: String,
    display_name: Option<String>,
    description: Option<String>,
    hidden: Option<u8>,
    icon: Option<String>,
    icongray: Option<String>,
}
#[derive(Deserialize)]
struct Player {
    playerstats: PlayerStats,
}
#[derive(Deserialize)]
struct PlayerStats {
    success: Option<bool>,
    #[serde(default)]
    achievements: Vec<RawProgress>,
}
#[derive(Deserialize)]
struct RawProgress {
    apiname: String,
    achieved: u8,
    unlocktime: Option<i64>,
}
#[derive(Deserialize)]
struct Percentages {
    achievementpercentages: AchievementPercentages,
}
#[derive(Deserialize)]
struct AchievementPercentages {
    #[serde(default)]
    achievements: Vec<Percentage>,
}
#[derive(Deserialize)]
struct Percentage {
    name: String,
    #[serde(deserialize_with = "percent")]
    percent: f64,
}
fn percent<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Raw {
        Number(f64),
        String(String),
    }
    match Raw::deserialize(d)? {
        Raw::Number(value) => Ok(value),
        Raw::String(value) => value.parse().map_err(serde::de::Error::custom),
    }
}
#[derive(Deserialize)]
struct Summaries {
    response: Players,
}
#[derive(Deserialize)]
struct Players {
    #[serde(default)]
    players: Vec<PlayerSummary>,
}
#[derive(Deserialize)]
struct PlayerSummary {
    steamid: String,
    personaname: String,
    communityvisibilitystate: Option<u32>,
}
#[derive(Serialize)]
pub struct AccountStatus {
    pub name: String,
    pub public: bool,
}

pub fn icon_url(app: u32, value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !matches!(
            url.host_str()?,
            "cdn.akamai.steamstatic.com"
                | "cdn.cloudflare.steamstatic.com"
                | "cdn.fastly.steamstatic.com"
                | "media.steampowered.com"
                | "steamcdn-a.akamaihd.net"
                | "shared.steamstatic.com"
                | "shared.cloudflare.steamstatic.com"
                | "shared.fastly.steamstatic.com"
                | "shared.akamai.steamstatic.com"
        )
    {
        return None;
    }
    let path = url.path();
    if !path.starts_with(&format!("/steamcommunity/public/images/apps/{app}/"))
        && !path.starts_with(&format!("/community_assets/images/apps/{app}/"))
    {
        return None;
    }
    let leaf = path.rsplit('/').next()?;
    let (stem, ext) = leaf.rsplit_once('.')?;
    if stem.len() < 8
        || stem.len() > 100
        || !stem.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(ext, "png" | "jpg" | "jpeg" | "webp")
    {
        return None;
    }
    Some(url)
}
async fn bounded(mut response: Response, max: usize) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|n| n > max as u64) {
        return Err("Ответ Steam слишком большой.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Steam прервал загрузку.")?
    {
        if chunk.len() + bytes.len() > max {
            return Err("Ответ Steam слишком большой.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAccount {
    pub id: String,
    pub name: String,
}
pub fn local_accounts() -> Vec<LocalAccount> {
    #[cfg(windows)]
    {
        use std::path::PathBuf;
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let registry = RegKey::predef(HKEY_CURRENT_USER);
        let custom = registry
            .open_subkey("Software\\Valve\\Steam")
            .ok()
            .and_then(|key| key.get_value::<String, _>("SteamPath").ok())
            .map(PathBuf::from);
        let standard =
            std::env::var_os("ProgramFiles(x86)").map(|root| PathBuf::from(root).join("Steam"));
        let result = custom.into_iter().chain(standard).find_map(|dir| {
            let file = dir.join("config").join("loginusers.vdf");
            if std::fs::metadata(&file).ok()?.len() > 1024 * 1024 {
                return None;
            }
            std::fs::read_to_string(file).ok()
        });
        result.map(|vdf| parse_accounts(&vdf)).unwrap_or_default()
    }
    #[cfg(not(windows))]
    {
        vec![]
    }
}
#[cfg(any(windows, test))]
fn parse_accounts(text: &str) -> Vec<LocalAccount> {
    let mut tokens = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '{' | '}' => tokens.push(c.to_string()),
            '"' => {
                let mut value = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => {
                            if let Some(ch) = chars.next() {
                                value.push(ch);
                            }
                        }
                        c => value.push(c),
                    }
                }
                tokens.push(value);
            }
            _ => {}
        }
    }
    let mut result = Vec::new();
    let (mut depth, mut i) = (0, 0);
    while i < tokens.len() {
        match tokens[i].as_str() {
            "{" => depth += 1,
            "}" => depth -= 1,
            value
                if depth == 1
                    && valid_account(value)
                    && tokens.get(i + 1).is_some_and(|x| x == "{") =>
            {
                let mut j = i + 2;
                let mut name = String::new();
                while j + 1 < tokens.len() && tokens[j] != "}" {
                    if tokens[j] == "PersonaName" {
                        name = tokens[j + 1].clone();
                    }
                    j += 2;
                }
                result.push(LocalAccount {
                    id: value.into(),
                    name,
                });
                i = j;
            }
            _ => {}
        }
        i += 1;
    }
    result.truncate(24);
    result
}
