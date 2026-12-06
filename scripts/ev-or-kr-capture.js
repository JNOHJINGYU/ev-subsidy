/*
 * 무공해차 통합누리집 공식 화면 → 스냅샷 JSON 저장 도우미 (수동 갱신용)
 *
 * ev.or.kr 는 페이지·AJAX 응답을 암호화(pnp4web)해 제공하므로 서버측 자동 수집을 하지 않는다.
 * 담당자가 브라우저에서 공식 화면을 정상적으로 연 뒤, 화면에 표시된 내용만 읽어 저장한다.
 *
 * 사용법
 *  1) 지자체별 차종·모델 보조금 페이지 열기
 *     https://www.ev.or.kr/nportal/buySupprt/initPsLocalCarPirceAction.do
 *     → 광역시/도 "전체", 차종 "전기승용", 모델명 비움 → [검색]
 *     → 개발자도구(F12) Console 에 이 파일 내용을 붙여넣고 실행
 *     → ev-or-kr-local-YYYYMMDD.json 다운로드
 *  2) 지자체별 보조금 현황 페이지 열기
 *     https://ev.or.kr/nportal/buySupprt/initSubsidyPaymentCheckAction.do
 *     → 기준년도 올해, 전기자동차/전기승용, 시/도 전체 → 첫 페이지에서 실행
 *     → ev-or-kr-payment-YYYYMMDD.json 다운로드
 *  3) 두 파일을 data/source/ 에 넣고:  python scripts/update-ev-subsidy.py build
 *
 * 요청 간격은 1초 내외로 유지한다(지자체 펼침 1회 = 공식 화면 조회 1회).
 */
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MAKER = /벤츠/;
  const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const save = (name, obj) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
    a.download = name;
    a.click();
  };
  const capturedAt = new Date().toISOString();

  if (location.pathname.includes('initPsLocalCarPirceAction')) {
    const cols = ['carNm', 'maker', 'model', 'gov', 'local', 'total', 'exGov', 'exLocal'];
    const items = [...document.querySelectorAll('.accordion-item[data-local-cd]')];
    if (!items.length) return console.error('지자체 목록이 없습니다. 먼저 [검색]을 누르세요.');
    const regions = {};
    for (const [i, it] of items.entries()) {
      if (!it.querySelector('.ag-row')) {
        it.querySelector('.accordion-button').click();
        for (let k = 0; k < 40 && !it.querySelector('.ag-row'); k++) await sleep(300);
        await sleep(400);
      }
      const rows = [...it.querySelectorAll('.ag-row')];
      regions[it.dataset.localCd] = {
        sido: it.querySelector('.location__city').textContent.trim(),
        name: it.querySelector('.location__district').textContent.trim(),
        badge: it.querySelector('.badges').textContent.trim(),
        nrows: rows.length,
        benz: rows
          .map((r) => cols.map((c) => r.querySelector(`[col-id=${c}]`)?.textContent.trim() ?? null))
          .filter((a) => MAKER.test(a[1] || '')),
      };
      if (it.classList.contains('accordion-item--expanded')) it.querySelector('.accordion-button').click();
      console.log(`${i + 1}/${items.length} ${regions[it.dataset.localCd].name}`);
      await sleep(500);
    }
    const sidoOptions = {};
    document.querySelectorAll('select option').forEach((o) => {
      if (/^\d{4}$/.test(o.value)) sidoOptions[o.value] = o.textContent.trim();
    });
    save(`ev-or-kr-local-${stamp}.json`, {
      kind: 'local', source: location.href, capturedAt, filter: { carType: '전기승용' }, sidoOptions, regions,
    });
  } else if (location.pathname.includes('initSubsidyPaymentCheckAction')) {
    // 탭이 화면 앞에 있어야 상태(접수중/마감) 셀이 그려진다.
    const read = () => [...document.querySelectorAll('main .ag-row')].map((r) => {
      const key = Object.keys(r).find((k) => k.startsWith('__AG'));
      const d = r[key].renderedRow.rowNode.data; // 화면에 표시 중인 행 데이터
      const st = r.querySelector('[col-id=sido]').innerText.split('\n').map((s) => s.trim()).filter((s) => s && s !== '즐겨찾기');
      return {
        cd: d.localCd, y: d.year, sido: d.sido, nm: d.localNm, car: d.carNm, st: st.length >= 3 ? st[1] : null,
        kind: d.noticeKind, period: d.period, dl: d.deadline,
        c: [d.stepCnt, d.recei, d.choice, d.relea, d.choiceRemain, d.resi],
      };
    });
    const sel = () => document.querySelector('#pageList .pagination__link--selected')?.dataset.num;
    const year = document.querySelector('main select')?.value;
    const rows = [];
    for (let k = 0; k < 200; k++) {
      const cur = sel();
      rows.push(...read().map((r) => ({ ...r, page: cur })));
      console.log(`page ${cur}`);
      document.querySelector('#pcPagination [data-page=next]').click();
      let moved = false;
      for (let i = 0; i < 40; i++) { await sleep(250); if (sel() !== cur) { moved = true; break; } }
      if (!moved) break;
      await sleep(700);
    }
    save(`ev-or-kr-payment-${stamp}.json`, { kind: 'payment', source: location.href, capturedAt, year, rows });
  } else {
    console.error('지원하지 않는 페이지입니다.');
  }
})();
