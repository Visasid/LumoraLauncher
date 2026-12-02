use crate::artwork::Slot;
use reqwest::Url;
use serde::Deserialize;
use std::collections::BTreeMap;

const CDN: &str = "https://shared.steamstatic.com";
type Localized = BTreeMap<String, String>;

#[derive(Deserialize)]
pub struct Link {
    id: AppId,
    metadata: Option<Metadata>,
}

impl Link {
    pub fn app_id(&self) -> Option<u32> {
        match &self.id {
            AppId::Number(id) => Some(*id),
            AppId::Text(id) => id.parse().ok(),
        }
        .filter(|id| *id != 0)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum AppId {
    Number(u32),
    Text(String),
}

#[derive(Deserialize)]
struct Metadata {
    store_asset_mtime: Option<u64>,
    header_image_full: Option<Localized>,
    library_capsule_full: Option<Variants>,
    library_hero_full: Option<Variants>,
    library_logo_full: Option<Variants>,
    icon: Option<String>,
    clienticon: Option<String>,
}

#[derive(Deserialize)]
struct Variants {
    image: Option<Localized>,
    image2x: Option<Localized>,
}

#[derive(Clone)]
pub struct Original {
    pub slot: Slot,
    pub id: String,
    pub url: Url,
    pub width: u32,
    pub height: u32,
}

fn image_path(app: u32, filename: &str, mtime: Option<u64>) -> Option<Url> {
    if filename.is_empty()
        || filename
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        || !filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'.'))
    {
        return None;
    }
    let mut url = Url::parse(&format!(
        "{CDN}/store_item_assets/steam/apps/{app}/{filename}"
    ))
    .ok()?;
    if let Some(time) = mtime {
        url.query_pairs_mut().append_pair("t", &time.to_string());
    }
    Some(url)
}

fn locale(files: &Localized) -> Option<&str> {
    files
        .get("russian")
        .or_else(|| files.get("english"))
        .or_else(|| files.values().next())
        .map(String::as_str)
}

pub fn images(links: Vec<Link>) -> Vec<Original> {
    let mut result: Vec<Original> = Vec::new();
    for link in links.into_iter().take(8) {
        let Some(app) = link.app_id() else {
            continue;
        };
        let Some(data) = link.metadata.filter(|_| app != 0) else {
            continue;
        };
        let mut add = |slot, label, url: Url, width, height| {
            if !result
                .iter()
                .any(|image| image.slot == slot && image.url == url)
            {
                result.push(Original {
                    slot,
                    id: format!("{app}:{label}"),
                    url,
                    width,
                    height,
                });
            }
        };
        if let Some(url) = data
            .header_image_full
            .as_ref()
            .and_then(locale)
            .and_then(|filename| image_path(app, filename, data.store_asset_mtime))
        {
            add(Slot::Wide, "header", url, 460, 215);
        }
        for (slot, variants, sizes) in [
            (
                Slot::Grid,
                data.library_capsule_full,
                [(1200, 1800), (600, 900)],
            ),
            (
                Slot::Hero,
                data.library_hero_full,
                [(3840, 1240), (1920, 620)],
            ),
            (Slot::Logo, data.library_logo_full, [(0, 0), (0, 0)]),
        ] {
            let Some(variants) = variants else {
                continue;
            };
            for (files, (width, height), scale) in [
                (variants.image2x, sizes[0], "2x"),
                (variants.image, sizes[1], "1x"),
            ] {
                if let Some(url) = files
                    .as_ref()
                    .and_then(locale)
                    .and_then(|filename| image_path(app, filename, data.store_asset_mtime))
                {
                    add(slot, scale, url, width, height);
                }
            }
        }
        for (hash, extension, label) in [
            (data.clienticon, "ico", "client_icon"),
            (data.icon, "jpg", "community_icon"),
        ] {
            if let Some(hash) =
                hash.filter(|hash| hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                let url = Url::parse(&format!(
                    "{CDN}/community_assets/images/apps/{app}/{hash}.{extension}"
                ))
                .expect("Steam icon path");
                add(Slot::Icon, label, url, 0, 0);
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steam_originals_use_platform_metadata_and_prefer_localized_files() {
        let links: Vec<Link> = serde_json::from_str(r#"[{
            "id":"1233570","metadata":{
                "store_asset_mtime":44,
                "header_image_full":{"english":"itemhash/header.jpg","russian":"itemhash/header_russian.jpg"},
                "library_capsule_full":{"image2x":{"english":"library_600x900_2x.jpg"}},
                "library_hero_full":{"image":{"english":"library_hero.jpg"}},
                "library_logo_full":{"image":{"english":"logo.png"}},
                "icon":"a5583fa5e07defaeb3a3ade0b4936767265dd660"
            }
        }]"#).unwrap();
        let results = images(links);
        assert_eq!(results[0].url.as_str(),"https://shared.steamstatic.com/store_item_assets/steam/apps/1233570/itemhash/header_russian.jpg?t=44");
        for slot in Slot::ALL {
            assert!(results.iter().any(|image| image.slot == slot));
        }
        assert!(image_path(1233570, "../foo.jpg", None).is_none());
        assert!(image_path(1233570, "//other.example/header.jpg", None).is_none());
    }
}
