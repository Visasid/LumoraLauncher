use crate::{db::Result, library::text_error, soundtrack_library, with_database, AppState};
use dom_query::{Document, Selection};
use reqwest::{Client, StatusCode, Url};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

const HOST: &str = "downloads.khinsider.com";
const BASE: &str = "https://downloads.khinsider.com/";
const LIMIT: usize = 1_500_000;
const BLOCKED: &str =
    "KHInsider показал проверку Cloudflare. Откройте поиск в обычном браузере.";
const DENIED: &str = "KHInsider отклонил доступ к каталогу. Откройте поиск в обычном браузере.";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub title: String,
    pub url: String,
    pub cover: Option<String>,
    pub kind: Option<String>,
    pub year: Option<u16>,
    pub count: Option<u32>,
    pub duration_ms: Option<u64>,
    pub formats: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub url: String,
    pub title: String,
    pub duration_ms: Option<u64>,
    pub formats: Vec<String>,
    pub sizes: Vec<String>,
}

#[derive(Serialize)]
pub struct AlbumPage {
    pub album: Album,
    pub tracks: Vec<Song>,
}

type Pending = Option<(String, oneshot::Sender<()>)>;
type Cache = HashMap<Url, (Instant, Arc<str>)>;

#[derive(Clone, Copy)]
enum Restriction {
    Challenge,
    Denied,
    RateLimit,
}

impl Restriction {
    fn message(self, wait: Duration) -> String {
        match self {
            Self::Challenge => BLOCKED.into(),
            Self::Denied => DENIED.into(),
            Self::RateLimit => format!(
                "KHInsider ограничил частоту запросов. Повторите через {} с или откройте сайт.",
                wait.as_secs() + u64::from(wait.subsec_nanos() != 0)
            ),
        }
    }

    fn status(status: StatusCode, challenged: bool) -> Option<Self> {
        match (status, challenged) {
            (_, true) => Some(Self::Challenge),
            (StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED, false) => Some(Self::Denied),
            (StatusCode::TOO_MANY_REQUESTS, false) => Some(Self::RateLimit),
            _ => None,
        }
    }
}

#[derive(Default)]
struct RequestWindow {
    next: Option<Instant>,
    restricted: Option<(Instant, Restriction)>,
}

impl RequestWindow {
    fn remaining(&self, now: Instant) -> Result<Duration> {
        if let Some((until, reason)) = self.restricted {
            if until > now {
                return Err(reason.message(until - now));
            }
        }
        Ok(self.next.map_or(Duration::ZERO, |next| next.saturating_duration_since(now)))
    }

    fn restrict(&mut self, reason: Restriction, wait: Duration) -> String {
        self.restricted = Some((Instant::now() + wait, reason));
        reason.message(wait)
    }
}

#[derive(Clone)]
pub struct Catalog {
    http: Client,
    pending: Arc<Mutex<Pending>>,
    cache: Arc<Mutex<Cache>>,
    requests: Arc<AsyncMutex<RequestWindow>>,
}

impl Catalog {
    pub fn new() -> Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Lumora/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(text_error)?;
        Ok(Self {
            http,
            pending: Default::default(),
            cache: Default::default(),
            requests: Default::default(),
        })
    }

    pub fn cancel(&self, ticket: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            if pending.as_ref().is_some_and(|(id, _)| id == ticket) {
                pending.take();
            }
        }
    }

    async fn latest<T>(
        &self,
        ticket: String,
        work: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        if ticket.is_empty() || ticket.len() > 64 {
            return Err("Неверный идентификатор запроса.".into());
        }
        let (sender, receiver) = oneshot::channel();
        *self.pending.lock().map_err(text_error)? = Some((ticket.clone(), sender));
        let result =
            tokio::select! { value=work=>value, _=receiver=>Err("Запрос отменён.".into()) };
        self.cancel(&ticket);
        result
    }

    async fn get(&self, url: Url) -> Result<Arc<str>> {
        if let Some((time, value)) = self.cache.lock().map_err(text_error)?.get(&url) {
            if time.elapsed() < Duration::from_secs(300) {
                return Ok(value.clone());
            }
        }
        let mut requests = self.requests.lock().await;
        let remaining = requests.remaining(Instant::now())?;
        if !remaining.is_zero() {
            tokio::time::sleep(remaining).await;
        }
        requests.next = Some(Instant::now() + Duration::from_secs(2));
        let mut response = self
            .http
            .get(url.clone())
            .header("Accept", "text/html")
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    "KHInsider не ответил вовремя."
                } else {
                    "Не удалось подключиться к KHInsider."
                }
            })?;
        let status = response.status();
        let challenged = response.headers().get("cf-mitigated")
            .is_some_and(|value| value == "challenge");
        if let Some(reason) = Restriction::status(status, challenged) {
            let seconds = match reason {
                Restriction::RateLimit => response.headers().get("Retry-After")
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(60).clamp(5, 3600),
                _ => 300,
            };
            return Err(requests.restrict(reason, Duration::from_secs(seconds)));
        }
        if status == StatusCode::NOT_FOUND {
            return Err("Эта страница больше недоступна на KHInsider.".into());
        }
        if !status.is_success() {
            return Err(format!(
                "KHInsider не вернул страницу каталога (HTTP {status})."
            ));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(text_error)? {
            if bytes.len() + chunk.len() > LIMIT {
                return Err("Страница KHInsider превышает допустимый размер.".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Arc<str> = String::from_utf8_lossy(&bytes).into_owned().into();
        if value.contains("Enable JavaScript and cookies to continue") || value.contains("cf-chl-")
        {
            return Err(requests.restrict(Restriction::Challenge, Duration::from_secs(300)));
        }
        let mut cache = self.cache.lock().map_err(text_error)?;
        if cache.len() >= 8 && !cache.contains_key(&url) {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (instant, _))| *instant)
                .map(|(url, _)| url.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(url, (Instant::now(), value.clone()));
        Ok(value)
    }
}

fn base() -> Url {
    Url::parse(BASE).expect("fixed provider URL")
}

fn clean(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|ch| !ch.is_control())
        .take(220)
        .collect()
}

fn album_parts(path: &str) -> Option<(&str, Option<&str>)> {
    let mut parts = path.trim_end_matches('/').split('/');
    if parts.next()? != "" || parts.next()? != "game-soundtracks" || parts.next()? != "album" {
        return None;
    }
    let album = parts.next()?;
    if !valid_segment(album) {
        return None;
    }
    let song = parts.next();
    if song.is_some_and(|id| !valid_segment(id)) || parts.next().is_some() {
        return None;
    }
    Some((album, song))
}

fn valid_segment(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    !value.is_empty()
        && value.len() <= 512
        && !lower.contains("%2f")
        && !lower.contains("%5c")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_%.!~'()&+,;=@$".contains(&b))
}

pub fn song_page(value: &str) -> Result<Url> {
    let url = provider_url(value)
        .filter(|url| album_parts(url.path()).is_some_and(|(_, track)| track.is_some()))
        .ok_or("Выберите страницу отдельной композиции KHInsider.")?;
    if url.query().is_some() || url.fragment().is_some() {
        return Err("Нужна ссылка на композицию без дополнительных параметров.".into());
    }
    Ok(url)
}

pub fn source_ids(url: &Url) -> Option<(&str, Option<&str>)> {
    album_parts(url.path())
}

fn provider_url(link: &str) -> Option<Url> {
    let url = base().join(link).ok()?;
    (url.scheme() == "https"
        && url.host_str() == Some(HOST)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

fn cover(link: &str) -> Option<String> {
    let url = base().join(link).ok()?;
    let host = url.host_str()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (host == HOST
            || host == "vgmsite.com"
            || host.ends_with(".vgmsite.com")
            || host == "vgmtreasurechest.com"
            || host.ends_with(".vgmtreasurechest.com"))
        && [".jpg", ".jpeg", ".png", ".webp"]
            .iter()
            .any(|ext| url.path().to_ascii_lowercase().ends_with(ext)))
    .then(|| url.to_string())
}

fn attrs(selection: &Selection<'_>, name: &str) -> Option<String> {
    selection.attr(name).map(|attr| attr.to_string())
}

fn text(selection: &Selection<'_>) -> String {
    clean(selection.text().as_ref())
}

fn year(value: &str) -> Option<u16> {
    value
        .trim()
        .parse::<u16>()
        .ok()
        .filter(|year| (1900..=2100).contains(year))
}

fn duration(value: &str) -> Option<u64> {
    let fields = value
        .trim()
        .split(':')
        .map(str::parse::<u64>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    match fields.as_slice() {
        [m, s] if *s < 60 && *m <= 6000 => Some((m * 60 + s) * 1000),
        [h, m, s] if *h < 100 && *m < 60 && *s < 60 => Some((h * 3600 + m * 60 + s) * 1000),
        _ => None,
    }
}

fn formats(value: &str) -> Vec<String> {
    let upper = value.to_ascii_uppercase();
    ["MP3", "FLAC", "WAV", "OGG"]
        .into_iter()
        .filter(|format| {
            upper
                .split(|c: char| !c.is_ascii_alphanumeric())
                .any(|word| word == *format)
        })
        .map(str::to_owned)
        .collect()
}

fn search_html(html: &str) -> Result<Vec<Album>> {
    let doc = Document::from(html);
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for anchor in doc.select("a[href*='/game-soundtracks/album/']").iter() {
        let Some(url) = attrs(&anchor, "href").and_then(|href| provider_url(&href)) else {
            continue;
        };
        let Some((id, None)) = album_parts(url.path()) else {
            continue;
        };
        let title = text(&anchor);
        if title.is_empty() || !seen.insert(id.to_owned()) {
            continue;
        }
        let row = anchor.ancestors(None).filter("tr").first();
        let cells: Vec<_> = row.select("td").iter().map(|cell| text(&cell)).collect();
        let image = row.select_single("img");
        let image = attrs(&image, "data-src").or_else(|| attrs(&image, "src"));
        result.push(Album {
            id: id.into(),
            title,
            url: url.to_string(),
            cover: image.as_deref().and_then(cover),
            kind: cells
                .len()
                .checked_sub(2)
                .and_then(|i| cells.get(i))
                .filter(|_| cells.len() >= 4)
                .filter(|value| !value.is_empty())
                .cloned(),
            year: cells.last().and_then(|value| year(value)),
            count: None,
            duration_ms: None,
            formats: vec![],
        });
        if result.len() == 60 {
            break;
        }
    }
    if result.is_empty() {
        let body = doc.select_single("body").text().to_ascii_lowercase();
        if ![
            "no albums",
            "no results",
            "0 matching albums",
            "no matching albums",
            "nothing found",
        ]
        .iter()
        .any(|marker| body.contains(marker))
        {
            return Err("Ответ поиска KHInsider не соответствует ожидаемому формату.".into());
        }
    }
    Ok(result)
}

fn album_html(html: &str, url: Url) -> Result<AlbumPage> {
    let doc = Document::from(html);
    let (id, _) = album_parts(url.path()).ok_or("Неверный альбом.")?;
    let title = text(&doc.select_single("#pageContent h2, #pagecontent h2, main h2, h2"));
    let primary = doc.select_single("#songlist, #songList, table:has(td.playlistDownloadSong)");
    let table = if primary.exists() {
        primary
    } else {
        doc.select("table")
            .iter()
            .find(|table| text(&table.select("th")).contains("Song Name"))
            .ok_or("KHInsider изменил формат списка композиций.")?
    };
    let available = formats(
        &table
            .select("th")
            .iter()
            .map(|cell| text(&cell))
            .collect::<Vec<_>>()
            .join(" "),
    );
    let mut tracks = Vec::new();
    let mut seen = HashSet::new();
    for row in table.select("tr").iter().take(2501) {
        let Some((track_url, track_title)) = row.select("a[href]").iter().find_map(|anchor| {
            let path = attrs(&anchor, "href").and_then(|href| provider_url(&href))?;
            let (parent, track) = album_parts(path.path())?;
            let title = text(&anchor);
            (parent == id
                && track.is_some()
                && !title.is_empty()
                && title != "get_app"
                && duration(&title).is_none())
            .then_some((path, title))
        }) else {
            continue;
        };
        let (_, Some(track_id)) = album_parts(track_url.path()).expect("checked above") else {
            continue;
        };
        if !seen.insert(track_id.to_owned()) {
            continue;
        }
        let fields: Vec<_> = row.select("td").iter().map(|cell| text(&cell)).collect();
        tracks.push(Song {
            id: track_id.into(),
            url: track_url.to_string(),
            title: track_title,
            duration_ms: fields.iter().find_map(|value| duration(value)),
            formats: available.clone(),
            sizes: fields
                .into_iter()
                .filter(|value| {
                    [" MB", " KB", " GB"]
                        .iter()
                        .any(|unit| value.ends_with(unit))
                })
                .collect(),
        });
    }
    if title.is_empty() || tracks.is_empty() {
        return Err("KHInsider не вернул читаемый список композиций.".into());
    }
    let description = doc
        .select("#pageContent p, #pagecontent p, main p")
        .iter()
        .find(|p| text(p).contains("Number of Files"));
    let metadata = description
        .as_ref()
        .map(|p| p.formatted_text())
        .unwrap_or_default();
    let field = |marker: &str| {
        metadata
            .split_once(marker)
            .and_then(|(_, value)| value.split_whitespace().next())
    };
    let image = doc.select_single(".albumImage img, #albumImage img, img.albumImage");
    let image = attrs(&image, "data-src")
        .or_else(|| attrs(&image, "src"))
        .or_else(|| attrs(&doc.select_single("meta[property='og:image']"), "content"));
    let duration_ms = tracks
        .iter()
        .try_fold(0u64, |sum, track| Some(sum + track.duration_ms?));
    Ok(AlbumPage {
        album: Album {
            id: id.into(),
            title,
            url: url.to_string(),
            cover: image.as_deref().and_then(cover),
            kind: field("Album type:").map(str::to_owned),
            year: field("Year:").and_then(year),
            count: field("Number of Files:")
                .and_then(|value| value.parse().ok())
                .or(Some(tracks.len() as u32)),
            duration_ms,
            formats: available,
        },
        tracks,
    })
}

async fn enabled(state: &AppState) -> Result<()> {
    if with_database(state.clone(), |db| {
        Ok(soundtrack_library::preferences(db)?.khinsider)
    })
    .await?
    {
        Ok(())
    } else {
        Err("KHInsider отключён в настройках музыки.".into())
    }
}

#[tauri::command]
pub async fn soundtrack_find(
    state: State<'_, AppState>,
    query: String,
    ticket: String,
) -> Result<Vec<Album>> {
    enabled(state.inner()).await?;
    let query = query.trim();
    if !(2..=120).contains(&query.chars().count()) || query.chars().any(char::is_control) {
        return Err("Введите от 2 до 120 символов для поиска.".into());
    }
    let mut url = base().join("search").expect("fixed path");
    url.query_pairs_mut().append_pair("search", query);
    let catalog = &state.soundtracks;
    catalog
        .latest(ticket, async {
            let html = catalog.get(url).await?;
            tauri::async_runtime::spawn_blocking(move || search_html(&html))
                .await
                .map_err(text_error)?
        })
        .await
}

#[tauri::command]
pub async fn soundtrack_album(
    state: State<'_, AppState>,
    id: String,
    ticket: String,
) -> Result<AlbumPage> {
    enabled(state.inner()).await?;
    if !valid_segment(&id) {
        return Err("Неверный идентификатор альбома.".into());
    }
    let url = base()
        .join(&format!("game-soundtracks/album/{id}"))
        .map_err(text_error)?;
    let catalog = &state.soundtracks;
    catalog
        .latest(ticket, async {
            let html = catalog.get(url.clone()).await?;
            tauri::async_runtime::spawn_blocking(move || album_html(&html, url))
                .await
                .map_err(text_error)?
        })
        .await
}

#[tauri::command]
pub fn soundtrack_cancel(state: State<'_, AppState>, ticket: String) {
    state.soundtracks.cancel(&ticket);
}

#[tauri::command]
pub async fn soundtrack_health(state: State<'_, AppState>, ticket: String) -> Result<()> {
    enabled(state.inner()).await?;
    let catalog = &state.soundtracks;
    catalog
        .latest(ticket, async {
            let html = catalog.get(base()).await?;
            if html.contains("KHInsider") && html.contains("Album Search") {
                Ok(())
            } else {
                Err("KHInsider вернул страницу неизвестного формата.".into())
            }
        })
        .await
}

#[tauri::command]
pub fn soundtrack_open(url: String) -> Result<()> {
    let url = provider_url(&url).ok_or("Разрешены только страницы KHInsider.")?;
    let search = url.path() == "/search"
        && url
            .query_pairs()
            .all(|(key, value)| key == "search" && value.chars().count() <= 120);
    if url.fragment().is_some()
        || (!search
            && (url.query().is_some() || (url.path() != "/" && album_parts(url.path()).is_none())))
    {
        return Err("Эта ссылка не относится к каталогу саундтреков.".into());
    }
    crate::process::open_browser(url.as_str())
}

#[tauri::command]
pub async fn soundtrack_saved_album(
    state: State<'_, AppState>,
    app: AppHandle,
    url: String,
) -> Result<Option<AlbumPage>> {
    enabled(state.inner()).await?;
    let mut url = provider_url(url.trim())
        .filter(|url| album_parts(url.path()).is_some_and(|(_, track)| track.is_none()))
        .ok_or("Нужна ссылка на страницу альбома KHInsider.")?;
    url.set_query(None);
    url.set_fragment(None);
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let Some(file) = app.dialog().file().add_filter("HTML", &["html", "htm"]).blocking_pick_file() else {
            return Ok(None);
        };
        let path = file.into_path().map_err(text_error)?;
        let mut content = Vec::new();
        std::fs::File::open(path).map_err(text_error)?
            .take((LIMIT + 1) as u64).read_to_end(&mut content).map_err(text_error)?;
        if content.len() > LIMIT {
            return Err("Сохранённая страница превышает допустимый размер.".into());
        }
        album_html(&String::from_utf8_lossy(&content), url).map(Some)
    }).await.map_err(text_error)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soundtrack_requests_distinguish_provider_challenge_and_rate_limit() {
        let now = Instant::now();
        let mut window = RequestWindow { next: Some(now + Duration::from_secs(2)), restricted: None };
        assert_eq!(window.remaining(now).unwrap(), Duration::from_secs(2));
        let reason = Restriction::status(StatusCode::FORBIDDEN, true).unwrap();
        let error = window.restrict(reason, Duration::from_secs(300));
        assert_eq!(window.remaining(now).unwrap_err(), error);
        assert!(error.contains("Cloudflare"));
        assert!(window.remaining(now + Duration::from_secs(301)).is_ok());
        let reason = Restriction::status(StatusCode::TOO_MANY_REQUESTS, false).unwrap();
        window.restrict(reason, Duration::from_secs(60));
        let error = window.remaining(Instant::now()).unwrap_err();
        assert!(error.contains("частоту запросов") && !error.contains("Cloudflare"));
    }

    #[test]
    fn soundtrack_catalog_reads_metadata_and_keeps_only_provider_pages() {
        let search = r#"<table><tr><td><img src="https://vgmsite.com/cover.png"></td>
            <td><a href="/game-soundtracks/album/lumora-mix">Lumora Mix</a></td>
            <td>Soundtrack</td><td>2026</td></tr></table>
            <a href="https://example.com/game-soundtracks/album/foreign">Foreign</a>"#;
        let results = search_html(search).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, "lumora-mix");
        assert_eq!(results[0].title, "Lumora Mix");
        assert_eq!(results[0].year, Some(2026));
        assert_eq!(
            results[0].cover.as_deref(),
            Some("https://vgmsite.com/cover.png")
        );
        assert!(search_html("<p>No results</p>").unwrap().is_empty());
        assert!(search_html("<p>Unexpected page</p>").is_err());

        let html = r##"<main id="pageContent"><h2>Lumora Mix</h2>
            <p>Year: 2026<br>Number of Files: 1<br>Album type: Soundtrack</p>
            <table id="songlist"><tr><th>Song Name</th><th>Time</th><th>MP3</th></tr>
            <tr><td><a href="/game-soundtracks/album/lumora-mix/first.mp3">First</a></td>
            <td>02:17</td><td>2.60 MB</td></tr>
            <tr><td><a href="/game-soundtracks/album/other/second.mp3">Other</a></td></tr>
            </table></main>"##;
        let album = album_html(html, Url::parse(&results[0].url).unwrap()).unwrap();
        assert_eq!(album.album.count, Some(1));
        assert_eq!(album.album.year, Some(2026));
        assert_eq!(album.album.duration_ms, Some(137_000));
        assert_eq!(album.tracks[0].title, "First");
        assert_eq!(album.tracks[0].formats, ["MP3"]);
        assert_eq!(album.tracks[0].sizes, ["2.60 MB"]);
        assert!(song_page(
            "https://downloads.khinsider.com/game-soundtracks/album/lumora-mix/%2F.mp3"
        )
        .is_err());
    }
}
