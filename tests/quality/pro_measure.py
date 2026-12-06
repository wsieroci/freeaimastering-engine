# Pro quality gate (REVIEW_FABLE_PRO_2026-12-03, PRO-00): independent measurements of one master against its input,
# with meters that are not the engine's: pyloudnorm (LUFS), scipy resample_poly 8x/16x (true peak), ffmpeg ebur128
# (LUFS, LRA, TP), lossy codecs -> decode -> true peak 8x (Apple AAC 256 via afconvert, LAME 320, libvorbis q9, libopus 128).
# From Fable's analyse.py (pro review, unchanged meters).
#   python tests/quality/pro_measure.py <in.f32 stereo 44.1k> <out.wav> <tag>  -> one JSON line   (env FAM_FS: rate of the input, default 44100)
# env: SKIP_IN=1 skip the input measurement; PM_CODECS=aac256,mp3_320 (default) or all; PM_AUTO=1 emulate the studio's
# automatic post-codec control of the 'Auto' ceiling (PRO-01): when the AAC copy peaks above -0.5 dBTP the whole master is
# lowered by the excess (rounded up to 0.1 dB, + 0.1 dB, the same rule as app-main.js autoEnc) and every codec is measured
# again; an MP3 that still peaks above -0.5 dBTP is lowered on export by its own excess (app-main.js, MP3 export).
# The input WAV is deleted after measuring when PM_DELETE=1.
import sys, json, subprocess, os, tempfile, re
import numpy as np, soundfile as sf, pyloudnorm as pyln
from scipy import signal
FS = int(os.environ.get('FAM_FS', '44100'))   # review 9 R9-05: native rate of the pro set (48 / 96 kHz); 44100 for the 64-song set
def tp_db(x, up=8, thr=0.71):
    m = 0.0
    for c in range(x.shape[1]):
        # only around loud regions for speed: blocks whose sample peak within 4 dB of global
        ch = x[:, c]; pk = np.max(np.abs(ch)) + 1e-12; B = 4096
        nb = len(ch) // B
        bp = np.max(np.abs(ch[:nb * B].reshape(nb, B)), axis=1)
        idx = np.where(bp > pk * thr)[0]
        for i in idx:
            a = max(0, i * B - 256); b = min(len(ch), (i + 1) * B + 256)
            y = signal.resample_poly(ch[a:b], up, 1, window=('kaiser', 12.0))
            m = max(m, float(np.max(np.abs(y[up * 128:-up * 128 or None]))))
        m = max(m, pk)
    return 20 * np.log10(m + 1e-12)
def ebur(path):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True).stderr
    s = r[r.rfind('Summary:'):]
    g = lambda k: float(re.search(k + r':\s*(-?[\d.]+|-inf)', s).group(1).replace('-inf', '-99'))
    return dict(I=g(r'I'), LRA=g(r'LRA'), TP=g(r'Peak'))
def lufs(x):
    return float(pyln.Meter(FS).integrated_loudness(x))
def stmax(x):
    return -99.0
def stmax_old(x):  # max short-term (3 s) loudness, K-weighted approx via pyloudnorm on windows hop 1 s
    m = pyln.Meter(FS, block_size=3.0); best = -99
    # use block energies: integrated of 3s windows == st ; sample every 1 s
    for a in range(0, max(1, len(x) - 3 * FS), FS):
        seg = x[a:a + 3 * FS + 1]
        if len(seg) < 3 * FS + 1: break
        try: v = m.integrated_loudness(seg)
        except Exception: continue
        if np.isfinite(v): best = max(best, v)
    return best
def bands(x):
    mid = x.mean(axis=1)
    f, p = signal.welch(mid, FS, nperseg=8192, noverlap=4096)
    edges = [(20, 60), (60, 250), (250, 500), (500, 2000), (2000, 6000), (6000, 16000)]
    return [10 * np.log10(p[(f >= a) & (f < b)].sum() + 1e-30) for a, b in edges]
def stereo(x):
    L, R = x[:, 0], x[:, 1]; M = (L + R) / 2; Sd = (L - R) / 2
    corr = float(np.sum(L * R) / (np.sqrt(np.sum(L * L) * np.sum(R * R)) + 1e-20))
    sm = 10 * np.log10((np.sum(Sd * Sd) + 1e-20) / (np.sum(M * M) + 1e-20))
    sos = signal.butter(4, 120, 'low', fs=FS, output='sos'); Ml = signal.sosfilt(sos, M); Sl = signal.sosfilt(sos, Sd)
    sml = 10 * np.log10((np.sum(Sl * Sl) + 1e-20) / (np.sum(Ml * Ml) + 1e-20))
    mono = np.stack([M, M], axis=1)
    return corr, sm, sml, mono
def trans(x):  # transient crest: P95 over active frames of (5 ms peak dB - 300 ms RMS dB)
    m = np.max(np.abs(x), axis=1); h = round(220 * FS / 44100); nb = len(m) // h
    pk = m[:nb * h].reshape(nb, h).max(axis=1)
    e = (x ** 2).mean(axis=1); ce = np.concatenate([[0], np.cumsum(e)]); w = round(13230 * FS / 44100)
    idx = (np.arange(nb) * h + h // 2); a = np.clip(idx - w // 2, 0, len(e) - w); rms = np.sqrt((ce[a + w] - ce[a]) / w)
    act = rms > 10 ** (-50 / 20)
    c = 20 * np.log10((pk[act] + 1e-9) / (rms[act] + 1e-9))
    return float(np.percentile(c, 95)), float(np.percentile(c, 50))
def coh_resid(x, y):  # share of output energy not explained by a fixed linear filter of the input (mid), dB; + after 20 ms gain tracking
    a = x.mean(axis=1); b = y.mean(axis=1); n = min(len(a), len(b)); a = a[:n]; b = b[:n]
    f, Pxx = signal.welch(a, FS, nperseg=4096); _, Pyy = signal.welch(b, FS, nperseg=4096); _, Pxy = signal.csd(a, b, FS, nperseg=4096)
    g2 = np.abs(Pxy) ** 2 / (Pxx * Pyy + 1e-40); sel = (f > 30) & (f < 16000)
    tot = 10 * np.log10(np.sum((1 - g2[sel]) * Pyy[sel]) / np.sum(Pyy[sel]) + 1e-12)
    hf = (f > 4000) & (f < 12000)
    hfr = 10 * np.log10(np.sum((1 - g2[hf]) * Pyy[hf]) / np.sum(Pyy[hf]) + 1e-12)
    # frame-gain-tracked residual: fixed linear filter H(f) + one real gain per 23 ms frame; what is left is non-linear / fast modulation
    H = Pxy / (Pxx + 1e-40)
    _, _, X = signal.stft(a, FS, nperseg=4096, noverlap=3072); _, _, Y = signal.stft(b, FS, nperseg=4096, noverlap=3072)
    Xh = X * H[:, None]; Xh = Xh[sel]; Y = Y[sel]
    g = np.real(np.sum(np.conj(Xh) * Y, axis=0)) / (np.sum(np.abs(Xh) ** 2, axis=0) + 1e-30)
    R = Y - Xh * g[None, :]
    ey = np.sum(np.abs(Y) ** 2, axis=0); er = np.sum(np.abs(R) ** 2, axis=0)
    nl = 10 * np.log10(er.sum() / (ey.sum() + 1e-30) + 1e-12)
    thr = np.percentile(ey, 80); ld = ey >= thr
    nlLoud = 10 * np.log10(er[ld].sum() / (ey[ld].sum() + 1e-30) + 1e-12)
    return float(tot), float(hfr), float(nl), float(nlLoud)
ALL_CODECS = ('aac256', 'mp3_320', 'ogg_q9', 'opus128')
def codec_tp(wav, tmp, which=None):
    out = {}
    if which is None:
        env = os.environ.get('PM_CODECS', 'aac256,mp3_320')
        which = list(ALL_CODECS) if env == 'all' else [c for c in env.split(',') if c]
    jobs = {'aac256': (['afconvert', '-f', 'm4af', '-d', 'aac', '-b', '256000', '-q', '127', '-s', '2', wav, tmp + '.m4a'], tmp + '.m4a'),
            'mp3_320': (['lame', '--quiet', '-b', '320', wav, tmp + '.mp3'], tmp + '.mp3'),
            'ogg_q9': (['ffmpeg', '-v', 'error', '-y', '-i', wav, '-c:a', 'libvorbis', '-q:a', '9', tmp + '.ogg'], tmp + '.ogg'),
            'opus128': (['ffmpeg', '-v', 'error', '-y', '-i', wav, '-c:a', 'libopus', '-b:a', '128k', tmp + '.opus'], tmp + '.opus')}
    for k, (cmd, f) in jobs.items():
        if k not in which: continue
        subprocess.run(cmd, capture_output=True)
        dec = tmp + '_' + k + '.wav'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f, '-c:a', 'pcm_f32le', '-ar', str(FS) if k != 'opus128' else '48000', dec], capture_output=True)
        try:
            d, r = sf.read(dec, dtype='float32', always_2d=True)
            if r != FS: # opus at 48k: measure at its own rate
                pass
            out[k] = round(tp_db(d.astype(np.float64)), 2); out[k + '_sp'] = round(float(20 * np.log10(np.max(np.abs(d)) + 1e-12)), 2)
        except Exception as e: out[k] = None
        for p in (f, dec):
            try: os.remove(p)
            except OSError: pass
    return out
inp, outp, tag = sys.argv[1:4]
raw = np.fromfile(inp, dtype='<f4').reshape(-1, 2).astype(np.float64)
y, r = sf.read(outp, dtype='float64', always_2d=True); assert r == FS
res = {'tag': tag, 'n_in': len(raw), 'n_out': len(y)}
if not os.environ.get('SKIP_IN'):
    li = lufs(raw); ti = tp_db(raw); ci, smi, smli, monoi = stereo(raw); t95i, t50i = trans(raw)
    res['in'] = dict(I=round(li, 2), TP=round(ti, 2), PLR=round(ti - li, 2), corr=round(ci, 3), sm=round(smi, 1), smLow=round(smli, 1), monoLoss=round(lufs(monoi) - li, 2), t95=round(t95i, 2), t50=round(t50i, 2), bands=[round(v, 2) for v in bands(raw)], stmax=round(stmax(raw), 2), crest=round(float(20 * np.log10(np.max(np.abs(raw)) / np.sqrt((raw ** 2).mean()))), 2))
lo = lufs(y); to = tp_db(y); to16 = tp_db(y, 16, 0.89); co, smo, smlo, monoo = stereo(y); t95o, t50o = trans(y); eb = ebur(outp)
tot, hfr, nl, nlLoud = coh_resid(raw, y)
res['out'] = dict(I=round(lo, 2), TP8=round(to, 2), TP16=round(to16, 2), SP=round(float(20 * np.log10(np.max(np.abs(y)))), 2), PLR=round(to - lo, 2), ff_I=eb['I'], ff_LRA=eb['LRA'], ff_TP=eb['TP'], corr=round(co, 3), sm=round(smo, 1), smLow=round(smlo, 1),
                  monoLoss=round(lufs(monoo) - lo, 2), t95=round(t95o, 2), t50=round(t50o, 2), bands=[round(v, 2) for v in bands(y)], stmax=round(stmax(y), 2), crest=round(float(20 * np.log10(np.max(np.abs(y)) / np.sqrt((y ** 2).mean()))), 2), cohRes=round(tot, 2), cohResHF=round(hfr, 2), nl=round(nl, 2), nlLoud=round(nlLoud, 2))
tmpb = os.path.join(tempfile.gettempdir(), 'fampro_' + tag)
res['codec'] = codec_tp(outp, tmpb)
def lower_for(v):  # app-main.js autoEnc: ceil((peak + 0.5) * 10) / 10 + 0.1 dB when the copy peaks above -0.5 dBTP
    return 0.0 if v is None or v <= -0.5 else float(np.ceil((v + 0.5) * 10) / 10 + 0.1)
if os.environ.get('PM_AUTO'):
    # the studio lowers the whole master after the AAC check, at most twice (app-main.js encItem: m.autoN < 2) ...
    low, c2 = 0.0, dict(res['codec'])
    for _ in range(2):
        step = lower_for(c2.get('aac256'))
        if step <= 0: break
        low += step
        tw = tmpb + '_auto.wav'; sf.write(tw, y * 10 ** (-low / 20), FS, subtype='PCM_24')
        c2 = codec_tp(tw, tmpb + '_a'); os.remove(tw)
    auto = {'lowerDb': round(low, 2), 'I': round(lo - low, 2), 'TP16': round(to16 - low, 2), 'aac256': c2.get('aac256')}
    # ... and an MP3 is checked before it is saved and encoded again from the master lowered by its excess, at most twice
    m, mlow = c2.get('mp3_320'), 0.0
    for _ in range(2):
        step = lower_for(m)
        if step <= 0: break
        mlow += step
        tw = tmpb + '_mp3.wav'; sf.write(tw, y * 10 ** (-(low + mlow) / 20), FS, subtype='PCM_24')
        m = codec_tp(tw, tmpb + '_m', ['mp3_320']).get('mp3_320'); os.remove(tw)
    auto['mp3_320'] = m; auto['mp3LowerDb'] = round(mlow, 2)
    res['auto'] = auto
if os.environ.get('PM_DELETE'): os.remove(outp)
print(json.dumps(res))
