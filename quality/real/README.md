# Reproduce our numbers – the 64-song quality gate

The website's specification ([freeaimastering.com/how-ai-mastering-works#spec](https://www.freeaimastering.com/how-ai-mastering-works#spec))
and `docs/LIMITS.md` quote a quality gate run on 64 real songs. This folder has everything to run it yourself except the
audio, which you fetch from its public source:

| File | What it is |
|---|---|
| `songs.json` | the 64 gate songs (31 `dev` songs the engine was tuned on + 33 held-out `test` songs) and 10 already-loud released tracks (`loud`), with FMA id, artist, title, licence and source page |
| `real_set.json`, `real_set_test.json` | the same dev / test lists as the gate reads them (id, genre class, input loudness) |
| `fetch_songs.py` | downloads exactly those MP3s from the Free Music Archive dataset (range requests into `fma_full.zip`, no full download) and decodes them for the gate |
| `pro_gate.sh` | the gate: masters every song with four settings (Any genre −14, genre default, −11, −9) plus a second pass and the Transparent style, measures each master with independent meters, runs the pumping probes, prints the tables and the gates |
| `pro_render.mjs`, `real_set.mjs` | rendering + the engine-side numbers per song |
| `pro_measure.py` | independent meters: pyloudnorm loudness, 16× oversampled true peak, ffmpeg cross-check, peaks after AAC / MP3 / Vorbis / Opus encoding, residual |
| `pump_real.mjs`, `pump_probe.mjs` | pumping on the beat songs (2.5–7 kHz band level following the kick) and on a synthetic kick + pad |
| `hp_peaks.mjs`, `loud_inputs.mjs` | the EQ stage's true-peak rise on 8 loud released tracks; already-loud files at −11 |
| `pro_summary.py` | the tables and pass/fail gates (`summary.txt`, `summary.json`) |
| `engine_hash.py` | the sha256 of the engine that was measured |
| `last_gate/` | our latest run: `summary.txt`, `summary.json`, `engine.json` (compare your run with it) |

## Run it

Needs Node 18+, Python 3.9+ with numpy, scipy, soundfile and pyloudnorm, ffmpeg, and for the codec rows `lame` and (macOS)
`afconvert`. About 5 GB of disk for the decoded songs; 30–80 minutes on a laptop.

```
python3 -m venv .venv && .venv/bin/pip install numpy scipy soundfile pyloudnorm
python3 quality/real/fetch_songs.py --out quality/real/data          # ~0.9 GB of MP3, decoded to ~4.4 GB float32
FAM_PY=.venv/bin/python FAM_CACHE=quality/real/data/cache FAM_MP3=quality/real/data/mp3 \
  bash quality/real/pro_gate.sh out/gate
diff out/gate/summary.txt quality/real/last_gate/summary.txt
```

Options (environment): `PAR` parallel songs (default 5), `GATE_IDS=141444,150694` a subset, `PM_CODECS=all` adds Vorbis and
Opus (default AAC 256 + MP3 320), `SKIP_PY=1` engine rows only, `SKIP_PUMP=1`, `SKIP_HP=1`, `SKIP_LOUD=1`, `FAM_ENG=<dir>` another
engine copy (default `dsp/` of this repository), `NODE` the node binary.

Our runs use `PM_CODECS=all`. Expected differences: the render-time row (your machine), and the `REG` gate rows, which compare against an earlier run
(`pro_gate.sh out/gate --base <earlier gate dir>`). The render numbers (loudness, limiter, hits) must match `last_gate/` exactly when `engine.json` is the same: the engine is
deterministic (`dsp/m.js`). The codec rows depend on your encoder builds (afconvert exists only on macOS; without it the AAC
row is empty) and the pyloudnorm/ffmpeg rows on library versions, so they may differ in the last digit.

## Licences

The songs are released by their artists under CC BY, CC BY-SA, CC0 or the Public Domain Mark (per song in `songs.json`; some
FMA pages give only "Attribution" without a version – shown as such). This repository contains no audio and does not
redistribute the songs; `fetch_songs.py` reads them from the FMA dataset (github.com/mdeff/fma) for your own measurement.
