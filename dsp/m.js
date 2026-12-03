// Deterministic elementary functions for the engine (2026-12-03, pro review PRO-09). Math.exp, Math.log, Math.sin … are
// "implementation-approximated" in JavaScript: Chrome 158 and Node 22-26 differ in the last bit, which flipped 1-LSB
// rounding on a few dozen samples of a 24-bit master between the browser and the command-line tool. These versions use
// only + - * / (exact IEEE 754 everywhere), Math.round/floor/abs/sqrt and bit access, so every JavaScript engine computes
// the same bits. Accuracy about 1 ulp. The algorithms and coefficients of mexp, mlog, ksin and kcos follow fdlibm, whose notice is:
//   Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//   Developed at SunSoft, a Sun Microsystems, Inc. business.
//   Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice is preserved.
const M_F = new Float64Array(1), M_U = new Uint32Array(M_F.buffer);   // little-endian: M_U[1] = high word
const M_P2 = new Float64Array(2046);                                  // 2^k for k = -1022 … 1023, exact
{ M_P2[1022] = 1; for (let k = 1023; k < 2046; k++) M_P2[k] = M_P2[k - 1] * 2; for (let k = 1021; k >= 0; k--) M_P2[k] = M_P2[k + 1] * 0.5; }
const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;
function scalbn(y, k) {
  if (k > 1023) return y * M_P2[2045] * M_P2[1022 + Math.min(1023, k - 1023)];
  if (k < -1022) return y * M_P2[0] * M_P2[Math.max(0, 1022 + k + 1022)];
  return y * M_P2[k + 1022];
}
export function mexp(x) {
  if (x !== x) return x;
  if (x > 709.782712893384) return Infinity;
  if (x < -745.1332191019411) return 0;
  const k = Math.round(x * INV_LN2), hi = x - k * LN2_HI, lo = k * LN2_LO, r = hi - lo, t = r * r;
  const c = r - t * (1.66666666666666019037e-01 + t * (-2.77777777770155933842e-03 + t * (6.61375632143793436117e-05 + t * (-1.65339022054652515390e-06 + t * 4.13813679705723846039e-08))));
  return scalbn(1 - ((lo - (r * c) / (2 - c)) - hi), k);
}
export function mlog(x) {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return x;
  M_F[0] = x; let hx = M_U[1], k = 0;
  if (hx < 0x00100000) { k = -54; M_F[0] = x * 18014398509481984; hx = M_U[1]; }   // subnormal: scale by 2^54
  k += (hx >>> 20) - 1023; hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000;
  M_U[1] = hx | (i ^ 0x3ff00000); k += i >>> 20;
  const f = M_F[0] - 1, s = f / (2 + f), z = s * s, w = z * z;
  const R = z * (6.666666666666735130e-01 + w * (2.857142874366239149e-01 + w * (1.818357216161805012e-01 + w * 1.479819860511658591e-01)))
    + w * (3.999999999940941908e-01 + w * (2.222219843214978396e-01 + w * 1.531383769920937332e-01));
  const hfsq = 0.5 * f * f;
  return k * LN2_HI - ((hfsq - (s * (hfsq + R) + k * LN2_LO)) - f);
}
export const mlog10 = x => mlog(x) * 0.43429448190325176;
export const mlog2 = x => mlog(x) * INV_LN2;
export function mpow(a, b) {
  if (b === 0) return 1;
  if (Number.isInteger(b) && Math.abs(b) <= 64) {   // exact for small integer powers (2^k sizes, squares)
    let r = 1, p = a, e = Math.abs(b);
    while (e) { if (e & 1) r *= p; p *= p; e >>>= 1; }
    return b < 0 ? 1 / r : r;
  }
  if (a > 0) return mexp(b * mlog(a));
  if (a === 0) return b > 0 ? 0 : Infinity;
  return NaN;   // negative base, non-integer exponent
}
const INV_PIO2 = 6.36619772367581382433e-01, PIO2_1 = 1.57079632673412561417e+00, PIO2_2 = 6.07710050630396597660e-11, PIO2_3 = 2.02226624871116645580e-21;
function ksin(x) { const z = x * x; return x + x * z * (-1.66666666666666324348e-01 + z * (8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04 + z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10))))); }
function kcos(x) { const z = x * x; return 1 - 0.5 * z + z * z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05 + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11))))); }
function quadrant(x) { const n = Math.round(x * INV_PIO2); return [((x - n * PIO2_1) - n * PIO2_2) - n * PIO2_3, ((n % 4) + 4) % 4]; }
export function msin(x) {
  if (!Number.isFinite(x)) return NaN;
  if (Math.abs(x) < 0.7853981633974483) return ksin(x);
  const [r, q] = quadrant(x);
  return q === 0 ? ksin(r) : q === 1 ? kcos(r) : q === 2 ? -ksin(r) : -kcos(r);
}
export function mcos(x) {
  if (!Number.isFinite(x)) return NaN;
  if (Math.abs(x) < 0.7853981633974483) return kcos(x);
  const [r, q] = quadrant(x);
  return q === 0 ? kcos(r) : q === 1 ? -ksin(r) : q === 2 ? -kcos(r) : ksin(r);
}
export function mtanh(x) {
  const a = Math.abs(x);
  if (a > 22) return x < 0 ? -1 : 1;
  if (a < 1e-4) return x - x * x * x / 3;
  const e = mexp(-2 * a), t = (1 - e) / (1 + e);
  return x < 0 ? -t : t;
}
