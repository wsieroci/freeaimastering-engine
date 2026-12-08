// A deterministic 20-second demo mix (own synthesis, no samples): drums, bass, pad chords and a pluck melody.
// Deliberately "unmastered": quiet (about -21 LUFS), a little muddy and bass-heavy, peaks around -6 dBFS.
// R12-17 (2026-12-07, owner OK to change this file): the low end is lighter than before (kick 58 Hz body with a 0.1 s tail instead of
// 48 Hz / 0.16 s, bass roots kept at E1 41 Hz or above, a 50 Hz high-pass on the bass, the 240 Hz "mud" bump 4 instead of 5 dB). Before,
// sub and bass sat so far above released tracks that the master could only fix part of it and the release check ended with
// "Only you can fix this in the mix" on our own demo. Now the four tone ranges are still off before (the master has clear work to do)
// and inside the range after the default master (balanced, auto genre): 6 of 6. Harness: ~/Downloads/claude/freeaimastering/demo-fix/check.mjs
import { mexp, mpow, msin, mtanh } from './m.js';
import { rng } from './wav.js';
import { biquad, applyCascade } from './filters.js';

export function demoSong(fs = 44100, seconds = 20) {
  const n = Math.round(fs * seconds), L = new Float32Array(n), R = new Float32Array(n), r = rng(42);
  const bpm = 92, beat = 60 / bpm, bar = 4 * beat;
  const chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];          // Am F C G (MIDI)
  const hzOf = m => 440 * mpow(2, (m - 69) / 12);
  const add = (buf, at, x, g) => { const s = Math.round(at * fs); for (let i = 0; i < x.length && s + i < n; i++) buf[s + i] += x[i] * g; };
  const kick = (() => { const m = Math.round(0.4 * fs), x = new Float32Array(m); let ph = 0; for (let i = 0; i < m; i++) { const t = i / fs; ph += 2 * Math.PI * (58 + 120 * mexp(-t / 0.035)) / fs; x[i] = msin(ph) * mexp(-t / 0.1) * Math.min(1, t / 0.002); } return x; })();
  const snare = (() => { const m = Math.round(0.25 * fs), x = new Float32Array(m); for (let i = 0; i < m; i++) { const t = i / fs; x[i] = ((r() * 2 - 1) * 0.55 * mexp(-t / 0.07) + 0.5 * msin(2 * Math.PI * 185 * t) * mexp(-t / 0.04)); } return applyCascade(x, [biquad('highpass', fs, 180, 0, 0.7), biquad('lowpass', fs, 6500, 0, 0.7)]); })();
  const hat = (() => { const m = Math.round(0.06 * fs), x = new Float32Array(m); for (let i = 0; i < m; i++) x[i] = (r() * 2 - 1) * mexp(-i / fs / 0.015); return applyCascade(x, [biquad('highpass', fs, 7000, 0, 0.7), biquad('lowpass', fs, 13000, 0, 0.7)]); })();
  const bars = Math.ceil(seconds / bar);
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar, ch = chords[b % 4], full = b >= 2;
    for (let q = 0; q < 4; q++) {
      if (q === 0 || q === 2 || (q === 3 && b % 2)) add(L, t0 + q * beat, kick, 0.34), add(R, t0 + q * beat, kick, 0.34);
      if (full && (q === 1 || q === 3)) add(L, t0 + q * beat, snare, 0.32), add(R, t0 + q * beat, snare, 0.36);
      for (let e = 0; e < 2; e++) if (full || q > 1) { add(L, t0 + q * beat + e * beat / 2, hat, e ? 0.012 : 0.02); add(R, t0 + q * beat + e * beat / 2, hat, e ? 0.018 : 0.014); }
    }
    // bass: root, filtered saw, 8th-note pulse
    const root = (h => (h < 41 ? 2 * h : h))(hzOf(ch[0] - 24)), bl = Math.round(beat / 2 * fs);
    for (let e = 0; e < 8; e++) {
      const x = new Float32Array(bl);
      for (let i = 0; i < bl; i++) { const t = i / fs, ph = (root * t) % 1; x[i] = (2 * ph - 1) * mexp(-t / 0.35) * Math.min(1, t / 0.004); }
      const y = applyCascade(x, [biquad('highpass', fs, 50, 0, 0.7), biquad('lowpass', fs, 260, 0, 0.9), biquad('peak', fs, 240, 4, 1)]);   // the "mud"
      add(L, t0 + e * beat / 2, y, 0.17); add(R, t0 + e * beat / 2, y, 0.17);
    }
    // pad: detuned saws, slow attack, slightly wide
    const pl = Math.round(bar * fs), pad = new Float32Array(pl), pad2 = new Float32Array(pl);
    for (const m of ch) for (const [det, buf] of [[0.997, pad], [1.003, pad2]]) { const f = hzOf(m) * det; for (let i = 0; i < pl; i++) { const t = i / fs; buf[i] += (2 * ((f * t) % 1) - 1) * Math.min(1, t / 0.4) * Math.min(1, (pl - i) / fs / 0.1); } }
    const lp = [biquad('lowpass', fs, 3000, 0, 0.7)];
    add(L, t0, applyCascade(pad, lp), 0.05); add(R, t0, applyCascade(pad2, lp), 0.05);
    // pluck melody from bar 3
    if (full) {
      const seq = [0, 2, 1, 2, 0, 1, 2, 1];
      for (let k = 0; k < 8; k++) {
        const f = hzOf(ch[seq[k]] + 12), m = Math.round(beat / 2 * fs), x = new Float32Array(m);
        for (let i = 0; i < m; i++) { const t = i / fs; x[i] = mtanh(2.5 * msin(2 * Math.PI * f * t)) * mexp(-t / 0.18); }
        add(L, t0 + k * beat / 2, x, 0.09); add(R, t0 + k * beat / 2 + 0.012, x, 0.12);
      }
    }
  }
  // fade out last second
  for (let i = Math.max(0, n - fs); i < n; i++) { const g = (n - i) / fs; L[i] *= g; R[i] *= g; }
  let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  const s = 0.5 / pk; for (let i = 0; i < n; i++) { L[i] *= s; R[i] *= s; }
  return [L, R];
}
