#!/bin/bash
# Pro quality gate (REVIEW_FABLE_PRO_2026-12-03, PRO-00). Masters the 64-song set (dev real_set.json + test
# real_set_test.json; tune ONLY on dev) with Fable's four settings plus second pass and Transparent, measures every master
# with independent meters, runs the pumping probes and the high-pass probe, prints the tables of the review's section 2
# and exits non-zero when a gate of PRO-01 ... PRO-07 (or a regression against --base) fails.
#   tests/quality/pro_gate.sh <out dir> [--base <dir>] [--only PRO-02,...] [--pro01]
#   tests/quality/pro_gate.sh <out dir> --set pro [...]   (review 9 R9-05: the pro acceptance set real_set_pro.json – raw 24-bit
#   mixes at 44.1 / 48 / 96 kHz, decoded at their NATIVE rate by fetch_pro_set.py into FAM_PRO_CACHE; same render + independent meters,
#   pumping via pump_pro.mjs; no synthetic probe / hp / loud rows (they do not depend on the set); gates are reported, exit 0)
# env: FAM_CACHE (decoded songs, <id>.f32 stereo 44.1 kHz; real_set.mjs writes them), FAM_MP3 (FMA mp3 dir, for the 8 loud
# tracks), FAM_PY (python with numpy scipy soundfile pyloudnorm), NODE, PAR (parallel songs, default 5), GATE_IDS (comma
# list to limit the songs), GATE_KEYS (pro_render keys), PM_CODECS (default aac256,mp3_320; 'all' adds Vorbis + Opus),
# SKIP_PY=1 (engine rows only, no independent meter), SKIP_PUMP=1, SKIP_HP=1, SKIP_LOUD=1, FAM_ENG (engine dir, default
# dsp – point it at a copy to keep editing the engine while a gate runs).
# Needs ffmpeg, lame and afconvert (macOS) for the codec peaks. Takes 30-80 min on a laptop.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$1; shift
SET=
if [ "${1:-}" = --set ]; then SET=$2; shift 2; fi
mkdir -p "$OUT/wav"
NODE=${NODE:-node}
PY=${FAM_PY:-python3}
CACHE=${FAM_CACHE:-$HERE/data/cache}
MP3=${FAM_MP3:-$HERE/data/mp3}
PAR=${PAR:-5}
KEYS=${GATE_KEYS:-any14,gdef,g11,g9,sp14,spdef,tr14,tr11}
ENG=${FAM_ENG:-$HERE/../../dsp}
if [ "$SET" = pro ]; then
  CACHE=${FAM_PRO_CACHE:-$HERE/data/pro-cache}
  SKIP_HP=1; SKIP_LOUD=1
elif [ -n "$SET" ]; then echo "unknown --set $SET" >&2; exit 2; fi
"$PY" -c "
import json
s=json.load(open('$HERE/real_set_pro.json')) if '$SET'=='pro' else json.load(open('$HERE/real_set.json'))+json.load(open('$HERE/real_set_test.json'))
ids='${GATE_IDS:-}'.split(',') if '${GATE_IDS:-}' else None
for t in s:
    if ids is None or str(t['id']) in ids: print(t['id'], t['cat'], *([t['sr']] if '$SET'=='pro' else []))" > "$OUT/list.txt"
: > "$OUT/eng.jsonl"; : > "$OUT/ana.jsonl"
"$PY" "$HERE/engine_hash.py" "${FAM_ENG:-$HERE/../../dsp}" "$OUT" > /dev/null   # which engine was measured
export NODE PY CACHE OUT KEYS HERE ENG
one() {
  id=$1; cat=$2
  if [ -n "${3:-}" ]; then export FAM_FS=$3; fi   # pro set: native sample rate of this song
  "$NODE" --max-old-space-size=6144 "$HERE/pro_render.mjs" "$id" "$cat" "$CACHE" "$OUT/wav" "$KEYS" "$ENG" > "$OUT/wav/$id.eng" 2> "$OUT/wav/$id.err"
  if [ -z "${SKIP_PY:-}" ]; then
    first=1
    for k in any14 gdef g11 g9; do
      f="$OUT/wav/${id}_$k.wav"; [ -f "$f" ] || continue
      auto=""; case $k in g11|g9) auto=1;; esac
      if [ $first = 1 ]; then PM_AUTO=$auto PM_DELETE=1 "$PY" "$HERE/pro_measure.py" "$CACHE/$id.f32" "$f" "${id}_$k" >> "$OUT/wav/$id.ana" 2>> "$OUT/wav/$id.err"; first=0
      else SKIP_IN=1 PM_AUTO=$auto PM_DELETE=1 "$PY" "$HERE/pro_measure.py" "$CACHE/$id.f32" "$f" "${id}_$k" >> "$OUT/wav/$id.ana" 2>> "$OUT/wav/$id.err"; fi
    done
  fi
  rm -f "$OUT"/wav/${id}_*.wav
}
export -f one
date +"start %T"
cat "$OUT/list.txt" | xargs -P "$PAR" -L 1 bash -c 'one "$0" "$1" "${2:-}"'
cat "$OUT"/wav/*.eng > "$OUT/eng.jsonl" 2>/dev/null; cat "$OUT"/wav/*.ana > "$OUT/ana.jsonl" 2>/dev/null
date +"renders done %T"
if [ -z "${SKIP_PUMP:-}" ] && [ "$SET" = pro ]; then
  : > "$OUT/pump.jsonl"; for p in 0 1 2; do "$NODE" "$HERE/pump_pro.mjs" "$CACHE" $p 3 "$ENG" > "$OUT/pump_$p.jsonl" & done
  wait; cat "$OUT"/pump_?.jsonl > "$OUT/pump.jsonl"; rm -f "$OUT"/pump_?.jsonl
elif [ -z "${SKIP_PUMP:-}" ]; then
  "$NODE" "$HERE/pump_probe.mjs" "$ENG" > "$OUT/probe.json" &
  : > "$OUT/pump.jsonl"; for p in 0 1 2; do "$NODE" "$HERE/pump_real.mjs" "$CACHE" $p 3 "$ENG" > "$OUT/pump_$p.jsonl" & done
  wait; cat "$OUT"/pump_?.jsonl > "$OUT/pump.jsonl"; rm -f "$OUT"/pump_?.jsonl
fi
[ -z "${SKIP_HP:-}" ] && "$NODE" "$HERE/hp_peaks.mjs" "$MP3" "$ENG" > "$OUT/hp.jsonl"
# review 5 R5-10 (2026-12-05): loud released files at Any genre -11 (song230.mp3 is read from $MP3 too)
[ -z "${SKIP_LOUD:-}" ] && "$NODE" "$HERE/loud_inputs.mjs" "$MP3" "$ENG" > "$OUT/loud.jsonl"
date +"probes done %T"
"$PY" "$HERE/pro_summary.py" "$OUT" ${SET:+--set $SET} "$@" | tee "$OUT/summary.txt"
exit ${PIPESTATUS[0]}
