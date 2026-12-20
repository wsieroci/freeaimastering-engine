// Plain-language report built only from measured numbers and the decisions the engine took. Every sentence is
// conditional on a measurement – nothing here is a fixed claim.
const f1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('-', '−');
const hz = f => (f >= 1000 ? (Math.round(f / 100) / 10).toString().replace(/\.0$/, '') + ' kHz' : Math.round(f) + ' Hz');
const GENRE_WORD = { all: 'released tracks', hiphop: 'released hip hop tracks', trap: 'released trap tracks', edm: 'released electronic tracks', pop: 'released pop tracks',
  rock: 'released rock tracks', metal: 'released metal tracks', folk: 'released acoustic and folk tracks', lofi: 'released lo-fi tracks', jazz: 'released jazz tracks',
  classical: 'released classical recordings', spoken: 'published spoken-word recordings' };

// What a band usually sounds like when it is too strong (down) or too weak (up). Phrased as "often heard as".
export function region(f) {
  if (f < 60) return { name: 'sub-bass', up: 'a thin bottom', down: 'boom or rumble' };
  if (f < 150) return { name: 'bass', up: 'light bass', down: 'heavy bass' };
  if (f < 450) return { name: 'low mids', up: 'a hollow sound', down: 'muddiness' };
  if (f < 1000) return { name: 'mids', up: 'scooped mids', down: 'a boxy sound' };
  if (f < 4000) return { name: 'upper mids', up: 'recessed vocals and guitars', down: 'harshness' };
  if (f < 10000) return { name: 'highs', up: 'dullness', down: 'sharp, sibilant highs' };
  return { name: 'air', up: 'little air', down: 'hiss' };
}

export function summarize(res) {
  const b = res.before, a = res.after, d = res.decisions;
  const parts = [];
  const dl = a.lufs - b.lufs;
  parts.push(Math.abs(dl) < 0.5 ? 'Same loudness' : dl > 0 ? `Louder by ${f1(dl).replace('−', '')} dB` : `Quieter by ${f1(-dl)} dB`);
  if (res.stats && res.stats.capped && !res.stats.gainCapped) parts[0] += ` (best clean level for this piece: ${f1(a.lufs)} LUFS)`;
  // the user's latest plain-language request comes first in the tone part, so a revision always shows in the headline
  if (d.askNote) parts.push(`as you asked: ${d.askNote}`);
  const big = d.corrective.filter(q => Math.abs(q.gain) >= 1).sort((x, y) => Math.abs(y.gain) - Math.abs(x.gain))[0];
  if (big) parts.push(`${big.gain < 0 ? 'a little less' : 'a little more'} ${region(big.fc).name} around ${hz(big.fc)}`);
  else if (!d.askNote) parts.push('tone almost unchanged');
  parts.push(a.tpDb <= d.tp + 0.05 ? `peaks safe at ${f1(a.tpDb)} dBTP` : `true peak ${f1(a.tpDb)} dBTP`);
  const s = parts.join(', ') + '.';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function lraVerdict(b, a) {
  const dl = a.lra - b.lra;
  if (b.lra < 1.5 && a.lra < 1.5) return { word: 'kept', text: 'very steady before and after' };
  if (Math.abs(dl) <= 1) return { word: 'kept', text: 'dynamics kept' };
  if (dl < 0) return { word: 'reduced', text: `range reduced by ${f1(-dl)} LU` };
  return { word: 'wider', text: `range wider by ${f1(dl)} LU` };
}

export function buildReport(res) {
  const b = res.before, a = res.after, d = res.decisions, s = res.stats, items = [];
  const who = d.reference ? 'your reference track' : (GENRE_WORD[d.profile] || 'released tracks');
  // input warnings first: a mastering engineer's first job is to say what is wrong with the file
  if (d.clipped) {
    const c = b.clip || {};
    items.push({ k: 'clipped', warn: true, title: 'Your mix is clipped', text: `We found ${c.clipRuns || 0} flat-topped peaks (${Math.round(c.clipPerMin || 0)} per minute). Mastering cannot undo clipping. For the best result, export the mix again with the limiter on the master bus switched off and the peaks around −6 dBFS. We mastered this file anyway, without extra compression.` });
  }
  if (b.clip && b.clip.overs > 0 && !d.clipped) items.push({ k: 'overs', title: 'Peaks above full scale', text: `Your file has ${b.clip.overs} samples above 0 dBFS (a float or compressed file can hold them). Nothing was lost in this file, and the master stays under the true-peak ceiling. A 16- or 24-bit export of the mix would have clipped there.` });
  if (d.transparent) items.push({ k: 'transparent', title: 'Loudness and ceiling only', text: `Style Transparent: no EQ, no clean-up filter, no compression, no stereo or bass changes – only gain${s.clip && s.clip.clipped > 0 ? ', a light transient clipper' : ''} and the true-peak limiter, so the tone of your mix stays exactly as you made it.` });
  if (d.atTarget) items.push({ k: 'attarget', title: 'Already at the target', text: `Your file measured ${f1(b.lufs)} LUFS with a peak-to-loudness ratio of ${f1(d.plr)} dB – already within 1 LU of the ${f1(d.lufs)} LUFS target and as dense as that target allows. We set only the level and the true-peak ceiling: no EQ, no compression, no clipping. Mastering a master again would only stack processing.` });
  if (d.limitedBelow) items.push({ k: 'limited', title: 'Already limited to the ceiling – level kept', text: `Your file already peaks at ${f1(b.tpDb)} dBTP with its loudest peaks flattened the way a limiter does, at ${f1(b.lufs)} LUFS. Getting it louder would mean limiting a finished master a second time, so we kept its level and only checked the ceiling. For a louder master, upload the mix before its limiter.` });
  if (d.fallback) items.push({ k: 'fallback', title: 'Gain and limiter only', text: 'The full chain would have made this file quieter than your upload, so we mastered it with EQ, gain and the true-peak limiter only and kept the louder result.' });
  if (d.mastered) items.push({ k: 'mastered', warn: true, title: 'This looks already mastered', text: `At ${f1(b.lufs)} LUFS with a peak-to-loudness ratio of ${f1(d.plr)} dB, your file is already loud and dense. We only set the level and the true peak, with a very light EQ and no compression. Upload the unmastered mix for a real master.` });
  // reference track (musician score M1): say what it changed and what it did not
  if (d.reference) items.push({ k: 'reference', title: 'Reference track', text: `${d.refStrength > 0.005 ? (d.refFit ? `At ${Math.round(d.refStrength * 100)} % the EQ takes the tone gap to your reference from ${f1(d.refFit.gap0)} to ${f1(d.refFit.gap1)} dB (average over 40 Hz–12.5 kHz, before compression)` : `We matched ${Math.round(d.refStrength * 100)} % of the tonal difference to your reference`) : 'Reference tone matching is set to 0 %, so the EQ is the one the master uses without a reference'}${d.refLoud ? ` and its loudness (${f1(d.refLufs)} LUFS)` : `. Loudness follows the target you chose (${f1(d.lufs)} LUFS), not the reference (${f1(d.refLufs)} LUFS)`}.` });
  // loudness
  const dir = a.lufs > b.lufs + 0.3 ? 'raised it to' : a.lufs < b.lufs - 0.3 ? 'brought it down to' : 'kept it at';
  items.push({ k: 'loudness', title: 'Loudness', text: `Your mix measured ${f1(b.lufs)} LUFS integrated with a true peak of ${f1(b.tpDb)} dBTP. We ${dir} ${f1(a.lufs)} LUFS with the true peak at ${f1(a.tpDb)} dBTP (target ${f1(d.lufs)} LUFS, ceiling ${f1(d.tp)} dBTP).${d.lufs >= -9.05 && !d.mastered && a.lufs > b.lufs + 0.3 ? ' At −9 LUFS the extra loudness costs some clarity on the peaks; Competitive (−11 LUFS) sounds cleaner.' : ''}` });
  if (s.capped) {
    items.push({ k: 'capped', warn: true, title: s.gainCapped ? 'We stopped before the target' : `Best clean master for this piece: ${f1(a.lufs)} LUFS`, text: s.gainCapped
      ? `Reaching ${f1(d.lufs)} LUFS would have needed more than +30 dB of gain, which mostly raises noise. We stopped at ${f1(a.lufs)} LUFS. Check that the mix was exported at a normal level.`
      : `This piece is too dynamic for ${f1(d.lufs)} LUFS without squashing it: getting there would need more than ${f1(d.maxLimGr)} dB of limiting on the loud peaks${s.comp && s.comp.fast ? `, after up to ${f1(s.comp.fast.maxGr)} dB of fast compression on the drum hits` : ''}${d.clipMax > 0.3 ? `, ${f1((s.clip && s.clip.depth) || 0)} dB of transient clipping` : ''}${s.lev && s.lev.maxGr > 0.1 ? ` and ${f1(s.lev.maxGr)} dB of levelling` : ''}. We stopped at ${f1(a.lufs)} LUFS, the loudest clean master for it (the file name says so). Streaming services play it at their level anyway; for a louder file, compress the mix more or choose the Loud style.` });
  } else if (Math.abs(s.missDb || 0) > 0.1) {
    items.push({ k: 'miss', warn: true, title: 'Close to the target, not on it', text: `We landed at ${f1(a.lufs)} LUFS, ${f1(Math.abs(s.missDb))} LU ${s.missDb < 0 ? 'under' : 'over'} the ${f1(d.lufs)} LUFS target: with this much limiting, more gain barely adds loudness. Streaming platforms adjust the remaining difference.` });
  }
  if (b.channels === 1) items.push({ k: 'mono', title: 'Mono file', text: 'Your file is mono. We measure it as dual mono (+3.0 LU over a single-channel reading), because that is how stereo systems and streaming services play and measure it – so a −14 LUFS master really plays at −14.' });
  if (b.lufs > d.lufs + 1 && !d.mastered) items.push({ k: 'hot', title: 'Your mix was louder than the target', text: `At ${f1(b.lufs)} LUFS your mix was louder than the ${f1(d.lufs)} LUFS target, so we turned it down and gave the peaks room. If you want it to stay loud (SoundCloud, Bandcamp, DJ sets, files played outside streaming apps), choose the Competitive or Club target.` });
  // tone (a reference at 0 % leaves the master's own EQ – worded as that)
  const refEq = d.reference && d.refStrength > 0.005;
  const moves = d.corrective.filter(q => Math.abs(q.gain) >= 1).sort((x, y) => Math.abs(y.gain) - Math.abs(x.gain)).slice(0, 4);
  const small = d.corrective.filter(q => Math.abs(q.gain) < 1).length;
  if (moves.length) {
    const parts = moves.map(q => { const r = region(q.fc); return `${q.gain < 0 ? 'cut' : 'boost'} ${f1(Math.abs(q.gain))} dB around ${hz(q.fc)} (${q.gain < 0 ? 'more' : 'less'} ${r.name} energy than ${refEq ? 'the reference' : 'most ' + who + ' we measured'}; often heard as ${q.gain < 0 ? r.down : r.up})`; });
    const caps = d.eqCaps || (refEq ? { cut: 5, boost: 4 } : { cut: 3.5, boost: 2.5 });
    items.push({ k: 'eq', title: 'Tone', text: 'We ' + parts.join('; ') + (small ? `, plus ${small} smaller move${small > 1 ? 's' : ''} under 1 dB` : '') + `. ${refEq ? 'In reference mode' : 'Bands that sit inside the range of ' + who + ' are left alone, and'} the EQ is capped at ${f1(caps.cut)} dB of cut and ${f1(caps.boost)} dB of boost at any frequency.` });
  } else items.push({ k: 'eq', title: 'Tone', text: refEq ? 'Your mix is already close to the tonal balance of your reference, so we left the EQ almost flat.' : `Every band of your mix sits inside (or close to) the range of ${who} we measured, so the corrective EQ stays almost flat.` });
  const tone = d.tone.map(q => `${q.role} ${q.gain > 0 ? '+' : '−'}${f1(Math.abs(q.gain)).replace('−', '')} dB${q.role === 'warmth' || q.role === 'brightness' ? '' : ' at ' + hz(q.fc)}`).join(', ');
  if (tone) items.push({ k: 'tone', title: 'Style and your requests', text: `On top of that: ${tone} (gentle filters).` });
  // dynamics
  const comp = s.comp || {};
  if (d.dynCls) items.push({ k: 'dyncls', title: 'Very dynamic mix – treated gently', text: `Your mix has a peak-to-loudness ratio of ${f1(d.plr)} dB and a loudness range of ${f1(b.lra)} LU – at least 20 dB or 12 LU. With “Any genre” we treated it like ${d.dynCls === 'classical' ? 'classical music' : 'acoustic music and jazz'}: half the glue compression, no fast compressor and only a small clipper budget. If it stops short of the target, that is on purpose – squeezing it further would flatten the performance.` });
  // 2026-12-20 "Even out the sections": what the ride really did, measured
  if (s.even) items.push({ k: 'even', title: 'Sections evened out', text: s.even.up >= 0.1 || s.even.down >= 0.1 ? `You asked for an even level, so a slow volume ride raised the quiet sections by up to ${f1(s.even.up)} dB and lowered the loud ones by up to ${f1(s.even.down)} dB, before the compression. The spread between loud and quiet sections went from ${f1(s.even.rangeB)} to ${f1(s.even.rangeA)} LU. Beats, tone and stereo are untouched.` : 'You asked for an even level. The sections of this song already sit at almost the same loudness, so nothing was changed.' });
  if (comp.skipped) items.push({ k: 'comp', title: 'No glue compression', text: d.clipped ? 'Your mix is clipped, so more compression would only make it worse.' : d.mastered ? 'Your file is already mastered, so we did not compress it again.' : `Your mix was already dense (peak-to-loudness ratio ${f1(d.plr)} dB), so it needed no extra compression.` });
  else items.push({ k: 'comp', title: 'Glue compression', text: `About ${f1(comp.avgGr || 0)} dB of gentle compression on average (at most ${f1(comp.maxGr || 0)} dB${comp.range ? `; limited to ${f1(comp.range)} dB` : ''})${d.multiband ? ', split into 3 bands' : `; kick and bass below ${d.scHz || 90} Hz do not trigger it${d.scHz > 90 ? ', and it recovers slowly (1.5 s), so it rides the passage instead of pumping with the beat' : ''}`}. ${d.dynCls ? 'Your mix is very dynamic, so it works at half depth.' : d.plr < 9.5 ? 'Your mix was already fairly dense, so we compressed less.' : d.plr > 16 ? 'Your mix had wide dynamics, so we glued it a little more.' : ''}`.trim() });
  if (s.shape) items.push({ k: 'shape', title: 'Transient shaper (punch)', text: `The first milliseconds of each hit (drums, plucks, consonants) were lifted by up to ${f1(s.shape.maxDb)} dB (you asked for up to ${f1(s.shape.db)} dB with the punch setting); sustained sound and the decays were left alone. The limiter then sets the final peaks.` });
  if (s.deess && !s.deess.skipped) items.push({ k: 'deess', title: 'De-esser', text: s.deess.maxGr > 0.1 ? `The de-esser turned down 5–10 kHz by up to ${f1(s.deess.maxGr)} dB (you allowed ${f1(d.deess)} dB) on the moments where that band jumped above its usual level against 1–4 kHz – sibilant “s” and “t” sounds – about ${Math.round(s.deess.active * 1000) / 10} % of the time. Everything else passes untouched.` : `The de-esser (up to ${f1(d.deess)} dB) found no sibilant peaks above this song’s usual level and changed nothing.` });
  if (comp.fast && comp.fast.maxGr > 0.1) items.push({ k: 'fast', title: 'Fast compressor', text: `A fast compressor above 120 Hz (1 ms attack, 4:1) took the sharpest edge off the hits before the clipper: at most ${f1(comp.fast.maxGr)} dB on the loudest hit, ${f1(comp.fast.avgGr || 0)} dB on average while active. Its reduction is limited to ${f1(comp.fast.range ?? comp.fast.depth + 3)} dB.` });
  if (s.lev && s.lev.maxGr > 0.1) items.push({ k: 'lev', title: 'Leveller', text: `Your song is quieter in some parts than in others. A slow leveller raised the quiet passages by up to ${f1(s.lev.maxGr)} dB (never above the loud ones), so the song reaches the target with less limiting.` });
  if (s.low && s.low.maxGr > 0.1) items.push({ k: 'low', title: 'Low band', text: `The kick and bass below 120 Hz set the loudest peaks, so that band alone was limited by up to ${f1(s.low.maxGr)} dB (hold 20 ms, release 150 ms) before the final limiter. The rest of the mix no longer ducks under every kick.` });
  if (s.clip && s.clip.clipped > 0) items.push({ k: 'clip', title: 'Transient clipper', text: `An 8× oversampled soft clipper rounded the sharpest drum peaks by up to ${f1(s.clip.maxRed)} dB before the limiter. Short peaks are clipped${(d.clipWMin || 0) > 0.05 ? ', sustained notes only lightly' : ', sustained notes are left alone'}, which keeps the limiter from pumping.${(s.clip.hfScale ?? 1) < 0.999 ? ' Your mix has little energy in the top octaves, where clipping would have added audible fizz, so we clipped less and stopped there.' : ''}` });
  if (s.bassComp > 0.2) items.push({ k: 'bass', title: 'Bass kept', text: `Limiting turns down bass-heavy passages more than the rest, so the bass would have lost level. We measured that loss and gave ${f1(s.bassComp)} dB back with a low shelf before the limiter.` });
  else if (s.bassComp < -0.2) items.push({ k: 'bass', title: 'Bass kept in balance', text: `In your mix the mids set the loudest peaks, so limiting turned the mids down more than the bass and the bass would have stood out. We measured that and took ${f1(-s.bassComp)} dB off below about 130 Hz before the limiter.` });
  if (s.topComp > 0.2) items.push({ k: 'top', title: 'Air kept', text: `Clipping and limiting take a little off the top of a dense mix (cymbals and air lose more than the mids). We measured that and gave ${f1(s.topComp)} dB back above about 5 kHz before the limiter, so the master keeps the brightness your EQ set.` });
  // review 9 (R9-20): the stage limits the user set, and whether one of them stopped the master short of its target
  if (d.stage) {
    const st = d.stage, w = [];
    if (st.eq !== undefined) w.push(st.eq === 0 ? 'corrective EQ off' : `corrective EQ at ${Math.round(st.eq * 100)} %`);
    if (st.hp === false) w.push('clean-up high-pass off');
    if (st.glue === false) w.push('glue compressor off'); else if (typeof st.glue === 'number') w.push(`glue compressor at most ${f1(st.glue)} dB`);
    if (st.fast === false) w.push('fast compressor off');
    if (st.lev === false) w.push('leveller off');
    if (st.low === false) w.push('low band off');
    if (st.keep === false) w.push('bass/air keeping off');
    if (st.img === false) w.push('stereo image keeping off');
    if (st.clip === false) w.push('clipper off'); else if (typeof st.clip === 'number') w.push(`clipper at most ${f1(st.clip)} dB`);
    if (typeof st.lim === 'number') w.push(`limiter at most ${f1(st.lim)} dB`);
    items.push({ k: 'stage', title: s.capped && !s.gainCapped ? `Best clean level within your stage limits: ${f1(a.lufs)} LUFS` : 'Your stage limits', text: `You set: ${w.join(', ')}.${s.capped && !s.gainCapped ? ` With these limits the master stops at ${f1(a.lufs)} LUFS instead of ${f1(d.lufs)} LUFS${typeof st.lim === 'number' ? ' – the limiter limit is what stopped it' : ''}.` : ''}` });
  }
  // R9-10: limiter character Clean
  if (d.limClean) items.push({ k: 'clean', title: 'Limiter: Clean', text: s.stdLufs != null && s.stdLufs > a.lufs + 0.05
    ? `The Clean limiter keeps its slow recovery, so the mix pumps less with the beat. Standard would have reached ${f1(s.stdLufs)} LUFS – ${f1(s.stdLufs - a.lufs)} LU louder than this master.`
    : d.limClean === 'loud' ? `The Clean limiter recovers slowly and takes at most ${f1(d.limCapFinal)} dB off the loud peaks (Standard allows ${f1(d.maxLimGr)} dB), so the mix pumps less with the beat. If the song stops short of ${f1(d.lufs)} LUFS, Standard would get louder.`
    : 'The Clean limiter keeps its slow recovery, so the mix pumps less with the beat. On this song Standard would not be louder.' });
  const limWarn = s.limMaxGr > 7;
  items.push({ k: 'limiter', warn: limWarn, title: 'Limiter', text: `The true-peak limiter (with hold, so held bass notes are not distorted) took at most ${f1(s.limMaxGr)} dB off the peaks (average ${f1(s.limAvgGr)} dB while active)${d.stage && typeof d.stage.lim === 'number' ? `; you allowed at most ${f1(d.stage.lim)} dB` : ''}.${limWarn ? ' That is a lot of limiting; if transients sound flattened, pick a lower loudness target.' : ''}` });
  // stereo
  if (d.monoBass) items.push({ k: 'stereo', title: 'Low end in mono', text: d.autoMono ? ((b.spectrum.lowCorr ?? 1) < 0.3 ? `Your bass was partly out of phase between left and right (low-end correlation ${(b.spectrum.lowCorr).toFixed(2)}), so it would lose level on mono speakers. We made everything below ${d.monoFreq} Hz mono.` : `Your bass had a lot of stereo content (side signal ${f1(b.spectrum.sideLowRatioDb)} dB relative to the centre below 120 Hz). We made everything below ${d.monoFreq} Hz mono so it stays solid on phones, mono speakers and club systems.`) : `Everything below ${d.monoFreq} Hz is now mono, which keeps the low end solid on any system.` });
  if (s.widthFix < -0.05) items.push({ k: 'image', title: 'Stereo image kept', text: `Compression and limiting turn the centre (kick, bass, vocal) down more than the sides, so the master came out ${f1(s.smDrift)} dB wider than your mix (side-to-mid ratio). We turned the sides down by ${f1(-s.widthFix)} dB before the limiter, so the image stays within ${f1(Math.abs(s.smOut ?? 0) < 0.05 ? 0.1 : Math.abs(s.smOut))} dB of yours; the mono sum is not changed.` });
  if (Math.abs(d.width - 1) > 0.01) items.push({ k: 'width', title: 'Stereo width', text: `Side signal ${d.width > 1 ? 'widened' : 'narrowed'} by ${Math.round(Math.abs(d.width - 1) * 100)}%.` });
  if (b.spectrum.corr < 0.2 && b.channels > 1) items.push({ k: 'phase', warn: true, title: 'Check your stereo', text: `The left and right channels are weakly correlated (${b.spectrum.corr.toFixed(2)}). Parts of the mix may disappear in mono; check wide effects and phase in your mix.` });
  // dynamics after – the title is computed, not a fixed label
  const v = lraVerdict(b, a);
  items.push({ k: 'lra', warn: v.word === 'reduced' && b.lra - a.lra > 3, title: v.word === 'kept' ? 'Dynamics kept' : v.word === 'reduced' ? 'Dynamics reduced' : 'Dynamics', text: `Loudness range ${f1(b.lra)} LU before, ${f1(a.lra)} LU after (${v.text}). Peak-to-loudness ratio ${f1(b.tpDb - b.lufs)} dB before, ${f1(a.tpDb - a.lufs)} dB after.` });
  const summary = summarize(res);
  return { items, summary };
}
