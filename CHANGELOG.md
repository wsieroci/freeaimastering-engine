# Changelog

The date is the day the engine was measured on the 64-song quality gate (31 tuning songs + 33 held-out songs, licensed CC BY/CC0 from the Free Music Archive). Numbers per round are on https://www.freeaimastering.com/how-ai-mastering-works#changelog.

## 2026.12.20 (2026-12-20) – engine sha256 416ba6de129b

- New on request: “More even sections”. A slow volume ride before the compression raises quiet sections and lowers loud ones a little; the loudness target stays. In three uneven test songs the spread between loud and quiet sections went from 7.6 to 2.9, from 14.4 to 7.5 and from 5.7 to 1.8 LU at the same −11 LUFS. Every other master is unchanged: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-12

- FLAC files now play in Safari and Apple’s apps (Music, QuickTime, Finder, iPhone Files): every frame states its sample rate (before, Apple’s decoder read only the first tenth of a second and Safari none of it) and the file carries its frame sizes and the MD5 checksum of the audio, so flac -t verifies it. The samples are the same as before; every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-10

- “Less punch” no longer makes the master louder: it keeps the loudness target and puts the true-peak ceiling 1 dB lower, so the limiter rounds the peaks at the same loudness (8 test songs: was +0.3 to +1.7 LU louder, now within 0.2 LU of the master before, crest up to 1.2 dB lower; where a lower ceiling would cost loudness it is held back). “More punch” now reports the attack lift measured in the master, or that nothing changed. Every other master is unchanged: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-10

- “More punch” keeps the loudness: when lifting the attacks would leave the master more than 0.3 LU under its target (it was 1–3 LU on dense mixes), the lift is reduced to a third, then off – the slower compressor attack stays. Three test songs: −14.6 → −11.2, −14.1 → −11.0, −11.4 → −11.0 LUFS. Every other master is unchanged: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-09

- Three-band compression (Advanced) keeps the tonal balance: each band gets back what it lost beyond the common loss, and a fine EQ undoes what is left – on 16 test songs no third-octave band ends more than 1 dB from the one-compressor master (before: 4 songs, up to 2.65 dB off; an acoustic song lost 2.2 dB above 6 kHz). Reference matching above the default 60 % may go further: the EQ limits grow evenly to 8 dB boost / 10 dB cut at 100 % (60 % and below are unchanged), so at 100 % the tone gap to the reference closed about 20–30 % more (rock to a techno reference 4.17 → 3.30 dB). Masters without these settings are unchanged: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-08

- Changes you can hear: the default loudness is now −11 LUFS for every genre (−14 Spotify, −16 Apple and −9 are one click) – at −14 a well-mixed song often changed too little to hear: with level-matched A/B on 85 songs, songs with an audible change went from 69 to 84 (10 well-mixed rock songs: 2 → 10). One tap of Warmer is now +2.0 dB, Brighter / Darker 1.5 dB (audible on 82 and 75 of 85 songs, before 1 and 0); the Bright style +2.5 dB. Punchy and “More punch” now drive a transient shaper that lifts the first milliseconds of each hit (Punchy up to 6 dB; audible on 64 of 85 songs, before 1; one “More punch” tap 58, before 0), with half the clipper so the lifted hits are not clipped flat again – Punchy masters at −11 often end at their best clean level, about 1 LU quieter. A mix that only happens to sit near the target loudness (peak-to-loudness ratio 12 dB or more) now gets the full chain instead of level only. 0 true-peak overs.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-08

- Reference matching: “How closely” now moves in even steps from the normal master (0 %) to as close as the EQ safely goes (100 %), and a reference now counts for every song – before, a mix already at the target loudness or already limited ignored it. With each song’s own released master as the reference (21 mix/master pairs), the tone gap at 100 % fell from 0.92 to 0.70 dB on 11 electronic tracks (mix: 1.18 dB) and from 0.23 to 0.17 dB on 10 rock tracks. On 13 cross-genre song pairs the share of the gap closed is 7 / 13 / 16 / 21 / 24 % at 20 / 40 / 60 / 80 / 100 % (before: 17 % at 20 % and 21–22 % from 40 % on), and bands that end more than 1 dB further from the reference than the normal master leaves them went from 26–29 to 0–2. Masters without a reference are unchanged: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-06

- New opt-in controls under Advanced → Stage limits: switch off or cap each stage (corrective EQ, glue compressor, clipper, limiter, high-pass, fast compressor) – when a limit stops the song short of its loudness, it ends at its best clean level and the report names the stage; limiter character “Clean” (slower recovery, less pumping on beat-driven songs at −11 and −9 LUFS, a little quieter – the report says how much louder Standard would be); a reference track now travels as data in the recall string, so the string alone reproduces the master. Nothing changes unless you set them: every render of the 64-song set is identical.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-05

- Already-mastered files: the density test now caps the true peak at 0 dBFS, so a loud released MP3 or AAC (whose decoded peaks overshoot full scale by 0.5–3 dB) is recognised as already mastered and gets level, ceiling and a light EQ only – no glue compression and no clipper. Songs that are not already loud are unchanged (every render of the 64-song set is identical).
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-04

- Pro round 4: less pumping at Competitive (−11 LUFS) – the glue compressor releases over 1.5 s and no longer reacts to the kick and bass below 300 Hz, and the limiter recovers more slowly (a master held back by the limiter’s cap is checked again with the normal recovery and the louder one is kept); measured on real songs the level swing of the 2.5–7 kHz band with the beat went from 3.1 to 2.53 dB in the median. Top-end cuts above 6 kHz now stay within 1.5 dB on every mix (harshness is corrected below 6 kHz). Cost: a few masters that stop at the limiter’s cap (“best clean master”) are 0.06–0.25 LU quieter.
- Real songs on target: −14 55/64 · −11 46/64 · −9 41/64 · 0 true-peak overs

## 2026-12-04

- Pro round 3: long files – up to 2 hours instead of 20 minutes – are mastered in blocks from the browser’s private storage on your device (block renderer; same engine, output identical sample for sample); a 60-minute 48 kHz stereo file took 2.3 min with 0.78 GB of tab memory. Sound unchanged.
- Real songs on target: −14 56/64 · −11 47/64 · −9 43/64 · 0 true-peak overs

## 2026-12-03

- Pro round 2: the stereo image is kept (when compression and limiting would make the mix more than 1.2 dB wider, the sides are turned down before the limiter); the studio and the new command-line tool share one render path and deterministic maths, so both give the same file bit for bit; engine source published (MIT).
- Real songs on target: −14 56/64 · −11 47/64 · −9 43/64 · 0 true-peak overs

## 2026-12-03

- Pro round: Auto true-peak ceiling −1 dBTP with an automatic check after AAC/MP3 encoding (Spotify-safe −2 dBTP one click away); glue compressor slower and range-limited, very dynamic mixes treated gently with “Any genre”, a master fed back in gets level and ceiling only, clean-up high-pass only when there is rumble or DC (zero-phase EQ on dense mixes), top-end cuts capped, new style Transparent.
- Real songs on target: −14 57/64 · −11 47/64 · −9 43/64 · 0 true-peak overs

## 2026-12-01

- Studio round for musicians: reference tracks match tone only unless you also ask for their loudness, a de-esser (off unless you set it), trimming and fades, preview for every change. The default chain is unchanged: all 256 renders of the real-music sets (64 songs × −14, genre default, −11 and −9) gave the same measured values before and after.
- Real songs on target: unchanged: −14 60/64 · −11 39/64 · −9 24/64 · 0 true-peak overs

## 2026-12-01

- Loud −9 LUFS range on beat-driven genres approved by listening; −14, genre default and −11 untouched.
- Real songs on target: −14 60/64 · −11 39/64 · −9 24/64 (beat songs 19/36) · 0 true-peak overs

## 2026-11-30

- Third review: fast compressor range-limited and switched off for acoustic, jazz and classical; clip detection rewritten; never quieter than the input when the target is above it.
- Real songs on target: −14 59 → 60/64 · −11 48 → 39/64 · −9 28 → 24/64 – quieter on the loud targets, cleaner at the same settings

## 2026-11-30

- Loud path rework: every stage sized against a model of the final limiter; second chance for beat-driven genres.
- Real songs on target: dev set: −11 17 → 25/31 · −9 3 → 13/31 · 0 true-peak overs

## 2026-11-29

- Rework: tonal targets measured from 602 released tracks; input checks; transient clipper; program-dependent limiter.
- Real songs on target: first real-music measurements (held-out FMA tracks)

