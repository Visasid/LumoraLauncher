// Original Lumora theme "Ночное свечение". All instruments are synthesized.
import { mkdirSync, writeFileSync } from "node:fs";

const rate = 24000;
const beat = 60 / 70;
const bars = 12;
const length = Math.round(rate * beat * 4 * bars);
const left = new Float32Array(length);
const right = new Float32Array(length);
const tau = Math.PI * 2;
const chords = [
  { pad: [38, 45, 53, 60, 64], pattern: [69, 72, 76, 77] },
  { pad: [34, 41, 50, 57, 60], pattern: [69, 74, 77, 72] },
  { pad: [41, 48, 57, 64, 67], pattern: [69, 76, 79, 72] },
  { pad: [36, 48, 55, 62, 64], pattern: [67, 74, 76, 72] },
];

const hz = note => 440 * 2 ** ((note - 69) / 12);
const smooth = fraction => {
  const value = Math.max(0, Math.min(1, fraction));
  return value * value * (3 - 2 * value);
};

function addVoice(start, seconds, pan, render) {
  const first = Math.round(start * rate);
  const samples = Math.round(seconds * rate);
  const l = Math.sqrt((1 - pan) / 2);
  const r = Math.sqrt((1 + pan) / 2);
  for (let offset = 0; offset < samples; offset++) {
    const index = ((first + offset) % length + length) % length;
    const sample = render(offset / rate);
    left[index] += sample * l;
    right[index] += sample * r;
  }
}

function pad(note, when, volume, pan, variation) {
  const sustain = beat * 4;
  const tail = 1.45;
  const f = hz(note);
  const phase = variation * 0.72;
  addVoice(when - 0.16, sustain + tail, pan, t => {
    const env = smooth(t / 1.22) * smooth((sustain + tail - t) / tail);
    const drift = Math.sin(tau * 0.27 * t + phase) * 0.075;
    const fundamental = Math.sin(tau * f * t + drift + phase);
    const overtones = 0.19 * Math.sin(tau * f * 2 * t + phase) + 0.09 * Math.sin(tau * f * 3 * t + drift);
    return volume * env * (fundamental + overtones + 0.16 * Math.sin(tau * f * 1.002 * t));
  });
}

function pluck(note, when, volume, pan) {
  const f = hz(note);
  for (const [delay, decay, echo, side] of [[0, 0.8, 1, 1], [beat * 0.75, 0.9, 0.24, -1], [beat * 1.5, 1.03, 0.11, 1]]) {
    addVoice(when + delay, 2.8, pan * side, t => {
      const attack = smooth(t / 0.045);
      const release = Math.exp(-t / decay) * smooth((2.8 - t) / 0.45);
      const softKeys = Math.sin(tau * f * t) + 0.23 * Math.sin(tau * f * 2.002 * t) * Math.exp(-t * 1.3)
        + 0.10 * Math.sin(tau * f * 3.006 * t) * Math.exp(-t * 3.4);
      return volume * echo * attack * release * softKeys;
    });
  }
}

for (let bar = 0; bar < bars; bar++) {
  const chord = chords[bar % chords.length];
  const start = bar * beat * 4;
  for (const [voice, note] of chord.pad.entries()) {
    pad(note, start, voice === 0 ? 0.049 : 0.024, [0, -0.28, 0.34, -0.48, 0.51][voice], voice + bar % 4);
  }
  const spacing = bar < 4 ? [0.5, 1.5, 2.5, 3.25] : bar < 8 ? [0.25, 1.5, 2.0, 3.5] : [0.5, 1.75, 2.75];
  for (const [index, offset] of spacing.entries()) {
    const voice = bar % 3 === 1 ? (index + 1) % chord.pattern.length : index;
    pluck(chord.pattern[voice], start + beat * offset, (index === 0 ? 0.057 : 0.038) * (bar > 8 ? 0.78 : 1), index % 2 ? 0.35 : -0.35);
  }
}

const bytes = Buffer.alloc(44 + length * 4);
bytes.write("RIFF");
bytes.writeUInt32LE(bytes.length - 8, 4);
bytes.write("WAVEfmt ", 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(2, 22);
bytes.writeUInt32LE(rate, 24);
bytes.writeUInt32LE(rate * 4, 28);
bytes.writeUInt16LE(4, 32);
bytes.writeUInt16LE(16, 34);
bytes.write("data", 36);
bytes.writeUInt32LE(length * 4, 40);

for (let index = 0; index < length; index++) {
  const edge = smooth(Math.min(index, length - index - 1) / (rate * 0.18));
  bytes.writeInt16LE(Math.round(Math.tanh(left[index] * 2.8) * edge * 32760), 44 + index * 4);
  bytes.writeInt16LE(Math.round(Math.tanh(right[index] * 2.8) * edge * 32760), 46 + index * 4);
}
mkdirSync("src-tauri/assets", { recursive: true });
writeFileSync("src-tauri/assets/lumora-ambient.wav", bytes);
