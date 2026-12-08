// Block renderer (PRO-12, 2026-12-04): the same song mastered in memory (one block) and in small blocks – in memory and on
// a disk scratch file – must give the same samples bit for bit, on the loud path (fast compressor, low band, clipper,
// limiter search), with the de-esser, three-band compression, mono bass and fades.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { analyseS, masterTakeS } from '../dsp/master.js';
import { resolveSettings } from '../dsp/presets.js';
import { MemArr, memCtx, diskCtx, wholeOf } from '../dsp/arr.js';
import { demoSong } from '../dsp/demo.js';

const FS = 44100, SRC = demoSong(FS, 14);
const sha = chs => { const h = crypto.createHash('sha256'); for (const c of chs) h.update(Buffer.from(c.buffer, c.byteOffset, c.byteLength)); return h.digest('hex'); };
function run(ctx, s, edit) {
  const IN = SRC.map(x => { const A = ctx.alloc(x.length); A.write(0, Float32Array.from(x)); return A; });
  const before = analyseS(ctx, IN, FS), { r, after } = masterTakeS(ctx, IN, FS, before, s, null, edit);
  return { sha: sha(r.channels.map(wholeOf)), lufs: after.lufs };
}
const CASES = [['loud', 'edm', { target: 'loud' }, null], ['balanced', 'auto', { target: 'streaming', deess: 4 }, null], ['warm', 'hiphop', { multiband: true, monoBass: true, width: 0.8 }, { fadeIn: 1, fadeOut: 3 }],
  ['punchy', 'auto', {}, null], ['balanced', 'rock', { punch: 1 }, null]];   // transient shaper (2026-12-08): state carried across blocks
for (const [style, genre, over, edit] of CASES) {
  test(`block renderer = in-memory render (${style}, ${genre}, ${JSON.stringify(over)})`, () => {
    const s = resolveSettings(style, genre, over), a = run(memCtx(), s, edit);
    const small = run({ BL: 3 * 8192, alloc: n => new MemArr(n), mem: true }, s, edit);
    const file = path.join(os.tmpdir(), `fam-blocks-${process.pid}.bin`), fd = fs.openSync(file, 'w+');
    try {
      const disk = run(diskCtx({ read: (u8, at) => fs.readSync(fd, u8, 0, u8.length, at), write: (u8, at) => fs.writeSync(fd, u8, 0, u8.length, at) }, 5 * 8192), s, edit);
      assert.equal(small.sha, a.sha); assert.equal(disk.sha, a.sha); assert.equal(disk.lufs, a.lufs);
    } finally { fs.closeSync(fd); fs.unlinkSync(file); }
  });
}
