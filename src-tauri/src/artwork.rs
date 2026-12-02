use crate::{
    db::{Database, Result},
    library::text_error,
};
use image::{AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};

pub const MAX_IMAGE: usize = 24 * 1024 * 1024;
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    Grid,
    Wide,
    Hero,
    Logo,
    Icon,
}
impl Slot {
    pub const ALL: [Self; 5] = [Self::Grid, Self::Wide, Self::Hero, Self::Logo, Self::Icon];
    pub fn key(self) -> &'static str {
        match self {
            Self::Grid => "grid",
            Self::Wide => "wide",
            Self::Hero => "hero",
            Self::Logo => "logo",
            Self::Icon => "icon",
        }
    }
    fn from_key(key: &str) -> Result<Self> {
        Self::ALL
            .into_iter()
            .find(|slot| slot.key() == key)
            .ok_or("Неизвестный тип изображения.".into())
    }
    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Grid | Self::Wide => "grids",
            Self::Hero => "heroes",
            Self::Logo => "logos",
            Self::Icon => "icons",
        }
    }
    fn media_kind(self) -> &'static str {
        match self {
            Self::Grid | Self::Wide => "cover",
            _ => self.key(),
        }
    }
    fn limits(self) -> (u32, u32) {
        match self {
            Self::Grid => (850, 1280),
            Self::Wide => (1300, 760),
            Self::Hero => (2560, 1440),
            Self::Logo => (1250, 550),
            Self::Icon => (256, 256),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub file: String,
    pub thumbnail: String,
    pub animation: Option<String>,
    pub provider: String,
    pub provider_id: Option<String>,
    pub credit: Option<String>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameArtwork {
    pub assets: BTreeMap<Slot, Asset>,
    pub match_id: Option<u32>,
}
pub type ArtworkIndex = BTreeMap<String, GameArtwork>;

pub struct Picture {
    files: Vec<(String, Vec<u8>)>,
    pub file: String,
    pub thumbnail: String,
    pub animation: Option<String>,
}
pub struct Origin {
    pub provider: &'static str,
    pub provider_id: Option<String>,
    pub credit: Option<String>,
}

fn decode_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    limits
}
fn bounded_dimensions(width: u32, height: u32) -> Result<()> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 24_000_000 {
        return Err("Размер изображения превышает допустимый предел.".into());
    }
    Ok(())
}

fn still(bytes: &[u8], format: ImageFormat) -> Result<(DynamicImage, bool)> {
    let cursor = Cursor::new(bytes);
    match format {
        ImageFormat::WebP => {
            let mut decoder =
                image::codecs::webp::WebPDecoder::new(cursor.clone()).map_err(text_error)?;
            let (w, h) = decoder.dimensions();
            bounded_dimensions(w, h)?;
            decoder.set_limits(decode_limits()).map_err(text_error)?;
            if decoder.has_animation() {
                let frame = decoder
                    .into_frames()
                    .next()
                    .ok_or("Анимация не содержит кадров.")?
                    .map_err(text_error)?;
                return Ok((DynamicImage::ImageRgba8(frame.into_buffer()), true));
            }
        }
        ImageFormat::Gif => {
            let mut decoder = image::codecs::gif::GifDecoder::new(cursor).map_err(text_error)?;
            let (w, h) = decoder.dimensions();
            bounded_dimensions(w, h)?;
            decoder.set_limits(decode_limits()).map_err(text_error)?;
            let mut frames = decoder.into_frames();
            let frame = frames
                .next()
                .ok_or("GIF не содержит кадров.")?
                .map_err(text_error)?;
            return Ok((
                DynamicImage::ImageRgba8(frame.into_buffer()),
                frames.next().transpose().map_err(text_error)?.is_some(),
            ));
        }
        _ => {}
    }
    let mut reader = ImageReader::with_format(cursor, format);
    reader.limits(decode_limits());
    let decoder = reader.into_decoder().map_err(text_error)?;
    let (w, h) = decoder.dimensions();
    bounded_dimensions(w, h)?;
    DynamicImage::from_decoder(decoder)
        .map(|image| (image, false))
        .map_err(text_error)
}

impl Picture {
    pub fn read(path: &Path, slot: Slot) -> Result<Self> {
        let file = fs::File::open(path).map_err(text_error)?;
        let mut bytes = vec![];
        file.take((MAX_IMAGE + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(text_error)?;
        Self::prepare(bytes, slot)
    }
    pub fn prepare(bytes: Vec<u8>, slot: Slot) -> Result<Self> {
        if bytes.len() > MAX_IMAGE {
            return Err("Изображение больше 24 МБ.".into());
        }
        let format = image::guess_format(&bytes)
            .map_err(|_| "Выберите PNG, JPEG, WebP, GIF или ICO.".to_string())?;
        if !matches!(
            format,
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::WebP
                | ImageFormat::Gif
                | ImageFormat::Ico
        ) {
            return Err("Формат изображения не поддерживается.".into());
        }
        let (image, animated) =
            still(&bytes, format).map_err(|e| format!("Не удалось прочитать изображение. {e}"))?;
        // Include the slot so resizing policies cannot reuse an incompatible derivative.
        let mut hasher = Sha256::new();
        hasher.update(slot.key());
        hasher.update(&bytes);
        let hash: String = hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let file = format!("{hash}-full.webp");
        let thumbnail = format!("{hash}-thumb.webp");
        let (w, h) = slot.limits();
        let encode = |picture: DynamicImage| -> Result<Vec<u8>> {
            let mut out = Cursor::new(Vec::new());
            picture
                .write_to(&mut out, ImageFormat::WebP)
                .map_err(text_error)?;
            Ok(out.into_inner())
        };
        let mut files = vec![
            (file.clone(), encode(image.thumbnail(w, h))?),
            (thumbnail.clone(), encode(image.thumbnail(576, 576))?),
        ];
        let animation = if animated && matches!(slot, Slot::Grid | Slot::Wide | Slot::Hero) {
            if image.width() > 1920 || image.height() > 1920 {
                return Err("Анимированное изображение должно помещаться в 1920 × 1920.".into());
            }
            let name = format!(
                "{hash}-motion.{}",
                if format == ImageFormat::Gif {
                    "gif"
                } else {
                    "webp"
                }
            );
            files.push((name.clone(), bytes));
            Some(name)
        } else {
            None
        };
        Ok(Self {
            files,
            file,
            thumbnail,
            animation,
        })
    }
    pub(crate) fn store(&self, root: &Path) -> Result<()> {
        fs::create_dir_all(root).map_err(text_error)?;
        for (name, bytes) in &self.files {
            let dest = root.join(name);
            if dest.is_file() {
                continue;
            }
            let temp = root.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
            let result = (|| {
                let mut out = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&temp)?;
                out.write_all(bytes)?;
                out.sync_data()?;
                drop(out);
                fs::rename(&temp, &dest)
            })();
            if result.is_err() {
                let _ = fs::remove_file(&temp);
            }
            result.map_err(text_error)?;
        }
        Ok(())
    }
}

pub(crate) fn owned_name(name: &str) -> bool {
    name.split_once('-').is_some_and(|(hash, variant)| {
        hash.len() == 64
            && hash.bytes().all(|c| c.is_ascii_hexdigit())
            && matches!(
                variant,
                "thumb.webp" | "full.webp" | "motion.webp" | "motion.gif"
            )
    })
}

impl Database {
    pub fn artwork(&self) -> Result<ArtworkIndex> {
        let mut result = ArtworkIndex::new();
        let mut query = self
            .connection
            .prepare("SELECT game_id,external_id FROM external_ids WHERE provider='steamgriddb'")
            .map_err(text_error)?;
        let rows = query
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(text_error)?;
        for row in rows {
            let (id, external) = row.map_err(text_error)?;
            if let Ok(external) = external.parse::<u32>() {
                result.entry(id).or_default().match_id = Some(external);
            }
        }
        let mut query=self.connection.prepare("SELECT game_id,artwork_slot,path,thumbnail_path,animation_path,provider,provider_id,credit FROM media WHERE artwork_slot IS NOT NULL AND owned_cache=1").map_err(text_error)?;
        let rows = query
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    Asset {
                        file: r.get(2)?,
                        thumbnail: r.get(3)?,
                        animation: r.get(4)?,
                        provider: r.get(5)?,
                        provider_id: r.get(6)?,
                        credit: r.get(7)?,
                    },
                ))
            })
            .map_err(text_error)?;
        for row in rows {
            let (id, key, asset) = row.map_err(text_error)?;
            if owned_name(&asset.file)
                && owned_name(&asset.thumbnail)
                && asset.animation.as_ref().is_none_or(|name| owned_name(name))
            {
                result
                    .entry(id)
                    .or_default()
                    .assets
                    .insert(Slot::from_key(&key)?, asset);
            }
        }
        Ok(result)
    }

    pub fn set_picture(
        &self,
        root: &Path,
        id: &str,
        slot: Slot,
        picture: Picture,
        origin: Origin,
    ) -> Result<ArtworkIndex> {
        self.require_game(id)?;
        picture.store(root)?;
        self.connection.execute("INSERT INTO media(game_id,kind,path,provider,provider_id,owned_cache,artwork_slot,thumbnail_path,animation_path,credit)
           VALUES(?1,?2,?3,?4,?5,1,?6,?7,?8,?9) ON CONFLICT(game_id,artwork_slot) WHERE artwork_slot IS NOT NULL
           DO UPDATE SET path=excluded.path,provider=excluded.provider,provider_id=excluded.provider_id,owned_cache=1,thumbnail_path=excluded.thumbnail_path,animation_path=excluded.animation_path,credit=excluded.credit",
           params![id,slot.media_kind(),picture.file,origin.provider,origin.provider_id,slot.key(),picture.thumbnail,picture.animation,origin.credit]).map_err(text_error)?;
        self.artwork()
    }

    pub fn forget_picture(&self, id: &str, slot: Slot) -> Result<ArtworkIndex> {
        self.require_game(id)?;
        self.connection
            .execute(
                "DELETE FROM media WHERE game_id=?1 AND artwork_slot=?2",
                params![id, slot.key()],
            )
            .map_err(text_error)?;
        self.artwork()
    }

    pub fn match_art(&self, id: &str, external: u32) -> Result<()> {
        self.require_game(id)?;
        self.connection
            .execute(
                "INSERT INTO external_ids(game_id,provider,external_id) VALUES(?1,'steamgriddb',?2)
            ON CONFLICT(game_id,provider) DO UPDATE SET external_id=excluded.external_id",
                params![id, external.to_string()],
            )
            .map_err(text_error)?;
        Ok(())
    }

    pub fn art_match(&self, id: &str) -> Result<Option<u32>> {
        self.require_game(id)?;
        let external: Option<String> = self
            .connection
            .query_row(
                "SELECT external_id FROM external_ids WHERE game_id=?1 AND provider='steamgriddb'",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(text_error)?;
        Ok(external.and_then(|value| value.parse().ok()))
    }

    pub fn prune_cache(&self, root: &Path, index: &ArtworkIndex) -> Result<usize> {
        let used: HashSet<_> = index
            .values()
            .flat_map(|game| game.assets.values())
            .flat_map(|art| {
                [
                    Some(art.file.as_str()),
                    Some(art.thumbnail.as_str()),
                    art.animation.as_deref(),
                ]
                .into_iter()
                .flatten()
            })
            .collect();
        let mut count = 0;
        match fs::read_dir(root) {
            Ok(files) => {
                for file in files {
                    let file = file.map_err(text_error)?;
                    let name = file.file_name();
                    if file.file_type().map_err(text_error)?.is_file()
                        && name
                            .to_str()
                            .is_some_and(|n| owned_name(n) && !used.contains(n))
                    {
                        if fs::remove_file(file.path()).is_ok() {
                            count += 1;
                        }
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(text_error(e)),
        }
        Ok(count)
    }
}

pub fn cache_root(directory: &Path) -> PathBuf {
    directory.join("artwork")
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{
        codecs::gif::{GifEncoder, Repeat},
        Delay, Frame, Rgba, RgbaImage,
    };

    #[test]
    fn gif_has_a_cached_first_frame_and_survives_reopen() {
        let root = std::env::temp_dir().join(format!("lumora-art-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let input = root.join("original.gif");
        let mut bytes = Vec::new();
        {
            let mut encoder = GifEncoder::new(&mut bytes);
            encoder.set_repeat(Repeat::Infinite).unwrap();
            for color in [[255, 0, 0, 255], [0, 0, 255, 255]] {
                encoder
                    .encode_frame(Frame::from_parts(
                        RgbaImage::from_pixel(5, 8, Rgba(color)),
                        0,
                        0,
                        Delay::from_numer_denom_ms(250, 1),
                    ))
                    .unwrap();
            }
        }
        fs::write(&input, &bytes).unwrap();
        let cache = cache_root(&root);
        let db = Database::initialize(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        db.match_art("rpg", 2254).unwrap();
        let picture = Picture::read(&input, Slot::Grid).unwrap();
        let animation = picture.animation.clone().unwrap();
        let thumb = picture.thumbnail.clone();
        let result = db
            .set_picture(
                &cache,
                "rpg",
                Slot::Grid,
                picture,
                Origin {
                    provider: "local",
                    provider_id: None,
                    credit: None,
                },
            )
            .unwrap();
        assert_eq!(result["rpg"].match_id, Some(2254));
        assert_eq!(fs::read(cache.join(&animation)).unwrap(), bytes);
        let first = image::open(cache.join(&thumb)).unwrap().to_rgba8();
        assert_eq!(first.get_pixel(0, 0), &Rgba([255, 0, 0, 255]));
        let reopened = Database::initialize(db.connection).unwrap();
        let index = reopened.bootstrap().unwrap().artwork;
        assert_eq!(
            index["rpg"].assets[&Slot::Grid].animation.as_deref(),
            Some(animation.as_str())
        );
        assert_eq!(reopened.prune_cache(&cache, &index).unwrap(), 0);
        let index = reopened.forget_picture("rpg", Slot::Grid).unwrap();
        assert_eq!(reopened.prune_cache(&cache, &index).unwrap(), 3);
        assert!(input.is_file());
        fs::remove_file(input).unwrap();
        fs::remove_dir(cache).unwrap();
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn invalid_files_and_asset_paths_are_rejected() {
        assert!(Picture::prepare(b"<svg></svg>".to_vec(), Slot::Logo).is_err());
        assert!(Picture::prepare(vec![0; MAX_IMAGE + 1], Slot::Hero).is_err());
        assert!(!owned_name("../other.webp"));
        assert!(!owned_name("fixture-full.png"));
    }
}
