// Loud inputs (REVIEW_FABLE_5_2026-12-05 R5-10, 2026-12-05): released, already loud files – the 8 LOUD_IDS of hp_peaks.mjs plus
// Fable's table 2.6 (FMA 7484, 110782 and song230 = Josh Woodward "The Handyman's Lament", FMA MP3) – mastered with "Any genre"
// at Competitive (−11 LUFS), the target the studio picks for files louder than −13 LUFS. Whole files, as the studio reads them.
// For each: did the engine take the "already mastered" path, how much glue / limiting / clipping it used, the level and true peak
// of the result and the residual against input × gain (dB; ≤ −20 = practically only a level change).
//   node quality/real/loud_inputs.mjs <fma mp3 dir> [engineDir]   -> one JSON row per file (song230.mp3 is read from the same dir)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, FULL, ENG = path.join(HERE, '../../dsp')] = process.argv;
const { master } = await import(path.resolve(ENG, 'master.js'));
const { resolveSettings } = await import(path.resolve(ENG, 'presets.js'));
export const LOUD_INPUTS = [8630, 3979, 9321, 7484, 8633, 8637, 9428, 12270, 110782, 'song230'];
export const TABLE_26 = ['7484', '110782', 'song230'];
const FS = 44100;
function load(id) {
  const f0 = typeof id === 'number' ? path.join(FULL, String(id).padStart(6, '0') + '.mp3') : path.join(FULL, id + '.mp3');
  if (!fs.existsSync(f0)) return null;
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f0, '-f', 'f32le', '-ac', '2', '-ar', '44100', '-'], { maxBuffer: 1 << 29 });
  const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2), n = f.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
  return [L, R];
}
function nullDb(x, y) {
  let sxy = 0, sxx = 0, syy = 0;
  for (let c = 0; c < x.length; c++) { const n = Math.min(x[c].length, y[c].length); for (let i = 0; i < n; i++) { sxy += x[c][i] * y[c][i]; sxx += x[c][i] * x[c][i]; syy += y[c][i] * y[c][i]; } }
  const g = sxy / sxx; let r = 0;
  for (let c = 0; c < x.length; c++) { const n = Math.min(x[c].length, y[c].length); for (let i = 0; i < n; i++) { const e = y[c][i] - g * x[c][i]; r += e * e; } }
  return Math.round(10 * Math.log10(r / syy + 1e-30) * 10) / 10;
}
for (const id of LOUD_INPUTS) {
  const x = load(id); if (!x) { console.log(JSON.stringify({ id: String(id), err: 'no file' })); continue; }
  const r = master(x.map(c => c.slice()), FS, resolveSettings('balanced', 'auto', { target: 'competitive' }), null);
  const d = r.dec || r.decisions || {}, st = r.stats || {};
  console.log(JSON.stringify({ id: String(id), table26: TABLE_26.includes(String(id)), inL: +r.before.lufs.toFixed(2), inTP: +r.before.tpDb.toFixed(2), plr: +(r.before.tpDb - r.before.lufs).toFixed(2),
    mastered: !!d.mastered, atTarget: !!d.atTarget, limitedBelow: !!d.limitedBelow, glue: st.comp && !st.comp.skipped ? +(st.comp.maxGr || 0).toFixed(2) : 0,
    lim: +(st.limMaxGr || 0).toFixed(2), clip: st.clip && st.clip.clipped ? +st.clip.maxRed.toFixed(2) : 0, outL: +r.after.lufs.toFixed(2), outTP: +r.after.tpDb.toFixed(2),
    eq: (d.corrective || []).filter(q => Math.abs(q.gain) >= 0.3).map(q => [Math.round(q.fc), +q.gain.toFixed(1)]), nul: nullDb(x, r.channels) }));
}
