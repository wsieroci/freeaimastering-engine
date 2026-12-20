// The mastering engine: analyse -> decide -> process. Deterministic, pure JS, runs in a Web Worker or in Node.
import { mcos, mexp, mlog10, mlog2, mpow, msin } from './m.js';
import { biquad, biquadDb, applyCascadeS, lowpassZPS, filtfiltS } from './filters.js';
import { measureLoudnessS, hopEnergies, hopEnergiesS, integratedFromHops, shortTermFromHops, lraFromShortTerm, kEnergyS, hopEnergiesGained, hopEnergiesGainedS, kWeighting } from './loudness.js';
import { peakEnvelopeS, truePeak, truePeakS, truePeakNearS, toDb } from './truepeak.js';
import { analyseSpectrumS, levelStatsS, waveformPeaks, clipStatsS, BANDS } from './analysis.js';
import { autoThresholdS, compressS, limiterGain, limiterGainS, softClipS, scOffsetS, releaseBuffers, deEssS, percentile } from './dynamics.js';
import { memCtx, asArr, wholeOf } from './arr.js';
import { targetProfile, GENRES, budgetFor } from './presets.js';
import { applyFadesS } from './edit.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const MIN_FS = 8000, MIN_SECONDS = 3, SILENT_LUFS = -60;

// Refuse inputs the engine cannot master meaningfully, with a message a musician understands.
export class InputError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
export function checkInput(channels, fs) { return checkInputS(memCtx(), channels && channels.length && channels[0].length ? asArr(channels) : null, fs); }
export function checkInputS(ctx, CH, fs) {
  if (!CH || !CH.length || !CH[0].n) throw new InputError('empty', 'This file has no audio in it.');
  if (!(fs >= MIN_FS)) throw new InputError('rate', `The sample rate is ${Math.round(fs)} Hz. We need at least 8 kHz – export the file again at 44.1 or 48 kHz.`);
  if (CH[0].n / fs < MIN_SECONDS) throw new InputError('short', 'This file is shorter than 3 seconds – too short to measure loudness. Upload the whole song.');
  for (const X of CH) for (let s = 0; s < X.n; s += ctx.BL) { const x = X.read(s, Math.min(X.n, s + ctx.BL)); for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) throw new InputError('nan', 'This file contains invalid samples (not numbers). Export it again from your DAW.'); }
}

export function analyse(channels, fs) { return analyseS(memCtx(), asArr(channels), fs); }
export function analyseS(ctx, CH, fs) {
  const loud = measureLoudnessS(ctx, CH, fs);
  // one pass for the sample peak and RMS, shared by the true-peak meter and the clipping check
  const { peak, ...ls } = levelStatsS(ctx, CH);
  const tp = truePeakS(ctx, CH, 24, 7.5, peak);
  return { fs, channels: CH.length, seconds: CH[0].n / fs, lufs: loud.integrated, lra: loud.lra, stMax: loud.shortTermMax, mMax: loud.momentaryMax,
    tpDb: toDb(tp), ...ls, spectrum: analyseSpectrumS(ctx, CH, fs), shortTerm: loud.shortTerm, clip: clipStatsS(ctx, CH, fs, peak) };
}

export function checkAnalysis(an) {
  if (!(an.lufs > SILENT_LUFS)) throw new InputError('silent', `This file is silent or almost silent (${Number.isFinite(an.lufs) ? an.lufs.toFixed(1) + ' LUFS' : 'no measurable loudness'}). Raising it to a streaming level would only amplify noise – check that you exported the right track.`);
}

// ---------- EQ decisions ----------
const EQ_BANK = [[ 'lowshelf', 45, 0.7 ], [ 'peak', 80, 1.1 ], [ 'peak', 160, 1.1 ], [ 'peak', 300, 1.1 ], [ 'peak', 600, 1.1 ], [ 'peak', 1200, 1.1 ],
  [ 'peak', 2400, 1.1 ], [ 'peak', 4800, 1.1 ], [ 'peak', 9000, 1.1 ], [ 'highshelf', 13000, 0.7 ]];

// Desired correction per band (dB) from the measured spectrum vs. a target (genre curve or a reference track).
export function correctionCurve(measured, target, strength, opt = {}) {
  const nb = BANDS.length, d = new Array(nb).fill(0);
  // level alignment: median difference 100 Hz - 8 kHz (robust against one strong bump)
  const diffs = []; for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && measured[b] > -100) diffs.push(measured[b] - target[b]);
  diffs.sort((a, b) => a - b);
  const off = diffs.length ? (diffs.length % 2 ? diffs[(diffs.length - 1) / 2] : 0.5 * (diffs[diffs.length / 2 - 1] + diffs[diffs.length / 2])) : 0;
  for (let b = 0; b < nb; b++) d[b] = measured[b] > -100 ? measured[b] - target[b] - off : 0;
  // split the difference into a broad part (2-octave Gaussian smoothing) and local bumps (mud, harshness, boom)
  // bands below 35 Hz / above 16 kHz and absent content do not steer the broad estimate
  const use = d.map((v, b) => BANDS[b] >= 35 && BANDS[b] <= 16000 && measured[b] > -100);
  const dc = d.map(v => clamp(v, -6, 8));
  const smooth = arr => arr.map((_, b) => { let s = 0, w = 0; for (let k = -9; k <= 9; k++) { const j = b + k; if (j < 0 || j >= nb || !use[j]) continue; const wk = mexp(-0.5 * (k / 4) ** 2); s += wk * arr[j]; w += wk; } return w ? s / w : 0; });
  // robust broad estimate: clip bumps down to the running estimate twice, so a resonance does not lift its own baseline
  let broad = smooth(dc);
  for (let it = 0; it < 2; it++) broad = smooth(dc.map((v, b) => Math.min(v, broad[b] + 0.5)));
  const local = d.map((v, b) => v - broad[b]);
  const lsm = local.map((v, b) => 0.25 * (local[b - 1] ?? v) + 0.5 * v + 0.25 * (local[b + 1] ?? v));
  const soft = (v, dead) => Math.sign(v) * Math.max(0, Math.abs(v) - dead);
  const maxBoost = opt.maxBoost ?? 2.5, maxCut = opt.maxCut ?? 3.5, dead = opt.dead ?? 0.75;
  const kL = strength / 0.6, kB = opt.reference ? strength : 0.35 * strength / 0.6;
  return d.map((v, b) => {
    const f = BANDS[b];
    if (f < Math.max(30, opt.minF || 0) || f > 17000) return 0;   // nothing below the clean-up high-pass
    if (v < -8 && !opt.reference) return 0;            // content simply absent there: boosting would only lift noise
    // a local deviation opposite in sign to the total one is only the skirt of a neighbouring bump: ignore it
    // Cut narrow bumps firmly; fill narrow dips only gently (an engineer cuts resonances and boosts broadly).
    const loc = Math.sign(lsm[b]) === Math.sign(d[b]) ? lsm[b] : 0;
    const locC = loc > 0 || opt.reference ? 1.3 * kL * soft(loc, dead) : 0.4 * kL * soft(loc, 2.0);
    let c = -(locC + kB * soft(broad[b], opt.reference ? dead : 2.0));
    const edge = f < 50 || f > 12000;
    c = clamp(c, -(edge ? maxCut * 0.6 : maxCut), edge ? maxBoost * 0.4 : maxBoost);
    return c;
  });
}

// Fit the fixed filter bank to the desired dB curve (Gauss-Newton with a small ridge penalty).
export function fitEq(desired, fs, caps = { cut: 3.5, boost: 2.5 }) {
  const BANK = EQ_BANK.filter(([, fc]) => fc < 0.42 * fs);   // low sample rates: drop filters near or above Nyquist
  const K = BANK.length, idx = BANDS.map((f, b) => b).filter(b => BANDS[b] >= 30 && BANDS[b] <= 16000 && BANDS[b] < fs / 2.2);
  const g = BANK.map(([, fc]) => { let best = 0, bd = 1e9; idx.forEach(b => { const dd = Math.abs(mlog2(BANDS[b] / fc)); if (dd < bd) { bd = dd; best = b; } }); return desired[best] * 0.7; });
  const resp = gains => idx.map(b => gains.reduce((s, gk, k) => s + (Math.abs(gk) < 1e-4 ? 0 : biquadDb(biquad(BANK[k][0], fs, BANK[k][1], gk, BANK[k][2]), fs, BANDS[b])), 0));
  for (let it = 0; it < 6; it++) {
    const r0 = resp(g), e = idx.map((b, i) => desired[b] - r0[i]);
    const J = [];
    for (let k = 0; k < K; k++) { const g2 = g.slice(); g2[k] += 0.25; const r1 = resp(g2); J.push(r1.map((v, i) => (v - r0[i]) / 0.25)); }
    // normal equations (J^T J + l I) dg = J^T e
    const A = Array.from({ length: K }, (_, a) => Array.from({ length: K }, (_, c) => J[a].reduce((s, v, i) => s + v * J[c][i], 0) + (a === c ? 1.5 : 0)));
    const y = J.map(row => row.reduce((s, v, i) => s + v * e[i], 0));
    const dg = solve(A, y);
    for (let k = 0; k < K; k++) g[k] = clamp(g[k] + dg[k], -caps.cut, caps.boost);
  }
  // no fitted filter exceeds the caps the report states; neither does the summed response at any band
  const r = resp(g); let worst = 1; idx.forEach((b, i) => { const v = r[i]; if (v < -caps.cut - 0.05) worst = Math.min(worst, caps.cut / -v); if (v > caps.boost + 0.05) worst = Math.min(worst, caps.boost / v); });
  if (worst < 1) for (let k = 0; k < K; k++) g[k] *= worst;
  return BANK.map(([type, fc, Q], k) => ({ type, fc, Q, gain: Math.round(g[k] * 100) / 100 }));
}

// ---------- reference matching (engine round 2026-12-07/08, owner-approved; REVIEW_FABLE_REFERENCE_2026-12-07.md REF-12) ----------
// The amount k (0..1) moves the EQ in a straight line from the normal master's corrective EQ (k = 0: exactly the filters the master
// uses without a reference) to the reference fit (k = 1), filter gain by filter gain, so the closeness grows in proportion to k.
// The fit aims at the whole level-aligned difference, smoothed over about half an octave (REF_SIG thirds), within REF_CAPS (edges
// 60 % / 40 %). Guard: after re-aligning on the median of 100 Hz–8 kHz (as every comparison does), no band may end more than
// REF_WORSE dB further from the reference than the normal master leaves it – for any difference within ±REF_U of the measured one
// (±REF_U_LOW below REF_LOW_F), because the engine's mid-channel spectrum and an independent L+R band measurement differ by up to
// about 1 dB (several dB in the low end, where side bass and the band's own slope count). Bands that break it get a corrected wish
// and four times the weight per round (refit, up to 10 rounds); if one still does, the whole fit is blended back toward the normal
// EQ until none does (the "reach" in decisions.refFit).
export const REF_SIG = 0.7, REF_WORSE = 0.5, REF_U = 0.8, REF_U_LOW = 4, REF_LOW_F = 125;
export function refDiff(m, t) {   // song minus reference per band, level-aligned on the median of 100 Hz - 8 kHz (as correctionCurve)
  const nb = BANDS.length, ds = [];
  for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && m[b] > -100 && t[b] > -100) ds.push(m[b] - t[b]);
  ds.sort((a, b) => a - b);
  const off = ds.length ? (ds.length % 2 ? ds[(ds.length - 1) / 2] : 0.5 * (ds[ds.length / 2 - 1] + ds[ds.length / 2])) : 0;
  return BANDS.map((f, b) => (m[b] > -100 && t[b] > -100 ? m[b] - t[b] - off : null));
}
// the reference fit's own bank: shelves at 45 Hz / 13 kHz and a bell every third of an octave from 63 Hz to 10 kHz (Q 3, about half
// an octave wide), so the fit can follow a difference that changes sign within an octave without pushing the neighbouring band the
// wrong way (the ten wide filters of EQ_BANK could not: 1-4 bands per pair ended > 1 dB further away, REVIEW_FABLE_REFERENCE)
export const REF_BANK = [['lowshelf', 45, 0.7], ...Array.from({ length: 23 }, (_, i) => ['peak', Math.round(63 * mpow(2, i / 3)), 3]), ['highshelf', 13000, 0.7]];
// a filter's response as a 1/3-octave band hears it: the power gain averaged over 7 points across the band (a centre-only response
// misses the ripple between neighbouring narrow bells)
const REF_PTS = [-3, -2, -1, 0, 1, 2, 3].map(i => mpow(2, i / 21));
const REF_GRID = Array.from({ length: 448 }, (_, i) => 30 * mpow(2, i / 48));
function bandRespOne(q, fs) {
  if (!q || Math.abs(q.gain) < 1e-4) return new Array(BANDS.length).fill(0);
  const co = designOf(q, fs);
  return BANDS.map(f => { let p = 0, n = 0; for (const m of REF_PTS) { const ff = f * m; if (ff >= fs / 2) continue; p += mpow(10, biquadDb(co, fs, ff) / 10); n++; } return n ? 10 * mlog10(p / n) : 0; });
}
export function refBandResp(filters, fs) { const r = new Array(BANDS.length).fill(0); for (const q of filters.filter(Boolean)) { const o = bandRespOne(q, fs); for (let b = 0; b < r.length; b++) r[b] += o[b]; } return r; }
// weighted Gauss-Newton fit of the bank to a dB curve per band (w = 0: ignored), ridge penalty; the caps then hold on a 1/48-octave grid
function fitW(desired, w, fs, caps, ridge, bank = REF_BANK) {
  const BANK = bank.filter(([, fc]) => fc < 0.42 * fs), K = BANK.length;
  const idx = BANDS.map((f, b) => b).filter(b => w[b] > 0);
  const g = new Array(K).fill(0);
  const one = (k, gk) => bandRespOne({ type: BANK[k][0], fc: BANK[k][1], Q: BANK[k][2], gain: gk }, fs);
  const per = BANK.map((_, k) => one(k, 0));
  const sum = () => BANDS.map((_, b) => per.reduce((s, r) => s + r[b], 0));
  for (let it = 0; it < 8; it++) {
    const r0 = sum(), e = idx.map(b => desired[b] - r0[b]), J = [];
    for (let k = 0; k < K; k++) { const r1 = one(k, g[k] + 0.25); J.push(idx.map(b => (r1[b] - per[k][b]) / 0.25)); }
    const A = Array.from({ length: K }, (_, a) => Array.from({ length: K }, (_, c) => J[a].reduce((s, v, i) => s + w[idx[i]] * v * J[c][i], 0) + (a === c ? ridge : 0)));
    const y = J.map(row => row.reduce((s, v, i) => s + w[idx[i]] * v * e[i], 0));
    const dg = solve(A, y);
    for (let k = 0; k < K; k++) { g[k] = clamp(g[k] + dg[k], -caps.cut, caps.boost); per[k] = one(k, g[k]); }
  }
  const out = () => BANK.map(([type, fc, Q], k) => ({ type, fc, Q, gain: g[k] }));
  let worst = 1;
  eqResponse(out(), fs, REF_GRID.filter(f => f < fs / 2.2)).forEach(v => { if (v < -caps.cut - 0.05) worst = Math.min(worst, caps.cut / -v); if (v > caps.boost + 0.05) worst = Math.min(worst, caps.boost / v); });
  if (worst < 1) for (let k = 0; k < K; k++) g[k] *= worst;
  return out();
}
// normal = the normal master's corrective filters for this song; returns { filters, reach, gap0, gapN, gapF, gap1 } (tone gap to the
// reference, RMS dB over 40 Hz - 12.5 kHz on the engine's bands: input, normal EQ, full fit, this amount)
export function refMatch(an, ref, normal, k, fs, minF, caps = REF_CAPS) {
  const nb = BANDS.length, e0 = refDiff(an.spectrum.bands, ref.spectrum.bands);
  const use = BANDS.map((f, b) => e0[b] !== null && f >= Math.max(30, minF || 0) && f <= 16000 && f < fs / 2.2);
  const rOf = fl => refBandResp(fl, fs), rN = rOf(normal);
  const MIDB = BANDS.map((f, b) => b).filter(b => use[b] && BANDS[b] >= 100 && BANDS[b] <= 8000);
  const offOf = r => { const v = MIDB.map(b => e0[b] + r[b]).sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : 0.5 * (v[v.length / 2 - 1] + v[v.length / 2])) : 0; };
  const sm = BANDS.map((_, b) => { if (!use[b]) return 0; let s = 0, w = 0; for (let j = 0; j < nb; j++) { if (!use[j]) continue; const wk = mexp(-0.5 * ((j - b) / REF_SIG) ** 2); s += wk * e0[j]; w += wk; } return w ? s / w : 0; });
  const D = BANDS.map((f, b) => { if (!use[b]) return 0; const edge = f < 50 || f > 12000; return clamp(-sm[b], -(edge ? caps.cut * 0.6 : caps.cut), edge ? caps.boost * 0.4 : caps.boost); });
  const W = use.map(u => (u ? 1 : 0));
  // allowed (re-aligned) response per band: |x + r| <= |x + n| + REF_WORSE for x = e0 ± U (both ends bound the interval). Two versions:
  // the fit aims inside ivF, where n = the response of whichever is closer to the reference in that band – the mix itself (n = 0) or the
  // normal master (rN), so a band the normal EQ had moved away is brought back (bench 2026-12-08: electronica pairs ended as far from the
  // reference as the mix); ivG (n = rN: no band further than the normal master leaves it) is the blend-back's fallback
  const oN = offOf(rN);
  const ivOf = best => BANDS.map((_, b) => { if (!use[b]) return null; const U = BANDS[b] < REF_LOW_F ? REF_U_LOW : REF_U, nN = rN[b] - oN, n = best && Math.abs(e0[b]) < Math.abs(e0[b] + nN) ? 0 : nN, x1 = e0[b] - U, x2 = e0[b] + U, L1 = Math.abs(x1 + n) + REF_WORSE, L2 = Math.abs(x2 + n) + REF_WORSE; return [Math.max(-x1 - L1, -x2 - L2), Math.min(-x1 + L1, -x2 + L2)]; });
  const ivF = ivOf(true), ivG = ivOf(false);
  const over = (r, iv) => { const o = offOf(r); return BANDS.map((_, b) => (use[b] ? Math.max(0, r[b] - o - iv[b][1]) - Math.max(0, iv[b][0] - (r[b] - o)) : 0)); };
  let full = fitW(D, W, fs, caps, 0.5);
  for (let it = 0; it < 10; it++) {
    const r = rOf(full), ov = over(r, ivF); if (!ov.some(v => Math.abs(v) > 1e-9)) break;
    for (let b = 0; b < nb; b++) if (Math.abs(ov[b]) > 1e-9) { D[b] = r[b] - ov[b] - 0.1 * Math.sign(ov[b]); W[b] = Math.min(256, W[b] * 4); }
    full = fitW(D, W, fs, caps, 0.5);
  }
  // the normal master's EQ as a curve on the same bank, then the straight line from it to the fit
  const gN = fitW(rN.map((v, b) => (use[b] ? v : 0)), use.map(u => (u ? 1 : 0)), fs, { cut: 12, boost: 12 }, 0.05).map(q => q.gain);
  const mix = a => full.map((q, i) => ({ type: q.type, fc: q.fc, Q: q.Q, gain: gN[i] + a * (q.gain - gN[i]) }));
  // blend-back: ivF, except in bands where the normal EQ (a = 0) is already outside ivF – there blending cannot meet ivF, and insisting
  // would pull the whole fit to reach 0 (3 of Fable's 13 pairs); those bands also accept ivG (no further than the normal master leaves
  // them): the union of both, so the reach is never below the ivF-only blend (ivG alone cut it to 0.3–0.5 on the bench's electronica)
  const ov0 = over(rOf(mix(0)), ivF), ivB = ivF.map((v, b) => (v && Math.abs(ov0[b]) > 1e-9 ? [Math.min(v[0], ivG[b][0]), Math.max(v[1], ivG[b][1])] : v));
  const bad = a => over(rOf(mix(a)), ivB).some(v => Math.abs(v) > 1e-9);
  let a = 1;
  if (bad(1)) { let lo = 0, hi = 1; for (let i = 0; i < 12; i++) { const m = 0.5 * (lo + hi); if (bad(m)) hi = m; else lo = m; } a = lo; }
  const gap = r => { const o = offOf(r); let s = 0, n = 0; for (let b = 0; b < nb; b++) if (use[b] && BANDS[b] >= 40 && BANDS[b] <= 12600) { s += (e0[b] + r[b] - o) ** 2; n++; } return n ? Math.sqrt(s / n) : 0; };
  let filters = k <= 0 ? normal.slice() : mix(a * k);
  if (k > 0) {   // the caps the report states hold for the filters actually used (the straight line may add the two fits' ripples)
    let worst = 1; eqResponse(filters, fs, REF_GRID.filter(f => f < fs / 2.2)).forEach(v => { if (v < -caps.cut) worst = Math.min(worst, caps.cut / -v); if (v > caps.boost) worst = Math.min(worst, caps.boost / v); });
    filters = filters.map(q => ({ ...q, gain: Math.trunc(q.gain * worst * 100) / 100 })).filter(q => Math.abs(q.gain) >= 0.05);
  }
  return { filters, reach: a, gap0: gap(new Array(nb).fill(0)), gapN: gap(rN), gapF: gap(rOf(mix(a))), gap1: gap(rOf(filters)) };
}

function solve(A, y) {
  const n = y.length, M = A.map((r, i) => [...r, y[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

export function eqResponse(filters, fs, freqs) {
  filters = filters.filter(Boolean);
  return freqs.map(f => filters.reduce((s, q) => s + (q.gain === 0 && q.type !== 'highpass' ? 0 : biquadDb(designOf(q, fs), fs, f)), 0));
}
const designOf = (q, fs) => biquad(q.type, fs, q.fc, q.gain || 0, q.Q);

// Correction from a measured genre profile: only the part of the deviation that lies OUTSIDE the range released
// tracks of that genre occupy (25th..75th percentile per band) is corrected. A kick-heavy 80 Hz that sits inside the
// genre's range is left alone; a 300 Hz build-up beyond it is reduced. Returns dB per band and the per-band excess.
export function profileCorrection(measured, prof, strength, opt = {}) {
  const nb = BANDS.length, med = prof.med;
  const diffs = []; for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && measured[b] > -100) diffs.push(measured[b] - med[b]);
  diffs.sort((x, y) => x - y);
  const off = diffs.length ? (diffs.length % 2 ? diffs[(diffs.length - 1) / 2] : 0.5 * (diffs[diffs.length / 2 - 1] + diffs[diffs.length / 2])) : 0;
  const dev = new Array(nb).fill(0), ex = new Array(nb).fill(0);
  for (let b = 0; b < nb; b++) {
    if (!(measured[b] > -100)) continue;
    const d = measured[b] - med[b] - off; dev[b] = d;
    // (opt.wideTop: 1.3x wider tolerance above 6 kHz, the review's PRO-06 proposal for "Any genre" – tried 2026-12-03 and NOT
    // used: it also removed small top cuts that the tone tests rely on (verify.py dull/harsh fell below 1 dB of correction);
    // the TOP_CUT cap below does the job alone)
    const tol = (opt.tol ?? 0.8) * (BANDS[b] >= 6000 && opt.wideTop ? 1.3 : 1), up = Math.max(0.5, tol * (prof.hi[b] - med[b])), dn = Math.max(0.5, tol * (med[b] - prof.lo[b]));
    ex[b] = d > up ? d - up : d < -dn ? d + dn : 0;
  }
  // light smoothing across neighbouring bands (filters are about 1 octave wide anyway)
  const sm = ex.map((v, b) => 0.25 * (ex[b - 1] ?? v) + 0.5 * v + 0.25 * (ex[b + 1] ?? v));
  const maxBoost = opt.maxBoost ?? 2.5, maxCut = opt.maxCut ?? 3.5;
  // real harshness = an excess of at least 2 dB somewhere in 3-5 kHz (reported). Since 2026-12-04 (PRO-06 second step) it
  // no longer lifts the top cap: cuts at 6 kHz and above stay within TOP_CUT dB on every mix, harshness is corrected below
  // 6 kHz only (the 2.4 and 4.8 kHz bells). Before, a harsh mix got the full 3.5 dB top cut and 7-8 of 64 songs lost 2-3.6 dB
  // at 8-10 kHz. (A dynamic 2.8-5.6 kHz de-harsh band was tried on top: no gate gained, the 10 ms distortion proxy – which
  // reads a moving band gain as distortion – 0.7-1.1 dB worse in median; dropped.)
  const harsh = BANDS.some((f, b) => f >= 3000 && f <= 5100 && ex[b] >= 2);
  const corr = sm.map((v, b) => {
    const f = BANDS[b];
    if (f < Math.max(30, opt.minF || 0) || f > Math.min(16000, opt.fs ? opt.fs * 0.4 : 16000)) return 0;
    if (!(measured[b] > -100) || dev[b] < -12) return v > 0 ? -Math.min(maxCut, v * strength) : 0;   // absent content: never boost noise
    let c = v > 0 ? -1.1 * strength * v : -0.7 * strength * v;     // cut excess firmly, fill a lack gently
    const edge = f < 50 || f > 12000;
    const cut = f >= 6000 && !opt.noTopCap ? Math.min(TOP_CUT, maxCut) : maxCut;
    return clamp(c, -(edge ? Math.min(cut, maxCut * 0.6) : cut), edge ? maxBoost * 0.4 : maxBoost);
  });
  return { corr, dev, excess: ex, off, harsh };
}

// ---------- decisions ----------
export const MASTERED_PLR = 10;
export function decide(an, s, ref) {
  const fs = an.fs;
  // review 9 (R9-20): stage limits – every key optional, an empty object changes nothing. eq 0..1 (share of the corrective EQ),
  // hp/fast/lev/low/keep/img false = off, glue/clip false = off or a number = at most that many dB, lim = most limiting in dB
  const stg = s.stage && typeof s.stage === 'object' ? s.stage : {};
  const eqK = stg.eq === undefined || stg.eq === null ? 1 : stg.eq === false ? 0 : clamp(+stg.eq || 0, 0, 1);
  // R9-02: the reference is used as data (its 1/3-octave curve, loudness and true peak) – from the audio or from a recall string, the same numbers
  if (ref) ref = refFromCurve(refCurveOf(ref));
  const prof = s.profileOverride || targetProfile(s.genre);
  let corr, target, dev = null, excess = null;
  const minF = (s.hp || 25) * 1.6;
  // an input that already looks mastered (loud and dense) gets level and true peak only, plus a very light EQ
  const plr = an.tpDb - an.lufs;
  // reference track (musician score M1, 2026-12-01): by default it sets the TONE only – the chosen loudness target and the
  // normal loud path stay. Its loudness (and the reference-style glue rule) apply only when s.refLoud is on. s.refStrength
  // (0..1, default 0.6) scales how much of the measured difference the EQ corrects; 0 = no reference EQ at all.
  const refL = !!(ref && s.refLoud), refK = ref ? clamp(s.refStrength ?? 0.6, 0, 1) : 0;
  // review 5 (R5-10, 2026-12-05): density for this test from the true peak capped at 0 dBFS. A lossy decode (MP3/AAC) overshoots a
  // master limited at about 0 dBFS by 0.5-3 dB (measured: song230 +0.6, FMA 7484 +2.0, 110782 +3.2 dBTP), which made released loud
  // MP3s look dynamic (TP-based PLR 10-13) and sent them through the full chain – EQ, up to 4 dB glue and 4.4 dB limiting on a file
  // that was then turned down. Capped at 0 dBFS they read PLR 7.9-9.9; the limit moves from 9.5 to 10 so that a master limited at
  // 0 dBFS and −10 LUFS counts. No song of the 64-song gate is louder than −12.5 LUFS, so the gate rows cannot change.
  // The paths below (at target, already limited) keep priority, so our own masters fed back in are treated exactly as before.
  const plrM = Math.min(an.tpDb, 0) - an.lufs;
  const mastered0 = !refL && an.lufs > -11 && plr < 9.5;
  // "do no harm" (pro review PRO-04, 2026-12-03): a file that is already within 1 LU of the target and no denser than the
  // target allows (PLR at most the ceiling-to-target distance + 1.5 dB) – typically our own master fed back in, or a mix
  // with a limiter on the bus – gets level and ceiling only: no glue, fast compressor, clipper, leveller or clean-up
  // high-pass, EQ at 35 %. Mastering a master again then changes (almost) nothing.
  // Level-only rule v2 (QUALITY_BENCH_FABLE_2026-12-08 §6.3, owner 2026-12-08): "at target" only for files that look finished – PLR
  // under AT_PLR (already limited), OR within 0.25 LU of the target (our own masters land within 0.04 LU), OR a true peak within
  // 0.5 dB under the ceiling with a limiter's flat top. A peak-normalised MIX that happens to sit within 1 LU of the target
  // (electronica premasters at -13 ... -15, typical -16 ... -18 premasters at the Apple target) gets the normal chain.
  const atLike = plr < AT_PLR || Math.abs(an.lufs - s.lufs) <= 0.25 || (an.tpDb >= s.tp - 0.5 && an.tpDb <= s.tp + 0.05 && (an.clip ? an.clip.topSpreadDb : 99) <= 1.2);
  const atTarget = !refL && !mastered0 && atLike && Math.abs(an.lufs - s.lufs) <= 1.0 && plr <= (s.tp - s.lufs) + 1.5;
  // ... and a file that is already limited to this ceiling (true peak within 0.35 dB under it, the loudest 1 % of its 10 ms
  // peaks within 1.2 dB of each other – a limiter's flat top) but quieter than the target: our own "best clean master" fed
  // back in, or a master someone stopped early on purpose. Pushing it would only add another layer of limiting, so it keeps
  // its level and gets the ceiling only. A peak-normalised mix (few peaks near the top, spread several dB) is not caught.
  const limitedBelow = !refL && !mastered0 && !atTarget && an.tpDb >= s.tp - 0.35 && an.tpDb <= s.tp + 0.05 && (an.clip ? an.clip.topSpreadDb : 99) <= 1.2 && an.lufs < s.lufs - 1;
  const mastered = mastered0 || (!refL && !atTarget && !limitedBelow && an.lufs > -11 && plrM < MASTERED_PLR);
  const keep = atTarget || limitedBelow, light = mastered || keep;
  // clipped: flat-topped runs only (third review: overs are intact audio in float/lossy files, see clipStats)
  const clipped = !!(an.clip && an.clip.clipPerMin > 3);
  // (third review D4, tried 2026-11-30: treating a flat top – the loudest 1 % of 10 ms peaks within 0.3 dB, clipStats
  // topSpreadDb – as "loud parts already limited" also caught loops with identical hits: the pilot-tone test signal and
  // the review's clean 808 loop read 0.0 dB. Not used; master() falls back to gain + limiter instead, see there.)
  if (ref) {
    target = ref.spectrum.bands;
    corr = new Array(BANDS.length).fill(0);
  } else {
    target = prof.med;
    // tolerance: 80 % of the genre's interquartile half-width; 60 % for 'any genre', whose pooled range also holds the
    // differences BETWEEN genres and would otherwise excuse real problems
    const r = profileCorrection(an.spectrum.bands, prof, s.eqStrength * eqK * (keep ? 0 : mastered ? 0.35 : 1), { minF, fs, tol: prof.key === 'all' ? 0.6 : 0.8 });
    corr = r.corr; dev = r.dev; excess = r.excess;
  }
  // bass-driven genres (hip hop, trap, EDM): the measured profiles come from freely licensed releases, which carry less
  // sub and 808 than chart releases – cut at most 1.5 dB below 125 Hz there
  if (!ref && s.monoMode === 'eager') for (let b = 0; b < BANDS.length; b++) if (BANDS[b] < 125 && corr[b] < -1.5) corr[b] = -1.5;
  const tr = !!s.transparent && !ref;   // Transparent style (PRO-07): loudness and ceiling only
  // a file at the target / already limited (PRO-04) gets no EQ at all: 35 % still moved bands by up to 2.4 dB on a second pass
  let corrective = ref || tr || keep || eqK === 0 ? [] : fitEq(corr, fs, PROFILE_CAPS).filter(q => Math.abs(q.gain) >= 0.3);
  let refFit = null;
  if (ref && eqK > 0) {   // also on the level-only paths (at target / limited below): a loaded reference is never ignored (bench 2026-12-08)
    // the normal master's corrective EQ for this song (exactly the no-reference path below), then the straight line toward the reference
    const s0 = Object.assign({}, s, { refLoud: false, refStrength: undefined }), dN = decide(an, s0, null);
    refFit = refMatch(an, ref, dN.corrective, refK * eqK, fs, minF, refCapsFor(refK * eqK));
    corrective = refFit.filters;
  }
  // bass-to-mid tilt of the corrective EQ (63-100 Hz against the median of 250 Hz-2 kHz) is capped at -2.5 dB: on
  // sub-heavy mixes a bass cut plus a mid boost plus the limiter took up to 6 dB off 80 Hz against the mids (third review
  // D7). The bass cuts are scaled down until the tilt is within the cap; the bass keeping after the dynamics holds the rest.
  // (-2 dB was tried: more sub reaches the clipper and the pilot-tone IM test at -11 fails, -30.6 dB.)
  if (!ref && corrective.length) corrective = capBassTilt(corrective, fs, -2.5);
  // the fitted filters may still sum to more than TOP_CUT dB at 6-13 kHz (the 4.8 kHz and 9 kHz bells overlap): scale the
  // top cuts down until they do not (PRO-06; since 2026-12-04 also on harsh mixes – see profileCorrection)
  if (!ref && corrective.length) corrective = capTopCut(corrective, fs, -TOP_CUT);
  // style tone controls + plain-language revisions on top (shelf corners kept well below Nyquist)
  const tone = [];
  let bright = s.brightness; if (s.brightCap !== undefined && s.brightCap !== null) bright = Math.min(bright, s.brightCap);
  const lsF = Math.min(220, fs * 0.3), hsF = Math.min(6500, fs * 0.35);
  if (Math.abs(s.warmth) > 0.02) tone.push({ type: 'lowshelf', fc: lsF, Q: 0.6, gain: Math.round(s.warmth * 2.5 * 100) / 100, role: 'warmth' });
  const hs = bright * 2.5 - Math.max(0, s.warmth) * 0.8;
  if (Math.abs(hs) > 0.05) tone.push({ type: 'highshelf', fc: hsF, Q: 0.6, gain: Math.round(hs * 100) / 100, role: 'brightness' });
  for (const q of s.userEq || []) if (q && q.fc < fs * 0.42 && Math.abs(q.gain) > 0.05) tone.push({ type: q.type || 'peak', fc: q.fc, Q: q.Q || 0.9, gain: clamp(q.gain, -6, 6), role: q.role || 'revision' });
  // clean-up high-pass only when it has something to remove (pro review PRO-05, 2026-12-03): energy below its frequency
  // within HP_SUB_DB of the whole mix, or a DC offset above HP_DC_DB. Before, it always ran – and a minimum-phase high-pass
  // at 25 Hz alone raised the true peak of dense, released tracks by +0.3 ... +3.2 dB (8 tracks, median +1.2), i.e. about
  // 1 dB more limiting before anything else happened. The level the filter sees is read from the measured spectrum.
  const subDb = an.spectrum.sub ? an.spectrum.sub[s.hp] ?? an.spectrum.sub[Object.keys(an.spectrum.sub).reduce((a, k) => (Math.abs(k - s.hp) < Math.abs(a - s.hp) ? +k : a), 25)] : 0;
  const hpNeeded = !!s.hp && !keep && stg.hp !== false && (subDb > HP_SUB_DB || (an.dcDb ?? -200) > HP_DC_DB);
  const hp = hpNeeded ? { type: 'highpass', fc: s.hp, Q: Math.SQRT1_2, gain: 0, role: 'clean-up', subDb } : null;
  // dense inputs (PLR < 12 dB): the whole EQ stage runs zero-phase (forward + backward with half-gain filters: the same
  // magnitude, no phase rotation), so filtering cannot pile the peaks up before the limiter
  const zeroPhase = plr < ZP_PLR;
  // dynamics: adapt to how compressed the mix already is (PLR = true peak - integrated loudness)
  let glue = s.glue;
  if (!refL) { if (plr < 8) glue = 0; else if (plr < 9.5) glue *= 0.4; else if (plr < 11) glue *= 0.7; else if (plr > 16) glue *= 1.25; }
  else { const rplr = ref.tpDb - ref.lufs; glue = clamp(s.glue + (plr - rplr) * 0.3, 0.5, 4); }
  if (light || clipped || tr) glue = 0;
  if (stg.glue === false) glue = 0; else if (typeof stg.glue === 'number') glue = Math.min(glue, Math.max(0, stg.glue));
  // dynamics class from the measurement (pro review PRO-03, 2026-12-03): with "Any genre" a very dynamic mix (PLR >= 20 dB
  // or LRA >= 12 LU – acoustic, jazz, classical, film) is treated like the soft class (no fast compressor, small clipper
  // budget), from PLR >= 23 dB and LRA >= 12 LU like classical, and the glue compressor works at half its depth. Only
  // numbers we already measure; no genre guessing. A chosen genre keeps its own class.
  let cls = s.cls || 'any', dynCls = null;
  if (cls === 'any' && !refL && (plr >= 20 || an.lra >= 12)) { dynCls = plr >= 23 && an.lra >= 12 ? 'classical' : 'soft'; cls = dynCls; glue *= 0.5; }
  // a very dynamic mix with "Any genre" also gets a gentler limiter (DYN_LIM = 4 dB on the loud peaks, single peaks 2 dB more)
  // and a glue range of 1.5 dB: on 20 such songs the stages together took up to 25 dB at -14 before (3 dB for the classical
  // class was tried: 3 songs that already stopped short ended 3.6-4.3 LU quieter still)
  const attackMs = 8 + s.punch * 40;              // longer attack lets transients through = more punch
  // transient shaper (2026-12-08, QUALITY_BENCH_FABLE §6.2): punch above SHAPE_FROM lifts the attacks – Punchy (0.9) +6 dB, one
  // "More punch" tap from Balanced (ask.js TAP_PUNCH: 0.9) the same, two taps (1.0) SHAPE_MAX. Never on the level-only / already mastered paths,
  // clipped or Transparent files; half for the soft class, none for classical and voice.
  const shapeDb = light || clipped || tr ? 0 : Math.round(clamp((s.punch - SHAPE_FROM) * SHAPE_PER, 0, SHAPE_MAX) * (SHAPE_CLS[cls] ?? 1) * 100) / 100;
  // glue detector (pro review PRO-02, 2026-12-03): 25 ms RMS and 400-500 ms release (before: 8 ms, 150-250 ms), so it
  // rides passages instead of snapping back after every kick. A slower detector (150 ms) pumped even less but no longer
  // shaved the kick before the limiter: the clipper took over and the pilot-tone IM test at -11 failed (-28.7 dB); 25 ms
  // is the slowest that keeps it (<= -34 dB) together with the limiter share below.
  const lufs = refL ? clamp(ref.lufs, -20, -7) : limitedBelow ? Math.round(an.lufs * 100) / 100 : s.lufs;
  const widthFactor = 0.7 + s.width * 0.6;        // 0.5 -> 1.0 (unchanged)
  // competitive targets (-12 ... -9.05 LUFS, PRO-02 second step 2026-12-04): slower glue, kick-blind side-chain, slower limiter
  // recovery – see GLUE_RELEASE_11 below
  const comp11 = lufs > -12 && lufs < -9.05;
  // mono low end: 'eager' genres (hip hop, trap, EDM) when the bass carries a lot of side signal; everything else only
  // when the low end is partly out of phase (low-band correlation < 0.3) or nearly as loud in the side as in the centre
  // (side within 4 dB) – spaced-pair and wide piano recordings (side typically 10+ dB down) keep their bass
  const sp = an.spectrum, lowCorr = sp.lowCorr ?? 1;
  const autoMono = an.channels > 1 && (s.monoMode === 'eager' ? sp.sideLowRatioDb > -12 || lowCorr < 0.3 : lowCorr < 0.3 || sp.sideLowRatioDb > -4);
  let width = an.channels > 1 ? widthFactor : 1;
  if (sp.corr < 0.2 && width > 1) width = 1;                              // do not widen a mix that is already phasey
  // gain-reduction budget for the loud path (clipper depth, leveller lift, transient gate) by genre class and target
  const bud = budgetFor(cls, lufs);
  // the transient shaper's lift must not go straight into the clipper (bench 2026-12-08: Punchy at -11 doubled the clipper depth,
  // 2.7 -> 4.8 dB, and the flat-topped samples, 213 -> 564 per million): its budget shrinks by shapeDb / 12 (Punchy x 0.5)
  const clipMax = (light || dynCls === 'classical' ? 0 : (s.clipMaxOv ?? bud.clipMax) * (s.clipScale ?? 1)) * (clipped ? 0.5 : 1) * (1 - shapeDb / 12);
  // E2E r4 D (2026-12-10): "Less punch" (ask.js s.soften, dB) keeps the loudness target and puts the true-peak ceiling that much lower: the
  // limiter rounds the peaks by as much more at the same loudness (crest down, never louder). 0 = unchanged; masterTakeS keeps the level.
  const softDb = clamp(+s.soften || 0, 0, SOFT_MAX);
  const d = { corrective, tone, hp, corr, target, dev, excess, profile: ref ? null : prof.key, profileN: ref ? null : prof.n, glue: Math.round(glue * 100) / 100, zeroPhase, ratio: s.ratio, attackMs, releaseMs: comp11 ? GLUE_RELEASE_11 : GLUE_RELEASE + (1 - s.punch) * 100, glueRmsMs: GLUE_RMS_MS, shapeDb,
    lufs, tp: softDb ? s.tp - softDb : s.tp, ...(softDb ? { softDb } : {}), monoBass: an.channels > 1 && (s.monoBass === true || (s.monoBass !== false && autoMono)), autoMono: autoMono && s.monoBass !== true, monoFreq: s.monoFreq || 120, width,
    limRelease: s.limRelease, maxLimGr: (dynCls ? Math.min(s.maxLimGr, DYN_LIM) : s.maxLimGr) * (s.limScale ?? 1), ...(dynCls && s.limSingle === undefined ? { limSingle: Math.min(s.maxLimGr, DYN_LIM) + 2 } : {}), multiband: !!s.multiband, plr, reference: !!ref, genre: s.genre, mastered, clipped, scHz: comp11 ? GLUE_SC_11 : 90, limSlow: comp11 ? LIM_SLOW_11 : null,
    clipMax, fastGr: light || clipped || refL || tr ? 0 : (s.fastGrOv ?? bud.fast), fastRange: s.fastRangeOv ?? (cls === 'drums' && lufs >= -9.05 ? FAST_RANGE_LOUD : FAST_RANGE), lowMax: light || refL || tr ? 0 : (s.lowMaxOv ?? bud.low), levMax: light || tr ? 0 : (s.levMaxOv ?? bud.levMax), levRatio: s.levRatio ?? 0.75, gateLoDb: bud.gateLoDb, gateHiDb: bud.gateHiDb, clipWMin: s.clipWMin ?? bud.wMin, rescueClip: light || clipped || refL || tr ? 0 : (s.rescueClipOv ?? bud.rescue), rescueWMin: s.rescueWMinOv ?? bud.rescueWMin, keepBass: s.keepBass !== false && !light && !tr, cls, dynCls: tr ? null : dynCls, atTarget, limitedBelow, transparent: tr, glueRange: dynCls ? GLUE_RANGE / 2 : GLUE_RANGE, askNote: s.askNote || '', deess: clamp(+s.deess || 0, 0, 6), ...(+s.even > 0 ? { even: clamp(+s.even, 0, EVEN_MAX) } : {}),
    refLoud: refL, refStrength: ref ? refK : null, refFit: refFit ? { reach: refFit.reach, gap0: refFit.gap0, gapN: refFit.gapN, gapF: refFit.gapF, gap1: refFit.gap1 } : null, refLufs: ref ? ref.lufs : null, refCaps: ref ? refCapsFor(refK * eqK) : null, eqCaps: ref && refK * eqK > 0 ? refCapsFor(refK * eqK) : PROFILE_CAPS };
  return applyStage(applyClean(d, s), stg, eqK);
}
// R9-20: the stage limits on top of the decisions (nothing changes for an empty object)
function applyStage(d, stg, eqK) {
  const on = {};
  if (eqK < 1) on.eq = eqK;
  if (stg.hp === false) on.hp = false;
  if (stg.glue === false || typeof stg.glue === 'number') { on.glue = stg.glue; if (typeof stg.glue === 'number') d.glueCap = Math.max(0, stg.glue); }
  if (stg.fast === false) { on.fast = false; d.fastGr = 0; }
  if (stg.lev === false) { on.lev = false; d.levMax = 0; }
  if (stg.low === false) { on.low = false; d.lowMax = 0; }
  if (stg.keep === false) { on.keep = false; d.keepBass = false; }
  if (stg.img === false) { on.img = false; d.noImg = true; }
  if (stg.clip === false) { on.clip = false; d.clipMax = 0; d.rescueClip = 0; }
  else if (typeof stg.clip === 'number') { const X = Math.max(0, stg.clip); on.clip = X; d.clipMax = Math.min(d.clipMax, X); d.rescueClip = Math.min(d.rescueClip || 0, Math.max(0, X - d.clipMax)); }
  if (typeof stg.lim === 'number' && stg.lim > 0) {
    const X = stg.lim; on.lim = X;
    d.maxLimGr = Math.min(d.maxLimGr, X); d.limSingle = Math.min(d.limSingle ?? Infinity, X); d.limHard = true;
    if (d.limCapFinal !== undefined) d.limCapFinal = Math.min(d.limCapFinal, X);
  }
  if (Object.keys(on).length) d.stage = on;
  return d;
}
// R9-10: limiter "Clean" (s.limiter = 'clean'). Competitive targets (-12 ... -9.05 LUFS): the slow limiter envelope is kept even
// when it stops the master at the cap (Standard re-searches with the default recovery and keeps the louder one). -9 LUFS and
// louder: the same slow envelope and the final limiter capped at CLEAN_LIM9 dB (the stages before it are still sized for the
// style's cap, so the clipper and the fast compressor do not grow); the master ends at its best clean level. -14 and quieter:
// nothing changes.
export const CLEAN_LIM9 = 6;
function applyClean(d, s) {
  if (s.limiter !== 'clean' || d.normalize) return d;
  if (d.lufs > -12 && d.lufs < -9.05) d.limClean = 'slow';
  else if (d.lufs >= -9.05) { d.limClean = 'loud'; d.limSlow = LIM_SLOW_11; d.limCapFinal = Math.min(d.maxLimGr, CLEAN_LIM9); }
  return d;
}
// R9-02: a reference track as data – its 1/3-octave curve (dB, 4 decimals), loudness and true peak. refFromCurve turns the
// data (from the audio or a recall string) into what decide() reads.
const r4 = v => Math.round(v * 1e4) / 1e4;
export function refCurveOf(ref) {
  if (ref && ref.b && !ref.spectrum) return { b: ref.b.slice(), l: ref.l, t: ref.t };
  return { b: ref.spectrum.bands.map(v => (Number.isFinite(v) ? r4(Math.max(-200, v)) : -200)), l: r4(ref.lufs), t: r4(ref.tpDb) };
}
export function refFromCurve(c) {
  if (!c || !Array.isArray(c.b) || c.b.length !== BANDS.length || !c.b.every(v => typeof v === 'number' && Number.isFinite(v)) || !Number.isFinite(c.l) || !Number.isFinite(c.t))
    throw new Error('This reference curve is not valid (it needs ' + BANDS.length + ' band levels, a loudness and a true peak).');
  return { spectrum: { bands: c.b.slice() }, lufs: c.l, tpDb: c.t, fromCurve: true };
}
// EQ caps the report states (dB): profile correction and reference matching
export const PROFILE_CAPS = { cut: 3.5, boost: 2.5 }, REF_CAPS = { cut: 5, boost: 4 };
// steps audit 2026-12-09 (wip): "How closely" above 60 % may also go further than the 60 % caps – a straight line from REF_CAPS at 60 %
// (and below: those amounts stay bit-identical) to REF_CAPS_MAX at 100 %. The guard (no band further from the reference than the normal
// master leaves it) is unchanged. rock<-techno at 100 %: tone gap 4.17 -> 3.30 dB, acoustic<-jazz 6.12 -> 4.83 dB (engine bands).
export const REF_CAPS_MAX = { cut: 10, boost: 8 };
export function refCapsFor(k) { const t = clamp((k - 0.6) / 0.4, 0, 1); return t > 0 ? { cut: REF_CAPS.cut + t * (REF_CAPS_MAX.cut - REF_CAPS.cut), boost: REF_CAPS.boost + t * (REF_CAPS_MAX.boost - REF_CAPS.boost) } : REF_CAPS; }

// Bass-to-mid tilt of an EQ (dB): mean response at 63/80/100 Hz minus the median response from 250 Hz to 2 kHz.
export function bassTilt(filters, fs) {
  const lo = eqResponse(filters, fs, [63, 80, 100]), mid = eqResponse(filters, fs, [250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000]).sort((a, b) => a - b);
  return (lo[0] + lo[1] + lo[2]) / 3 - 0.5 * (mid[4] + mid[5]);
}
// PRO-06 (2026-12-03): cuts at 6 kHz and above are limited to TOP_CUT dB unless 3-5 kHz has a real excess (>= 2 dB).
export const TOP_CUT = 1.5;
function capTopCut(filters, fs, cap) {
  // the deepest point of the summed response over 6.3-12.5 kHz (all top bands, not only 8-10 kHz: the 13 kHz shelf alone
  // took up to 1.9 dB); 9 kHz – the centre of the bank's 9 kHz bell – since 2026-12-04 (without it the sum still reached -1.54 dB there)
  const top = fl => Math.min(...eqResponse(fl, fs, [6300, 8000, 9000, 10000, 12500].filter(f => f < fs * 0.42)));
  if (!(top(filters) < cap)) return filters;
  const scaled = k => filters.map(q => (q.fc >= 4800 && q.gain < 0 ? { ...q, gain: Math.round(q.gain * k * 100) / 100 } : q));
  let lo = 0, hi = 1;
  for (let it = 0; it < 10; it++) { const k = 0.5 * (lo + hi); if (top(scaled(k)) < cap) hi = k; else lo = k; }
  return scaled(lo).filter(q => Math.abs(q.gain) >= 0.3);
}
function capBassTilt(filters, fs, cap) {
  if (!(bassTilt(filters, fs) < cap)) return filters;
  const scaled = k => filters.map(q => (q.fc <= 160 && q.gain < 0 ? { ...q, gain: Math.round(q.gain * k * 100) / 100 } : q));
  let lo = 0, hi = 1;
  for (let it = 0; it < 10; it++) { const k = 0.5 * (lo + hi); if (bassTilt(scaled(k), fs) < cap) hi = k; else lo = k; }
  return scaled(lo).filter(q => Math.abs(q.gain) >= 0.3);
}

// ---------- processing ----------
function progress(cb, stage, p) { if (globalThis.FAM_DEBUG) { const t = performance.now(); if (p === 1 || stage === 'loudness') console.log('T', stage, p.toFixed ? p.toFixed(2) : p, Math.round(t - (globalThis.FAM_T || t))); globalThis.FAM_T = t; } if (cb) cb(stage, p); }

export const MAX_PREGAIN_DB = 30;
// Fast compressor range (dB above its planned depth). Third review: depth + 3 dB everywhere. Owner 2026-12-01: the -9
// masters of round 2 (uncapped fast compressor) were approved by listening, so targets of -9 LUFS or louder (the Loud
// target, or the slider) on beat-driven genres (cls 'drums': hip hop, trap, EDM, pop, rock, metal, lo-fi) get a larger,
// still finite range; -14, -11, the genre
// defaults and the soft/classical/voice classes keep depth + 3 dB. Chosen on the dev set (see CLAUDE.md).
export const FAST_RANGE = 3, FAST_RANGE_LOUD = 8;
// Glue compressor range (dB above its planned depth), pro review PRO-03 (2026-12-03): same rule as the fast compressor.
export const GLUE_RANGE = 3;
// PRO-02: the low band is limited on its own also without a deficit when the final limiter would need more than this (dB)
export const LOW_NEED = 1.5;
// PRO-03: limiter cap (dB on the loud peaks) for very dynamic mixes with "Any genre"
export const DYN_LIM = 5;
// Level-only rule v2 (bench 2026-12-08): a file within 1 LU of the target counts as finished only below this PLR (or see decide())
export const AT_PLR = 12;
// Transient shaper (2026-12-08; the bench prototype bx.punchDb reworked, deterministic and block-safe). Shaper dB = (punch -
// SHAPE_FROM) x SHAPE_PER, at most SHAPE_MAX, times SHAPE_CLS of the class. Detector: the peak over the channels (linked), held as
// a causal 10 ms sliding maximum (a steady tone down to 40 Hz then reads as a constant level - the prototype's raw-peak detector
// modulated a steady 220 Hz sine by 0.9 dB), then a fast follower (0.5 ms attack / 10 ms release) over a slow one (40 / 120 ms).
// While the fast one stands above the slow one - the first tens of ms of a hit - the gain is (fast/slow)^3, at most shapeDb;
// sustained sound and decays get nothing. Tuned on 10 bench songs: transient index +1.1 dB at -11 against Balanced (prototype
// +0.85), audible on 10 of 10 (prototype 3 of 6). The gain is smoothed with a 2 ms one-pole. Only + - * / and m.js; every state
// (followers, gain, the sliding maximum's queue) is carried from block to block: bit-identical in the browser, Node and the
// block renderer.
export const SOFT_MAX = 3;   // "Less punch": at most 3 dB lower ceiling (1 dB per request)
export const SHAPE_FROM = 0.6, SHAPE_PER = 20, SHAPE_MAX = 8, SHAPE_CLS = { soft: 0.5, classical: 0, voice: 0 }, SHAPE_HOLD_MS = 10, SHAPE_SLOW_MS = 40;
export function shapeS(ctx, CH, fs, db) {
  const n = CH[0].n, BL = ctx.BL, gmax = mpow(10, db / 20), W = Math.max(1, Math.round(fs * SHAPE_HOLD_MS / 1000));
  const fa = mexp(-1 / (fs * 0.0005)), fr = mexp(-1 / (fs * 0.010)), sa = mexp(-1 / (fs * SHAPE_SLOW_MS / 1000)), sr = mexp(-1 / (fs * 0.120)), cg = mexp(-1 / (fs * 0.002));
  // monotonic queue of (position, value) for the sliding maximum over the last W samples, ring buffer of W + 1
  const R = W + 1, qi = new Float64Array(R), qv = new Float64Array(R); let qh = 0, qn = 0;
  let eF = 0, eS = 0, g = 1, mx = 1, sum = 0, pos = 0;
  for (let s0 = 0; s0 < n; s0 += BL) {
    const e0 = Math.min(n, s0 + BL), X = CH.map(Y => Y.read(s0, e0)), len = e0 - s0;
    for (let i = 0; i < len; i++, pos++) {
      let a = 0; for (const x of X) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > a) a = v; }
      while (qn && qv[(qh + qn - 1) % R] <= a) qn--;
      qi[(qh + qn) % R] = pos; qv[(qh + qn) % R] = a; qn++;
      while (qi[qh] <= pos - W) { qh = (qh + 1) % R; qn--; }
      const h = qv[qh];
      eF = h > eF ? fa * eF + (1 - fa) * h : fr * eF + (1 - fr) * h;
      eS = h > eS ? sa * eS + (1 - sa) * h : sr * eS + (1 - sr) * h;
      let want = 1;
      if (eF > eS && eS > 1e-5) { const r = eF / eS, r3 = r * r * r; want = r3 < gmax ? r3 : gmax; }
      g = cg * g + (1 - cg) * want; if (g > mx) mx = g; sum += g;
      if (g > 1.0001) for (const x of X) x[i] *= g;
    }
    for (let c = 0; c < CH.length; c++) CH[c].write(s0, X[c]);
  }
  return { db, maxDb: Math.round(20 * mlog10(mx) * 100) / 100, avgDb: Math.round(20 * mlog10(sum / Math.max(1, n)) * 1000) / 1000 };
}
// Glue detector (PRO-02): RMS window and base release (ms; + (1 - punch) x 100 ms). Before 2026-12-03: 8 ms and 150 ms.
export const GLUE_RMS_MS = 25, GLUE_RELEASE = 400;
// PRO-02 second step (2026-12-04) at competitive targets (-12 ... -9.05 LUFS): a synthetic kick + pad probe showed where the
// pad's level moves with the kick – the glue alone 2.1 dB, the final limiter the rest (to 5.2 dB). The glue now releases over
// 1.5 s (it rides the passage instead of recovering between kicks) and its detector is high-passed at 300 Hz (the kick's body
// up to ~150 Hz and the bass no longer drive it); the limiter's slow envelope (dual release) carries LIM_SLOW_11.slowShare of
// a sustained reduction with a 2 s release, so less of it recovers between hits. -14 and -9 keep their settings: on the
// dev set the same changes cost a capped trap song 0.2 LU at -14 and 2 hits at -9 (the owner-approved -9 masters stay).
// Tried and dropped: a 200 Hz low-band split with a larger range (probe 2.7 dB, but the 10 ms distortion proxy 3.8 dB worse
// at -11), a slow share of 0.6-0.8 (pilot-tone IM -29.7 dB at 0.8).
export const GLUE_RELEASE_11 = 1500, GLUE_SC_11 = 300, LIM_SLOW_11 = { slowShare: 0.5, slowMs: 2000 };
// Share of its cap the limiter is planned to take before the clipper and the fast compressor are sized (0.8 before
// 2026-12-03). PRO-02: 0.9 at targets between -12 and -9 LUFS – the limiter's own headroom is used before transients are
// clipped (the clipper under every kick was a main source of 2.5-7 kHz modulation at -11). -14 and -9 keep 0.8 (on the
// dev set 0.9 at -9 lost 2 of 9 hits).
export const LIM_SHARE = 0.8, LIM_SHARE_11 = 0.9;
// Fast compressor depth at targets between -12 and -9 LUFS (PRO-02): at most 2.5 dB. On the dev beat songs its 1 ms attack
// caused the worst pumping at -11 (trap 148406: 7 dB of fast compression, 2.5-7 kHz modulation 10.9 dB); capped, the
// clipper takes that share. Loud -9 keeps its larger range (owner listening decision 2026-12-01).
export const FAST_MAX_11 = 2.5;
// The clipper's products must stay this far under the signal in every octave from 2 kHz up (softClip hfGuardDb). Chosen
// before any run (third review): noise 15 dB under a band raises it by 0.14 dB; the review measured +5 to +9.5 dB.
export const HF_GUARD_DB = -15;

// Step 1 of the render, in place: clean-up high-pass + corrective EQ + tone (minimum-phase biquads). Exported for the
// quality gate (tests/quality/hp_peaks.mjs measures what this stage does to the true peak).
export function eqStage(ch, fs, dec, onProgress) {
  const A = asArr(ch); eqStageS(memCtx(), A, fs, dec, onProgress);
  A.forEach((X, c) => { if (X.a !== ch[c]) ch[c].set(X.a); });
  return ch;
}
// block version: CH entries are replaced by new arrays when the stage runs zero-phase (the old ones are freed)
export function eqStageS(ctx, CH, fs, dec, onProgress) {
  const nc = CH.length;
  if (dec.zeroPhase) {
    // forward + backward: the high-pass as designed (its magnitude squared: 4th order, -6 dB at fc), every gain filter at
    // half its gain (twice half the gain in dB = the planned gain at the centre)
    const half = q => biquad(q.type, fs, q.fc, (q.gain || 0) / 2, q.Q);
    const cascade = [...(dec.hp ? [designOf(dec.hp, fs)] : []), ...dec.corrective.map(half), ...dec.tone.map(half)];
    if (cascade.length) for (let c = 0; c < nc; c++) { const Y = filtfiltS(ctx, CH[c], cascade); CH[c].free(); CH[c] = Y; progress(onProgress, 'eq', (c + 1) / nc); }
    return CH;
  }
  const cascade = [...(dec.hp ? [designOf(dec.hp, fs)] : []), ...dec.corrective.map(q => designOf(q, fs)), ...dec.tone.map(q => designOf(q, fs))];
  for (let c = 0; c < nc; c++) { applyCascadeS(ctx, CH[c], cascade); progress(onProgress, 'eq', (c + 1) / nc); }
  return CH;
}
// PRO-05 thresholds: high-pass when the energy below its frequency is above HP_SUB_DB (dB re the whole mix) or the DC
// offset above HP_DC_DB (dBFS); zero-phase EQ below ZP_PLR dB peak-to-loudness ratio.
// PRO-15: stereo image drift (dB of side/mid energy ratio) that is corrected, and where the correction aims
export const SM_DRIFT = 1.2, SM_AIM = 0.6;
// side/mid energy ratio of a stereo signal, dB (full band, as the pro gate measures it)
export function sideMidDb(ch) { return sideMidDbS(memCtx(), asArr(ch)); }
export function sideMidDbS(ctx, CH) {
  const [XL, XR] = CH; let sm = 0, ss = 0;
  for (let s = 0; s < XL.n; s += ctx.BL) { const e = Math.min(XL.n, s + ctx.BL), L = XL.read(s, e), R = XR.read(s, e); for (let i = 0; i < e - s; i++) { const m = L[i] + R[i], d = L[i] - R[i]; sm += m * m; ss += d * d; } }
  return 10 * mlog10((ss + 1e-20) / (sm + 1e-20));
}
export const HP_SUB_DB = -40, HP_DC_DB = -60, ZP_PLR = 12;

// The render over plain Float32Arrays (a song in memory): one block, the result as Float32Arrays.
export function render(input, fs, dec, onProgress) { const r = renderS(memCtx(), asArr(input), fs, dec, onProgress); return { ...r, channels: r.channels.map(wholeOf) }; }
// The render over renderer arrays (arr.js): ctx = memCtx() for a song in memory, diskCtx(io) for a long file (PRO-12).
// Every full-length pass goes block by block (each()); the planning model, the hop energies and the 10 ms peak lists are
// small and stay in memory. Returns the master as renderer arrays (the caller frees them).
export function renderS(ctx, IN, fs, dec, onProgress) {
  const nc = IN.length, n = IN[0].n, BL = ctx.BL;
  const each = fn => { for (let s = 0; s < n; s += BL) fn(s, Math.min(n, s + BL)); };
  const ch = IN.map(X => { const Y = ctx.alloc(n); each((s, e) => { const b = Y.buf(s, e); b.set(X.read(s, e)); Y.write(s, b); }); return Y; });
  // 1) clean-up high-pass + corrective EQ + tone
  eqStageS(ctx, ch, fs, dec, onProgress);
  // 1a) "Even out the parts" (only when asked for: dec.even, 2026-12-20): a slow ride between the song's sections, before any compression
  const even = dec.even > 0.05 ? evenS(ctx, ch, fs, dec.even) : null;
  // 1b) de-esser (only when asked for: dec.deess = range in dB; idle samples stay bit-identical)
  const deess = dec.deess > 0.05 ? deEssS(ctx, ch, fs, dec.deess) : null;
  // tonal balance after the EQ = what the dynamics must not change (used to keep the bass, step 4d)
  const specPre = dec.keepBass ? analyseSpectrumS(ctx, ch, fs, 300).bands : null;
  // 2) compression (glue with a side-chain high-pass, or 3-band with zero-phase complementary split); none for dense mixes
  let comp = { avgGr: 0, maxGr: 0, skipped: true };
  if (dec.multiband) comp = multibandS(ctx, ch, fs, dec);
  else if (dec.glue > 0.05) {
    const { threshold } = autoThresholdS(ctx, ch, fs, dec.glue, dec.ratio);
    const scOffsetDb = scOffsetS(ctx, ch, fs, dec.scHz);
    // range-limited to its planned depth + GLUE_RANGE dB (pro review PRO-03: without a limit the threshold alone let it take
    // up to 9 dB off a dynamic classical piece whose nominal depth was 1.5 dB)
    const range = Math.min(dec.glue + (dec.glueRange ?? GLUE_RANGE), dec.glueCap ?? Infinity);
    comp = { ...compressS(ctx, ch, fs, { threshold, ratio: dec.ratio, knee: 6, attackMs: dec.attackMs, releaseMs: dec.releaseMs, rmsMs: dec.glueRmsMs ?? 8, scHz: dec.scHz, scOffsetDb, maxGr: range }), threshold, range };
  }
  // 2b) transient shaper (Punchy, "More punch"; 2026-12-08): see shapeS
  const shape = dec.shapeDb > 0.05 ? shapeS(ctx, ch, fs, dec.shapeDb) : null;
  // ---- planning model of the final limiter (2026-11-30) ----
  // One pass gives the exact 100 ms hop energies (as hopEnergies), the P99.9 of 10 ms sample peaks and a decimated copy
  // (per D = 64 samples: peak over the channels incl. the half-sample point, and K-weighted energy). modelNeed() runs the real limiter on the
  // decimated copy to find the pre-gain that reaches the target and returns the gain reduction (P99.9 of 10 ms blocks)
  // the final limiter would need there – the number every stage before it is sized against. It replaces a fixed
  // guess of the limiter's own loudness cost (1 dB), which was 2-3 dB too small on dense mixes.
  const tpTarget = mpow(10, dec.tp / 20);
  let ceiling = mpow(10, (dec.tp - 0.2) / 20);
  const gMax = mpow(10, MAX_PREGAIN_DB / 20);
  const limCap = dec.maxLimGr, clipMax = dec.clipMax || 0;
  const share = dec.limShare ?? (dec.lufs > -12 && dec.lufs < -9.05 ? LIM_SHARE_11 : LIM_SHARE);   // the stages before the limiter plan to leave it this share of its cap
  const D = 64, mD = Math.ceil(n / D), modelBuf = new Float32Array(mD), h10 = Math.max(1, Math.round(fs * 0.01));
  const [kA, kB] = kWeighting(fs);
  const measure = () => {
    const pk = new Float32Array(mD), e = new Float32Array(mD), hop = Math.round(fs * 0.1), nh = Math.ceil(n / hop), sums = new Float64Array(nh);
    const p10 = new Float32Array(Math.ceil(n / h10));
    for (const X of ch) {
      let z1a = 0, z2a = 0, z1b = 0, z2b = 0, j = 0, cj = 0, k = 0, ck = 0, ej = 0, pj = 0, pkk = 0, xm1 = 0, h = 0, acc = 0;
      for (let s0 = 0; s0 < n; s0 += BL) {
        // two samples after the block for the half-sample point
        const e0 = Math.min(n, s0 + BL), x = X.read(s0, Math.min(n, e0 + 2));
        let i = s0;
        while (i < e0) {
          const end = Math.min(n, (h + 1) * hop), stop = Math.min(e0, end);
          for (; i < stop; i++) {
            const v = x[i - s0];
            const y1 = kA[0] * v + z1a; z1a = kA[1] * v - kA[3] * y1 + z2a; z2a = kA[2] * v - kA[4] * y1;
            const y2 = kB[0] * y1 + z1b; z1b = kB[1] * y1 - kB[3] * y2 + z2b; z2b = kB[2] * y1 - kB[4] * y2;
            const q = y2 * y2, av = v < 0 ? -v : v; acc += q;
            // the planning peak includes the half-sample point (4-tap cubic), where most inter-sample overs sit: the final
            // limiter works on true peaks, so a sample-peak plan was optimistic on dense, bright material
            const x1 = i + 1 < n ? x[i + 1 - s0] : 0, x2 = i + 2 < n ? x[i + 2 - s0] : 0, mid = 0.5625 * (v + x1) - 0.0625 * (xm1 + x2), am = mid < 0 ? -mid : mid;
            xm1 = v;
            ej += q; if (av > pj) pj = av; if (am > pj) pj = am; if (av > pkk) pkk = av;
            if (++cj === D) { e[j] += ej; if (pj > pk[j]) pk[j] = pj; j++; cj = 0; ej = 0; pj = 0; }
            if (++ck === h10) { if (pkk > p10[k]) p10[k] = pkk; k++; ck = 0; pkk = 0; }
          }
          if (i === end) { sums[h] += acc; acc = 0; h++; }
        }
      }
      if (cj) { e[j] += ej; if (pj > pk[j]) pk[j] = pj; }
      if (ck && pkk > p10[k]) p10[k] = pkk;
    }
    // decimated energies are means over their D samples (the loudness of the decimated copy is that of the signal)
    if (nc === 1) for (let h = 0; h < nh; h++) sums[h] *= 2;
    { const k = (nc === 1 ? 2 : 1) / D; for (let j = 0; j < mD; j++) e[j] *= k; }
    const pks = Array.from(p10).filter(v => v > 1e-5).sort((x, y) => x - y);
    const hops = { sums, hop, n };
    return { hops, L: integratedFromHops(hops, fs), p999: pks.length ? pks[Math.floor(pks.length * 0.999)] : 1, pk, e };
  };
  const modelAt = (st, g) => {
    const sD = limiterGain(st.pk, g, ceiling, fs / D, { releaseMs: dec.limRelease * 0.75, stats: false, ...(dec.limSlow || {}) }, modelBuf).gain;
    return integratedFromHops(hopEnergiesGained(st.e, sD, g, fs / D, mD), fs / D);
  };
  // returns the gain reduction the limiter needs for the target (dB) and the pre-gain (dB) the model found
  const modelNeed = st => {
    let gDb = Math.min(MAX_PREGAIN_DB, dec.lufs - st.L), lo = -Infinity, hi = Infinity, prev = null, gEval = gDb;
    for (let it = 0; it < 7; it++) {
      const L = modelAt(st, mpow(10, gDb / 20)), err = dec.lufs - L; gEval = gDb;
      if (Math.abs(err) < 0.08) break;
      if (err > 0) { lo = gDb; if (gDb >= MAX_PREGAIN_DB - 1e-6) break; } else hi = gDb;
      const step = prev && Math.abs(L - prev.L) > 1e-3 ? err * (gDb - prev.g) / (L - prev.L) : err;
      prev = { g: gDb, L };
      let gn = Math.min(MAX_PREGAIN_DB, gDb + clamp(step, -12, 12));
      if (gn <= lo || gn >= hi) gn = Number.isFinite(lo) && Number.isFinite(hi) ? 0.5 * (lo + hi) : gn;
      gDb = gn;
    }
    // (third review D9) the gain and the limiter state returned are the ones last evaluated
    gDb = gEval;
    const gr = modelGr();
    // deficit: what the target needs beyond the loudness the limiter reaches at its planned share of the cap (LU). A
    // stage before the limiter that takes d dB off the loud peaks lets the gain rise by about d dB at the same limiting,
    // so each stage is sized against this number (two model runs find the gain where the limiting equals the share)
    let deficit = 0;
    if (gr > share * limCap) {
      let gs = gDb - (gr - share * limCap);
      modelAt(st, mpow(10, gs / 20));
      gs += share * limCap - modelGr();
      deficit = Math.max(0, dec.lufs - modelAt(st, mpow(10, gs / 20)));
    }
    return { gr, gDb, deficit };
  };
  // P99.9 of the model limiter's gain reduction over 10 ms blocks (dB), for the gain of the last modelAt call
  const modelGr = () => {
    const k10 = Math.max(1, Math.round(h10 / D)), mins = [];
    for (let j = 0; j < mD; j += k10) { let m = 1; for (let k = j; k < Math.min(mD, j + k10); k++) if (modelBuf[k] < m) m = modelBuf[k]; mins.push(m); }
    mins.sort((x, y) => x - y);
    return -20 * mlog10(mins[Math.floor(mins.length * 0.001)] || 1);
  };
  progress(onProgress, 'dynamics', 1);
  // 3) stereo: width and mono low end (side minus its zero-phase low-pass = exact complement)
  const smGate = nc === 2 && !dec.transparent && !dec.noImg && !dec.atTarget && !dec.limitedBelow && !dec.mastered;
  const smPre = smGate ? sideMidDbS(ctx, ch) : 0;
  if (nc === 2 && (dec.monoBass || Math.abs(dec.width - 1) > 0.01)) {
    const [XL, XR] = ch, XS = ctx.alloc(n);
    each((a, b) => { const L = XL.read(a, b), R = XR.read(a, b), S = XS.buf(a, b); for (let i = 0; i < b - a; i++) S[i] = 0.5 * (L[i] - R[i]); XS.write(a, S); });
    let XLS = null;
    if (dec.monoBass) XLS = lowpassZPS(ctx, XS, fs, dec.monoFreq);
    each((a, b) => {
      const L = XL.read(a, b), R = XR.read(a, b), S = XS.read(a, b), lowS = XLS ? XLS.read(a, b) : null;
      for (let i = 0; i < b - a; i++) {
        const m = 0.5 * (L[i] + R[i]);
        const s = (lowS ? S[i] - lowS[i] : S[i]) * dec.width;
        L[i] = m + s; R[i] = m - s;
      }
      XL.write(a, L); XR.write(a, R);
    });
    XS.free(); if (XLS) XLS.free();
  }
  progress(onProgress, 'stereo', 1);
  // the image the master must keep (pro review PRO-15): the input's side/mid energy ratio plus what the stereo stage meant
  // to change (width, mono low end). The EQ is not counted as intended: a bass cut on a mix whose bass sits in the centre
  // widens it too, and the gate measures input against output.
  const smRef = smGate ? sideMidDbS(ctx, IN) + sideMidDbS(ctx, ch) - smPre : null;
  // 4) loud path (2026-11-29, second review; planned since 2026-11-30): a staged gain-reduction budget instead of one
  //    limiter. fast compressor above 120 Hz -> leveller (slow, raises quiet passages only as far as needed) -> low band
  //    -> transient clipper (8x oversampled, gated) -> bass/top kept -> true-peak limiter with hold + dual release, capped.
  let st = measure(), hopsIn = st.hops, L0 = st.L, p999 = st.p999;
  if (!(L0 > -90)) throw new Error('The processed signal is silent.');
  // `need`: the gain reduction the final limiter would need for the target (planning model above); `deficit`: the
  // loudness still missing when the limiter works at `share` of its cap – what the stages before it have to make up
  const loud = !dec.normalize;
  let plan = loud ? modelNeed(st) : { gr: 0, gDb: dec.lufs - L0, deficit: 0 }, need = plan.gr, deficit = plan.deficit;
  const remeasure = () => { st = measure(); hopsIn = st.hops; L0 = st.L; p999 = st.p999; if (loud) { plan = modelNeed(st); need = plan.gr; deficit = plan.deficit; } else plan = { gr: 0, gDb: dec.lufs - L0, deficit: 0 }; if (globalThis.FAM_DEBUG) console.log('PLAN need', need.toFixed(2), 'deficit', deficit.toFixed(2), 'gDb', plan.gDb.toFixed(2), 'L0', L0.toFixed(2)); };
  let bassComp = 0;
  // 4-) loud targets: a fast peak compressor (1 ms attack, 50 ms release, 4:1) takes the crest off the drums before the
  //     clipper and the limiter – only as much as the target needs beyond what the limiter (its share) and 70 % of the
  //     clipper budget can take
  // split each channel into its zero-phase low band (returned) and the rest (left in ch); addLow puts it back (times a gain)
  const splitLow = fc => ch.map(X => { const LO = lowpassZPS(ctx, X, fs, fc); each((a, b) => { const x = X.read(a, b), lo = LO.read(a, b); for (let i = 0; i < b - a; i++) x[i] -= lo[i]; X.write(a, x); }); return LO; });
  const addLow = (lows, G) => {
    for (let c = 0; c < nc; c++) { const X = ch[c], LO = lows[c]; each((a, b) => { const x = X.read(a, b), lo = LO.read(a, b), gg = G ? G.read(a, b) : null; if (gg) for (let i = 0; i < b - a; i++) x[i] += lo[i] * gg[i]; else for (let i = 0; i < b - a; i++) x[i] += lo[i]; X.write(a, x); }); }
    for (const LO of lows) LO.free();
  };
  // per hop of h samples from 0: max |value| over the arrays (the 10 ms peak lists of the planner and the limiter caps)
  const hopMax = (AS, h, keep) => { const out = []; hopScan(ctx, AS, h, (vs, o, len) => { let m = 0; for (const v of vs) for (let j = o; j < o + len; j++) { const a = v[j] < 0 ? -v[j] : v[j]; if (a > m) m = a; } if (m > keep) out.push(m); }); return out; };
  let fastGr = 0;
  const fastPass = depth => {
    // above 120 Hz only (zero-phase complementary split): a fast compressor on the full band would duck the kick and
    // the 808 under every drum click and take several dB off the bass
    // in place to save memory: ch becomes the high band, compressed, then the low band is added back
    const lows = splitLow(120);
    const { threshold } = autoThresholdS(ctx, ch, fs, depth, 4);
    // range-limited to depth + dec.fastRange dB (third review D1: the threshold alone let it take 9-17 dB off single hits)
    const range = dec.fastRange ?? FAST_RANGE;
    const fc = compressS(ctx, ch, fs, { threshold: threshold + depth * 0.75, ratio: 4, knee: 4, attackMs: 1, releaseMs: 50, rmsMs: 1, maxGr: depth + range });
    addLow(lows, null);
    fastGr += depth;
    comp = { ...comp, fast: { ...fc, depth: fastGr, range: depth + range } };
    remeasure();
  };
  // (outside beat-driven genres not for less than 1 dB: its 1 ms attack modulates every hit even when its threshold is
  // high, which costs more than it gains on jazz or folk; in hip hop, trap and EDM it also keeps the 808 level, so
  // there it starts at 0.2 dB as before)
  { const fMax = dec.lufs > -12 && dec.lufs < -9.05 ? Math.min(dec.fastGr, FAST_MAX_11) : dec.fastGr;
    const d = dec.fastGr > 0.2 && !dec.normalize ? Math.min(fMax, deficit - 0.7 * clipMax) : 0; if (d >= (dec.cls === 'drums' ? 0.2 : 1)) fastPass(d); }
  // 4c-) keep the bass and the top, planned: limiting on bass-heavy material ducks the bass more than the mids (the kick
  //      and the 808 trigger it), and the fast compressor, the clipper and the limiter all take some air off the top.
  //      What the stages so far took (spectrum now vs. after the EQ) plus what the final limiter will take (planning
  //      model: band energies weighted with its gain) is given back with a low shelf (<= 6 dB) and a high shelf
  //      (<= 2 dB) BEFORE the leveller, the low band and the clipper are sized (they then plan with the bass the master
  //      will have; since the evening of 2026-11-30 the limiter part is predicted at the gain where it will really end –
  //      its cap when a deficit is left). Earlier versions measured the bass after a full search and searched again.
  let topComp = 0, prLow = 0;
  // only on the loud path (targets above -13 LUFS with the limiter near its cap or stages before it at work); otherwise
  // the check after the search (4d) is enough and cheaper, and -14 masters keep their tonal balance as before
  let planned = false;
  if (specPre && loud && dec.lufs > -13 && (deficit > 0 || fastGr > 0)) {
    planned = true;
    // when a deficit is left the limiter will end at its cap, not at the planned share: predict with the model there
    if (deficit > 0) { let gc = plan.gDb - (need - limCap); modelAt(st, mpow(10, gc / 20)); gc += limCap - modelGr(); modelAt(st, mpow(10, gc / 20)); }
    // what the stages so far changed: only the fast compressor moves the balance here (the glue compressor's side-chain
    // ignores the bass, the stereo stage leaves the mid signal alone), so the spectrum is measured only after it ran
    const now = fastGr > 0 ? analyseSpectrumS(ctx, ch, fs, 300).bands : null, pr = predictBandLossS(ctx, ch, fs, D, modelBuf);
    prLow = pr.low;
    const lossLo = (now ? bassLoss(specPre, now) : 0) + pr.low, lossHi = fs > 12000 ? (now ? bassLoss(specPre, now, 4500, 10500) : 0) + pr.high : 0;
    if (globalThis.FAM_DEBUG) console.log('BAND predicted low', lossLo.toFixed(2), 'high', lossHi.toFixed(2));
    const sh = [];
    if (lossLo < -0.4) { bassComp = Math.min(6, -lossLo * 1.3); sh.push(biquad('lowshelf', fs, 130, bassComp, 0.7)); }
    // two-sided since the third review (D5): where the mids set the peaks the limiter ducks them and the bass rises
    else if (lossLo > 1) { const up = Math.min(lossLo, (now ? bassRise(specPre, now) : 0) + pr.low); if (up > 1) { bassComp = -Math.min(6, up); sh.push(biquad('lowshelf', fs, 130, bassComp, 0.7)); } }
    if (lossHi < -0.75) { topComp = Math.min(2, -lossHi); sh.push(biquad('highshelf', fs, Math.min(5000, fs * 0.3), topComp, 0.7)); }
    // a shelf of a few dB moves the loudness and the peaks only a little: the next stage measures again anyway
    if (sh.length) { for (const X of ch) applyCascadeS(ctx, X, sh); if (Math.abs(bassComp) > 2 || topComp > 1.5) remeasure(); }
  }
  // 4a) leveller first (it adds loudness without raising the loud peaks): at most the deficit
  let lev = { maxGr: 0, gainDb: 0 };
  const levNeed = Math.min(dec.levMax || 0, deficit);
  if (levNeed > 0.2 && !dec.normalize) {
    lev = levellerS(ctx, ch, fs, hopsIn, levNeed, dec.levMax, dec.levRatio);
    if (lev.maxGr > 0) remeasure();
  }
  progress(onProgress, 'level', 1);
  // 4b) low band (< 120 Hz) limited on its own when the bass sets the loud peaks: kick and 808 then no longer make the
  //      final limiter duck the whole mix (the vocal and the hats stay steady). Clean: hold 20 ms, release 150 ms.
  let low = { maxGr: 0 };
  // quick pre-check on the mid signal's low band (one filter run instead of one per channel): when even that is more
  // than 6 dB under the loud peaks the per-channel low band cannot pass the 4.5 dB gate below
  const p999lo = () => {
    const M = ctx.alloc(n); each((a, b) => { const m = M.buf(a, b); m.fill(0); for (const X of ch) { const x = X.read(a, b); for (let i = 0; i < b - a; i++) m[i] += x[i] / nc; } M.write(a, m); });
    const LO = lowpassZPS(ctx, M, fs, 120); M.free();
    const pk = hopMax([LO], h10, 1e-5); LO.free();
    pk.sort((x, y) => x - y); return pk.length ? pk[Math.floor(pk.length * 0.999)] : 0;
  };
  // pro review PRO-02 (2026-12-03): also when the limiter alone would reach the target but needs more than LOW_NEED dB –
  // then it would duck the whole mix under every kick; the low band takes 60 % of that need instead (with the -1 dBTP
  // ceiling of PRO-01 there is often no deficit left at -11, and the pilot-tone IM test fell from -34.5 to -33.2 dB)
  const lowByNeed = deficit <= 0.3 && need > LOW_NEED;
  if (dec.lowMax > 0.3 && !dec.normalize && (deficit > 0.3 || lowByNeed) && (nc === 1 || p999lo() > p999 * mpow(10, -6 / 20))) {
    const lows = splitLow(120);
    const ENV = ctx.alloc(n);
    each((a, b) => { const env = ENV.buf(a, b); env.fill(0); for (const LO of lows) { const lo = LO.read(a, b); for (let i = 0; i < b - a; i++) { const v = lo[i] < 0 ? -lo[i] : lo[i]; if (v > env[i]) env[i] = v; } } ENV.write(a, env); });
    const pk = hopMax([ENV], h10, 1e-5);
    pk.sort((x, y) => x - y);
    const pLow = pk.length ? pk[Math.floor(pk.length * 0.999)] : 0;
    if (globalThis.FAM_DEBUG) console.log("LOW pLow/p999 dB", (20 * mlog10(pLow / p999)).toFixed(2), "need", need.toFixed(2));
    // only when the low band alone reaches within 4.5 dB of the full-band loud peaks
    if (pLow > p999 * mpow(10, -4.5 / 20)) {
      const d = lowByNeed ? Math.min(dec.lowMax, 0.6 * need) : Math.min(dec.lowMax, deficit + 0.4 * limCap);   // bass-led peaks: the low band takes the larger share
      const lg = limiterGainS(ctx, ENV, 1, pLow * mpow(10, -d / 20), fs, { lookaheadMs: 15, holdMs: 20, releaseMs: 150, slowShare: 0.3 });
      ENV.free();
      addLow(lows, lg.gain); lg.gain.free();
      low = { maxGr: lg.maxGr, depth: d };
      if (globalThis.FAM_DEBUG) console.log('LOWBAND', d.toFixed(2));
      remeasure();
    } else { ENV.free(); addLow(lows, null); }
  }
  // 4b') clipper: the deficit that is left, at most clipMax; transients in full,
  //     sustained peaks by the class's share (clipWMin)
  let clip = { clipped: 0, maxRed: 0, depth: 0 }, clipStop = false;
  // the gate leaves sustained peaks partly unclipped, so each pass aims 0.5 dB beyond the deficit; the deficit is
  // measured again after every pass (also after the bass/top shelves below, which can add a third pass)
  const clipPass = (extra = 0, wMin = dec.clipWMin || 0) => {
    const depth = Math.min(clipMax + extra - clip.depth, deficit + 0.5);
    if (clipStop || dec.normalize || !(deficit > 0.3 && depth > 0.3)) return false;
    const r = softClipS(ctx, ch, fs, p999 * mpow(10, -depth / 20), 2, { P: 8, gateLoDb: dec.gateLoDb, gateHiDb: dec.gateHiDb, wMin, hfGuardDb: HF_GUARD_DB });
    clip = { clipped: clip.clipped + r.clipped, maxRed: Math.max(clip.maxRed, r.maxRed), depth: clip.depth + depth * r.hfScale, hfScale: Math.min(clip.hfScale ?? 1, r.hfScale) };
    // the guard held this pass back: the top octaves cannot take more clipping, so no further pass (also no rescue)
    if (r.hfScale < 0.999) clipStop = true;
    remeasure();
    if (globalThis.FAM_DEBUG) console.log('CLIPPASS depth', depth.toFixed(2), 'deficit after', deficit.toFixed(2), Math.round(performance.now() - (globalThis.FAM_T || 0)));
    return true;
  };
  if (clipPass()) clipPass();
  // the low band and the clipper take some bass too (kick transients): checked once more before the search, so the
  // check after it rarely has to add a shelf and search again
  if (planned && (clip.depth > 0 || low.maxGr > 0)) {
    const spNow = analyseSpectrumS(ctx, ch, fs, 300).bands, left0 = bassLoss(specPre, spNow) + prLow;
    const left = left0 > 0 ? Math.min(left0, bassRise(specPre, spNow) + prLow) : left0;
    if (globalThis.FAM_DEBUG) console.log('BASS after clip', left.toFixed(2));
    const add = left < 0 ? Math.min(6 - bassComp, -left * 1.3) : Math.max(-6 - bassComp, -left);
    if ((left < -0.5 && add > 0.3) || (left > 1 && add < -0.3)) { bassComp += add; for (const X of ch) applyCascadeS(ctx, X, [biquad('lowshelf', fs, 130, add, 0.7)]); remeasure(); }
  }
  progress(onProgress, 'clip', 1);
  // 4c) loudness: pre-gain + look-ahead true-peak limiter, iterated until the integrated loudness hits the target
  const out = ch.map(() => ctx.alloc(n)), scratch = ctx.alloc(n);
  let P0 = null, gCap, g, lim, Lout, capped = false, hops, iters = 0, limP999 = 0, limSlow = dec.limSlow, slowKept = null;
  const prepare = () => {
    // samples that can never reach the limiter (more than limCap + 10 dB below the loud peaks) skip interpolation
    const spk = hopMax(ch, Math.max(1, Math.round(fs * 0.01)), 1e-5);
    spk.sort((x, y) => x - y);
    const floor = spk.length ? spk[Math.floor(spk.length * 0.99)] * mpow(10, -(limCap + 10) / 20) : 0;
    if (P0) P0.free();
    P0 = peakEnvelopeS(ctx, ch, 16, 7, floor);
    // caps: the loud peaks (99.9th percentile of 10 ms maxima) get at most limCap dB of limiting, any single peak at most
    // limCap + 3 dB, and the pre-gain never exceeds +30 dB
    const pk = hopMax([P0], Math.max(1, Math.round(fs * 0.01)), 1e-5);
    pk.sort((x, y) => x - y);
    const pTop = pk.length ? pk[Math.floor(pk.length * 0.999)] : 1, pMax = pk.length ? pk[pk.length - 1] : 1;
    const capF = dec.limCapFinal ?? limCap;
    gCap = Math.min(gMax, ceiling * mpow(10, capF / 20) / pTop, ceiling * mpow(10, (dec.limSingle ?? capF + 4) / 20) / pMax);
    if (globalThis.FAM_DEBUG) console.log('CAPS dB p999', (20 * mlog10(ceiling * mpow(10, limCap / 20) / pTop)).toFixed(2), 'single', (20 * mlog10(ceiling * mpow(10, (dec.limSingle ?? limCap + 4) / 20) / pMax)).toFixed(2), 'pTop-pMax dB', (20 * mlog10(pMax / pTop)).toFixed(2));
    return pTop;
  };
  let pTop = prepare();
  if (globalThis.FAM_DEBUG) console.log('DBG L0', L0.toFixed(2), 'p999', (20 * mlog10(p999)).toFixed(2), 'need', need.toFixed(2), 'lev', JSON.stringify(lev), 'depth', clip.depth.toFixed(2), 'pTop', (20 * mlog10(pTop)).toFixed(2), 'gCapDb', (20 * mlog10(gCap)).toFixed(2), 'planG', plan.gDb.toFixed(2));
  // the gain search measures loudness from the K-weighted energy of the limiter input (kEnergy, kept in out[0] until
  // the output is written) – no output write and no K-filter pass per step; the chosen gain is then rendered and
  // measured exactly, and corrected with exact steps only if that differs by more than the tolerance
  let exact = false, slope = 1;
  const apply = () => {
    lim = limiterGainS(ctx, P0, g, ceiling, fs, { releaseMs: dec.limRelease * 0.75, stats: exact, ...(limSlow || {}) }, scratch);
    if (exact) {
      for (let c = 0; c < nc; c++) { const X = ch[c], Y = out[c]; each((a, b) => { const x = X.read(a, b), y = Y.buf(a, b), s = scratch.read(a, b); for (let i = 0; i < b - a; i++) y[i] = x[i] * g * s[i]; Y.write(a, y); }); }
      hops = hopEnergiesS(ctx, out, fs);
      Lout = integratedFromHops(hops, fs);
    } else Lout = integratedFromHops(hopEnergiesGainedS(ctx, out[0], scratch, g, fs, n), fs);
  };
  // secant iteration inside a bracket [lo, hi] of gains (falls back to bisection when the secant step leaves it)
  const search = (g0, maxIt) => {
    g = Math.min(gCap, g0); capped = false;
    let lo = null, hi = null, prev = null, gA = g;
    for (let it = 0; it < maxIt; it++) {
      apply(); iters++; gA = g;
      if (globalThis.FAM_DEBUG) console.log('IT', exact ? 'exact' : 'fast', 'g', (20 * mlog10(g)).toFixed(2), 'gCap', (20 * mlog10(gCap)).toFixed(2), 'Lout', Lout.toFixed(3));
      progress(onProgress, 'loudness', Math.min(0.95, iters / 8));
      const err = dec.lufs - Lout;
      if (Math.abs(err) < 0.04) break;
      if (err > 0) { lo = g; if (g >= gCap * 0.9999) { capped = true; break; } } else hi = g;
      let step = err;
      if (prev && Math.abs(Lout - prev.L) > 1e-3) { slope = (20 * mlog10(g / prev.g)) / (Lout - prev.L); step = err * slope; }
      else step = err * slope;
      prev = { g, L: Lout };
      let gn = Math.min(gCap, g * mpow(10, clamp(step, -12, 12) / 20));
      if (lo !== null && hi !== null && (gn <= lo || gn >= hi)) gn = Math.sqrt(lo * hi);
      g = gn;
    }
    // (third review D9) when the loop runs out, the next gain was computed but never rendered: report the rendered one
    g = gA;
  };
  const solveGain = (g0, maxIt) => {
    kEnergyS(ctx, ch, fs, out[0]); exact = false; slope = 1;
    search(g0, maxIt);
    exact = true; apply(); iters++;
    const err = dec.lufs - Lout;
    if (globalThis.FAM_DEBUG) console.log('IT exact g', (20 * mlog10(g)).toFixed(2), 'Lout', Lout.toFixed(3));
    if (Math.abs(err) >= 0.04 && !(capped && err > 0)) search(g * mpow(10, clamp(err * slope, -3, 3) / 20), 4);
  };
  solveGain(mpow(10, plan.gDb / 20), 16);
  // 4d) keep the bass, checked: the low/mid balance of the master against the one after the EQ. What the planned shelf
  //     (4c-) did not cover by more than 1 dB is added (total <= 6 dB). The spectrum of the master is kept for the
  //     result analysis when nothing changes after this point.
  // 4e) second chance: the planning model reads sample peaks on a decimated copy, so on dense material the real
  //     (true-peak) limiter reaches its cap a little earlier than planned. When it stops more than 0.45 LU short of the
  //     target and the clipper has budget left, clip once more by the shortfall (+0.5 dB).
  //     Both changes are made first and the gain is then searched ONCE more (not once per change).
  let specOut = null, redo = false;
  const short = dec.lufs - Lout, wasCapped = capped;
  if (specPre) {
    specOut = analyseSpectrumS(ctx, out, fs);
    const loss0 = bassLoss(specPre, specOut.bands), loss = loss0 > 0 ? Math.min(loss0, bassRise(specPre, specOut.bands)) : loss0;
    if (globalThis.FAM_DEBUG) console.log('BASS@lim', loss.toFixed(2), 'HF@lim', bassLoss(specPre, specOut.bands, 4500, 10500).toFixed(2));
    // what the planned shelf did not cover (by more than 1 dB), or the whole loss when nothing was planned (more than
    // 0.75 dB, as before 2026-11-30); the total stays <= 6 dB
    const add = loss < 0 ? Math.min(6 - bassComp, -loss * 1.3) : Math.max(-6 - bassComp, -loss);
    if ((loss < (planned ? -1 : -0.75) && add > 0.3) || (loss > 1 && add < -0.3)) {
      bassComp += add;
      const sh = [biquad('lowshelf', fs, 130, add, 0.7)];
      for (const X of ch) applyCascadeS(ctx, X, sh);
      redo = true;
    }
  }
  // 4d') keep the stereo image (pro review PRO-15, 2026-12-03): compression, clipping and limiting duck the centre (kick,
  //     bass, vocal) more than the sides, so a mix came out up to 3.7 dB wider with the width slider at "unchanged". When the
  //     side/mid ratio of the master is more than SM_DRIFT dB above the one after the stereo stage, the side signal of the
  //     limiter input is turned down so the ratio lands SM_AIM dB above it, and the gain is searched once more. Turning the
  //     side down never raises a peak (max(|L|,|R|) = |M| + |S|), and the mono sum (= M) does not change. Narrowing is left alone.
  let widthFix = 0, smDrift = null;
  if (smRef !== null) {
    smDrift = sideMidDbS(ctx, out) - smRef;
    if (smDrift > SM_DRIFT) {
      widthFix = -(smDrift - SM_AIM);
      const k = mpow(10, widthFix / 20), [XL, XR] = ch;
      each((a, b) => { const L = XL.read(a, b), R = XR.read(a, b); for (let i = 0; i < b - a; i++) { const m = 0.5 * (L[i] + R[i]), s = 0.5 * (L[i] - R[i]) * k; L[i] = m + s; R[i] = m - s; } XL.write(a, L); XR.write(a, R); });
      redo = true;
    }
  }
  // Beat-driven genres (dec.rescueClip > 0) get an extra clip budget here, with sustained peaks clipped almost as hard as
  // transients (dense hats, claps and 808s are what holds them back): only songs that would otherwise stop short use it.
  // If the bass shelf above made a song fall short, the second chance runs after that search (at most one more search).
  const extra = dec.rescueClip || 0;
  const rescue = sh => {
    if (!(capped && !dec.normalize && sh > 0.45 && clipMax + extra - clip.depth > 0.3)) return false;
    remeasure();
    const before = clip.depth;
    deficit = Math.max(deficit, sh);
    // (tried 2026-11-30: using the fast compressor's leftover budget here instead made the bass louder relative to the
    // rest, the limiter worked harder and the result came out quieter and dirtier – so only the clipper)
    const ok = clipPass(extra, extra > 0 ? Math.max(dec.clipWMin || 0, dec.rescueWMin || 0) : dec.clipWMin || 0);
    if (ok && globalThis.FAM_DEBUG) console.log('RESCUE clip', (clip.depth - before).toFixed(2));
    return ok;
  };
  capped = wasCapped;
  let rescued = rescue(short);
  if (redo || rescued) {
    pTop = prepare();
    solveGain(g, 12);
    specOut = null;
    if (!rescued && rescue(dec.lufs - Lout)) { pTop = prepare(); solveGain(g, 12); }
  }
  // PRO-02 (2026-12-04): the slower limiter recovery of competitive targets must not cost loudness. When the search ends at
  // the limiter's cap (best clean master), it is searched once more with the default recovery and the louder master is kept
  // (on the dev set the slow envelope had cost capped songs 0.25 LU on average, up to 0.66 LU)
  let stdLufs = null;
  if (limSlow && capped && dec.limClean !== 'loud') {
    const g0 = g, L0s = Lout;
    limSlow = null; solveGain(g, 8);
    // R9-10 Clean: the same comparison, but the slow envelope is kept; the report says how much louder Standard is
    if (dec.limClean === 'slow') { stdLufs = Lout > L0s + 0.01 ? Lout : L0s; limSlow = dec.limSlow; g = g0; exact = true; apply(); capped = true; slowKept = true; }
    else if (Lout > L0s + 0.01) slowKept = false;
    else { limSlow = dec.limSlow; g = g0; exact = true; apply(); capped = true; slowKept = true; }
  } else if (limSlow) slowKept = true;
  // final limiter: P99.9 of the gain reduction on the loud peaks (what the cap limits)
  { const a = []; hopScan(ctx, [lim.gain], Math.max(1, Math.round(fs * 0.01)), ([v], o, len) => { let m = 1; for (let j = o; j < o + len; j++) if (v[j] < m) m = v[j]; a.push(m); }); a.sort((x, y) => x - y); limP999 = -20 * mlog10(a[Math.floor(a.length * 0.001)] || 1); }
  // 5) verify true peak with the meter; tighten the ceiling if the interpolated peak overshoots
  // the 4x meter can under-read a continuous-time peak by ~0.1 dB on bright material: keep 0.15 dB of safety
  const tpSafe = tpTarget * mpow(10, -0.15 / 20);
  // the meter interpolates only where the limiter's envelope says the output comes within 1 dB of the ceiling
  const tpOf = () => {
    const EST = scratch2 || (scratch2 = ctx.alloc(n));
    each((a, b) => { const est = EST.buf(a, b), p0 = P0.read(a, b), s = scratch.read(a, b); for (let i = 0; i < b - a; i++) est[i] = p0[i] * g * s[i]; EST.write(a, est); });
    return truePeakNearS(ctx, out, EST, tpSafe);
  };
  let scratch2 = null;
  let tpOut = tpOf();
  const tighten = () => { let t = 0; for (let k = 0; k < 3 && tpOut > tpSafe; k++) { const r = tpSafe / tpOut * mpow(10, -0.03 / 20); ceiling *= r; if (dec.limHard) g *= r; apply(); tpOut = tpOf(); specOut = null; t++; } return t; };
  // a tightened ceiling costs loudness: search the gain once more under it (2026-12-03: with the -1 dBTP ceiling a 96 kHz
  // loud master tightened by 0.2 dB and landed 0.19 LU short without being capped)
  if (tighten() && !capped && Math.abs(dec.lufs - Lout) >= 0.1) { pTop = prepare(); solveGain(g, 8); tpOut = tpOf(); tighten(); }
  // 6) output guard: no NaN/Inf, no sample above the ceiling, true peak at or under the target – otherwise scale down
  let bad = 0;
  for (const Y of out) each((a, b) => { const y = Y.read(a, b); let k = 0; for (let i = 0; i < b - a; i++) if (!Number.isFinite(y[i])) { y[i] = 0; k++; } if (k) { bad += k; Y.write(a, y); } });
  if (bad > n * nc * 1e-4) throw new Error('The engine produced invalid samples on this file. Please tell us at hello@freeaimastering.com.');
  if (tpOut > tpSafe || bad) {
    tpOut = truePeakS(ctx, out);
    if (tpOut > tpSafe) { specOut = null; const k = tpSafe / tpOut; for (const Y of out) each((a, b) => { const y = Y.read(a, b); for (let i = 0; i < b - a; i++) y[i] *= k; Y.write(a, y); }); tpOut = truePeakS(ctx, out); hops = hopEnergiesS(ctx, out, fs); Lout = integratedFromHops(hops, fs); }
  }
  progress(onProgress, 'verify', 1);
  const missDb = Lout - dec.lufs;
  const smOut = smRef !== null && widthFix ? sideMidDbS(ctx, out) - smRef : smDrift;
  for (const X of ch) X.free(); P0.free(); scratch.free(); if (scratch2) scratch2.free();
  return { channels: out, hops, tpLin: tpOut, spectrum: specOut, stats: { comp, deess, even, shape, clip, lev, low, bassComp, topComp, limMaxGr: lim.maxGr, limAvgGr: lim.avgGrActive, limFrac: lim.fracLimited, limP999, preGainDb: 20 * mlog10(g), capped,
    gainCapped: capped && g >= gMax * 0.999, lufsOut: Lout, missDb, iters, tpOut: toDb(tpOut), ceilingDb: toDb(ceiling), bestClean: capped ? Lout : null,
    widthFix, smDrift, smOut, limSlow: slowKept, stdLufs } };
}

// What the final limiter will take from the bass and from the top relative to the mids (dB, negative = lost), from the
// planning model's decimated gain sD (one value per D samples): bands 45-130 Hz, 200 Hz-2 kHz and 4.5-10 kHz of the mid
// signal, energy weighted with the gain squared.
function predictBandLossS(ctx, CH, fs, D, sD) {
  const n = CH[0].n, nc = CH.length;
  // three band-passes run sample by sample (no full-length buffers): 45-130 Hz and 4.5-10 kHz as a high-pass + low-pass
  // pair, 200 Hz-2 kHz as one constant-gain band-pass; precise enough for an energy ratio
  const hp = (f) => biquad('highpass', fs, f, 0, Math.SQRT1_2), lp = (f) => biquad('lowpass', fs, Math.min(f, fs * 0.45), 0, Math.SQRT1_2);
  const w0 = 2 * Math.PI * 632 / fs, al = msin(w0) / (2 * 0.3), a0 = 1 + al;
  const bpMid = [al / a0, 0, -al / a0, -2 * mcos(w0) / a0, (1 - al) / a0];
  const nb = fs > 12000 ? 3 : 2, cas = [[hp(45), lp(130)], [bpMid, [1, 0, 0, 0, 0]], [hp(4500), lp(10000)]];
  const co = Float64Array.from(cas.flat(2)), z = new Float64Array(12);
  const e0 = [0, 0, 0], e1 = [0, 0, 0];
  // every other block of 8192 samples is enough for an energy ratio (each starts with 1024 samples of filter warm-up)
  const BL = 8192, WU = 1024;
  for (let b0 = 0; b0 < n; b0 += 2 * BL) {
    z.fill(0);
    const a0 = Math.max(0, b0 - WU), b1 = Math.min(n, b0 + BL), ch = CH.map(X => X.read(a0, b1));
    for (let i = a0; i < b1; i++) {
      let m = 0; for (let c = 0; c < nc; c++) m += ch[c][i - a0];
      const use = i >= b0, g = sD[(i / D) | 0], g2 = g * g;
      for (let k = 0; k < nb; k++) {
        let v = m;
        for (let f = 2 * k; f < 2 * k + 2; f++) { const o = 5 * f, y = co[o] * v + z[2 * f]; z[2 * f] = co[o + 1] * v - co[o + 3] * y + z[2 * f + 1]; z[2 * f + 1] = co[o + 2] * v - co[o + 4] * y; v = y; }
        if (use) { const a = v * v; e0[k] += a; e1[k] += a * g2; }
      }
    }
  }
  const rel = k => (k < nb && e0[k] > 0 && e1[k] > 0 ? 10 * mlog10(e1[k] / e0[k]) : null);
  const mid = rel(1); if (mid === null) return { low: 0, high: 0 };
  return { low: rel(0) === null ? 0 : rel(0) - mid, high: rel(2) === null ? 0 : rel(2) - mid };
}

// Bass level lost between two spectra (dB, negative = lost): mean change of the 50-125 Hz bands after aligning both on
// the median of 100 Hz - 8 kHz (the same level-matched view the tests and the report use).
function bassLoss(pre, post, lo = 45, hi = 130) {
  const d = []; for (let b = 0; b < BANDS.length; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && pre[b] > -100) d.push(post[b] - pre[b]);
  d.sort((x, y) => x - y); const off = d.length ? d[d.length >> 1] : 0;
  let s = 0, k = 0; for (let b = 0; b < BANDS.length; b++) if (BANDS[b] >= lo && BANDS[b] <= hi && pre[b] > -90) { s += post[b] - pre[b] - off; k++; }
  return k ? s / k : 0;
}
// Bass RISE for the two-sided bass keeping (third review D5): the energy-weighted change of the same bands (a near-empty
// sub band that moves 10 dB does not count), and only the part both views agree on: min(mean-dB view, energy view).
function bassRise(pre, post) {
  const d = []; for (let b = 0; b < BANDS.length; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && pre[b] > -100) d.push(post[b] - pre[b]);
  d.sort((x, y) => x - y); const off = d.length ? d[d.length >> 1] : 0;
  let e0 = 0, e1 = 0; for (let b = 0; b < BANDS.length; b++) if (BANDS[b] >= 45 && BANDS[b] <= 130 && pre[b] > -90) { e0 += mpow(10, pre[b] / 10); e1 += mpow(10, (post[b] - off) / 10); }
  const en = e0 > 0 && e1 > 0 ? 10 * mlog10(e1 / e0) : 0;
  return Math.min(en, bassLoss(pre, post));
}
// "Even out the parts" (2026-12-20; a visitor asked 10 times in an hour: "some parts sound louder than others"): the loudness of the song's
// sections (K-weighted, 3 s around every moment) is moved toward the song's middle level – quiet sections up by at most `a` dB, loud ones down by
// at most 0.6 a, EVEN_RATIO of the way, differences under EVEN_DEAD dB stay. Slow (Gaussian, sigma 1 s), one gain for all channels, so beats,
// tone and stereo stay. Near-silence (more than 18-24 dB under the middle) is never raised, and a fade-in / fade-out keeps its shape: from the
// edge of the fade on the gain is held. In place. Returns { up, down (largest moves, dB), rangeB, rangeA (P90 - P10 of the 3 s loudness) }.
export const EVEN_MAX = 7, EVEN_RATIO = 0.8, EVEN_DEAD = 0.75;
export function evenS(ctx, CH, fs, a) {
  const none = { up: 0, down: 0, rangeB: 0, rangeA: 0 }, hops = hopEnergiesS(ctx, CH, fs), { sums, hop } = hops, nh = sums.length, n = CH[0].n;
  if (nh < 100) return none;   // under 10 s there are no sections
  const W = 15, win = src => { const o = new Float64Array(nh); let s = 0, w = 0; for (let k = 0; k < Math.min(nh, W); k++) { s += src[k]; w++; }
    for (let h = 0; h < nh; h++) { if (h + W < nh) { s += src[h + W]; w++; } if (h - W - 1 >= 0) { s -= src[h - W - 1]; w--; } o[h] = -0.691 + 10 * mlog10(Math.max(s, 1e-30) / (w * hop)); } return o; };
  const st = win(sums), I0 = integratedFromHops(hops, fs), act = v => v > I0 - 20 && v > -70;
  const idx = []; for (let h = 0; h < nh; h++) if (act(st[h])) idx.push(h);
  if (idx.length < 50) return none;
  const q = (v, p) => { const g = idx.map(h => v[h]).sort((x, y) => x - y); return g[Math.min(g.length - 1, Math.floor(g.length * p))]; };
  const ref = q(st, 0.6), up = new Float64Array(nh);
  for (let h = 0; h < nh; h++) {
    const d = ref - st[h], x = Math.sign(d) * Math.max(0, Math.abs(d) - EVEN_DEAD) * EVEN_RATIO;
    up[h] = x > 0 ? clamp((st[h] - (ref - 24)) / 6, 0, 1) * Math.min(a, x) : Math.max(-0.6 * a, x);
  }
  // a fade at either end: inward from the edge the level climbs (no new maximum for 3 s = the fade begins there); 12 dB or more = a fade, and the
  // gain where it begins is held to the edge
  const fade = (from, step) => { let e = from, m = st[from]; for (let h = from; h >= 0 && h < nh && Math.abs(h - e) <= 30; h += step) if (st[h] > m + 0.3) { m = st[h]; e = h; }
    if (m - st[from] < 12) return; for (let h = e; h !== from - step; h -= step) up[h] = Math.min(up[h], Math.max(0, up[e])); };
  fade(nh - 1, -1); fade(0, 1);
  const S = 10, ker = []; for (let k = -3 * S; k <= 3 * S; k++) ker.push(mexp(-0.5 * (k / S) ** 2));
  const g = new Float64Array(nh); for (let h = 0; h < nh; h++) { let v = 0, w = 0; for (let k = -3 * S; k <= 3 * S; k++) { const j = h + k; if (j < 0 || j >= nh) continue; v += ker[k + 3 * S] * up[j]; w += ker[k + 3 * S]; } g[h] = v / w; }
  let mu = 0, md = 0; for (const h of idx) { if (g[h] > mu) mu = g[h]; if (-g[h] > md) md = -g[h]; }
  if (Math.max(mu, md) < 0.1) return none;
  const lin = Float64Array.from(g, v => mpow(10, v / 20));
  for (const X of CH) for (let s = 0; s < n; s += ctx.BL) {
    const e = Math.min(n, s + ctx.BL), x = X.read(s, e);
    for (let i = s; i < e; i++) { const t = i / hop - 0.5, h0 = Math.max(0, Math.min(nh - 1, Math.floor(t))), h1 = Math.min(nh - 1, h0 + 1), f = clamp(t - h0, 0, 1); x[i - s] *= lin[h0] + (lin[h1] - lin[h0]) * f; }
    X.write(s, x);
  }
  const a2 = win(Float64Array.from(sums, (v, h) => v * mpow(10, g[h] / 10)));
  return { up: mu, down: md, rangeB: q(st, 0.9) - q(st, 0.1), rangeA: q(a2, 0.9) - q(a2, 0.1) };
}
// Leveller: slow gain riding that raises quiet passages toward the loud sections (never above them, never the noise
// floor), only as much as needed to gain `needDb` of integrated loudness, at most maxDb. Works on 100 ms K-weighted
// hops with a centred 3 s window; the gain curve is smoothed over about a second. In place. Returns { maxGr, gainDb }.
export function leveller(ch, fs, hops, needDb, maxDb, ratio = 0.75) { return levellerS(memCtx(), asArr(ch), fs, hops, needDb, maxDb, ratio); }
export function levellerS(ctx, CH, fs, hops, needDb, maxDb, ratio = 0.75) {
  const { sums, hop } = hops, nh = sums.length, n = CH[0].n;
  if (nh < 40) return { maxGr: 0, gainDb: 0 };
  const st = new Float64Array(nh); { let s = 0, w = 0; const W = 15; for (let k = 0; k < Math.min(nh, W); k++) { s += sums[k]; w++; }
    for (let h = 0; h < nh; h++) { if (h + W < nh) { s += sums[h + W]; w++; } if (h - W - 1 >= 0) { s -= sums[h - W - 1]; w--; } st[h] = -0.691 + 10 * mlog10(Math.max(s, 1e-30) / (w * hop)); } }
  const I0 = integratedFromHops(hops, fs);
  const g = Array.from(st).filter(v => v > I0 - 20 && v > -70).sort((x, y) => x - y);
  if (g.length < 10) return { maxGr: 0, gainDb: 0 };
  const ref = g[Math.floor(g.length * 0.9)];
  const curve = A => {
    const up = new Float64Array(nh);
    for (let h = 0; h < nh; h++) { const w = clamp((st[h] - (ref - 24)) / 6, 0, 1); up[h] = w * Math.min(A * maxDb, ratio * Math.max(0, ref - 1.5 - st[h])); }
    // Gaussian smoothing (sigma 0.8 s), then the curve may not exceed the unsmoothed one by more than 0.5 dB
    const sm = new Float64Array(nh), S = 8, ker = []; for (let k = -3 * S; k <= 3 * S; k++) ker.push(mexp(-0.5 * (k / S) ** 2));
    for (let h = 0; h < nh; h++) { let a = 0, w = 0; for (let k = -3 * S; k <= 3 * S; k++) { const j = h + k; if (j < 0 || j >= nh) continue; a += ker[k + 3 * S] * up[j]; w += ker[k + 3 * S]; } sm[h] = a / w; }
    return sm;
  };
  const gainOf = up => { const s2 = new Float64Array(nh); for (let h = 0; h < nh; h++) s2[h] = sums[h] * mpow(10, up[h] / 10); return integratedFromHops({ sums: s2, hop, n: hops.n }, fs) - I0; };
  let lo = 0, hi = 1, best = curve(1), gMaxGain = gainOf(best);
  // not worth flattening the song for less than 0.25 dB of integrated loudness per dB of lift
  { let m = 0; for (let h = 0; h < nh; h++) if (best[h] > m) m = best[h]; if (m < 0.1 || gMaxGain < 0.25 * m) return { maxGr: 0, gainDb: 0 }; }
  if (gMaxGain > needDb) { for (let it = 0; it < 10; it++) { const mid = 0.5 * (lo + hi), c = curve(mid), gn = gainOf(c); if (gn > needDb) { hi = mid; best = c; gMaxGain = gn; } else lo = mid; } }
  let mx = 0; for (let h = 0; h < nh; h++) if (best[h] > mx) mx = best[h];
  if (mx < 0.1) return { maxGr: 0, gainDb: 0 };
  // per-sample gain: linear interpolation between hop centres
  const lin = Float64Array.from(best, v => mpow(10, v / 20));
  for (const X of CH) for (let s = 0; s < n; s += ctx.BL) {
    const e = Math.min(n, s + ctx.BL), x = X.read(s, e);
    for (let i = s; i < e; i++) { const t = i / hop - 0.5, h0 = Math.max(0, Math.min(nh - 1, Math.floor(t))), h1 = Math.min(nh - 1, h0 + 1), f = clamp(t - h0, 0, 1); x[i - s] *= lin[h0] + (lin[h1] - lin[h0]) * f; }
    X.write(s, x);
  }
  return { maxGr: mx, gainDb: gMaxGain };
}

function multibandS(ctx, CH, fs, dec) {
  const nc = CH.length, n = CH[0].n, BL = ctx.BL, each = fn => { for (let s = 0; s < n; s += BL) fn(s, Math.min(n, s + BL)); };
  const spIn = analyseSpectrumS(ctx, CH, fs, 300).bands;   // steps audit 2026-12-09 (wip): the tone the three bands must keep
  const lows = CH.map(X => lowpassZPS(ctx, X, fs, 150));
  const rest = CH.map((X, c) => { const Rr = ctx.alloc(n); each((a, b) => { const x = X.read(a, b), lo = lows[c].read(a, b), r = Rr.buf(a, b); for (let i = 0; i < b - a; i++) r[i] = x[i] - lo[i]; Rr.write(a, r); }); return Rr; });
  const mids = rest.map(X => lowpassZPS(ctx, X, fs, 3000));
  const highs = rest.map((X, c) => { each((a, b) => { const x = X.read(a, b), m = mids[c].read(a, b); for (let i = 0; i < b - a; i++) x[i] -= m[i]; X.write(a, x); }); return X; });
  const cfg = [[lows, 1.15, 20, 220], [mids, 1, 12, 160], [highs, 0.9, 5, 100]];
  // steps audit 2026-12-09 (wip, AUDIT_FABLE_STEPS fix 13): the three compressors take different amounts off their bands (the top band
  // most on bright mixes: -2 dB at 6-16 kHz against the glue master), which is a tone change nobody asked for. Each band gets back what it
  // lost beyond the bands' common loss (energy before / after, over the whole song), so the long-term tonal balance stays the mix's and
  // only the dynamics of each band change; the loudness stage after it sets the level as before.
  const en = B => B.reduce((s, X) => { let e = 0; each((a, b) => { const x = X.read(a, b); for (let i = 0; i < b - a; i++) e += x[i] * x[i]; }); return s + e; }, 0);
  const e0 = [lows, mids, highs].map(en);
  const bands = cfg.map(([b, k, att, rel]) => { const { threshold } = autoThresholdS(ctx, b, fs, dec.glue * k, dec.ratio); return compressS(ctx, b, fs, { threshold, ratio: dec.ratio, knee: 6, attackMs: att + dec.attackMs * 0.3, releaseMs: rel }); });
  const e1 = [lows, mids, highs].map(en), E0 = e0[0] + e0[1] + e0[2], E1 = e1[0] + e1[1] + e1[2];
  const mk = e0.map((v, i) => (v > 0 && e1[i] > 0 && E1 > 0 ? Math.min(mpow(10, 6 / 20), Math.sqrt((v / e1[i]) / (E0 / E1))) : 1));
  for (let c = 0; c < nc; c++) { const X = CH[c]; each((a, b) => { const x = X.buf(a, b), l = lows[c].read(a, b), m = mids[c].read(a, b), h = highs[c].read(a, b); for (let i = 0; i < b - a; i++) x[i] = mk[0] * l[i] + mk[1] * m[i] + mk[2] * h[i]; X.write(a, x); }); }
  for (const A of [...lows, ...mids, ...highs]) A.free();
  // what is left inside the bands (the top band ducks the hi-hats at 6-8 kHz more than its 3-4 kHz part): the measured change of the
  // 1/3-octave balance (level-aligned on 100 Hz-8 kHz, as bassLoss) is undone with the reference fit's bank (a bell every third of an octave), at most 3 dB, only where a
  // band moved more than 0.5 dB
  const spOut = analyseSpectrumS(ctx, CH, fs, 300).bands, dv = [];
  for (let b = 0; b < BANDS.length; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && spIn[b] > -100) dv.push(spOut[b] - spIn[b]);
  dv.sort((x, y) => x - y); const off = dv.length ? dv[dv.length >> 1] : 0;
  const want = BANDS.map((f, b) => (spIn[b] > -90 && f >= 40 && f <= 16000 ? -(spOut[b] - spIn[b] - off) : 0));
  let tilt = null;
  if (want.some(v => Math.abs(v) > 0.5)) { tilt = fitW(want, want.map((v, b) => (spIn[b] > -90 && BANDS[b] >= 40 && BANDS[b] <= 16000 ? 1 : 0)), fs, { cut: 3, boost: 3 }, 0.5).filter(q => Math.abs(q.gain) >= 0.2); if (tilt.length) for (const X of CH) applyCascadeS(ctx, X, tilt.map(q => biquad(q.type, fs, q.fc, q.gain, q.Q))); }
  return { tiltEq: tilt, avgGr: bands.reduce((s, b) => s + b.avgGr, 0) / 3, maxGr: Math.max(...bands.map(b => b.maxGr)), bands, makeupDb: mk.map(v => Math.round(2000 * Math.log10(v)) / 100) };
}

// visit the hops [i, i + h) from 0 (the last one shorter) with views of the arrays that cover whole hops; cb(views, offset, len)
function hopScan(ctx, AS, h, cb) {
  const n = AS[0].n;
  for (let S = 0; S < n; S += ctx.BL) {
    const E = Math.min(n, S + ctx.BL), b0 = Math.ceil(S / h) * h; if (b0 >= E) continue;
    const b1 = Math.min(n, Math.floor((E - 1) / h) * h + h), vs = AS.map(A => A.read(b0, b1));
    for (let i = b0; i < E; i += h) cb(vs, i - b0, Math.min(n, i + h) - i);
  }
}

// Analysis of the rendered result, reusing what the render already measured (hop energies, true peak).
export function analyseResult(r, fs, before) { return analyseResultS(memCtx(), { ...r, channels: asArr(r.channels) }, fs, before); }
export function analyseResultS(ctx, r, fs, before) {
  const st = shortTermFromHops(r.hops);
  return { fs, channels: r.channels.length, seconds: before.seconds, lufs: integratedFromHops(r.hops, fs), lra: lraFromShortTerm(st), stMax: Math.max(...st),
    tpDb: toDb(r.tpLin), ...(({ peak, ...ls }) => ls)(levelStatsS(ctx, r.channels)), spectrum: r.spectrum || analyseSpectrumS(ctx, r.channels, fs), shortTerm: st, atk: attackIndexS(ctx, r.channels, fs) };
}
// E2E r4 D (2026-12-10): attack index of a master = P95 over the 10 ms blocks louder than -40 dBFS of (10 ms peak - the 200 ms RMS
// around it), dB. The studio compares it with the master before a "More punch" request and says the measured lift (or "no change")
// instead of the shaper's planned dB. Reads the result only; the audio is not touched.
export function attackIndexS(ctx, CH, fs) {
  const n = CH[0].n, h = Math.max(1, Math.round(fs * 0.01)), nb = Math.floor(n / h);
  if (nb < 20) return null;
  const pk = new Float64Array(nb), ms = new Float64Array(nb);
  for (const X of CH) for (let b0 = 0; b0 < nb; b0 += 1000) {
    const b1 = Math.min(nb, b0 + 1000), x = X.read(b0 * h, b1 * h);
    for (let b = b0; b < b1; b++) { let p = pk[b], e = 0; for (let i = (b - b0) * h, j = i + h; i < j; i++) { const v = x[i]; e += v * v; if (v > p) p = v; else if (-v > p) p = -v; } pk[b] = p; ms[b] += e / (h * CH.length); }
  }
  const out = [], W = 10;   // 20 blocks = 200 ms, centred
  let acc = 0; for (let b = 0; b < Math.min(nb, W); b++) acc += ms[b];
  for (let b = 0; b < nb; b++) {
    if (b + W < nb) acc += ms[b + W]; if (b - W - 1 >= 0) acc -= ms[b - W - 1];
    const cnt = Math.min(nb, b + W + 1) - Math.max(0, b - W), m = acc / cnt;
    if (m > 1e-4 && pk[b] > 0) out.push(20 * mlog10(pk[b]) - 10 * mlog10(m));
  }
  return out.length ? Math.round(percentile(out, 0.95) * 100) / 100 : null;
}

// Full pipeline: analysis of input (and optional reference), decisions, render, analysis of the result.
export function master(channels, fs, settings, ref, onProgress) {
  checkInput(channels, fs);
  const before = analyse(channels, fs);
  checkAnalysis(before);
  progress(onProgress, 'analysis', 1);
  const { dec, r, after } = masterTake(channels, fs, before, settings, ref, null, onProgress);
  return { channels: r.channels, before, after, decisions: dec, stats: r.stats };
}

// One take exactly as the studio makes it (worker-main.js) and the command-line tool (fam-master) – one function, so the
// two cannot drift apart (2026-12-03: the worker had skipped the fallback below). decide -> render -> fallback -> fades
// (after the limiter, so nothing reacts to them) -> analysis of the result.
export function masterTake(channels, fs, before, settings, ref, edit, onProgress) {
  const t = masterTakeS(memCtx(), asArr(channels), fs, before, settings, ref, edit, onProgress);
  t.r.channels = t.r.channels.map(wholeOf);
  return t;
}
// the same over renderer arrays (ctx = diskCtx(...) for a long file); the master's arrays are r.channels (caller frees)
export function masterTakeS(ctx, IN, fs, before, settings, ref, edit, onProgress) {
  let dec = decide(before, settings, ref || null);
  let r = renderS(ctx, IN, fs, dec, onProgress);
  // E2E r3 M4 (owner 2026-12-10): "More punch" (settings.keepLoud, set by ask.js) never makes the master quieter. When the attack lift
  // (transient shaper) leaves the master more than 0.3 LU under its target, it is rendered again with a third of the lift, then with
  // none (the slower compressor attack stays); the first take within 0.3 LU – else the loudest – is kept. Without keepLoud nothing changes.
  if (settings && settings.keepLoud && dec.shapeDb > 0.05) {
    const sh0 = dec.shapeDb, clip0 = dec.clipMax / (1 - sh0 / 12);
    let L = integratedFromHops(r.hops, fs);
    for (const k of [1 / 3, 0]) {
      if (L >= dec.lufs - 0.3) break;
      const sh = Math.round(sh0 * k * 100) / 100, d2 = { ...dec, shapeDb: sh, clipMax: clip0 * (1 - sh / 12), shapeKept: sh0 };
      const r2 = renderS(ctx, IN, fs, d2, onProgress), L2 = integratedFromHops(r2.hops, fs);
      if (L2 > L + 0.05) { for (const X of r.channels) X.free(); dec = d2; r = r2; L = L2; } else for (const X of r2.channels) X.free();
    }
  }
  // E2E r4 D: the same for "Less punch" (settings.keepLoud + dec.softDb): when the lower ceiling leaves the master more than 0.3 LU under its
  // target, half of it, then none (the faster compressor attack stays); the first take within 0.3 LU – else the loudest – is kept
  if (settings && settings.keepLoud && dec.softDb > 0.05) {
    const sd0 = dec.softDb, tp0 = dec.tp + sd0;
    let L = integratedFromHops(r.hops, fs);
    for (const k of [0.5, 0]) {
      if (L >= dec.lufs - 0.3) break;
      const sd = Math.round(sd0 * k * 100) / 100, d2 = { ...dec, tp: tp0 - sd, softDb: sd, softKept: sd0 };
      const r2 = renderS(ctx, IN, fs, d2, onProgress), L2 = integratedFromHops(r2.hops, fs);
      if (L2 > L + 0.05) { for (const X of r.channels) X.free(); dec = d2; r = r2; L = L2; } else for (const X of r2.channels) X.free();
    }
  }
  // never quieter than the input when the target is above it (third review D4): the chain is replaced by gain plus the
  // limiter (EQ, tone and stereo stay), and the louder of the two masters is kept
  if (dec.lufs > before.lufs + 0.1) {
    const L1 = integratedFromHops(r.hops, fs);
    if (L1 < before.lufs - 0.1) {
      const dec2 = { ...dec, glue: 0, multiband: false, fastGr: 0, clipMax: 0, rescueClip: 0, levMax: 0, lowMax: 0, fallback: true };
      const r2 = renderS(ctx, IN, fs, dec2, onProgress);
      if (integratedFromHops(r2.hops, fs) > L1) { for (const X of r.channels) X.free(); dec = dec2; r = r2; } else for (const X of r2.channels) X.free();
    }
  }
  releaseBuffers();
  if (edit && (edit.fadeIn > 0 || edit.fadeOut > 0)) { applyFadesS(ctx, r.channels, fs, edit.fadeIn, edit.fadeOut); r.hops = hopEnergiesS(ctx, r.channels, fs); r.tpLin = truePeakS(ctx, r.channels); r.spectrum = null; }
  return { dec, r, after: analyseResultS(ctx, r, fs, before) };
}

export { waveformPeaks, GENRES };

// ---------- loudness normalization only (no EQ, no compression)
// Default: gain only, never more than the true-peak ceiling allows – if the target is out of reach the file stops at the
// loudest level it can have WITHOUT limiting (and we say so). With allowLimit the true-peak limiter may take at most 4 dB
// off any peak (P99.9 and single peaks alike) to get closer.
export function normalizeDecision(an, lufs, tp, allowLimit = false) {
  return { corrective: [], tone: [], hp: null, corr: [], target: null, glue: 0, ratio: 1, attackMs: 10, releaseMs: 100, lufs, tp, monoBass: false, autoMono: false, monoFreq: 120, width: 1,
    limRelease: 150, maxLimGr: allowLimit ? 4 : 0, limSingle: allowLimit ? 4 : 0, multiband: false, plr: an.tpDb - an.lufs, reference: false, mastered: false, clipped: false, clipMax: 0, levMax: 0, keepBass: false, scHz: 0, normalize: true, allowLimit };
}
export function normalizeRender(channels, fs, an, lufs, tp, allowLimit, onProgress) {
  // loudest level without limiting: true peak exactly at the ceiling (0.15 dB safety for inter-sample peaks the meter misses)
  const cleanMax = an.lufs + (tp - 0.15 - an.tpDb);
  if (allowLimit && lufs > cleanMax + 0.05) {
    const r = render(channels, fs, normalizeDecision(an, lufs, tp, true), onProgress);
    return { ...r, stats: { ...r.stats, cleanMax, limited: r.stats.limMaxGr > 0.01 } };
  }
  const gDb = Math.min(lufs, cleanMax) - an.lufs, g = mpow(10, gDb / 20);
  const out = channels.map(x => { const y = new Float32Array(x.length); for (let i = 0; i < x.length; i++) y[i] = x[i] * g; return y; });
  const hops = hopEnergies(out, fs), Lout = integratedFromHops(hops, fs), tpLin = truePeak(out);
  progress(onProgress, 'verify', 1);
  return { channels: out, hops, tpLin, stats: { comp: { skipped: true }, clip: { clipped: 0, maxRed: 0 }, lev: { maxGr: 0 }, bassComp: 0, limMaxGr: 0, limAvgGr: 0, limFrac: 0, limP999: 0, preGainDb: gDb,
    capped: lufs > cleanMax + 0.05, gainCapped: false, lufsOut: Lout, missDb: Lout - lufs, iters: 0, tpOut: toDb(tpLin), ceilingDb: tp, bestClean: null, cleanMax, limited: false } };
}

// ---------- album: one tonal reference and one loudness plan for several songs
// analyses: analyse() results of every song. The tonal target is the genre profile pulled halfway toward the album's
// own median spectrum, with a narrower tolerance, so the songs move toward each other without losing the genre range.
// mode 'album' keeps half of each song's loudness difference to the loudest one (at most 4 dB quieter), 'same' = all on target.
export function albumPlan(analyses, genre, lufs, mode = 'album') {
  const prof = targetProfile(genre), nb = BANDS.length;
  const aligned = analyses.map(a => {
    const diffs = []; for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && a.spectrum.bands[b] > -100) diffs.push(a.spectrum.bands[b] - prof.med[b]);
    diffs.sort((x, y) => x - y); const off = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0;
    return a.spectrum.bands.map(v => (v > -100 ? v - off : null));
  });
  const med = prof.med.map((m, b) => { const v = aligned.map(x => x[b]).filter(x => x !== null).sort((x, y) => x - y); const am = v.length ? v[Math.floor(v.length / 2)] : m; return 0.5 * m + 0.5 * am; });
  const lo = med.map((m, b) => m - 0.6 * (prof.med[b] - prof.lo[b])), hi = med.map((m, b) => m + 0.6 * (prof.hi[b] - prof.med[b]));
  const loudest = Math.max(...analyses.map(a => a.lufs));
  const targets = analyses.map(a => (mode === 'same' ? lufs : lufs + clamp((a.lufs - loudest) * 0.5, -4, 0)));
  return { profile: { med, lo, hi, n: prof.n, key: prof.key }, targets };
}
