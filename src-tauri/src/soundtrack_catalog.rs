use crate::{
    db::Result, library::text_error, soundtrack_library::preferences, with_database, AppState,
};
use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::State;
use tokio::sync::{watch, Mutex as AsyncMutex};

const ARCHIVE: &str = "https://archive.org/";
const OSTDB: &str = "https://ostdb.net/";
const PAGE_SIZE: u64 = 20;
const JSON_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Archive,
    Ostdb,
}

impl Source {
    fn name(self) -> &'static str {
        match self {
            Self::Archive => "Internet Archive",
            Self::Ostdb => "OSTDB",
        }
    }
    fn base(self) -> &'static str {
        match self {
            Self::Archive => ARCHIVE,
            Self::Ostdb => OSTDB,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub source: Source,
    pub title: String,
    pub game: Option<String>,
    pub igdb_id: Option<u32>,
    pub artist: Option<String>,
    pub year: Option<u16>,
    pub count: Option<usize>,
    pub license: Option<String>,
    pub url: String,
    pub cover: Option<String>,
    pub links: Vec<ServiceLink>,
    pub available: Option<usize>,
}

#[derive(Clone, Serialize)]
pub struct ServiceLink {
    label: &'static str,
    url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AudioId {
    pub item: String,
    pub file: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Variant {
    pub id: AudioId,
    pub format: String,
    pub bytes: Option<u64>,
    pub license: Option<String>,
    pub restricted: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub title: String,
    pub number: Option<u32>,
    pub artist: Option<String>,
    pub duration_ms: Option<u64>,
    pub variants: Vec<Variant>,
}

#[derive(Clone, Serialize)]
pub struct AlbumPage {
    pub album: Album,
    pub tracks: Vec<Song>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    albums: Vec<Album>,
    errors: Vec<String>,
    more: bool,
}

type Replies = HashMap<Url, (Instant, Arc<Value>)>;

struct Endpoint {
    source: Source,
    cache: Mutex<Replies>,
    next_request: AsyncMutex<Instant>,
}

impl Endpoint {
    fn new(source: Source) -> Self {
        Self {
            source,
            cache: Mutex::default(),
            next_request: AsyncMutex::new(Instant::now()),
        }
    }

    async fn json(&self, client: &Client, url: Url) -> Result<Arc<Value>> {
        if let Some((time, value)) = self.cache.lock().map_err(text_error)?.get(&url) {
            if time.elapsed() < Duration::from_secs(360) {
                return Ok(value.clone());
            }
        }
        let name = self.source.name();
        let mut next = self.next_request.lock().await;
        if let Some((time, value)) = self.cache.lock().map_err(text_error)?.get(&url) {
            if time.elapsed() < Duration::from_secs(360) {
                return Ok(value.clone());
            }
        }
        let wait = next.saturating_duration_since(Instant::now());
        if wait > Duration::from_secs(2) {
            return Err(format!(
                "{name} ограничил частоту запросов. Повторите через {} с.",
                wait.as_secs() + 1
            ));
        }
        tokio::time::sleep(wait).await;
        for delay in [Duration::ZERO, Duration::from_millis(650)] {
            tokio::time::sleep(delay).await;
            *next = Instant::now() + Duration::from_millis(750);
            let mut response = match client
                .get(url.clone())
                .timeout(Duration::from_secs(9))
                .header(header::ACCEPT, "application/json")
                .send()
                .await
            {
                Ok(response) => response,
                Err(_) if delay.is_zero() => continue,
                Err(_) => return Err(format!("Не удалось подключиться к {name}.")),
            };
            let status = response.status();
            if status == StatusCode::TOO_MANY_REQUESTS {
                let wait = retry_after(response.headers());
                *next = Instant::now() + wait;
                return Err(format!(
                    "{name} ограничил частоту запросов. Повторите через {} с.",
                    wait.as_secs()
                ));
            }
            if status.is_server_error() && delay.is_zero() {
                continue;
            }
            if !status.is_success() {
                return Err(format!("{name} вернул HTTP {}.", status.as_u16()));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| format!("{name} не завершил ответ."))?
            {
                if bytes.len() + chunk.len() > JSON_LIMIT {
                    return Err(format!("Ответ {name} слишком большой."));
                }
                bytes.extend_from_slice(&chunk);
            }
            let value = Arc::new(
                serde_json::from_slice(&bytes)
                    .map_err(|_| format!("{name} вернул неизвестный формат данных."))?,
            );
            let mut cache = self.cache.lock().map_err(text_error)?;
            if cache.len() >= 12 {
                if let Some(old) = cache
                    .iter()
                    .min_by_key(|(_, (time, _))| *time)
                    .map(|(url, _)| url.clone())
                {
                    cache.remove(&old);
                }
            }
            cache.insert(url, (Instant::now(), Arc::clone(&value)));
            return Ok(value);
        }
        Err(format!("{name} временно недоступен."))
    }
}

pub fn retry_after(headers: &header::HeaderMap) -> Duration {
    let retry = headers
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok());
    let seconds = retry
        .and_then(|value| {
            value.parse::<u64>().ok().or_else(|| {
                use time::{format_description::well_known::Rfc2822, OffsetDateTime};
                let until = OffsetDateTime::parse(value, &Rfc2822).ok()?;
                u64::try_from((until - OffsetDateTime::now_utc()).whole_seconds().max(0) + 1).ok()
            })
        })
        .unwrap_or(60)
        .clamp(1, 86400);
    Duration::from_secs(seconds)
}

#[derive(Default)]
pub struct Operations(Mutex<HashMap<String, watch::Sender<bool>>>);
pub struct Operation<'a> {
    store: &'a Operations,
    key: String,
    sender: watch::Sender<bool>,
    pub stop: watch::Receiver<bool>,
}

impl Operations {
    pub fn begin(&self, key: String) -> Result<Operation<'_>> {
        if key.is_empty() || key.len() > 96 {
            return Err("Неверный идентификатор операции.".into());
        }
        let (sender, stop) = watch::channel(false);
        let mut active = self.0.lock().map_err(text_error)?;
        if active.len() >= 64 && !active.contains_key(&key) {
            return Err("Слишком много активных операций.".into());
        }
        if let Some(previous) = active.insert(key.clone(), sender.clone()) {
            let _ = previous.send(true);
        }
        Ok(Operation {
            store: self,
            key,
            sender,
            stop,
        })
    }

    pub fn cancel(&self, key: &str) {
        if let Ok(active) = self.0.lock() {
            if let Some(sender) = active.get(key) {
                let _ = sender.send(true);
            }
        }
    }
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.store.0.lock() {
            if active
                .get(&self.key)
                .is_some_and(|sender| sender.same_channel(&self.sender))
            {
                active.remove(&self.key);
            }
        }
    }
}

pub async fn until_cancelled<T>(
    mut stop: watch::Receiver<bool>,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    if *stop.borrow() {
        return Err("Операция отменена.".into());
    }
    tokio::select! { biased; _ = stop.changed() => Err("Операция отменена.".into()), value = work => value }
}

#[derive(Clone)]
pub struct Catalog {
    pub http: Client,
    archive: Arc<Endpoint>,
    ostdb: Arc<Endpoint>,
    pub operations: Arc<Operations>,
}

pub fn archive_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .host_str()
            .is_some_and(|host| host == "archive.org" || host.ends_with(".archive.org"))
}

impl Catalog {
    pub fn new() -> Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .user_agent(concat!("Lumora/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() <= 4
                    && archive_host(attempt.url())
                    && attempt.previous().first().is_some_and(archive_host)
                {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .map_err(text_error)?;
        Ok(Self {
            http,
            archive: Arc::new(Endpoint::new(Source::Archive)),
            ostdb: Arc::new(Endpoint::new(Source::Ostdb)),
            operations: Arc::default(),
        })
    }

    async fn archive_search(
        &self,
        query: &str,
        hints: &[Album],
        page: u32,
    ) -> Result<(Vec<Album>, bool)> {
        let names = query_names(query);
        let mut criteria: Vec<String> = names
            .iter()
            .map(|name| format!("(title:\"{name}\" OR subject:\"{name}\")"))
            .collect();
        for hint in hints.iter().take(2) {
            let name = words(&hint.title);
            if !name.is_empty() {
                criteria.push(format!("title:\"{name}\""));
            }
            if let Some(artist) = hint.artist.as_deref() {
                let artist = words(artist);
                if !artist.is_empty() {
                    criteria.push(format!("(creator:\"{artist}\" AND title:\"{}\")", names[0]));
                }
            }
        }
        let query = format!(
            "mediatype:audio AND ({}) AND (soundtrack OR ost OR score OR \"game music\") AND NOT (collection:podcasts OR subject:\"let's play\")",
            criteria.join(" OR ")
        );
        let mut url = endpoint(Source::Archive, &["advancedsearch.php"])?;
        url.query_pairs_mut()
            .append_pair("q", &query)
            .append_pair("output", "json")
            .append_pair("rows", &PAGE_SIZE.to_string())
            .append_pair("page", &page.to_string());
        for field in [
            "identifier",
            "title",
            "creator",
            "year",
            "licenseurl",
            "subject",
        ] {
            url.query_pairs_mut().append_pair("fl[]", field);
        }
        let json = self.archive.json(&self.http, url).await?;
        let response = &json["response"];
        let docs = response["docs"]
            .as_array()
            .ok_or("Internet Archive изменил формат результатов.")?;
        let mut albums: Vec<_> = docs
            .iter()
            .take(PAGE_SIZE as usize)
            .filter_map(archive_album)
            .filter(|album| !irrelevant(&album.title))
            .collect();
        albums.sort_by_key(|album| std::cmp::Reverse(rank(album, &names, hints)));
        Ok((
            albums,
            number(&response["numFound"]).unwrap_or(0) > PAGE_SIZE * u64::from(page),
        ))
    }

    pub async fn archive_album(&self, id: &str) -> Result<AlbumPage> {
        if !identifier(id) {
            return Err("Неверный идентификатор Internet Archive.".into());
        }
        let mut url = endpoint(Source::Archive, &["metadata", id])?;
        url.query_pairs_mut().append_pair("extended_err", "1");
        let json = self.archive.json(&self.http, url).await?;
        archive_detail(&json, id)
    }

    async fn ostdb_search(&self, query: &str, page: u32) -> Result<(Vec<Album>, bool)> {
        if let Some(id) = query
            .strip_prefix("IGDB:")
            .and_then(|id| id.trim().parse::<u32>().ok())
        {
            if page != 1 {
                return Ok((vec![], false));
            }
            let url = endpoint(
                Source::Ostdb,
                &["api", "v1", "games", "igdb", &id.to_string()],
            )?;
            let json = self.ostdb.json(&self.http, url).await?;
            return Ok((ostdb_game(&json)?, false));
        }
        let query = query.split('|').next().unwrap_or(query).trim();
        let mut url = endpoint(Source::Ostdb, &["api", "v1", "soundtracks"])?;
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("limit", &PAGE_SIZE.to_string())
            .append_pair("page", &page.to_string());
        let reply = self.ostdb.json(&self.http, url).await?;
        let data = reply["data"]
            .as_array()
            .ok_or("OSTDB изменил формат результатов.")?;
        let mut albums: Vec<_> = data
            .iter()
            .take(PAGE_SIZE as usize)
            .filter_map(|entry| ostdb_album(entry, None, None))
            .collect();
        let needle = words(query).to_lowercase();
        let exact = |album: &Album| {
            album
                .game
                .as_ref()
                .is_some_and(|game| words(game).to_lowercase() == needle)
        };
        if page == 1 && !albums.iter().any(exact) {
            if let Ok(matches) = self.ostdb_by_name(query).await {
                for album in matches {
                    if !albums.iter().any(|existing| existing.id == album.id) {
                        albums.push(album);
                    }
                }
            }
        }
        albums.sort_by_key(|album| !exact(album));
        Ok((albums, reply["meta"]["has_next"].as_bool().unwrap_or(false)))
    }

    async fn ostdb_by_name(&self, query: &str) -> Result<Vec<Album>> {
        let mut url = endpoint(Source::Ostdb, &["api", "v1", "games"])?;
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("limit", "5");
        let json = self.ostdb.json(&self.http, url).await?;
        let needle = words(query).to_lowercase();
        let game = json["data"].as_array().and_then(|games| {
            games.iter().find(|value| {
                string(&value["game_name"])
                    .is_some_and(|name| words(&name).to_lowercase() == needle)
            })
        });
        let Some(slug) = game
            .and_then(|game| string(&game["slug"]))
            .filter(|slug| identifier(slug))
        else {
            return Ok(vec![]);
        };
        let url = endpoint(Source::Ostdb, &["api", "v1", "games", &slug])?;
        let reply = self.ostdb.json(&self.http, url).await?;
        ostdb_game(&reply)
    }

    async fn ostdb_detail(&self, id: &str) -> Result<AlbumPage> {
        if uuid::Uuid::parse_str(id).is_err() {
            return Err("Неверный идентификатор OSTDB.".into());
        }
        let url = endpoint(Source::Ostdb, &["api", "v1", "soundtracks", id])?;
        let json = self.ostdb.json(&self.http, url).await?;
        Ok(AlbumPage {
            album: ostdb_album(&json["data"], None, None)
                .ok_or("OSTDB не вернул метаданные альбома.")?,
            tracks: vec![],
        })
    }
}

fn endpoint(source: Source, segments: &[&str]) -> Result<Url> {
    let mut url = Url::parse(source.base()).map_err(text_error)?;
    url.path_segments_mut()
        .map_err(|_| "Неверный адрес каталога.")?
        .clear()
        .extend(segments);
    Ok(url)
}

pub fn download_url(id: &AudioId) -> Result<Url> {
    if !identifier(&id.item) || !file_name(&id.file) {
        return Err("Неверный файл Internet Archive.".into());
    }
    let mut parts = vec!["download", &id.item];
    parts.extend(id.file.split('/'));
    endpoint(Source::Archive, &parts)
}

fn words(value: &str) -> String {
    value
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '\'' {
                c
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn query_names(query: &str) -> Vec<String> {
    let mut names: Vec<_> = query
        .split('|')
        .take(3)
        .map(words)
        .filter(|name| !name.is_empty())
        .collect();
    if let Some((short, _)) = query.split_once(": ") {
        let short = words(short);
        if short.len() > 3 && !names.contains(&short) {
            names.push(short);
        }
    }
    if query.to_ascii_uppercase().contains("S.T.A.L.K.E.R") {
        names.push("STALKER".into());
    }
    if names.is_empty() {
        names.push(words(query));
    }
    names
}

fn irrelevant(title: &str) -> bool {
    let title = title.to_lowercase();
    [
        "walkthrough",
        "let's play",
        "podcast",
        "review",
        "прохождение",
        "обзор",
    ]
    .iter()
    .any(|term| title.contains(term))
}

fn rank(album: &Album, names: &[String], hints: &[Album]) -> u8 {
    let title = words(&album.title).to_lowercase();
    let exact = names
        .iter()
        .any(|name| title.contains(&name.to_lowercase()));
    let matched = hints
        .iter()
        .any(|hint| words(&hint.title).to_lowercase() == title);
    let artist = hints
        .iter()
        .filter_map(|hint| hint.artist.as_ref())
        .any(|artist| {
            album
                .artist
                .as_ref()
                .is_some_and(|value| value.eq_ignore_ascii_case(artist))
        });
    u8::from(exact) * 12
        + u8::from(matched) * 8
        + u8::from(artist) * 6
        + u8::from(album.license.is_some()) * 2
        + u8::from(album.year.is_some())
        + u8::from(album.artist.is_some())
        + u8::from(album.available.is_some_and(|count| count > 0)) * 4
}

fn identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 180
        && id != "."
        && id != ".."
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 1024
        && !name.contains('\\')
        && !name.chars().any(char::is_control)
        && name
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

fn string(value: &Value) -> Option<String> {
    let input = value
        .as_str()
        .or_else(|| value.as_array()?.first()?.as_str())?;
    let text: String = input
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(320)
        .collect();
    (!text.is_empty()).then_some(text)
}

fn number(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.trim().parse().ok())
}
fn year(value: &Value) -> Option<u16> {
    let year = number(value).or_else(|| value.as_str()?.get(..4)?.parse().ok())?;
    (1850..=2100).contains(&year).then_some(year as u16)
}
fn flag(value: &Value) -> bool {
    value == &Value::Bool(true) || value == "true" || value == "1" || value.as_u64() == Some(1)
}

fn license(value: &Value) -> Option<String> {
    let url = Url::parse(&string(value)?).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str() != Some("creativecommons.org")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let segments: Vec<_> = url.path().trim_matches('/').split('/').collect();
    match segments.as_slice() {
        ["publicdomain", "zero", "1.0"]
        | ["licenses", "by" | "by-sa" | "by-nd" | "by-nc" | "by-nc-sa" | "by-nc-nd", "1.0" | "2.0" | "2.5" | "3.0" | "4.0"] => {
            Some(format!(
                "https://creativecommons.org/{}/",
                segments.join("/")
            ))
        }
        _ => None,
    }
}

fn archive_album(value: &Value) -> Option<Album> {
    let id = string(&value["identifier"]).filter(|id| identifier(id))?;
    Some(Album {
        url: endpoint(Source::Archive, &["details", &id])
            .ok()?
            .to_string(),
        id,
        source: Source::Archive,
        title: string(&value["title"])?,
        game: None,
        igdb_id: None,
        artist: string(&value["creator"]),
        year: year(&value["year"]).or_else(|| year(&value["date"])),
        count: None,
        license: license(&value["licenseurl"]),
        cover: None,
        links: vec![],
        available: None,
    })
}

fn archive_detail(json: &Value, id: &str) -> Result<AlbumPage> {
    let data = &json["metadata"];
    let mut album = archive_album(data)
        .filter(|album| album.id == id)
        .ok_or("Альбом Internet Archive недоступен.")?;
    if data["mediatype"].as_str() != Some("audio") {
        return Err("Этот раздел Internet Archive не содержит музыкальный альбом.".into());
    }
    let files = json["files"]
        .as_array()
        .ok_or("Internet Archive не вернул список файлов.")?;
    let restricted = flag(&json["is_dark"])
        || flag(&data["access-restricted-item"])
        || flag(&data["is_dark"])
        || flag(&data["private"])
        || flag(&data["nodownload"]);
    let audio: HashMap<&str, &Value> = files
        .iter()
        .filter_map(|file| {
            let name = file["name"]
                .as_str()
                .filter(|name| file_name(name) && format_name(name).is_some())?;
            Some((name, file))
        })
        .collect();
    let mut indexes = HashMap::<&str, usize>::new();
    let mut tracks: Vec<Song> = vec![];
    for file in files {
        let Some((name, format)) = file["name"]
            .as_str()
            .and_then(|name| Some((name, format_name(name)?)))
        else {
            continue;
        };
        if !audio.contains_key(name) || tracks.len() >= 1000 {
            continue;
        }
        let original = file["original"]
            .as_str()
            .filter(|name| file["source"] == "derivative" && *name != file["name"])
            .and_then(|name| audio.get_key_value(name))
            .filter(|(_, file)| file["source"] == "original");
        let (key, main) = original.map_or((name, file), |(key, original)| (*key, *original));
        let main_restricted = restricted || flag(&main["private"]) || flag(&main["nodownload"]);
        let file_restricted = main_restricted || flag(&file["private"]) || flag(&file["nodownload"]);
        let rights_for =
            |entry: &Value| license(&entry["licenseurl"]).or_else(|| license(&entry["license"]));
        let main_license = rights_for(main);
        let explicit_file = !file["licenseurl"].is_null()
            || !file["license"].is_null()
            || !file["rights"].is_null();
        let permitted = if file_restricted {
            None
        } else if explicit_file {
            rights_for(file)
        } else {
            main_license
        };
        let index = *indexes.entry(key).or_insert_with(|| {
            let index = tracks.len();
            let title = string(&main["title"]).unwrap_or_else(|| {
                key.rsplit('/')
                    .next()
                    .unwrap_or(key)
                    .rsplit_once('.')
                    .map_or(key, |(name, _)| name)
                    .replace('_', " ")
            });
            tracks.push(Song {
                id: key.to_owned(),
                title,
                artist: string(&main["creator"]).or_else(|| string(&main["artist"])),
                number: number(&main["track"])
                    .and_then(|number| u32::try_from(number).ok())
                    .or_else(|| main["track"].as_str()?.split('/').next()?.parse().ok()),
                duration_ms: duration(&main["length"]),
                variants: vec![],
            });
            index
        });
        let song = &mut tracks[index];
        song.duration_ms = song.duration_ms.or_else(|| duration(&file["length"]));
        song.variants.push(Variant {
            id: AudioId {
                item: id.to_owned(),
                file: name.to_owned(),
            },
            format: format.into(),
            bytes: number(&file["size"]),
            license: permitted,
            restricted: file_restricted,
        });
    }
    for song in &mut tracks {
        song.variants
            .sort_by_key(|file| (file.restricted, file.format != "mp3"));
    }
    tracks.sort_by_key(|track| track.number.unwrap_or(u32::MAX));
    album.count = Some(tracks.len());
    album.available = Some(
        tracks
            .iter()
            .filter(|song| song.variants.iter().any(|file| !file.restricted))
            .count(),
    );
    album.cover = files.iter().find_map(|file| {
        let name = file["name"].as_str().filter(|name| file_name(name))?;
        if restricted
            || flag(&file["private"])
            || license(&file["licenseurl"]).is_none()
            || !matches!(
                name.rsplit('.').next()?.to_ascii_lowercase().as_str(),
                "jpg" | "jpeg" | "png" | "webp"
            )
        {
            return None;
        }
        Some(
            download_url(&AudioId {
                item: id.into(),
                file: name.into(),
            })
            .ok()?
            .to_string(),
        )
    });
    Ok(AlbumPage { album, tracks })
}

pub fn format_name(file: &str) -> Option<&'static str> {
    match file.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "mp3" => Some("mp3"),
        "ogg" | "oga" => Some("ogg"),
        "flac" => Some("flac"),
        "wav" => Some("wav"),
        _ => None,
    }
}

fn duration(value: &Value) -> Option<u64> {
    let seconds = if let Some(seconds) = value.as_f64() {
        seconds
    } else {
        value.as_str()?.split(':').try_fold(0.0, |sum, part| {
            Some(sum * 60.0 + part.parse::<f64>().ok()?)
        })?
    };
    (seconds.is_finite() && seconds > 0.0 && seconds < 86400.0).then_some((seconds * 1000.0) as u64)
}

fn artists(value: &Value) -> Option<String> {
    let decoded = value
        .as_str()
        .and_then(|value| serde_json::from_str::<Value>(value).ok());
    if let Some(list) = decoded.as_ref().unwrap_or(value).as_array() {
        let text = list
            .iter()
            .take(5)
            .filter_map(string)
            .collect::<Vec<_>>()
            .join(", ");
        return (!text.is_empty()).then_some(text);
    }
    string(value)
}

fn ostdb_album(value: &Value, game: Option<&str>, id_from_game: Option<u32>) -> Option<Album> {
    let id = string(&value["id"]).filter(|id| uuid::Uuid::parse_str(id).is_ok())?;
    let slug = string(&value["game"]["slug"]).filter(|slug| identifier(slug));
    let url = if let Some(slug) = slug {
        endpoint(Source::Ostdb, &["games", &slug]).ok()?.to_string()
    } else {
        endpoint(Source::Ostdb, &["api", "v1", "soundtracks", &id])
            .ok()?
            .to_string()
    };
    let links = [
        ("Spotify", "spotify", "spotify_url"),
        ("Apple Music", "apple_music", "apple_music_url"),
        ("Музыкальные площадки", "album_link", "album_link_url"),
    ]
    .iter()
    .filter_map(|&(label, nested, flat)| {
        let url = string(&value["streaming"][nested]).or_else(|| string(&value[flat]))?;
        let url = Url::parse(&url).ok()?;
        safe_link(&url).then(|| ServiceLink {
            label,
            url: url.to_string(),
        })
    })
    .collect();
    Some(Album {
        id,
        source: Source::Ostdb,
        title: string(&value["album_name"])?,
        game: string(&value["game"]["name"]).or_else(|| game.map(str::to_owned)),
        igdb_id: number(&value["game"]["igdb_id"])
            .and_then(|id| u32::try_from(id).ok())
            .or(id_from_game),
        artist: artists(&value["artists"]),
        year: year(&value["release_date"]).or_else(|| year(&value["release_year"])),
        count: None,
        license: None,
        url,
        cover: None,
        links,
        available: None,
    })
}

fn ostdb_game(value: &Value) -> Result<Vec<Album>> {
    let name = value["data"]["game_name"].as_str();
    let entries = value["data"]["soundtracks"]
        .as_array()
        .ok_or("OSTDB не вернул список альбомов игры.")?;
    let id = number(&value["data"]["game_igdb_id"]).and_then(|id| u32::try_from(id).ok());
    Ok(entries
        .iter()
        .take(60)
        .filter_map(|entry| ostdb_album(entry, name, id))
        .collect())
}

fn safe_link(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str() {
            Some("archive.org") => url.path() == "/" || url.path().starts_with("/details/"),
            Some("ostdb.net") => {
                url.path() == "/"
                    || url.path().starts_with("/games/")
                    || url.path().starts_with("/api/v1/soundtracks/")
            }
            Some(
                "open.spotify.com" | "music.apple.com" | "album.link" | "song.link" | "odesli.co",
            ) => true,
            Some("creativecommons.org") => {
                url.path().starts_with("/licenses/") || url.path().starts_with("/publicdomain/")
            }
            _ => false,
        }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Category {
    All,
    Archive,
    Ostdb,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    query: String,
    ticket: String,
    page: u32,
    category: Category,
    hint: Option<String>,
}

#[tauri::command]
pub async fn soundtrack_find(
    state: State<'_, AppState>,
    request: SearchRequest,
) -> Result<SearchPage> {
    let query = request.query.trim();
    if !(2..=150).contains(&query.chars().count())
        || query.chars().any(char::is_control)
        || !query.chars().any(char::is_alphanumeric)
        || !(1..=10).contains(&request.page)
    {
        return Err("Введите название игры или альбома от 2 до 150 символов.".into());
    }
    let catalog = &state.soundtracks;
    let op = catalog.operations.begin(request.ticket)?;
    let page = request.page;
    until_cancelled(op.stop.clone(), async {
        let prefs = with_database(state.inner().clone(), preferences).await?;
        let mut output = SearchPage::default();
        let mut hints = vec![];
        if prefs.ostdb && !matches!(request.category, Category::Archive) {
            match tokio::time::timeout(Duration::from_secs(8), catalog.ostdb_search(query, page))
                .await
            {
                Ok(Ok((albums, more))) => {
                    hints = albums;
                    output.more |= more;
                }
                Ok(Err(error)) => output.errors.push(error),
                Err(_) => output.errors.push("OSTDB не ответил вовремя.".into()),
            }
        } else if prefs.ostdb {
            if let Some(id) = request.hint.as_deref() {
                if let Ok(detail) = catalog.ostdb_detail(id).await {
                    hints.push(detail.album);
                }
            }
        }
        if prefs.archive && !matches!(request.category, Category::Ostdb) {
            match catalog.archive_search(query, &hints, page).await {
                Ok((albums, more)) => {
                    output.albums = albums;
                    output.more |= more;
                }
                Err(error) => output.errors.push(error),
            }
        }
        if !matches!(request.category, Category::Archive) {
            output.albums.extend(hints);
        }
        output.more &= page < 10;
        Ok(output)
    })
    .await
}

#[tauri::command]
pub async fn soundtrack_album(
    state: State<'_, AppState>,
    source: Source,
    id: String,
    ticket: String,
) -> Result<AlbumPage> {
    let catalog = &state.soundtracks;
    let op = catalog.operations.begin(ticket)?;
    until_cancelled(op.stop.clone(), async {
        let prefs = with_database(state.inner().clone(), preferences).await?;
        if !prefs.enabled(source) {
            return Err("Этот музыкальный провайдер отключён.".into());
        }
        match source {
            Source::Archive => catalog.archive_album(&id).await,
            Source::Ostdb => catalog.ostdb_detail(&id).await,
        }
    })
    .await
}

#[tauri::command]
pub async fn soundtrack_health(
    state: State<'_, AppState>,
    source: Source,
    ticket: String,
) -> Result<()> {
    let catalog = &state.soundtracks;
    let op = catalog.operations.begin(ticket)?;
    until_cancelled(op.stop.clone(), async {
        match source {
            Source::Archive => {
                let json = catalog
                    .archive
                    .json(&catalog.http, endpoint(source, &["metadata", "xfetch"])?)
                    .await?;
                if json["metadata"]["identifier"] != "xfetch" {
                    return Err("Internet Archive вернул неизвестный ответ.".into());
                }
            }
            Source::Ostdb => {
                let json = catalog
                    .ostdb
                    .json(&catalog.http, endpoint(source, &["api", "v1", "health"])?)
                    .await?;
                if json["data"]["status"] != "ok" {
                    return Err("OSTDB временно недоступен.".into());
                }
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn soundtrack_cancel(state: State<'_, AppState>, ticket: String) {
    state.soundtracks.operations.cancel(&ticket);
}

#[tauri::command]
pub fn soundtrack_open(url: String) -> Result<()> {
    let url = Url::parse(&url)
        .ok()
        .filter(safe_link)
        .ok_or("Ссылка на музыкальный источник не поддерживается.")?;
    crate::process::open_browser(url.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn soundtrack_catalog_does_not_transfer_album_rights_to_files() {
        let page = archive_detail(&json!({
            "metadata": {"identifier":"test-ost","mediatype":"audio","title":"Soundtrack",
                "licenseurl":"https://creativecommons.org/licenses/by/4.0/"},
            "files": [
                {"name":"Theme.flac","source":"original","track":"1/3","length":"2:13",
                    "licenseurl":"https://creativecommons.org/licenses/by/4.0/","size":"30000"},
                {"name":"Theme.mp3","source":"derivative","original":"Theme.flac","size":"15000"},
                {"name":"Theme.ogg","source":"original","title":"Different recording"},
                {"name":"Credits.mp3","source":"original","private":"true","licenseurl":"https://creativecommons.org/publicdomain/zero/1.0/"},
                {"name":"Playlist.m3u","source":"original"}
            ]
        }), "test-ost").unwrap();
        assert_eq!(page.album.available, Some(2));
        assert_eq!(page.tracks.len(), 3);
        let original = &page.tracks[0];
        assert_eq!(
            (original.number, original.duration_ms),
            (Some(1), Some(133_000))
        );
        assert_eq!(original.variants.len(), 2);
        assert!(original.variants.iter().all(|file| file.license.is_some()));
        assert!(page.tracks[1..]
            .iter()
            .all(|song| song.variants[0].license.is_none()));
        let public = page.tracks.iter().find(|song| song.id == "Theme.ogg").unwrap();
        let private = page.tracks.iter().find(|song| song.id == "Credits.mp3").unwrap();
        assert!(!public.variants[0].restricted);
        assert!(private.variants[0].restricted);
        let url = download_url(&AudioId {
            item: "test-ost".into(),
            file: "CD 1/A #1.mp3".into(),
        })
        .unwrap();
        assert_eq!(
            url.as_str(),
            "https://archive.org/download/test-ost/CD%201/A%20%231.mp3"
        );
    }

    #[test]
    fn soundtrack_ostdb_accepts_serialized_artist_arrays_without_artwork_rights() {
        let album = ostdb_album(&json!({
            "id": "7c943e37-7423-40e4-9bf6-0ea017ebf9ff",
            "game": {"igdb_id":9254,"name":"Subnautica","slug":"subnautica"},
            "album_name":"Subnautica (Original Game Soundtrack)",
            "artists":"[\"Simon Chylinski\"]",
            "cover_url":"https://i.scdn.co/image/example",
            "streaming":{"spotify":"https://open.spotify.com/album/example","album_link":"https://example.org/ignored"}
        }), None, None).unwrap();
        assert_eq!(album.artist.as_deref(), Some("Simon Chylinski"));
        assert_eq!(album.igdb_id, Some(9254));
        assert_eq!(album.links.len(), 1);
        assert!(album.cover.is_none() && album.license.is_none());
    }
}
