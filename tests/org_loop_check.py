#!/usr/bin/env python3
"""조직 온톨로지 + 자가발전 루프 검사. 실행: python3 tests/org_loop_check.py"""
import os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ops", "tools"))
import org_loop as L  # noqa: E402

o = L.load()
errs = L.check(o)
assert not errs, errs

# 안전한 식만: 함수 호출·속성 접근은 거부
for bad in ("__import__('os')", "a.b > 1", "f(x) > 1"):
    try:
        L.parse_when(bad)
        raise AssertionError("거부해야 함: " + bad)
    except (ValueError, SyntaxError):
        pass

# 평가: and/or·연쇄 비교
assert L.evaluate(L.parse_when("a >= 3 and b >= 1"), {"a": 3, "b": 1})
assert not L.evaluate(L.parse_when("a >= 3 and b >= 1"), {"a": 3, "b": 0})
assert L.evaluate(L.parse_when("0 < a < 2"), {"a": 1})

# 제안: 걸린 규칙만, R2 는 대표 승인, 데이터 없는 규칙은 따로
snap = {k: 0 for k in o["loop"]["snapshot_keys"]}
snap.update(failure_rate_24h=0.5, paying_customers=3, reorders_30d=1, live_seats=5)
snap["revise_rate_30d"] = None
props, missing = L.propose(o, snap)
ids = {p["rule"] for p in props}
assert ids == {"R-FAIL", "R-GATE15", "R-GATE50"}, ids
assert all(p["approver"] == "대표" for p in props if p["risk"] == "R2")
assert missing == [{"rule": "R-REVISE", "missing": ["revise_rate_30d"]}], missing

# 깨진 온톨로지는 잡아낸다
import copy
b = copy.deepcopy(o)
b["action_types"]["approve"]["actor"] = ["TEC-001"]
b["loop"]["rules"][0]["when"] = "nope > 1"
b["loop"]["rules"][1]["owner"] = "XX-9"
e = L.check(b)
assert any("approve" in x for x in e) and any("nope" in x for x in e) and any("XX-9" in x for x in e), e

print("org loop ok: %d checks" % 9)
