# ev-subsidy

여러 전기차 랜딩페이지(CLA·GLC 일렉트릭 등)가 함께 쓰는 보조금 계산기와 데이터입니다. 데이터는 이 저장소 한 곳에만 둡니다.

```
ev-subsidy.html          독립형 계산기(자동 생성: python scripts/build-ev-subsidy-html.py)
shared/ev-subsidy.js|css 계산기 원본
data/ev-subsidy.json     공용 보조금 데이터
data/source/             공식 스냅샷
scripts/                 데이터 가공·검증 스크립트
.github/workflows/       데이터 가공·수집일 점검
index.html, .nojekyll    GitHub Pages 진입 페이지
```

## 저장소 생성 · GitHub Pages (승인 후 직접 실행)
1. GitHub에서 새 저장소 `ev-subsidy` 생성(Public — 무료 Pages는 공개 저장소 필요).
2. 이 폴더에서(zip·백업은 `.gitignore` 로 제외됨):
   ```
   git init -b main
   git add .
   git commit -m "init: shared EV subsidy calculator"
   git remote add origin https://github.com/<계정>/ev-subsidy.git
   git push -u origin main
   ```
3. 저장소 Settings → Pages → Source: *Deploy from a branch*, Branch: `main` / `/ (root)`.
4. 배포 주소 확인: `https://<계정>.github.io/ev-subsidy/` — 아래 파일이 열리면 정상입니다.
   `…/shared/ev-subsidy.js`, `…/shared/ev-subsidy.css`, `…/data/ev-subsidy.json`
5. 각 랜딩페이지 `index.html` 의 `EV_SUBSIDY_SOURCE.base` 에 위 주소를 입력합니다(끝의 `/` 는 자동 보정). 이후 데이터 갱신은 이 저장소만 수정하면 됩니다.

GitHub Pages 는 `Access-Control-Allow-Origin: *` 로 응답하므로 다른 도메인의 랜딩페이지에서 JSON 을 읽을 수 있습니다. 데이터 갱신 워크플로가 JSON 을 커밋한 뒤 Pages 가 갱신되는지 첫 갱신 때 한 번 확인하세요.

## 로컬 미리보기
랜딩페이지 폴더의 `미리보기 실행.bat` 을 실행합니다(바탕 화면 폴더를 서버 루트로 열어 공용 폴더를 함께 제공). 폴더 이름은 `ev-subsidy` 로 바꾸지 않아도 되지만, 바꾸면 랜딩페이지의 `devBase` 도 같이 바꿔야 합니다.
