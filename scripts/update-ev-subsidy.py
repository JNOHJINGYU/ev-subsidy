#!/usr/bin/env python3
"""전국 전기차 보조금 공용 데이터(data/ev-subsidy.json) 생성·검증 스크립트.

공식 출처: 무공해차 통합누리집(ev.or.kr). 공개 API·다운로드 파일이 없고 화면·AJAX 응답이
암호화(pnp4web)되어 있어 서버 자동 수집을 하지 않는다. 담당자가 공식 화면에서
scripts/ev-or-kr-capture.js 로 저장한 스냅샷(data/source/)을 변환·검증한다.

※ 자동 수집이 아니다. 이 스크립트는 "수동 수집한 공식 스냅샷 → JSON 가공·검증"만 한다.
  공식 공개 API/다운로드 파일은 확인하지 못했다(조사일 2026-12-06). 수집일(capturedAt)은 스냅샷 파일의
  값을 그대로 쓰며, 재가공해도 갱신하지 않는다. JSON 생성일(generatedAt)과 완전히 분리한다.

수동 갱신 절차
  1) 공식 화면을 브라우저에서 열고 scripts/ev-or-kr-capture.js 로 스냅샷 2개 저장(지자체별 보조금, 지급현황)
  2) 두 파일을 data/source/ 에 넣는다 (ev-or-kr-local-YYYYMMDD.json, ev-or-kr-payment-YYYYMMDD.json)
  3) python scripts/update-ev-subsidy.py review    신규 모델 매핑 확인 (미매핑이면 benz-model-codes.json 갱신)
  4) python scripts/update-ev-subsidy.py build     JSON 생성 + 이전 데이터와 변경 사항 비교(검증 실패 시 기존 파일 유지)

사용법
  python scripts/update-ev-subsidy.py build      스냅샷 → JSON (변경 시에만 저장, 변경 요약 출력)
  python scripts/update-ev-subsidy.py review     스냅샷의 모델과 benz-model-codes.json 매핑 점검 (미매핑 시 종료코드 1)
  python scripts/update-ev-subsidy.py validate   JSON 검증 (실패 시 종료코드 1)
  python scripts/update-ev-subsidy.py check      검증 + 수집일 경과 점검 (14일 초과 시 종료코드 1, 파일 수정 없음)
  python scripts/update-ev-subsidy.py auto       GitHub Actions 용: 새 스냅샷 가공 + 연도 점검 + 검증 (수집 아님)
  python scripts/update-ev-subsidy.py probe      공식 페이지 응답 여부만 1회 확인 (수동 실행용)
  python scripts/update-ev-subsidy.py stats      요약 출력

표준 라이브러리만 사용한다.
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "data", "source")
OUT = os.path.join(ROOT, "data", "ev-subsidy.json")
VERIFY = os.path.join(SRC_DIR, "verification.json")
KST = timezone(timedelta(hours=9))

SOURCES = {
    "localPrice": "https://www.ev.or.kr/nportal/buySupprt/initPsLocalCarPirceAction.do",
    "payment": "https://ev.or.kr/nportal/buySupprt/initSubsidyPaymentCheckAction.do",
    "guide": "https://ev.or.kr/nportal/buySupprt/initSubsiGuideAction.do",
    "calculator": "https://www.ev.or.kr/nportal/buySupprt/initSubsiCalcAction.do",
}
MAKER = "메르세데스벤츠코리아"
MAN_WON = 10_000  # 공식 화면 금액 단위: 만원
NON_MUNICIPAL = {"9998", "9999"}  # 한국자동차환경협회·한국환경공단(지자체 아님)
PRIORITY = ["서울특별시", "인천광역시", "의정부시", "고양시", "수원시", "부산광역시", "제주특별자치도"]
MIN_REGIONS = 150  # 부분 수집 방지
MAX_AMOUNT = 20_000_000  # 단위 오류 감지용 상한(원)
MAX_AGE_DAYS = 14  # 공식 원본 수집일 기준 유효 기간(관리 설정값). JSON policy.maxAgeDays 로 계산기에 전달
CODES_PATH = os.path.join(SRC_DIR, "benz-model-codes.json")
CONV_PATH = os.path.join(SRC_DIR, "conversion-conditions.json")  # 연도별 전환지원금 지급 조건
APPROVAL_PATH = os.path.join(SRC_DIR, "transition-approvals.json")  # 연도 변경·공식 제외 승인 기록

# 라인업 키·표시명. 모델 소속은 benz-model-codes.json 의 lineups(사람이 검토한 명시 매핑)만 사용한다.
# 아래 패턴은 `review` 에서 신규 모델의 "후보 안내"에만 쓰이며 자동 매칭에는 쓰지 않는다.
LINEUP = {
    "cla-electric": ("CLA 일렉트릭", r"^CLA\b"),
    "glc-electric": ("GLC 일렉트릭", r"^GLC\b"),
    "glb-electric": ("GLB 일렉트릭", r"^GLB\b"),
    "eqa": ("EQA", r"^EQA\b"),
    "eqb": ("EQB", r"^EQB\b"),
    "eqe": ("EQE", r"^EQE\b(?!.*SUV)"),
    "eqe-suv": ("EQE SUV", r"^EQE\b.*SUV"),
    "eqs": ("EQS", r"^EQS\b(?!.*SUV)"),
    "eqs-suv": ("EQS SUV", r"^EQS\b.*SUV"),
    "g-electric": ("G 580 with EQ Technology", r"^G\s?580"),
    "maybach-eqs": ("Mercedes-Maybach EQS", r"Maybach|마이바흐"),
}
AMOUNT_FIELDS = ["gov", "local", "subtotal", "exGov", "exLocal", "exTotal", "totalWithEx"]
PAY_FIELDS = ["notice", "receipt", "selected", "released", "selectedRemain", "releasedRemain"]
CHECK_CODE = {"verified": "v", "mismatch": "x", "official_snapshot": "o"}


def die(msg: str) -> None:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def now_kst() -> datetime:
    return datetime.now(KST).replace(microsecond=0)


def slug(name: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", name.lower())).strip("-")


def man(v):
    """'190' → 1900000, ''/'-'/None → None (미확정·미표시는 0과 구분)."""
    if v is None:
        return None
    s = str(v).replace(",", "").strip()
    if s in ("", "-"):
        return None
    if not re.fullmatch(r"\d+", s):
        die(f"금액 형식 오류: {v!r}")
    return int(s) * MAN_WON


def count(v):
    if v is None:
        return None
    s = str(v).replace(",", "").strip()
    return int(s) if re.fullmatch(r"-?\d+", s) else None


def kst_iso(s: str):
    m = re.fullmatch(r"(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2})", (s or "").strip())
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}" if m else None


def latest(pattern: str):
    files = sorted(glob.glob(os.path.join(SRC_DIR, pattern)))
    return files[-1] if files else None


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def capture_year(iso: str) -> int:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(KST).year


# ---------------------------------------------------------------- build
def load_approvals() -> list:
    return load(APPROVAL_PATH).get("approvals", []) if os.path.exists(APPROVAL_PATH) else []


def approval_for(year, approvals=None):
    """해당 연도 승인(검증일·근거 필수). 없으면 None."""
    approvals = load_approvals() if approvals is None else approvals
    return next((a for a in approvals if a.get("year") == year and a.get("verifiedAt") and a.get("source")), None)


def build_doc(local_path: str, pay_path: str | None) -> dict:
    local = load(local_path)
    if local.get("kind") != "local":
        die(f"{local_path}: 지자체별 차종·모델 보조금 스냅샷이 아닙니다")
    year = capture_year(local["capturedAt"])
    ap = approval_for(year)
    removed = set(ap.get("removedModels", [])) if ap else set()  # 공식적으로 지원 대상에서 제외된 모델(검증 승인된 것만)
    sido_opt = local.get("sidoOptions", {})
    codes_doc = load(CODES_PATH) if os.path.exists(CODES_PATH) else {}
    codes = codes_doc.get("models", {})
    unmapped: dict[str, str] = {}

    # 모델 수집 (중복 제거)
    models: dict[str, dict] = {}
    regions: dict[str, dict] = {}
    for cd, r in sorted(local["regions"].items()):
        if cd in NON_MUNICIPAL:
            continue
        if not re.fullmatch(r"\d{4,5}", cd):
            die(f"지자체 코드 오류: {cd}")
        if r.get("nrows", 0) == 0:
            die(f"{cd} {r.get('name')}: 차종 목록이 비어 있음(수집 실패 가능)")
        is_metro = cd in sido_opt
        sido = sido_opt.get(cd) or sido_opt.get(cd[:2] + "00") or r["sido"]
        amt: dict[str, list] = {}
        for row in r["benz"]:
            car_nm, maker, name, gov, loc, tot, exg, exl = row
            if maker != MAKER:
                continue
            code = codes.get(name)  # 공식 계산기 모델 코드. 없으면 임의 키를 만들지 않고 검토 대상으로 모은다
            if not code:
                unmapped[name] = car_nm
                continue
            mid = code
            m = models.setdefault(mid, {"name": name, "code": code, "class": None})
            m["class"] = m["class"] or (car_nm or "").replace("전기승용", "", 1) or None
            g, l, sub, eg, el = man(gov), man(loc), man(tot), man(exg), man(exl)
            ext = eg + el if eg is not None and el is not None else None
            vals = [g, l, sub, eg, el, ext, sub + ext if sub is not None and ext is not None else None]
            if mid in amt and amt[mid] != vals:
                die(f"{cd} {name}: 동일 모델 금액 중복·불일치")
            amt[mid] = vals
        regions[cd] = {
            "sido": sido,
            "sigungu": None if is_metro else r["name"],
            "label": r["name"],
            "short": r["sido"],
            "amt": amt,
        }

    if unmapped:
        die("모델 매핑 검토 필요(공식 모델 코드 미등록): " + ", ".join(sorted(unmapped))
            + "\n  → python scripts/update-ev-subsidy.py review 로 확인 후 data/source/benz-model-codes.json 의 models·lineups 에 추가")

    # 지급 현황
    pay_meta = None
    if pay_path:
        pay = load(pay_path)
        if pay.get("kind") != "payment":
            die(f"{pay_path}: 지급 현황 스냅샷이 아닙니다")
        if str(pay.get("year")) != str(year):
            die(f"연도 불일치: 보조금 {year} / 지급현황 {pay.get('year')} (이전 연도 혼용 방지)")
        seen = set()
        for row in pay["rows"]:
            cd = row.get("cd")
            if row.get("car") != "전기승용" or cd not in regions:
                continue
            if str(row.get("y")) != str(year):
                die(f"{cd}: 지급현황 행 연도 {row.get('y')} ≠ {year}")
            key = (cd, row.get("kind"), row.get("period"))
            if key in seen:  # 중복 제거
                continue
            seen.add(key)
            p = regions[cd].setdefault("pay", {"status": None, **{k: None for k in PAY_FIELDS}, "deadline": None, "notices": []})
            vals = [count(v) for v in row["c"]]
            if p["notice"] is None:
                p.update(zip(PAY_FIELDS, vals))
            elif [p[k] for k in PAY_FIELDS] != vals:
                die(f"{cd}: 같은 지자체의 대수 불일치")
            p["deadline"] = p["deadline"] or kst_iso(row.get("dl"))
            st = row.get("st")  # 공식 화면 표시값(접수중/마감 등), 없으면 null
            if st and (st == "접수중" or p["status"] is None):
                p["status"] = st
            fr, _, to = (row.get("period") or "").partition("~")
            p["notices"].append({"kind": row.get("kind") or None, "from": kst_iso(fr), "to": kst_iso(to)})
        pay_meta = pay["capturedAt"]

    # 라인업 (보조금 미등재 차량은 null 처리 — 금액 임의 산정 금지)
    lineup = {}
    lmap = codes_doc.get("lineups", {})
    for key, (label, _pat) in LINEUP.items():
        ids = sorted(lmap.get(key, {}).get("models", []))
        gone = [i for i in ids if i not in models and i not in removed]
        ids = [i for i in ids if i in models]
        if gone:
            die(f"{key}: 매핑된 모델 코드가 이번 스냅샷에 없음 {gone} — benz-model-codes.json 점검 필요")
        # excluded = 공식적으로 지급 대상이 아님(근거·확인일 필수). not_listed(미확정)와 구분한다
        ex = lmap.get(key, {}).get("excluded")
        if ex and (ids or not ex.get("source") or not ex.get("verifiedAt")):
            die(f"{key}: excluded 는 models 가 비어 있고 source·verifiedAt 이 있어야 합니다")
        lineup[key] = {"label": label, "status": "listed" if ids else "excluded" if ex else "not_listed", "models": ids}
    stray = [mid for mid in models if not any(mid in v["models"] for v in lineup.values())]
    if stray:
        die(f"라인업 미지정 모델: {stray} — benz-model-codes.json 의 lineups 에 추가 필요")
    for mid, m in models.items():
        m["lineup"] = next((k for k, v in lineup.items() if mid in v["models"]), None)

    # 검증 상태
    ver = load(VERIFY) if os.path.exists(VERIFY) else {}
    ver_ok = ver.get("localCapturedAt") == local["capturedAt"]
    sido_tbl: dict[str, str] = {}
    out_regions: dict[str, dict] = {}
    for cd, v in regions.items():
        res = ver.get("regions", {}).get(cd) if ver_ok else None
        s_cd = cd if v["sigungu"] is None else next(k for k, n in sido_opt.items() if n == v["sido"])
        sido_tbl[s_cd] = v["sido"]
        p = v.get("pay")
        out_regions[cd] = {
            "s": s_cd,
            "n": v["label"],
            "k": CHECK_CODE["verified" if res == "match" else ("mismatch" if res else "official_snapshot")],
            "a": v["amt"],
            "p": [p["status"], *[p[k] for k in PAY_FIELDS], p["deadline"]] if p else None,
            "t": [[x["kind"], x["from"], x["to"]] for x in p["notices"]] if p else [],
        }

    return {
        "v": 1,
        "year": year,
        "generatedAt": None,  # JSON 생성 시각 (수집일 아님)
        "updatedAt": None,  # generatedAt 과 동일(구버전 호환)
        # 공식 원본 수집일. 스냅샷 값을 그대로 쓰며 재가공해도 바뀌지 않는다.
        # 국고·지방비·전환지원금은 같은 공식 화면(지자체별 차종·모델 보조금)에서 함께 수집된다.
        "capturedAt": {"gov": local["capturedAt"], "local": local["capturedAt"],
                       "conversion": local["capturedAt"], "payment": pay_meta},
        "sourceCapturedAt": {"localPrice": local["capturedAt"], "payment": pay_meta},
        "policy": {"maxAgeDays": MAX_AGE_DAYS},
        # 연도별 전환지원금 지급 조건(없으면 null → 계산기는 전환지원금을 합산하지 않음)
        "conversion": conversion_rules(year),
        "stale": year < now_kst().year,  # 지난 연도 스냅샷은 올해 금액으로 쓰지 않음
        "currency": "KRW",
        "maker": MAKER,
        "sources": SOURCES,
        "keys": {
            "regions.{지자체코드}": "s=광역시·도 코드(sido 표), n=지자체명, k=검증상태, a=모델별 금액, p=지급현황, t=공고별 신청기간",
            "a.{모델코드}": AMOUNT_FIELDS,
            "p": ["status", *PAY_FIELDS, "deadline"],
            "t[]": ["kind", "from", "to"],
            "k": {v: k for k, v in CHECK_CODE.items()},
            "sigungu": "s 와 지자체코드가 같으면 광역 단위 지급(시·군·구 없음)",
            "time": "KST(+09:00)",
        },
        "rules": {
            "general": "subtotal = gov + local",
            "conversion": "exTotal = exGov + exLocal (지급 조건 충족 시에만 적용, subtotal 에 미포함)",
            "estimate": "예상 보조금 = subtotal + (전환지원금 조건 충족 시 exTotal)",
            "null": "null = 미확정·미수집 (0원과 다름)",
            "remain": "잔여대수는 참고용이며 지급 확정을 의미하지 않음",
        },
        "lineup": lineup,
        "models": dict(sorted(models.items())),
        "sido": dict(sorted(sido_tbl.items())),
        "regions": out_regions,
    }


def conversion_rules(year: int):
    if not os.path.exists(CONV_PATH):
        return None
    y = load(CONV_PATH).get("years", {}).get(str(year))
    return dict(year=year, **y) if y else None


def content_hash(doc: dict) -> str:
    d = dict(doc, updatedAt=None, generatedAt=None)
    return hashlib.sha256(json.dumps(d, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def write_if_changed(doc: dict) -> bool:
    old = load(OUT) if os.path.exists(OUT) else None
    if old and content_hash(old) == content_hash(doc):
        print("변경 없음: JSON 유지")
        return False
    errs = validate_doc(doc, strict_time=False)
    if old:
        e2, summary = compare_docs(old, doc)
        errs += e2
        print("변경 요약: " + ("; ".join(summary) or "금액·현황 변경 없음(메타 정보만 변경)"))
    if errs:
        die("검증 실패, 기존 파일 유지:\n  " + "\n  ".join(errs[:30]))
    doc["generatedAt"] = doc["updatedAt"] = now_kst().isoformat()  # 생성일만 갱신. capturedAt 은 건드리지 않음
    tmp = OUT + ".tmp"
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, OUT)  # 원자적 교체: 실패 시 기존 정상 데이터 유지
    print(f"갱신: {OUT} ({os.path.getsize(OUT):,} bytes)")
    return True


def parse_iso(s):
    """시간대가 있는 ISO 문자열만 허용. 형식 오류는 None."""
    if not isinstance(s, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})", s):
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


CAPTURE_KEYS = ("gov", "local", "conversion", "payment")


def oldest_capture(d: dict):
    ts = [parse_iso((d.get("capturedAt") or {}).get(k)) for k in CAPTURE_KEYS]
    return None if None in ts else min(ts)


def compare_docs(old: dict, new: dict, approvals=None):
    """이전 정상 데이터와 비교. 같은 연도의 누락·퇴보는 오류, 연도 변경은 검증 승인(transition-approvals.json)이 있어야 한다."""
    e: list[str] = []
    sm: list[str] = []
    ap = approval_for(new.get("year"), approvals)
    ok_models = set(ap.get("removedModels", [])) if ap else set()
    ok_regions = set(ap.get("removedRegions", [])) if ap else set()
    year_change = old.get("year") != new.get("year")
    if year_change:
        sm.append(f"연도 변경 {old.get('year')}→{new.get('year')}")
        if isinstance(old.get("year"), int) and isinstance(new.get("year"), int) and new["year"] < old["year"]:
            e.append("이전 연도 데이터로 되돌릴 수 없습니다")
        elif not ap:
            e.append(f"연도 변경({old.get('year')}→{new.get('year')}): 신규 연도 공식 자료 검증 승인이 필요합니다 "
                     "(data/source/transition-approvals.json 에 year·verifiedAt·source 기록). 이전 연도 보조금은 자동 적용되지 않습니다")
    for k, okset in (("regions", ok_regions), ("models", ok_models)):
        gone = set(old.get(k, {})) - set(new.get(k, {}))
        bad = gone - okset
        if bad:
            e.append(f"{k} {len(bad)}건 사라짐(공식 제외로 승인되지 않음 → 부분 수집 의심): {sorted(bad)[:5]}")
        if gone & okset:
            sm.append(f"{k} 공식 제외 {len(gone & okset)}")
        added = set(new.get(k, {})) - set(old.get(k, {}))
        if added:
            sm.append(f"{k} +{len(added)}")
    oc, nc = oldest_capture(old), oldest_capture(new)
    if oc and nc and nc < oc:
        e.append("새 스냅샷의 수집일이 기존 데이터보다 과거입니다(이전 스냅샷으로 되돌림 방지)")
    if not year_change:  # 연도가 바뀌면 금액 비교는 의미가 없다
        amt = pay = lost = 0
        for cd, r in new["regions"].items():
            o = old.get("regions", {}).get(cd)
            if not o:
                continue
            if r["a"] != o["a"]:
                amt += 1
                for mid, a in o["a"].items():
                    if mid in ok_models:
                        continue
                    na = r["a"].get(mid)
                    if na is None or any(x is not None and y is None for x, y in zip(a, na)):
                        lost += 1
            if (r["p"], r["t"]) != (o["p"], o["t"]):
                pay += 1
        if lost:
            e.append(f"확정 금액이 null/누락으로 바뀐 항목 {lost}건 — 기존 정상 데이터를 덮어쓰지 않음")
        if amt:
            sm.append(f"금액 변경 지자체 {amt}")
        if pay:
            sm.append(f"지급현황 변경 지자체 {pay}")
    if old.get("capturedAt") != new.get("capturedAt"):
        sm.append("수집일 변경")
    return e, sm


# ---------------------------------------------------------------- validate
def validate_doc(d: dict, strict_time: bool = True) -> list[str]:
    e: list[str] = []
    if not isinstance(d.get("year"), int):
        e.append("year 누락")
    if strict_time and parse_iso(d.get("generatedAt")) is None:
        e.append("generatedAt 누락·형식 오류")
    pol = (d.get("policy") or {}).get("maxAgeDays")
    if not isinstance(pol, int) or pol < 1:
        e.append("policy.maxAgeDays 오류")
    for k in CAPTURE_KEYS:  # 수집일 누락·형식 오류·미래·연도 불일치는 최신 데이터로 취급하지 않는다
        t = parse_iso((d.get("capturedAt") or {}).get(k))
        if t is None:
            e.append(f"capturedAt.{k} 누락·형식 오류")
        elif t > now_kst():
            e.append(f"capturedAt.{k} 미래 날짜")
        elif isinstance(d.get("year"), int) and t.astimezone(KST).year != d["year"]:
            e.append(f"capturedAt.{k} 연도({t.astimezone(KST).year}) ≠ 데이터 연도")
    cv = d.get("conversion")
    if cv is not None:
        req = cv.get("required") or []
        ids = [c.get("id") for c in req]
        if cv.get("year") != d.get("year"):
            e.append("conversion.year ≠ 데이터 연도")
        if not req or any(not c.get("id") or not c.get("text") for c in req) or len(set(ids)) != len(ids):
            e.append("conversion.required 오류(비어 있거나 id 누락·중복)")
        for code, rg in (cv.get("regions") or {}).items():
            if code not in d.get("regions", {}):
                e.append(f"conversion.regions: 알 수 없는 지자체 {code}")
            extra = [c.get("id") for c in rg.get("extras", [])]
            if rg.get("status") != "verified" or not rg.get("source") or set(extra) & set(ids) or len(set(extra)) != len(extra):
                e.append(f"conversion.regions.{code}: status=verified·source 필수, extras id 중복 불가")
    for key, lu in d.get("lineup", {}).items():
        for mid in lu.get("models", []):
            if mid not in d.get("models", {}):
                e.append(f"{key}: 라인업 모델 {mid} 이(가) models 에 없음")
    regions, models = d.get("regions", {}), d.get("models", {})
    if len(regions) < MIN_REGIONS:
        e.append(f"지자체 수 부족: {len(regions)} < {MIN_REGIONS}")
    labels = {v["n"] for v in regions.values()}
    for p in PRIORITY:
        if p not in labels:
            e.append(f"우선 검증 지역 누락: {p}")
    names = [m["name"] for m in models.values()]
    if len(names) != len(set(names)):
        e.append("모델명 중복")
    for key, lu in d.get("lineup", {}).items():
        if lu["status"] != "listed" and lu["models"]:
            e.append(f"{key}: {lu['status']} 인데 모델 존재")
    for cd, r in regions.items():
        if not re.fullmatch(r"\d{4,5}", cd) or cd in NON_MUNICIPAL:
            e.append(f"{cd}: 지자체 코드 오류")
        if r.get("s") not in d.get("sido", {}):
            e.append(f"{cd}: 광역 코드 오류")
        for mid, a in r.get("a", {}).items():
            if mid not in models:
                e.append(f"{cd}: 미등록 모델 {mid}")
            if len(a) != len(AMOUNT_FIELDS):
                e.append(f"{cd}/{mid}: 필드 수 오류")
                continue
            for x in a:
                if x is not None and (not isinstance(x, int) or x < 0 or x > MAX_AMOUNT):
                    e.append(f"{cd}/{mid}: 금액 범위 오류 {x}")
            g, l, sub, eg, el, ext, tot = a
            if None not in (g, l, sub) and g + l != sub:
                e.append(f"{cd}/{mid}: 국비+지방비≠소계 ({g}+{l}≠{sub})")
            if None not in (eg, el, ext) and eg + el != ext:
                e.append(f"{cd}/{mid}: 전환지원금 합계 오류")
            if None not in (sub, ext, tot) and sub + ext != tot:
                e.append(f"{cd}/{mid}: 전환 포함 합계 오류")
        p = r.get("p")
        if p:
            if len(p) != len(PAY_FIELDS) + 2:
                e.append(f"{cd}: 지급현황 필드 수 오류")
            elif any(x is not None and not isinstance(x, int) for x in p[1:-1]):
                e.append(f"{cd}: 지급현황 대수 형식 오류")
    return e


# ---------------------------------------------------------------- auto / stats
def probe_official() -> None:
    """공식 페이지 응답 여부만 확인(1회씩). 내용은 암호화되어 있어 변경 감지에 쓰지 않는다."""
    for k in ("localPrice", "payment"):
        try:
            req = urllib.request.Request(SOURCES[k], headers={"User-Agent": "ev-subsidy-data-check/1.0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                body = r.read(4096).decode("utf-8", "ignore")
            enc = "pnp4web" in body
            print(f"공식 페이지 {k}: HTTP {r.status}{' (암호화 응답: 자동 수집 불가)' if enc else ''}")
        except Exception as ex:  # 네트워크 실패해도 기존 데이터는 유지
            print(f"공식 페이지 {k}: 접속 실패 ({ex.__class__.__name__}) — 기존 데이터 유지")


def cmd_build() -> bool:
    lp = latest("ev-or-kr-local-*.json")
    if not lp:
        die("data/source/ev-or-kr-local-*.json 스냅샷이 없습니다")
    return write_if_changed(build_doc(lp, latest("ev-or-kr-payment-*.json")))


def cmd_auto() -> None:
    changed = cmd_build()
    d = load(OUT)
    y = now_kst().year
    if d["year"] < y and not d.get("stale"):
        d["stale"] = True  # 연도 전환: 이전 연도 금액을 올해 금액처럼 쓰지 않도록 표시
        d["generatedAt"] = d["updatedAt"] = now_kst().isoformat()
        with open(OUT, "w", encoding="utf-8", newline="\n") as f:
            json.dump(d, f, ensure_ascii=False, separators=(",", ":"))
        print(f"연도 전환 감지: {d['year']} 데이터 → stale=true (새 스냅샷 필요)")
        changed = True
    errs = validate_doc(d)
    if errs:
        die("검증 실패:\n  " + "\n  ".join(errs[:30]))
    oc = oldest_capture(d)
    if oc and (now_kst() - oc).days > MAX_AGE_DAYS:
        print(f"WARNING: 공식 수집일이 {(now_kst() - oc).days}일 지났습니다. 수동 재수집이 필요합니다(수집일은 갱신하지 않음).")
    print("changed" if changed else "unchanged")


def cmd_stats() -> None:
    d = load(OUT)
    rs = d["regions"]
    print(f"year={d['year']} updatedAt={d['updatedAt']} stale={d['stale']}")
    print(f"regions={len(rs)} (sido={len(d['sido'])}, metro-level={sum(1 for c, r in rs.items() if r['s'] == c)}, with Benz amounts: {sum(1 for r in rs.values() if r['a'])}, with payment: {sum(1 for r in rs.values() if r['p'])}, status null: {sum(1 for r in rs.values() if r['p'] and r['p'][0] is None)})")
    print(f"models={len(d['models'])}: " + ", ".join(m["name"] for m in d["models"].values()))
    print("lineup: " + ", ".join(f"{k}={v['status']}" for k, v in d["lineup"].items()))
    print("check: " + json.dumps({s: sum(1 for r in rs.values() if r["k"] == c) for s, c in CHECK_CODE.items()}))
    print(f"size={os.path.getsize(OUT):,} bytes")


def latest_models() -> dict[str, str]:
    lp = latest("ev-or-kr-local-*.json")
    if not lp:
        die("data/source/ev-or-kr-local-*.json 스냅샷이 없습니다")
    out: dict[str, str] = {}
    for cd, r in load(lp)["regions"].items():
        for row in r.get("benz", []):
            if row[1] == MAKER:
                out[row[2]] = row[0]
    return out


def cmd_review() -> None:
    """스냅샷의 벤츠 모델과 공식 모델 코드 매핑(benz-model-codes.json)을 대조한다. 파일은 수정하지 않는다."""
    doc = load(CODES_PATH)
    codes, lmap = doc.get("models", {}), doc.get("lineups", {})
    mapped = {c: k for k, v in lmap.items() for c in v.get("models", [])}
    bad = 0
    for name, cls in sorted(latest_models().items()):
        code = codes.get(name)
        if not code:
            hint = [k for k, (_l, pat) in LINEUP.items() if re.search(pat, name)]
            print(f"[미매핑] {name} ({cls}) — 후보 라인업(이름 기준 참고용): {hint or '없음'}")
            bad += 1
        elif code not in mapped:
            print(f"[라인업 미지정] {name} → {code}")
            bad += 1
        else:
            print(f"[매핑됨] {name} → {code} ({mapped[code]})")
    for k, v in lmap.items():
        if not v.get("models"):
            print(f"[미등재] {k}: 공식 보조금 목록에 모델 없음 → 계산기에 '보조금 미확정'으로 표시")
    if bad:
        die(f"매핑 검토 필요 {bad}건: 공식 모델 코드(공식 계산기의 모델 value)를 확인해 {CODES_PATH} 에 추가하세요")


def cmd_check() -> None:
    d = load(OUT)
    errs = validate_doc(d)
    if errs:
        die("검증 실패:\n  " + "\n  ".join(errs[:30]))
    oc = oldest_capture(d)
    age = (now_kst() - oc).days
    if age > MAX_AGE_DAYS or d.get("stale"):
        die(f"공식 수집일 {age}일 경과(기준 {MAX_AGE_DAYS}일) 또는 이전 연도 데이터 — 수동 재수집 필요. 계산기는 예상 구매가격 계산을 중단합니다.")
    print(f"정상: 수집 후 {age}일")


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "validate"
    if cmd == "build":
        cmd_build()
    elif cmd == "review":
        cmd_review()
    elif cmd == "check":
        cmd_check()
    elif cmd == "probe":
        probe_official()
    elif cmd == "auto":
        cmd_auto()
    elif cmd == "stats":
        cmd_stats()
    elif cmd == "validate":
        errs = validate_doc(load(OUT))
        if errs:
            die("검증 실패:\n  " + "\n  ".join(errs[:50]))
        print("검증 통과")
    else:
        die(f"알 수 없는 명령: {cmd}")


if __name__ == "__main__":
    main()
