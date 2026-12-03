import { mcos, mexp, mlog, mlog10, mpow, msin, mtanh } from './m.js';
import { biquad, filtfilt, applyCascade } from './filters.js';
// Dynamics: stereo-linked glue compressor (soft knee, RMS detector, log-domain smoothing) and a
// look-ahead true-peak limiter whose gain is provably <= the required gain at every sample.

// Level (dB) of 50 ms RMS blocks of the linked (mean-square) signal; used to place the compressor threshold.
export function blockLevels(channels, fs, ms = 50) {
  const n = channels[0].length, h = Math.max(1, Math.round(fs * ms / 1000)), out = [];
  for (let s = 0; s < n; s += h) {
    let e = 0; const t = Math.min(n, s + h);
    for (const x of channels) for (let i = s; i < t; i++) e += x[i] * x[i];
    out.push(10 * mlog10(e / ((t - s) * channels.length) + 1e-20));
  }
  return out;
}

export function percentile(arr, p) {
  if (!arr.length) return -120;
  const a = Float64Array.from(arr).sort();
  const x = (a.length - 1) * p, i = Math.floor(x);
  return a[i] + ((a[Math.min(i + 1, a.length - 1)] - a[i]) * (x - i));
}

// Threshold so that the loud passages (P90 of active 50 ms blocks) get about grDb of gain reduction.
export function autoThreshold(channels, fs, grDb, ratio) {
  const lv = blockLevels(channels, fs).filter(v => v > -60);
  const p90 = percentile(lv, 0.9);
  return { threshold: p90 - grDb / (1 - 1 / ratio), p90 };
}

// In-place compression. Returns { avgGr, maxGr } in dB (positive numbers = reduction), avg over active samples.
// o.maxGr (dB, optional): range limit – the gain computer never asks for more reduction than this (third review: the fast
// compressor's threshold alone did not bound its real reduction, which reached 17.5 dB on a classical piece).
export function compress(channels, fs, o) {
  const { threshold: T, ratio: R, knee: W = 6, attackMs = 30, releaseMs = 180, rmsMs = 8, mix = 1, scHz = 0 } = o;
  const grFloor = o.maxGr > 0 ? -o.maxGr : -Infinity;
  const n = channels[0].length, nc = channels.length;
  const aR = mexp(-1 / (fs * rmsMs / 1000)), aA = mexp(-1 / (fs * attackMs / 1000)), aRl = mexp(-1 / (fs * releaseMs / 1000));
  const slope = 1 / R - 1;
  // side-chain high-pass (2nd-order Butterworth): kick and 808 no longer drive the gain of the whole mix
  let hp = null;
  if (scHz > 0 && scHz < fs * 0.45) {
    const w0 = 2 * Math.PI * scHz / fs, c = mcos(w0), al = msin(w0) / Math.SQRT2, a0 = 1 + al;
    hp = { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: -2 * c / a0, a2: (1 - al) / a0, z1: new Float64Array(nc), z2: new Float64Array(nc) };
  }
  const det = (c, v) => {
    if (!hp) return v;
    const y = hp.b0 * v + hp.z1[c]; hp.z1[c] = hp.b1 * v - hp.a1 * y + hp.z2[c]; hp.z2[c] = hp.b2 * v - hp.a2 * y; return y;
  };
  let ms = 0, env = 0, sumGr = 0, cnt = 0, maxGr = 0;
  // prime the detector with the first 10 ms so the start is not over-compressed
  for (let i = 0; i < Math.min(n, Math.round(fs * 0.01)); i++) { let e = 0; for (let c = 0; c < nc; c++) e += channels[c][i] * channels[c][i]; ms = aR * ms + (1 - aR) * e / nc; }
  if (hp) { hp.z1.fill(0); hp.z2.fill(0); }
  // detector runs per sample; the gain computer and its smoothing run every B samples, gain is interpolated
  const B = 8, aA8 = mpow(aA, B), aR8 = mpow(aRl, B), LOG = 10 / Math.LN10;
  // with a side-chain high-pass the detector reads lower; compensate by the level difference measured on the fly
  let gPrev = 1;
  // detector with the side-chain filter inlined (same arithmetic as det(), no closure call per sample)
  const hb0 = hp ? hp.b0 : 0, hb1 = hp ? hp.b1 : 0, hb2 = hp ? hp.b2 : 0, ha1 = hp ? hp.a1 : 0, ha2 = hp ? hp.a2 : 0, hz1 = hp ? hp.z1 : null, hz2 = hp ? hp.z2 : null;
  for (let s0 = 0; s0 < n; s0 += B) {
    const s1 = Math.min(n, s0 + B);
    if (hp) for (let i = s0; i < s1; i++) { let e = 0; for (let c = 0; c < nc; c++) { const v = channels[c][i], y = hb0 * v + hz1[c]; hz1[c] = hb1 * v - ha1 * y + hz2[c]; hz2[c] = hb2 * v - ha2 * y; e += y * y; } ms = aR * ms + (1 - aR) * e / nc; }
    else for (let i = s0; i < s1; i++) { let e = 0; for (let c = 0; c < nc; c++) { const v = channels[c][i]; e += v * v; } ms = aR * ms + (1 - aR) * e / nc; }
    const lvl = LOG * mlog(ms + 1e-20) + (o.scOffsetDb || 0), over = lvl - T;
    let gr;
    if (2 * over < -W) gr = 0; else if (2 * Math.abs(over) <= W) gr = slope * (over + W / 2) * (over + W / 2) / (2 * W); else gr = slope * over;
    if (gr < grFloor) gr = grFloor;
    env = gr < env ? aA8 * env + (1 - aA8) * gr : aR8 * env + (1 - aR8) * gr;
    const gNew = mix * mexp(env * Math.LN10 / 20) + (1 - mix);
    const len = s1 - s0;
    for (let i = s0, k = 1; i < s1; i++, k++) { const gm = gPrev + (gNew - gPrev) * k / len; for (let c = 0; c < nc; c++) channels[c][i] *= gm; }
    gPrev = gNew;
    if (lvl > -60) { sumGr -= env; cnt++; }
    if (-env > maxGr) maxGr = -env;
  }
  return { avgGr: cnt ? sumGr / cnt : 0, maxGr };
}

// Level offset (dB) between the full-band and the side-chain-filtered signal, so a high-passed detector can use a
// threshold placed on full-band levels.
export function scOffset(channels, fs, scHz) {
  if (!(scHz > 0)) return 0;
  const x = channels.map(c => c.subarray(0, Math.min(c.length, fs * 60)));
  let e0 = 0, e1 = 0; const w0 = 2 * Math.PI * scHz / fs, c = mcos(w0), al = msin(w0) / Math.SQRT2, a0 = 1 + al;
  const b0 = (1 + c) / 2 / a0, b1 = -(1 + c) / a0, b2 = b0, a1 = -2 * c / a0, a2 = (1 - al) / a0;
  for (const ch of x) { let z1 = 0, z2 = 0; for (let i = 0; i < ch.length; i++) { const v = ch[i]; const y = b0 * v + z1; z1 = b1 * v - a1 * y + z2; z2 = b2 * v - a2 * y; e0 += v * v; e1 += y * y; } }
  return e1 > 0 && e0 > 0 ? Math.min(12, 10 * mlog10(e0 / e1)) : 0;
}

// Oversampled soft clipper, applied only around the peaks that reach the knee. y = x + D(clip(U(x)) - U(x)), where U is
// P-times polyphase interpolation (8x by default since 2026-11-29) and D a linear-phase low-pass + decimation: the clipping
// distortion is band-limited before it is folded back, and where nothing is clipped the signal is untouched (bit-exact).
//   limit: the clipper output never exceeds this (linear, at P x) · kneeDb: soft region below the limit
//   o.P: oversampling · o.gateLoDb / o.gateHiDb: transient gate (peak above the local 50 ms RMS: wMin below lo, full above hi)
//   o.wMin: share of the clipping applied to sustained peaks (0 = transients only)
//   o.hfGuardDb (third review D6): the clipping error may not come closer than this (dB, e.g. -15) to the signal in any
//   octave from 2 kHz up, measured on every 4th 93 ms block (4096 samples at 44.1 kHz) where it clipped. On a dull source the clipper's products fill the empty top octaves (+5 to +9.5 dB at 3-8 kHz
//   level-matched); there the whole pass is scaled down (same factor on every channel) and the push stops earlier.
export function softClip(channels, fs, limit, kneeDb = 3, o = {}) {
  const K = limit * mpow(10, -kneeDb / 20), span = limit - K;
  const H = 12, P = o.P || 8;                                      // interpolator: 2*H taps per phase
  const ip = [];
  for (let p = 0; p < P; p++) { const c = new Float64Array(2 * H); let s = 0; for (let k = 0; k < 2 * H; k++) { const u = p / P - (k - H + 1); const w = 0.5 + 0.5 * mcos(Math.PI * u / (H + 0.5)); c[k] = (u === 0 ? 1 : msin(Math.PI * u) / (Math.PI * u)) * w; s += c[k]; } for (let k = 0; k < 2 * H; k++) c[k] /= s; ip.push(c); }
  const DL = 48, dec = new Float64Array(2 * DL * P + 1);      // decimation low-pass at 0.45 fs (in the P x domain)
  { let s = 0; for (let k = -DL * P; k <= DL * P; k++) { const u = k / P * 0.9; const w = 0.42 + 0.5 * mcos(Math.PI * k / (DL * P + 1)) + 0.08 * mcos(2 * Math.PI * k / (DL * P + 1)); const v = (k === 0 ? 1 : msin(Math.PI * u) / (Math.PI * u)) * w; dec[k + DL * P] = v; s += v; } for (let k = 0; k < dec.length; k++) dec[k] /= s / P; }
  const shape = v => { const a = v < 0 ? -v : v; if (a <= K) return v; const y = K + span * mtanh((a - K) / span); return v < 0 ? -y : y; };
  let clipped = 0, minRatio = 1;
  const ep = new Float64Array(P);
  const hot = K * 0.85;                                         // interpolated peaks rarely exceed both neighbours by > 1.4 dB
  // transient-only: the clipping error is applied in full where the peak stands 10 dB or more above the local RMS
  // (50 ms, centred) and not at all below 6 dB – a held bass note or a sine is never clipped, drum hits are
  const W = Math.max(1, Math.round(fs * 0.025)), cLo = mpow(10, (o.gateLoDb ?? 6) / 20), cHi = mpow(10, (o.gateHiDb ?? 10) / 20);
  const adds = [], TB = 12, touched = o.hfGuardDb !== undefined ? new Uint8Array((channels[0].length >> TB) + 1) : null;
  for (const x of channels) {
    const n = x.length; let add = null;
    let ws = 0; for (let i = 0; i < Math.min(n, W); i++) ws += x[i] * x[i];      // running sum of x^2 over [m-W, m+W)
    for (let m = 0; m < n; m++) {
      if (m + W < n) ws += x[m + W] * x[m + W];
      if (m - W - 1 >= 0) ws -= x[m - W - 1] * x[m - W - 1];
      const a0 = x[m] < 0 ? -x[m] : x[m], a1 = m + 1 < n ? (x[m + 1] < 0 ? -x[m + 1] : x[m + 1]) : 0;
      if (a0 < hot && a1 < hot) continue;
      const lo = Math.max(0, m - W), hi = Math.min(n, m + W + 1), rms = Math.sqrt(Math.max(0, ws) / (hi - lo) + 1e-20), cr = Math.max(a0, a1) / rms;
      const wMin = o.wMin || 0;
      if (cr <= cLo && !(wMin > 0)) continue;
      const wgt = cr >= cHi ? 1 : cr <= cLo ? wMin : wMin + (1 - wMin) * (cr - cLo) / (cHi - cLo);
      // errors of all P phases of this sample first, then ONE scatter loop over the base-rate neighbours (same sums,
      // added in the same order per neighbour as phase-by-phase scattering, so the result is identical)
      let any = false;
      const inner = m - H + 1 >= 0 && m + H < n;
      for (let p = 0; p < P; p++) {
        let v;
        if (p === 0) v = x[m];
        else if (inner) { const c = ip[p], lo = m - H + 1; v = 0; for (let k = 0; k < 2 * H; k++) v += c[k] * x[lo + k]; }
        else { const c = ip[p]; v = 0; const lo = m - H + 1; for (let k = 0; k < 2 * H; k++) { const idx = lo + k; if (idx >= 0 && idx < n) v += c[k] * x[idx]; } }
        const y = shape(v);
        if (y === v) { ep[p] = 0; continue; }
        const ratio = Math.abs((v + wgt * (y - v)) / v);   // the largest reduction = the smallest ratio (log once, at the end)
        if (ratio < minRatio) minRatio = ratio;
        ep[p] = wgt * (y - v) / P; any = true; clipped++;
      }
      if (!any) continue;
      // band-limit the clipping error and fold it back to the base rate (scatter around this point only)
      if (!add) add = new Float32Array(n);
      if (touched) touched[m >> TB] = 1;
      for (let p = 0; p < P; p++) {
        const e = ep[p]; if (e === 0) continue;
        const q = m * P + p, m0 = Math.max(0, Math.ceil((q - DL * P) / P)), m1 = Math.min(n - 1, Math.floor((q + DL * P) / P));
        for (let mm = m0, t = q - m0 * P + DL * P; mm <= m1; mm++, t -= P) add[mm] += dec[t] * e;
      }
    }
    adds.push(add);
  }
  let k = 1, hfDb = null;
  if (o.hfGuardDb !== undefined && adds.some(a => a)) {
    for (let f = 2000; f * 2 < fs * 0.45; f *= 2) {
      let es = 0, ee = 0;
      channels.forEach((x, c) => { if (adds[c]) { es += octaveEnergy(x, fs, f, touched, TB); ee += octaveEnergy(adds[c], fs, f, touched, TB); } });
      if (!(es > 0) || !(ee > 0)) continue;
      const r = 10 * mlog10(ee / es);
      if (hfDb === null || r > hfDb) hfDb = r;
      const lim = mpow(10, (o.hfGuardDb - r) / 20);
      if (lim < k) k = lim;
    }
  }
  channels.forEach((x, c) => { const add = adds[c]; if (add) for (let m = 0; m < x.length; m++) x[m] += k * add[m]; });
  const maxRed = minRatio < 1 ? -20 * mlog10(1 - k * (1 - minRatio)) : 0;
  return { clipped, maxRed, hfScale: k, hfDb };
}

// Energy of x in the octave [f, 2f] (2nd-order high-pass + low-pass, no output buffer), summed over the blocks of
// 2^tb samples marked in `blocks` (where the clipper worked; each block gets 1024 samples of filter warm-up). Every
// 4th marked block is enough for an energy ratio (the same blocks for the signal and the error).
function octaveEnergy(x, fs, f, blocks, tb) {
  const a = biquad('highpass', fs, f), b = biquad('lowpass', fs, 2 * f), B = 1 << tb;
  let e = 0, cnt = 0;
  for (let k = 0; k < blocks.length; k++) {
    if (!blocks[k] || (cnt++ & 3)) continue;
    const s0 = k * B, s1 = Math.min(x.length, s0 + B);
    let z1 = 0, z2 = 0, w1 = 0, w2 = 0;
    for (let i = Math.max(0, s0 - 1024); i < s1; i++) {
      const v = x[i], y = a[0] * v + z1; z1 = a[1] * v - a[3] * y + z2; z2 = a[2] * v - a[4] * y;
      const u = b[0] * y + w1; w1 = b[1] * y - b[3] * u + w2; w2 = b[2] * y - b[4] * u; if (i >= s0) e += u * u;
    }
  }
  return e;
}

// Sliding minimum over the window [i, i+K-1] (forward looking), O(n) with a monotonic deque.
let DQ = null;
function forwardMin(r, K, out) {
  const n = r.length; if (!DQ || DQ.length < n) DQ = new Int32Array(n); const dq = DQ; let head = 0, tail = 0;
  for (let j = n - 1; j >= 0; j--) {
    while (tail > head && r[dq[tail - 1]] >= r[j]) tail--;
    dq[tail++] = j;
    while (dq[head] > j + K - 1) head++;
    out[j] = r[dq[head]];
  }
  return out;
}

// Causal moving average of length M (in place).
function boxAverage(x, M) {
  const n = x.length; let s = 0; const hist = new Float64Array(M); let hi = 0;
  const h0 = n ? x[0] : 1; for (let i = 0; i < M; i++) hist[i] = h0; s = M * h0; // history = first value (it is the min of the first window)
  for (let i = 0; i < n; i++) { s += x[i] - hist[hi]; hist[hi] = x[i]; if (++hi === M) hi = 0; x[i] = s / M; }
  return x;
}

// Limiter gain curve. p0: per-sample peak envelope (incl. inter-sample peaks) of the signal BEFORE the pre-gain g.
// Output gain s[n] (to be multiplied with g*x[n]) satisfies g*p0[n]*s[n] <= ceiling for all n.
// Design (2026-11-29, second review): look-ahead minimum -> HOLD (the gain may not start to recover for holdMs after a
// peak, so it no longer ripples between the half-cycles of a bass note: a steady 41 Hz tone is limited without
// harmonics) -> dual release: a slow envelope (slowMs, default 600 ms) carries slowShare (30 %) of a sustained reduction, the
// fast release (releaseMs) only recovers down to it -> two box smoothers inside the look-ahead window (keeps the bound).
let MBUF = null, HBUF = null, HDQ = null;
// The limiter keeps four full-length work buffers between calls (the gain search calls it many times on the same length).
// master() releases them after a render, so a phone tab does not hold ~4 × 4 bytes × samples after the job (third review).
export function releaseBuffers() { MBUF = null; HBUF = null; HDQ = null; DQ = null; }
function pastMin(m, H, out) {
  const n = m.length; if (!HDQ || HDQ.length < n) HDQ = new Int32Array(n); const dq = HDQ; let head = 0, tail = 0;
  for (let j = 0; j < n; j++) {
    while (tail > head && m[dq[tail - 1]] >= m[j]) tail--;
    dq[tail++] = j;
    while (dq[head] < j - H + 1) head++;
    out[j] = m[dq[head]];
  }
  return out;
}
export const LIM_DEFAULTS = { lookaheadMs: 15, holdMs: 14, releaseMs: 60, slowMs: 600, slowShare: 0.3 };
export function limiterGain(p0, g, ceiling, fs, o = {}, out) {
  const n = p0.length;
  const la = o.lookaheadMs ?? LIM_DEFAULTS.lookaheadMs, holdMs = o.holdMs ?? LIM_DEFAULTS.holdMs;
  const half = Math.max(1, Math.round(fs * la / 2000)), K = 2 * half, H = Math.max(1, Math.round(fs * holdMs / 1000));
  const relF = mexp(-1 / (fs * (o.releaseMs ?? LIM_DEFAULTS.releaseMs) / 1000)), relS = mexp(-1 / (fs * (o.slowMs ?? LIM_DEFAULTS.slowMs) / 1000));
  const kS = o.slowShare ?? LIM_DEFAULTS.slowShare;
  const r = out || new Float32Array(n);
  for (let i = 0; i < n; i++) { const pk = g * p0[i]; r[i] = pk > ceiling ? ceiling / pk : 1; }
  if (!MBUF || MBUF.length !== n) MBUF = new Float32Array(n);
  if (!HBUF || HBUF.length !== n) HBUF = new Float32Array(n);
  const m0 = forwardMin(r, K, MBUF);
  const m = H > 1 ? pastMin(m0, H, HBUF) : m0;
  let e = 1, slow = 1;
  // the slow envelope attacks only where need^kS < slow; `thr` is an upper bound of slow^(1/kS) over the next 32 samples
  // (slow can only rise by release in between), so need^kS is computed only where it can matter – same result
  const relS32 = mpow(relS, 32), ikS = kS > 0 ? 1 / kS : 0;
  let thr = 0, thrLeft = 0;
  for (let i = 0; i < n; i++) {
    const need = m[i];
    if (kS > 0) {
      if (thrLeft-- <= 0) { thr = mpow(Math.min(1, 1 - (1 - slow) * relS32), ikS); thrLeft = 31; }
      if (need < thr) { const t = mexp(kS * mlog(need)); if (t < slow) { slow = t; thrLeft = 0; } else slow = 1 - (1 - slow) * relS; }
      else slow = 1 - (1 - slow) * relS;
    }
    let rec = 1 - (1 - e) * relF; if (rec > slow) rec = slow;
    e = need < rec ? need : rec; m[i] = e;
  }
  boxAverage(m, half); boxAverage(m, half);
  r.set(m.subarray(0, n));
  if (o.stats === false) return { gain: r };
  // the average reduction (a report number) is taken on every 4th limited sample: the gain is smooth at that scale
  let mn = 1, sumGr = 0, cnt = 0, cs = 0;
  for (let i = 0; i < n; i++) {
    const v = r[i];
    if (v < 0.99885) { if (v < mn) mn = v; if ((cnt++ & 3) === 0) { sumGr -= mlog(v); cs++; } }
  }
  return { gain: r, maxGr: mn < 1 ? -20 * mlog10(mn) : 0, avgGrActive: cs ? 20 / Math.LN10 * sumGr / cs : 0, fracLimited: cnt / n };
}

// ---------- de-esser (musician score M9, 2026-12-01)
// A dynamic band, not a static cut: the detector compares the 5-9 kHz level with the 1-4 kHz level of the mid signal
// (1 ms attack, 60 ms release) and reduces ONLY the 5-10 kHz band, only while that ratio rises above its own usual
// value for this song (75th percentile + 3 dB), by up to rangeDb. The band is split off zero-phase (filtfilt), and the
// output is x - (1 - g) * band: where g = 1 (nothing sibilant) the samples are returned untouched, bit for bit.
export function deEss(channels, fs, rangeDb) {
  const nc = channels.length, n = channels[0].length, hiF = Math.min(10000, fs * 0.45);
  if (!(rangeDb > 0.05) || hiF < 6500) return { maxGr: 0, active: 0, skipped: true };
  const mid = new Float32Array(n); for (const x of channels) for (let i = 0; i < n; i++) mid[i] += x[i] / nc;
  const bp = (lo, hi) => applyCascade(mid, [biquad('highpass', fs, lo, 0, Math.SQRT1_2), biquad('highpass', fs, lo, 0, Math.SQRT1_2), biquad('lowpass', fs, hi, 0, Math.SQRT1_2), biquad('lowpass', fs, hi, 0, Math.SQRT1_2)], new Float32Array(n));
  const yh = bp(5000, Math.min(9000, fs * 0.42)), ym = bp(1000, 4000);
  // the song's usual 5-9k : 1-4k ratio: 75th percentile of 10 ms block powers, + 3 dB; never below -12 dB (the band must
  // come within 12 dB of the 1-4 kHz level before anything counts as sibilant – a dull mix is never touched)
  const fr = Math.max(1, Math.round(fs * 0.01)), diffs = [];
  for (let i = 0; i + fr <= n; i += fr) { let h = 0, m = 0; for (let j = i; j < i + fr; j++) { h += yh[j] * yh[j]; m += ym[j] * ym[j]; } if (h + m > 1e-9 * fr) diffs.push(10 * mlog10((h + 1e-20) / (m + 1e-20))); }
  if (diffs.length < 10) return { maxGr: 0, active: 0, skipped: true };
  diffs.sort((x, y) => x - y);
  const thr = Math.max(-12, diffs[Math.floor(diffs.length * 0.75)] + 3);
  // detector: band powers with 1 ms attack / 5 ms release; gain: 3:1 above the threshold, at most rangeDb, 1 ms attack, 60 ms release
  const da = mexp(-1 / (0.001 * fs)), dr = mexp(-1 / (0.005 * fs)), ra = da, rr = mexp(-1 / (0.06 * fs));
  const g = yh.slice(); let eh = 0, em = 0, gr = 0, maxGr = 0, act = 0;
  for (let i = 0; i < n; i++) {
    const vh = yh[i] * yh[i], vm = ym[i] * ym[i];
    eh = vh > eh ? da * eh + (1 - da) * vh : dr * eh + (1 - dr) * vh; em = vm > em ? da * em + (1 - da) * vm : dr * em + (1 - dr) * vm;
    const d = eh + em > 1e-9 ? 10 * mlog10((eh + 1e-20) / (em + 1e-20)) - thr : -1;
    const want = d > 0 ? Math.min(rangeDb, d * (2 / 3)) : 0;
    gr = want > gr ? ra * gr + (1 - ra) * want : rr * gr + (1 - rr) * want;
    if (gr > maxGr) maxGr = gr;
    if (gr > 0.5) act++;
    g[i] = gr < 0.01 ? 1 : mpow(10, -gr / 20);
  }
  if (maxGr < 0.01) return { maxGr: 0, active: 0, thrDb: thr };
  // band = zero-phase 8th-order low-pass at ~10 kHz minus the same at 4.8 kHz (flat within 0.5 dB from 6 to 9 kHz)
  const lp = f => [biquad('lowpass', fs, f, 0, 0.5412), biquad('lowpass', fs, f, 0, 1.3066)];
  const lpHi = lp(Math.min(10500, fs * 0.45)), lpLo = lp(4800);
  for (const x of channels) {
    const a = filtfilt(x, lpHi), b = filtfilt(x, lpLo);
    for (let i = 0; i < n; i++) if (g[i] < 1) x[i] -= (1 - g[i]) * (a[i] - b[i]);
  }
  return { maxGr, active: act / n, thrDb: thr };
}
