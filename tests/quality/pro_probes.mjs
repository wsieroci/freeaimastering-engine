// Synthetic probes for the specification section (REVIEW_FABLE_PRO_2026-12-03 2.10, PRO-08; Fable probes.mjs): writes test
// WAVs that pro_probes.py measures with numpy/scipy (not with the engine's own meters).
//   node tests/quality/pro_probes.mjs <out dir> [engineDir]
// clip_<f>.wav: sine 6 dB into the 8x clipper with the gate open (worst case) · dith16/dith24.wav: -100 dBFS 1 kHz tone,
// sil16.wav: digital silence at 16 bit (TPDF dither) · rs_96_441 / rs_48_441: tone combs through the resampler ·
// tp_in / tp_14 / tp_11 / tp_9: full-band true-peak stress (noise hats + kick + square waves, +1.8 dBTP in) mastered.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, O, ENG = path.join(HERE, '../../dsp')] = process.argv;
const { master } = await import(path.resolve(ENG, 'master.js'));
const { resolveSettings } = await import(path.resolve(ENG, 'presets.js'));
const { encodeWav } = await import(path.resolve(ENG, 'wav.js'));
const { softClip } = await import(path.resolve(ENG, 'dynamics.js'));
const { resample } = await import(path.resolve(ENG, 'resample.js'));
fs.mkdirSync(O, { recursive: true });
const W = (name, ch, fs0, bits = 32) => fs.writeFileSync(path.join(O, name), Buffer.from(encodeWav(ch, fs0, bits, 1)));
const fsr = 44100, res = {};
for (const f0 of [1000, 6000, 9000]) { const n = fsr * 4, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * f0 * i / fsr); const ch = [x]; const r = softClip(ch, fsr, 0.5, 3, { wMin: 1, gateLoDb: -100, gateHiDb: -99 }); W(`clip_${f0}.wav`, ch, fsr); res['clip' + f0] = { maxRed: r.maxRed }; }
{ const n = fsr * 10, x = new Float32Array(n), y = new Float32Array(n); for (let i = 0; i < n; i++) { x[i] = 1e-5 * Math.sin(2 * Math.PI * 1000 * i / fsr); y[i] = x[i]; } W('dith16.wav', [x, y], fsr, 16); W('dith24.wav', [x, y], fsr, 24); const z = new Float32Array(n); W('sil16.wav', [z, z.slice()], fsr, 16); }
{ const f1 = 96000, n = f1 * 4, x = new Float32Array(n); const tones = [1000, 10000, 18000, 20000, 23000, 25000, 30000, 40000];
  for (let i = 0; i < n; i++) { let v = 0; for (const f of tones) v += 0.1 * Math.sin(2 * Math.PI * f * i / f1); x[i] = v; } W('rs_96_441.wav', resample([x], f1, 44100), 44100);
  const f2 = 48000, n2 = f2 * 4, x2 = new Float32Array(n2); const t2 = [1000, 10000, 18000, 20000, 21500, 22500, 23500];
  for (let i = 0; i < n2; i++) { let v = 0; for (const f of t2) v += 0.1 * Math.sin(2 * Math.PI * f * i / f2); x2[i] = v; } W('rs_48_441.wav', resample([x2], f2, 44100), 44100); }
function rnd(seed) { let s = seed; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; }; }
{ const n = fsr * 20, L = new Float32Array(n), R = new Float32Array(n); const r1 = rnd(3), r2 = rnd(5); const per = Math.round(fsr * 0.5);
  for (let i = 0; i < n; i++) { const t = (i % per) / fsr, t8 = (i % (per >> 2)) / fsr; const k = 0.6 * Math.exp(-t * 9) * Math.sin(2 * Math.PI * (45 * t + 100 / 30 * (1 - Math.exp(-t * 30))));
    const hat = Math.exp(-t8 * 60) * 0.35; const sq = 0.12 * Math.sign(Math.sin(2 * Math.PI * 440 * i / fsr)) + 0.1 * Math.sign(Math.sin(2 * Math.PI * 660.5 * i / fsr));
    const sn = (t > 0.25 && t < 0.4) ? 0.5 * Math.exp(-(t - 0.25) * 25) : 0;
    L[i] = k + hat * r1() + sq + sn * r1(); R[i] = k + hat * r2() + sq * 0.9 + sn * r2(); }
  W('tp_in.wav', [L, R], fsr);
  for (const [style, genre, target, key] of [['balanced', 'auto', 'streaming', '14'], ['balanced', 'edm', 'competitive', '11'], ['loud', 'edm', 'loud', '9']]) { const r = master([L.slice(), R.slice()], fsr, resolveSettings(style, genre, { target }), null); W(`tp_${key}.wav`, r.channels, fsr, 24); res['tp' + key] = { ceiling: r.decisions.tp, out: +r.after.lufs.toFixed(2) }; } }
fs.writeFileSync(path.join(O, 'probes_engine.json'), JSON.stringify(res));
