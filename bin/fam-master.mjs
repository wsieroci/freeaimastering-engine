#!/usr/bin/env node
// fam-master – master a WAV or AIFF file with the freeaimastering.com engine: the same code the studio runs in the browser,
// called the same way (silence trim rule, decisions, render, "never quieter" fallback, fades, export), so the PCM data of
// the output is bit-identical to the browser's WAV download with the same settings.
//
//   fam-master in.wav out.wav [--target -14|-16|-11|-9|<LUFS>] [--style balanced|warm|bright|punchy|loud|gentle|transparent]
//              [--genre auto|hiphop|trap|edm|pop|rock|metal|acoustic|lofi|jazz|classical|podcast] [--ceiling auto|spotify|<dBTP>]
//              [--bits 16|24|32] [--trim auto|on|off] [--fade-in <s>] [--fade-out <s>] [--mono auto|on|off] [--multiband]
//              [--recall fam1.…] [--post-gain <dB>[,<dB>]] [--report] [--quiet]
//
// --recall takes the string the studio shows under Advanced → Settings preset (and writes into the comment tag of every
// download); it sets every option above. --post-gain repeats the studio's Auto-ceiling step (a plain gain after its AAC
// check); the recall string of a download carries it as "post", so a recalled run reproduces the download exactly.
import fs from 'node:fs';
import { decodeWav, encodeWav } from '../dsp/wav.js';
import { decodeAiff } from '../dsp/aiff.js';
import { checkInput, analyse, checkAnalysis, masterTake } from '../dsp/master.js';
import { resolveSettings, STYLES, GENRES, TARGETS } from '../dsp/presets.js';
import { buildReport } from '../dsp/report.js';
import { findSilence, trimDefault, trimRegion } from '../dsp/edit.js';
import { mpow } from '../dsp/m.js';

const USAGE = 'usage: fam-master in.wav out.wav [--target -14] [--style balanced] [--genre auto] [--ceiling auto|spotify|-2] [--bits 24] [--trim auto|on|off] [--fade-in 0] [--fade-out 0] [--mono auto|on|off] [--multiband] [--recall fam1.…] [--post-gain dB[,dB]] [--report] [--quiet]';
const args = process.argv.slice(2), pos = [], opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
  if (a === '--multiband' || a === '--report' || a === '--quiet') opt[a.slice(2)] = true;
  else if (a.startsWith('--')) { const [k, v] = a.includes('=') ? a.slice(2).split(/=(.*)/s) : [a.slice(2), args[++i]]; if (v === undefined) fail(`missing value for --${k}`); opt[k] = v; }
  else pos.push(a);
}
function fail(msg) { console.error('fam-master: ' + msg + '\n' + USAGE); process.exit(2); }
if (pos.length !== 2) fail('need an input and an output file');
const [inp, outp] = pos;

// settings exactly as the studio builds them (app-main.js settings() + presetNow())
let p = { style: 'balanced', genre: 'auto', target: null, over: {}, tp: '', mono: 'auto', multiband: false, edit: { trim: 'auto', fadeIn: 0, fadeOut: 0 }, post: [] };
if (opt.recall) {
  const t = String(opt.recall).trim();
  if (!t.startsWith('fam1.')) fail('a recall string starts with fam1.');
  const r = JSON.parse(Buffer.from(t.slice(5).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  if (r.app !== 'freeaimastering.com' || r.v !== 1) fail('not a freeaimastering.com recall string');
  p = Object.assign(p, r, { edit: Object.assign({}, p.edit, r.edit || {}), post: r.post || [] });
}
if (opt.style) p.style = opt.style;
if (opt.genre) p.genre = opt.genre;
if (opt.target !== undefined) {
  const v = String(opt.target), key = TARGETS[v] ? v : Object.keys(TARGETS).find(k => TARGETS[k].lufs === +v && k !== 'podcast');
  if (key) { p.target = key; delete p.over.lufs; } else if (Number.isFinite(+v)) { p.target = null; p.over.lufs = +v; } else fail('unknown target ' + v);
}
if (opt.ceiling !== undefined) p.tp = opt.ceiling === 'auto' ? '' : opt.ceiling;
if (opt.mono) p.mono = opt.mono;
if (opt.multiband) p.multiband = true;
if (opt.trim) p.edit.trim = opt.trim === 'auto' ? 'auto' : opt.trim === 'on';
if (opt['fade-in'] !== undefined) p.edit.fadeIn = +opt['fade-in'];
if (opt['fade-out'] !== undefined) p.edit.fadeOut = +opt['fade-out'];
if (opt['post-gain'] !== undefined) p.post = String(opt['post-gain']).split(',').filter(Boolean).map(Number);
if (!STYLES[p.style]) fail('unknown style ' + p.style);
if (!GENRES[p.genre]) fail('unknown genre ' + p.genre);
const bits = +(opt.bits || 24); if (![16, 24, 32].includes(bits)) fail('--bits must be 16, 24 or 32');

const o = Object.assign({}, p.over); delete o.askNote;
if (p.target) o.target = p.target;
if (p.tp === 'spotify') { const r0 = resolveSettings(p.style, p.genre, o); o.tp = r0.lufs > -14 ? -2 : -1; }
else if (p.tp !== '' && p.tp !== null && p.tp !== undefined) o.tp = +p.tp;
if (p.multiband) o.multiband = true;
if (p.mono && p.mono !== 'auto') o.monoBass = p.mono === 'on';
const settings = resolveSettings(p.style, p.genre, o);

// decode as the studio does (own WAV / AIFF readers)
const b = fs.readFileSync(inp), ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), h = b.toString('latin1', 0, 12);
const dec = h.startsWith('RIFF') && h.slice(8, 12) === 'WAVE' ? decodeWav(ab) : h.startsWith('FORM') ? decodeAiff(ab) : fail('input must be WAV or AIFF (convert other formats first)');
const ch0 = dec.channels, fs0 = dec.fs;
if (ch0.length > 2) fail('stereo or mono input only');

// silence trim: the studio's rule (on by default when there is > 1 s at the start or > 3 s at the end)
const sil = findSilence(ch0, fs0), trim = p.edit.trim === 'auto' ? trimDefault(sil, fs0) : !!p.edit.trim;
const rg = trimRegion(sil, fs0, trim), src = rg.start === 0 && rg.len === ch0[0].length ? ch0 : ch0.map(c => c.subarray(rg.start, rg.start + rg.len));
checkInput(src, fs0);
const before = analyse(src, fs0); checkAnalysis(before);
const t0 = performance.now();
const { dec: d, r, after } = masterTake(src, fs0, before, settings, null, { trim, fadeIn: p.edit.fadeIn, fadeOut: p.edit.fadeOut });
const out = r.channels;
for (const g of p.post) { const k = mpow(10, g / 20); for (const x of out) for (let i = 0; i < x.length; i++) x[i] *= k; }
fs.writeFileSync(outp, Buffer.from(encodeWav(out, fs0, bits, 1)));
const post = p.post.reduce((a, v) => a + v, 0);
const res = { input: inp, output: outp, ms: Math.round(performance.now() - t0), style: p.style, genre: p.genre, target: d.lufs, ceiling: d.tp, trimmed: trim ? { start: rg.start / fs0, end: (ch0[0].length - rg.start - rg.len) / fs0 } : null,
  before: { lufs: +before.lufs.toFixed(2), truePeak: +before.tpDb.toFixed(2), lra: +before.lra.toFixed(2) }, after: { lufs: +(after.lufs + post).toFixed(2), truePeak: +(after.tpDb + post).toFixed(2), lra: +after.lra.toFixed(2) }, postGainDb: post };
if (opt.report) res.report = buildReport({ before, after, decisions: d, stats: r.stats }).items.map(i => ({ title: i.title, text: i.text }));
if (!opt.quiet) console.log(JSON.stringify(res, null, opt.report ? 1 : 0));
