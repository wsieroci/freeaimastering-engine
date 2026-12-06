// Pumping probe (REVIEW_FABLE_PRO_2026-12-03 2.5, PRO-00/PRO-02): a 4/4 kick (sweep 145 -> 45 Hz, 2 per second) under a
// steady 2-8 kHz noise "pad". The pad's level should not move with the kick; we measure how much it does after mastering:
// band 2.5-7 kHz (6th-order Butterworth high-pass + low-pass, zero-phase), 20 ms energy, median profile over the beats,
// peak-to-peak in dB. Fable's measurement (scipy, same signal): input 0.6 dB; before PRO-02 -14 EDM 4.1, any -14 4.9,
// -11 EDM 9.7, -9 Loud EDM 18.9 dB.
//   node tests/quality/pump_probe.mjs [engineDir]   -> JSON { in, inLufs, edm14, edm14q, any14, any14q, edm11, loud9, stages }
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FS = 44100;
function rnd(seed) { let s = seed; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; }; }
export function pumpSignal(kickAmp = 0.7, padAmp = 0.12, seconds = 20) {
  const n = FS * seconds, L = new Float32Array(n), R = new Float32Array(n), r1 = rnd(7), r2 = rnd(99);
  let a1 = 0, b1 = 0, a2 = 0, b2 = 0; const k1 = 1 - Math.exp(-2 * Math.PI * 8000 / FS), k2 = 1 - Math.exp(-2 * Math.PI * 2000 / FS);
  for (let i = 0; i < n; i++) { const w1 = r1(), w2 = r2(); a1 += k1 * (w1 - a1); b1 += k2 * (a1 - b1); a2 += k1 * (w2 - a2); b2 += k2 * (a2 - b2); L[i] = padAmp * (a1 - b1); R[i] = padAmp * (a2 - b2); }
  const per = Math.round(FS * 0.5);
  for (let i = 0; i < n; i++) { const t = (i % per) / FS; const k = kickAmp * Math.exp(-t * 9) * Math.sin(2 * Math.PI * (45 * t + 100 / 30 * (1 - Math.exp(-t * 30)))) + (t < 0.004 ? kickAmp * 0.5 * rnd(i + 1)() * (1 - t / 0.004) : 0); L[i] += k; R[i] += k; }
  return [L, R];
}
export function padModulation(ch, F) {
  const n = ch[0].length, m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = 0.5 * (ch[0][i] + ch[1][i]);
  const Qs = [0.5176, Math.SQRT1_2, 1.9319];
  const cas = [...Qs.map(q => F.biquad('highpass', FS, 2500, 0, q)), ...Qs.map(q => F.biquad('lowpass', FS, 7000, 0, q))];
  const b = F.filtfilt(m, cas), h = Math.round(FS * 0.02), nb = Math.floor(n / h), e = new Float64Array(nb);
  for (let k = 0; k < nb; k++) { let s = 0; for (let i = k * h; i < (k + 1) * h; i++) s += b[i] * b[i]; e[k] = 10 * Math.log10(s / h + 1e-20); }
  const per = 25, nbeat = Math.floor(nb / per), prof = [];
  for (let j = 0; j < per; j++) { const v = []; for (let q = 4; q < nbeat - 2; q++) v.push(e[q * per + j]); v.sort((x, y) => x - y); prof.push(v[v.length >> 1]); }
  return Math.round((Math.max(...prof) - Math.min(...prof)) * 100) / 100;
}
export async function pumpProbe(ENG = path.join(HERE, '../../dsp')) {
  const { master, analyse } = await import(path.resolve(ENG, 'master.js'));
  const { resolveSettings } = await import(path.resolve(ENG, 'presets.js'));
  const F = await import(path.resolve(ENG, 'filters.js'));
  const src = pumpSignal(), out = { in: padModulation(src, F), stages: {} };
  // the probe sits at about -14.5 LUFS, i.e. already at the -14 target: since PRO-04 that gets level + ceiling only, so the
  // '...q' rows feed the same signal 6 dB quieter (the dynamics then really run) – the -14 gate uses edm14q
  const quiet = src.map(c => c.map(v => v * 0.5));
  out.inLufs = +analyse(src, FS).lufs.toFixed(2);
  for (const [style, genre, target, key, x, extra] of [['balanced', 'edm', 'streaming', 'edm14', src], ['balanced', 'edm', 'streaming', 'edm14q', quiet], ['balanced', 'auto', 'streaming', 'any14', src], ['balanced', 'auto', 'streaming', 'any14q', quiet], ['balanced', 'edm', 'competitive', 'edm11', src], ['loud', 'edm', 'loud', 'loud9', src],
    // review 9 (R9-10): env PUMP_CLEAN=1 adds the opt-in limiter "Clean" rows
    ...(process.env.PUMP_CLEAN ? [['balanced', 'edm', 'competitive', 'edm11c', src, { limiter: 'clean' }], ['loud', 'edm', 'loud', 'loud9c', src, { limiter: 'clean' }]] : [])]) {
    const r = master(x.map(c => c.slice()), FS, resolveSettings(style, genre, { target, ...(extra || {}) }), null), st = r.stats;
    out[key] = padModulation(r.channels, F);
    out.stages[key] = { out: +r.after.lufs.toFixed(2), tp: +st.tpOut.toFixed(2), lim: +st.limMaxGr.toFixed(1), fast: st.comp?.fast ? +st.comp.fast.maxGr.toFixed(1) : 0, glue: st.comp && !st.comp.skipped ? +(st.comp.maxGr || 0).toFixed(1) : 0, clip: st.clip ? +st.clip.maxRed.toFixed(1) : 0, low: st.low ? +st.low.maxGr.toFixed(1) : 0 };
  }
  return out;
}
const MAIN = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (MAIN) console.log(JSON.stringify(await pumpProbe(process.argv[2])));
