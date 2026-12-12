use crate::{
    artwork::{Slot, MAX_IMAGE},
    db::Result,
    steam_originals::{self, Original},
};
use reqwest::{Client, Response, StatusCode, Url};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;
use uuid::Uuid;

const MAX_JSON: usize = 4 * 1024 * 1024;
const BASE: &str = "https://www.steamgriddb.com/api/v2/";
#[derive(Clone)]
pub struct Catalog {
    http: Client,
    base: Url,
    work: Arc<Mutex<Option<(String, oneshot::Sender<()>)>>>,
    choices: Arc<Mutex<HashMap<Uuid, (Instant, Selected)>>>,
    originals: Arc<Mutex<HashMap<u32, (Instant, Vec<Original>)>>>,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Match {
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub verified: bool,
    pub release_date: Option<i64>,
}
#[derive(Deserialize)]
struct Payload<T> {
    success: bool,
    data: Option<Vec<T>>,
}
#[derive(Deserialize)]
struct RawAsset {
    id: u32,
    url: String,
    thumb: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    #[serde(default)]
    score: i64,
    mime: Option<String>,
    author: Option<Author>,
}
#[derive(Deserialize)]
struct Author {
    name: String,
}
#[derive(Clone)]
pub struct Selected {
    pub game: u32,
    pub provider: &'static str,
    pub provider_id: String,
    pub slot: Slot,
    pub url: Url,
    pub credit: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    token: String,
    provider: &'static str,
    provider_id: String,
    preview: String,
    motion_preview: Option<String>,
    width: u32,
    height: u32,
    score: i64,
    credit: Option<String>,
    mime: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub choices: Vec<Choice>,
    pub has_more: bool,
    pub notice: Option<String>,
}

#[derive(Deserialize)]
struct GameDetails {
    external_platform_data: Option<Platforms>,
}

#[derive(Deserialize)]
struct Platforms {
    #[serde(default)]
    steam: Vec<steam_originals::Link>,
}

impl Catalog {
    pub fn new() -> Result<Self> {
        Self::at(Url::parse(BASE).expect("fixed SteamGridDB URL"))
    }
    fn at(base: Url) -> Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(7))
            .timeout(Duration::from_secs(26))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Lumora/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| "Не удалось настроить соединение SteamGridDB.".to_string())?;
        Ok(Self {
            http,
            base,
            work: Default::default(),
            choices: Default::default(),
            originals: Default::default(),
        })
    }
    pub async fn latest<T>(
        &self,
        ticket: String,
        run: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        if !(1..=64).contains(&ticket.len()) {
            return Err("Неверный номер запроса.".into());
        }
        let (send, recv) = oneshot::channel();
        *self.work.lock().map_err(|_| "Каталог недоступен.")? = Some((ticket.clone(), send));
        let output = tokio::select! { _ = recv=>Err("Запрос отменён.".into()), result=run=>result };
        self.cancel(&ticket);
        output
    }
    pub fn cancel(&self, ticket: &str) {
        if let Ok(mut current) = self.work.lock() {
            if current.as_ref().is_some_and(|(id, _)| id == ticket) {
                current.take();
            }
        }
    }
    fn endpoint(&self, parts: &[&str]) -> Url {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .expect("HTTP path")
            .pop_if_empty()
            .extend(parts.iter().copied());
        url
    }
    async fn get<T: DeserializeOwned>(&self, url: Url, key: &str) -> Result<Vec<T>> {
        let response = self
            .http
            .get(url)
            .bearer_auth(key)
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(vec![]);
        }
        status_check(status)?;
        let bytes = capped(response, MAX_JSON).await?;
        let payload: Payload<T> = serde_json::from_slice(&bytes)
            .map_err(|_| "Ответ SteamGridDB имеет неизвестный формат.".to_string())?;
        if !payload.success {
            return Err("SteamGridDB не смог обработать запрос.".into());
        }
        Ok(payload.data.unwrap_or_default())
    }
    pub async fn by_app(&self, key: &str, app: u32) -> Result<u32> {
        let url = self.endpoint(&["games", "steam", &app.to_string()]);
        let response = self.http.get(url).bearer_auth(key).send().await.map_err(network_error)?;
        status_check(response.status())?;
        #[derive(Deserialize)]
        struct Lookup { success: bool, data: SteamMatch }
        #[derive(Deserialize)]
        struct SteamMatch { id: u32 }
        let bytes = capped(response, MAX_JSON).await?;
        let result: Lookup = serde_json::from_slice(&bytes).map_err(|_| "Нет данных SteamGridDB.")?;
        if !result.success || result.data.id == 0 {
            return Err("Совпадение SteamGridDB не найдено.".into());
        }
        Ok(result.data.id)
    }
    pub async fn search(&self, key: &str, query: &str) -> Result<Vec<Match>> {
        let query = query.trim();
        if query.chars().count() < 2
            || query.chars().count() > 160
            || query.chars().any(char::is_control)
            || matches!(query, "." | "..")
        {
            return Err("Введите от 2 до 160 символов названия.".into());
        }
        let mut found: Vec<Match> = self
            .get(self.endpoint(&["search", "autocomplete", query]), key)
            .await?;
        found.retain(|game| game.id > 0 && !game.name.trim().is_empty());
        found.truncate(36);
        Ok(found)
    }
    async fn entries(
        &self,
        key: &str,
        game: u32,
        slot: Slot,
        page: u32,
        animated: bool,
        include_static: bool,
    ) -> Result<(Vec<(RawAsset, Selected)>, bool)> {
        if game == 0 || !(1..=50).contains(&page) {
            return Err("Неверная игра или страница.".into());
        }
        let mut url = self.endpoint(&[slot.endpoint(), "game", &game.to_string()]);
        {
            let mut params = url.query_pairs_mut();
            params
                .append_pair("nsfw", "false")
                .append_pair("humor", "false")
                .append_pair("epilepsy", "false")
                .append_pair("page", &(page - 1).to_string())
                .append_pair("limit", "32");
            if matches!(slot, Slot::Grid | Slot::Wide) {
                let mode = match (animated, include_static) {
                    (true, true) => "static,animated",
                    (true, false) => "animated",
                    _ => "static",
                };
                params.append_pair("types", mode);
                params.append_pair(
                    "dimensions",
                    if slot == Slot::Grid {
                        "600x900,660x930,342x482"
                    } else {
                        "460x215,920x430"
                    },
                );
            } else {
                params.append_pair("types", "static");
            }
        }
        let assets: Vec<RawAsset> = self.get(url, key).await?;
        let has_more = !assets.is_empty() && page < 50;
        let entries = assets
            .into_iter()
            .filter_map(|asset| {
                let url = cdn_url(&asset.url)?;
                let credit = asset
                    .author
                    .as_ref()
                    .map(|author| author.name.chars().take(96).collect());
                let selected = Selected {
                    game,
                    provider: "steamgriddb",
                    provider_id: asset.id.to_string(),
                    slot,
                    url,
                    credit,
                };
                Some((asset, selected))
            })
            .take(150)
            .collect();
        Ok((entries, has_more))
    }
    #[cfg(test)]
    async fn community_gallery(
        &self,
        key: &str,
        game: u32,
        slot: Slot,
        page: u32,
        motion: &str,
    ) -> Result<Page> {
        self.gallery_inner(key, game, slot, page, motion, false)
            .await
    }
    pub async fn gallery(
        &self,
        key: &str,
        game: u32,
        slot: Slot,
        page: u32,
        motion: &str,
    ) -> Result<Page> {
        self.gallery_inner(key, game, slot, page, motion, true)
            .await
    }
    async fn gallery_inner(
        &self,
        key: &str,
        game: u32,
        slot: Slot,
        page: u32,
        motion: &str,
        include_originals: bool,
    ) -> Result<Page> {
        let (animated, static_assets) = match motion {
            "animated" => (true, false),
            "all" => (true, true),
            "static" => (false, true),
            _ => return Err("Неизвестный фильтр.".into()),
        };
        let (community, originals) = tokio::join!(
            self.entries(key, game, slot, page, animated, static_assets),
            async {
                if include_originals && static_assets && page == 1 && game > 0 {
                    self.original_assets(key, game)
                        .await
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|entry| entry.slot == slot)
                        .collect()
                } else {
                    vec![]
                }
            }
        );
        let (entries, has_more, notice) = match community {
            Ok((entries, more)) => (entries, more, None),
            Err(error) if !originals.is_empty() => (Vec::new(), false, Some(error)),
            Err(error) => return Err(error),
        };
        let mut choices = self.choices.lock().map_err(|_| "Каталог недоступен.")?;
        choices.retain(|_, (created, _)| created.elapsed() < Duration::from_secs(900));
        if choices.len() > 2400 {
            choices.clear();
        }
        let mut results: Vec<_> = originals
            .into_iter()
            .map(|asset| {
                let token = Uuid::new_v4();
                let view = Choice {
                    token: token.to_string(),
                    provider: "steam",
                    provider_id: asset.id.clone(),
                    preview: asset.url.to_string(),
                    motion_preview: None,
                    width: asset.width,
                    height: asset.height,
                    score: 0,
                    credit: None,
                    mime: None,
                };
                choices.insert(token, (Instant::now(), original_selection(game, asset)));
                view
            })
            .collect();
        results.extend(entries.into_iter().map(|(asset, selected)| {
            let token = Uuid::new_v4();
            let preview = asset
                .thumb
                .as_deref()
                .and_then(cdn_url)
                .unwrap_or_else(|| selected.url.clone())
                .to_string();
            let motion_preview = (animated
                && matches!(slot, Slot::Grid | Slot::Wide)
                && (!static_assets
                    || matches!(asset.mime.as_deref(), Some("image/webp" | "image/gif"))
                    || selected.url.path().rsplit_once('.').is_some_and(|(_, extension)| {
                        extension.eq_ignore_ascii_case("webp") || extension.eq_ignore_ascii_case("gif")
                    })))
            .then(|| selected.url.to_string());
            let view = Choice {
                token: token.to_string(),
                provider: selected.provider,
                provider_id: selected.provider_id.clone(),
                preview,
                motion_preview,
                width: asset.width.unwrap_or(0),
                height: asset.height.unwrap_or(0),
                score: asset.score,
                credit: selected.credit.clone(),
                mime: asset.mime,
            };
            choices.insert(token, (Instant::now(), selected));
            view
        }));
        Ok(Page {
            choices: results,
            has_more,
            notice,
        })
    }
    async fn original_assets(&self, key: &str, game: u32) -> Result<Vec<Original>> {
        if let Some((_, result)) = self
            .originals
            .lock()
            .map_err(|_| "Каталог недоступен.")?
            .get(&game)
            .filter(|(cached, _)| cached.elapsed() < Duration::from_secs(900))
        {
            return Ok(result.clone());
        }
        let result = steam_originals::images(self.steam_links(key, game).await?);
        let mut cache = self.originals.lock().map_err(|_| "Каталог недоступен.")?;
        cache.retain(|_, (cached, _)| cached.elapsed() < Duration::from_secs(900));
        if cache.len() >= 128 {
            cache.clear();
        }
        cache.insert(game, (Instant::now(), result.clone()));
        Ok(result)
    }

    pub async fn steam_app_ids(&self, key: &str, game: u32) -> Result<Vec<u32>> {
        let mut ids: Vec<_> = self
            .steam_links(key, game)
            .await?
            .iter()
            .filter_map(steam_originals::Link::app_id)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        Ok(ids)
    }

    async fn steam_links(&self, key: &str, game: u32) -> Result<Vec<steam_originals::Link>> {
        let mut url = self.endpoint(&["games", "id", &game.to_string()]);
        url.query_pairs_mut().append_pair("platformdata", "steam");
        let reply = self
            .http
            .get(url)
            .bearer_auth(key)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(network_error)?;
        status_check(reply.status())?;
        let body = capped(reply, MAX_JSON).await?;
        #[derive(Deserialize)]
        struct Payload {
            success: bool,
            data: Option<GameDetails>,
        }
        let details: Payload =
            serde_json::from_slice(&body).map_err(|_| "Данные об оригиналах Steam недоступны.")?;
        if !details.success {
            return Err("Данные об оригиналах Steam недоступны.".into());
        }
        Ok(details
            .data
            .and_then(|d| d.external_platform_data)
            .map(|data| data.steam)
            .unwrap_or_default())
    }
    pub async fn preferred_original(&self, key: &str, game: u32, slot: Slot) -> Option<Selected> {
        self.original_assets(key, game)
            .await
            .ok()?
            .into_iter()
            .find(|asset| asset.slot == slot)
            .map(|asset| original_selection(game, asset))
    }
    pub fn selected(&self, token: &str) -> Result<Selected> {
        let id = Uuid::parse_str(token).map_err(|_| "Список изображений устарел.")?;
        let choices = self.choices.lock().map_err(|_| "Каталог недоступен.")?;
        choices
            .get(&id)
            .filter(|(created, _)| created.elapsed() < Duration::from_secs(900))
            .map(|(_, asset)| asset.clone())
            .ok_or("Изображение устарело. Обновите список.".into())
    }
    pub async fn download(&self, choice: &Selected) -> Result<Vec<u8>> {
        let response = self
            .http
            .get(choice.url.clone())
            .send()
            .await
            .map_err(network_error)?;
        if choice.provider == "steam" && !response.status().is_success() {
            return Err(format!(
                "Не удалось загрузить оригинал Steam (HTTP {}).",
                response.status()
            ));
        }
        status_check(response.status())?;
        capped(response, MAX_IMAGE).await
    }
    pub async fn recommended(&self, key: &str, game: u32, slot: Slot) -> Result<Option<Selected>> {
        let (entries, _) = self.entries(key, game, slot, 1, false, true).await?;
        Ok(entries
            .into_iter()
            .max_by_key(|(asset, _)| asset.score)
            .map(|(_, selected)| selected))
    }
}
fn original_selection(game: u32, asset: Original) -> Selected {
    Selected {
        game,
        provider: "steam",
        provider_id: asset.id,
        slot: asset.slot,
        url: asset.url,
        credit: None,
    }
}
fn status_check(status: StatusCode) -> Result<()> {
    if status.is_success() {
        return Ok(());
    }
    Err(match status.as_u16() {
        401 | 403 => "SteamGridDB отклонил ключ. Проверьте его в настройках.".into(),
        404 => "Ресурс SteamGridDB больше недоступен.".into(),
        429 => "SteamGridDB ограничил частоту запросов. Повторите попытку немного позже.".into(),
        _ => format!("SteamGridDB не ответил успешно (HTTP {status})."),
    })
}
fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "SteamGridDB не ответил вовремя.".into()
    } else {
        "Не удалось подключиться к SteamGridDB. Проверьте интернет-соединение.".into()
    }
}
async fn capped(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    let too_big = "Ответ SteamGridDB превышает допустимый размер.";
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(too_big.into());
    }
    let mut data = vec![];
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if data.len() + chunk.len() > limit {
            return Err(too_big.into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn cdn_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    match url.host_str()? {
        "cdn.steamgriddb.com" | "cdn2.steamgriddb.com" | "steamgriddb.s3.amazonaws.com" => {
            Some(url)
        }
        "s3.amazonaws.com" if url.path().starts_with("/steamgriddb/") => Some(url),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };
    const TOKEN: &str = "fixture-key-for-test-only";

    fn reply(status: &str, body: &str) -> (Catalog, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let received=format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}",body.len());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut request = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
                request.push_str(&line);
            }
            stream.write_all(received.as_bytes()).unwrap();
            request
        });
        (
            Catalog::at(Url::parse(&format!("http://{address}/api/v2/")).unwrap()).unwrap(),
            server,
        )
    }
    #[tokio::test]
    async fn search_uses_encoded_segments_and_bearer_and_returns_candidates() {
        let (client, http) = reply(
            "200 OK",
            r#"{"success":true,"data":[{"id":22,"name":"Alpha / Game","verified":true,"release_date":0},{"id":23,"name":"Alpha II"}]}"#,
        );
        let result = client.search(TOKEN, "Alpha / Game?").await.unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].id, 22);
        let request = http.join().unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /api/v2/search/autocomplete/alpha%20%2f%20game%3f http/"));
        assert!(request.contains("authorization: bearer fixture-key-for-test-only"));
    }
    #[tokio::test]
    async fn gallery_accepts_official_cdn_and_starts_at_provider_page_zero() {
        let (client, http) = reply(
            "200 OK",
            r#"{"success":true,"data":[{"id":17,"url":"https://cdn2.steamgriddb.com/grid/a.webp","thumb":"https://cdn2.steamgriddb.com/grid_thumb/a.webp","width":600,"height":900,"author":{"name":"Fixture"}},{"id":18,"url":"https://cdn2.steamgriddb.com.invalid/img.png"}]}"#,
        );
        let result = client
            .community_gallery(TOKEN, 22, Slot::Grid, 1, "animated")
            .await
            .unwrap();
        assert_eq!(result.choices.len(), 1);
        assert_eq!(
            result.choices[0].motion_preview.as_deref(),
            Some("https://cdn2.steamgriddb.com/grid/a.webp")
        );
        assert_eq!(
            result.choices[0].preview,
            "https://cdn2.steamgriddb.com/grid_thumb/a.webp"
        );
        let choice = client.selected(&result.choices[0].token).unwrap();
        assert_eq!(choice.provider_id, "17");
        assert_eq!(choice.game, 22);
        let request = http.join().unwrap();
        assert!(request.contains("/grids/game/22?"));
        assert!(request.contains("page=0") && request.contains("types=animated"));
    }
    #[tokio::test]
    async fn wide_gallery_requests_only_landscape_grid_dimensions() {
        let (client, http) = reply(
            "200 OK",
            r#"{"success":true,"data":[{"id":17,"url":"https://cdn2.steamgriddb.com/grid/a.webp","width":460,"height":215},{"id":18,"url":"https://cdn2.steamgriddb.com/grid/b.webp","width":920,"height":430}]}"#,
        );
        let result = client
            .community_gallery(TOKEN, 37804, Slot::Wide, 1, "all")
            .await
            .unwrap();
        assert_eq!(
            result
                .choices
                .iter()
                .map(|choice| (choice.width, choice.height))
                .collect::<Vec<_>>(),
            [(460, 215), (920, 430)]
        );
        let request = http.join().unwrap();
        let target = request
            .lines()
            .next()
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap();
        let url = Url::parse(&format!("http://localhost{target}")).unwrap();
        assert_eq!(url.path(), "/api/v2/grids/game/37804");
        let dimensions = url
            .query_pairs()
            .find(|(key, _)| key == "dimensions")
            .unwrap()
            .1;
        assert_eq!(dimensions, "460x215,920x430");
    }
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "Requires a SteamGridDB key saved in Lumora and network access"]
    async fn live_mirrors_edge_catalyst_wide_gallery() {
        let key = crate::credentials::read()
            .expect("Windows Credential Manager is unavailable")
            .expect("SteamGridDB key has not been saved in Lumora");
        let client = Catalog::new().unwrap();
        let page = client
            .community_gallery(&key, 37804, Slot::Wide, 1, "all")
            .await
            .unwrap();
        assert!(!page.choices.is_empty());
        let dimensions: std::collections::BTreeSet<_> = page
            .choices
            .iter()
            .map(|choice| (choice.width, choice.height))
            .collect();
        assert!(dimensions
            .iter()
            .all(|size| matches!(size, (460, 215) | (920, 430))));
        println!(
            "Mirror's Edge: Catalyst: {} wide covers, dimensions {dimensions:?}",
            page.choices.len()
        );
        for slot in Slot::ALL {
            let page = client.gallery(&key, 37804, slot, 1, "all").await.unwrap();
            let first = page
                .choices
                .first()
                .expect("expected at least one Steam original");
            assert_eq!(first.provider, "steam");
            let selected = client.selected(&first.token).unwrap();
            let bytes = client.download(&selected).await.unwrap();
            assert!(
                crate::artwork::Picture::prepare(bytes, slot).is_ok(),
                "{slot:?} original should decode"
            );
            println!("{slot:?}: validated {} from Steam CDN", first.provider_id);
        }
        let animated = client
            .gallery(&key, 37804, Slot::Wide, 1, "animated")
            .await
            .unwrap();
        assert!(animated
            .choices
            .iter()
            .all(|choice| choice.provider != "steam"));
    }
    #[tokio::test]
    async fn handles_expired_keys_throttling_and_empty_results() {
        for (status, word) in [
            ("401 Unauthorized", "ключ"),
            ("429 Too Many Requests", "частоту"),
        ] {
            let (client, http) = reply(status, "");
            assert!(client
                .search(TOKEN, "Game")
                .await
                .unwrap_err()
                .contains(word));
            http.join().unwrap();
        }
        let (client, http) = reply("404 Not Found", "");
        assert!(client.search(TOKEN, "Game").await.unwrap().is_empty());
        http.join().unwrap();
    }
    #[tokio::test]
    async fn starting_a_new_lookup_cancels_the_obsolete_request() {
        let client = Catalog::new().unwrap();
        let (ready, started) = oneshot::channel();
        let old = client.latest("old".into(), async {
            let _ = ready.send(());
            std::future::pending::<Result<()>>().await
        });
        let newer = async {
            started.await.unwrap();
            client.latest("new".into(), async { Ok(12) }).await
        };
        let (old, result) = tokio::join!(old, newer);
        assert_eq!(old.unwrap_err(), "Запрос отменён.");
        assert_eq!(result.unwrap(), 12);
    }
}
