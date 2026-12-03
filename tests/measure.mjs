// Print our meter's numbers for WAV files as JSON lines: integrated LUFS, LRA, true peak, 1/3-octave bands.
import fs from 'node:fs';
import { decodeWav } from '../dsp/wav.js';
import { measureLoudness } from '../dsp/loudness.js';
import { truePeak, toDb } from '../dsp/truepeak.js';
import { analyseSpectrum } from '../dsp/analysis.js';
for (const f of process.argv.slice(2)) {
  const b = fs.readFileSync(f), { channels, fs: rate } = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const t0 = performance.now(); const l = measureLoudness(channels, rate); const t1 = performance.now(); const tp = toDb(truePeak(channels)); const t2 = performance.now();
  console.log(JSON.stringify({ file: f, lufs: l.integrated, lra: l.lra, tp, bands: analyseSpectrum(channels, rate).bands, msLoud: Math.round(t1 - t0), msTp: Math.round(t2 - t1) }));
}
