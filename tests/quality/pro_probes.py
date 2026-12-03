#!/usr/bin/env python3
# Measures the WAVs of pro_probes.mjs with numpy/scipy (Fable syn.py/syn2.py, PRO-08) -> one JSON object on stdout.
#   python tests/quality/pro_probes.py <dir>
import json, os, sys
import numpy as np, soundfile as sf
from scipy import signal
D = sys.argv[1]
def spec(x, fs, n=1 << 16):
    w = signal.windows.blackmanharris(n); seg = x[len(x) // 2 - n // 2:len(x) // 2 + n // 2] * w
    X = np.abs(np.fft.rfft(seg)) / (w.sum() / 2); return np.fft.rfftfreq(n, 1 / fs), 20 * np.log10(X + 1e-15)
def pk(f, d, f0, bw=30):
    m = (f > f0 - bw) & (f < f0 + bw); return float(d[m].max())
def amp(x, fs, f0):
    n = len(x); t = np.arange(n) / fs; w = np.hanning(n); c = np.cos(2 * np.pi * f0 * t) * w; s = np.sin(2 * np.pi * f0 * t) * w
    return 20 * np.log10(np.hypot(2 * np.dot(x, c) / w.sum(), 2 * np.dot(x, s) / w.sum()) + 1e-15)
out = {'engine': json.load(open(os.path.join(D, 'probes_engine.json')))}
# clipper: worst alias product (odd harmonics folded back below 20 kHz), dB relative to the fundamental
cl = {}
for f0 in (1000, 6000, 9000):
    x, fs = sf.read(os.path.join(D, f'clip_{f0}.wav')); f, d = spec(x, fs); fund = pk(f, d, f0); worst = -200.0
    for k in range(3, 40, 2):
        h = k * f0
        if h > fs / 2:
            a = abs(((h + fs / 2) % fs) - fs / 2)
            if 20 < a < 20000 and all(abs(a - j * f0) > 60 for j in range(1, 40)): worst = max(worst, pk(f, d, a) - fund)
    cl[str(f0)] = round(worst, 1)
out['clipper_alias_dbc'] = cl
# dither
x, fs = sf.read(os.path.join(D, 'sil16.wav'), dtype='float64'); L, R = x[:, 0], x[:, 1]
out['dither16'] = {'noise_dbfs': round(20 * np.log10(np.sqrt((L ** 2).mean()) + 1e-20), 2), 'lr_corr': round(float(np.corrcoef(L, R)[0, 1]), 4),
                   'theory_tpdf_dbfs': round(20 * np.log10(np.sqrt(1 / 6 + 1 / 12) / 32768), 2)}
x, fs = sf.read(os.path.join(D, 'dith16.wav'), dtype='float64'); out['dither16']['tone_m100_dbfs'] = round(float(amp(x[fs // 2:-fs // 2, 0], fs, 1000)), 2)
x, fs = sf.read(os.path.join(D, 'dith24.wav'), dtype='float64'); f, d = spec(x[:, 0], fs); fund = pk(f, d, 1000)
out['bits24'] = {'tone_m100_dbfs': round(float(amp(x[fs // 2:-fs // 2, 0], fs, 1000)), 2), 'harmonics_dbfs': round(max(pk(f, d, k * 1000) for k in (2, 3, 5)), 1)}
# resampler: passband deviation (dB re the input tone level 0.1) and the worst folded image
rs = {}
for nme, tones, al in (('rs_96_441', [1000, 10000, 18000, 20000], [(23000, 21100), (25000, 19100), (30000, 14100), (40000, 4100)]),
                       ('rs_48_441', [1000, 10000, 18000, 20000, 21500], [(22500, 21600), (23500, 20600)])):
    x, fs = sf.read(os.path.join(D, nme + '.wav')); f, d = spec(x, fs); y = x[fs // 2:-fs // 2]
    pb = [abs(amp(y, fs, t) + 20) for t in tones if t <= 20000]
    rs[nme] = {'passband_max_dev_db': round(float(max(pb)), 3), 'worst_image_db': round(max(pk(f, d, b) + 20 for a, b in al), 1)}
out['resampler'] = rs
# true-peak stress: 16x and 32x oversampled peak of the masters vs their ceiling
tp = {}
for k in ('in', '14', '11', '9'):
    x, fs = sf.read(os.path.join(D, f'tp_{k}.wav'), dtype='float64')
    r = {up: round(20 * np.log10(np.abs(signal.resample_poly(x, up, 1, axis=0, window=('kaiser', 14.0))).max()), 2) for up in (16, 32)}
    tp[k] = {'tp16': r[16], 'tp32': r[32]}
    if k != 'in': tp[k]['ceiling'] = out['engine']['tp' + k]['ceiling']
out['tp_stress'] = tp
print(json.dumps(out))
