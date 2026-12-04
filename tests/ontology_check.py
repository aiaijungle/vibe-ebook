#!/usr/bin/env python3
"""온톨로지(ops/ontology/rhema.ontology.yaml)가 실제 코드·스키마와 맞는지 검사한다.
실행: python3 tests/ontology_check.py   (실패하면 종료 코드 1)
"""
import glob
import os
import re
import sys

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def rd(p):
    with open(os.path.join(ROOT, p), encoding='utf-8') as f:
        return f.read()


O = yaml.safe_load(rd('ops/ontology/rhema.ontology.yaml'))
MIG = '\n'.join(rd(os.path.relpath(p, ROOT)) for p in sorted(glob.glob(os.path.join(ROOT, 'supabase/migrations/*studio*.sql'))))
HTML = rd('studio/index.html')
FN = rd('supabase/functions/studio/index.ts')
PAY = rd('supabase/functions/studio-pay/index.ts')
SQL = rd('ops/ontology/queries.sql')
fails = []


def check(ok, msg):
    if not ok:
        fails.append(msg)


# 1) 테이블: 온톨로지에 적힌 public.studio_* 가 마이그레이션에 있고, 마이그레이션의 테이블은 모두 온톨로지에 있다
onto_tables = set()
for c in O['classes'].values():
    for t in re.findall(r'public\.(studio_\w+)', str(c.get('table', ''))):
        onto_tables.add(t)
mig_tables = set(re.findall(r'create table if not exists public\.(studio_\w+)', MIG))
check(onto_tables <= mig_tables, 'ontology tables missing in migrations: %s' % sorted(onto_tables - mig_tables))
check(mig_tables <= onto_tables, 'tables not described in ontology: %s' % sorted(mig_tables - onto_tables))

# 2) 함수: 온톨로지 어디에서든 언급한 studio_* 함수는 마이그레이션에 정의돼 있다
text = open(os.path.join(ROOT, 'ops/ontology/rhema.ontology.yaml'), encoding='utf-8').read()
mig_fns = set(re.findall(r'create or replace function public\.(studio_\w+)', MIG))
for f in set(re.findall(r'\b(studio_[a-z_]+)\(', text)) - mig_tables:
    check(f in mig_fns, 'function in ontology not in migrations: ' + f)

# 3) 설정값: policies.settings 키가 모두 마이그레이션에 들어간다
for k in O['policies']['settings']:
    check(re.search(r"\('%s'," % k, MIG) is not None, 'setting not seeded in migrations: ' + k)

# 4) 장부 사유: 온톨로지의 reasons 가 코드·DB 어디선가 쓰인다
src = MIG + FN + PAY
for r in O['classes']['CreditLedger']['reasons']:
    check(("'%s'" % r) in src or ('"%s"' % r) in src, 'ledger reason never written: ' + r)

# 5) 모델: CATALOG id 와 온톨로지 instances 가 같다
cat = set(re.findall(r'^\s*\{ id: "([a-z0-9-]+)", kind:', FN, re.M))
onto_models = {m for v in O['classes']['Model']['instances'].values() for m in v}
check(cat == onto_models, 'model mismatch: code-only %s, ontology-only %s' % (sorted(cat - onto_models), sorted(onto_models - cat)))
for kind, ids in O['classes']['Model']['instances'].items():
    for i in ids:
        m = re.search(r'\{ id: "%s", kind: "(\w+)"' % re.escape(i), FN)
        check(m is not None and m.group(1) == kind, 'model %s kind should be %s' % (i, kind))

# 6) 패키지·플랜: id·크레딧·가격이 studio-pay 와 같다
for cls, const in (('Package', 'PACKAGES'), ('Plan', 'PLANS')):
    for pid, d in O['classes'][cls]['instances'].items():
        m = re.search(r'\{ id: "%s",[^\n]*credits: (\d+), price: \{([^}]*)\}' % re.escape(pid), PAY)
        check(m is not None, '%s %s missing in %s' % (cls, pid, const))
        if not m:
            continue
        check(int(m.group(1)) == d['credits'], '%s %s credits differ' % (cls, pid))
        prices = dict(re.findall(r'(\w+): "([\d.]+)"', m.group(2)))
        for cur in ('USD', 'KRW', 'JPY'):
            if cur in d or cur in prices:
                check(prices.get(cur) == d.get(cur), '%s %s %s price differs: code %s, ontology %s' % (cls, pid, cur, prices.get(cur), d.get(cur)))
    ids_code = set(re.findall(r'\{ id: "([a-z-]+)",[^\n]*credits:', PAY.split('const ' + const)[1].split('];')[0]))
    check(ids_code == set(O['classes'][cls]['instances']), '%s ids differ: %s' % (cls, sorted(ids_code ^ set(O['classes'][cls]['instances']))))

# 7) 언어: LANGS 와 같다
m = re.search(r'var LANGS=\{([^}]*)\}', HTML)
langs = re.findall(r'(\w+):', m.group(1)) if m else []
check(langs == O['markets']['languages'], 'languages differ: html %s, ontology %s' % (langs, O['markets']['languages']))
for l in langs:
    check(('hreflang="%s' % l) in HTML, 'hreflang missing for ' + l)

# 8) 이벤트: track('…') 이름과 같다
ev = set(re.findall(r"track\('([a-z_]+)'", HTML))
apps = re.findall(r"(\w+):\[", re.search(r'var APPS=\{(.*?)\};', HTML).group(1))
check(len(apps) > 0, 'APPS not found in index.html')
ev = {e for e in ev if not e.endswith('_')} | {'share_app_' + a for a in apps}
onto_ev = set(O['events']['analytics'])
check(ev == onto_ev, 'tracked events differ: code-only %s, ontology-only %s' % (sorted(ev - onto_ev), sorted(onto_ev - ev)))

# 9) 지표: 온톨로지 metrics 와 alerts 에서 쓰는 이름이 queries.sql 에 있다
names = set(re.findall(r'^-- name: (\w+)', SQL, re.M))
want = {O['metrics']['north_star']} | set(O['metrics']['daily'])
for a in O['metrics']['alerts']:
    want |= {w for w in re.findall(r'[a-z_]+', a['when']) if w in names or '_' in w and w.endswith(('_24h', '_30d', '_7d', '_unrefunded', '_mismatch', '_paid'))}
check(want <= names, 'metrics missing in queries.sql: %s' % sorted(want - names))
# queries.sql 는 읽기 전용
body = re.sub(r'--[^\n]*', '', SQL).lower()
for bad in ('insert ', 'update ', 'delete ', 'drop ', 'alter ', 'truncate ', 'grant ', 'create '):
    check(bad not in body, 'queries.sql must be read-only, found: ' + bad.strip())

# 10) 공개 저장소: 운영 문서에 이메일·비밀키 모양이 없다
for p in glob.glob(os.path.join(ROOT, 'ops/**/*'), recursive=True):
    if os.path.isdir(p) or '__pycache__' in p:
        continue
    s = open(p, encoding='utf-8').read()
    rel = os.path.relpath(p, ROOT)
    check(not re.search(r'[\w.+-]+@[\w-]+\.[\w.]+', s), rel + ': looks like an email address')
    check(not re.search(r'\b(sk_live|sk_test|rk_live|eyJhbGci|vs_[0-9a-f]{40}|whsec_)\w*', s), rel + ': looks like a secret')

# 11) 라우트: 문서가 말하는 공개 주소가 실제 라우트에 있다
for r in ('s', 'gift'):
    check(re.search(r"\b%s:'nav\." % r, HTML) is not None, 'route missing: ' + r)

if fails:
    print('ONTOLOGY CHECK FAILED (%d)' % len(fails))
    for f in fails:
        print(' -', f)
    sys.exit(1)
print('ontology ok: %d tables, %d functions referenced, %d models, %d events, %d metrics' % (
    len(mig_tables), len(set(re.findall(r'\b(studio_[a-z_]+)\(', text))), len(cat), len(ev), len(names)))
