#!/usr/bin/env python3
# Pro quality gate summary (REVIEW_FABLE_PRO_2026-12-03, PRO-00). Reads the rows pro_gate.sh wrote into <dir>
# (eng.jsonl from pro_render.mjs, ana.jsonl from pro_measure.py, pump.jsonl, probe.json, hp.jsonl), prints the tables of
# the review's section 2 and the acceptance gates of PRO-01 ... PRO-07, writes <dir>/summary.json and exits 1 when a
# gate fails.
#   python3 tests/quality/pro_summary.py <dir> [--base <dir of an earlier run>] [--only PRO-02,PRO-03] [--pro01] [--set pro]
# --set pro (review 9 R9-05): the run is the pro acceptance set (real_set_pro.json, raw 24-bit mixes at 44.1/48/96 kHz). Same tables
#         plus hits per sample rate; the gates are printed as REPORTED (not tuning targets) and the exit code is 0.
# --base: regression checks against an earlier run (hits, overs, proxy, 80 Hz) and the per-track checks that need one
#         (PRO-03 proxy per track, PRO-01 equal-loudness residual, -14 rows bit-identical).
# --pro01: also apply the PRO-01 comparisons against --base (only meaningful for the run right before PRO-01).
# Gates of items not implemented yet fail by design; --only limits the exit code to the listed items (all are printed).
import json, os, sys, statistics as st

# Accepted hit-count baseline, 2026-12-04 (coordinator on the owner's delegation "sam odpowiedz na to co rekomendujesz"; logged in
# CLAUDE.md "Pro round P3"): PRO-02 (-11 glue 1.5 s + 300 Hz side-chain HPF, slower limiter recovery, capped masters not quieter)
# and PRO-06 (top cap <= 1.5 dB above 6 kHz also on harsh mixes, 9 kHz check) are shipped – pumping and harsh top cuts are audible,
# the cost is 0.06-0.25 LU on a few capped masters. key: (hits of the P2 base engine 6f6ce5454022, accepted hits of the combined engine).
# A REG hit gate uses the accepted number ONLY against that base; any later base is compared as before (no lasting relaxation).
ACCEPTED_HITS = {'any14': (56, 55), 'gdef': (57, 56), 'g11': (47, 46), 'g9': (43, 41)}

def load_jsonl(p):
    out = []
    if not os.path.exists(p): return out
    for l in open(p):
        l = l.strip()
        if not l: continue
        try: out.append(json.loads(l))
        except ValueError: pass
    return out

def load(d):
    E = {(r['id'], r['key']): r for r in load_jsonl(os.path.join(d, 'eng.jsonl')) if 'err' not in r}
    A = {}
    IN = {}
    for r in load_jsonl(os.path.join(d, 'ana.jsonl')):
        i, k = r['tag'].split('_', 1); A[(int(i), k)] = r
        if 'in' in r: IN[int(i)] = r['in']
    P = {}
    for r in load_jsonl(os.path.join(d, 'pump.jsonl')): P[(r['id'], r['key'])] = r
    probe = json.load(open(os.path.join(d, 'probe.json'))) if os.path.exists(os.path.join(d, 'probe.json')) else None
    hp = load_jsonl(os.path.join(d, 'hp.jsonl'))
    loud = [r for r in load_jsonl(os.path.join(d, 'loud.jsonl')) if 'err' not in r]   # review 5 R5-10 (loud_inputs.mjs), since 2026-12-05
    return E, A, IN, P, probe, hp, loud

med = lambda v: round(st.median(v), 2) if v else None
def q(v, p): v = sorted(v); return round(v[min(len(v) - 1, int(len(v) * p))], 2) if v else None
KEYS = ('any14', 'gdef', 'g11', 'g9')

def summarize(d):
    E, A, IN, P, probe, hp, loud = load(d)
    S = {'n_eng': len(E), 'n_ana': len(A), 'keys': {}}
    for key in KEYS:
        rows = [(E[k], A.get(k), IN.get(k[0])) for k in E if k[1] == key]
        if not rows: continue
        ra = [(e, a, i) for e, a, i in rows if a and i]
        o = {'n': len(rows), 'n_meas': len(ra)}
        o['hits'] = sum(abs(a['out']['I'] - e['tgt']) <= 0.5 for e, a, i in ra) if ra else sum(abs(e['miss']) <= 0.5 for e, a, i in rows)
        o['hits_engine'] = sum(abs(e['miss']) <= 0.5 for e, a, i in rows)
        o['hits_beat'] = sum(abs(e['miss']) <= 0.5 for e, a, i in rows if e['beat'])
        o['n_beat'] = sum(1 for e, a, i in rows if e['beat'])
        o['med_miss'] = med([e['miss'] for e, a, i in rows])
        o['capped'] = sum(e['capped'] for e, a, i in rows)
        o['overs_engine'] = sum(e['tp'] > e['tpTgt'] + 0.005 for e, a, i in rows)
        o['glue_over_range'] = sum(e['glue'] > e['glueNom'] + 3 + 0.05 for e, a, i in rows)
        o['glue_max'] = max(e['glue'] for e, a, i in rows)
        o['sum_med'] = med([e['sum'] for e, a, i in rows]); o['sum_max'] = max(e['sum'] for e, a, i in rows)
        o['limfrac_med'] = med([e['limFrac'] for e, a, i in rows])
        o['eq9k_lt15'] = sum(e['eq9k'] < -1.5 for e, a, i in rows)
        o['eq8to10_lt15'] = sum(e.get('eq8to10mean', e['eq9k']) < -1.5 for e, a, i in rows)
        # 6-16 kHz against 0.5-2 kHz, output change minus input change: from the independent Welch bands of pro_measure.py
        # (Fable's view) when measured; the engine's own 1/3-octave value otherwise (it misreads sources with no content up there)
        hv = [(a['out']['bands'][5] - a['out']['bands'][3]) - (i['bands'][5] - i['bands'][3]) if a and i else e['hiVsMid'] for e, a, i in rows]
        o['hi_vs_mid_ge_m15'] = sum(v >= -1.5 for v in hv)
        o['hi_vs_mid_lt_m3'] = sum(v < -3 for v in hv)
        o['hi_vs_mid_worst'] = round(min(hv), 2)
        o['c80_beat_abs3'] = sum(e['c80'] is not None and abs(e['c80']) > 3 for e, a, i in rows if e['beat'])
        o['proxy10_med'] = med([e['nlLoud10'] for e, a, i in rows if e['nlLoud10'] is not None]); o['proxy10_worst'] = max(e['nlLoud10'] for e, a, i in rows if e['nlLoud10'] is not None)
        dyn = [e for e, a, i in rows if e['inPLR'] >= 20 or e['inLRA'] >= 12]
        o['dyn_n'] = len(dyn); o['dyn_fast'] = sum(e['fast'] > 0 for e in dyn); o['dyn_sum_gt12'] = sum(e['sum'] > 12 for e in dyn)
        o['hp_on'] = sum(e['hp'] is not None for e, a, i in rows)
        o['ms_per_min_med'] = med([e['ms'] / (e['sec'] / 60) for e, a, i in rows])
        if ra:
            o['pyln_vs_engine_max'] = round(max(abs(a['out']['I'] - e['outL']) for e, a, i in ra), 3)
            o['pyln_vs_ffmpeg_max'] = round(max(abs(a['out']['I'] - a['out']['ff_I']) for e, a, i in ra), 2)
            tpo = [a['out']['TP16'] - e['tpTgt'] for e, a, i in ra]
            o['tp16_minus_ceiling_max'] = round(max(tpo), 2); o['tp16_minus_ceiling_med'] = med(tpo); o['overs16'] = sum(t > 0.005 for t in tpo)
            o['tp16_max'] = max(a['out']['TP16'] for e, a, i in ra)
            o['plr_in_med'] = med([i['PLR'] for e, a, i in ra]); o['plr_out_med'] = med([a['out']['PLR'] for e, a, i in ra])
            o['lra_out_med'] = med([a['out']['ff_LRA'] for e, a, i in ra])
            o['t95_change_med'] = med([a['out']['t95'] - i['t95'] for e, a, i in ra]); o['t95_change_worst'] = round(min(a['out']['t95'] - i['t95'] for e, a, i in ra), 2)
            o['nlLoud_med'] = med([a['out']['nlLoud'] for e, a, i in ra]); o['nlLoud_worst'] = max(a['out']['nlLoud'] for e, a, i in ra)
            # side/mid change only where the input has a real side signal: on (near) dual-mono files (side < -40 dB re mid) a
            # numerically tiny side change reads as many dB and is inaudible (2026-12-03: 3 such files dominated the count)
            sm = [a['out']['sm'] - i['sm'] for e, a, i in ra if not e['mono'] and i['sm'] > -40]
            o['sm_change_gt15'] = sum(abs(x) > 1.5 for x in sm); o['sm_n'] = len(sm); o['sm_change_max'] = round(max(sm), 1) if sm else None
            o['mono_loss_out_med'] = med([a['out']['monoLoss'] for e, a, i in ra])
            o['mono_worse03'] = sum(a['out']['monoLoss'] < i['monoLoss'] - 0.3 for e, a, i in ra if not e['mono'])
            for c in ('aac256', 'mp3_320', 'ogg_q9', 'opus128'):
                v = [a['codec'][c] for e, a, i in ra if a['codec'].get(c) is not None]
                if not v: continue
                o['codec_' + c] = {'med': med(v), 'max': max(v), 'gt_m1': sum(x > -1 for x in v), 'gt_0': sum(x > 0 for x in v), 'n': len(v),
                                   'growth_med': med([a['codec'][c] - a['out']['TP8'] for e, a, i in ra if a['codec'].get(c) is not None])}
            au = [(e, a['auto']) for e, a, i in ra if a.get('auto')]
            if au:
                o['auto'] = {'n': len(au), 'lowered': sum(x['lowerDb'] > 0 for e, x in au), 'lower_max': max(x['lowerDb'] for e, x in au),
                             'aac_max': max(x['aac256'] for e, x in au if x['aac256'] is not None), 'mp3_max': max(x['mp3_320'] for e, x in au if x['mp3_320'] is not None),
                             'aac_gt_m05': sum(x['aac256'] is not None and x['aac256'] > -0.5 for e, x in au), 'mp3_gt_m05': sum(x['mp3_320'] is not None and x['mp3_320'] > -0.5 for e, x in au),
                             'hits_after': sum(abs(x['I'] - e['tgt']) <= 0.5 for e, x in au), 'tp16_max': max(x['TP16'] for e, x in au)}
        pr = [P[k] for k in P if k[1] == key]
        if pr: o['pump_real'] = {'n': len(pr), 'med': med([r['pp'] for r in pr]), 'max': max(r['pp'] for r in pr), 'gt3': sum(r['pp'] > 3 for r in pr), 'gt6': sum(r['pp'] > 6 for r in pr)}
        S['keys'][key] = o
    # second pass (PRO-04)
    for key in ('sp14', 'spdef'):
        rows = [E[k] for k in E if k[1] == key]
        if rows:
            S['keys'][key] = {'n': len(rows), 'dL_maxabs': max(abs(r['dL']) for r in rows), 'stages_on': sum((r['glue'] > 0) or (r['fast'] > 0) or (r['clip'] > 0) or (r['lev'] > 0) for r in rows),
                              'lim_max': max(r['lim'] for r in rows), 'eq_max': max(r['eqMax2'] for r in rows), 'null_worst': max(r['null2'] for r in rows), 'null_med': med([r['null2'] for r in rows]),
                              'atTarget': sum(r['atTarget'] for r in rows), 'fails': sorted({r['id'] for r in rows if abs(r['dL']) > 0.1 or r['glue'] > 0 or r['fast'] > 0 or r['clip'] > 0 or r['lim'] > 0.5 or r['eqMax2'] > 0.5 or r['null2'] > -35})}
    # transparent (PRO-07)
    for key in ('tr14', 'tr11'):
        rows = [E[k] for k in E if k[1] == key]
        if rows:
            lowplr = [r for r in rows if r['inPLR'] <= 13]
            S['keys'][key] = {'n': len(rows), 'hits': sum(abs(r['miss']) <= 0.5 for r in rows), 'maxband_max': max(r['maxBand'] for r in rows), 'maxband_gt03': sum(r['maxBand'] > 0.3 for r in rows),
                              'null_lowplr_n': len(lowplr), 'null_lowplr_worst': max([r['null'] for r in lowplr], default=None),
                              'other_stages': sum((r['glue'] > 0) or (r['fast'] > 0) or (r['lev'] > 0) or (r['low'] > 0) for r in rows), 'overs_engine': sum(r['tp'] > r['tpTgt'] + 0.005 for r in rows)}
    S['probe'] = probe
    if hp:
        S['hp'] = {'n': len(hp), 'tp_rise_max': max(r['tpRiseEq'] for r in hp), 'tp_rise_med': med([r['tpRiseEq'] for r in hp]),
                   'null_empty_eq_worst': max([r['nullEmptyEq'] for r in hp if 'nullEmptyEq' in r], default=None), 'null_n': sum('nullEmptyEq' in r for r in hp)}
    if loud:   # R5-10: released loud files at Any genre -11 (loud_inputs.mjs)
        t26 = [r for r in loud if r.get('table26')]
        S['loud'] = {'n': len(loud), 'mastered': sum(r['mastered'] or r['atTarget'] or r['limitedBelow'] for r in loud), 'overs': sum(r['outTP'] > -1.0 + 0.005 for r in loud),
                     'glue_max': max(r['glue'] for r in loud), 'rows': {r['id']: [r['mastered'], r['glue'], r['lim'], r['clip'], r['outL'], r['nul']] for r in loud},
                     't26_glue0': sum(r['glue'] == 0 for r in t26), 't26_lim15_null20': sum(r['lim'] <= 1.5 and r['nul'] <= -20 for r in t26), 't26_n': len(t26)}
    return S, E, A

def gates(S, E, A, base=None, pro01=False):
    K = S['keys']; G = []
    def g(item, name, ok, val): G.append({'item': item, 'gate': name, 'ok': bool(ok), 'value': val})
    # global, every run
    for k in KEYS:
        if k in K:
            g('ALL', f'{k}: 0 true-peak overs (engine meter)', K[k]['overs_engine'] == 0, K[k]['overs_engine'])
            if 'overs16' in K[k]: g('ALL', f'{k}: 0 true-peak overs (16x, independent)', K[k]['overs16'] == 0, K[k]['overs16'])
            if 'pyln_vs_engine_max' in K[k]: g('ALL', f'{k}: engine LUFS = pyloudnorm within 0.05 LU', K[k]['pyln_vs_engine_max'] <= 0.05, K[k]['pyln_vs_engine_max'])
    # review 5 R5-10 (2026-12-05): loud released files (8 LOUD_IDS + Fable's table 2.6) at Any genre -11
    if S.get('loud'):
        L = S['loud']
        g('R5-10', 'loud inputs: 0 true-peak overs (engine meter, -1 dBTP)', L['overs'] == 0, L['overs'])
        g('R5-10', f"table 2.6 files: no glue compression ({L['t26_n']})", L['t26_glue0'] == L['t26_n'], L['t26_glue0'])
        g('R5-10', f"table 2.6 files: limiter <= 1.5 dB and residual <= -20 dB ({L['t26_n']})", L['t26_lim15_null20'] == L['t26_n'], L['t26_lim15_null20'])
    # PRO-01
    for k, need in (('g11', 39), ('g9', 28)):
        if k not in K: continue
        o = K[k]
        if 'tp16_max' in o: g('PRO-01', f'{k}: master TP16 <= -1.0 dBTP on 100 %', o['tp16_max'] <= -1.0, o['tp16_max'])
        if 'auto' in o:
            g('PRO-01', f'{k}: after AAC 256 (auto control) <= -0.5 dBTP on 100 %', o['auto']['aac_gt_m05'] == 0, o['auto']['aac_max'])
            g('PRO-01', f'{k}: after MP3 320 (auto control) <= -0.5 dBTP on 100 %', o['auto']['mp3_gt_m05'] == 0, o['auto']['mp3_max'])
        g('PRO-01', f'{k}: hits +-0.5 LU >= {need}/64', o['hits'] >= need, o['hits'])
    # PRO-02
    p = S.get('probe')
    if p:
        k14 = 'edm14q' if 'edm14q' in p else 'edm14'   # the probe as is sits at the -14 target (PRO-04 path): gate on the quieter copy
        g('PRO-02', f'synthetic pad modulation -14 EDM ({k14}) <= 2.0 dB', p[k14] <= 2.0, p[k14])
        g('PRO-02', 'synthetic pad modulation -11 EDM <= 4.0 dB', p['edm11'] <= 4.0, p['edm11'])
        g('PRO-02', 'synthetic pad modulation -9 Loud <= 7.0 dB', p['loud9'] <= 7.0, p['loud9'])
    if 'g11' in K and 'pump_real' in K['g11']:
        g('PRO-02', 'real pumping -11 median <= 3.0 dB', K['g11']['pump_real']['med'] <= 3.0, K['g11']['pump_real']['med'])
        g('PRO-02', 'real pumping -11 max <= 9 dB', K['g11']['pump_real']['max'] <= 9.0, K['g11']['pump_real']['max'])
    # PRO-03
    for k in KEYS:
        if k in K: g('PRO-03', f'{k}: glue max <= nominal + 3 dB', K[k]['glue_over_range'] == 0, K[k]['glue_over_range'])
    if 'any14' in K:
        o = K['any14']
        g('PRO-03', 'any14 PLR>=20 or LRA>=12: fast compressor 0', o['dyn_fast'] == 0, f"{o['dyn_fast']}/{o['dyn_n']}")
        g('PRO-03', 'any14 PLR>=20 or LRA>=12: stage sum <= 12 dB', o['dyn_sum_gt12'] == 0, f"{o['dyn_sum_gt12']}/{o['dyn_n']}")
        # 2026-12-04 accepted baseline (owner-delegated decision, CLAUDE.md "Pro round P3"): PRO-02 + PRO-06 shipped at the cost
        # of capped masters 0.06-0.25 LU quieter -> any14 hit floor 57 -> ACCEPTED_HITS['any14'][1]; not a silent threshold change
        g('PRO-03', f"any14 hits >= {ACCEPTED_HITS['any14'][1]}/64", o['hits'] >= ACCEPTED_HITS['any14'][1], o['hits'])
    # PRO-04
    for k in ('sp14', 'spdef'):
        if k in K:
            o = K[k]
            g('PRO-04', f'{k}: |dLUFS| <= 0.1', o['dL_maxabs'] <= 0.1, o['dL_maxabs'])
            g('PRO-04', f'{k}: glue/fast/clip/leveller = 0', o['stages_on'] == 0, o['stages_on'])
            g('PRO-04', f'{k}: limiter <= 0.5 dB', o['lim_max'] <= 0.5, o['lim_max'])
            g('PRO-04', f'{k}: every EQ move <= 0.5 dB', o['eq_max'] <= 0.5, o['eq_max'])
            g('PRO-04', f'{k}: null 2nd vs 1st <= -35 dB', o['null_worst'] <= -35, o['null_worst'])
    # PRO-05
    if 'hp' in S:
        g('PRO-05', '8 loud tracks: true-peak rise of the EQ stage <= 0.2 dB', S['hp']['tp_rise_max'] <= 0.2, S['hp']['tp_rise_max'])
        if S['hp']['null_empty_eq_worst'] is not None: g('PRO-05', 'already-mastered path, empty EQ: null <= -60 dB', S['hp']['null_empty_eq_worst'] <= -60, S['hp']['null_empty_eq_worst'])
    # PRO-06
    for k in KEYS:
        if k in K:
            n = K[k]['n']
            g('PRO-06', f'{k}: EQ 8-10 kHz < -1.5 dB on <= 3/64', K[k]['eq8to10_lt15'] <= 3, K[k]['eq8to10_lt15'])
            g('PRO-06', f'{k}: 6-16 kHz vs 0.5-2 kHz >= -1.5 dB on >= 95 %', K[k]['hi_vs_mid_ge_m15'] >= 0.95 * n, f"{K[k]['hi_vs_mid_ge_m15']}/{n}")
    # PRO-15 (stereo image kept; tracks without mono low end)
    for k in ('any14', 'gdef', 'g11', 'g9'):
        if k in K and K[k].get('sm_n'):
            o = K[k]
            g('PRO-15', f'{k}: |side/mid change| <= 1.5 dB on >= 95 %', o['sm_change_gt15'] <= 0.05 * o['sm_n'], f"{o['sm_change_gt15']}/{o['sm_n']} over (max {o['sm_change_max']})")
            g('PRO-15', f'{k}: mono-sum loss not worse than input + 0.3 dB', o['mono_worse03'] == 0, o['mono_worse03'])
    # PRO-07
    if 'tr14' in K:
        o = K['tr14']
        g('PRO-07', 'tr14: PLR<=13 null vs input x gain <= -90 dB', o['null_lowplr_worst'] is not None and o['null_lowplr_worst'] <= -90, o['null_lowplr_worst'])
        g('PRO-07', 'tr14: every 1/3-octave band change <= 0.3 dB on all 64', o['maxband_gt03'] == 0, f"{o['maxband_gt03']} (max {o['maxband_max']})")
    else: g('PRO-07', 'tr14 rows present (style "transparent")', False, 'missing')
    if 'tr11' in K: g('PRO-07', 'tr11: no stage but clipper + limiter', K['tr11']['other_stages'] == 0, K['tr11']['other_stages'])
    # against an earlier run
    if base:
        Sb, Eb, Ab = base
        Kb = Sb['keys']
        for k in KEYS:
            if k in K and k in Kb:
                fl = Kb[k]['hits']
                if k in ACCEPTED_HITS and fl == ACCEPTED_HITS[k][0]: fl = ACCEPTED_HITS[k][1]   # accepted drop vs the P2 base only
                g('REG', f'{k}: hits not lower than base ({Kb[k]["hits"]}{"; accepted " + str(fl) + " (2026-12-04)" if fl != Kb[k]["hits"] else ""})', K[k]['hits'] >= fl, K[k]['hits'])
                g('REG', f'{k}: beat |80 Hz| > 3 dB count not higher than base ({Kb[k]["c80_beat_abs3"]})', K[k]['c80_beat_abs3'] <= Kb[k]['c80_beat_abs3'], K[k]['c80_beat_abs3'])
                g('REG', f'{k}: 10 ms proxy median not worse than base + 0.5 ({Kb[k]["proxy10_med"]})', K[k]['proxy10_med'] <= Kb[k]['proxy10_med'] + 0.5, K[k]['proxy10_med'])
        # PRO-03 per track: proxy (pro_measure nlLoud) at any -14 not worse by more than 0.5 dB on any track
        worse = []
        for (i, k), a in A.items():
            if k == 'any14' and (i, k) in Ab:
                dd = a['out']['nlLoud'] - Ab[(i, k)]['out']['nlLoud']
                if dd > 0.5: worse.append((i, round(dd, 2)))
        if any(k == 'any14' for (_, k) in A): g('PRO-03', 'any14 nlLoud per track not worse than base by > 0.5 dB', not worse, worse[:8] or 0)
        if pro01:
            d = []
            for (i, k), a in A.items():
                if k == 'g11' and (i, k) in Ab and abs(a['out']['I'] - Ab[(i, k)]['out']['I']) <= 0.2: d.append(a['out']['nlLoud'] - Ab[(i, k)]['out']['nlLoud'])
            g('PRO-01', f'g11 equal loudness (+-0.2 LU, {len(d)} pairs): median residual change <= -1.0 dB', d and st.median(d) <= -1.0, med(d))
            diff = [i for (i, k), e in E.items() if k == 'any14' and (i, k) in Eb and e['hash'] != Eb[(i, k)]['hash']]
            g('PRO-01', '-14 rows bit-identical to base', not diff, diff[:8] or 0)
    return G

def table(S):
    K = S['keys']; L = []
    def row(label, f, keys=KEYS):
        vals = []
        for k in keys:
            try: vals.append(str(f(K[k])) if k in K else '-')
            except (KeyError, TypeError): vals.append('-')
        L.append(f'| {label} | ' + ' | '.join(vals) + ' |')
    L.append('| | Any genre -14 | Genre default | Genre -11 | Loud -9 |'); L.append('|---|---|---|---|---|')
    row('On target +-0.5 LU (pyloudnorm)', lambda o: f"{o['hits']}/{o['n']}")
    row('...beat songs (engine)', lambda o: f"{o['hits_beat']}/{o['n_beat']}")
    row('Median miss, LU', lambda o: o['med_miss'])
    row('Engine vs pyloudnorm max, LU', lambda o: o['pyln_vs_engine_max'])
    row('pyloudnorm vs ffmpeg max, LU', lambda o: o['pyln_vs_ffmpeg_max'])
    row('TP16 - ceiling max / median, dB', lambda o: f"{o['tp16_minus_ceiling_max']} / {o['tp16_minus_ceiling_med']}")
    row('Overs of the ceiling (16x / engine)', lambda o: f"{o['overs16']} / {o['overs_engine']}")
    row('PLR in -> out (median)', lambda o: f"{o['plr_in_med']} -> {o['plr_out_med']}")
    row('LRA out (median)', lambda o: o['lra_out_med'])
    row('t95 change median / worst, dB', lambda o: f"{o['t95_change_med']} / {o['t95_change_worst']}")
    row('Residual (pro_measure) loud median / worst, dB', lambda o: f"{o['nlLoud_med']} / {o['nlLoud_worst']}")
    row('10 ms proxy loud median / worst, dB', lambda o: f"{o['proxy10_med']} / {o['proxy10_worst']}")
    row('Stage sum (glue+fast+clip+lim) median / max', lambda o: f"{o['sum_med']} / {o['sum_max']}")
    row('Glue max / over nominal+3 dB', lambda o: f"{o['glue_max']} / {o['glue_over_range']}")
    row('PLR>=20 or LRA>=12: fast on / sum>12', lambda o: f"{o['dyn_fast']} / {o['dyn_sum_gt12']} of {o['dyn_n']}")
    row('Limiter active (median share)', lambda o: o['limfrac_med'])
    row('Stopped at the cap', lambda o: o['capped'])
    row('EQ 9 kHz < -1.5 / mean 8-10 kHz < -1.5', lambda o: f"{o['eq9k_lt15']} / {o['eq8to10_lt15']}")
    row('6-16 kHz vs 0.5-2 kHz >= -1.5 / < -3 dB', lambda o: f"{o['hi_vs_mid_ge_m15']} / {o['hi_vs_mid_lt_m3']}")
    row('Beat songs |80 Hz| > 3 dB', lambda o: o['c80_beat_abs3'])
    row('Side/mid change > 1.5 dB (no mono bass)', lambda o: f"{o['sm_change_gt15']}/{o['sm_n']} (max {o['sm_change_max']})")
    row('Clean-up high-pass on', lambda o: o['hp_on'])
    for c in ('aac256', 'mp3_320', 'ogg_q9', 'opus128'):
        row(f'After {c}: median / max dBTP; > -1 / > 0', lambda o, c=c: f"{o['codec_' + c]['med']} / {o['codec_' + c]['max']}; {o['codec_' + c]['gt_m1']} / {o['codec_' + c]['gt_0']}")
    row('Auto control: lowered / AAC max / MP3 max / hits after', lambda o: f"{o['auto']['lowered']} / {o['auto']['aac_max']} / {o['auto']['mp3_max']} / {o['auto']['hits_after']}")
    row('Real pumping 2.5-7 kHz median / max; >3 / >6', lambda o: f"{o['pump_real']['med']} / {o['pump_real']['max']}; {o['pump_real']['gt3']} / {o['pump_real']['gt6']}")
    row('Render time, ms per song-minute (median)', lambda o: o['ms_per_min_med'])
    return '\n'.join(L)

if __name__ == '__main__':
    a = sys.argv[1:]; d = a[0]
    base = None
    if '--base' in a: bd = a[a.index('--base') + 1]; Sb, Eb, Ab = summarize(bd); base = (Sb, Eb, Ab)
    only = set(a[a.index('--only') + 1].split(',')) if '--only' in a else None
    S, E, A = summarize(d)
    G = gates(S, E, A, base, '--pro01' in a)
    S['gates'] = G
    pro = '--set' in a and a[a.index('--set') + 1] == 'pro'
    if pro:   # review 9 R9-05: hits per native sample rate of the pro set
        PS = {t['id']: t for t in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'real_set_pro.json')))}
        S['set'] = 'pro'; S['by_sr'] = {}
        for k in KEYS:
            for sr in sorted({t['sr'] for t in PS.values()}):
                rr = [e for (i, kk), e in E.items() if kk == k and i in PS and PS[i]['sr'] == sr]
                if rr: S['by_sr'][f'{k}@{sr}'] = {'n': len(rr), 'hits_engine': sum(abs(e['miss']) <= 0.5 for e in rr), 'capped': sum(e['capped'] for e in rr), 'tp_max': max(e['tp'] - e['tpTgt'] for e in rr)}
        print('PRO ACCEPTANCE SET (review 9 R9-05) - %d songs; gates below are REPORTED, not tuning targets ("/64" in their labels = the set size)\n' % len(PS))
    json.dump(S, open(os.path.join(d, 'summary.json'), 'w'), indent=1)
    print(table(S))
    for k in ('sp14', 'spdef', 'tr14', 'tr11'):
        if k in S['keys']: print(k, json.dumps(S['keys'][k]))
    if S.get('probe'): print('synthetic pump (pad p-p dB):', {k: S['probe'][k] for k in ('in', 'inLufs', 'edm14', 'edm14q', 'any14', 'any14q', 'edm11', 'loud9') if k in S['probe']})
    if S.get('hp'): print('hp/EQ stage on 8 loud tracks:', json.dumps(S['hp']))
    if S.get('loud'): print('loud inputs at Any genre -11 (id: mastered, glue, limiter, clipper, out LUFS, residual dB):', json.dumps(S['loud']['rows']))
    if pro: json.dump(S, open(os.path.join(d, 'summary.json'), 'w'), indent=1)
    if S.get('by_sr'): print('hits by sample rate (engine meter; TP max = master TP minus ceiling, engine):', json.dumps(S['by_sr']))
    print('\nGATES')
    bad = 0
    for x in G:
        counted = only is None or x['item'] in only or x['item'] in ('ALL', 'REG')
        if not x['ok'] and counted: bad += 1
        print(f"  [{'PASS' if x['ok'] else 'FAIL'}] {x['item']:6s} {x['gate']}: {x['value']}")
    print(f"\n{bad} counted gate(s) failed" + (' (pro set: reported only, exit 0)' if pro else ''))
    sys.exit(0 if pro else (1 if bad else 0))
