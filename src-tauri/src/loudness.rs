use crate::audio::owned_track;
use rodio::{Decoder, Source};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    path::PathBuf,
    sync::mpsc::{self, Receiver, SyncSender},
    time::Duration,
};

pub struct Loudness {
    requests: SyncSender<String>,
    results: Receiver<(String, f32)>,
    pending: HashSet<String>,
    measured: HashMap<String, f32>,
}

impl Loudness {
    pub fn new(root: PathBuf) -> Self {
        let (requests, input) = mpsc::sync_channel::<String>(2);
        let (output, results) = mpsc::channel();
        let _ = std::thread::Builder::new()
            .name("lumora-loudness".into())
            .spawn(move || {
                for name in input {
                    let correction = if owned_track(&name) {
                        File::open(root.join(&name))
                            .ok()
                            .and_then(|file| Decoder::try_from(file).ok())
                            .map(measure)
                            .unwrap_or(1.0)
                    } else {
                        1.0
                    };
                    if output.send((name, correction)).is_err() {
                        break;
                    }
                }
            });
        Self {
            requests,
            results,
            pending: HashSet::new(),
            measured: HashMap::new(),
        }
    }

    pub fn gain(&mut self, file: &str) -> f32 {
        for (name, gain) in self.results.try_iter() {
            self.pending.remove(&name);
            if self.measured.len() >= 128 {
                self.measured.clear();
            }
            self.measured.insert(name, gain);
        }
        if let Some(gain) = self.measured.get(file) {
            return *gain;
        }
        if !self.pending.contains(file) && self.requests.try_send(file.to_owned()).is_ok() {
            self.pending.insert(file.to_owned());
        }
        1.0
    }
}

fn measure(mut source: impl Source) -> f32 {
    let mut power = 0.0;
    let mut length = 0;
    let mut peak = 0.0_f32;
    // Sample a bounded set of points so music with a long intro is still representative.
    let sample_count =
        (source.sample_rate() as usize * source.channels() as usize).clamp(1, 240_000);
    let duration = source
        .total_duration()
        .unwrap_or(Duration::ZERO)
        .as_secs_f64();
    let step = if duration >= 6.0 {
        duration * 0.19
    } else {
        0.0
    };
    for index in 0..5 {
        if index > 0 {
            if step < 1.0
                || source
                    .try_seek(Duration::from_secs_f64(step * f64::from(index)))
                    .is_err()
            {
                break;
            }
        }
        let mut sample_power = 0.0;
        let mut sample_length = 0;
        for value in source.by_ref().take(if step == 0.0 {
            sample_count * 4
        } else {
            sample_count
        }) {
            if value.is_finite() {
                sample_power += f64::from(value) * f64::from(value);
                peak = peak.max(value.abs());
                sample_length += 1;
            }
        }
        if sample_length > 0 && sample_power / f64::from(sample_length) >= 0.000009 {
            power += sample_power;
            length += sample_length;
        }
    }
    if length == 0 {
        return 1.0;
    }
    let rms = (power / f64::from(length)).sqrt() as f32;
    (0.16 / rms).clamp(0.25, 2.0).min(0.92 / peak)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    #[test]
    fn audio_loudness_adjusts_songs_but_does_not_boost_silence() {
        let tone = |peak: f32| {
            SamplesBuffer::new(
                1,
                8000,
                (0..16_000)
                    .map(|x| (x as f32 * 0.5).sin() * peak)
                    .collect::<Vec<_>>(),
            )
        };
        assert!(measure(tone(0.04)) > 1.5);
        assert!(measure(tone(0.8)) < 0.5);
        assert_eq!(measure(tone(0.0)), 1.0);
    }
}
