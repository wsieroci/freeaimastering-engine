// Pro quality gate (REVIEW_FABLE_PRO_2026-12-03, PRO-00): masters ONE song of the 64-song set (dev real_set.json + test
// real_set_test.json) with every gate setting and prints one JSON row per render. Writes 24-bit WAVs of the four main
// settings for the independent meter (pro_measure.py), which deletes them after measuring.
//   node quality/real/pro_render.mjs <id> <cat> <cacheDir> <outDir> [keys] [engineDir]   (env FAM_FS = sample rate of <id>.f32, default 44100)
// keys (comma list, default all): any14 gdef g11 g9 (Fable's four settings), sp14 spdef (second pass = master of the
// any14 / gdef master, PRO-04), tr14 tr11 (style "transparent", PRO-07; skipped while the engine has no such style).
// Engine-side numbers only (stage maxima, EQ, band changes, nulls, the project's 10 ms distortion proxy); loudness, true
// peak 16x and codec peaks come from pro_measure.py with meters that are not the engine's.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, id, cat, CACHE, OUT, keysArg = '', ENG = path.join(HERE, '../../dsp')] = process.argv;
const M = await import(path.resolve(ENG, 'master.js')); const { master, eqResponse } = M;
const { resolveSettings, STYLES } = await import(path.resolve(ENG, 'presets.js'));
const { encodeWav } = await import(path.resolve(ENG, 'wav.js'));
const { BANDS } = await import(path.resolve(ENG, 'analysis.js'));
const F = await import(path.resolve(ENG, 'filters.js'));
const { nlResidual } = await import(path.join(HERE, 'real_set.mjs'));
export const G = { classical: 'classical', edm: 'edm', folk: 'acoustic', hiphop: 'hiphop', metal: 'metal', rock: 'rock', jazz: 'jazz', pop: 'pop', spoken: 'podcast', lofi: 'lofi', trap: 'trap' };
const BEAT = new Set(['edm', 'hiphop', 'trap', 'rock', 'metal', 'pop', 'lofi']);
const FS = +(process.env.FAM_FS || 44100);   // review 9 R9-05: the pro set (pro_gate.sh --set pro) passes each song's native rate (48 / 96 kHz)
const RUNS = [['balanced', 'auto', 'streaming', 'any14'], ['balanced', 'G', null, 'gdef'], ['balanced', 'G', 'competitive', 'g11'], ['loud', 'G', 'loud', 'g9'],
  ['transparent', 'auto', 'streaming', 'tr14'], ['transparent', 'auto', 'competitive', 'tr11']];
const WANT = keysArg ? new Set(keysArg.split(',')) : null, want = k => !WANT || WANT.has(k);
const PYKEYS = new Set(['any14', 'gdef', 'g11', 'g9']);

const raw = fs.readFileSync(path.join(CACHE, id + '.f32'));
const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2), n = f.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
const input = [L, R];

const r2 = v => Math.round(v * 100) / 100;
// level-aligned band change (dB per 1/3 octave, aligned on the median change 100 Hz - 8 kHz): the view the report uses
function bandChange(b, a) {
  const d = []; for (let i = 0; i < BANDS.length; i++) if (BANDS[i] >= 100 && BANDS[i] <= 8000 && b[i] > -100) d.push(a[i] - b[i]);
  d.sort((x, y) => x - y); const off = d.length ? d[d.length >> 1] : 0;
  return BANDS.map((fq, i) => (b[i] > -100 && a[i] > -100 ? a[i] - b[i] - off : null));
}
// energy of a band range from 1/3-octave levels (dB)
const eRange = (bands, lo, hi) => { let e = 0; BANDS.forEach((fq, i) => { if (fq >= lo && fq <= hi && bands[i] > -100) e += Math.pow(10, bands[i] / 10); }); return e > 0 ? 10 * Math.log10(e) : null; };
const near = (ch, f0) => { let bk = -1, bd = 9; BANDS.forEach((fq, i) => { const dd = Math.abs(Math.log2(fq / f0)); if (ch[i] !== null && dd < bd) { bd = dd; bk = i; } }); return bk >= 0 && bd < 0.2 ? r2(ch[bk]) : null; };
// residual of y after the best single gain on x, over both channels (dB re y)
function nullDb(x, y) {
  let sxy = 0, sxx = 0, syy = 0;
  for (let c = 0; c < x.length; c++) { const a = x[c], b = y[c]; for (let i = 0; i < a.length; i++) { sxy += a[i] * b[i]; sxx += a[i] * a[i]; syy += b[i] * b[i]; } }
  const g = sxy / (sxx || 1e-30); let r = 0;
  for (let c = 0; c < x.length; c++) { const a = x[c], b = y[c]; for (let i = 0; i < a.length; i++) { const e = b[i] - g * a[i]; r += e * e; } }
  return { gainDb: r2(20 * Math.log10(Math.abs(g) || 1e-12)), nullDb: Math.round(10 * Math.log10(r / (syy || 1e-30) + 1e-30) * 10) / 10 };
}
const hash = ch => { const h = crypto.createHash('sha1'); for (const c of ch) h.update(Buffer.from(c.buffer, c.byteOffset, c.byteLength)); return h.digest('hex').slice(0, 16); };
function stages(r) {
  const st = r.stats, comp = st.comp || {};
  const glue = comp && !comp.skipped ? r2(comp.maxGr || 0) : 0, fast = comp.fast ? r2(comp.fast.maxGr) : 0, clip = st.clip ? r2(st.clip.maxRed) : 0, lim = r2(st.limMaxGr);
  return { glue, glueNom: r2(r.decisions.glue || 0), glueRange: comp.range ?? null, fast, clip, lim, low: st.low ? r2(st.low.maxGr) : 0, lev: st.lev ? r2(st.lev.maxGr) : 0, sum: r2(glue + fast + clip + lim), limFrac: r2(st.limFrac) };
}
function row(key, style, genre, r, ms, extra = {}, src = input) {
  const d = r.decisions, eq = [...d.corrective, ...d.tone], fs = FS;
  const resp = eqResponse(eq, fs, [6300, 8000, 9000, 10000, 12500]);
  const bc = bandChange(r.before.spectrum.bands, r.after.spectrum.bands);
  const hiMid = (eRange(r.after.spectrum.bands, 6000, 16000) - eRange(r.after.spectrum.bands, 500, 2000)) - (eRange(r.before.spectrum.bands, 6000, 16000) - eRange(r.before.spectrum.bands, 500, 2000));
  const nl = nlResidual(src, r, fs, F, M);
  const maxBand = Math.max(0, ...bc.filter((v, i) => v !== null && BANDS[i] >= 30 && BANDS[i] <= 16000).map(Math.abs));
  return { id: +id, cat, beat: BEAT.has(cat), key, style, genre, tgt: d.lufs, tpTgt: d.tp, inL: r2(r.before.lufs), outL: r2(r.after.lufs), miss: r2(r.after.lufs - d.lufs), tp: r2(r.stats.tpOut),
    inPLR: r2(r.before.tpDb - r.before.lufs), inLRA: r2(r.before.lra), capped: !!r.stats.capped, fallback: !!d.fallback, mastered: !!d.mastered, atTarget: !!d.atTarget, dynCls: d.dynCls || null,
    hp: d.hp ? { fc: d.hp.fc, zp: !!d.hp.zeroPhase } : null, ...stages(r), mono: !!d.monoBass,
    eq: d.corrective.map(q => [Math.round(q.fc), r2(q.gain)]), eq9k: r2(resp[2]), eq8to10min: r2(Math.min(resp[1], resp[2], resp[3])), eq8to10mean: r2((resp[1] + resp[2] + resp[3]) / 3), eqHiMin: r2(Math.min(...resp)),
    hiVsMid: r2(hiMid), c80: near(bc, 80), c8000: near(bc, 8000), maxBand: r2(maxBand), nlAll: nl.all, nlLoud10: nl.loud, hash: hash(r.channels), ms: Math.round(ms), sec: Math.round(n / FS), ...extra };
}

const results = {};
for (const [style, g, target, key] of RUNS) {
  if (!want(key) && !(key === 'any14' && want('sp14')) && !(key === 'gdef' && want('spdef'))) continue;
  if (!STYLES[style]) continue;
  const genre = g === 'G' ? G[cat] : g;
  const s = resolveSettings(style, genre, target ? { target } : {});
  const t0 = performance.now(); let r;
  try { r = master(input.map(c => c.slice()), FS, s, null); } catch (e) { console.log(JSON.stringify({ id: +id, cat, key, err: e.message })); continue; }
  const ms = performance.now() - t0;
  results[key] = { r, s };
  const extra = {};
  if (key.startsWith('tr')) Object.assign(extra, { null: nullDb(input, r.channels).nullDb });
  if (want(key)) console.log(JSON.stringify(row(key, style, genre, r, ms, extra)));
  if (want(key) && PYKEYS.has(key) && OUT) fs.writeFileSync(path.join(OUT, `${id}_${key}.wav`), Buffer.from(encodeWav(r.channels, FS, 24, 1)));
}
// second pass (PRO-04): master the master again with the same settings
for (const [base, key] of [['any14', 'sp14'], ['gdef', 'spdef']]) {
  if (!want(key) || !results[base]) continue;
  const { r: r1, s } = results[base];
  const t0 = performance.now(); let r;
  try { r = master(r1.channels.map(c => c.slice()), FS, s, null); } catch (e) { console.log(JSON.stringify({ id: +id, cat, key, err: e.message })); continue; }
  const ms = performance.now() - t0, nd = nullDb(r1.channels, r.channels);
  const row2 = row(key, s.style, s.genre, r, ms, { dL: r2(r.after.lufs - r1.after.lufs), null2: nd.nullDb, eqMax2: r2(Math.max(0, ...r.decisions.corrective.map(q => Math.abs(q.gain)))) }, r1.channels);
  console.log(JSON.stringify(row2));
}
