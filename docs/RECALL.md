# Recall strings (`fam1.`)

A recall string holds the settings of one master. The website shows it under Advanced → Settings preset, writes it into the
comment tag of every download (ID3 COMM, Vorbis COMMENT, MP4 ©cmt, WAV ICMT) and into the QC sheet. `bin/fam-master.mjs
--recall <string>` masters a WAV/AIFF with exactly those settings.

## Format

`fam1.` + base64url (no padding) of a UTF-8 JSON object:

| Field | Type | Meaning |
|---|---|---|
| `app` | `"freeaimastering.com"` | required |
| `v` | `1` | format version, required |
| `engine` | string | first 12 hex digits of the sha256 of the engine (`dsp/*.js`, sorted by name) that made the master |
| `style` | string | key of `STYLES` in `dsp/presets.js` (`balanced`, `warm`, `bright`, `punchy`, `loud`, `gentle`, `transparent`) |
| `genre` | string | key of `GENRES` (`auto`, `hiphop`, `trap`, `edm`, `pop`, `rock`, `metal`, `acoustic`, `lofi`, `jazz`, `classical`, `podcast`) |
| `target` | string or null | key of `TARGETS` (`streaming`, `apple`, `competitive`, `loud`, `podcast`); null = the style/genre default or `over.lufs` |
| `over` | object | overrides passed to `resolveSettings()`: slider values (`warmth`, `brightness`, `punch`, `width`, `deess`, `lufs`) and changes from "Ask for changes" (`glue`, `monoBass`, `userEq` – a list of `{type, fc, gain, Q}` filters of at most ± 6 dB) |
| `tp` | string | true-peak ceiling: `""` = Auto (−1 dBTP), `"spotify"` = −2 dBTP above −14 LUFS, otherwise dBTP as a number in a string |
| `mono` | string | mono low end: `auto`, `on`, `off` |
| `multiband` | boolean | three-band compressor instead of the glue compressor |
| `edit` | object | `trim`: `"auto"` or boolean (silence trim at start/end), `fadeIn`, `fadeOut` in seconds |
| `post` | array of numbers | optional: the plain gain steps (dB) the website applied after its Auto-ceiling check of the AAC/Opus copy; `--recall` applies them too |

Example (decoded):

```json
{"app":"freeaimastering.com","v":1,"engine":"26410e428ae6","style":"balanced","genre":"pop","target":"competitive",
 "over":{},"tp":"","mono":"auto","multiband":false,"edit":{"trim":"auto","fadeIn":0,"fadeOut":0},"post":[-0.3]}
```

## Reproducing a master

```
node bin/fam-master.mjs mix.wav master.wav --recall fam1.eyJ...
```

- Input: the same file as in the browser, as WAV or AIFF (convert MP3/M4A/FLAC with a lossless decoder first; the browser's
  own decoder may differ in the last bits for lossy files).
- Output: 24-bit WAV by default (`--bits 16|24|32`). For the same input and settings the PCM data is bit-identical to the
  browser's download (the browser adds tags around it). All transcendental math in `dsp/` uses `dsp/m.js`, so Node and
  browsers give the same bits.
- Other flags override single fields of the string (`--target`, `--style`, `--ceiling` …).

### Older engine versions

The `engine` field names the engine that made the master. If it differs from the engine you run, the same settings can sound
slightly different (see `CHANGELOG.md`). To reproduce such a master bit for bit, check out the tag whose engine hash matches
and run its CLI:

```
git checkout <tag>
node bin/fam-master.mjs mix.wav master.wav --recall fam1.eyJ...
```

Each `CHANGELOG.md` entry names the engine sha256 of its version.

### What a recall string does not hold

- The reference track. A master made with a reference track cannot be reproduced from the string alone (see the section
  below for the planned extension).
- Album settings (album masters are planned from all songs together).
- MP3/AAC/Opus encoding (done by the browser).

## Fields added in 2026-12 (stage limits, limiter mode, reference curve)

All three are optional; a string without them masters exactly as before (the default render did not change).

- `over.stage` – limits per stage (Advanced → Stage limits in the studio): `eq` 0–1 (share of the corrective EQ; 0 = no EQ), `hp: false`
  (no clean-up high-pass), `glue: false | dB` (glue compressor off or at most this much), `fast: false` (no fast compressor), `clip: false | dB`
  (clipper off or at most this much), `lim: dB` (most limiter reduction). When a limit stops the song short of its target, the master ends at its
  best clean level and the report names the stage. CLI: `--eq 0.5 --no-hp --glue off|N --no-fast --clip off|N --lim-max N`.
- `over.limiter: "clean"` – the Clean limiter character at loud targets (−12 … −9 LUFS): it stops earlier and pumps less; the report says how
  much louder Standard would be. CLI: `--limiter clean`.
- `tp` – besides `""` (Auto), `"spotify"` and −1 / −1.5 / −2, any number from −3.0 to −0.1 dBTP. CLI: `--ceiling -0.3`.
- `ref` – a reference track as data, so the string alone reproduces a master made with a reference: `b` (its 1/3-octave band levels, the numbers
  the tone matching uses, 2 decimals), `l` (its loudness, LUFS), `t` (its true peak, dBTP), `k` (how closely, 0–1), `ld` (also match its
  loudness), `h` (SHA-256 of the reference file, to identify it – the file itself is never needed). No audio is in the string.

The studio writes the recall string as the first word of the comment tag; anything after a space is a note for people and is ignored by
`--recall`. When the string's `engine` differs from the CLI's own engine, the CLI warns – see `ENGINES.md` for the matching release tag.
