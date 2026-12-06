// Review 9 (R9-05): pumping on the PRO acceptance set (real_set_pro.json) – the same measurement as pump_real.mjs (loudest 45 s,
// any -14 / genre -11 / Loud -9, 2.5-7 kHz band, 20 ms energy ratio out/in, 1 s trend removed, P95 - P5 = pp, P99.5 - P0.5 = p99 in dB),
// but each song at its NATIVE sample rate (48 / 96 kHz). Kept as its own file so pump_real.mjs (64-song gate) stays untouched.
//   node quality/real/pump_pro.mjs <cacheDir> <part> <nparts> [engineDir]   -> one JSON row per render
// env PUMP_KEYS=any14,g11,g9 limits the settings; PRO_SET=<json> another set file (default real_set_pro.json)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, C, PART = '0', NP = '1', ENG = path.join(HERE, '../../dsp')] = process.argv;
const { master } = await import(path.resolve(ENG, 'master.js')); const { resolveSettings } = await import(path.resolve(ENG, 'presets.js')); const { biquad, applyCascade } = await import(path.resolve(ENG, 'filters.js'));
const G = { classical: 'classical', edm: 'edm', folk: 'acoustic', hiphop: 'hiphop', metal: 'metal', rock: 'rock', jazz: 'jazz', pop: 'pop', spoken: 'podcast', lofi: 'lofi', trap: 'trap' };
const SET = process.env.PRO_SET || path.join(HERE, 'real_set_pro.json');
const list = JSON.parse(fs.readFileSync(SET, 'utf8')).filter(t => ['edm', 'hiphop', 'trap', 'pop', 'rock', 'metal'].includes(t.cat));
const part = +PART, np = +NP;
function loudest(id, fsr, d = 45) {
  const raw = fs.readFileSync(path.join(C, id + '.f32')); const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2); const n0 = f.length >> 1, w = d * fsr;
  let best = 0, bv = -1; const hop = fsr; const es = [];
  for (let s = 0; s + hop <= n0; s += hop) { let q = 0; for (let i = s; i < s + hop; i += 7) q += f[2 * i] * f[2 * i]; es.push(q); }
  for (let s = 0; s + d <= es.length; s++) { let q = 0; for (let k = 0; k < d; k++) q += es[s + k]; if (q > bv) { bv = q; best = s; } }
  const st = best * hop, n = Math.min(w, n0 - st); const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * (st + i)]; R[i] = f[2 * (st + i) + 1]; }
  return [L, R];
}
function env(ch, fsr) {
  const m = new Float32Array(ch[0].length); for (let i = 0; i < m.length; i++) m[i] = 0.5 * (ch[0][i] + ch[1][i]);
  applyCascade(m, [biquad('highpass', fsr, 2500, 0, 0.707), biquad('highpass', fsr, 2500, 0, 0.707), biquad('lowpass', fsr, 7000, 0, 0.707), biquad('lowpass', fsr, 7000, 0, 0.707)]);
  const h = Math.round(0.02 * fsr), nb = Math.floor(m.length / h), e = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { let s = 0; for (let i = b * h; i < (b + 1) * h; i++) s += m[i] * m[i]; e[b] = s / h; }
  return e;
}
const pct = (a, p) => { const s = Float64Array.from(a).sort(); return s[Math.floor((s.length - 1) * p)]; };
for (const t of list.filter((_, i) => i % np === part)) {
  const fsr = t.sr, x = loudest(t.id, fsr), ei = env(x, fsr), floor = pct(ei, 0.5) * 0.05;
  const rows = [['balanced', 'auto', 'streaming', 'any14'], ['balanced', G[t.cat], 'competitive', 'g11'], ['loud', G[t.cat], 'loud', 'g9']];
  for (const [style, g, target, key] of rows.filter(r => !process.env.PUMP_KEYS || process.env.PUMP_KEYS.split(',').includes(r[3]))) {
    const r = master(x.map(c => c.slice()), fsr, resolveSettings(style, g, { target }), null), eo = env(r.channels, fsr);
    const gdb = []; for (let b = 0; b < ei.length; b++) if (ei[b] > floor) gdb.push(10 * Math.log10(eo[b] / ei[b]));
    const d = []; for (let k = 0; k < gdb.length; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - 25); j < Math.min(gdb.length, k + 25); j++) { s += gdb[j]; c++; } d.push(gdb[k] - s / c); }
    console.log(JSON.stringify({ id: t.id, cat: t.cat, sr: fsr, key, out: +r.after.lufs.toFixed(2), in: +r.before.lufs.toFixed(2), pp: +(pct(d, 0.95) - pct(d, 0.05)).toFixed(2), p99: +(pct(d, 0.995) - pct(d, 0.005)).toFixed(2), lim: +r.stats.limMaxGr.toFixed(1), fast: r.stats.comp?.fast ? +r.stats.comp.fast.maxGr.toFixed(1) : 0, glue: r.stats.comp && !r.stats.comp.skipped ? +(r.stats.comp.maxGr || 0).toFixed(1) : 0, clip: r.stats.clip ? +r.stats.clip.maxRed.toFixed(1) : 0 }));
  }
}
