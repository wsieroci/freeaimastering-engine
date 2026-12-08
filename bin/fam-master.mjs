#!/usr/bin/env node
// fam-master – master a WAV or AIFF file with the freeaimastering.com engine: the same code the studio runs in the browser,
// called the same way (silence trim rule, decisions, render, "never quieter" fallback, fades, export), so the PCM data of
// the output is bit-identical to the browser's WAV download with the same settings.
//
//   fam-master in.wav out.wav [--target -14|-16|-11|-9|<LUFS>] [--style balanced|warm|bright|punchy|loud|gentle|transparent]
//              [--genre auto|hiphop|trap|edm|pop|rock|metal|acoustic|lofi|jazz|classical|podcast] [--ceiling auto|spotify|<dBTP>]
//              [--bits 16|24|32] [--trim auto|on|off] [--fade-in <s>] [--fade-out <s>] [--mono auto|on|off] [--multiband]
//              [--recall fam1.…] [--post-gain <dB>[,<dB>]] [--blocks] [--scratch <dir>] [--report] [--quiet]
//              [--limiter standard|clean] [--stage eq=0.5,hp=off,glue=off|<dB>,fast=off,clip=off|<dB>,lim=<dB>,lev=off,low=off,keep=off,img=off]
//
// --recall takes the string the studio shows under Advanced → Settings preset (and writes into the comment tag of every
// download); it sets every option above. --post-gain repeats the studio's Auto-ceiling step (a plain gain after its AAC
// check); the recall string of a download carries it as "post", so a recalled run reproduces the download exactly.
// Long files (more than the studio holds in memory, or with --blocks) go through the block renderer: the samples and every
// work array live in a scratch file (--scratch dir, default the system temp dir, deleted afterwards) and only a few blocks are
// in memory – the studio does the same in the browser's private storage. The output is the same, bit for bit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeWav, encodeWav, wavInfo, wavSample, wavHeader, wavPcm, rng } from '../dsp/wav.js';
import { decodeAiff, aiffInfo, aiffSample } from '../dsp/aiff.js';
import { checkInput, analyse, checkAnalysis, masterTake, checkInputS, analyseS, masterTakeS, refFromCurve } from '../dsp/master.js';
import { findSilenceS } from '../dsp/edit.js';
import { diskCtx, SubArr } from '../dsp/arr.js';
import { resolveSettings, STYLES, GENRES, TARGETS } from '../dsp/presets.js';
import { buildReport } from '../dsp/report.js';
import { findSilence, trimDefault, trimRegion } from '../dsp/edit.js';
import { mpow } from '../dsp/m.js';

const USAGE = 'usage: fam-master in.wav out.wav [--target -11] [--style balanced] [--genre auto] [--ceiling auto|spotify|-2] [--bits 24] [--trim auto|on|off] [--fade-in 0] [--fade-out 0] [--mono auto|on|off] [--multiband] [--recall fam1.…] [--post-gain dB[,dB]] [--limiter standard|clean] [--stage eq=0.5,glue=2,clip=off,lim=3,...] [--blocks] [--scratch dir] [--report] [--quiet]';
const args = process.argv.slice(2), pos = [], opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
  if (a === '--multiband' || a === '--report' || a === '--quiet' || a === '--blocks') opt[a.slice(2)] = true;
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
// R9-02: the recall string names the engine it was made with (sha256 over dsp/*.js, first 12) – say so when this is another one
if (p.engine) {
  const { createHash } = await import('node:crypto');
  const dir = new URL('../dsp/', import.meta.url), h = createHash('sha256');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort()) { h.update(f); h.update(fs.readFileSync(new URL(f, dir))); }
  const mine = h.digest('hex').slice(0, 12);
  if (mine !== p.engine) console.error(`fam-master: warning – this recall string was made with engine ${p.engine}, this is ${mine}; the output may differ slightly. For that exact file check out its tag (ENGINES.md) and run it there.`);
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
// review 9: limiter character (R9-10) and stage limits (R9-20), the same keys the studio's Advanced → Stage limits writes into over
if (opt.limiter !== undefined) { if (opt.limiter === 'clean') p.over.limiter = 'clean'; else if (opt.limiter === 'standard') delete p.over.limiter; else fail('--limiter must be standard or clean'); }
if (opt.stage !== undefined) {
  const st = {};
  for (const kv of String(opt.stage).split(',').filter(Boolean)) {
    const [k, v] = kv.split('=');
    if (!['eq', 'hp', 'glue', 'fast', 'clip', 'lim', 'lev', 'low', 'keep', 'img'].includes(k) || v === undefined) fail('unknown stage limit ' + kv);
    if (v === 'off') { st[k] = k === 'eq' ? 0 : false; continue; }
    if (v === 'on') continue;
    if (!Number.isFinite(+v) || ['hp', 'fast', 'lev', 'low', 'keep', 'img'].includes(k)) fail('stage limit ' + k + ' takes ' + (k === 'eq' ? 'a share 0-1' : ['hp', 'fast', 'lev', 'low', 'keep', 'img'].includes(k) ? 'on or off' : 'off or a number of dB'));
    st[k] = +v;
  }
  if (Object.keys(st).length) p.over.stage = st; else delete p.over.stage;
}
if (!STYLES[p.style]) fail('unknown style ' + p.style);
if (!GENRES[p.genre]) fail('unknown genre ' + p.genre);
const bits = +(opt.bits || 24); if (![16, 24, 32].includes(bits)) fail('--bits must be 16, 24 or 32');

const o = Object.assign({}, p.over); delete o.askNote;
if (p.target) o.target = p.target;
if (p.tp === 'spotify') { const r0 = resolveSettings(p.style, p.genre, o); o.tp = r0.lufs > -14 ? -2 : -1; }
else if (p.tp !== '' && p.tp !== null && p.tp !== undefined) o.tp = +p.tp;
if (p.multiband) o.multiband = true;
if (p.mono && p.mono !== 'auto') o.monoBass = p.mono === 'on';
// R9-02: a recall string with a reference curve reproduces a master made with a reference track, without the file
let ref = null;
if (p.ref && Array.isArray(p.ref.b)) { try { ref = refFromCurve({ b: p.ref.b, l: p.ref.l, t: p.ref.t }); } catch (e) { fail(e.message); } o.refStrength = +p.ref.k; o.refLoud = !!p.ref.ld; }
const settings = resolveSettings(p.style, p.genre, o);

// long file? (the studio's in-memory estimate: 4 bytes x frames x (11.6 + 4 x channels), 3 GB on a computer)
const fd0 = fs.openSync(inp, 'r'), size = fs.fstatSync(fd0).size, head = Buffer.alloc(Math.min(size, 1 << 16)); fs.readSync(fd0, head, 0, head.length, 0);
const hd = head.toString('latin1', 0, 12), kind = hd.startsWith('RIFF') && hd.slice(8, 12) === 'WAVE' ? 'wav' : hd.startsWith('FORM') ? 'aiff' : fail('input must be WAV or AIFF (convert other formats first)');
const info = kind === 'wav' ? wavInfo(new Uint8Array(head.buffer, head.byteOffset, head.length), size) : aiffInfo(new Uint8Array(head.buffer, head.byteOffset, head.length), size);
if (info.nc > 2) fail('stereo or mono input only');
const long = opt.blocks || info.n * 4 * (11.6 + 4 * info.nc) > 3e9;
if (long) { runLong(); process.exit(0); }
fs.closeSync(fd0);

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
const { dec: d, r, after } = masterTake(src, fs0, before, settings, ref, { trim, fadeIn: p.edit.fadeIn, fadeOut: p.edit.fadeOut });
const out = r.channels;
for (const g of p.post) { const k = mpow(10, g / 20); for (const x of out) for (let i = 0; i < x.length; i++) x[i] *= k; }
fs.writeFileSync(outp, Buffer.from(encodeWav(out, fs0, bits, 1)));
const post = p.post.reduce((a, v) => a + v, 0);
const res = { input: inp, output: outp, ms: Math.round(performance.now() - t0), style: p.style, genre: p.genre, target: d.lufs, ceiling: d.tp, trimmed: trim ? { start: rg.start / fs0, end: (ch0[0].length - rg.start - rg.len) / fs0 } : null,
  before: { lufs: +before.lufs.toFixed(2), truePeak: +before.tpDb.toFixed(2), lra: +before.lra.toFixed(2) }, after: { lufs: +(after.lufs + post).toFixed(2), truePeak: +(after.tpDb + post).toFixed(2), lra: +after.lra.toFixed(2) }, postGainDb: post };
if (opt.report) res.report = buildReport({ before, after, decisions: d, stats: r.stats }).items.map(i => ({ title: i.title, text: i.text }));
if (!opt.quiet) console.log(JSON.stringify(res, null, opt.report ? 1 : 0));

function runLong() {
  const t0 = performance.now(), fs0 = info.fs, n = info.n, nc = info.nc;
  const scratch = path.join(opt.scratch || os.tmpdir(), `fam-master-${process.pid}.bin`), fd = fs.openSync(scratch, 'w+');
  const io = { read: (u8, at) => fs.readSync(fd, u8, 0, u8.length, at), write: (u8, at) => fs.writeSync(fd, u8, 0, u8.length, at) };
  try {
    const ctx = diskCtx(io), IN = Array.from({ length: nc }, () => ctx.alloc(n)), F = 1 << 18;
    for (let s = 0; s < n; s += F) {
      const e = Math.min(n, s + F), b = Buffer.alloc((e - s) * nc * info.bps); fs.readSync(fd0, b, 0, b.length, info.data + s * nc * info.bps);
      const v = new DataView(b.buffer, b.byteOffset, b.length), blk = Array.from({ length: nc }, () => new Float32Array(e - s)); let q = 0;
      for (let i = 0; i < e - s; i++) for (let c = 0; c < nc; c++) { blk[c][i] = kind === 'aiff' ? aiffSample(v, q, info) : wavSample(v, q, info.fmt, info.bits); q += info.bps; }
      blk.forEach((x, c) => IN[c].write(s, x));
    }
    fs.closeSync(fd0);
    const sil = findSilenceS(ctx, IN, fs0), trim = p.edit.trim === 'auto' ? trimDefault(sil, fs0) : !!p.edit.trim;
    const rg = trimRegion(sil, fs0, trim), src = rg.start === 0 && rg.len === n ? IN : IN.map(X => new SubArr(X, rg.start, rg.len));
    checkInputS(ctx, src, fs0);
    const before = analyseS(ctx, src, fs0); checkAnalysis(before);
    const { dec: d, r, after } = masterTakeS(ctx, src, fs0, before, settings, ref, { trim, fadeIn: p.edit.fadeIn, fadeOut: p.edit.fadeOut });
    const steps = p.post.map(g => mpow(10, g / 20)), out = r.channels, m = out[0].n;
    // the output, block by block (post gains applied one after the other, as the studio's Auto ceiling does)
    const fo = fs.openSync(outp, 'w'), bps = bits / 8; fs.writeSync(fo, wavHeader(m, out.length, fs0, bits), 0, 44, 0);
    const rr = rng(1), B = 1 << 16; let at = 44;
    for (let s = 0; s < m; s += B) {
      const e = Math.min(m, s + B), xs = out.map(X => { const x = X.read(s, e).slice(); for (const g of steps) for (let i = 0; i < x.length; i++) x[i] *= g; return x; });
      const u8 = new Uint8Array((e - s) * out.length * bps); wavPcm(xs, s, e, bits, rr, new DataView(u8.buffer), 0); fs.writeSync(fo, u8, 0, u8.length, at); at += u8.length;
    }
    fs.closeSync(fo);
    const post = p.post.reduce((a, v) => a + v, 0);
    const res = { input: inp, output: outp, ms: Math.round(performance.now() - t0), blocks: true, scratchPeakMB: Math.round(ctx.heap.peak / 1e6), style: p.style, genre: p.genre, target: d.lufs, ceiling: d.tp, trimmed: trim ? { start: rg.start / fs0, end: (n - rg.start - rg.len) / fs0 } : null,
      before: { lufs: +before.lufs.toFixed(2), truePeak: +before.tpDb.toFixed(2), lra: +before.lra.toFixed(2) }, after: { lufs: +(after.lufs + post).toFixed(2), truePeak: +(after.tpDb + post).toFixed(2), lra: +after.lra.toFixed(2) }, postGainDb: post };
    if (opt.report) res.report = buildReport({ before, after, decisions: d, stats: r.stats }).items.map(i => ({ title: i.title, text: i.text }));
    if (!opt.quiet) console.log(JSON.stringify(res, null, opt.report ? 1 : 0));
  } finally { fs.closeSync(fd); fs.unlinkSync(scratch); }
}
