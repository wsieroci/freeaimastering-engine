// Tests for the musician-score work (MUSICIAN_SCORE_FABLE_2026-12-01.md, "path to 10/10"). Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { master, analyse, eqResponse } from '../dsp/master.js';
import { resolveSettings } from '../dsp/presets.js';
import { buildReport } from '../dsp/report.js';
import { rng } from '../dsp/wav.js';
import { BANDS } from '../dsp/analysis.js';

function mix(fs = 44100, sec = 8, seed = 5, tilt = 0) {
  const r = rng(seed), n = fs * sec, L = new Float32Array(n), R = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fs, beat = t % 0.5, k = Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-beat / 0.03)) * beat) * Math.exp(-beat / 0.15);
    const pad = 0.1 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 330.5 * t) + 0.05 * Math.sin(2 * Math.PI * 1320 * t);
    const nz = r() - 0.5; lp += 0.2 * (nz - lp);
    const hat = (t % 0.25) < 0.03 ? 0.06 * (tilt > 0 ? nz : lp) : 0;
    L[i] = 0.35 * k + pad + hat + 0.01 * (tilt > 0 ? nz : lp); R[i] = 0.35 * k + 0.9 * pad + hat + 0.01 * (tilt > 0 ? nz : lp);
  }
  return [L, R];
}

// ---------------------------------------------------------------- M1 reference: tone only by default
test('M1: with a reference the chosen loudness target is kept (tone only by default)', () => {
  const song = mix(44100, 8, 5, 0), ref = analyse(mix(44100, 8, 9, 1).map(c => c.map(v => v * 0.2)), 44100);
  assert.ok(ref.lufs < -20, 'the reference is quiet');
  const st = resolveSettings('balanced', 'hiphop', { target: 'competitive' });
  const res = master(song, 44100, st, ref);
  assert.ok(Math.abs(res.after.lufs - -11) < 0.6 || res.stats.capped, `target -11 kept, got ${res.after.lufs}`);
  assert.equal(res.decisions.lufs, -11);
  const rep = buildReport(res);
  assert.ok(rep.items.some(i => i.k === 'reference' && /not the reference/.test(i.text)));
  // loudness matching on request
  const res2 = master(song, 44100, Object.assign({}, st, { refLoud: true }), ref);
  assert.equal(Math.round(res2.decisions.lufs * 10), Math.round(Math.max(-20, ref.lufs) * 10));
});

test('M1 + REF-12 (2026-12-08): reference strength 0 = the normal master\'s EQ, the amount moves in a straight line, caps hold', () => {
  const song = mix(44100, 6, 5, 0), ref = analyse(mix(44100, 6, 9, 1), 44100);
  const st = resolveSettings('balanced', 'auto', {});
  const rN = master(song, 44100, st, null);
  const r0 = master(song, 44100, Object.assign({}, st, { refStrength: 0 }), ref);
  assert.deepEqual(r0.decisions.corrective, rN.decisions.corrective, '0 % = exactly the filters of the master without a reference');
  const r1 = master(song, 44100, Object.assign({}, st, { refStrength: 1 }), ref);
  assert.ok(r1.decisions.corrective.length > 0, 'full strength moves the EQ');
  const r6 = master(song, 44100, st, ref);
  const f = r1.decisions.refFit, f6 = r6.decisions.refFit;
  assert.ok(f && f6 && f.reach > 0 && f.reach <= 1, 'decisions.refFit with the reach of the guard');
  assert.ok(f.gap1 < f.gapN && f6.gap1 < f.gapN + 1e-9 && f.gap1 <= f6.gap1 + 0.05, 'closer to the reference than the normal master, 100 % at least as close as 60 %');
  const resp = q => eqResponse(q, 44100, Array.from({ length: 112 }, (_, i) => 30 * 2 ** (i / 12)));
  // steps audit 2026-12-09 (wip): the caps grow from 5 / 4 dB at 60 % (and below) to 10 / 8 dB at 100 %
  for (const v of resp(r1.decisions.corrective)) assert.ok(v >= -10.0 - 1e-6 && v <= 8.0 + 1e-6, `reference EQ within the stated caps at 100 % (${v})`);
  for (const v of resp(r6.decisions.corrective)) assert.ok(v >= -5.0 - 1e-6 && v <= 4.0 + 1e-6, `reference EQ within the stated caps at 60 % (${v})`);
  const rep = buildReport(r1).items.find(i => i.k === 'eq');
  assert.match(rep.text, /capped at 10\.0 dB of cut and 8\.0 dB of boost/);
  assert.match(buildReport(r6).items.find(i => i.k === 'eq').text, /capped at 5\.0 dB of cut and 4\.0 dB of boost/);
  assert.ok(!/\. every/.test(rep.text), 'no lower-case sentence start');
});

// ---------------------------------------------------------------- M9 de-esser
import { deEss } from '../dsp/dynamics.js';
import { biquad, applyCascade } from '../dsp/filters.js';
function voice(fs, sec, withS) {
  const r = rng(3), n = fs * sec, x = new Float32Array(n), nz = new Float32Array(n);
  for (let i = 0; i < n; i++) nz[i] = r() - 0.5;
  applyCascade(nz, [biquad('highpass', fs, 6000, 0, 0.7), biquad('lowpass', fs, 8000, 0, 0.7)]);
  for (let i = 0; i < n; i++) {
    const t = i / fs; let v = 0;
    for (let h = 1; h <= 12; h++) v += 0.12 / h * Math.sin(2 * Math.PI * 180 * h * t);
    const inS = withS && (t % 0.5) > 0.3 && (t % 0.5) < 0.38;
    x[i] = Math.min(1, t / 0.05) * v * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t)) + (inS ? 1.2 * nz[i] : 0);   // 50 ms fade-in: no start click
  }
  return x;
}
const bandDb = (x, fs, from, to) => { const y = applyCascade(x, [biquad('highpass', fs, 6000, 0, 0.7), biquad('lowpass', fs, 8000, 0, 0.7)], new Float32Array(x.length)); let s = 0, k = 0; for (let i = 0; i < x.length; i++) { const t = i / fs; if ((t % 0.5) > from && (t % 0.5) < to) { s += y[i] * y[i]; k++; } } return 10 * Math.log10(s / k + 1e-30); };

test('M9: the de-esser takes about the set amount off sibilant bursts and leaves the rest', () => {
  const fs = 44100, x = voice(fs, 4, true), y = [x.slice()];
  const st = deEss(y, fs, 6);
  assert.ok(st.maxGr > 4 && st.maxGr <= 6.001, `max ${st.maxGr}`);
  const red = bandDb(x, fs, 0.31, 0.37) - bandDb(y[0], fs, 0.31, 0.37);
  assert.ok(red > 3.5 && red < 7, `burst reduced by ${red.toFixed(2)} dB`);
  // between bursts (after the 60 ms release) almost nothing changes
  let d = 0, e = 0; for (let i = 0; i < x.length; i++) { const t = (i / fs) % 0.5; if (t > 0.05 && t < 0.25) { d += (x[i] - y[0][i]) ** 2; e += x[i] ** 2; } }
  assert.ok(10 * Math.log10(d / e) < -60, 'idle parts untouched');
});

test('M9: with nothing sibilant the de-esser returns the samples bit for bit; range 0 is off', () => {
  const fs = 48000, x = voice(fs, 3, false), y = [x.slice()];
  deEss(y, fs, 6);
  let same = true; for (let i = 0; i < x.length; i++) if (x[i] !== y[0][i]) { same = false; break; }
  assert.ok(same);
  assert.ok(deEss([x.slice()], fs, 0).skipped);
  const song = mix(44100, 6, 5, 0), st = resolveSettings('balanced', 'auto', {});
  const a = master(song.map(c => c.slice()), 44100, st, null), b = master(song.map(c => c.slice()), 44100, Object.assign({}, st, { deess: 0 }), null);
  assert.deepEqual(Array.from(a.channels[0].subarray(0, 5000)), Array.from(b.channels[0].subarray(0, 5000)));
  assert.equal(a.stats.deess, null);
});

// ---------------------------------------------------------------- M5 start and end
import { findSilence, trimDefault, trimRegion, applyFades } from '../dsp/edit.js';
test('M5: silence at the start/end is found, trimmed by the default rule and fades are raised-cosine', () => {
  const fs = 44100, n = fs * 20, x = new Float32Array(n);
  for (let i = Math.round(1.5 * fs); i < Math.round(6.3 * fs); i++) x[i] = 0.3 * Math.sin(i * 0.05);
  const sil = findSilence([x], fs);
  assert.ok(Math.abs(sil.head / fs - 1.5) < 0.011 && Math.abs(sil.tail / fs - 13.7) < 0.011, `${sil.head / fs} ${sil.tail / fs}`);
  assert.ok(trimDefault(sil, fs));
  const r = trimRegion(sil, fs, true);
  assert.ok(Math.abs(r.start / fs - 1.3) < 0.011 && Math.abs((r.start + r.len) / fs - 6.8) < 0.011);
  assert.deepEqual(trimRegion(sil, fs, false), { start: 0, len: n });
  const short = new Float32Array(fs * 5).fill(0.2); short[0] = 0;
  assert.ok(!trimDefault(findSilence([short], fs), fs), 'no silence, no trim');
  const y = [new Float32Array(fs * 4).fill(0.5)]; applyFades(y, fs, 1, 2);
  assert.equal(y[0][0], 0); assert.ok(Math.abs(y[0][fs / 2] - 0.25) < 1e-3); assert.equal(y[0][fs + 10], 0.5); assert.ok(y[0][y[0].length - 1] < 1e-6);
});

// ---------------------------------------------------------------- steps audit 2026-12-09 (wip): three bands keep the tone
test('three-band compression keeps the tonal balance of the glue master: no 1/3-octave band above 100 Hz moves more than 1 dB', () => {
  const song = mix(44100, 8, 7, 1), st = resolveSettings('balanced', 'auto', {});
  const a = master(song, 44100, st, null), b = master(song, 44100, Object.assign({}, st, { multiband: true }), null);
  assert.ok(b.stats.comp.bands && b.stats.comp.bands.length === 3, 'the three-band path ran');
  const A = a.after.spectrum.bands, B = b.after.spectrum.bands, d = [];
  for (let i = 0; i < BANDS.length; i++) if (BANDS[i] >= 100 && BANDS[i] <= 8000 && A[i] > -90) d.push(B[i] - A[i]);
  d.sort((x, y) => x - y); const off = d[d.length >> 1];
  for (let i = 0; i < BANDS.length; i++) if (BANDS[i] >= 100 && BANDS[i] <= 16000 && A[i] > -80) assert.ok(Math.abs(B[i] - A[i] - off) <= 1, `${Math.round(BANDS[i])} Hz: ${(B[i] - A[i] - off).toFixed(2)} dB`);
});
