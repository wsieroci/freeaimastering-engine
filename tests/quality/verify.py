"""Quality verification of the mastering engine against independent references (pyloudnorm, scipy 8x true peak).
usage: python verify.py AUDIO_DIR OUT_DIR NODE   -> prints a table, writes OUT_DIR/results.json, exit 1 on failure"""
import sys, os, json, subprocess, hashlib, time
import numpy as np, soundfile as sf, pyloudnorm as pyln
from scipy import signal

AUD, OUT, NODE = sys.argv[1], sys.argv[2], sys.argv[3]
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(os.path.dirname(HERE))
os.makedirs(OUT, exist_ok=True)
fails = []; res = {}

def load(p):
    x, fs = sf.read(p, always_2d=True); return x, fs

def lufs(x, fs):  # mono files are measured as dual mono (+3.01 LU), as stereo playback and streaming services do
    return pyln.Meter(fs).integrated_loudness(np.column_stack([x[:, 0], x[:, 0]]) if x.shape[1] == 1 else x)

def tp8(x):  # independent true peak: 8x polyphase resampling (scipy Kaiser FIR), max over channels
    return 20 * np.log10(max(np.max(np.abs(signal.resample_poly(x[:, c], 8, 1))) for c in range(x.shape[1])))

def bands(x, fs):  # 1/3-octave LTAS of the mid signal (Welch), dB
    m = x.mean(1); f, p = signal.welch(m, fs, nperseg=8192)
    cs = 1000 * 2 ** ((np.arange(30) - 16) / 3)
    return np.array([10 * np.log10(p[(f >= c / 2 ** (1 / 6)) & (f < c * 2 ** (1 / 6))].sum() + 1e-20) for c in cs]), cs

def check(name, ok, msg):
    if not ok: fails.append(f'{name}: {msg}')
    return ok

# 1) meter accuracy vs pyloudnorm on every input file
files = sorted(f for f in os.listdir(AUD) if f.endswith('.wav'))
out = subprocess.run([NODE, os.path.join(ROOT, 'tests/measure.mjs')] + [os.path.join(AUD, f) for f in files], capture_output=True, text=True, check=True).stdout
ours = {os.path.basename(json.loads(l)['file']): json.loads(l) for l in out.splitlines()}
print('METER  file                 ours      pyloudnorm  diff   | TP ours  TP scipy8x')
meter = {}
for f in files:
    x, fs = load(os.path.join(AUD, f)); ref = lufs(x, fs); o = ours[f]['lufs']; t8 = tp8(x)
    meter[f] = dict(ours=o, pyln=ref, diff=o - ref, tp_ours=ours[f]['tp'], tp_ref=t8)
    print(f'       {f:20s} {o:8.3f}  {ref:8.3f}  {o-ref:+.3f}  | {ours[f]["tp"]:7.2f}  {t8:7.2f}')
    check('meter ' + f, abs(o - ref) <= 0.2, f'LUFS diff {o-ref:+.3f}')
    check('tp-meter ' + f, abs(ours[f]['tp'] - t8) <= 0.5, f'TP diff {ours[f]["tp"]-t8:+.2f}')
res['meter'] = meter

res_by = {}
# 2) mastering runs
runs = [('balanced', 'balanced', 'auto', ''), ('muddy', 'balanced', 'auto', ''), ('dull', 'balanced', 'auto', ''), ('harsh', 'balanced', 'auto', ''),
        ('boomy', 'balanced', 'auto', ''), ('quiet', 'balanced', 'auto', ''), ('hot', 'balanced', 'auto', ''), ('widebass', 'balanced', 'auto', ''),
        ('dynamic', 'gentle', 'acoustic', ''), ('mono44', 'balanced', 'auto', ''), ('hires96', 'bright', 'edm', ''), ('voice', 'balanced', 'podcast', ''),
        ('balanced', 'loud', 'edm', 'loud'), ('balanced', 'warm', 'hiphop', 'apple'), ('balanced', 'punchy', 'rock', ''), ('balanced', 'balanced', 'lofi', ''),
        ('tptest', 'balanced', 'auto', ''), ('sine997_m20', 'loud', 'auto', 'loud'), ('bass55am', 'loud', 'auto', 'loud')]
print('\nMASTER input        style     genre     target | in LUFS  out LUFS(pyln) out TP(8x) samplepk clips | LRA in/out | ms')
res['runs'] = []
for src, style, genre, target in runs:
    tag = f'{src}_{style}_{genre}_{target or "def"}'
    op = os.path.join(OUT, tag + '.wav')
    t0 = time.time()
    j = json.loads(subprocess.run([NODE, os.path.join(ROOT, 'tests/cli.mjs'), os.path.join(AUD, src + '.wav'), op, style, genre, target, '24'], capture_output=True, text=True, check=True).stdout)
    x, fs = load(op); xi, _ = load(os.path.join(AUD, src + '.wav'))
    L = lufs(x, fs); T = tp8(x); sp = 20 * np.log10(np.max(np.abs(x))); clips = int(np.sum(np.abs(x) >= 0.9999))
    tgt = j['target']  # the engine's own target for this style/genre (genre defaults: -11 for beat-driven genres)
    capped = j['stats']['capped']
    r = dict(tag=tag, lufs_in=lufs(xi, fs), lufs_out=L, tp_out=T, sample_peak=sp, clips=clips, lra_in=j['before']['lra'], lra_out=j['after']['lra'], ms=j['ms'], eq=j['eq'], tone=j['tone'], capped=capped,
             lim_max=j['stats']['limMaxGr'], comp_avg=j['stats']['comp']['avgGr'], mono=j['mono'], report=j['report'])
    # spectral sanity: HF above 16 kHz must not grow by more than the EQ could explain (distortion check)
    bi, cs = bands(xi, fs); bo, _ = bands(x, fs)
    di = bo - bi - (L - r['lufs_in'])  # level-compensated band change
    r['band_change_db'] = {int(c): round(float(v), 2) for c, v in zip(cs, di) if c < fs / 2}
    print(f'       {src:12s} {style:9s} {genre:9s} {target or "-":6s} | {r["lufs_in"]:7.2f}  {L:7.2f}  {T:7.2f}  {sp:7.2f}  {clips:4d} | {r["lra_in"]:4.1f}/{r["lra_out"]:4.1f} | {j["ms"]}')
    check(tag, T <= j['tpTarget'] + 1e-6, f'true peak {T:.3f} > {j["tpTarget"]} dBTP')
    check(tag, clips == 0, f'{clips} clipped samples')
    if not capped: check(tag, abs(L - tgt) <= 0.3, f'LUFS {L:.2f} vs target {tgt}')
    res['runs'].append(r); res_by[tag] = r

# 3) targeted tonal checks: the problem the test file has (vs. the balanced version of the same song) must shrink.
#    gap_in  = problem file minus balanced file in that band before mastering (level-aligned, dB)
#    gap_out = the same after both were mastered with the same settings
def band_at(bv, cs, f): return bv[int(np.argmin(abs(np.log2(cs / f))))]
def aligned(x, fs):
    b, cs = bands(x, fs); return b - np.mean(b[(cs >= 100) & (cs <= 8000)]), cs
bal_in, cs = aligned(load(os.path.join(AUD, 'balanced.wav'))[0], 48000)
bal_out, _ = aligned(load(os.path.join(OUT, 'balanced_balanced_auto_def.wav'))[0], 48000)
tests = [('muddy', 250, 'mud'), ('dull', 8000, 'dull highs'), ('harsh', 3150, 'harshness'), ('boomy', 80, 'boom')]
print('\nTONE  problem       band   gap before  gap after  corrected')
res['tone'] = {}
for src, f, what in tests:
    pin, _ = aligned(load(os.path.join(AUD, src + '.wav'))[0], 48000)
    pout, _ = aligned(load(os.path.join(OUT, src + '_balanced_auto_def.wav'))[0], 48000)
    gi, go = band_at(pin - bal_in, cs, f), band_at(pout - bal_out, cs, f)
    ok = abs(go) <= abs(gi) - 1.0
    print(f'      {what:12s} {f:6d} Hz  {gi:+6.2f} dB   {go:+6.2f} dB   {abs(gi)-abs(go):+5.2f} dB  {"OK" if ok else "FAIL"}')
    res['tone'][what] = dict(band=f, gap_before=float(gi), gap_after=float(go))
    check(src, ok, f'{what}: gap {gi:+.2f} -> {go:+.2f} dB')
core = [v for c, v in res_by['balanced_balanced_auto_def']['band_change_db'].items() if 63 <= c <= 8000]
mx = max(abs(v) for v in core)
print(f'      balanced input: max |change| 63 Hz-8 kHz = {mx:.2f} dB')
res['balanced_max_change'] = mx
check('balanced', mx <= 3.0, f'balanced mix changed by {mx:.2f} dB')
# 3b) reference mastering. Since 2026-12-01 (musician score M1) a reference sets the tone only by default (60 %) and the
# chosen target stays; "Also match its loudness" at 100 % is the old full match. Both are checked.
op0 = os.path.join(OUT, 'muddy_ref_tone.wav')
j0 = json.loads(subprocess.run([NODE, os.path.join(ROOT, 'tests/cli.mjs'), os.path.join(AUD, 'muddy.wav'), op0, 'balanced', 'auto', '', '24', os.path.join(AUD, 'reference.wav')], capture_output=True, text=True, check=True).stdout)
op = os.path.join(OUT, 'muddy_ref.wav')
j = json.loads(subprocess.run([NODE, os.path.join(ROOT, 'tests/cli.mjs'), os.path.join(AUD, 'muddy.wav'), op, 'balanced', 'auto', '', '24', os.path.join(AUD, 'reference.wav'), '{"refLoud": true, "refStrength": 1}'], capture_output=True, text=True, check=True).stdout)
rb, _ = aligned(load(os.path.join(AUD, 'reference.wav'))[0], 48000); ib, _ = aligned(load(os.path.join(AUD, 'muddy.wav'))[0], 48000)
xo, _ = load(op); ob, _ = aligned(xo, 48000)
sel = (cs >= 63) & (cs <= 10000)
d_in, d_out = float(np.sqrt(np.mean((ib - rb)[sel] ** 2))), float(np.sqrt(np.mean((ob - rb)[sel] ** 2)))
Lr, Lo, To = lufs(load(os.path.join(AUD, 'reference.wav'))[0], 48000), lufs(xo, 48000), tp8(xo)
print(f'\nREFERENCE  tonal distance to reference {d_in:.2f} -> {d_out:.2f} dB RMS; loudness ref {Lr:.2f} out {Lo:.2f} LUFS; TP {To:.2f}')
res['reference'] = dict(dist_in=d_in, dist_out=d_out, lufs_ref=Lr, lufs_out=Lo, tp_out=To)
check('reference', d_out < d_in * 0.75 and abs(Lo - Lr) < 0.3 and To <= -1.0, 'reference match')
x0, _ = load(op0); o0, _ = aligned(x0, 48000); d_tone, L0 = float(np.sqrt(np.mean((o0 - rb)[sel] ** 2))), lufs(x0, 48000)
print(f'REFERENCE (tone only, 60 %)  tonal distance {d_in:.2f} -> {d_tone:.2f} dB RMS; loudness {L0:.2f} LUFS (target {j0["target"]}: the default target stays)')
res['reference_tone'] = dict(dist_out=d_tone, lufs_out=L0)
check('reference_tone', d_tone < d_in * 0.85 and d_tone >= d_out - 0.05 and abs(L0 - j0['target']) < 0.3, 'reference tone-only')
print('WIDE BASS  mono low end applied automatically:', res_by['widebass_balanced_auto_def']['mono'])
check('widebass', res_by['widebass_balanced_auto_def']['mono'] is True, 'mono bass not applied')
# 4) determinism: same input twice -> identical bytes
h = []
for i in range(2):
    p = os.path.join(OUT, f'det{i}.wav')
    subprocess.run([NODE, os.path.join(ROOT, 'tests/cli.mjs'), os.path.join(AUD, 'muddy.wav'), p, 'balanced', 'auto', '', '16'], capture_output=True, check=True)
    h.append(hashlib.sha256(open(p, 'rb').read()).hexdigest())
print('\nDETERMINISM', 'OK' if h[0] == h[1] else 'FAIL', h[0][:16])
check('determinism', h[0] == h[1], 'outputs differ')
res['determinism'] = h[0] == h[1]
# 5) distortion: 60 Hz sine through the Loud chain -> harmonics relative to fundamental
x, fs = load(os.path.join(OUT, 'sine997_m20_loud_auto_loud.wav'))
f, p = signal.welch(x[fs:, 0], fs, nperseg=1 << 15)
fund = p[np.argmin(abs(f - 997))]; harm = sum(p[np.argmin(abs(f - 997 * k))] for k in range(2, 10))
thd = 10 * np.log10(harm / fund)
print(f'DISTORTION 997 Hz sine pushed to -9 LUFS: THD {thd:.1f} dB')
res['thd_db_sine_loud'] = thd
check('thd', thd < -50, f'THD {thd:.1f} dB')
# 55 Hz with a fast 12 dB level swing through the Loud chain: limiter gain modulation shows up as harmonics
x, fs = load(os.path.join(OUT, 'bass55am_loud_auto_loud.wav'))
f, p = signal.welch(x[fs:, 0], fs, nperseg=1 << 16)
def band_e(fc, w=6): return p[(f > fc - w) & (f < fc + w)].sum()
thd2 = 10 * np.log10(sum(band_e(55 * k) for k in range(2, 10)) / band_e(55))
print(f'DISTORTION 55 Hz swinging bass pushed to -9 LUFS: harmonics {thd2:.1f} dB re fundamental')
res['thd_db_bass_loud'] = thd2
check('thd-bass', thd2 < -40, f'bass harmonics {thd2:.1f} dB')
json.dump(res, open(os.path.join(OUT, 'results.json'), 'w'), indent=1, default=float)
print('\nFAILURES:' if fails else '\nALL CHECKS PASSED', *fails, sep='\n  ')
sys.exit(1 if fails else 0)
