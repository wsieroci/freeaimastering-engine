// Mix check: what is wrong with a mix BEFORE mastering, in plain language, each item with a fix for the DAW.
// Every verdict compares a measurement with a fixed technical limit (clipping, phase, headroom) or with the range of
// released tracks we measured in the chosen genre (spectrum, dynamics) – profiles.js, src/data/pipeline/.
import { BANDS } from './analysis.js';
import { targetProfile, GENRES } from './presets.js';
import { PROFILES } from './profiles.js';

const mf1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('-', '−');
const pct = v => Math.round(v) + ' %';

// Average excess (dB) of the aligned spectrum over the 75th percentile (up) or under the 25th percentile (down) in a range.
function bandExcess(measured, prof, lo, hi) {
  const nb = BANDS.length, diffs = [];
  for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && measured[b] > -100) diffs.push(measured[b] - prof.med[b]);
  diffs.sort((x, y) => x - y);
  const off = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0;
  let up = 0, dn = 0, k = 0, dev = 0;
  for (let b = 0; b < nb; b++) {
    if (BANDS[b] < lo || BANDS[b] > hi || !(measured[b] > -100)) continue;
    const d = measured[b] - off;
    up += Math.max(0, d - prof.hi[b]); dn += Math.max(0, prof.lo[b] - d); dev += d - prof.med[b]; k++;
  }
  return k ? { up: up / k, down: dn / k, dev: dev / k } : { up: 0, down: 0, dev: 0 };
}

// Share of measured released tracks in the genre with a value below v (uses the stored percentiles, linear between them).
function rankIn(stats, key, v) {
  const p = stats && stats[key]; if (!p) return null;
  const xs = [[0.1, p[0]], [0.25, p[1]], [0.5, p[2]], [0.75, p[3]], [0.9, p[4]]];
  if (v <= xs[0][1]) return 5; if (v >= xs[4][1]) return 95;
  for (let i = 0; i < 4; i++) if (v <= xs[i + 1][1]) { const [a, va] = xs[i], [b, vb] = xs[i + 1]; return Math.round(100 * (a + (b - a) * (v - va) / Math.max(1e-9, vb - va))); }
  return 50;
}

export function mixCheck(an, genre = 'auto', extra = {}) {
  const items = [], prof = targetProfile(genre), g = GENRES[genre] || GENRES.auto;
  const stats = (PROFILES.stats || {})[prof.key] || (PROFILES.stats || {}).all;
  const who = genre === 'auto' ? 'released tracks we measured (all genres)' : `released ${g.name.toLowerCase()} tracks we measured`;
  const add = (k, level, title, text, fix) => items.push({ k, level, title, text, fix });
  const c = an.clip || {}, sp = an.spectrum, plr = an.tpDb - an.lufs;
  // 1. clipping and headroom
  if (c.clipPerMin > 3) add('clip', 'bad', 'Clipping', `${c.clipRuns} flat-topped peaks (${Math.round(c.clipPerMin)} per minute). Clipped peaks are distorted and mastering cannot repair them.`, 'Lower the master fader (or the loudest tracks) until the peaks sit around −6 dBFS, switch off any limiter or clipper on the master bus, and export again as 24-bit WAV.');
  else if (c.clipRuns > 0) add('clip', 'warn', 'A few clipped peaks', `${c.clipRuns} short flat-topped peaks. Usually inaudible, but they show the mix is hitting full scale.`, 'Leave 3–6 dB of headroom: pull the master fader down a few dB before exporting.');
  else add('clip', 'ok', 'No clipping', 'No flat-topped peaks.', '');
  // samples above full scale: intact in a float or lossy file, clipped as soon as it is exported as 16- or 24-bit
  if (c.overs > 0) add('overs', 'warn', 'Above full scale', `${c.overs} samples above 0 dBFS (peak ${mf1(an.peakDb)} dBFS). Nothing is lost in this file, but a 16- or 24-bit export of the same mix would clip there.`, 'Pull the master fader down until the peaks stay under 0 dBFS before you export a fixed-point file.');
  if (an.peakDb > -0.3) add('headroom', 'warn', 'No headroom', `The highest sample is at ${mf1(an.peakDb)} dBFS (true peak ${mf1(an.tpDb)} dBTP). Mastering works best with room above the peaks.`, 'Export the mix with peaks around −6 to −3 dBFS. Level does not matter for quality in a 24-bit or 32-bit float file.');
  else add('headroom', 'ok', 'Headroom', `Peaks at ${mf1(an.peakDb)} dBFS – room for mastering.`, '');
  if (an.lufs > -11 && plr < 9.5) add('limited', 'warn', 'Your mix is already limited', `${mf1(an.lufs)} LUFS with a peak-to-loudness ratio of ${mf1(plr)} dB looks like a master, not a mix. A second limiter on top only adds distortion.`, 'Bypass the limiter/maximizer on your master bus and export again; let mastering do the loudness.');
  if (an.lufs < -35) add('quiet', 'warn', 'Very quiet export', `${mf1(an.lufs)} LUFS. A 16-bit file this quiet has audible noise once it is raised to streaming level.`, 'Export as 24-bit or 32-bit float, or raise the master fader before exporting.');
  // 2. stereo and phase
  if (an.channels > 1) {
    if (sp.corr < 0.2) add('phase', 'bad', 'Mono compatibility', `Left and right are weakly correlated (${sp.corr.toFixed(2)}). Parts of the mix will drop out on phones, mono speakers and some clubs.`, 'Check wide effects (stereo wideners, Haas delays, chorus on bass) by switching the master to mono in your DAW.');
    else if (sp.corr < 0.5) add('phase', 'warn', 'Very wide stereo', `Correlation ${sp.corr.toFixed(2)}: a lot of side signal. Fine for ambient music, risky for songs that need a solid centre.`, 'Listen in mono: if the vocal or the snare gets quieter, narrow the widest effects.');
    else add('phase', 'ok', 'Mono compatibility', `Correlation ${sp.corr.toFixed(2)} – the mix holds together in mono.`, '');
    if ((sp.lowCorr ?? 1) < 0.2) add('lowphase', 'bad', 'Bass out of phase', `The low end (below 120 Hz) has a correlation of ${(sp.lowCorr).toFixed(2)}: left and right partly cancel. The bass will be thin in mono.`, 'Make kick, bass and 808 mono below about 120 Hz; look for stereo effects or phase-flipped layers on the low instruments.');
    else if (sp.sideLowRatioDb > -8) add('widebass', 'warn', 'Wide low end', `The side signal below 120 Hz is only ${mf1(-sp.sideLowRatioDb)} dB under the centre. Wide bass loses punch on mono systems and vinyl.`, 'Keep the low end in the centre (a mono utility below 120 Hz on the bass bus). The mastering studio can also do it for you.');
    if (extra.balanceDb !== undefined && Math.abs(extra.balanceDb) > 1.5) add('balance', 'warn', 'Left/right balance', `The ${extra.balanceDb > 0 ? 'left' : 'right'} channel is ${mf1(Math.abs(extra.balanceDb))} dB louder than the other.`, 'Check panning of the loudest elements (vocal, kick, bass, snare should usually be centred).');
  } else add('mono', 'ok', 'Mono file', 'One channel: no stereo or phase problems possible.', '');
  // 3. tone against the genre range
  const sub = bandExcess(sp.bands, prof, 25, 50), low = bandExcess(sp.bands, prof, 50, 150), mud = bandExcess(sp.bands, prof, 160, 500),
    box = bandExcess(sp.bands, prof, 500, 1000), harsh = bandExcess(sp.bands, prof, 1600, 5000), top = bandExcess(sp.bands, prof, 5000, 12000);
  const tone = [
    [sub.up > 1.5, 'sub', 'Sub-bass build-up', `Below 50 Hz your mix has about ${mf1(sub.up)} dB more energy than 75 % of the ${who}. On big speakers that is boom or rumble; on small ones it only eats headroom.`, 'High-pass everything that does not need sub (guitars, vocals, pads, reverbs) around 30–80 Hz; check the 808/kick tail.'],
    [low.up > 1.5, 'bass', 'Heavy bass', `50–150 Hz sits about ${mf1(low.up)} dB above the range of the ${who}.`, 'Lower the bass or kick a little, or cut 1–2 dB around their shared frequency so they do not stack.'],
    [low.down > 2, 'bass', 'Light bass', `50–150 Hz sits about ${mf1(low.down)} dB under the range of the ${who}.`, 'Bring up bass and kick, or check them on headphones – small monitors often hide the low end.'],
    [mud.up > 1.2, 'mud', 'Muddy low mids', `160–500 Hz has about ${mf1(mud.up)} dB more energy than 75 % of the ${who} – usually heard as muddiness.`, 'Cut 2–3 dB around 200–400 Hz on guitars, pads, keys or the vocal (not all of them – find the one that builds up).'],
    [box.up > 1.2, 'box', 'Boxy mids', `500 Hz–1 kHz sits about ${mf1(box.up)} dB above the range of the ${who}.`, 'Narrow cuts around 500–800 Hz on drums (toms, snare) or the vocal.'],
    [harsh.up > 1.2, 'harsh', 'Harsh upper mids', `1.6–5 kHz has about ${mf1(harsh.up)} dB more energy than 75 % of the ${who} – often heard as harshness or listening fatigue.`, 'Find the loudest element around 2–4 kHz (distorted guitars, cymbals, synths, vocal edge) and cut 1–3 dB there, or use a dynamic EQ.'],
    [harsh.down > 2, 'harsh', 'Recessed upper mids', `1.6–5 kHz sits about ${mf1(harsh.down)} dB under the range of the ${who}: vocals and guitars may lack definition.`, 'A broad boost of 1–2 dB around 2–3 kHz on the vocal or guitars, or less low-mid elsewhere.'],
    [top.up > 1.5, 'top', 'Sharp top end', `5–12 kHz has about ${mf1(top.up)} dB more energy than 75 % of the ${who}: sibilance or hiss is likely.`, 'De-ess the vocal; lower hi-hats/cymbals; check bright reverbs.'],
    [top.down > 2.5, 'top', 'Dull top end', `5–12 kHz sits about ${mf1(top.down)} dB under the range of the ${who}.`, 'A gentle high shelf (+1–2 dB above 8 kHz) on the mix bus or the vocal; check that no master-bus plugin rolls off the top.'],
  ];
  let toneHits = 0;
  for (const [cond, k, title, text, fix] of tone) if (cond) { add(k, 'warn', title, text, fix); toneHits++; }
  if (!toneHits) add('tone', 'ok', 'Tonal balance', `Every frequency range sits inside or close to the range of the ${who}.`, '');
  // 4. dynamics against the genre
  const rP = rankIn(stats, 'plr', plr), rL = rankIn(stats, 'lra', an.lra);
  if (rP !== null) {
    const lvl = plr > 18 ? 'warn' : 'ok';
    add('dyn', lvl, 'Dynamics', `Peak-to-loudness ratio ${mf1(plr)} dB – higher than ${pct(rP)} of the ${who}${rL !== null ? `; loudness range ${mf1(an.lra)} LU (higher than ${pct(rL)})` : ''}. ${plr > 18 ? 'Very spiky: reaching a loud target will take a lot of limiting – compress single tracks (drums, vocal) in the mix first.' : plr < 8 ? 'Already very dense: there is little left for mastering to do except level.' : 'A normal amount of dynamics to master from.'}`, plr > 18 ? 'Use a little compression on the drum bus and the vocal so single hits do not stick out 15–20 dB above the rest.' : '');
  }
  // 5. odds and ends
  if (c.dcDb > -40) add('dc', 'warn', 'DC offset', `The waveform is shifted off centre by ${mf1(c.dcDb)} dBFS. It wastes headroom and can click at edits.`, 'Use a DC-offset remover or a high-pass at 10–20 Hz on the master.');
  if (c.leadSec > 2 || c.trailSec > 4) add('edges', 'info', 'Silence at the edges', `${mf1(c.leadSec)} s of silence at the start and ${mf1(c.trailSec)} s at the end.`, 'Trim the export so the song starts within about 0.5 s; distributors may reject long silent intros.');
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  const bad = items.filter(i => i.level === 'bad').length, warn = items.filter(i => i.level === 'warn').length;
  const summary = bad ? `${bad} problem${bad > 1 ? 's' : ''} to fix before mastering${warn ? `, ${warn} thing${warn > 1 ? 's' : ''} to check` : ''}.` : warn ? `No hard problems; ${warn} thing${warn > 1 ? 's' : ''} worth a look before mastering.` : 'Ready for mastering: no problems found.';
  return { items, summary, bad, warn, genre: prof.key };
}

// Spectrum of the mix aligned to the genre profile (for the chart: range band, median and the mix).
export function alignedSpectrum(measured, genre) {
  const prof = targetProfile(genre), nb = BANDS.length, diffs = [];
  for (let b = 0; b < nb; b++) if (BANDS[b] >= 100 && BANDS[b] <= 8000 && measured[b] > -100) diffs.push(measured[b] - prof.med[b]);
  diffs.sort((x, y) => x - y);
  const off = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0;
  return { mix: measured.map(v => (v > -100 ? v - off : null)), med: prof.med, lo: prof.lo, hi: prof.hi, n: prof.n };
}
