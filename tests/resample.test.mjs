// Sample-rate conversion (REVIEW_FABLE_2 task 13): 48 -> 44.1 kHz of a 1 kHz and a 19 kHz tone, aliasing and imaging
// below -110 dB; passband ripple <= 0.01 dB to 20 kHz; also 96 -> 48 and 44.1 -> 48.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFFT } from '../dsp/fft.js';
import { resample, resampleDesign } from '../dsp/resample.js';

function spurDb(y, fs, f0) {
  // Kaiser (beta 20) window: sidelobes ~-150 dB, so -110 dB spurs are measurable
  const M = 1 << 16, re = new Float64Array(M), im = new Float64Array(M), off = 8192;
  const I0 = x => { let s = 1, t = 1; for (let k = 1; k < 80; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; }, b = 20, i0 = I0(b);
  for (let i = 0; i < M; i++) { const r = 2 * i / (M - 1) - 1; re[i] = y[off + i] * I0(b * Math.sqrt(1 - r * r)) / i0; }
  makeFFT(M)(re, im);
  const P = k => re[k] * re[k] + im[k] * im[k], k0 = Math.round(f0 / fs * M), W = 40;
  let sig = 0, spur = 0; for (let k = 1; k < M / 2; k++) { if (Math.abs(k - k0) <= W) sig += P(k); else spur = Math.max(spur, P(k)); }
  return 10 * Math.log10(spur / sig);
}
const tone = (f, fs, sec) => Float32Array.from({ length: Math.round(fs * sec) }, (_, i) => 0.5 * Math.sin(2 * Math.PI * f * i / fs));

for (const [fin, fout] of [[48000, 44100], [96000, 48000], [44100, 48000], [96000, 44100]]) for (const f of [1000, 19000]) {
  test(`resample ${fin} -> ${fout}: ${f} Hz tone, strongest spur <= -110 dB`, () => {
    const [y] = resample([tone(f, fin, 2)], fin, fout);
    assert.equal(y.length, Math.round(2 * fout));
    const s = spurDb(y, fout, f);
    assert.ok(s <= -110, `spur ${s.toFixed(1)} dB`);
  });
}
test('resample: passband ripple <= 0.01 dB up to 20 kHz (48 -> 44.1)', () => {
  const d = resampleDesign(48000, 44100);
  // response of each polyphase branch is normalised; check the prototype magnitude via the summed phases
  let lo = 0, hi = -1e9;
  for (let f = 20; f <= 20000; f += 97) {
    let re = 0, im = 0; const fsU = 48000 * d.L;
    for (let p = 0; p < d.L; p++) for (let j = 0; j < d.taps; j++) { const k = p + d.L * j, w = 2 * Math.PI * f * k / fsU; re += d.ph[p][j] * Math.cos(w); im -= d.ph[p][j] * Math.sin(w); }
    const db = 20 * Math.log10(Math.hypot(re, im) / d.L); lo = Math.min(lo, db); hi = Math.max(hi, db);
  }
  assert.ok(hi - lo <= 0.01 && Math.abs(hi) < 0.01, `ripple ${(hi - lo).toFixed(4)} dB, max ${hi.toFixed(4)}`);
});
test('resample: level and timing kept (1 kHz at 48 -> 44.1, peak within 0.01 dB, zero-crossing aligned)', () => {
  const x = tone(1000, 48000, 1), [y] = resample([x], 48000, 44100);
  let pk = 0; for (let i = 2000; i < 40000; i++) pk = Math.max(pk, Math.abs(y[i]));
  assert.ok(Math.abs(20 * Math.log10(pk / 0.5)) < 0.01, `peak ${pk}`);
  // compare with the ideal sine at 44.1 kHz
  let e = 0, s = 0; for (let i = 2000; i < 40000; i++) { const r = 0.5 * Math.sin(2 * Math.PI * 1000 * i / 44100); e += (y[i] - r) ** 2; s += r * r; }
  assert.ok(10 * Math.log10(e / s) < -90, `error ${(10 * Math.log10(e / s)).toFixed(1)} dB`);
});
