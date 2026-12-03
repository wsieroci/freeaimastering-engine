// Node CLI used by the quality tests: master a WAV file with the same engine the browser runs.
//   node tests/cli.mjs in.wav out.wav [style] [genre] [target] [bits] [ref.wav] [json overrides]
import fs from 'node:fs';
import { decodeWav, encodeWav } from '../dsp/wav.js';
import { master } from '../dsp/master.js';
import { resolveSettings } from '../dsp/presets.js';
import { buildReport } from '../dsp/report.js';

const [,, inp, outp, style = 'balanced', genre = 'auto', target = '', bits = '24', refp = '', overJson = '{}'] = process.argv;
const ab = f => { const b = fs.readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const { channels, fs: rate } = decodeWav(ab(inp));
const over = JSON.parse(overJson); if (target) over.target = target;
const settings = resolveSettings(style, genre, over);
let ref = null;
if (refp) { const { analyse } = await import('../dsp/master.js'); const r = decodeWav(ab(refp)); ref = analyse(r.channels, r.fs); }
const t0 = performance.now();
const res = master(channels, rate, settings, ref, null);
const ms = performance.now() - t0;
fs.writeFileSync(outp, Buffer.from(encodeWav(res.channels, rate, +bits, 1)));
const rep = buildReport(res);
console.log(JSON.stringify({ ms: Math.round(ms), target: res.decisions.lufs, tpTarget: res.decisions.tp, before: { lufs: res.before.lufs, tp: res.before.tpDb, lra: res.before.lra }, after: { lufs: res.after.lufs, tp: res.after.tpDb, lra: res.after.lra },
  eq: res.decisions.corrective.map(q => [q.fc, q.gain]), tone: res.decisions.tone.map(q => [q.role, q.gain]), stats: res.stats, mono: res.decisions.monoBass, report: rep.summary }));
