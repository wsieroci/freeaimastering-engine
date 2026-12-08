# Known limits

What the engine does not do well, measured on the 64-song quality gate (31 tuning songs + 33 held-out songs, released
tracks licensed CC BY / CC BY-SA / CC0 from the Free Music Archive, decoded from MP3 at 44.1 kHz). The targets are our own
engineering targets, not a standard; listening decides in the end. How to re-run the gate: `quality/real/README.md`.

The table below is generated from the gate summary that ships in `quality/real/last_gate/` (`tools/limits_table.py`).

<!-- gate:begin -->
Numbers from the gate run on engine sha256 `268fea9d8a71` (64 songs).

| Measure | Target (ours, not a norm) | Any genre −14 | Genre default | Competitive −11 | Loud −9 | In words |
|---|---|---|---|---|---|---|
| True-peak overs (16× independent meter) | 0 | 0/64 | 0/64 | 0/64 | 0/64 | Never above the ceiling. |
| On target ±0.5 LU (stopped at the limiter cap) | – | 55/64 (11) | 56/64 (12) | 46/64 (26) | 41/64 (42) | A song that would need more limiting than the cap allows stops at its best clean level and the report says so. |
| Pumping 2.5–7 kHz with the beat, beat songs: median / max dB; songs > 3 dB | −14 ≤ 1.5 / 6; −11 ≤ 2.5 / 6; −9 ≤ 3.5 / 9 | 1.5 / 9.14; 6 of 33 | – | 2.53 / 9.48; 11 of 33 | 5.74 / 16; 29 of 33 | At loud targets the full-band limiter on its cap ducks the mid band with the kick – audible on some songs. |
| Top end: 6–16 kHz vs 0.5–2 kHz not down by > 1.5 dB (songs below −3 dB) | ≥ 61 of 64 | 56/64 (1) | 56/64 (3) | 55/64 (3) | 55/64 (5) | On a few songs the top loses more than 1.5 dB against the mids although the EQ does not cut it. |
| Mono sum worse than the input by > 0.3 dB | 0 | 3 | 3 | 3 | 0 | Caused by the corrective EQ, not by the stereo stage. |
| Opus 128 kbps copy: max dBTP; songs above 0 | ≤ 0 or a warning | 0.56; 5 | 2.57; 12 | 2.57; 18 | 1.72; 28 | The Opus codec (YouTube) adds peaks; the website reports them and offers a lowered YouTube copy. |
| AAC 256 copy before the Auto check: max dBTP | ≤ −0.5 after the Auto check | -0.49 | -0.24 | -0.24 | -0.03 | The website lowers the master by the excess (Auto ceiling); the CLI does it only with --post-gain/--recall. |

Second pass (a master fed back in): −14 – 57/64 unchanged, largest level change 4.07 LU; genre default – 57/64 unchanged, largest level change 2 LU. The songs that change are the ones the first pass stopped early (target: |ΔLUFS| ≤ 0.1 on all).

Transparent style at −14: a 1/3-octave band moves by more than 0.3 dB on 40 of 64 songs (max 3.45 dB) – the limiter turns the loud passages of dynamic songs down, which shifts the average spectrum; there is no EQ.

Synthetic kick + pad probe (pad level change in dB): −14 2.43, −11 4.51, −9 10.29 (targets ≤ 2 / 4 / 7).

<!-- gate:end -->

## Not measured yet

- The gate songs are released masters decoded from MP3 at 44.1 kHz. Raw 24-bit mixes at 48 or 96 kHz are covered only by
  synthetic probes (`tests/quality/pro_probes.mjs`) so far.
- No listening test with enough listeners: the blind test on the website has too few votes to say anything.

## Out of scope

- **Dolby Atmos** and other immersive formats.
- **DDP images** for CD replication. The website writes a WAV image with a CUE sheet instead.
- Mid/side EQ, dynamic EQ, plug-in formats (VST/AU/AAX).
