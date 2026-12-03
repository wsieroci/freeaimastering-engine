// Start and end of a song (musician score M5, 2026-12-01): silence detection, trimming and fades.
// Distributors reject or flag long silence at the start or end; the mix check warns about it, and the studio and the album
// tool trim it (on by default when there is more than 1 s at the start or 3 s at the end).
import { mcos, mpow } from './m.js';
export const SILENCE_DB = -60, KEEP_HEAD = 0.2, KEEP_TAIL = 0.5, AUTO_HEAD = 1, AUTO_TAIL = 3;

// Leading / trailing silence in samples: everything before the first and after the last 10 ms block whose sample peak
// reaches SILENCE_DB (dBFS) on any channel.
export function findSilence(channels, fs, thrDb = SILENCE_DB) {
  const n = channels[0].length, thr = mpow(10, thrDb / 20), B = Math.max(1, Math.round(fs * 0.01));
  const loud = i => { for (const x of channels) { const e = Math.min(n, i + B); for (let j = i; j < e; j++) if (x[j] > thr || x[j] < -thr) return true; } return false; };
  let a = 0; while (a < n && !loud(a)) a += B;
  if (a >= n) return { head: n, tail: 0, n, silent: true };
  let b = Math.floor((n - 1) / B) * B; while (b > a && !loud(b)) b -= B;
  const end = Math.min(n, b + B);
  return { head: a, tail: n - end, n, silent: false };
}

// Default: trim when there is more than 1 s of silence at the start or 3 s at the end.
export function trimDefault(sil, fs) { return !sil.silent && (sil.head > AUTO_HEAD * fs || sil.tail > AUTO_TAIL * fs); }

// Region kept when trimming: 0.2 s of the silence before the first sound, 0.5 s after the last.
export function trimRegion(sil, fs, on) {
  if (!on || sil.silent) return { start: 0, len: sil.n };
  const start = Math.max(0, sil.head - Math.round(KEEP_HEAD * fs)), end = Math.min(sil.n, sil.n - sil.tail + Math.round(KEEP_TAIL * fs));
  return { start, len: Math.max(1, end - start) };
}

// Raised-cosine fades in place (seconds; 0 = none). Applied to the finished master, so no stage reacts to the fade.
export function applyFades(channels, fs, fadeIn = 0, fadeOut = 0) {
  const n = channels[0].length, fi = Math.min(n, Math.round(Math.max(0, fadeIn) * fs)), fo = Math.min(n, Math.round(Math.max(0, fadeOut) * fs));
  for (const x of channels) {
    for (let i = 0; i < fi; i++) x[i] *= 0.5 - 0.5 * mcos(Math.PI * i / fi);
    for (let i = 0; i < fo; i++) x[n - 1 - i] *= 0.5 - 0.5 * mcos(Math.PI * i / fo);
  }
  return channels;
}
