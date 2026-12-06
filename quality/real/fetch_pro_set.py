#!/usr/bin/env python3
# Review 9 (R9-05): fetch the pro acceptance set (tests/quality/real_set_pro.json) into a decoded cache for pro_gate.sh --set pro.
# Every entry is downloaded from its public source (Internet Archive / Hugging Face), cut to the excerpt in the set file and
# decoded to <cache>/<id>.f32 = interleaved stereo float32 at the file's NATIVE sample rate (48 / 96 kHz stay native; no
# resampling). Mono tracks of a recorded stereo pair are joined L/R ('lr'); stems are summed sample by sample ('sum').
# The audio is never committed or published (licences in the set file; checked at the source on the date given there).
#   python3 tests/quality/fetch_pro_set.py [--set FILE] [--only id,id] [--measure]
# env: FAM_PRO_CACHE (default: quality/real/data/pro-cache), PAR (parallel downloads, default 4)
# Needs ffmpeg/ffprobe (with https). --measure prints the input loudness (ffmpeg ebur128), sample peak and PLR of each excerpt.
import json, os, sys, subprocess, re, hashlib
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.environ.get('FAM_PRO_CACHE', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'pro-cache'))
args = sys.argv[1:]
SET = args[args.index('--set') + 1] if '--set' in args else os.path.join(HERE, 'real_set_pro.json')
ONLY = set(args[args.index('--only') + 1].split(',')) if '--only' in args else None


def probe(url):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate,channels', '-of', 'json', url], capture_output=True, text=True, timeout=300)
    s = json.loads(r.stdout or '{}').get('streams', [{}])[0]
    return int(s.get('sample_rate', 0)), int(s.get('channels', 0))


def fetch(t):
    out = os.path.join(CACHE, '%d.f32' % t['id'])
    if os.path.exists(out): return t['id'], 'cached'
    src = t['src']; ss, dur = str(src.get('ss', 0)), str(src.get('dur', 150))
    urls = src['urls']; kind = src.get('kind', 'file')
    rates = [probe(u) for u in urls]
    if any(r[0] != t['sr'] for r in rates): return t['id'], 'sample rate %s != %d' % (rates, t['sr'])
    cmd = ['ffmpeg', '-v', 'error', '-y']
    for u in urls: cmd += ['-ss', ss, '-t', dur, '-i', u]
    if kind == 'file':
        fl = 'pan=stereo|c0=c0|c1=c0' if rates[0][1] == 1 else 'anull'
    elif kind == 'lr':   # two mono mic tracks of one stereo pair -> left / right
        fl = '[0:a][1:a]amerge=inputs=2,pan=stereo|c0=c0|c1=c1'
    elif kind == 'sum':  # stems summed (no normalisation, no limiter); mono stems go to both sides
        parts = ''.join('[%d:a]%s[s%d];' % (i, 'pan=stereo|c0=c0|c1=c0' if r[1] == 1 else 'anull', i) for i, r in enumerate(rates))
        fl = parts + ''.join('[s%d]' % i for i in range(len(urls))) + 'amix=inputs=%d:normalize=0:duration=longest' % len(urls)
    else: return t['id'], 'unknown kind ' + kind
    cmd += ['-filter_complex' if kind != 'file' else '-af', fl, '-ac', '2', '-f', 'f32le', '-acodec', 'pcm_f32le', out + '.part']
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode or not os.path.exists(out + '.part'): return t['id'], 'ffmpeg failed: ' + r.stderr[-300:]
    os.replace(out + '.part', out)
    return t['id'], 'ok'


def measure(t):
    f = os.path.join(CACHE, '%d.f32' % t['id'])
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-f', 'f32le', '-ar', str(t['sr']), '-ac', '2', '-i', f, '-af', 'ebur128=peak=true+sample', '-f', 'null', '-'], capture_output=True, text=True).stderr
    s = r[r.rfind('Summary:'):]
    num = lambda pat: float(re.search(pat, s, re.S).group(1).replace('-inf', '-99'))
    I = num(r'I:\s*(-?[\d.]+|-inf)'); lra = num(r'LRA:\s*(-?[\d.]+)')
    tp = num(r'True peak:.*?Peak:\s*(-?[\d.]+|-inf)'); sp = num(r'Sample peak:.*?Peak:\s*(-?[\d.]+|-inf)')
    sec = os.path.getsize(f) / 8 / t['sr']
    h = hashlib.sha256(open(f, 'rb').read()).hexdigest()[:16]
    return dict(id=t['id'], I=I, LRA=lra, TP=tp, SP=sp, PLR=round(tp - I, 1), sec=round(sec, 1), sha=h)


if __name__ == '__main__':
    os.makedirs(CACHE, exist_ok=True)
    S = [t for t in json.load(open(SET)) if ONLY is None or str(t['id']) in ONLY]
    with ThreadPoolExecutor(int(os.environ.get('PAR', '4'))) as ex:
        for i, st in ex.map(fetch, S): print(i, st, flush=True)
    if '--measure' in args:
        for t in S:
            try: print(json.dumps({**measure(t), 'cat': t['cat'], 'sr': t['sr'], 'title': t['title']}), flush=True)
            except Exception as e: print(t['id'], 'measure failed', e)
