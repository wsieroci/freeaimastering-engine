// Biquad design (RBJ Audio EQ Cookbook) and processing. Coefficients normalised by a0: [b0,b1,b2,a1,a2].
import { mcos, mlog10, mpow, msin } from './m.js';
import { MemArr, memCtx, wholeOf } from './arr.js';
export function biquad(type, fs, f0, gainDb = 0, Q = Math.SQRT1_2) {
  const A = mpow(10, gainDb / 40), w0 = 2 * Math.PI * f0 / fs, c = mcos(w0), s = msin(w0), al = s / (2 * Q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'peak') {
    b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A;
  } else if (type === 'lowshelf') {
    const r = 2 * Math.sqrt(A) * al;
    b0 = A * ((A + 1) - (A - 1) * c + r); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - r);
    a0 = (A + 1) + (A - 1) * c + r; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - r;
  } else if (type === 'highshelf') {
    const r = 2 * Math.sqrt(A) * al;
    b0 = A * ((A + 1) + (A - 1) * c + r); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - r);
    a0 = (A + 1) - (A - 1) * c + r; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - r;
  } else if (type === 'highpass') {
    b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
  } else if (type === 'lowpass') {
    b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
  } else throw new Error('unknown filter ' + type);
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

// Magnitude response in dB of one biquad at frequency f.
export function biquadDb(co, fs, f) {
  const w = 2 * Math.PI * f / fs, c1 = mcos(w), s1 = msin(w), c2 = mcos(2 * w), s2 = msin(2 * w);
  const nr = co[0] + co[1] * c1 + co[2] * c2, ni = -(co[1] * s1 + co[2] * s2);
  const dr = 1 + co[3] * c1 + co[4] * c2, di = -(co[3] * s1 + co[4] * s2);
  return 10 * mlog10((nr * nr + ni * ni) / (dr * dr + di * di));
}

// Apply a cascade of biquads to x (Float32Array) -> out (may be x). Transposed direct form II, double state.
export function applyCascade(x, cascade, out = x) {
  const n = x.length, m = cascade.length;
  if (!m) { if (out !== x) out.set(x); return out; }
  const st = cascadeState(cascade);
  runCascade(st, x, out, 0, n, 1);
  return out;
}
// filter state of a cascade (coefficients + memory), carried from block to block by the block renderer
export function cascadeState(cascade) { const m = cascade.length; return { m, co: cascade.map(c => Float64Array.from(c)), z1: new Float64Array(m), z2: new Float64Array(m) }; }
// run samples x[i] for i = a, a+d, ... (d = 1 forward, -1 backward, b excluded) through the cascade into out[i]
export function runCascade(st, x, out, a, b, d) {
  const { m, co, z1, z2 } = st;
  for (let i = a; i !== b; i += d) {
    let v = x[i];
    for (let k = 0; k < m; k++) {
      const c = co[k];
      const y = c[0] * v + z1[k];
      z1[k] = c[1] * v - c[3] * y + z2[k];
      z2[k] = c[2] * v - c[4] * y;
      v = y;
    }
    out[i] = v;
  }
}
// applyCascade over a renderer array (arr.js) X -> Y (may be X), block by block
export function applyCascadeS(ctx, X, cascade, Y = X) {
  const n = X.n;
  if (!cascade.length) { if (Y !== X) for (let s = 0; s < n; s += ctx.BL) { const e = Math.min(n, s + ctx.BL); Y.write(s, X.read(s, e)); } return Y; }
  const st = cascadeState(cascade);
  for (let s = 0; s < n; s += ctx.BL) {
    const e = Math.min(n, s + ctx.BL), x = X.read(s, e), out = Y === X ? x : Y.buf(s, e);
    runCascade(st, x, out, 0, e - s, 1);
    Y.write(s, out);
  }
  return Y;
}

// Zero-phase filtering (forward + backward pass) with simple edge padding. Used for complementary crossovers.
export function filtfilt(x, cascade) { return wholeOf(filtfiltS(memCtx(), new MemArr(x), cascade)); }
// The same over a renderer array: the padded signal is filtered forward into a scratch array, then backward block by block
// from the end (the backward pass of the front padding is not needed: its output is dropped). Returns a new array.
export function filtfiltS(ctx, X, cascade) {
  const n = X.n, pad = Math.min(n - 1, 4096), N2 = n + 2 * pad, BL = ctx.BL;
  const head = X.read(0, Math.min(n, pad + 1)).slice(), tail = X.read(Math.max(0, n - 1 - pad), n).slice(), t0 = Math.max(0, n - 1 - pad);
  const x0 = head[0], xl = tail[tail.length - 1];
  const T = ctx.alloc(N2), fw = cascadeState(cascade);
  for (let s = 0; s < N2; s += BL) {
    const e = Math.min(N2, s + BL), b = T.buf(s, e);
    // padded signal: 2 x[0] - x[pad - i] before, x, 2 x[n-1] - x[n-2-i] after (Float32 like the original buffer)
    for (let p = s; p < Math.min(e, pad); p++) b[p - s] = 2 * x0 - head[pad - p];
    const a1 = Math.max(s, pad), b1 = Math.min(e, pad + n);
    if (b1 > a1) b.set(X.read(a1 - pad, b1 - pad), a1 - s);
    for (let p = Math.max(s, pad + n); p < e; p++) b[p - s] = 2 * xl - tail[n - 2 - (p - pad - n) - t0];
    runCascade(fw, b, b, 0, e - s, 1);
    T.write(s, b);
  }
  const O = ctx.alloc(n), bw = cascadeState(cascade);
  for (let e = N2; e > pad; e -= Math.min(BL, e - pad)) {
    const s = Math.max(pad, e - BL), v = T.read(s, e), o = O.buf(s - pad, e - pad);
    runCascade(bw, v, o, e - s - 1, -1, -1);
    O.write(s - pad, o);
  }
  T.free();
  return O;
}

// Butterworth 2nd-order low-pass, used twice in filtfilt => zero-phase 4th-order magnitude (-6 dB at fc).
export function lowpassZP(x, fs, fc) {
  return filtfilt(x, [biquad('lowpass', fs, fc, 0, Math.SQRT1_2)]);
}
export function lowpassZPS(ctx, X, fs, fc) { return filtfiltS(ctx, X, [biquad('lowpass', fs, fc, 0, Math.SQRT1_2)]); }
