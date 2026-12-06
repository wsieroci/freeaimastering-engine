#!/usr/bin/env python3
"""Known-limits table (Markdown) from a quality-gate summary.json (tests/quality/pro_summary.py writes it).

  python3 tools/engine/limits_table.py [summary.json]   rewrite the block between the gate markers in tools/engine/docs/LIMITS.md
                                                        (default input: tools/engine/quality_real/last_gate/summary.json)
export_engine.py calls table() so the public LIMITS.md always carries the numbers of the gate snapshot it ships."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BEGIN, END = '<!-- gate:begin -->', '<!-- gate:end -->'
NAMES = [('any14', 'Any genre −14'), ('gdef', 'Genre default'), ('g11', 'Competitive −11'), ('g9', 'Loud −9')]


def table(S, sha=None):
    K = S['keys']
    L = []
    if sha:
        L.append(f'Numbers from the gate run on engine sha256 `{sha[:12]}` ({K["any14"]["n"]} songs).\n')
    L.append('| Measure | Target (ours, not a norm) | ' + ' | '.join(n for _, n in NAMES) + ' | In words |')
    L.append('|---|---|' + '---|' * len(NAMES) + '---|')

    def row(label, target, f, words):
        cells = []
        for k, _ in NAMES:
            try:
                cells.append(f(K[k]) if k in K else '–')
            except (KeyError, TypeError):
                cells.append('–')
        L.append(f'| {label} | {target} | ' + ' | '.join(cells) + f' | {words} |')

    row('True-peak overs (16× independent meter)', '0', lambda o: f"{o['overs16']}/{o['n']}", 'Never above the ceiling.')
    row('On target ±0.5 LU (stopped at the limiter cap)', '–', lambda o: f"{o['hits']}/{o['n']} ({o['capped']})",
        'A song that would need more limiting than the cap allows stops at its best clean level and the report says so.')
    row('Pumping 2.5–7 kHz with the beat, beat songs: median / max dB; songs > 3 dB', '−14 ≤ 1.5 / 6; −11 ≤ 2.5 / 6; −9 ≤ 3.5 / 9',
        lambda o: f"{o['pump_real']['med']} / {o['pump_real']['max']}; {o['pump_real']['gt3']} of {o['pump_real']['n']}",
        'At loud targets the full-band limiter on its cap ducks the mid band with the kick – audible on some songs.')
    row('Top end: 6–16 kHz vs 0.5–2 kHz not down by > 1.5 dB (songs below −3 dB)', '≥ 61 of 64',
        lambda o: f"{o['hi_vs_mid_ge_m15']}/{o['n']} ({o['hi_vs_mid_lt_m3']})", 'On a few songs the top loses more than 1.5 dB against the mids although the EQ does not cut it.')
    row('Mono sum worse than the input by > 0.3 dB', '0', lambda o: str(o['mono_worse03']), 'Caused by the corrective EQ, not by the stereo stage.')
    row('Opus 128 kbps copy: max dBTP; songs above 0', '≤ 0 or a warning', lambda o: f"{o['codec_opus128']['max']}; {o['codec_opus128']['gt_0']}",
        'The Opus codec (YouTube) adds peaks; the website reports them and offers a lowered YouTube copy.')
    row('AAC 256 copy before the Auto check: max dBTP', '≤ −0.5 after the Auto check', lambda o: f"{o['codec_aac256']['max']}",
        'The website lowers the master by the excess (Auto ceiling); the CLI does it only with --post-gain/--recall.')
    L.append('')
    sp = [(k, K[k]) for k in ('sp14', 'spdef') if k in K]
    if sp:
        L.append('Second pass (a master fed back in): ' + '; '.join(
            f"{'−14' if k == 'sp14' else 'genre default'} – {o['atTarget']}/{o['n']} unchanged, largest level change {o['dL_maxabs']} LU" for k, o in sp)
            + '. The songs that change are the ones the first pass stopped early (target: |ΔLUFS| ≤ 0.1 on all).\n')
    if 'tr14' in K:
        o = K['tr14']
        L.append(f"Transparent style at −14: a 1/3-octave band moves by more than 0.3 dB on {o['maxband_gt03']} of {o['n']} songs (max {o['maxband_max']} dB) – "
                 'the limiter turns the loud passages of dynamic songs down, which shifts the average spectrum; there is no EQ.\n')
    p = S.get('probe') or {}
    if p:
        L.append(f"Synthetic kick + pad probe (pad level change in dB): −14 {p.get('edm14q')}, −11 {p.get('edm11')}, −9 {p.get('loud9')} "
                 '(targets ≤ 2 / 4 / 7).')
    L.append('')
    return '\n'.join(L)


def fill(text, S, sha=None):
    a, b = text.index(BEGIN) + len(BEGIN), text.index(END)
    return text[:a] + '\n' + table(S, sha) + '\n' + text[b:]


if __name__ == '__main__':
    snap = os.path.join(HERE, 'quality_real', 'last_gate', 'summary.json')
    if not os.path.exists(snap):   # public engine repo: tools/limits_table.py, quality/real/last_gate, docs/
        snap = os.path.join(HERE, '..', 'quality', 'real', 'last_gate', 'summary.json')
    src = sys.argv[1] if len(sys.argv) > 1 else snap
    S = json.load(open(src))
    ej = os.path.join(os.path.dirname(src), 'engine.json')
    sha = json.load(open(ej))['sha256'] if os.path.exists(ej) else None
    p = os.path.join(HERE, 'docs', 'LIMITS.md')
    if not os.path.exists(p):
        p = os.path.join(HERE, '..', 'docs', 'LIMITS.md')
    new = fill(open(p, encoding='utf-8').read(), S, sha)
    open(p, 'w', encoding='utf-8').write(new)
    print('LIMITS.md updated from', src)
