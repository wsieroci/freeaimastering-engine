#!/usr/bin/env python3
"""Write <out>/engine.json = {"sha256": …} over dsp/*.js (sorted by name; file name + bytes) – the hash the website prints
in its specification and the CHANGELOG names.   python3 engine_hash.py <dsp dir> <out dir>"""
import glob, hashlib, json, os, sys
h = hashlib.sha256()
for p in sorted(glob.glob(os.path.join(sys.argv[1], '*.js'))):
    h.update(os.path.basename(p).encode()); h.update(open(p, 'rb').read())
json.dump({'sha256': h.hexdigest()}, open(os.path.join(sys.argv[2], 'engine.json'), 'w'))
print(h.hexdigest())
