// Loudness per ITU-R BS.1770-4 / EBU R128 and EBU Tech 3342 (LRA). K-weighting coefficients are designed for any
// sample rate with the same formulas pyloudnorm uses (high shelf +4 dB @ 1500 Hz Q 0.7071, high-pass 38 Hz Q 0.5).
import { mcos, mlog10, mpow, msin } from './m.js';

export function kWeighting(fs) {
  const shelf = (() => {
    const G = 4.0, Q = 1 / Math.sqrt(2), fc = 1500.0;
    const A = mpow(10, G / 40), w0 = 2 * Math.PI * fc / fs, al = msin(w0) / (2 * Q), c = mcos(w0), r = 2 * Math.sqrt(A) * al;
    const b0 = A * ((A + 1) + (A - 1) * c + r), b1 = -2 * A * ((A - 1) + (A + 1) * c), b2 = A * ((A + 1) + (A - 1) * c - r);
    const a0 = (A + 1) - (A - 1) * c + r, a1 = 2 * ((A - 1) - (A + 1) * c), a2 = (A + 1) - (A - 1) * c - r;
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  })();
  const hp = (() => {
    const Q = 0.5, fc = 38.0, w0 = 2 * Math.PI * fc / fs, al = msin(w0) / (2 * Q), c = mcos(w0);
    const b0 = (1 + c) / 2, b1 = -(1 + c), b2 = (1 + c) / 2, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  })();
  return [shelf, hp];
}

// Sum of squared K-weighted samples per 100 ms hop (exact integer hop at all common rates). Returns {sums, hop}.
// Mono input counts twice (dual mono, see below).
export function hopEnergies(channels, fs) {
  const hop = Math.round(fs * 0.1), n = channels[0].length, nh = Math.ceil(n / hop);
  const sums = new Float64Array(nh);
  const [a, b] = kWeighting(fs);
  for (const x of channels) {
    // two biquads inline (transposed direct form II), energy summed per 100 ms hop; no output buffer needed
    let z1a = 0, z2a = 0, z1b = 0, z2b = 0;
    for (let h = 0; h < nh; h++) {
      let s = 0; const e = Math.min(n, (h + 1) * hop);
      for (let i = h * hop; i < e; i++) {
        const v = x[i];
        const y1 = a[0] * v + z1a; z1a = a[1] * v - a[3] * y1 + z2a; z2a = a[2] * v - a[4] * y1;
        const y2 = b[0] * y1 + z1b; z1b = b[1] * y1 - b[3] * y2 + z2b; z2b = b[2] * y1 - b[4] * y2;
        s += y2 * y2;
      }
      sums[h] += s;
    }
  }
  // a mono file is measured as dual mono (+3.01 LU): that is how stereo systems and streaming services play it, and
  // how they measure it after the mono-to-stereo upmix (one channel alone would read 3 LU low)
  if (channels.length === 1) for (let h = 0; h < nh; h++) sums[h] *= 2;
  return { sums, hop, n };
}

// K-weighted energy per sample, summed over channels (mono counts twice, as in hopEnergies), written into out.
// The final limiter's gain search uses it: its gain changes slowly against the K-filter's memory, so the loudness of
// x·g·s is the integrated loudness of the hops of e·(g·s)² to within about 0.01 LU (the result is measured exactly after).
export function kEnergy(channels, fs, out) {
  const n = channels[0].length, [a, b] = kWeighting(fs), w = channels.length === 1 ? 2 : 1;
  out.fill(0, 0, n);
  for (const x of channels) {
    let z1a = 0, z2a = 0, z1b = 0, z2b = 0;
    for (let i = 0; i < n; i++) {
      const v = x[i];
      const y1 = a[0] * v + z1a; z1a = a[1] * v - a[3] * y1 + z2a; z2a = a[2] * v - a[4] * y1;
      const y2 = b[0] * y1 + z1b; z1b = b[1] * y1 - b[3] * y2 + z2b; z2b = b[2] * y1 - b[4] * y2;
      out[i] += w * y2 * y2;
    }
  }
  return out;
}
// Hop energies of e·(g·s[i])² (see kEnergy), in the format integratedFromHops takes.
export function hopEnergiesGained(e, s, g, fs, n = e.length) {
  const hop = Math.round(fs * 0.1), nh = Math.ceil(n / hop), sums = new Float64Array(nh), g2 = g * g;
  for (let h = 0; h < nh; h++) { let acc = 0; const end = Math.min(n, (h + 1) * hop); for (let i = h * hop; i < end; i++) { const v = s[i]; acc += e[i] * v * v; } sums[h] = acc * g2; }
  return { sums, hop, n };
}

const LK = e => -0.691 + 10 * mlog10(e);

// Integrated loudness from hop energies (400 ms blocks, 75 % overlap, absolute gate -70 LUFS, relative gate -10 LU),
// block count and edge handling identical to pyloudnorm.
export function integratedFromHops({ sums, hop, n }, fs) {
  const T = n / fs, nb = Math.round((T - 0.4) / 0.1) + 1;
  if (nb < 1 || T < 0.4) return -Infinity;
  const blk = new Float64Array(nb), bl = 4 * hop;
  for (let j = 0; j < nb; j++) { let s = 0; for (let k = 0; k < 4; k++) s += sums[j + k] || 0; blk[j] = s / bl; }
  let acc = 0, cnt = 0;
  for (let j = 0; j < nb; j++) if (LK(blk[j]) >= -70) { acc += blk[j]; cnt++; }
  if (!cnt) return -Infinity;
  const gr = LK(acc / cnt) - 10;
  acc = 0; cnt = 0;
  for (let j = 0; j < nb; j++) { const l = LK(blk[j]); if (l > gr && l > -70) { acc += blk[j]; cnt++; } }
  return cnt ? LK(acc / cnt) : -Infinity;
}

// Short-term loudness (3 s window) every 100 ms.
export function shortTermFromHops({ sums, hop, n }) {
  const nh = sums.length, out = [];
  if (nh < 30) { let s = 0; for (const v of sums) s += v; return [LK(s / n)]; }
  let s = 0; for (let k = 0; k < 30; k++) s += sums[k];
  out.push(LK(s / (30 * hop)));
  for (let k = 30; k < nh; k++) { s += sums[k] - sums[k - 30]; out.push(LK(Math.max(s, 0) / (30 * hop))); }
  return out;
}

// Loudness range per EBU Tech 3342: short-term values, abs gate -70, relative gate -20 LU, P95 - P10.
export function lraFromShortTerm(st) {
  const g = st.filter(v => v > -70);
  if (g.length < 2) return 0;
  const mean = LK(g.reduce((a, v) => a + mpow(10, (v + 0.691) / 10), 0) / g.length);
  const r = g.filter(v => v >= mean - 20).sort((a, b) => a - b);
  if (r.length < 2) return 0;
  const pct = p => { const x = (r.length - 1) * p, i = Math.floor(x), f = x - i; return r[i] + ((r[i + 1] ?? r[i]) - r[i]) * f; };
  return pct(0.95) - pct(0.10);
}

export function measureLoudness(channels, fs) {
  const h = hopEnergies(channels, fs);
  const st = shortTermFromHops(h);
  let mMax = -Infinity;
  for (let j = 0; j + 4 <= h.sums.length; j++) { const v = LK((h.sums[j] + h.sums[j + 1] + h.sums[j + 2] + h.sums[j + 3]) / (4 * h.hop)); if (v > mMax) mMax = v; }
  return { integrated: integratedFromHops(h, fs), lra: lraFromShortTerm(st), shortTerm: st, momentaryMax: mMax, shortTermMax: Math.max(...st) };
}
