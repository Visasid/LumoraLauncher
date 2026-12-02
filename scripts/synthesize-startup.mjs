// Original Lumora chime, rendered once as mono PCM for offline playback.
import { mkdirSync, writeFileSync } from "node:fs";
const sampleRate = 24000;
const length = Math.round(sampleRate * 2.35);
const data = Buffer.alloc(44 + length * 2);
data.write("RIFF");
data.writeUInt32LE(data.length - 8, 4);
data.write("WAVEfmt ", 8);
data.writeUInt32LE(16, 16);
data.writeUInt16LE(1, 20);
data.writeUInt16LE(1, 22);
data.writeUInt32LE(sampleRate, 24);
data.writeUInt32LE(sampleRate * 2, 28);
data.writeUInt16LE(2, 32);
data.writeUInt16LE(16, 34);
data.write("data", 36);
data.writeUInt32LE(length * 2, 40);
const tones = [
  [0.02, 220, 0.22, 0.46],
  [0.32, 440, 0.19, 0.3],
  [0.58, 659.255, 0.2, 0.32],
  [0.87, 987.767, 0.1, 0.25],
];
for (let index = 0; index < length; index++) {
  const t = index / sampleRate;
  let sample = 0;
  for (const [start, freq, gain, decay] of tones) {
    for (const [delay, echo] of [
      [0, 1],
      [0.09, 0.19],
      [0.21, 0.09],
    ]) {
      const s = t - start - delay;
      if (s < 0) continue;
      const envelope =
        (1 - Math.exp(-s / (freq === 220 ? 0.14 : 0.026))) *
        Math.exp(-s / decay);
      sample +=
        gain *
        echo *
        envelope *
        (Math.sin(2 * Math.PI * freq * s) +
          0.12 * Math.sin(2 * Math.PI * freq * 2.01 * s));
    }
  }
  data.writeInt16LE(
    Math.round(sample * 24000 * Math.min(1, (length - index) / 1200)),
    44 + index * 2,
  );
}
mkdirSync("public/sound", { recursive: true });
writeFileSync("public/sound/startup.wav", data);
