// Spectral and stereo analysis: long-term average spectrum (LTAS) in 1/3-octave bands, display curve, stereo stats.
import { mcos, mlog10, mpow } from './m.js';
import { makeFFT } from './fft.js';
import { memCtx, asArr } from './arr.js';

// 1/3-octave centres 25 Hz .. 20 kHz (30 bands), nominal labels for reports.
export const BANDS = Array.from({ length: 30 }, (_, i) => 1000 * mpow(2, (i - 16) / 3));
export const BAND_LABELS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];

const N = 8192;
// clean-up high-pass frequencies used by the genres (presets.js GENRES[].hp)
export const SUB_FC = [20, 22, 25, 28, 30, 70];
let FFT = null;

// Returns { bands: dB per 1/3 octave (mid signal), sideLowRatioDb, display: dB on 120 log-spaced points, corr }.
export function analyseSpectrum(channels, fs, maxFrames = 600) { return analyseSpectrumS(memCtx(), asArr(channels), fs, maxFrames); }
// frames are read one at a time from the renderer arrays (arr.js), so the same code runs on an hour-long file on disk
export function analyseSpectrumS(ctx, CH, fs, maxFrames = 600) {
  FFT = FFT || makeFFT(N);
  const n = CH[0].n, XL = CH[0], XR = CH[1] || CH[0];
  // frame f as views: L[o + i], R[o + i] for i < N (zero past the end)
  const frame = o => { const e = Math.min(n, o + N); return [XL.read(o, e), XR === XL ? null : XR.read(o, e)]; };
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * mcos(2 * Math.PI * i / N);
  const frames = Math.max(1, Math.floor((n - N) / N) + 1);
  const step = Math.max(1, Math.ceil(frames / maxFrames));
  const energies = [];
  for (let f = 0; f < frames; f += step) { let e = 0; const o = f * N, [L, R0] = frame(o), R = R0 || L; for (let i = 0; i < L.length; i++) { const m = L[i] + R[i]; e += m * m; } energies.push([f, e]); }
  const sorted = energies.map(x => x[1]).sort((a, b) => a - b);
  const ref = sorted[Math.floor(sorted.length * 0.9)] || 0;
  const keep = energies.filter(x => x[1] > ref * 1e-3 && x[1] > 0).map(x => x[0]);
  const psdM = new Float64Array(N / 2), psdS = new Float64Array(N / 2);
  // mid and side in ONE complex FFT (mid = real part, side = imaginary part), separated by conjugate symmetry
  const re = new Float64Array(N), im = new Float64Array(N);
  let sLL = 0, sRR = 0, sLR = 0;
  for (const f of keep) {
    const [L, R0] = frame(f * N), R = R0 || L, ln = L.length;
    for (let i = 0; i < N; i++) {
      const l = i < ln ? L[i] : 0, r = i < ln ? R[i] : 0;
      re[i] = 0.5 * (l + r) * win[i]; im[i] = 0.5 * (l - r) * win[i];
      sLL += l * l; sRR += r * r; sLR += l * r;
    }
    FFT(re, im);
    psdM[0] += re[0] * re[0]; psdS[0] += im[0] * im[0];
    for (let k = 1; k < N / 2; k++) {
      const ar = re[k], ai = im[k], br = re[N - k], bi = im[N - k];
      const mr = 0.5 * (ar + br), mi = 0.5 * (ai - bi), sr = 0.5 * (ai + bi), si = 0.5 * (br - ar);
      psdM[k] += mr * mr + mi * mi; psdS[k] += sr * sr + si * si;
    }
  }
  const norm = Math.max(1, keep.length) * N * 0.375 * N / 2; // Hann power normalisation (approximate, only relative values matter)
  const binHz = fs / N;
  // band power with fractional bin edges: bin k covers [k - 1/2, k + 1/2] * binHz and counts with the share of that span
  // inside [lo, hi] – without this, low bands (2-4 bins wide) read up to several dB differently at 44.1 and 48 kHz
  const bandPow = (psd, lo, hi) => { let s = 0; const a = Math.max(1, Math.floor(lo / binHz + 0.5)), b = Math.min(N / 2 - 1, Math.ceil(hi / binHz - 0.5));
    for (let k = a; k <= b; k++) { const w = Math.min(hi, (k + 0.5) * binHz) - Math.max(lo, (k - 0.5) * binHz); if (w > 0) s += psd[k] * w / binHz; } return s / norm; };
  const db = v => 10 * mlog10(v + 1e-20);
  const bands = BANDS.map(c => (c * mpow(2, 1 / 6) > fs / 2 ? -120 : db(bandPow(psdM, c / mpow(2, 1 / 6), c * mpow(2, 1 / 6)))));
  const lowM = bandPow(psdM, 20, 120), lowS = bandPow(psdS, 20, 120);
  const allM = bandPow(psdM, 20, fs / 2), allS = bandPow(psdS, 20, fs / 2);
  // display curve: 1/6-octave smoothing on 120 log points, 20 Hz .. 20 kHz
  const display = [];
  for (let i = 0; i < 120; i++) { const fc = 20 * mpow(1000, i / 119); display.push(fc > fs / 2 ? null : db(bandPow(psdM, fc / mpow(2, 1 / 12), fc * mpow(2, 1 / 12)))); }
  const corr = sLL > 0 && sRR > 0 ? sLR / Math.sqrt(sLL * sRR) : 1;
  // correlation of the low end (< 120 Hz) from mid/side power: L*R = M^2 - S^2, L^2 + R^2 = 2 (M^2 + S^2)
  const lowCorr = lowM + lowS > 0 ? (lowM - lowS) / (lowM + lowS) : 1;
  // energy below the clean-up high-pass frequencies of the genres (pro review PRO-05), dB relative to the whole mid signal
  const tot = bandPow(psdM, 0.5 * binHz, fs / 2), sub = {};
  for (const fc of SUB_FC) sub[fc] = tot > 0 ? db(bandPow(psdM, 0.5 * binHz, fc) / tot) : -120;
  return { bands, display, sideLowRatioDb: db(lowS) - db(lowM), sideRatioDb: db(allS) - db(allM), corr, lowCorr, sub, frames: keep.length };
}

// Peak / RMS / crest factor over the whole file (sample peak, all channels).
export function levelStats(channels) { return levelStatsS(memCtx(), asArr(channels)); }
export function levelStatsS(ctx, CH) {
  let pk = 0, ss = 0, cnt = 0, dc = 0;
  for (const X of CH) { let sx = 0; for (let s = 0; s < X.n; s += ctx.BL) { const x = X.read(s, Math.min(X.n, s + ctx.BL)); for (let i = 0; i < x.length; i++) { const v = x[i]; const a = v < 0 ? -v : v; if (a > pk) pk = a; ss += v * v; sx += v; cnt++; } } const m = Math.abs(sx / Math.max(1, X.n)); if (m > dc) dc = m; }
  const rms = Math.sqrt(ss / Math.max(1, cnt));
  // dcDb: the largest DC offset of any channel (dBFS) – one reason for the clean-up high-pass (pro review PRO-05)
  return { peakDb: 20 * mlog10(pk + 1e-20), rmsDb: 20 * mlog10(rms + 1e-20), crestDb: 20 * mlog10((pk + 1e-20) / (rms + 1e-20)), dcDb: 20 * mlog10(dc + 1e-20), peak: pk };
}

// Min/max waveform columns for drawing.
export function waveformPeaks(channels, cols = 1200) { return waveformPeaksS(memCtx(), asArr(channels), cols); }
export function waveformPeaksS(ctx, CH, cols = 1200) {
  const n = CH[0].n, mins = new Float32Array(cols), maxs = new Float32Array(cols);
  for (let c = 0; c < cols; c++) {
    const a = Math.floor(c * n / cols), b = Math.max(a + 1, Math.floor((c + 1) * n / cols));
    let lo = 0, hi = 0;
    for (const X of CH) { const x = X.read(Math.min(a, n), Math.min(b, n)); for (let i = 0; i < x.length; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; } }
    mins[c] = lo; maxs[c] = hi;
  }
  return { mins, maxs };
}

// Clipping, DC offset and edge silence (rewritten after the third review, 2026-11-30).
// A hard clip shows up as a run of EXACTLY equal samples at the file's own peak (a flat top). The run must be at least
// 3 samples at 44.1/48 kHz and proportionally longer at higher rates (6 at 96 kHz, 12 at 192 kHz), and the waveform must
// step onto the plateau: the neighbour before or after it is at least 0.1 % (-60 dB) below the plateau. A smooth low crest
// (an 808 or a 30-50 Hz sine) never forms such a run; in a 16-bit file it can repeat one value for 2-4 samples, but its
// neighbours sit within a few LSB, so it is not counted. (The old test - 3 samples within 0.05 % of the peak - read a
// clean 808 loop as 240 clips a minute.)
// Samples above full scale (overs) are counted per minute but do NOT mark a file as clipped: a decoded fixed-point file
// cannot exceed 1.0, so overs come from float files (intact audio above 0 dBFS) or lossy decoders; neither has lost
// anything in the file we were given.
// topSpreadDb: how far the loudest 10 ms peak stands above the 99th percentile of 10 ms peaks. An unprocessed mix has
// a few dB there; a source whose loud passages already went through a limiter has a flat top (< 0.3 dB).
export function clipStats(channels, fs, peak) { return clipStatsS(memCtx(), asArr(channels), fs, peak); }
export function clipStatsS(ctx, CH, fs, peak) {
  const n = CH[0].n, BL = ctx.BL;
  let pk = peak ?? 0;
  if (peak === undefined) for (const X of CH) for (let s = 0; s < n; s += BL) { const x = X.read(s, Math.min(n, s + BL)); for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > pk) pk = a; } }
  let runs = 0, runSamples = 0, overs = 0;
  const lvl = pk * 0.9995, hot = pk >= 0.89;          // only near full scale (> -1 dBFS) counts as clipping
  const minRun = Math.max(3, Math.round(fs / 16000));
  const h10 = Math.max(1, Math.round(fs * 0.01)), nb = Math.ceil(n / h10), blk = new Float32Array(nb);
  const dc = [];
  for (const X of CH) {
    // run state carried across blocks: start index, its value (x[start]) and |x[start - 1]|
    let sum = 0, start = -1, sv = 0, sb = 0, prevAbs = 0;
    // a run [start, i) of identical values at or above lvl ends at i (cur = x[i]): count it when long enough and stepped onto
    const close = (i, cur) => {
      const len = i - start, v = sv < 0 ? -sv : sv;
      if (len >= minRun) {
        const before = start > 0 ? v - sb : 0, after = i < n ? v - (cur < 0 ? -cur : cur) : 0;
        if (Math.max(before, after) > 1e-3 * v) { runs++; runSamples += len; }
      }
      start = -1;
    };
    for (let s0 = 0; s0 < n; s0 += BL) {
      const e0 = Math.min(n, s0 + BL), x = X.read(s0, e0);
      let i = s0;
      while (i < e0) {
        const b = Math.floor(i / h10), e = Math.min(e0, (b + 1) * h10);
        let m = blk[b];
        for (; i < e; i++) {
          const v = x[i - s0], a = v < 0 ? -v : v; sum += v;
          if (a > m) m = a;
          if (a > 1.0001) overs++;
          if (start >= 0 && v !== sv) close(i, v);
          if (start < 0 && hot && a >= lvl) { start = i; sv = v; sb = prevAbs; }
          prevAbs = a;
        }
        blk[b] = m;
      }
    }
    if (start >= 0) close(n, 0);
    dc.push(sum / Math.max(1, n));
  }
  const minutes = n / fs / 60;
  const act = Array.from(blk).filter(v => v > 1e-5).sort((a, b) => a - b);
  const topSpreadDb = act.length >= 100 ? 20 * mlog10(act[act.length - 1] / act[Math.floor(act.length * 0.99)]) : null;
  // leading / trailing silence (below -60 dBFS)
  const thr = 0.001; let lead = 0, trail = 0;
  outer: for (let s0 = 0; s0 < n; s0 += BL) { const e0 = Math.min(n, s0 + BL), xs = CH.map(X => X.read(s0, e0)); for (let i = 0; i < e0 - s0; i++) { for (const x of xs) if (Math.abs(x[i]) > thr) break outer; lead++; } }
  outer2: for (let e0 = n; e0 > 0; e0 -= Math.min(BL, e0)) { const s0 = Math.max(0, e0 - BL), xs = CH.map(X => X.read(s0, e0)); for (let i = e0 - s0 - 1; i >= 0; i--) { for (const x of xs) if (Math.abs(x[i]) > thr) break outer2; trail++; } }
  const per = Math.max(1 / 60, minutes);
  return { clipRuns: runs, clipSamples: runSamples, clipPerMin: runs / per, overs, oversPerMin: overs / per, topSpreadDb, dcDb: Math.max(...dc.map(v => 20 * mlog10(Math.abs(v) + 1e-12))),
    leadSec: lead / fs, trailSec: trail / fs };
}
