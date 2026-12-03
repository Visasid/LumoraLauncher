use crate::audio::{owned_track, Track, BUILTIN_TRACK};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, BufReader, Write},
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const CAPACITY: usize = 128;
const MAX_BYTES: u64 = 64 * 1024;

#[derive(Deserialize, Serialize)]
struct Position {
    file: String,
    start: u32,
    milliseconds: u64,
    updated: u64,
}

pub struct Positions {
    path: PathBuf,
    values: BTreeMap<String, Position>,
    dirty: bool,
}

impl Positions {
    pub fn new(path: PathBuf) -> Self {
        let values = File::open(&path)
            .ok()
            .filter(|file| file.metadata().is_ok_and(|meta| meta.len() <= MAX_BYTES))
            .and_then(|file| {
                serde_json::from_reader::<_, BTreeMap<String, Position>>(BufReader::new(file)).ok()
            })
            .unwrap_or_default()
            .into_iter()
            .filter(|(key, position)| {
                valid_key(key)
                    && (owned_track(&position.file)
                        || (key == "lumora-theme" && position.file == BUILTIN_TRACK))
                    && position.start <= 21600
                    && position.milliseconds <= 96 * 3600 * 1000
            })
            .collect();
        Self {
            path,
            values,
            dirty: false,
        }
    }

    pub fn track(&self, key: &str, tracks: &[Track]) -> Option<usize> {
        let value = self.values.get(key)?;
        tracks.iter().position(|track| same_track(value, track))
    }

    pub fn get(&self, key: &str, track: &Track) -> Option<Duration> {
        self.values
            .get(key)
            .filter(|position| same_track(position, track))
            .map(|position| Duration::from_millis(position.milliseconds))
    }

    pub fn insert(&mut self, key: &str, track: &Track, time: Duration) {
        let milliseconds = time.as_millis() as u64;
        if !valid_key(key)
            || self
                .get(key, track)
                .is_some_and(|current| current.as_millis() == time.as_millis())
        {
            return;
        }
        if self.values.len() >= CAPACITY && !self.values.contains_key(key) {
            if let Some(oldest) = self
                .values
                .iter()
                .min_by_key(|(_, position)| position.updated)
                .map(|(key, _)| key.clone())
            {
                self.values.remove(&oldest);
            }
        }
        self.values.insert(
            key.to_owned(),
            Position {
                file: track.file.clone(),
                start: track.start,
                milliseconds,
                updated: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
            },
        );
        self.dirty = true;
    }

    pub fn remove(&mut self, key: &str) {
        self.dirty |= self.values.remove(key).is_some();
    }

    pub fn clear(&mut self) {
        if !self.values.is_empty() {
            self.values.clear();
            self.dirty = true;
        }
    }

    pub fn save(&mut self) -> io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        if self.values.is_empty() {
            match fs::remove_file(&self.path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        } else {
            if let Some(parent) = self.path.parent() {
                fs::create_dir_all(parent)?;
            }
            let temporary = self
                .path
                .with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
            let result = (|| {
                let mut file = File::create_new(&temporary)?;
                serde_json::to_writer(&mut file, &self.values)?;
                file.flush()?;
                file.sync_all()?;
                drop(file);
                fs::rename(&temporary, &self.path)
            })();
            if result.is_err() {
                let _ = fs::remove_file(temporary);
            }
            result?;
        }
        self.dirty = false;
        Ok(())
    }
}

fn same_track(position: &Position, track: &Track) -> bool {
    position.file == track.file && position.start == track.start
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 100
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_positions_survive_restart_and_follow_the_same_track_and_offset() {
        let path = std::env::temp_dir().join(format!("lumora-music-{}.json", uuid::Uuid::new_v4()));
        let mut positions = Positions::new(path.clone());
        let track = Track {
            file: format!("{}.wav", "a".repeat(32)),
            title: "Theme".into(),
            start: 3,
            volume: 100,
            provider: Default::default(),
        };
        positions.insert("global", &track, Duration::from_secs(10));
        positions.save().unwrap();
        positions.insert("global", &track, Duration::from_secs(13));
        positions.save().unwrap();

        let mut restored = Positions::new(path.clone());
        assert_eq!(
            restored.get("global", &track),
            Some(Duration::from_secs(13))
        );
        let changed = Track {
            start: 5,
            ..track.clone()
        };
        assert_eq!(restored.get("global", &changed), None);
        assert_eq!(restored.track("global", &[changed, track]), Some(1));

        restored.clear();
        restored.save().unwrap();
        assert!(!path.exists());
    }
}
