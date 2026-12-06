#!/usr/bin/env python3
# Review 9 (R9-05): the pro acceptance set as a separate column of the measured specification.
# Reads the summary.json of `pro_gate.sh <dir> --set pro` and returns the `pro_set` block for src/data/pro_spec.json
# (pro_spec.py merges it with `--pro <dir>`; this file can also print it on its own:
#   python3 tests/quality/pro_set_spec.py <pro gate dir> [out.json]
import json, os, sys, collections
HERE = os.path.dirname(os.path.abspath(__file__))


def pro_set(gate):
    S = json.load(open(os.path.join(gate, 'summary.json')))
    if S.get('set') != 'pro': raise SystemExit(f'{gate}/summary.json is not a pro-set run (pro_gate.sh <dir> --set pro)')
    T = json.load(open(os.path.join(HERE, 'real_set_pro.json')))
    comp = {'songs': len(T), 'dev': sum(t['split'] == 'dev' for t in T), 'test': sum(t['split'] == 'test' for t in T),
            'by_sr': dict(sorted(collections.Counter(str(t['sr']) for t in T).items())), 'genres': sorted({t['genre'] for t in T}),
            'raw': sum(t['kind'] in ('raw mix', 'raw recording') for t in T)}
    keys = {}
    for k in ('any14', 'gdef', 'g11', 'g9'):
        o = S['keys'].get(k)
        if not o: continue
        r = {'n': o['n'], 'hits': o['hits'], 'capped': o['capped'], 'overs16': o.get('overs16'), 'tp16_minus_ceiling_max': o.get('tp16_minus_ceiling_max'),
             'hi_vs_mid_ge_m15': o['hi_vs_mid_ge_m15'], 'hi_vs_mid_lt_m3': o['hi_vs_mid_lt_m3'], 'nlLoud_med': o.get('nlLoud_med'),
             'proxy10_med': o['proxy10_med'], 'ms_per_min_med': o['ms_per_min_med']}
        if o.get('pump_real'): r['pump'] = {q: o['pump_real'][q] for q in ('n', 'med', 'max', 'gt3', 'gt6') if q in o['pump_real']}
        for c in ('aac256', 'mp3_320', 'opus128'):
            if o.get('codec_' + c): r[c + '_max'] = o['codec_' + c]['max']
        if o.get('auto'): r['auto'] = {q: o['auto'][q] for q in ('aac_max', 'mp3_max') if q in o['auto']}
        keys[k] = r
    failed = [f"{g['item']} {g['gate']}" for g in S.get('gates', []) if not g['ok']]
    return {'set': comp, 'keys': keys, 'by_sr': S.get('by_sr', {}), 'gates_failed': failed, 'gates_total': len(S.get('gates', []))}


if __name__ == '__main__':
    out = pro_set(sys.argv[1])
    s = json.dumps(out, indent=1, ensure_ascii=False)
    if len(sys.argv) > 2: open(sys.argv[2], 'w').write(s + '\n')
    print(s)
