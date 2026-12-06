#!/usr/bin/env python3
"""Fail when a constant or function named in the engine docs does not exist in the dsp sources.

  python3 check_docs.py [docs dir] [dsp dir]
Defaults: in the site repo tools/engine/docs + src/static/js/dsp; in the public engine repo (copied to tools/) docs + dsp.
Checked: every `UPPER_CASE` name in backticks must be defined in dsp/*.js (const/let/var, a name in a const list, or a
function); every `name()` in backticks must be a function defined in dsp/*.js. Standard library only."""
import glob
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def defaults():
    site = os.path.normpath(os.path.join(HERE, '..', '..'))
    if os.path.isdir(os.path.join(site, 'src', 'static', 'js', 'dsp')):
        return os.path.join(HERE, 'docs'), os.path.join(site, 'src', 'static', 'js', 'dsp')
    root = os.path.normpath(os.path.join(HERE, '..'))     # public repo: tools/check_docs.py, docs/, dsp/
    return os.path.join(root, 'docs'), os.path.join(root, 'dsp')


def defined_names(dsp):
    src = '\n'.join(open(p, encoding='utf-8').read() for p in sorted(glob.glob(os.path.join(dsp, '*.js'))))
    funcs = set(re.findall(r'\bfunction\s+([A-Za-z_$][\w$]*)\s*\(', src))
    funcs |= set(re.findall(r'\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)', src))
    names = set()
    for m in re.finditer(r'\b(?:const|let|var)\s+([^;]*?)(?:;|\n)', src):          # const A = 1, B = 2 / const { x } = …
        for part in re.findall(r'(?:^|,)\s*([A-Za-z_$][\w$]*)\s*=', m.group(1)):
            names.add(part)
    names |= funcs
    return names, funcs


def check(docs, dsp):
    names, funcs = defined_names(dsp)
    bad, seen = [], 0
    for p in sorted(glob.glob(os.path.join(docs, '*.md'))):
        text = open(p, encoding='utf-8').read()
        for tok in re.findall(r'`([^`\n]+)`', text):
            if re.search(r'\.(md|js|mjs|py|sh|json|txt)$', tok):     # file names (CHANGELOG.md, …)
                continue
            m = re.fullmatch(r'([A-Z][A-Z0-9_]{2,})(?:\[[^\]]*\])?(?:\.[\w.]+)?', tok)
            if m:
                seen += 1
                if m.group(1) not in names:
                    bad.append(f'{os.path.basename(p)}: constant {m.group(1)} not found in {dsp}')
                continue
            m = re.fullmatch(r'([a-z][A-Za-z0-9_]*)\(\)', tok)
            if m:
                seen += 1
                if m.group(1) not in funcs:
                    bad.append(f'{os.path.basename(p)}: function {m.group(1)}() not found in {dsp}')
    return bad, seen


if __name__ == '__main__':
    d0, s0 = defaults()
    docs = sys.argv[1] if len(sys.argv) > 1 else d0
    dsp = sys.argv[2] if len(sys.argv) > 2 else s0
    bad, seen = check(docs, dsp)
    print('\n'.join(bad) if bad else f'docs OK: {seen} names checked against {os.path.basename(os.path.normpath(dsp))}/')
    sys.exit(1 if bad else 0)
