#!/usr/bin/env python3
"""Fetch the songs of the quality gate from the Free Music Archive dataset and decode them for the gate.

  python3 quality/real/fetch_songs.py [--out quality/real/data] [--ids 141444,150694] [--workers 8]

Reads songs.json next to this file (FMA track ids, titles, artists, licences). Every MP3 is read straight out of the public
fma_full.zip (github.com/mdeff/fma, about 880 GB) with HTTP range requests – only the bytes of the wanted members are
downloaded, never the whole archive. Writes
  <out>/mp3/<id, 6 digits>.mp3     the original MP3 (hp_peaks.mjs and loud_inputs.mjs read these; FMA 92180 is also
                                   written as song230.mp3, the name loud_inputs.mjs uses for it)
  <out>/cache/<id>.f32             stereo float32 at 44.1 kHz (ffmpeg), the input of pro_render.mjs
Needs Python 3.8+ (standard library) and ffmpeg. The audio stays on your machine; this repository never ships audio.
The songs are licensed CC BY / CC BY-SA / CC0 / Public Domain Mark by their artists (see songs.json)."""
import argparse
import bz2
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor

URL = 'https://os.unil.cloud.switch.ch/fma/fma_full.zip'
HERE = os.path.dirname(os.path.abspath(__file__))


class HttpFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests (enough for zipfile to read the central directory)."""
    def __init__(self, url):
        self.url, self.pos = url, 0
        self.size = int(urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=120).headers['Content-Length'])

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, o, w=0):
        self.pos = o if w == 0 else self.pos + o if w == 1 else self.size + o
        return self.pos

    def read(self, n=-1):
        if n < 0:
            n = self.size - self.pos
        if n == 0 or self.pos >= self.size:
            return b''
        d = get(self.pos, min(self.size, self.pos + n) - 1)
        self.pos += len(d)
        return d

    def readinto(self, b):
        d = self.read(len(b)); b[:len(d)] = d
        return len(d)


def get(a, b):
    err = None
    for _ in range(6):
        try:
            return urllib.request.urlopen(urllib.request.Request(URL, headers={'Range': 'bytes=%d-%d' % (a, b)}), timeout=180).read()
        except Exception as e:      # network hiccups: retry
            err = e
    raise err


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--out', default=os.path.join(HERE, 'data'))
    ap.add_argument('--ids', default='', help='comma list of FMA ids (default: every song in songs.json)')
    ap.add_argument('--workers', type=int, default=8)
    a = ap.parse_args()
    songs = json.load(open(os.path.join(HERE, 'songs.json')))['songs']
    want_ids = {int(x) for x in a.ids.split(',') if x.strip()} or {s['id'] for s in songs}
    os.makedirs(os.path.join(a.out, 'mp3'), exist_ok=True)
    os.makedirs(os.path.join(a.out, 'cache'), exist_ok=True)
    if not shutil.which('ffmpeg'):
        sys.exit('ffmpeg is needed (decoding to the gate cache)')
    print('reading the zip directory (a few MB of range requests)…', flush=True)
    z = zipfile.ZipFile(io.BufferedReader(HttpFile(URL), buffer_size=1 << 20))
    want = {'fma_full/%03d/%06d.mp3' % (i // 1000, i): i for i in want_ids}
    idx = {zi.filename: zi for zi in z.infolist() if zi.filename in want}
    print(f'found {len(idx)} of {len(want)}', flush=True)

    def one(name):
        zi, tid = idx[name], want[name]
        mp3 = os.path.join(a.out, 'mp3', '%06d.mp3' % tid)
        cf = os.path.join(a.out, 'cache', '%d.f32' % tid)
        if not os.path.exists(mp3):
            off = zi.header_offset
            h = get(off, off + 29)
            nl, el = struct.unpack('<HH', h[26:30])
            d = get(off + 30 + nl + el, off + 30 + nl + el + zi.compress_size - 1)
            if zi.compress_type == 8:
                d = zlib.decompress(d, -15)
            elif zi.compress_type == 12:
                d = bz2.decompress(d)
            if len(d) != zi.file_size or (zlib.crc32(d) & 0xffffffff) != zi.CRC:
                return 'size/crc mismatch'
            open(mp3 + '.part', 'wb').write(d)
            os.replace(mp3 + '.part', mp3)
        if not os.path.exists(cf):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', mp3, '-f', 'f32le', '-ac', '2', '-ar', '44100', cf + '.part'], check=True)
            os.replace(cf + '.part', cf)
        if tid == 92180:
            shutil.copyfile(mp3, os.path.join(a.out, 'mp3', 'song230.mp3'))
        return 'ok'

    bad = 0
    with ThreadPoolExecutor(a.workers) as ex:
        for n, r in zip(list(idx), ex.map(one, list(idx))):
            print(want[n], r, flush=True)
            bad += r != 'ok'
    missing = set(want.values()) - {want[n] for n in idx}
    if missing:
        print('not in the zip:', sorted(missing))
    print('done' if not bad and not missing else f'{bad} failed, {len(missing)} missing')
    sys.exit(1 if bad or missing else 0)


if __name__ == '__main__':
    main()
