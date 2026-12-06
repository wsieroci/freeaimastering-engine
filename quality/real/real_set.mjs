// Real-music acceptance set (REVIEW_FABLE_2 task 7): 31 quiet, dynamic FMA tracks (tests/quality/real_set.json, none in the
// profile set) mastered with four settings each. Writes one JSON row per render and prints the acceptance summary.
//   node quality/real/real_set.mjs <mp3 dir> <out.jsonl> [workers=8] [engine dir=dsp] [cache dir]
// Two sets since the third review (2026-11-30): RS_SET=dev (default) = real_set.json, the 31 tracks every engine round
// was tuned on; RS_SET=test = real_set_test.json, 33 held-out tracks (no track or artist of the dev set). NEVER tune a
// constant on the test set: run it only to accept or reject a change that was decided on dev.
// Decoded audio is cached as raw f32 (stereo 44.1 kHz) in the cache dir so re-runs skip ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const [,, MP3, OUTF, NW = '8', ENG = path.join(HERE, '../../dsp'), CACHE = ''] = process.argv;
const SEL = JSON.parse(fs.readFileSync(path.join(HERE, process.env.RS_SET === 'test' ? 'real_set_test.json' : 'real_set.json'), 'utf8'));
const G = { classical: 'classical', edm: 'edm', folk: 'acoustic', hiphop: 'hiphop', metal: 'metal', rock: 'rock', jazz: 'jazz', pop: 'pop', spoken: 'podcast', lofi: 'lofi', trap: 'trap' };
export const RUNS = [['balanced', 'auto', 'streaming', 'any14'], ['balanced', 'G', null, 'genreDefault'], ['balanced', 'G', 'competitive', 'g11'], ['loud', 'G', 'loud', 'g9']];

function load(id) {
  const cf = CACHE && path.join(CACHE, id + '.f32');
  let raw;
  if (cf && fs.existsSync(cf)) raw = fs.readFileSync(cf);
  else {
    raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(MP3, String(id).padStart(6, '0') + '.mp3'), '-f', 'f32le', '-ac', '2', '-ar', '44100', '-'], { maxBuffer: 1 << 30 });
    if (cf) fs.writeFileSync(cf, raw);
  }
  const f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2), n = f.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
  return [L, R];
}

async function worker(part, np) {
  const M = await import(path.resolve(ENG, 'master.js')); const { master } = M;
  const { resolveSettings } = await import(path.resolve(ENG, 'presets.js'));
  const { BANDS } = await import(path.resolve(ENG, 'analysis.js'));
  const { buildReport } = await import(path.resolve(ENG, 'report.js'));
  const F = await import(path.resolve(ENG, 'filters.js'));
  const ids = process.env.RS_IDS ? process.env.RS_IDS.split(',').map(Number) : null;
  for (const t of SEL.filter(t => !ids || ids.includes(t.id)).filter((_, i) => i % np === part)) {
    const ch = load(t.id);
    for (const [style, g, target, key] of RUNS.filter(r => !process.env.RS_KEYS || process.env.RS_KEYS.split(',').includes(r[3]))) {
      const genre = g === 'G' ? G[t.cat] : g;
      const s = resolveSettings(style, genre, { ...(target ? { target } : {}), ...JSON.parse(process.env.RS_OV || '{}') });
      const t0 = performance.now(); let r;
      try { r = master(ch, 44100, s, null); } catch (e) { console.log(JSON.stringify({ id: t.id, cat: t.cat, key, err: e.message })); continue; }
      const ms = performance.now() - t0;
      const b = r.before.spectrum.bands, a = r.after.spectrum.bands, d = [];
      for (let i = 0; i < BANDS.length; i++) if (BANDS[i] >= 100 && BANDS[i] <= 8000 && b[i] > -100) d.push(a[i] - b[i]);
      d.sort((x, y) => x - y); const off = d[d.length >> 1];
      const ch2 = {}; BANDS.forEach((fq, i) => { if (b[i] > -100 && fq >= 40 && fq <= 12500) ch2[fq] = a[i] - b[i] - off; });
      const near = f0 => { let bk = null, bd = 9; for (const k of Object.keys(ch2)) { const dd = Math.abs(Math.log2(k / f0)); if (dd < bd) { bd = dd; bk = k; } } return bd < 0.2 ? +ch2[bk].toFixed(2) : null; };
      const st = r.stats, rep = buildReport(r), nl = nlResidual(ch, r, 44100, F, M);
      console.log(JSON.stringify({ id: t.id, cat: t.cat, key, style, genre, tgt: r.decisions.lufs, tpTgt: r.decisions.tp, inL: +r.before.lufs.toFixed(2), outL: +r.after.lufs.toFixed(2),
        miss: +(r.after.lufs - r.decisions.lufs).toFixed(2), capped: !!st.capped, best: st.bestClean ?? null, inPLR: +(r.before.tpDb - r.before.lufs).toFixed(1), outPLR: +(r.after.tpDb - r.after.lufs).toFixed(1),
        inLRA: +r.before.lra.toFixed(1), outLRA: +r.after.lra.toFixed(1), limMax: +st.limMaxGr.toFixed(2), limP999: st.limP999 !== undefined ? +st.limP999.toFixed(2) : null, limFrac: +st.limFrac.toFixed(2),
        lev: st.lev ? +st.lev.maxGr.toFixed(1) : 0, clipRed: st.clip ? +st.clip.maxRed.toFixed(1) : 0, low: st.low ? +st.low.maxGr.toFixed(1) : 0, tp: +st.tpOut.toFixed(2),
        c63: near(63), c80: near(80), c160: near(160), c250: near(250), c3150: near(3150), c8000: near(8000), c12500: near(12500), c4000: near(4000), c6300: near(6300), mono: r.decisions.monoBass,
        fast: st.comp && st.comp.fast ? +st.comp.fast.maxGr.toFixed(1) : 0, glue: st.comp && !st.comp.skipped ? +(st.comp.maxGr || 0).toFixed(1) : 0, clipFlag: !!r.decisions.clipped, nl: nl.all, nlLoud: nl.loud, ms: Math.round(ms), sec: Math.round(r.before.seconds), summary: rep.summary }));
    }
  }
}

// Distortion proxy (2026-11-30): the part of the master that no slowly varying gain can explain. The input goes through
// the same LINEAR stages the engine applied (clean-up high-pass, EQ, tone, width/mono bass, bass/top shelves); both it and
// the master are split at 120 Hz (zero-phase) and, per 10 ms block, band and channel, the best single gain is fitted.
// What is left (clipping, fast limiter modulation inside 10 ms, IMD) is reported in dB relative to the master's energy:
// 'all' over every active block, 'loud' over the loudest 10 % of blocks. Lower = cleaner. Same for any engine version.
export function nlResidual(input, r, fs, F, M) {
  const d = r.decisions, n = input[0].length, nc = input.length;
  const des = q => F.biquad(q.type, fs, q.fc, q.gain || 0, q.Q);
  // M (optional, the engine's master.js module): use its own EQ stage (zero-phase on dense inputs since PRO-05)
  const cas = M && M.eqStage ? [] : [...(d.hp ? [des(d.hp)] : []), ...d.corrective.map(des), ...d.tone.map(des)];
  if (r.stats.bassComp) cas.push(F.biquad('lowshelf', fs, 130, r.stats.bassComp, 0.7));
  if (r.stats.topComp > 0) cas.push(F.biquad('highshelf', fs, Math.min(5000, fs * 0.3), r.stats.topComp, 0.7));
  const pre = M && M.eqStage ? M.eqStage(input.map(x => Float32Array.from(x)), fs, d) : input;
  const ref = pre.map(x => F.applyCascade(x, cas, new Float32Array(n)));
  // the stereo stage, plus the side correction of PRO-15 (stats.widthFix, a linear M/S gain – not distortion)
  const wf = r.stats.widthFix ? Math.pow(10, r.stats.widthFix / 20) : 1;
  if (nc === 2 && (d.monoBass || Math.abs(d.width - 1) > 0.01 || wf !== 1)) {
    const [L, R] = ref, S = new Float32Array(n); for (let i = 0; i < n; i++) S[i] = 0.5 * (L[i] - R[i]);
    const lowS = d.monoBass ? F.lowpassZP(S, fs, d.monoFreq) : null;
    for (let i = 0; i < n; i++) { const m = 0.5 * (L[i] + R[i]), s = (lowS ? S[i] - lowS[i] : S[i]) * d.width * wf; L[i] = m + s; R[i] = m - s; }
  }
  const B = Math.round(fs * 0.01), nb = Math.ceil(n / B), eo = new Float64Array(nb), er = new Float64Array(nb);
  for (let c = 0; c < nc; c++) {
    const o = r.channels[c], x = ref[c], oL = F.lowpassZP(o, fs, 120), xL = F.lowpassZP(x, fs, 120);
    for (let b = 0; b < nb; b++) {
      const a = b * B, e = Math.min(n, a + B);
      for (const hi of [0, 1]) {
        let oo = 0, xx = 0, ox = 0;
        for (let i = a; i < e; i++) { const ov = hi ? o[i] - oL[i] : oL[i], xv = hi ? x[i] - xL[i] : xL[i]; oo += ov * ov; xx += xv * xv; ox += ov * xv; }
        eo[b] += oo; er[b] += Math.max(0, oo - (xx > 0 ? ox * ox / xx : 0));
      }
    }
  }
  const idx = Array.from(eo.keys()).filter(b => eo[b] > 1e-9 * B).sort((p, q) => eo[q] - eo[p]);
  const db = list => { let a = 0, b = 0; for (const k of list) { a += er[k]; b += eo[k]; } return b > 0 ? +(10 * Math.log10(a / b + 1e-12)).toFixed(1) : null; };
  return { all: db(idx), loud: db(idx.slice(0, Math.max(1, Math.round(idx.length * 0.1)))) };
}

export function summarize(rows) {
  const by = k => rows.filter(r => r.key === k && !r.err);
  const within = (k, tol) => by(k).filter(r => Math.abs(r.miss) <= tol).length;
  const med = a => { const v = a.filter(x => x !== null && x !== undefined).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
  const o = { n: SEL.length };
  for (const k of ['any14', 'genreDefault', 'g11', 'g9']) {
    const R = by(k);
    if (!R.length) continue;
    o[k] = { n: R.length, within05: within(k, 0.5), within03: within(k, 0.3), shortBy1: R.filter(r => r.miss < -1).length, medLimMax: med(R.map(r => r.limMax)), limMaxLe5: R.filter(r => r.limMax <= 5).length,
      tpOver: R.filter(r => r.tp > r.tpTgt + 1e-6).length, medOutLRA: med(R.map(r => r.outLRA)), medOutPLR: med(R.map(r => r.outPLR)), cut8k: R.filter(r => r.c8000 !== null && r.c8000 < -1.5).length,
      med80: med(R.map(r => r.c80)), medNl: med(R.map(r => r.nl)), medNlLoud: med(R.map(r => r.nlLoud)), maxNlLoud: Math.max(...R.map(r => r.nlLoud ?? -99)),
      medMs: med(R.map(r => r.ms)), maxMs: Math.max(...R.map(r => r.ms)),
      // third review: fast compressor's real gain reduction, masters quieter than an input below the target, distribution of misses
      fastRuns: R.filter(r => r.fast > 0).length, medFast: med(R.filter(r => r.fast > 0).map(r => r.fast)), maxFast: Math.max(0, ...R.map(r => r.fast || 0)),
      quieterThanIn: R.filter(r => r.inL < r.tgt - 0.5 && r.outL < r.inL - 0.1).length, clipFlag: R.filter(r => r.clipFlag).length,
      missHist: [-99, -2, -1, -0.5, -0.3, 0.3].map((a, i, A) => R.filter(r => r.miss >= a && r.miss < (A[i + 1] ?? 99)).length),
      c80beatAbs3: R.filter(r => ['edm', 'hiphop', 'trap', 'rock', 'metal', 'pop', 'lofi'].includes(r.cat) && r.c80 !== null && Math.abs(r.c80) > 3).length };
  }
  o.trap80 = rows.filter(r => r.cat === 'trap' && r.genre === 'trap' && r.key === 'genreDefault').map(r => r.c80);
  o.trap80_14 = rows.filter(r => r.cat === 'trap' && r.key === 'any14').map(r => r.c80);
  return o;
}

// run only when started directly (equal_loudness.mjs imports nlResidual from here)
const MAIN = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (MAIN && process.env.RS_PART !== undefined) await worker(+process.env.RS_PART, +process.env.RS_NP);
else if (MAIN && MP3) {
  const np = +NW, out = fs.createWriteStream(OUTF), jobs = [];
  for (let p = 0; p < np; p++) jobs.push(new Promise(res => {
    const c = spawn(process.execPath, ['--max-old-space-size=4096', fileURLToPath(import.meta.url), MP3, OUTF, NW, ENG, CACHE], { env: { ...process.env, RS_PART: p, RS_NP: np }, stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = ''; c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { out.write(buf.slice(0, i + 1)); buf = buf.slice(i + 1); } }); c.on('close', res);
  }));
  await Promise.all(jobs); out.end();
  await new Promise(r => out.on('finish', r));
  const rows = fs.readFileSync(OUTF, 'utf8').trim().split('\n').map(JSON.parse);
  console.log(JSON.stringify(summarize(rows), null, 1));
}
