// Biquad design (RBJ Audio EQ Cookbook) and processing. Coefficients normalised by a0: [b0,b1,b2,a1,a2].
import { mcos, mlog10, mpow, msin } from './m.js';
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
  const z1 = new Float64Array(m), z2 = new Float64Array(m);
  const co = cascade.map(c => Float64Array.from(c));
  for (let i = 0; i < n; i++) {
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
  return out;
}

// Zero-phase filtering (forward + backward pass) with simple edge padding. Used for complementary crossovers.
export function filtfilt(x, cascade) {
  const n = x.length, pad = Math.min(n - 1, 4096);
  const buf = new Float32Array(n + 2 * pad);
  for (let i = 0; i < pad; i++) { buf[i] = 2 * x[0] - x[pad - i]; buf[n + pad + i] = 2 * x[n - 1] - x[n - 2 - i]; }
  buf.set(x, pad);
  applyCascade(buf, cascade);
  buf.reverse();
  applyCascade(buf, cascade);
  buf.reverse();
  return buf.subarray(pad, pad + n).slice();
}

// Butterworth 2nd-order low-pass, used twice in filtfilt => zero-phase 4th-order magnitude (-6 dB at fc).
export function lowpassZP(x, fs, fc) {
  return filtfilt(x, [biquad('lowpass', fs, fc, 0, Math.SQRT1_2)]);
}
