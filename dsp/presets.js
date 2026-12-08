// Styles, genres and loudness targets. All values are plain numbers so the UI, the worker and the tests share them.
// The tonal targets are MEASURED, not drawn: profiles.js holds, per genre, the median and the 25th/75th percentile of
// the 1/3-octave spectrum of released, freely licensed tracks (src/data/pipeline/, method on /how-ai-mastering-works).
import { BANDS } from './analysis.js';
import { PROFILES } from './profiles.js';

// Loudness targets (integrated LUFS / max true peak dBTP). Sources are listed on /what-lufs-should-i-master-to.
// Spotify asks for -1 dBTP at -14 LUFS and -2 dBTP for masters louder than -14 LUFS (Spotify for Artists). Owner
// 2026-12-03 ("Opus przejmuje i robi", Fable pro review PRO-01): the default ("Auto") ceiling is -1 dBTP for every target,
// as in AES TD1008 and common practice; the studio then checks the AAC/Opus/MP3 copies and lowers the master by any excess
// over -0.5 dBTP (app-main.js autoLower). At -11 LUFS the -1 dB ceiling gave a cleaner master on 25 of 29 equal-loudness
// pairs and -9 hits rose 24 -> 31 of 33 beat excerpts (review 2.4). Spotify's -2 dBTP stays one click away ("Spotify-safe").
export const TARGETS = {
  streaming: { lufs: -14, tp: -1, label: 'Streaming (−14 LUFS)' },
  apple: { lufs: -16, tp: -1, label: 'Apple Music (−16 LUFS)' },
  competitive: { lufs: -11, tp: -1, label: 'Competitive (−11 LUFS)' },
  loud: { lufs: -9, tp: -1, label: 'Club / loud (−9 LUFS)' },
  podcast: { lufs: -16, tp: -1, label: 'Podcast / voice (−16 LUFS)' },
};

// Style = how the engine behaves. warmth/brightness: -1..1, punch: 0..1, width: 0..1 (0.5 = unchanged).
// maxLimGr: most limiting allowed on the loud peaks (99.9th percentile); any single peak gets at most maxLimGr + 3 dB.
// limRelease: fast release of the limiter (ms); a hold and a slow 600 ms envelope sit under it (dynamics.js limiterGain).
export const STYLES = {
  balanced: { name: 'Balanced', warmth: 0, brightness: 0, punch: 0.5, width: 0.5, target: 'competitive', glue: 1.5, ratio: 2, eqStrength: 0.6, limRelease: 80, maxLimGr: 5 },
  warm: { name: 'Warm', warmth: 0.6, brightness: -0.3, punch: 0.4, width: 0.5, target: 'competitive', glue: 1.8, ratio: 2, eqStrength: 0.55, limRelease: 100, maxLimGr: 5 },
  bright: { name: 'Bright', warmth: -0.2, brightness: 1.0, punch: 0.5, width: 0.55, target: 'competitive', glue: 1.5, ratio: 2, eqStrength: 0.6, limRelease: 80, maxLimGr: 5 },
  punchy: { name: 'Punchy', warmth: 0.2, brightness: 0.25, punch: 0.9, width: 0.5, target: 'competitive', glue: 2.5, ratio: 2.5, eqStrength: 0.6, limRelease: 70, maxLimGr: 5 },
  loud: { name: 'Loud', warmth: 0.1, brightness: 0.2, punch: 0.6, width: 0.5, target: 'loud', glue: 2.5, ratio: 3, eqStrength: 0.6, limRelease: 60, maxLimGr: 9, monoBass: true, clipScale: 1 },
  gentle: { name: 'Gentle', warmth: 0.1, brightness: 0, punch: 0.3, width: 0.5, target: 'apple', glue: 0.8, ratio: 1.5, eqStrength: 0.4, limRelease: 140, maxLimGr: 3, clipScale: 0.6 },
  // Transparent – loudness only (pro review PRO-07, 2026-12-03): for a mix engineer who wants a loud reference for a client
  // without any change to the mix's tone. No EQ, no clean-up high-pass, no glue, no fast compressor, no leveller, no low
  // band, no bass/air shelves, no stereo change; only gain, the transient clipper (60 % of the usual budget) and the
  // true-peak limiter.
  transparent: { name: 'Transparent', warmth: 0, brightness: 0, punch: 0.5, width: 0.5, target: 'competitive', glue: 0, ratio: 2, eqStrength: 0, limRelease: 80, maxLimGr: 5, monoBass: false, clipScale: 0.6, transparent: true },
};

// Genres: which measured profile to aim at plus a few behaviour rules.
//   hp: clean-up high-pass (Hz) · mono: 'eager' (bass with side/mid above -12 dB goes mono), 'phase' (only when the
//   low end is out of phase) · eqScale / glueScale: how hard the EQ and the glue compressor work · target: default loudness
// Gain-reduction budget per genre class (2026-11-29): how deep the transient clipper may go (dB on the loud peaks) at
// -14 / -11 / -9 LUFS, the leveller's maximum lift for quiet passages, and the clipper's transient gate (dB above the
// local RMS where clipping starts / is applied in full). Drum-driven music tolerates (and is usually mastered with)
// clipped transients; acoustic, jazz and classical get little or none. 2026-11-30: clipper depth at -11/-9 raised by a
// quarter for drums/any (4 -> 5 and 5 -> 6.25 dB). Since the stages are sized by the planning model (master.js), the
// clipper only uses what the target needs; the extra quarter is used on dense beat-driven mixes that stopped short.
// Third review (2026-11-30): no fast compressor for the soft (acoustic, jazz) and classical classes – its 1 ms attack
// modulates every note there; elsewhere its reduction is range-limited to its depth + 3 dB (master.js).
export const BUDGET = {
  drums: { clip: [2.5, 5, 6.25], lev: 2.5, gate: [5, 9], wMin: [0.3, 0.5, 0.6], fast: [2, 4, 5], low: [2, 4, 5], rescue: [0, 1.5, 2.5], rescueWMin: 0.85 },
  any: { clip: [2, 4.4, 5.6], lev: 2.5, gate: [6, 10], wMin: [0.2, 0.4, 0.5], fast: [2, 3.5, 4.5], low: [2, 3, 4] },
  soft: { clip: [1.5, 2.5, 3.5], lev: 2.5, gate: [7, 11], wMin: [0, 0.2, 0.3], fast: [0, 0, 0], low: [1, 2, 3] },
  classical: { clip: [0.5, 1, 1.5], lev: 3, gate: [8, 12], wMin: [0, 0, 0], fast: [0, 0, 0], low: [0, 1, 1.5] },
  voice: { clip: [2, 3, 4], lev: 2.5, gate: [6, 10], wMin: [0, 0.2, 0.3], fast: [2, 3, 4], low: [1, 2, 3] },
};
export function budgetFor(cls, lufs) {
  const b = BUDGET[cls] || BUDGET.any;
  const at = c => (lufs <= -14 ? c[0] * Math.max(0, 1 - (-14 - lufs) / 4) : lufs <= -11 ? c[0] + (c[1] - c[0]) * (lufs + 14) / 3 : lufs <= -9 ? c[1] + (c[2] - c[1]) * (lufs + 11) / 2 : c[2]);
  return { clipMax: at(b.clip), levMax: b.lev, gateLoDb: b.gate[0], gateHiDb: b.gate[1], wMin: at(b.wMin), fast: at(b.fast), low: at(b.low), rescue: b.rescue ? at(b.rescue) : 0, rescueWMin: b.rescueWMin || 0 };
}

// Default loudness per genre (2026-11-29, second review; owner: decide from measurements, easy to change, blind test
// still open): beat-driven genres default to Competitive -11 LUFS, everything else to Streaming -14. The reason is our
// own loudness report (src/data/loudness_report.json, released FMA tracks measured with this meter): median loudness
// hip hop -10.2, metal -8.7, rock -11.3, pop -12.0 LUFS (72-88 % of them louder than -14); EDM -13.3 (57 % louder than
// -14) is kept with the beat-driven genres. FMA's trap-tagged uploads are quieter (median -18.0, n = 41, mostly beat
// demos) – trap follows hip hop. Folk -13.3, jazz -14.8, spoken -14.8 and classical -18.6 stay at -14 / -16. Change a genre's `target` here. (No other service's output or measurement is used to set any value
// in this engine – tests/guard.test.mjs fails if engine code or tests read the shoot-out data.)
// 2026-12-08 (owner decision, QUALITY_BENCH_FABLE_2026-12-08 §6.4): EVERY music genre and the Balanced / Warm / Bright / Punchy /
// Transparent styles default to Competitive -11 LUFS. At -14 with level-matched A/B a well-balanced mix changed too little to
// hear (8 of 10 rock mixes); the released masters of the same songs sit at -7 ... -13 LUFS (median -10.1). -14 (Spotify),
// -16 (Apple) and -9 stay as explicit choices; the Podcast / voice preset keeps its -16 voice target and the Gentle (-16) and
// Loud (-9) styles their own. A genre may still set `target` to override the style default.
export const GENRES = {
  auto: { name: 'Any genre', profile: 'all', hp: 25, mono: 'phase', cls: 'any' },
  hiphop: { name: 'Hip hop / rap', profile: 'hiphop', hp: 22, mono: 'eager', cls: 'drums' },
  trap: { name: 'Trap', profile: 'trap', hp: 20, mono: 'eager', cls: 'drums' },
  edm: { name: 'EDM / electronic', profile: 'edm', hp: 20, mono: 'eager', cls: 'drums' },
  pop: { name: 'Pop', profile: 'pop', hp: 25, mono: 'phase', cls: 'drums' },
  rock: { name: 'Rock / band', profile: 'rock', hp: 28, mono: 'phase', cls: 'drums' },
  metal: { name: 'Metal', profile: 'metal', hp: 30, mono: 'phase', glueScale: 0.6, cls: 'drums' },
  acoustic: { name: 'Acoustic / folk / singer-songwriter', profile: 'folk', hp: 30, mono: 'phase', eqScale: 0.75, glueScale: 0.6, cls: 'soft' },
  lofi: { name: 'Lo-fi', profile: 'lofi', hp: 30, mono: 'phase', brightCap: 0, eqScale: 0.8, cls: 'drums' },
  jazz: { name: 'Jazz', profile: 'jazz', hp: 25, mono: 'phase', eqScale: 0.6, glueScale: 0.4, cls: 'soft' },
  classical: { name: 'Classical / solo piano', profile: 'classical', hp: 20, mono: 'phase', eqScale: 0.5, glueScale: 0, maxLimGr: 3, cls: 'classical' },
  podcast: { name: 'Podcast / voice', profile: 'spoken', hp: 70, mono: 'phase', voice: true, cls: 'voice' },
};

// Target spectrum for a genre: { med, lo, hi } (dB per 1/3-octave band; lo/hi = 25th/75th percentile).
export function targetProfile(genre) {
  const g = GENRES[genre] || GENRES.auto;
  const p = PROFILES.genres[g.profile] || PROFILES.genres.all;
  return { med: p.med.slice(), lo: p.lo.slice(), hi: p.hi.slice(), n: p.n, key: g.profile };
}
export function targetCurve(genre) { return targetProfile(genre).med; }

// Settings object the engine consumes. `over` holds user overrides (sliders, advanced settings, revisions).
export function resolveSettings(style = 'balanced', genre = 'auto', over = {}) {
  const s = { ...(STYLES[style] || STYLES.balanced) };
  const g = GENRES[genre] || GENRES.auto;
  const tk = over.target || (g.voice ? 'podcast' : (s.target === 'competitive' && g.target) ? g.target : s.target);
  const t = TARGETS[tk] || TARGETS.streaming;
  const r = {
    style, genre, warmth: s.warmth, brightness: s.brightness, punch: s.punch, width: s.width,
    lufs: t.lufs, tp: t.tp, target: tk, glue: s.glue * (g.glueScale ?? 1), ratio: s.ratio, eqStrength: s.eqStrength * (g.eqScale ?? 1),
    limRelease: s.limRelease, maxLimGr: Math.min(s.maxLimGr, g.maxLimGr ?? 99), monoBass: s.monoBass ? true : s.monoBass === false ? false : null, monoMode: g.mono, monoFreq: 120, hp: g.hp,
    multiband: false, voice: !!g.voice, brightCap: g.brightCap, userEq: [], seed: 1, cls: g.cls || 'any', clipScale: s.clipScale ?? 1, limScale: 1, keepBass: true, deess: 0,
  };
  if (s.transparent) Object.assign(r, { transparent: true, monoBass: false, hp: 0, keepBass: false });
  for (const k of Object.keys(over)) if (over[k] !== undefined && over[k] !== null && k !== 'target') r[k] = over[k];
  if (over.target && TARGETS[over.target]) { r.lufs = over.lufs ?? TARGETS[over.target].lufs; if (over.tp === undefined) r.tp = TARGETS[over.target].tp; }
  return r;
}

