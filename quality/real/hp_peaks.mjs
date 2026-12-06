// High-pass / EQ stage and true peak (REVIEW_FABLE_PRO_2026-12-03 2.9, PRO-00/PRO-05): 8 dense, released (already loud)
// FMA tracks, 90 s from 0:20. For "any genre -14" and "rock, genre default" the engine's decisions are taken and ONLY its
// EQ stage (eqStage: clean-up high-pass + corrective EQ + tone) is applied: how much does that raise the true peak?
// Fable measured +0.9 ... +3.3 dB for a 25 Hz minimum-phase high-pass alone on 7 of 8 tracks (median +1.2).
// Second check: the "already mastered" path with an empty EQ must null against input x gain (PRO-05: <= -60 dB).
//   node quality/real/hp_peaks.mjs <fma mp3 dir> [engineDir]   -> one JSON row per track and setting
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, FULL, ENG = path.join(HERE, '../../dsp')] = process.argv;
const { analyse, decide, eqStage, render } = await import(path.resolve(ENG, 'master.js'));
const { resolveSettings } = await import(path.resolve(ENG, 'presets.js'));
const { truePeak, toDb } = await import(path.resolve(ENG, 'truepeak.js'));
export const LOUD_IDS = [8630, 3979, 9321, 7484, 8633, 8637, 9428, 12270];
const FS = 44100;
function load(id) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '20', '-t', '90', '-i', path.join(FULL, String(id).padStart(6, '0') + '.mp3'), '-f', 'f32le', '-ac', '2', '-ar', '44100', '-'], { maxBuffer: 1 << 28 });
  const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2), n = f.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
  return [L, R];
}
function nullDb(x, y) {
  let sxy = 0, sxx = 0, syy = 0;
  for (let c = 0; c < x.length; c++) for (let i = 0; i < x[c].length; i++) { sxy += x[c][i] * y[c][i]; sxx += x[c][i] * x[c][i]; syy += y[c][i] * y[c][i]; }
  const g = sxy / sxx; let r = 0;
  for (let c = 0; c < x.length; c++) for (let i = 0; i < x[c].length; i++) { const e = y[c][i] - g * x[c][i]; r += e * e; }
  return Math.round(10 * Math.log10(r / syy + 1e-30) * 10) / 10;
}
for (const id of LOUD_IDS) {
  let x; try { x = load(id); } catch (e) { console.log(JSON.stringify({ id, err: 'no file' })); continue; }
  const an = analyse(x, FS), tp0 = toDb(truePeak(x));
  for (const [style, genre, key] of [['balanced', 'auto', 'any14'], ['balanced', 'rock', 'rockdef']]) {
    const dec = decide(an, resolveSettings(style, genre, key === 'any14' ? { target: 'streaming' } : {}), null);
    const y = eqStage(x.map(c => c.slice()), FS, dec), tpEq = toDb(truePeak(y));
    const row = { id, key, inL: +an.lufs.toFixed(2), inTP: +tp0.toFixed(2), plr: +(an.tpDb - an.lufs).toFixed(2), mastered: !!dec.mastered, atTarget: !!dec.atTarget, hp: dec.hp ? { fc: dec.hp.fc, zp: !!dec.hp.zeroPhase } : null,
      eq: dec.corrective.map(q => [Math.round(q.fc), q.gain]), tpRiseEq: +(tpEq - tp0).toFixed(2) };
    if (dec.mastered || dec.atTarget) {   // empty-EQ null of the already-mastered / at-target path (gain + ceiling only)
      const r = render(x, FS, { ...dec, corrective: [], tone: [] }, null);
      row.nullEmptyEq = nullDb(x, r.channels); row.limMax = +r.stats.limMaxGr.toFixed(2);
    }
    console.log(JSON.stringify(row));
  }
}
