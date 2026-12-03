// Limiter-only tests (REVIEW_FABLE_2 task 2): the true-peak limiter must not distort sustained bass.
// Harmonics are measured with a 2^17-point Blackman-Harris FFT after the first second; pilot IM as in the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFFT } from '../dsp/fft.js';
import { peakEnvelope } from '../dsp/truepeak.js';
import { limiterGain } from '../dsp/dynamics.js';

const SR = 44100, N = 6 * SR;
const mk = f => { const a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = f(i / SR); return [a]; };
export const LIM_SIGNALS = {
  steady55: mk(t => 0.5 * Math.sin(2 * Math.PI * 55 * t)),
  steady41: mk(t => 0.5 * Math.sin(2 * Math.PI * 41 * t)),
  swing55: mk(t => Math.sin(2 * Math.PI * 55 * t) * 0.5 * Math.pow(10, -6 * (1 + Math.sin(2 * Math.PI * 2 * t)) / 20)),
};
export function powerSpectrum(x, start = SR) {
  const M = 1 << 17, re = new Float64Array(M), im = new Float64Array(M);
  for (let i = 0; i < M; i++) { const w = 0.35875 - 0.48829 * Math.cos(2 * Math.PI * i / M) + 0.14128 * Math.cos(4 * Math.PI * i / M) - 0.01168 * Math.cos(6 * Math.PI * i / M); re[i] = (x[start + i] || 0) * w; }
  makeFFT(M)(re, im);
  const P = new Float64Array(M / 2); for (let k = 0; k < M / 2; k++) P[k] = re[k] * re[k] + im[k] * im[k];
  return { P, df: SR / M };
}
const band = ({ P, df }, f0, w = 5) => { let s = 0; for (let k = Math.max(0, Math.floor((f0 - w) / df)); k <= Math.ceil((f0 + w) / df) && k < P.length; k++) s += P[k]; return s; };
export function harmonicsDb(y, f0) { const S = powerSpectrum(y); let h = 0; for (let k = 2; k < 12; k++) h += band(S, f0 * k); return 10 * Math.log10(h / band(S, f0) + 1e-30); }
export function limitAt(ch, driveDb, o = {}) {
  const p0 = peakEnvelope(ch, 16, 7, 0); let pk = 0; for (const v of p0) if (v > pk) pk = v;
  const g = Math.pow(10, driveDb / 20) / pk, lim = limiterGain(p0, g, 1, SR, o);
  const y = new Float32Array(N); let over = 0;
  for (let i = 0; i < N; i++) { y[i] = ch[0][i] * g * lim.gain[i]; if (g * p0[i] * lim.gain[i] > 1.00001) over++; }
  return { y, over, lim };
}

for (const drive of [3, 6]) for (const f0 of [41, 55]) {
  test(`limiter: steady ${f0} Hz at ${drive} dB of gain reduction has harmonics <= -90 dB and no overs`, () => {
    const { y, over, lim } = limitAt(LIM_SIGNALS['steady' + f0], drive);
    const h = harmonicsDb(y, f0);
    assert.equal(over, 0);
    assert.ok(Math.abs(lim.maxGr - drive) < 0.3, `gr ${lim.maxGr}`);
    assert.ok(h <= -90, `${f0} Hz @${drive} dB: harmonics ${h.toFixed(1)} dB`);
  });
}
test('limiter: 55 Hz with a 12 dB level swing at 6 dB of gain reduction: harmonics <= -52 dB, no overs', () => {
  const { y, over } = limitAt(LIM_SIGNALS.swing55, 6);
  const h = harmonicsDb(y, 55);
  assert.equal(over, 0);
  assert.ok(h <= -52, `swing: ${h.toFixed(1)} dB`);
});
test('limiter: random peaks never exceed the ceiling (true-peak bound)', () => {
  let s = 7; const r = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  const x = new Float32Array(N); for (let i = 0; i < N; i++) x[i] = r() * (i % 9000 < 300 ? 3 : 0.4);
  const { over } = limitAt([x], 9);
  assert.equal(over, 0);
});
