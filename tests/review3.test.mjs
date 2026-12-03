// Third review (REVIEW_FABLE_3_2026-11-30): clipping detector (R3), fast-compressor range limit (R2), never quieter
// than the input (R4), the gain that is reported is the gain that was rendered (R12) and edge inputs at loud targets.
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { master, analyse, decide, render, FAST_RANGE, FAST_RANGE_LOUD } from '../dsp/master.js';
import { resolveSettings } from '../dsp/presets.js';
import { clipStats } from '../dsp/analysis.js';
import { compress } from '../dsp/dynamics.js';
import { buildReport } from '../dsp/report.js';
import { measureLoudness } from '../dsp/loudness.js';
import { rng } from '../dsp/wav.js';

// clean 808 loop (decaying 50 Hz or 30 Hz sine every 0.5 s, a quiet 440 Hz pad), normalised to -0.3 dBFS, never clipped
function loop808(fs, sec = 30, f0 = 50, q16 = false) {
  const n = Math.round(fs * sec), x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / fs, bt = t % 0.5; x[i] = Math.sin(2 * Math.PI * f0 * bt) * Math.exp(-bt / 0.3) + 0.02 * Math.sin(2 * Math.PI * 440 * t); }
  let pk = 0; for (const v of x) pk = Math.max(pk, Math.abs(v));
  for (let i = 0; i < n; i++) { x[i] *= 0.966 / pk; if (q16) x[i] = Math.round(x[i] * 32767) / 32767; }
  return [x, x.slice()];
}
// the same loop pushed 6 dB into a hard clip at full scale (16-bit), i.e. really clipped
function clippedLoop(fs, sec = 30) {
  const [x] = loop808(fs, sec, 50);
  for (let i = 0; i < x.length; i++) x[i] = Math.round(Math.max(-1, Math.min(1, x[i] * 2)) * 32767) / 32767;
  return [x, x.slice()];
}
function beat(fs, sec = 8, seed = 5) {
  const r = rng(seed), n = Math.round(fs * sec), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs, bt = t % 0.75;
    const kick = Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-bt / 0.02)) * bt) * Math.exp(-bt / 0.35) * 0.55;
    const sn = (t + 0.375) % 0.75 < 0.12 ? 0.25 * (r() - 0.5) * Math.exp(-((t + 0.375) % 0.75) / 0.04) : 0;
    const hat = t % 0.1875 < 0.02 ? 0.06 * (r() - 0.5) : 0;
    const pad = 0.07 * (Math.sin(2 * Math.PI * 261.6 * t) + Math.sin(2 * Math.PI * 329.6 * t) + Math.sin(2 * Math.PI * 392 * t));
    L[i] = 0.3 * (kick + sn + hat + pad); R[i] = 0.3 * (kick + sn * 0.9 + hat * 1.1 + 0.9 * pad);
  }
  return [L, R];
}
const finite = ch => ch.every(x => x.every(Number.isFinite));

test('R3: a clean 808 loop is not clipped at 44.1, 48 and 96 kHz (float and 16-bit, 50 and 30 Hz)', () => {
  for (const fs of [44100, 48000, 96000]) for (const [f0, q] of [[50, false], [50, true], [30, true]]) {
    const c = clipStats(loop808(fs, 20, f0, q), fs);
    assert.equal(c.clipRuns, 0, `${fs} Hz ${f0} Hz 16-bit=${q}: ${c.clipRuns} runs`);
  }
});

test('R3: a hard-clipped loop is still detected at 44.1 and 96 kHz', () => {
  for (const fs of [44100, 96000]) {
    const c = clipStats(clippedLoop(fs, 20), fs);
    assert.ok(c.clipPerMin > 3, `${fs}: ${c.clipPerMin.toFixed(1)} per minute`);
  }
});

test('R3: a float file above 0 dBFS is not treated as clipped; overs are counted per minute', () => {
  const ch = beat(44100, 8).map(x => x.map(v => v * 6));          // peaks around +3..+6 dBFS, intact float audio
  const an = analyse(ch, 44100);
  assert.ok(an.clip.overs > 0 && an.clip.oversPerMin > 0);
  const d = decide(an, resolveSettings('balanced', 'hiphop'), null);
  assert.equal(d.clipped, false);
  const r = master(ch, 44100, resolveSettings('balanced', 'hiphop'), null);
  const rep = buildReport(r);
  assert.ok(rep.items.some(i => i.k === 'overs') && !rep.items.some(i => i.k === 'clipped'));
  assert.ok(r.after.tpDb <= r.decisions.tp + 0.01);
});

test('R3: the same audio gives the same verdict at 44.1 and 96 kHz (overs no longer an absolute count)', () => {
  for (const make of [s => loop808(s, 20, 50, true), s => clippedLoop(s, 20)]) {
    const v = [44100, 96000].map(fs => decide(analyse(make(fs), fs), resolveSettings('balanced', 'hiphop'), null).clipped);
    assert.equal(v[0], v[1]);
  }
});

test('R2: the compressor range limit bounds the real gain reduction', () => {
  const ch = beat(44100, 6);
  const free = compress(ch.map(x => x.slice()), 44100, { threshold: -40, ratio: 4, knee: 4, attackMs: 1, releaseMs: 50, rmsMs: 1 });
  const capped = compress(ch.map(x => x.slice()), 44100, { threshold: -40, ratio: 4, knee: 4, attackMs: 1, releaseMs: 50, rmsMs: 1, maxGr: 5 });
  assert.ok(free.maxGr > 8, `uncapped ${free.maxGr}`);
  assert.ok(capped.maxGr <= 5 + 1e-6, `capped ${capped.maxGr}`);
});

test('R2: the fast compressor is range-limited (depth + 3 dB; depth + 8 dB only for Loud -9 on beat genres), off for jazz/acoustic/classical, in the report', () => {
  const ch = beat(44100, 10);
  for (const genre of ['hiphop', 'auto', 'rock', 'podcast']) for (const [style, target] of [['balanced', 'streaming'], ['balanced', 'competitive'], ['balanced', undefined], ['loud', 'loud']]) {
    const r = master(ch, 44100, resolveSettings(style, genre, target ? { target } : {}), null);
    const range = r.decisions.fastRange, wide = target === 'loud' && ['hiphop', 'rock'].includes(genre);
    assert.equal(range, wide ? FAST_RANGE_LOUD : FAST_RANGE, `${genre} ${target}: range ${range}`);
    const f = r.stats.comp.fast;
    if (f) {
      assert.ok(f.maxGr <= f.depth + range + 1e-6, `${genre} ${target}: ${f.maxGr} > ${f.depth} + ${range}`);
      const item = buildReport(r).items.find(i => i.k === 'fast');
      assert.ok(item, 'report item missing');
      assert.ok(item.text.includes(`at most ${(Math.round(f.maxGr * 10) / 10).toFixed(1)} dB`), 'report must show the real maximum');
    }
  }
  assert.ok(FAST_RANGE_LOUD > FAST_RANGE && Number.isFinite(FAST_RANGE_LOUD) && FAST_RANGE_LOUD <= 10, 'loud range must stay finite');
  for (const genre of ['jazz', 'acoustic', 'classical']) {
    const r = master(ch, 44100, resolveSettings('balanced', genre, { target: 'loud' }), null);
    assert.ok(!r.stats.comp.fast, `${genre} ran the fast compressor`);
    assert.equal(r.decisions.fastRange, FAST_RANGE);
  }
});

test('-9 report says the loudness costs peak clarity and -11 is cleaner; -11 does not', () => {
  const ch = beat(44100, 10);
  const note = r => buildReport(r).items.find(i => i.k === 'loudness').text.includes('Competitive (−11 LUFS) sounds cleaner');
  assert.ok(note(master(ch, 44100, resolveSettings('loud', 'hiphop', { target: 'loud' }), null)), '-9 note missing');
  assert.ok(!note(master(ch, 44100, resolveSettings('balanced', 'hiphop', { target: 'competitive' }), null)), '-11 must not carry the -9 note');
});

test('R4: a source with limited loud passages is not mastered quieter than it was (gain + limiter fallback)', () => {
  // long quiet "speech" (band-limited noise bursts) with a few loud passages that went through a brickwall at -0.5 dBFS
  const fs = 44100, n = fs * 60, r = rng(3), L = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / fs, loud = (t % 20) > 15, env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t);
    lp += 0.2 * ((r() - 0.5) - lp);
    let v = loud ? 3 * lp + 0.4 * Math.sin(2 * Math.PI * 700 * t) * env : 0.08 * lp * env;
    L[i] = Math.max(-0.944, Math.min(0.944, v));
  }
  const ch = [L, L.slice()], inL = measureLoudness(ch, fs).integrated;
  for (const target of ['streaming', 'competitive', 'loud']) {
    const res = master(ch, fs, resolveSettings(target === 'loud' ? 'loud' : 'balanced', 'auto', { target }), null);
    if (res.decisions.lufs > inL + 0.1) assert.ok(res.after.lufs >= inL - 0.1, `${target}: ${res.after.lufs.toFixed(2)} < input ${inL.toFixed(2)}`);
  }
});

test('R12: the loudness the render reports is the loudness of the samples it returns', () => {
  for (const [style, target] of [['balanced', 'streaming'], ['balanced', 'competitive'], ['loud', 'loud']]) {
    const ch = beat(44100, 8), r = master(ch, 44100, resolveSettings(style, 'hiphop', { target }), null);
    const m = measureLoudness(r.channels, 44100).integrated;
    assert.ok(Math.abs(m - r.stats.lufsOut) < 0.01, `${target}: stats ${r.stats.lufsOut} vs measured ${m}`);
  }
});

test('R12: 96 and 192 kHz at loud targets, a sparse file, a single click and anti-phase stereo give valid masters', () => {
  const cases = [];
  for (const fs of [96000, 192000]) cases.push([`${fs / 1000} kHz`, beat(fs, 5), fs]);
  { const fs = 44100, b = beat(fs, 4), n = fs * 60, L = new Float32Array(n), R = new Float32Array(n); L.set(b[0], fs * 30); R.set(b[1], fs * 30); cases.push(['4 s of music in 60 s of silence', [L, R], fs]); }
  { const fs = 44100, [L, R] = beat(fs, 20).map(x => x.map(v => v * 0.1)); L[fs * 7] = 0.95; R[fs * 7] = 0.95; cases.push(['one click 26 dB above quiet music', [L, R], fs]); }
  { const fs = 44100, [L] = beat(fs, 8); cases.push(['anti-phase stereo', [L, L.map(v => -v)], fs]); }
  for (const [name, ch, fs] of cases) for (const [style, target] of [['balanced', 'competitive'], ['loud', 'loud']]) {
    const r = master(ch, fs, resolveSettings(style, 'hiphop', { target }), null);
    assert.ok(finite(r.channels), `${name} ${target}: non-finite`);
    assert.ok(r.after.tpDb <= r.decisions.tp + 0.01, `${name} ${target}: tp ${r.after.tpDb}`);
    assert.ok(Math.abs(r.after.lufs - r.decisions.lufs) < 0.15 || r.stats.capped, `${name} ${target}: ${r.after.lufs}`);
  }
});

test('R12: a 20-minute file (8 kHz mono) masters without error', () => {
  const fs = 8000, [L] = beat(fs, 60), n = fs * 1200, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = L[i % L.length];
  const r = master([x], fs, resolveSettings('balanced', 'auto'), null);
  assert.ok(finite(r.channels) && r.after.tpDb <= r.decisions.tp + 0.01);
  assert.ok(Math.abs(r.after.lufs - r.decisions.lufs) < 0.15 || r.stats.capped);
});
