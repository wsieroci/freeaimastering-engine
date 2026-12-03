// Pilot-tone intermodulation (REVIEW_FABLE_2 task 7): a sustained 41 Hz sub + a kick every 0.5 s + a 5 kHz pilot at
// -34 dB, mastered to -11 LUFS. Ducking of the whole mix by the kick shows up as sidebands around the pilot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { master } from '../dsp/master.js';
import { resolveSettings } from '../dsp/presets.js';
import { powerSpectrum } from './limiter.test.mjs';

const SR = 44100, N = 12 * SR;
export function subKickPilot(level = 0.25) {
  const L = new Float32Array(N);
  for (let i = 0; i < N; i++) { const t = i / SR, p = t % 0.5; L[i] = level * (0.35 * Math.sin(2 * Math.PI * 41 * t) + 0.5 * Math.sin(2 * Math.PI * (50 * p + 110 * (1 - Math.exp(-p * 40)) / 40)) * Math.exp(-p * 18) + 0.01 * Math.sin(2 * Math.PI * 5000 * t)); }
  return [L, L.slice()];
}
export function pilotImDb(y) {
  const S = powerSpectrum(y, 2 * SR), band = (a, b) => { let s = 0; for (let k = Math.floor(a / S.df); k <= Math.ceil(b / S.df); k++) s += S.P[k]; return s; };
  const pil = band(4985, 5015), sb = band(4550, 5450) - pil;
  return 10 * Math.log10(sb / pil);
}
for (const [style, genre, target] of [['balanced', 'hiphop', 'competitive'], ['balanced', 'auto', 'competitive']]) {
  test(`pilot-tone IM at -11 LUFS (${style}, ${genre}) <= -34 dB`, () => {
    const r = master(subKickPilot(), SR, resolveSettings(style, genre, { target }), null);
    const im = pilotImDb(r.channels[0]);
    assert.ok(Math.abs(r.after.lufs - -11) < 0.5, `loudness ${r.after.lufs}`);
    assert.ok(im <= -34, `IM ${im.toFixed(1)} dB`);
  });
}
