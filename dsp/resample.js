// High-quality sample-rate conversion (our own code): rational polyphase resampler with a Kaiser-windowed sinc.
// Used for the 44.1 kHz / 16-bit "distributor" export, for MP3 from 88.2/96 kHz masters and for albums with mixed rates.
// Design target (tests/resample.test.mjs): passband flat within 0.01 dB to 20 kHz (or 0.4535 x the lower rate), aliasing
// and imaging at least 110 dB down. The filter is computed in double precision; the output is Float32.
import { mpow, msin } from './m.js';

function RS_gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }
function RS_bessel0(x) { let s = 1, t = 1; for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-20 * s) break; } return s; }

// Prototype low-pass at the up-sampled rate L*fsIn. Returns { h (per phase, taps), taps, L, M, fc (Hz) }.
export function resampleDesign(fsIn, fsOut, o = {}) {
  const g = RS_gcd(fsIn, fsOut), L = fsOut / g, M = fsIn / g;
  const lo = Math.min(fsIn, fsOut);
  const pass = Math.min(o.passHz ?? 20000, 0.4535 * lo), stop = lo / 2;      // transition band: pass .. Nyquist of the lower rate
  const A = o.attenDb ?? 120, beta = A > 50 ? 0.1102 * (A - 8.7) : 0.5842 * mpow(A - 21, 0.4) + 0.07886 * (A - 21);
  const dw = 2 * Math.PI * (stop - pass) / fsIn;                              // transition width in input-rate radians
  let taps = Math.ceil((A - 8) / (2.285 * dw)) + 1; taps += taps % 2;           // even number of input taps per phase
  const fc = (pass + stop) / 2;                                                // cutoff (-6 dB) in Hz
  const N = taps * L, half = N / 2, h = new Float64Array(N), i0 = RS_bessel0(beta);
  for (let k = 0; k < N; k++) {
    const t = (k - half) / (L * fsIn);                                          // seconds, centred on tap `half`
    const x = 2 * fc * t, sinc = x === 0 ? 1 : msin(Math.PI * x) / (Math.PI * x);
    const r = (k - half) / half, w = Math.abs(r) >= 1 ? 0 : RS_bessel0(beta * Math.sqrt(1 - r * r)) / i0;
    h[k] = 2 * fc / fsIn * sinc * w;                                            // gain L after up-sampling folded in below
  }
  // polyphase split: phase p holds h[p + L*j], j = 0..taps-1; normalise each phase to unity DC gain (exact passband level)
  const ph = [];
  for (let p = 0; p < L; p++) { const c = new Float64Array(taps); let s = 0; for (let j = 0; j < taps; j++) { c[j] = h[p + L * j]; s += c[j]; } for (let j = 0; j < taps; j++) c[j] /= s; ph.push(c); }
  return { ph, taps, L, M, fc, pass, beta };
}

// Resample one channel. Output length = round(n * fsOut / fsIn); delay-compensated (zero-phase alignment).
export function resampleChannel(x, d) {
  const { ph, taps, L, M } = d, n = x.length, outN = Math.round(n * L / M), y = new Float32Array(outN);
  const half = taps * L / 2;
  // y[j] = sum_k h[k] u[jM + half - k], u = x up-sampled by L (zeros between): only k = q + L*i hit samples, where
  // q = (jM + half) mod L, and then u[...] = x[base - i] with base = (jM + half - q) / L
  for (let j = 0; j < outN; j++) {
    const m = j * M + half, q = m % L, base = (m - q) / L, c = ph[q];
    let s = 0;
    if (base - taps + 1 >= 0 && base < n) { for (let i = 0; i < taps; i++) s += c[i] * x[base - i]; }
    else { for (let i = 0; i < taps; i++) { const t = base - i; if (t >= 0 && t < n) s += c[i] * x[t]; } }
    y[j] = s;
  }
  return y;
}

export function resample(channels, fsIn, fsOut, o) {
  if (fsIn === fsOut) return channels.map(c => Float32Array.from(c));
  const d = resampleDesign(fsIn, fsOut, o);
  return channels.map(c => resampleChannel(c, d));
}
