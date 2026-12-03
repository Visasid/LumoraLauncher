use crate::{
    audio::{AudioStatus, Cue, Order, Playlist, Settings, Track, BUILTIN_TRACK},
    db::Result,
    loudness::Loudness,
    music_positions::Positions,
};
use rodio::{buffer::SamplesBuffer, Decoder, OutputStream, OutputStreamBuilder, Sink};
use std::{
    fs::File,
    io::Cursor,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Clone)]
pub struct Runtime {
    send: Sender<Message>,
    status: Arc<Mutex<AudioStatus>>,
    generation: Arc<AtomicU64>,
}

#[derive(Clone)]
pub struct Scene {
    pub key: String,
    pub playlist: Playlist,
    pub settings: Settings,
    pub paused: bool,
}

enum Message {
    Scene(Scene),
    Cue(Cue, u8),
    Save(Sender<()>),
}

struct Deck {
    sink: Sink,
    index: usize,
    gain: f32,
    volume: f32,
    adjustment: f32,
    start: Duration,
}

struct Engine {
    root: PathBuf,
    stream: Option<OutputStream>,
    scene: Option<Scene>,
    current: Option<Deck>,
    outgoing: Option<Deck>,
    fade: Duration,
    effects: Vec<Sink>,
    order: Vec<usize>,
    cursor: usize,
    stopped: bool,
    positions: Positions,
    loudness: Loudness,
    error: Option<String>,
    startup_count: u64,
}

impl Runtime {
    pub fn new(root: PathBuf, positions: PathBuf) -> Result<Self> {
        let (send, receive) = mpsc::channel();
        let status = Arc::new(Mutex::new(AudioStatus::default()));
        let output = status.clone();
        std::thread::Builder::new()
            .name("lumora-audio".into())
            .spawn(move || Engine::new(root, positions).run(receive, output))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            send,
            status,
            generation: Default::default(),
        })
    }

    pub fn request(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub fn scene(&self, request: u64, scene: Scene) -> Result<()> {
        if request != self.generation.load(Ordering::Relaxed) {
            return Ok(());
        }
        self.send
            .send(Message::Scene(scene))
            .map_err(|_| "Музыка временно недоступна.".into())
    }

    pub fn cue(&self, kind: Cue, volume: u8) -> Result<()> {
        if volume > 0 {
            self.send
                .send(Message::Cue(kind, volume))
                .map_err(|_| "Звук временно недоступен.".to_string())?;
        }
        Ok(())
    }

    pub fn status(&self) -> AudioStatus {
        self.status
            .lock()
            .map(|status| status.clone())
            .unwrap_or_default()
    }

    pub fn flush(&self) {
        let (done, completion) = mpsc::channel();
        if self.send.send(Message::Save(done)).is_ok() {
            let _ = completion.recv_timeout(Duration::from_millis(600));
        }
    }
}

impl Engine {
    fn new(root: PathBuf, positions: PathBuf) -> Self {
        let loudness = Loudness::new(root.clone());
        Self {
            root,
            stream: None,
            scene: None,
            current: None,
            outgoing: None,
            fade: Duration::ZERO,
            effects: vec![],
            order: vec![],
            cursor: 0,
            stopped: false,
            positions: Positions::new(positions),
            loudness,
            error: None,
            startup_count: 0,
        }
    }

    fn run(mut self, receive: Receiver<Message>, status: Arc<Mutex<AudioStatus>>) {
        let mut last = Instant::now();
        let mut next_checkpoint = last + Duration::from_secs(8);
        loop {
            let fade_active = self.outgoing.is_some()
                || self.current.as_ref().is_some_and(|deck| {
                    let goal = if self
                        .scene
                        .as_ref()
                        .is_some_and(|scene| target_volume(scene) > 0.0)
                    {
                        1.0
                    } else {
                        0.0
                    };
                    (deck.gain - goal).abs() > 0.0001
                });
            let timeout = if fade_active {
                Duration::from_millis(25)
            } else if self.current.is_some() || !self.effects.is_empty() {
                Duration::from_millis(200)
            } else {
                Duration::from_secs(2)
            };
            match receive.recv_timeout(timeout) {
                Ok(Message::Scene(scene)) => self.change_scene(scene),
                Ok(Message::Cue(cue, volume)) => match self.play_cue(cue, volume) {
                    Ok(()) if matches!(cue, Cue::Startup) => self.startup_count += 1,
                    Ok(()) => {}
                    Err(error) => self.error = Some(error),
                },
                Ok(Message::Save(done)) => {
                    self.checkpoint();
                    let _ = done.send(());
                }
                Err(RecvTimeoutError::Disconnected) => {
                    self.checkpoint();
                    break;
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            let now = Instant::now();
            self.tick(now.duration_since(last).min(Duration::from_millis(50)));
            last = now;
            if now >= next_checkpoint {
                self.checkpoint();
                next_checkpoint = now + Duration::from_secs(8);
            }
            let playing = self
                .current
                .as_ref()
                .is_some_and(|deck| !deck.sink.is_paused() && deck.gain > 0.0);
            let track = self
                .current
                .as_ref()
                .and_then(|deck| self.scene.as_ref()?.playlist.tracks.get(deck.index))
                .map(|track| track.title.clone());
            if let Ok(mut latest) = status.lock() {
                let position_ms = self
                    .current
                    .as_ref()
                    .map_or(0, |deck| deck.sink.get_pos().as_millis() as u64);
                *latest = AudioStatus {
                    track,
                    playing,
                    position_ms,
                    music_gain: self.current.as_ref().map_or(1.0, |deck| deck.adjustment),
                    startup_count: self.startup_count,
                    error: self.error.clone(),
                };
            }
        }
    }

    fn ensure_stream(&mut self) -> Result<&OutputStream> {
        if self.stream.is_none() {
            self.stream = Some(
                OutputStreamBuilder::open_default_stream()
                    .map_err(|_| "Windows не предоставила устройство вывода звука.")?,
            );
        }
        Ok(self.stream.as_ref().expect("configured above"))
    }

    fn remember(&mut self) {
        let Some(scene) = &self.scene else {
            return;
        };
        let Some(deck) = &self.current else {
            return;
        };
        if !scene.settings.remember_position || deck.sink.empty() {
            return;
        }
        let Some(track) = scene.playlist.tracks.get(deck.index) else {
            return;
        };
        self.positions
            .insert(&scene.key, track, deck.sink.get_pos().max(deck.start));
    }

    fn checkpoint(&mut self) {
        self.remember();
        let _ = self.positions.save();
    }

    fn change_scene(&mut self, next: Scene) {
        let retain = self.scene.as_ref().is_some_and(|scene| {
            scene.key == next.key
                && scene.playlist.tracks == next.playlist.tracks
                && scene.playlist.order == next.playlist.order
        });
        self.fade = Duration::from_millis(u64::from(next.settings.fade_ms));
        if !next.settings.remember_position {
            self.positions.clear();
            let _ = self.positions.save();
        }
        if !retain {
            if next.settings.remember_position {
                self.remember();
            }
            self.outgoing = self.current.take();
            self.order = track_order(&next.playlist);
            self.cursor = 0;
            if next.settings.remember_position {
                if let Some(track) = self.positions.track(&next.key, &next.playlist.tracks) {
                    if let Some(position) = self.order.iter().position(|&n| n == track) {
                        self.cursor = position;
                    }
                }
            }
            self.error = None;
            self.stopped = false;
        } else if next.playlist.repeat
            && self
                .scene
                .as_ref()
                .is_some_and(|scene| !scene.playlist.repeat)
        {
            self.stopped = false;
            self.cursor = 0;
        }
        self.scene = Some(next);
    }

    fn tick(&mut self, delta: Duration) {
        self.effects.retain(|effect| !effect.empty());
        let step = if self.fade.is_zero() {
            1.0
        } else {
            delta.as_secs_f32() / self.fade.as_secs_f32()
        };
        let scene = self.scene.as_ref();
        let volume = scene.map_or(0.0, target_volume);
        let fade_gain = |gain: f32, target: f32| {
            if gain < target {
                (gain + step).min(target)
            } else {
                (gain - step).max(target)
            }
        };
        if let Some(deck) = &mut self.outgoing {
            deck.gain = fade_gain(deck.gain, 0.0);
            deck.sink.set_volume(deck.gain * deck.volume);
            if deck.gain == 0.0 || deck.sink.empty() {
                self.outgoing = None;
            }
        }
        if let Some(deck) = &mut self.current {
            if volume > 0.0 {
                let correction = scene
                    .filter(|scene| scene.settings.normalize_volume)
                    .and_then(|scene| scene.playlist.tracks.get(deck.index))
                    .filter(|track| track.file != BUILTIN_TRACK)
                    .map_or(1.0, |track| self.loudness.gain(&track.file));
                let adjustment_step = delta.as_secs_f32() * 4.0;
                deck.adjustment +=
                    (correction - deck.adjustment).clamp(-adjustment_step, adjustment_step);
                deck.volume = (volume * deck.adjustment).min(1.0);
                deck.gain = fade_gain(deck.gain, 1.0);
                deck.sink.play();
            } else {
                deck.gain = fade_gain(deck.gain, 0.0);
                if deck.gain == 0.0 {
                    deck.sink.pause();
                }
            }
            deck.sink.set_volume(deck.gain * deck.volume);
        }
        if volume > 0.0 && !self.stopped && !self.order.is_empty() {
            if self.current.as_ref().is_some_and(|deck| deck.sink.empty()) {
                self.current = None;
                if let Some(scene) = self.scene.as_ref() {
                    self.positions.remove(&scene.key);
                    match following(self.cursor, self.order.len(), &scene.playlist) {
                        Some(next) => self.cursor = next,
                        None => self.stopped = true,
                    }
                }
            }
            if !self.stopped && self.current.is_none() {
                if let Err(error) = self.open_track() {
                    self.error = Some(error);
                    self.stopped = true;
                }
            }
        }
        if self.current.is_none() && self.outgoing.is_none() && self.effects.is_empty() {
            self.stream = None;
        }
    }

    fn open_track(&mut self) -> Result<()> {
        let scene = self.scene.as_ref().expect("active playlist");
        let index = self.order[self.cursor];
        let track = scene.playlist.tracks[index].clone();
        let start = if scene.settings.remember_position {
            self.positions.get(&scene.key, &track)
        } else {
            None
        }
        .unwrap_or_else(|| Duration::from_secs(u64::from(track.start)));
        let sink = Sink::connect_new(self.ensure_stream()?.mixer());
        sink.set_volume(0.0);
        if track.file == BUILTIN_TRACK {
            sink.append(builtin_theme()?);
        } else {
            sink.append(decode(&self.root, &track)?);
        }
        let start = if !start.is_zero() && sink.try_seek(start).is_ok() {
            start
        } else {
            Duration::ZERO
        };
        self.current = Some(Deck {
            sink,
            index,
            gain: 0.0,
            volume: 0.0,
            adjustment: 1.0,
            start,
        });
        self.error = None;
        Ok(())
    }

    fn play_cue(&mut self, cue: Cue, volume: u8) -> Result<()> {
        let sink = Sink::connect_new(self.ensure_stream()?.mixer());
        sink.set_volume(f32::from(volume) / 100.0);
        match cue {
            Cue::Startup => sink.append(
                Decoder::try_from(Cursor::new(
                    include_bytes!("../../public/sound/startup.wav").as_slice(),
                ))
                .map_err(|_| "Звук запуска недоступен.")?,
            ),
            other => sink.append(tone(other)),
        }
        if self.effects.len() >= 8 {
            self.effects.remove(0);
        }
        self.effects.push(sink);
        Ok(())
    }
}

fn target_volume(scene: &Scene) -> f32 {
    if scene.paused || !scene.settings.music_enabled {
        return 0.0;
    }
    f32::from(scene.settings.music_volume) * f32::from(scene.playlist.volume) / 10000.0
}

pub fn decode(root: &Path, track: &Track) -> Result<Decoder<std::io::BufReader<File>>> {
    let file = File::open(root.join(&track.file))
        .map_err(|_| format!("Файл «{}» не найден.", track.title))?;
    Decoder::try_from(file).map_err(|_| format!("Не удалось декодировать «{}».", track.title))
}

fn builtin_theme() -> Result<Decoder<Cursor<&'static [u8]>>> {
    Decoder::try_from(Cursor::new(
        include_bytes!("../assets/lumora-ambient.wav").as_slice(),
    ))
    .map_err(|_| "Встроенная тема Lumora недоступна.".into())
}

fn following(cursor: usize, count: usize, playlist: &Playlist) -> Option<usize> {
    if playlist.order == Order::RepeatTrack {
        return Some(cursor);
    }
    if cursor + 1 < count {
        return Some(cursor + 1);
    }
    playlist.repeat.then_some(0)
}

fn track_order(playlist: &Playlist) -> Vec<usize> {
    let mut order: Vec<_> = (0..playlist.tracks.len()).collect();
    if playlist.order == Order::Shuffle {
        for i in (1..order.len()).rev() {
            let j = (uuid::Uuid::new_v4().as_u128() % (i as u128 + 1)) as usize;
            order.swap(i, j);
        }
    }
    order
}

fn tone(cue: Cue) -> SamplesBuffer {
    let notes: &[f32] = match cue {
        Cue::Select => &[659.25],
        Cue::Page => &[523.25, 783.99],
        Cue::Menu => &[392.00, 523.25],
        Cue::Confirm => &[523.25, 659.25, 783.99],
        Cue::Back => &[659.25, 440.00],
        Cue::Achievement => &[523.25, 659.25, 783.99],
        Cue::RareAchievement => &[392.00, 523.25, 659.25, 783.99],
        Cue::Startup => &[],
    };
    let sample_rate = 24000;
    let award = matches!(cue, Cue::Achievement | Cue::RareAchievement);
    let spacing = if award { 0.075 } else { 0.027 };
    let duration = if award { 0.38 } else { 0.13 };
    let samples = (0..((duration + spacing * notes.len() as f32) * sample_rate as f32) as usize)
        .map(|index| {
            let time = index as f32 / sample_rate as f32;
            notes
                .iter()
                .enumerate()
                .map(|(i, frequency)| {
                    let t = time - i as f32 * spacing;
                    if !(0.0..duration).contains(&t) {
                        return 0.0;
                    }
                    let attack = (t / 0.008).min(1.0);
                    let release = (1.0 - t / duration).powi(3);
                    let phase = std::f32::consts::TAU * frequency * t;
                    (phase.sin() + 0.15 * (phase * 2.0).sin()) * attack * release * 0.11
                })
                .sum()
        })
        .collect::<Vec<f32>>();
    SamplesBuffer::new(1, sample_rate, samples)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::Source;

    #[test]
    fn audio_builtin_theme_decodes_to_stereo_music() {
        let mut source = builtin_theme().unwrap();
        assert_eq!(source.channels(), 2);
        assert!(source
            .total_duration()
            .is_some_and(|duration| duration.as_secs() >= 40));
        assert!(source
            .by_ref()
            .take(48_000)
            .any(|sample| sample.abs() > 0.02));
    }

    #[test]
    fn audio_playlist_order_and_repeat() {
        let mut playlist = Playlist {
            repeat: false,
            ..Default::default()
        };
        assert_eq!(following(0, 2, &playlist), Some(1));
        assert_eq!(following(1, 2, &playlist), None);
        playlist.repeat = true;
        assert_eq!(following(1, 2, &playlist), Some(0));
        playlist.order = Order::RepeatTrack;
        assert_eq!(following(1, 2, &playlist), Some(1));
        assert!(tone(Cue::Confirm).any(|sample| sample != 0.0));
    }
}
