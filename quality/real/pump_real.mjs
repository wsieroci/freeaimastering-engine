// Pumping on real music (REVIEW_FABLE_PRO_2026-12-03 2.5, PRO-00/PRO-02; Fable pump_real.mjs): the 33 beat songs of the
// 64-song set, loudest 45 s each, mastered at any -14 / genre -11 / Loud -9. Applied fast gain modulation in the 2.5-7 kHz
// band: 20 ms energy ratio out/in, slow trend (centred 1 s mean) removed, P95 - P5 (pp) and P99.5 - P0.5 (p99) in dB.
//   node quality/real/pump_real.mjs <cacheDir> <part> <nparts> [engineDir]   -> one JSON row per render
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, C, PART = '0', NP = '1', ENG = path.join(HERE, '../../dsp')] = process.argv;
const { master } = await import(path.resolve(ENG, 'master.js')); const { resolveSettings } = await import(path.resolve(ENG, 'presets.js')); const { biquad, applyCascade } = await import(path.resolve(ENG, 'filters.js'));
const fsr = 44100;
const G = { classical: 'classical', edm: 'edm', folk: 'acoustic', hiphop: 'hiphop', metal: 'metal', rock: 'rock', jazz: 'jazz', pop: 'pop', spoken: 'podcast', lofi: 'lofi', trap: 'trap' };
// env PUMP_SET=dev|test limits the songs to one set (tune on dev only), PUMP_KEYS=any14,g11,g9 the settings
const SETS = { dev: ['real_set.json'], test: ['real_set_test.json'] }[process.env.PUMP_SET] || ['real_set.json', 'real_set_test.json'];
const list = SETS.flatMap(f => JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8'))).map(t => [String(t.id), t.cat]).filter(([id, cat]) => ['edm', 'hiphop', 'trap', 'pop', 'rock', 'metal'].includes(cat));
const part = +PART, np = +NP;
function loudest(id, d = 45) { const raw = fs.readFileSync(path.join(C, id + '.f32')); const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2); const n0 = f.length >> 1, w = d * fsr; let best = 0, bv = -1, e = 0; const hop = fsr; const es = []; for (let s = 0; s + hop <= n0; s += hop) { let q = 0; for (let i = s; i < s + hop; i += 7) q += f[2 * i] * f[2 * i]; es.push(q); } for (let s = 0; s + d <= es.length; s++) { let q = 0; for (let k = 0; k < d; k++) q += es[s + k]; if (q > bv) { bv = q; best = s; } } const st = best * hop, n = Math.min(w, n0 - st); const L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i++) { L[i] = f[2 * (st + i)]; R[i] = f[2 * (st + i) + 1]; } return [L, R]; }
function env(ch) { const m = new Float32Array(ch[0].length); for (let i = 0; i < m.length; i++) m[i] = 0.5 * (ch[0][i] + ch[1][i]); applyCascade(m, [biquad('highpass', fsr, 2500, 0, 0.707), biquad('highpass', fsr, 2500, 0, 0.707), biquad('lowpass', fsr, 7000, 0, 0.707), biquad('lowpass', fsr, 7000, 0, 0.707)]); const h = 882, nb = Math.floor(m.length / h), e = new Float64Array(nb); for (let b = 0; b < nb; b++) { let s = 0; for (let i = b * h; i < (b + 1) * h; i++) s += m[i] * m[i]; e[b] = s / h; } return e; }
const pct = (a, p) => { const s = Float64Array.from(a).sort(); return s[Math.floor((s.length - 1) * p)]; };
for (const [id, cat] of list.filter((_, i) => i % np === part)) {
  const x = loudest(id), ei = env(x), floor = pct(ei, 0.5) * 0.05;
  // review 9 (R9-10): env PUMP_CLEAN=1 adds the opt-in limiter "Clean" rows c11 / c9 (same settings as g11 / g9 plus limiter: 'clean')
  const rows = [['balanced', 'auto', 'streaming', 'any14'], ['balanced', G[cat], 'competitive', 'g11'], ['loud', G[cat], 'loud', 'g9'], ...(process.env.PUMP_CLEAN ? [['balanced', G[cat], 'competitive', 'c11', { limiter: 'clean' }], ['loud', G[cat], 'loud', 'c9', { limiter: 'clean' }]] : [])];
  for (const [style, g, target, key, extra] of rows.filter(r => !process.env.PUMP_KEYS || process.env.PUMP_KEYS.split(',').includes(r[3]))) {
    const r = master(x.map(c => c.slice()), fsr, resolveSettings(style, g, { target, ...(extra || {}) }), null), eo = env(r.channels);
    const gdb = [], idx = []; for (let b = 0; b < ei.length; b++) if (ei[b] > floor) { gdb.push(10 * Math.log10(eo[b] / ei[b])); idx.push(b); }
    // remove slow trend: centred 1 s (50 block) mean
    const d = []; for (let k = 0; k < gdb.length; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - 25); j < Math.min(gdb.length, k + 25); j++) { s += gdb[j]; c++; } d.push(gdb[k] - s / c); }
    console.log(JSON.stringify({ id: +id, cat, key, out: +r.after.lufs.toFixed(2), in: +r.before.lufs.toFixed(2), pp: +(pct(d, 0.95) - pct(d, 0.05)).toFixed(2), p99: +(pct(d, 0.995) - pct(d, 0.005)).toFixed(2), lim: +r.stats.limMaxGr.toFixed(1), ...(extra ? { std: r.stats.stdLufs == null ? null : +r.stats.stdLufs.toFixed(2) } : {}), fast: r.stats.comp?.fast ? +r.stats.comp.fast.maxGr.toFixed(1) : 0, glue: r.stats.comp && !r.stats.comp.skipped ? +(r.stats.comp.maxGr || 0).toFixed(1) : 0, clip: r.stats.clip ? +r.stats.clip.maxRed.toFixed(1) : 0 }));
  }
}
