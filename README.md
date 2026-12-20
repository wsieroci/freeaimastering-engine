# freeaimastering-engine

The mastering engine of [freeaimastering.com](https://www.freeaimastering.com/) – the code the website runs in your browser,
here with a command-line tool. Rule-based DSP (an expert system, no machine learning): loudness per ITU-R BS.1770-4,
EQ toward tonal ranges measured from released tracks, glue and fast compression, a transient clipper, a look-ahead
true-peak limiter, and a report of every decision. Pure JavaScript ES modules, no dependencies, MIT licence.

Version 2026.12.20 · engine sha256 `416ba6de129b` (the hash the website prints in its
[specification](https://www.freeaimastering.com/how-ai-mastering-works#spec) – same number = same engine).

## The website

[freeaimastering.com](https://www.freeaimastering.com/) runs this engine in the browser tab. The song is not uploaded to be
mastered: decoding, analysis, mastering and playback happen on your device.

- **Free:** mastering and listening without an account and without a limit. You can download 1 song a day: the first one
  as MP3 320 kbps without an account, after that with a free account (Google, or your e-mail address and a 6-digit
  code – no password, no payment) as MP3 (320 kbps or V0), 16-bit WAV, and AAC or Opus where the browser has the
  encoder. The LUFS meter, mix check and other measuring tools need no account.
- **Pro (optional):** $9.99 a month, $79 a year, or $199 once (lifetime, for the first 100 buyers). It removes the daily
  limits and adds 24-bit and 32-bit float WAV, FLAC, the release pack and a CD image. Current prices and limits:
  [freeaimastering.com/pro](https://www.freeaimastering.com/pro).
- **What can leave the device:** only what you choose to send – a share link you make, or a song you save to
  "My songs" (the site's private cloud library). Mastering itself never needs either.

In: WAV, AIFF, FLAC, MP3, M4A. Level-matched before/after, a report of every stage, versions, release files for
distributors, album and batch mastering. Loudness presets: Streaming -14, Competitive -11, Club -9, Apple Music -16 LUFS.
Default since v2026.12.8-2: -11 for every genre and style (Gentle -16, Loud -9, Podcast / voice -16), in the studio and on
the command line; before it, -14 for most genres. Recall strings from the studio always carry the target.

## How to verify that nothing is uploaded

You do not have to take our word for it:

1. **Network tab.** Open the browser's developer tools (F12 → Network), load a song and master it. You see the page's own
   files, small same-origin usage counts (`/a/e`, no audio and no file names) and the site's session recorder from
   `www.plainreplay.com` (page clicks and scrolling, run by the same operator; it never records audio – block it and the
   site works the same). No request carries your audio; the request sizes stay small however big your song is.
2. **Offline.** Open the site once, then turn on airplane mode (or disconnect Wi-Fi) and master a song: it still works,
   because the engine runs in the tab (a service worker keeps the app for offline use). Downloads check the free account
   online (a device that signed in before can still save offline).
3. **Same engine, same output.** The site prints this engine's hash in its
   [specification](https://www.freeaimastering.com/how-ai-mastering-works#spec). Master a WAV in the studio with a
   16-bit WAV download, copy its recall string, and run `node bin/fam-master.mjs mix.wav master.wav --recall <string>`
   here: the audio data is bit-identical (the website only adds tags around it). Compare the decoded audio, e.g.
   `ffmpeg -i site.wav -map 0:a -f md5 -` and the same for `master.wav`.

## Command line

Node 18 or newer, nothing to install:

```
git clone https://github.com/wsieroci/freeaimastering-engine.git && cd freeaimastering-engine
node bin/fam-master.mjs mix.wav master.wav                        # Balanced, any genre, -11 LUFS, Auto ceiling -1 dBTP
node bin/fam-master.mjs mix.wav master.wav --target -14            # Spotify's level (Streaming)
node bin/fam-master.mjs mix.wav master.wav --target -11 --style punchy --ceiling -2 --bits 24 --report
node bin/fam-master.mjs mix.wav master.wav --recall fam1.eyJ...    # the studio's recall string: identical settings
```

Options: `--target -16|-14|-11|-9|<LUFS>`, `--style balanced|warm|bright|punchy|loud|gentle|transparent`,
`--genre auto|hiphop|trap|edm|pop|rock|metal|acoustic|lofi|jazz|classical|podcast`, `--ceiling auto|spotify|<dBTP>`
(Auto = -1 dBTP; spotify = -2 dBTP for masters louder than -14 LUFS), `--bits 16|24|32` (16 = TPDF dither),
`--trim auto|on|off`, `--fade-in <s>`, `--fade-out <s>`, `--mono auto|on|off`, `--multiband`, `--post-gain <dB>[,<dB>]`,
`--report` (every stage in words and numbers), `--quiet`. Input: WAV (16/24/32-bit, float) or AIFF, mono or stereo.

### Long files

A file longer than about 13 minutes of 48 kHz stereo (the studio's in-memory budget), or any file with `--blocks`, is mastered
by the block renderer: every full-length array of the engine lives in a scratch file (`--scratch <dir>`, default the system
temp dir, deleted afterwards) and is processed in blocks of 2^20 samples with the state of every filter, envelope, look-ahead
and running sum carried from block to block. The output is bit-identical to the in-memory render (`dsp/arr.js`; the
studio does the same in the browser's private storage, up to 3 hours). Measured: a 60-minute 48 kHz stereo WAV used
223 MB of memory and 6.2 GB of scratch space.

### Same output as the browser

`bin/fam-master.mjs` calls the engine exactly as the studio's Web Worker does (`masterTake` in `dsp/master.js`: decisions,
render, the "never quieter than the input" fallback, fades; the same silence-trim rule; the same WAV writer and dither
seed). For a WAV input and the same settings, the PCM data of `master.wav` is bit-identical to the WAV the website
downloads (the website adds tags around it). Two things only the browser does, both recorded in the recall string:

- **Auto ceiling check after encoding**: the studio encodes the master to AAC (Opus in Firefox) with the browser's own
  encoder and, if that copy peaks above -0.5 dBTP, lowers the whole master by a plain gain. The recall string written
  into each download carries that gain as `post`; `--recall` (or `--post-gain`) applies it, so the result matches.
- **MP3 / AAC / Opus export** happen in the browser (LAME and WebCodecs) and are not part of this repository.

## Use the engine in code

```js
import { decodeWav, encodeWav } from './dsp/wav.js';
import { master } from './dsp/master.js';
import { resolveSettings } from './dsp/presets.js';
const { channels, fs } = decodeWav(arrayBuffer);
const res = master(channels, fs, resolveSettings('balanced', 'rock', { target: 'competitive' }));
// res.channels (Float32Array per channel), res.before / res.after (LUFS, true peak, LRA, spectrum), res.decisions, res.stats
```

## Compared with Matchering

[Matchering](https://github.com/sergree/matchering) (GPLv3, Python) is the best-known open-source automatic mastering tool.
It needs a reference track and matches your mix to it (RMS, frequency response, peak level, stereo width). This engine
works without a reference: it aims at tonal ranges measured from released tracks and at a loudness target you choose
(-16 to -9 LUFS), and it can also match a reference track (the website's reference mastering uses that). Other differences:
it runs in the browser as well as in Node, has no dependencies, is MIT-licensed, limits true peaks (BS.1770 oversampled)
and writes a report of every decision. Matchering is a good choice if you work in Python and always have a reference.

## Tests and quality checks

```
node --test tests/*.test.mjs                        # unit tests (synthetic signals; ffmpeg optional for FLAC checks)
python3 -m venv .venv && .venv/bin/pip install numpy scipy soundfile pyloudnorm
.venv/bin/python tests/quality/gen.py out/audio       # synthetic test mixes with known problems
.venv/bin/python tests/quality/verify.py out/audio out/masters node   # meter vs pyloudnorm, true peak, tone fixes, distortion
node tests/quality/pump_probe.mjs                     # pumping probe (kick + pad)
node tests/quality/pro_probes.mjs out/probes && .venv/bin/python tests/quality/pro_probes.py out/probes   # clipper, dither, resampler, true-peak stress
.venv/bin/python tests/quality/pro_measure.py in.wav master.wav name   # independent meters (16x true peak, codec peaks with ffmpeg/lame/afconvert)
```

The full 64-song gate of the website (real songs from the Free Music Archive; results in the
[specification](https://www.freeaimastering.com/how-ai-mastering-works#spec)) is in `quality/real/` – the song list with
licences, a script that fetches the songs from the FMA dataset (the audio is not redistributed here), the gate scripts and the
summary of our latest run: see `quality/real/README.md` ("Reproduce our numbers"). Last gate on this engine: -14 LUFS 55/64, genre default 47/64,
-11 46/64, -9 41/64 within 0.5 LU; 0 true-peak overs (16x).

## Documentation

- `docs/SIGNAL_FLOW.md` – every stage in order, with each threshold and limit and the name of the constant that holds it
- `docs/RECALL.md` – the `fam1.` recall string and how to reproduce a master exactly (also with an older engine version)
- `docs/LIMITS.md` – what the engine does not do well, with the numbers of the latest gate; Dolby Atmos and DDP are out of scope

`python3 tools/check_docs.py` checks that every constant the docs name exists in `dsp/`.

## What is where

| File | What it does |
|---|---|
| `dsp/master.js` | analysis → decisions (`decide`) → render (`render`): EQ, glue, stereo, fast compressor, leveller, low band, clipper, limiter search, checks |
| `dsp/loudness.js` | ITU-R BS.1770-4 K-weighting, gating, integrated loudness, LRA |
| `dsp/truepeak.js` | 4x polyphase true-peak meter and the limiter's peak envelope |
| `dsp/dynamics.js` | compressor, look-ahead true-peak limiter with hold, 8x oversampled soft clipper, de-esser |
| `dsp/presets.js`, `dsp/profiles.js` | styles, targets, genres; tonal ranges measured from 602 released tracks |
| `dsp/report.js` | the plain-language report of every decision |
| `dsp/wav.js`, `dsp/aiff.js`, `dsp/flac.js`, `dsp/resample.js` | file formats (TPDF dither), polyphase resampler |

## Licence

MIT – see `LICENSE`. Every file in this repository is original work of freeaimastering.com, except that `dsp/m.js`
(deterministic exp/log/sin/cos) follows the algorithms and coefficients of fdlibm, Copyright (C) 1993 Sun Microsystems,
whose permissive notice is kept in that file. The website's MP3 export uses LAME (LGPL), which is not part of this repository.
