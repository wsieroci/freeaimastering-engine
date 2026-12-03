// True peak per ITU-R BS.1770-4 Annex 2: 4x oversampling with a polyphase interpolator (Kaiser-windowed sinc).
import { mlog10, mpow, msin } from './m.js';
function besselI0(x) { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; } return s; }

const CACHE = {};
// Coefficients for the 3 fractional phases (1/4, 2/4, 3/4). Phase 0 is the sample itself.
export function tpPhases(taps = 24, beta = 7.5) {
  const key = taps + ':' + beta;
  if (CACHE[key]) return CACHE[key];
  const half = taps / 2, ph = [];
  for (let p = 1; p < 4; p++) {
    const c = new Float64Array(taps); let sum = 0;
    for (let k = 0; k < taps; k++) {
      const j = k - half + 1, u = p / 4 - j;           // sample offset j in [-half+1, half]
      const sinc = msin(Math.PI * u) / (Math.PI * u);
      const r = u / (half + 0.25);
      const w = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / besselI0(beta);
      c[k] = sinc * w; sum += c[k];
    }
    for (let k = 0; k < taps; k++) c[k] /= sum;
    ph.push(c);
  }
  return (CACHE[key] = { ph, half, taps });
}

// Max |interpolated value| strictly between sample i and i+1, for one channel, written as max into q.
// Where both neighbours are below `floor`, the interpolation is skipped and the larger neighbour is used: a
// band-limited signal does not overshoot its neighbouring samples by the margin callers leave above `floor`.
function interMax(x, q, taps, beta, floor = 0) {
  const { ph, half } = tpPhases(taps, beta), n = x.length;
  const [c1, c2, c3] = ph;
  for (let i = 0; i < n; i++) {
    const a0 = x[i] < 0 ? -x[i] : x[i], a1 = i + 1 < n ? (x[i + 1] < 0 ? -x[i + 1] : x[i + 1]) : 0;
    if (a0 < floor && a1 < floor) { const m = a0 > a1 ? a0 : a1; if (m > q[i]) q[i] = m; continue; }
    let a = 0, b = 0, c = 0;
    const lo = i - half + 1;
    if (lo >= 0 && lo + taps <= n) {
      for (let k = 0; k < taps; k++) { const v = x[lo + k]; a += c1[k] * v; b += c2[k] * v; c += c3[k] * v; }
    } else {
      for (let k = 0; k < taps; k++) { const idx = lo + k; if (idx < 0 || idx >= n) continue; const v = x[idx]; a += c1[k] * v; b += c2[k] * v; c += c3[k] * v; }
    }
    const m = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    if (m > q[i]) q[i] = m;
  }
}

// Per-sample peak envelope including inter-sample peaks on both sides, max over channels.
export function peakEnvelope(channels, taps = 16, beta = 7, floor = 0) {
  const n = channels[0].length, q = new Float32Array(n);
  for (const x of channels) interMax(x, q, taps, beta, floor);
  // in place: p[i] = max(q[i-1], q[i], |x[i]|)
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const qi = q[i]; let m = qi > prev ? qi : prev;
    for (const x of channels) { const a = Math.abs(x[i]); if (a > m) m = a; }
    q[i] = m; prev = qi;
  }
  return q;
}

export function samplePeak(channels) { let m = 0; for (const x of channels) for (let i = 0; i < x.length; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > m) m = a; } return m; }

// True peak (linear). Interpolates only around samples within 6 dB of the sample peak: an inter-sample peak can
// only set the maximum where neighbouring samples are already close to it.
export function truePeak(channels, taps = 24, beta = 7.5, knownSamplePeak) {
  const sp = knownSamplePeak ?? samplePeak(channels), n = channels[0].length, SEG = 1 << 16, q = new Float32Array(SEG + 2 * taps);
  let m = sp;
  for (const x of channels) {
    // segments with `taps` samples of real context on both sides; only the interior results are used
    for (let s = 0; s < n; s += SEG) {
      const a = Math.max(0, s - taps), e = Math.min(n, s + SEG + taps);
      const seg = x.subarray(a, e), qq = q.length >= seg.length ? q.subarray(0, seg.length).fill(0) : new Float32Array(seg.length);
      interMax(seg, qq, taps, beta, sp * 0.5);
      const i0 = s - a, i1 = Math.min(seg.length, i0 + SEG);
      for (let i = i0; i < i1; i++) if (qq[i] > m) m = qq[i];
    }
  }
  return m;
}
// True peak of a limiter output, interpolating only where it can matter. est[i] is an upper estimate of the output's
// peak around sample i (the limiter's own inter-sample envelope times its gain); samples whose estimate (and the next
// one's) stays more than `marginDb` under `thr` cannot set a peak above thr and are only read as samples. If nothing
// reaches the screen the full meter runs, so the result equals truePeak() wherever it matters for the ceiling check.
export function truePeakNear(channels, est, thr, marginDb = 1, taps = 24, beta = 7.5) {
  const { ph, half } = tpPhases(taps, beta), [c1, c2, c3] = ph, n = channels[0].length, lim = thr * mpow(10, -marginDb / 20);
  let m = samplePeak(channels), hit = false;
  for (const x of channels) for (let i = 0; i < n; i++) {
    if (est[i] < lim && (i + 1 >= n || est[i + 1] < lim)) continue;
    hit = true;
    let a = 0, b = 0, c = 0; const lo = i - half + 1;
    for (let k = 0; k < taps; k++) { const idx = lo + k; if (idx < 0 || idx >= n) continue; const v = x[idx]; a += c1[k] * v; b += c2[k] * v; c += c3[k] * v; }
    const q = Math.max(Math.abs(a), Math.abs(b), Math.abs(c)); if (q > m) m = q;
  }
  return hit ? m : truePeak(channels, taps, beta);
}
export const toDb = v => (v > 0 ? 20 * mlog10(v) : -Infinity);
