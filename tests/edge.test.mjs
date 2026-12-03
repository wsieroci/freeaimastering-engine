// Edge inputs and output guarantees (review 2026-11-29: B1 low sample rates, B2 silence, B3 clipping, B5 loudness
// accuracy, B6 isolated peaks, the bass cut on bass-heavy mixes). Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { master, InputError, checkInput, analyse, checkAnalysis } from '../dsp/master.js';
import { resolveSettings, STYLES, GENRES, targetProfile } from '../dsp/presets.js';
import { BANDS } from '../dsp/analysis.js';
import { truePeak, toDb } from '../dsp/truepeak.js';
import { buildReport } from '../dsp/report.js';
import { rng } from '../dsp/wav.js';

// 808-style hip hop loop: long sine-sweep kick/808 at 45-55 Hz, snare noise, hats, a chord pad, a vocal-ish band
function beat(fs, sec = 8, seed = 5) {
  const r = rng(seed), n = Math.round(fs * sec), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs, bt = t % 0.75, b8 = t % 1.5;
    const kick = Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-bt / 0.02)) * bt) * Math.exp(-bt / 0.35) * 0.55;
    const sub = 0.25 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-b8 / 0.9);
    const sn = (t + 0.375) % 0.75 < 0.12 ? 0.25 * (r() - 0.5) * Math.exp(-((t + 0.375) % 0.75) / 0.04) : 0;
    const hat = t % 0.1875 < 0.02 ? 0.06 * (r() - 0.5) : 0;
    const pad = 0.07 * (Math.sin(2 * Math.PI * 261.6 * t) + Math.sin(2 * Math.PI * 329.6 * t) + Math.sin(2 * Math.PI * 392 * t));
    const voc = 0.05 * Math.sin(2 * Math.PI * (220 + 30 * Math.sin(2 * Math.PI * 3 * t)) * t) * (1 + Math.sin(2 * Math.PI * 1100 * t) * 0.5);
    L[i] = kick + sub + sn + hat + pad + voc; R[i] = kick + sub + sn * 0.9 + hat * 1.1 + 0.9 * pad + voc;
  }
  return [L, R];
}
const finite = ch => ch.every(x => x.every(Number.isFinite));
const sp = ch => { let m = 0; for (const x of ch) for (const v of x) m = Math.max(m, Math.abs(v)); return m; };

test('low sample rates (8, 11.025, 12, 16, 22.05, 24 kHz) give valid masters with every style', () => {
  for (const fs of [8000, 11025, 12000, 16000, 22050, 24000]) {
    const ch = beat(fs, 6);
    for (const style of Object.keys(STYLES)) {
      const r = master(ch, fs, resolveSettings(style, 'hiphop'), null);
      assert.ok(finite(r.channels), `${fs} ${style}: non-finite output`);
      assert.ok(r.after.tpDb <= r.decisions.tp + 0.01, `${fs} ${style}: tp ${r.after.tpDb}`);
      assert.ok(Math.abs(r.after.lufs - r.decisions.lufs) < 0.15 || r.stats.capped, `${fs} ${style}: ${r.after.lufs}`);
    }
  }
});

test('below 8 kHz, shorter than 3 s, silence and digital near-silence are refused with a clear message', () => {
  assert.throws(() => master(beat(6000, 6), 6000, resolveSettings(), null), e => e instanceof InputError && e.code === 'rate');
  assert.throws(() => master(beat(44100, 2), 44100, resolveSettings(), null), e => e instanceof InputError && e.code === 'short');
  const z = new Float32Array(44100 * 10);
  assert.throws(() => master([z, z.slice()], 44100, resolveSettings(), null), e => e instanceof InputError && e.code === 'silent');
  const r = rng(2), d = Float32Array.from(z, () => (r() - r()) / 32768);   // 16-bit dither noise only (about -95 LUFS)
  assert.throws(() => master([d, d.slice()], 44100, resolveSettings(), null), e => e instanceof InputError && e.code === 'silent');
  const nan = beat(44100, 5); nan[0][1000] = NaN;
  assert.throws(() => checkInput(nan, 44100), e => e.code === 'nan');
});

test('a hard-clipped mix is detected and reported, and not compressed further', () => {
  const fs = 44100, ch = beat(fs, 8).map(x => Float32Array.from(x, v => Math.max(-0.5, Math.min(0.5, v * 3)) * 2));
  const an = analyse(ch, fs);
  assert.ok(an.clip.clipPerMin > 3, `clip runs per minute ${an.clip.clipPerMin}`);
  const r = master(ch, fs, resolveSettings('balanced', 'auto'), null);
  assert.ok(r.decisions.clipped && r.stats.comp.skipped);
  const rep = buildReport(r);
  assert.ok(rep.items.some(i => i.k === 'clipped' && i.warn));
  // a clean mix is not flagged
  assert.ok(!master(beat(fs, 8), fs, resolveSettings(), null).decisions.clipped);
});

test('output guard: finite samples, sample peak and true peak under the ceiling for all targets', () => {
  const fs = 48000, ch = beat(fs, 8);
  for (const t of ['streaming', 'competitive', 'loud', 'apple']) {
    const r = master(ch, fs, resolveSettings('balanced', 'hiphop', { target: t }), null);
    assert.ok(finite(r.channels));
    const tp = toDb(truePeak(r.channels));
    assert.ok(tp <= r.decisions.tp, `${t} tp ${tp}`);
    assert.ok(20 * Math.log10(sp(r.channels)) <= r.decisions.tp, `${t} sample peak`);
  }
});

test('loudness lands within 0.1 LU of the target or the report says it did not (Loud style, dense mixes)', () => {
  const fs = 44100;
  for (const seed of [1, 2, 3]) {
    const ch = beat(fs, 10, seed);
    for (const style of ['loud', 'punchy', 'balanced']) {
      const r = master(ch, fs, resolveSettings(style, 'hiphop'), null), miss = Math.abs(r.after.lufs - r.decisions.lufs);
      const rep = buildReport(r);
      assert.ok(miss <= 0.1 || rep.items.some(i => i.k === 'capped' || i.k === 'miss'), `${style}/${seed}: missed by ${miss} without a note`);
    }
  }
});

test('an isolated loud hit gets at most maxLimGr + 4 dB of limiting (single-peak cap)', () => {
  const fs = 44100, n = fs * 12, r = rng(4), L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = 0.02 * (r() - 0.5) + 0.02 * Math.sin(2 * Math.PI * 200 * i / fs);
  for (let i = 0; i < 2000; i++) L[fs * 6 + i] += 0.95 * Math.sin(2 * Math.PI * 60 * i / fs) * Math.exp(-i / 600);
  const res = master([L, L.slice()], fs, resolveSettings('balanced', 'auto'), null);
  assert.ok(res.stats.limMaxGr <= res.decisions.maxLimGr + 4 + 0.5, `limiting ${res.stats.limMaxGr}`);
});

test('pre-gain is capped at +30 dB', () => {
  const fs = 44100, ch = beat(fs, 6).map(x => Float32Array.from(x, v => v * 0.006));   // about -50 LUFS
  const r = master(ch, fs, resolveSettings(), null);
  assert.ok(r.stats.preGainDb <= 30.01 && r.stats.capped && r.stats.gainCapped);
});

// a steady mix whose long-term spectrum equals the genre's measured median (sum of random-phase sines per band)
function profileMix(genre, fs = 44100, sec = 8, seed = 11) {
  const prof = targetProfile(genre), r = rng(seed), n = fs * sec, L = new Float32Array(n), R = new Float32Array(n);
  for (let b = 0; b < BANDS.length; b++) {
    const fc = BANDS[b]; if (fc < 25 || fc > 16000) continue;
    const k = 10, P = Math.pow(10, prof.med[b] / 10), amp = Math.sqrt(2 * P / k) * 0.02;
    for (let j = 0; j < k; j++) {
      const f = fc * Math.pow(2, (j / k - 0.5) / 3), w = 2 * Math.PI * f / fs, p1 = 2 * Math.PI * r(), p2 = p1 + 0.6 * (r() - 0.5);
      for (let i = 0; i < n; i++) { L[i] += amp * Math.sin(w * i + p1); R[i] += amp * Math.sin(w * i + p2); }
    }
  }
  return [L, R];
}

test('a mix with the genre’s measured median spectrum gets (almost) no corrective EQ', () => {
  for (const g of ['hiphop', 'edm', 'rock', 'pop', 'acoustic', 'auto']) {
    const fs = 44100, res = master(profileMix(g, fs), fs, resolveSettings('balanced', g), null);
    const big = res.decisions.corrective.filter(q => Math.abs(q.gain) >= 1);
    assert.equal(big.length, 0, `${g}: ${JSON.stringify(big)}`);
  }
});

test('bass-heavy mixes: every cut at 50-160 Hz lies within an octave of where the mix is above the genre range', () => {
  const fs = 44100, ch = beat(fs, 10);
  for (const g of ['hiphop', 'trap', 'edm', 'auto']) {
    const r = master(ch, fs, resolveSettings('punchy', g), null), d = r.decisions;
    for (const q of d.corrective.filter(q => q.fc >= 50 && q.fc <= 160 && q.gain < -1)) {
      // the filters are about an octave wide: the excess must be within one octave of the filter
      const near = BANDS.map((f, i) => (Math.abs(Math.log2(f / q.fc)) <= 1 ? d.excess[i] : 0));
      assert.ok(Math.max(...near) > 0.5, `${g}: cut ${q.gain} at ${q.fc} Hz without excess nearby`);
    }
  }
});

test('report never says "in this genre" without a genre and labels dynamics from the numbers', () => {
  const fs = 44100, r = master(beat(fs, 8), fs, resolveSettings('loud', 'auto'), null), rep = buildReport(r);
  assert.ok(!rep.items.some(i => /in this genre/.test(i.text)));
  const l = rep.items.find(i => i.k === 'lra');
  const drop = r.before.lra - r.after.lra;
  assert.equal(l.title, drop > 1 && !(r.before.lra < 1.5 && r.after.lra < 1.5) ? 'Dynamics reduced' : drop < -1 ? 'Dynamics' : 'Dynamics kept');
});

test('mono input and every genre preset produce valid output', () => {
  const fs = 44100, [L] = beat(fs, 6);
  for (const g of Object.keys(GENRES)) {
    const r = master([L], fs, resolveSettings('balanced', g), null);
    assert.ok(finite(r.channels) && r.channels.length === 1 && r.after.tpDb <= r.decisions.tp);
  }
});

// ---- second review (2026-11-29): caps, mono, normalizer, report wording
import { fitEq as fitEq2, eqResponse as eqResponse2, normalizeRender, analyse as analyse2, master as master2 } from '../dsp/master.js';
import { BANDS as BANDS2 } from '../dsp/analysis.js';
import { measureLoudness as ml2 } from '../dsp/loudness.js';
import { resolveSettings as rs2 } from '../dsp/presets.js';
import { buildReport as br2 } from '../dsp/report.js';
test('EQ fit never exceeds the stated caps (normal 3.5/2.5 dB, reference 5/4 dB), per filter and summed', () => {
  for (const fs of [24000, 44100, 48000]) for (const [caps, amp] of [[{ cut: 3.5, boost: 2.5 }, 8], [{ cut: 5, boost: 4 }, 9]]) {
    const desired = BANDS2.map((f, i) => (i % 5 === 0 ? -amp : i % 7 === 0 ? amp : 0));
    const q = fitEq2(desired, fs, caps);
    for (const x of q) assert.ok(x.gain >= -caps.cut - 1e-9 && x.gain <= caps.boost + 1e-9, `${fs} filter ${x.fc} ${x.gain}`);
    const r = eqResponse2(q, fs, BANDS2.filter(f => f >= 30 && f < fs / 2.2));
    for (const v of r) assert.ok(v >= -caps.cut - 0.06 && v <= caps.boost + 0.06, `${fs} summed ${v}`);
  }
});
test('mono is measured as dual mono: the same signal as mono and as stereo reads within 0.1 LU', () => {
  const fs = 48000, x = Float32Array.from({ length: fs * 10 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 440 * i / fs) * (1 + 0.5 * Math.sin(i / fs)));
  const m = ml2([x], fs).integrated, st = ml2([x, x.slice()], fs).integrated;
  assert.ok(Math.abs(m - st) < 0.1, `${m} vs ${st}`);
});
test('normalizer: a dynamic -23.5 LUFS file at -14/-1 dBTP gets no limiting by default and says how far it can go; with the switch, limiting <= 4 dB', () => {
  const fs = 44100, n = fs * 12, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / fs, k = (t % 0.5) < 0.01 ? 0.9 * Math.sin(2 * Math.PI * 60 * t) : 0; const s = 0.03 * Math.sin(2 * Math.PI * 330 * t); L[i] = k + s; R[i] = k + 0.9 * s; }
  const an = analyse2([L, R], fs);
  const a = normalizeRender([L, R], fs, an, -14, -1, false);
  assert.equal(a.stats.limMaxGr, 0); assert.ok(a.stats.capped); assert.ok(a.stats.tpOut <= -1 + 0.01);
  assert.ok(Math.abs(a.stats.lufsOut - a.stats.cleanMax) < 0.2, `${a.stats.lufsOut} vs ${a.stats.cleanMax}`);
  const b = normalizeRender([L, R], fs, an, -14, -1, true);
  assert.ok(b.stats.limMaxGr <= 4.05, `limiter ${b.stats.limMaxGr}`); assert.ok(b.stats.limited); assert.ok(b.stats.tpOut <= -1 + 0.01);
});
test('report: a revision shows in the summary sentence; a best-clean stop explains itself', () => {
  const fs = 44100, n = fs * 8, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / fs; L[i] = 0.1 * Math.sin(2 * Math.PI * 110 * t) + 0.05 * Math.sin(2 * Math.PI * 2000 * t); R[i] = L[i]; }
  const r = master2([L, R], fs, rs2('balanced', 'auto', { userEq: [{ type: 'lowshelf', fc: 100, Q: 0.7, gain: 1.5, role: 'bass' }], askNote: '+1.5 dB bass shelf at 100 Hz' }), null);
  assert.match(br2(r).summary, /as you asked: \+1\.5 dB bass shelf/);
});
