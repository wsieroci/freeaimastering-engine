"""Synthesise test mixes (drums, bass, pads, lead) with known tonal/loudness problems. Own synthesis = no licence issues.
usage: python gen.py OUTDIR   (needs numpy, scipy, soundfile)"""
import sys, os, numpy as np, soundfile as sf
from scipy import signal

OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
RNG = np.random.default_rng(7)

def env(n, a, d, fs):
    t = np.arange(n) / fs
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-t / d)

def kick(fs):
    n = int(0.45 * fs); t = np.arange(n) / fs
    f = 45 + 110 * np.exp(-t / 0.04)
    return np.sin(2 * np.pi * np.cumsum(f) / fs) * env(n, 0.002, 0.18, fs)

def snare(fs):
    n = int(0.3 * fs); t = np.arange(n) / fs
    nz = RNG.standard_normal(n); b, a = signal.butter(2, [1500 / (fs / 2), 7000 / (fs / 2)], 'band')
    return 0.6 * signal.lfilter(b, a, nz) * env(n, 0.001, 0.08, fs) + 0.6 * np.sin(2 * np.pi * 190 * t) * env(n, 0.001, 0.05, fs)

def hat(fs):
    n = int(0.08 * fs); nz = RNG.standard_normal(n); b, a = signal.butter(4, 8000 / (fs / 2), 'high')
    b2, a2 = signal.butter(2, min(12000, fs / 2.2) / (fs / 2))
    return 0.2 * signal.lfilter(b2, a2, signal.lfilter(b, a, nz)) * env(n, 0.0005, 0.02, fs)

def saw(f, n, fs, det=0.0):
    t = np.arange(n) / fs; ph = (f * (1 + det) * t) % 1.0
    return 2 * ph - 1

def song(fs=48000, seconds=20, bpm=96, dyn=False, wide_bass=False):
    n = int(seconds * fs); L = np.zeros(n); R = np.zeros(n)
    beat = 60 / bpm; k, s, h = kick(fs), snare(fs), hat(fs)
    def add(x, at, gl=1.0, gr=1.0):
        i = int(at * fs); m = min(len(x), n - i)
        if m > 0: L[i:i + m] += gl * x[:m]; R[i:i + m] += gr * x[:m]
    roots = [55.0, 43.65, 49.0, 41.2]  # A1 F1 G1 E1
    bar = 4 * beat; nb = int(seconds / bar) + 1
    for b in range(nb):
        sec = (b // 4) % 2  # verse/chorus alternation
        g = (0.35 if (dyn and sec == 0) else 1.0)
        for q in range(4):
            t0 = b * bar + q * beat
            add(kick(fs) * 0.6 * g, t0) if q in (0, 2) else add(snare(fs) * 0.7 * g, t0)
            for e in range(2): add(hat(fs) * g, t0 + e * beat / 2, 0.8, 1.0)
        f = roots[b % 4]; bn = int(bar * fs)
        bass = saw(f, bn, fs); bb, ba = signal.butter(2, 300 / (fs / 2)); bass = signal.lfilter(bb, ba, bass) * 0.3 * g
        bass *= env(bn, 0.005, 3.0, fs)
        if wide_bass: add(bass, b * bar, 1.0, -0.6)   # partly out-of-phase low end
        else: add(bass, b * bar)
        pad = sum(saw(f * 4 * r, bn, fs, d) for r, d in [(1, 0.003), (1.26, -0.004), (1.5, 0.002), (2, 0.0)])
        pb, pa = signal.butter(2, 2500 / (fs / 2)); pad = signal.lfilter(pb, pa, pad) * 0.09 * (0.6 if dyn and sec == 0 else 1)
        pad *= np.minimum(1, np.arange(bn) / (0.3 * fs))
        add(pad, b * bar, 1.0, 0.7); add(np.roll(pad, int(0.011 * fs)), b * bar, 0.7, 1.0)
        # lead: square-ish melody in the chorus
        if sec == 1 or not dyn:
            for q in range(8):
                fl = f * 8 * [1, 1.19, 1.5, 1.335, 1.19, 1, 0.89, 1][q]; ln = int(beat / 2 * fs); t = np.arange(ln) / fs
                tone = np.tanh(3 * np.sin(2 * np.pi * fl * t)) * env(ln, 0.01, 0.25, fs) * 0.08
                add(tone, b * bar + q * beat / 2, 0.9, 1.0)
    x = np.stack([L, R], 1)
    return x

def peq(x, fs, f0, gdb, q=1.0):
    A = 10 ** (gdb / 40); w = 2 * np.pi * f0 / fs; al = np.sin(w) / (2 * q); c = np.cos(w)
    b = [1 + al * A, -2 * c, 1 - al * A]; a = [1 + al / A, -2 * c, 1 - al / A]
    return signal.lfilter(b, a, x, axis=0)

def shelf(x, fs, f0, gdb, high=True):
    A = 10 ** (gdb / 40); w = 2 * np.pi * f0 / fs; al = np.sin(w) / 2 * np.sqrt(2); c = np.cos(w); r = 2 * np.sqrt(A) * al
    if high:
        b = [A * ((A + 1) + (A - 1) * c + r), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - r)]
        a = [(A + 1) - (A - 1) * c + r, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - r]
    else:
        b = [A * ((A + 1) - (A - 1) * c + r), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - r)]
        a = [(A + 1) + (A - 1) * c + r, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - r]
    return signal.lfilter(b, a, x, axis=0)

def norm_peak(x, db):
    return x / np.max(np.abs(x)) * 10 ** (db / 20)

def write(name, x, fs, sub='PCM_24'):
    sf.write(os.path.join(OUT, name), x.astype(np.float64), fs, subtype=sub); print(name, x.shape, fs)

fs = 48000
base = song(fs)
write('balanced.wav', norm_peak(base, -6), fs)
write('muddy.wav', norm_peak(peq(base, fs, 250, 6, 1.0), -6), fs)
write('dull.wav', norm_peak(shelf(base, fs, 4000, -7), -6), fs)
write('harsh.wav', norm_peak(peq(base, fs, 3000, 6, 1.2), -6), fs)
write('boomy.wav', norm_peak(shelf(base, fs, 110, 7, high=False), -6), fs)
write('quiet.wav', norm_peak(base, -16), fs)
hot = np.tanh(3 * norm_peak(base, 0)) * 0.97
write('hot.wav', hot, fs)
write('widebass.wav', norm_peak(song(fs, wide_bass=True), -5), fs)
write('dynamic.wav', norm_peak(song(fs, 30, 80, dyn=True), -3), fs)
# 44.1 kHz mono and 96 kHz stereo variants
b44 = song(44100, 12)
write('mono44.wav', norm_peak(b44[:, 0], -8), 44100, 'PCM_16')
write('hires96.wav', norm_peak(song(96000, 10), -4), 96000, 'FLOAT')
# speech-like: glottal pulse train through formant filters, with pauses
n = 20 * fs; t = np.arange(n) / fs; f0 = 120 + 20 * np.sin(2 * np.pi * 0.7 * t)
pulses = signal.sawtooth(2 * np.pi * np.cumsum(f0) / fs, 0.1)
v = sum(peq(pulses, fs, F, 14, 6) for F in (500, 1500, 2500)) * (np.sin(2 * np.pi * 0.35 * t) > -0.3) * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t) ** 2)
v = v + 0.02 * RNG.standard_normal(n) * (np.sin(2 * np.pi * 1.3 * t) > 0.8)
write('voice.wav', norm_peak(np.stack([v, v], 1), -10), fs)
# reference: bright, loud-ish
write('reference.wav', np.tanh(1.5 * norm_peak(shelf(peq(base, fs, 80, 3), fs, 6000, 3), -1)), fs)
# calibration: 997 Hz sine at -20 dBFS stereo and 5-minute song for timing
write('sine997_m20.wav', np.stack([np.sin(2 * np.pi * 997 * t) * 0.1] * 2, 1), fs)
long = song(fs, 300, 100)
write('long5min.wav', norm_peak(long, -4), fs)
# true-peak torture: near-Nyquist content with inter-sample overs
tt = np.arange(10 * fs) / fs
tp = norm_peak(np.sin(2 * np.pi * 11025 * tt + 0.7) + 0.5 * np.sin(2 * np.pi * 19000 * tt), -0.1)
write('tptest.wav', np.stack([tp, tp * 0.8], 1), fs, 'FLOAT')
# limiter distortion probe: 55 Hz sine with a 2 Hz level swing of 12 dB (to be pushed to -9 LUFS)
tb = np.arange(20 * fs) / fs
amp = 10 ** ((-6 * (1 + np.sin(2 * np.pi * 2 * tb))) / 20)
write('bass55am.wav', np.stack([np.sin(2 * np.pi * 55 * tb) * amp * 0.5] * 2, 1), fs)
