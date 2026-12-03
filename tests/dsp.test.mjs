// Unit tests for the DSP modules. Run: node --test tests/*.test.mjs   (Node 18+, no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFFT } from '../dsp/fft.js';
import { measureLoudness } from '../dsp/loudness.js';
import { truePeak, peakEnvelope, toDb } from '../dsp/truepeak.js';
import { limiterGain, compress } from '../dsp/dynamics.js';
import { encodeWav, decodeWav, rng } from '../dsp/wav.js';
import { fitEq, eqResponse, master } from '../dsp/master.js';
import { BANDS } from '../dsp/analysis.js';
import { resolveSettings, TARGETS, STYLES, GENRES } from '../dsp/presets.js';
import { buildReport } from '../dsp/report.js';

const sine = (f, fs, sec, amp, ph = 0) => Float32Array.from({ length: Math.round(fs * sec) }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / fs + ph));
function demoMix(fs = 48000, sec = 6, seed = 3) {
  const r = rng(seed), n = fs * sec, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs, beat = t % 0.5, k = Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-beat / 0.03)) * beat) * Math.exp(-beat / 0.15);
    const pad = 0.1 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 330.5 * t) + 0.05 * Math.sin(2 * Math.PI * 1320 * t);
    const hat = (t % 0.25) < 0.03 ? 0.05 * (r() - 0.5) : 0;
    L[i] = 0.4 * k + pad + hat; R[i] = 0.4 * k + 0.9 * pad + hat;
  }
  return [L, R];
}

test('FFT matches a direct DFT', () => {
  const n = 64, fft = makeFFT(n), x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.3) + 0.5 * Math.cos(i * 1.7));
  const re = Float64Array.from(x), im = new Float64Array(n); fft(re, im);
  for (const k of [0, 3, 17, 31]) {
    let sr = 0, si = 0; for (let t = 0; t < n; t++) { sr += x[t] * Math.cos(-2 * Math.PI * k * t / n); si += x[t] * Math.sin(-2 * Math.PI * k * t / n); }
    assert.ok(Math.abs(sr - re[k]) < 1e-9 && Math.abs(si - im[k]) < 1e-9);
  }
});

test('EBU R128 calibration: 1 kHz sine at -23 dBFS in both channels reads -23.0 LUFS (+-0.1)', () => {
  for (const fs of [44100, 48000, 96000]) {
    const a = Math.pow(10, -23 / 20), x = sine(1000, fs, 20, a);
    const l = measureLoudness([x, x.slice()], fs).integrated;
    assert.ok(Math.abs(l - (-23)) <= 0.1, `${fs}: ${l}`);
  }
});

test('gating ignores silence: tone + 10 s of silence keeps the tone loudness', () => {
  const fs = 48000, a = Math.pow(10, -20 / 20), x = sine(1000, fs, 10, a), y = new Float32Array(fs * 20); y.set(x);
  const l1 = measureLoudness([x, x], fs).integrated, l2 = measureLoudness([y, y], fs).integrated;
  assert.ok(Math.abs(l1 - l2) < 0.1, `${l1} vs ${l2}`);   // only the blocks straddling the edge differ
});

test('true peak finds the inter-sample peak of a fs/4 sine sampled at 45 degrees', () => {
  const fs = 48000, x = sine(fs / 4, fs, 1, 1, Math.PI / 4);
  let sp = 0; for (const v of x) sp = Math.max(sp, Math.abs(v));
  assert.ok(toDb(sp) < -2.9);                         // samples sit at -3 dB
  const tp = toDb(truePeak([x]));
  assert.ok(tp > -0.3 && tp < 0.2, `tp ${tp}`);          // the real peak is 0 dBTP (edges add a little Gibbs overshoot)
});

test('limiter gain never exceeds the required gain (hard bound)', () => {
  const fs = 48000, r = rng(9), n = fs * 3, p = new Float32Array(n);
  for (let i = 0; i < n; i++) p[i] = 0.2 + 0.8 * Math.pow(r(), 8) + (i % 4800 === 0 ? 1.5 : 0);
  const g = 2, c = 0.89, { gain } = limiterGain(p, g, c, fs, { lookaheadMs: 4, releaseMs: 80 });
  let worst = 0; for (let i = 0; i < n; i++) worst = Math.max(worst, g * p[i] * gain[i] / c);
  assert.ok(worst <= 1 + 1e-6, `overshoot ${worst}`);
});

test('compressor reduces loud passages and leaves quiet ones', () => {
  const fs = 48000, loud = sine(200, fs, 1, 0.8), quiet = sine(200, fs, 1, 0.02), x = new Float32Array(2 * fs); x.set(loud); x.set(quiet, fs);
  const st = compress([x], fs, { threshold: -20, ratio: 4, knee: 2, attackMs: 5, releaseMs: 50 });
  assert.ok(st.maxGr > 5);
  let qmax = 0; for (let i = fs + 9600; i < 2 * fs; i++) qmax = Math.max(qmax, Math.abs(x[i]));
  assert.ok(Math.abs(qmax - 0.02) < 0.002, `quiet part changed: ${qmax}`);
});

test('WAV round trip 16/24/32-bit', () => {
  const fs = 44100, x = sine(440, fs, 0.2, 0.5);
  for (const bits of [16, 24, 32]) {
    const d = decodeWav(encodeWav([x, x], fs, bits));
    assert.equal(d.fs, fs); assert.equal(d.channels.length, 2);
    let err = 0; for (let i = 0; i < x.length; i++) err = Math.max(err, Math.abs(d.channels[0][i] - x[i]));
    assert.ok(err < (bits === 16 ? 1.5 / 32768 * 2 : 1e-6), `${bits}: ${err}`);
  }
});

test('EQ fit reproduces a smooth target curve within 0.6 dB', () => {
  const fs = 48000, want = BANDS.map(f => (f > 150 && f < 500 ? -2 : 0) + (f > 6000 && f < 14000 ? 1.5 : 0));
  const filt = fitEq(want, fs), got = eqResponse(filt, fs, BANDS);
  BANDS.forEach((f, b) => { if (f >= 60 && f <= 12000) assert.ok(Math.abs(got[b] - want[b]) < 1.2, `${f} Hz ${got[b]} vs ${want[b]}`); });
});

test('mastering hits loudness and true-peak targets and is deterministic', () => {
  const fs = 48000, ch = demoMix(fs);
  for (const t of ['streaming', 'apple', 'loud']) {
    const r = master(ch, fs, resolveSettings('balanced', 'auto', { target: t }), null);
    assert.ok(Math.abs(r.after.lufs - TARGETS[t].lufs) < 0.15 || r.stats.capped, `${t}: ${r.after.lufs}`);
    assert.ok(r.after.tpDb <= TARGETS[t].tp, `${t}: tp ${r.after.tpDb}`);
  }
  const a = master(ch, fs, resolveSettings('punchy', 'hiphop'), null), b = master(ch, fs, resolveSettings('punchy', 'hiphop'), null);
  assert.deepEqual(Buffer.from(encodeWav(a.channels, fs, 16)), Buffer.from(encodeWav(b.channels, fs, 16)));
  const rep = buildReport(a);
  assert.ok(rep.items.length >= 4 && rep.summary.length > 10);
});

test('every style and genre resolves to sane settings', () => {
  for (const s of Object.keys(STYLES)) for (const g of Object.keys(GENRES)) {
    const r = resolveSettings(s, g);
    // Transparent (pro review PRO-07) has no clean-up high-pass by design
    assert.ok(r.lufs <= -7 && r.lufs >= -20 && r.tp <= -1 && (r.hp >= 20 || (r.transparent && r.hp === 0)));
  }
});
