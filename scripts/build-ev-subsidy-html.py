#!/usr/bin/env python3
"""독립형 ev-subsidy.html 생성: shared/ev-subsidy.template.html 에 shared/ev-subsidy.css·js 를 그대로 끼워 넣는다.

계산 로직은 shared/ev-subsidy.js 한 곳에서만 수정한다(HTML 은 생성물).
  python scripts/build-ev-subsidy-html.py          ev-subsidy.html 생성
  python scripts/build-ev-subsidy-html.py --check  생성물이 최신인지 검사(아니면 종료코드 1)
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HEADER_RE = re.compile(r"\A/\*!.*?\*/\n", re.S)  # 맨 위 사용법 주석
LINE_COMMENT_RE = re.compile(r"^[ \t]*//.*\n", re.M)  # 줄 전체가 주석인 줄


def rd(*p: str) -> str:
    with open(os.path.join(ROOT, *p), encoding="utf-8") as f:
        return f.read()


def render() -> str:
    t, css, js = rd("shared", "ev-subsidy.template.html"), rd("shared", "ev-subsidy.css"), rd("shared", "ev-subsidy.js")
    if "</script" in js.lower() or "</style" in css.lower():
        sys.exit("ERROR: 인라인 삽입 불가 문자열(</script, </style) 포함")
    for k in ("/*__EVS_CSS__*/", "/*__EVS_JS__*/"):
        if t.count(k) != 1:
            sys.exit(f"ERROR: 템플릿 자리표시자 오류 {k}")
    # 용량 최적화: 헤더 주석과 줄 전체 주석만 제거한다. 코드는 그대로.
    js = HEADER_RE.sub("/* EV subsidy calculator - source: shared/ev-subsidy.js */\n", js)
    js = LINE_COMMENT_RE.sub("", js)
    return t.replace("/*__EVS_CSS__*/", css.strip()).replace("/*__EVS_JS__*/", js.strip())


if __name__ == "__main__":
    out, path = render(), os.path.join(ROOT, "ev-subsidy.html")
    if "--check" in sys.argv:
        cur = rd("ev-subsidy.html") if os.path.exists(path) else ""
        if cur != out:
            sys.exit("ev-subsidy.html 이 최신이 아닙니다: python scripts/build-ev-subsidy-html.py")
        print("up to date")
    else:
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(out)
        print(f"built: ev-subsidy.html ({os.path.getsize(path):,} bytes)")
