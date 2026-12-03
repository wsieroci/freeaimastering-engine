// FLAC encoder: decode with ffmpeg (if installed) and compare samples bit-exactly; check the file is smaller than WAV.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { encodeFlac } from '../dsp/flac.js';
import { rng } from '../dsp/wav.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
function signal(fs_, sec, nc) {
  const r = rng(4), n = Math.round(fs_ * sec);
  return Array.from({ length: nc }, (_, c) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * (220 + 110 * c) * i / fs_) * Math.exp(-((i / fs_) % 1) * 2) + 0.05 * (r() - 0.5) + (i === 1000 ? 0.4 : 0)));
}
for (const [bits, nc, fs_] of [[24, 2, 48000], [16, 2, 44100], [24, 1, 96000], [16, 2, 8000]]) {
  test(`FLAC ${bits}-bit ${nc} ch ${fs_} Hz decodes bit-exactly`, { skip: !hasFfmpeg }, () => {
    const ch = signal(fs_, 3.3, nc), buf = Buffer.from(encodeFlac(ch, fs_, bits, 1)), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flac-'));
    const f = path.join(dir, 'a.flac'); fs.writeFileSync(f, buf);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', bits === 16 ? 's16le' : 's32le', '-'], { maxBuffer: 1 << 28 });
    assert.equal(r.status, 0, String(r.stderr));
    const dec = bits === 16 ? new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 2) : new Int32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4);
    const full = Math.pow(2, bits - 1) - 1, rr = rng(1);
    const n = ch[0].length; assert.equal(dec.length, n * nc);
    const want = ch.map(x => Int32Array.from(x, s => { const v = Math.round(s * full + (bits === 16 ? rr() - rr() : 0)); return Math.max(-full - 1, Math.min(full, v)); }));
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      const v = want[c][i];
      const got = bits === 24 ? dec[i * nc + c] >> 8 : dec[i * nc + c];
      if (got !== v) assert.fail(`sample ${i} ch ${c}: ${got} != ${v}`);
    }
    assert.ok(buf.length < n * nc * bits / 8, 'not smaller than PCM');
    fs.rmSync(dir, { recursive: true });
  });
}
