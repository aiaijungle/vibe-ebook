#!/usr/bin/env python3
"""조직 자가발전 루프 실행기 (ops/ontology/org.ontology.yaml).

  --check               온톨로지 자체 검사 (자리·액션·규칙이 서로 맞는지). 실패 시 종료 코드 1
  --snapshot FILE.json  지표 스냅샷으로 규칙을 돌려 제안(Proposal) 목록을 출력. 실행은 하지 않는다.

스냅샷은 비공개 위치(스크래치패드 등)에만 둔다. 공개 저장소에 숫자를 쓰지 않는다.
"""
import argparse, ast, json, os, re, sys

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ONTO = os.path.join(ROOT, "ops", "ontology", "org.ontology.yaml")
RISKS = ["R0", "R1", "R2", "R3", "R4"]
ALLOWED = (ast.Expression, ast.BoolOp, ast.And, ast.Or, ast.Compare, ast.Name, ast.Load,
           ast.Constant, ast.Gt, ast.GtE, ast.Lt, ast.LtE, ast.Eq, ast.NotEq)


def load(path=ONTO):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def parse_when(expr):
    """규칙 조건을 안전하게 파싱: 비교·and/or·이름·숫자만 허용 (eval 아님)."""
    tree = ast.parse(expr, mode="eval")
    for n in ast.walk(tree):
        if not isinstance(n, ALLOWED):
            raise ValueError("허용되지 않은 식: %s (%s)" % (expr, type(n).__name__))
    return tree


def names_in(tree):
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}


def evaluate(node, env):
    if isinstance(node, ast.Expression):
        return evaluate(node.body, env)
    if isinstance(node, ast.BoolOp):
        vals = [evaluate(v, env) for v in node.values]
        return all(vals) if isinstance(node.op, ast.And) else any(vals)
    if isinstance(node, ast.Name):
        return env[node.id]
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Compare):
        left = evaluate(node.left, env)
        for op, comp in zip(node.ops, node.comparators):
            right = evaluate(comp, env)
            ok = {ast.Gt: left > right, ast.GtE: left >= right, ast.Lt: left < right,
                  ast.LtE: left <= right, ast.Eq: left == right, ast.NotEq: left != right}[type(op)]
            if not ok:
                return False
            left = right
        return True
    raise ValueError(type(node).__name__)


def check(o):
    errs = []
    seats = set(o["seats"])
    teams = {t for v in o["teams"].values() for t in v}
    for sid, s in o["seats"].items():
        if s["team"] not in teams:
            errs.append("seat %s: 모르는 팀 %s" % (sid, s["team"]))
    for name, a in o["action_types"].items():
        if not a.get("criteria"):
            errs.append("action %s: 제출 조건 없음" % name)
        if a.get("risk") not in RISKS:
            errs.append("action %s: risk 등급 오류" % name)
        for actor in a["actor"]:
            if actor not in seats and actor not in ("any_seat", "org_loop"):
                errs.append("action %s: 모르는 actor %s" % (name, actor))
        # R2 이상은 대표만 (AI 가 승인·지출·배포를 스스로 하지 않음)
        if a.get("risk") in ("R2", "R3", "R4") and a["actor"] != ["CEO"]:
            errs.append("action %s: R2 이상은 actor=[CEO] 만" % name)
    types = set(o["object_types"])
    for l in o["link_types"]:
        for side in ("from", "to"):
            if l[side] not in types:
                errs.append("link %s: 모르는 객체 %s" % (l["name"], l[side]))
    keys = set(o["loop"]["snapshot_keys"])
    ids = set()
    for r in o["loop"]["rules"]:
        if r["id"] in ids:
            errs.append("rule %s: 중복 id" % r["id"])
        ids.add(r["id"])
        try:
            unknown = names_in(parse_when(r["when"])) - keys
            if unknown:
                errs.append("rule %s: snapshot_keys 에 없는 지표 %s" % (r["id"], sorted(unknown)))
        except (SyntaxError, ValueError) as e:
            errs.append("rule %s: %s" % (r["id"], e))
        if r["owner"] not in seats:
            errs.append("rule %s: 모르는 owner %s" % (r["id"], r["owner"]))
        if r.get("risk") not in RISKS:
            errs.append("rule %s: risk 등급 오류" % r["id"])
    return errs


def propose(o, snap):
    """규칙에 걸린 제안 목록. 스냅샷에 없는 지표가 들어간 규칙은 '데이터 없음'으로 따로 돌려준다."""
    out, missing = [], []
    for r in o["loop"]["rules"]:
        tree = parse_when(r["when"])
        need = names_in(tree) - set(k for k, v in snap.items() if v is not None)
        if need:
            missing.append({"rule": r["id"], "missing": sorted(need)})
            continue
        if evaluate(tree, snap):
            approver = "대표" if r["risk"] in ("R2", "R3", "R4") else "자리 리드"
            out.append({"rule": r["id"], "owner": r["owner"], "risk": r["risk"], "approver": approver,
                        "action": r["action"], "evidence": r["when"]})
    return out, missing


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--snapshot")
    a = ap.parse_args()
    o = load()
    errs = check(o)
    if errs:
        print("\n".join(" - " + e for e in errs))
        sys.exit(1)
    if a.check or not a.snapshot:
        print("org ontology ok: %d seats, %d actions, %d rules" % (len(o["seats"]), len(o["action_types"]), len(o["loop"]["rules"])))
    if a.snapshot:
        with open(a.snapshot, encoding="utf-8") as f:
            snap = json.load(f)
        props, missing = propose(o, snap)
        print(json.dumps({"proposals": props, "no_data": missing}, ensure_ascii=False, indent=1))
