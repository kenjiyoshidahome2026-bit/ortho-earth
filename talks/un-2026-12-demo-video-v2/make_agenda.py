#!/usr/bin/env python3
# One-off: drop the four-views still, insert an agenda card (item k highlighted) before each demo, keep 3:00.
import json, sys
AG = 2.5; AG1 = 3.5
def remake(p, dur):
    d = json.load(open(p)); old = {s['id']: s for s in d['scenes']}
    order = [s['id'] for s in d['scenes'] if s['id'] not in ('views',)]
    new = []; t = 0; k = 0
    for sid in order:
        s = dict(old[sid])
        if sid.startswith('r'):
            k += 1; a = AG1 if k == 1 else AG
            new.append({'id': f'ag{k}', 't0': t, 't1': t + a, 'xcard': ['agenda-0', f'agenda-{k}']}); t += a
        L = dur.get(sid, s['t1'] - s['t0'])
        s['_old0'] = s['t0']; s['t0'] = t; s['t1'] = t + L; t += L; new.append(s)
    assert abs(t - 180) < 1e-6, t
    caps = []
    for a, b, txt in d['captions']:
        sc = next((s for s in new if '_old0' in s and s['_old0'] <= a < s['_old0'] + (old[s['id']]['t1'] - old[s['id']]['t0'])), None)
        if sc is None or sc['id'] == 'views': continue
        sh = sc['t0'] - sc['_old0']
        caps.append([round(a + sh, 2), round(min(b + sh, sc['t1'] - 0.3), 2), txt])
    for s in new: s.pop('_old0', None)
    d['scenes'] = new; d['captions'] = caps
    d['agenda'] = [s['tag'][1] for s in new if s.get('tag')]
    json.dump(d, open(p, 'w'), ensure_ascii=False, indent=1)
    print(p, [(s['id'], s['t0'], s['t1']) for s in new])
remake('timeline.json', {'r2': 29, 'r4': 34.5, 'end': 4})
remake('timeline-nointro.json', {'r2': 29.5, 'r4': 34.5, 'end': 7})
