# Changelog

The date is the day the engine was measured on the 64-song quality gate (31 tuning songs + 33 held-out songs, licensed CC BY/CC0 from the Free Music Archive). Numbers per round are on https://www.freeaimastering.com/how-ai-mastering-works#changelog.

## 2026.12.4 (2026-12-04) – engine sha256 aa97bb9efe40

- Pro round 3: long files – up to 3 hours instead of 20 minutes – are mastered in blocks from the browser’s private storage on your device (block renderer; same engine, output identical sample for sample); a 60-minute 48 kHz stereo file took 2.3 min with 0.78 GB of tab memory. Sound unchanged.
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

