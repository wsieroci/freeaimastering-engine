# Signal flow

What the engine does to a song, in the order it does it, with every threshold and limit and the name of the constant that
holds it. Constants are in `dsp/master.js` unless another file is named. `tools/check_docs.py` checks that every constant
named here exists in `dsp/`.

The entry point is `masterTake()` (also used by the website's Web Worker and by `bin/fam-master.mjs`): `decide()` picks
every setting from the analysis, `renderS()` runs the chain, then the "never quieter" fallback and the fades.

## 0. Input checks and analysis

- Refused: sample rate below `MIN_FS` (8 kHz), shorter than `MIN_SECONDS` (3 s), NaN samples, quieter than `SILENT_LUFS`
  (−60 LUFS). The refusal is an `InputError` with a plain message.
- Measured once (`analyse()`): integrated loudness, LRA and true peak (ITU-R BS.1770-4, `dsp/loudness.js`, 4× true peak in
  `dsp/truepeak.js`), the 1/3-octave spectrum on the 30 bands of `BANDS` (`dsp/analysis.js`) for mid and side, low-band
  correlation, sub-bass energy below the clean-up high-pass frequencies (`SUB_FC`), DC offset and flat-topped clipping runs.
- PLR = true peak − integrated loudness. It drives most decisions below.

## 1. Decisions (`decide()`)

Settings come from `resolveSettings(style, genre, overrides)` in `dsp/presets.js`: `STYLES` (tone, punch, width, glue depth,
EQ strength, limiter release and cap), `GENRES` (measured profile, clean-up high-pass frequency, mono rule, dynamics class),
`TARGETS` (loudness and ceiling; the default ceiling is −1 dBTP on every target). Default target since 2026-12-08: Competitive
−11 LUFS for every genre and for the Balanced / Warm / Bright / Punchy / Transparent styles (Gentle −16, Loud −9, Podcast / voice −16).

Paths that change less than the full chain (checked in this order):

| Path | Condition | What runs |
|---|---|---|
| Already mastered | louder than −11 LUFS and PLR below 9.5 dB, or PLR from the true peak capped at 0 dBFS below `MASTERED_PLR` (10 dB) | EQ at 35 %, no glue / fast compressor / clipper / leveller / low band; level and ceiling |
| At target (`atTarget`) | within 1 LU of the target and PLR ≤ ceiling − target + 1.5 dB, and the file looks finished (since 2026-12-08): PLR below `AT_PLR` (12 dB), or within 0.25 LU of the target, or a true peak within 0.5 dB under the ceiling with a flat top (loudest 1 % of 10 ms peaks within 1.2 dB) | level and ceiling only, no EQ |
| Limited below (`limitedBelow`) | true peak within 0.35 dB under the ceiling, loudest 1 % of 10 ms peaks within 1.2 dB, quieter than the target | keeps its level, ceiling only |
| Transparent style | style `transparent` | gain, clipper at 60 % of its budget, limiter; nothing else |
| Very dynamic, "Any genre" | PLR ≥ 20 dB or LRA ≥ 12 LU (classical class from PLR ≥ 23 dB and LRA ≥ 12 LU) | budget of the soft / classical class, glue at half depth, limiter cap `DYN_LIM` (5 dB), single peaks + 2 dB |

## 2. EQ (`eqStageS()`)

- **Clean-up high-pass** at the genre's frequency (20–30 Hz) only when the energy below it is above `HP_SUB_DB` (−40 dB re the
  mix) or the DC offset above `HP_DC_DB` (−60 dBFS).
- **Corrective EQ** toward the genre profile (median and inter-quartile range of released tracks, `dsp/profiles.js`):
  only the part of each band outside 80 % of the inter-quartile half-width (60 % for "Any genre") is corrected; excess cut
  × 1.1 × strength, a lack filled × 0.7 × strength. Caps `PROFILE_CAPS` (cut 3.5 dB, boost 2.5 dB); with a reference track
  `REF_CAPS` (cut 5 dB, boost 4 dB). Cuts at 6 kHz and above at most `TOP_CUT` (1.5 dB), and the summed response over
  6.3–12.5 kHz (9 kHz included) is held at −`TOP_CUT` or above. Bass-to-mid tilt of the corrective EQ capped at −2.5 dB.
  Beat genres with the "eager" mono rule cut at most 1.5 dB below 125 Hz.
- **Tone**: warmth low shelf (≤ 220 Hz), brightness high shelf (≤ 6.5 kHz), user revisions (`userEq`, ± 6 dB each).
- Dense inputs (PLR below `ZP_PLR`, 12 dB): the whole EQ stage runs zero-phase (forward + backward at half gain), so
  filtering does not pile up peaks before the limiter.
- Optional de-esser (only when asked for).

## 3. Glue compressor

- Depth from the style (`STYLES[...].glue`), scaled by PLR: PLR < 8 dB → off, < 9.5 → × 0.4, < 11 → × 0.7, > 16 → × 1.25.
  Off on the mastered / at-target / limited-below / Transparent paths and on clipped inputs.
- Detector: `GLUE_RMS_MS` (25 ms) RMS, release `GLUE_RELEASE` (400 ms) + (1 − punch) × 100 ms, side-chain high-pass 90 Hz.
  At competitive targets (−12 … −9.05 LUFS) release `GLUE_RELEASE_11` (1.5 s) and side-chain high-pass `GLUE_SC_11` (300 Hz).
- Range: planned depth + `GLUE_RANGE` (3 dB); very dynamic mixes + 1.5 dB.
- Optional three-band compressor (zero-phase complementary split) instead of the glue.

## 3b. Transient shaper (`shapeS()`, since 2026-12-08)

- Amount: (punch − `SHAPE_FROM` (0.6)) × `SHAPE_PER` (20) dB, at most `SHAPE_MAX` (8 dB), times `SHAPE_CLS` (soft class 0.5,
  classical and voice 0). Balanced (punch 0.5) 0 dB, one "More punch" tap (0.9) 6 dB like Punchy, two taps (1.0) 8 dB. Off on the mastered /
  at-target / limited-below / Transparent paths and on clipped inputs.
- Detector: peak over the channels, causal sliding maximum over `SHAPE_HOLD_MS` (10 ms), fast follower 0.5 / 10 ms over a slow
  follower `SHAPE_SLOW_MS` (40 ms) / 120 ms; gain (fast / slow)³ while the fast stands above the slow, capped at the amount,
  smoothed with a 2 ms one-pole. Runs after the glue compressor and before the planning model, so the limiter plan includes it.
- The transient clipper budget shrinks by shaper dB / 12 (Punchy × 0.5), so the lifted attacks are not clipped flat again.

## 4. Planning model of the final limiter

One pass measures 100 ms K-weighted hop energies, the 99.9th percentile of 10 ms peaks and a 64× decimated copy;
`modelNeed()` runs the real limiter on the copy and returns the gain reduction the limiter needs at the target (`need`) and
the loudness still missing when the limiter works at `LIM_SHARE` (0.8) of its cap – `LIM_SHARE_11` (0.9) at competitive
targets (`deficit`). Every stage below is sized against `deficit`.

## 5. Stereo

- Width from the style (0.5 = unchanged); a mix with correlation below 0.2 is never widened.
- Mono low end below 120 Hz: "eager" genres (hip hop, trap, EDM) when side/mid below 120 Hz is above −12 dB or the low-band
  correlation below 0.3; other genres only when the correlation is below 0.3 or the side is within 4 dB of the mid; Loud
  style always.
- Image kept (step 9): a master more than `SM_DRIFT` (1.2 dB) wider than intended gets its side turned down to `SM_AIM`
  (0.6 dB) above.

## 6. Loud path (only what the deficit needs)

In this order:

1. **Fast compressor** above 120 Hz (1 ms attack, 50 ms release, 4:1), only when the deficit exceeds 70 % of the clip
   budget. Depth from `BUDGET` (`dsp/presets.js`) per class and target; range depth + `FAST_RANGE` (3 dB), on beat genres
   at −9 LUFS or louder `FAST_RANGE_LOUD` (8 dB); at competitive targets depth at most `FAST_MAX_11` (2.5 dB). None for
   the soft and classical classes.
2. **Bass and air kept, planned**: low shelf (130 Hz, ≤ 6 dB) and high shelf (5 kHz, ≤ 2 dB) sized from what the limiter
   is predicted to take from 45–130 Hz and 4.5–10 kHz relative to 200 Hz–2 kHz.
3. **Leveller**: lifts quiet passages, at most the deficit and the class's `levMax` (`BUDGET`, 2.5–3 dB).
4. **Low band** below 120 Hz limited on its own when the bass sets the loud peaks (hold 20 ms, release 150 ms), also
   without a deficit when the limiter would need more than `LOW_NEED` (1.5 dB).
5. **Transient clipper** (8× oversampled, gated by the level above the local RMS): depth = the remaining deficit + 0.5 dB,
   at most the class budget `BUDGET[...].clip` at −14 / −11 / −9 LUFS (drums 2.5 / 5 / 6.25 dB), times the style's
   `clipScale`. Its products must stay `HF_GUARD_DB` (−15 dB) under the signal in every octave from 2 kHz up. None for
   the classical class and the light paths; half on clipped inputs.

## 7. Final limiter and loudness search

- Look-ahead true-peak limiter (`dsp/dynamics.js` `limiterGain`): defaults `LIM_DEFAULTS` (15 ms look-ahead, 14 ms hold,
  fast release from the style – 45 ms minimum –, slow envelope 600 ms carrying 0.3 of a sustained reduction). At
  competitive targets the slow envelope is `LIM_SLOW_11` (0.5 share, 2 s); a capped master is searched again with the
  default recovery and the louder one is kept.
- Caps: the 99.9th percentile of loud peaks may be reduced by at most the style's `maxLimGr` (5 dB; Loud 9, Gentle 3),
  any single peak by `maxLimGr` + 4 dB, pre-gain at most `MAX_PREGAIN_DB` (30 dB).
- Bracketed secant search to 0.04 LU of the target. If a cap stops it, the master stays at the best clean level and the
  report says by how much it is short ("Close to the target").
- After the search: bass check (a shelf when the limiter took > 1 dB of bass, then one re-search) and, for beat genres, a
  second chance (`BUDGET[...].rescue`, 0 / 1.5 / 2.5 dB at −14 / −11 / −9) when the search stops > 0.45 LU short.

## 8. True-peak verification and output guard

- The output's true peak is measured (4× interpolation where the limiter envelope comes within 1 dB of the ceiling) with
  0.15 dB of safety; an overshoot tightens the ceiling (up to 3 times) and the gain is searched once more.
- Output guard: non-finite samples → error; true peak above the ceiling → plain scale down.

## 9. After the render

- "Never quieter than the input": when the target is above the input and the master came out quieter, the chain is
  rendered again as gain + limiter (EQ, tone and stereo kept) and the louder master is kept.
- Fades, then the result analysis and the report (`dsp/report.js`).
- File writing (`dsp/wav.js`): 16-bit with TPDF dither (fixed seed – reproducible), 24-bit, 32-bit float.

## Out of scope

Dolby Atmos, DDP images, mid/side EQ, dynamic EQ, plug-in formats.
