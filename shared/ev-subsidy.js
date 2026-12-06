/*!
 * 공용 전기차 구매 보조금 계산기 (Vanilla JS, 의존성 없음)
 *
 * 사용법 — 랜딩페이지:
 *   <link rel="stylesheet" href="https://<user>.github.io/<repo>/shared/ev-subsidy.css">
 *   <div id="ev-subsidy"></div>
 *   <script src="https://<user>.github.io/<repo>/shared/ev-subsidy.js" defer>(script 태그 닫기)
 *   <script>
 *     document.addEventListener('DOMContentLoaded', function () {
 *       initEVSubsidy({
 *         container: '#ev-subsidy',
 *         modelId: 'EQA_250_2',            // 공식 모델 코드(data.models). 라인업 키는 모델이 1개일 때만 허용,
 *                                          // 복수 트림이면 trims 또는 정확한 모델 코드가 필요(첫 번째 자동 선택 안 함)
 *         vehiclePrice: 0,                 // 랜딩페이지 설정 판매가격(원). 보조금 JSON과 별도 관리
 *         dataUrl: 'https://<user>.github.io/<repo>/data/ev-subsidy.json'
 *       });
 *     });
 *   (script 닫기)
 *
 * 선택 옵션:
 *   trims: [{ modelId, label, price }]   트림별 모델 코드·가격 (2개 이상이면 선택 UI 표시)
 *   trims: [{ key, modelId, label, price }]  key 를 주면 선택 값은 key(랜딩 트림 식별자). 여러 트림이 같은 공식 모델 코드를
 *                                         공유해도 가격은 트림별로 유지. modelId 가 null 이면 공식 코드 미확정 → '보조금 미확정'
 *   trimKey: 't1'                         초기 트림 key (trims[].key 사용 시)
 *   heading: false                        계산기 자체 제목을 숨김(랜딩 섹션 제목과 중복 방지, 스크린리더용으로만 유지)
 *   selectModel: true                     data 의 전체 모델/라인업 선택(테스트 페이지용)
 *   prices: { modelId: price }            selectModel 사용 시 모델별 가격
 *   editablePrice: true                   가격 직접 입력
 *   region: '4115'                        초기 지자체 코드
 *   theme: 'light' | 'dark'
 *   staleDays: 14                         공식 수집일 기준 유효 일수(기본: JSON policy.maxAgeDays, 없으면 14)
 *
 * 계산 가능 조건: 최신 데이터(수집 14일 이내·올해) + 접수 중 + 금액 확정. 마감/예산 소진/접수 상태 미확인/오래된 데이터는
 * "기존 공시 지원금"만 참고로 표시하고 예상 차량가격을 계산하지 않는다. getState().applicable 이 false 이면
 * totalSubsidy·estimatedPrice 는 null 이다(상담에는 referenceSubsidy 만 참고값으로 전달).
 *   onChange: function (state) {}         견적 상담 연동용 (container 에 'evsubsidy:change' 이벤트도 발생)
 *
 *   vehicleName: '표시할 차량명'          고객에게 보이는 차량명(없으면 공식 모델명)
 *   devFilePicker: true|false             개발자 검토용 JSON 선택(기본: file:// 로 열었을 때만 표시. 공개 배포에서는 켜지 말 것)
 *
 * 전환지원금: 조건은 JSON 의 conversion(연도별 지급 조건·지자체 검증 상태)에서 읽는다. 외부에서 계산할 때는
 *   compute(d, modelId, region, { requested: true, answers: { 'vehicle-age': true, ... } }, price)
 * 처럼 조건별 응답을 구조화해 전달해야 하며, boolean 값만으로는 합산되지 않는다. 필수 조건 전부 true + 해당 지자체 추가 조건이
 * 공고문으로 검증(status=verified)된 경우에만 합산한다.
 *
 * 반환 인스턴스: getState(), setRegion(code), setModel(id), setPrice(n), setConversion(bool), setAnswer(id, bool), destroy()
 * 다른 도메인에서 dataUrl 을 참조할 때: GitHub Pages 는 Access-Control-Allow-Origin: * 를 보내므로 fetch 가능.
 * 로컬 file:// 에서는 fetch 가 막히므로 HTTP 서버로 열어야 함.
 */
(function (global) {
  'use strict';
  if (global.EVSubsidy) return; // 중복 로드 방지

  var VERSION = '1.3.0';
  var UNLISTED = 'unlisted:'; // 공식 코드가 확정되지 않은 트림의 내부 식별자(공식 코드 아님 → resolveModel 이 unknown 처리)
  var cache = {}; // dataUrl -> Promise (동일 데이터 중복 요청 방지)
  var A = { gov: 0, local: 1, subtotal: 2, exGov: 3, exLocal: 4, exTotal: 5 };
  var P = { status: 0, notice: 1, selectedRemain: 5, deadline: 7 };
  var uid = 0;

  var DEFAULT_MAX_AGE_DAYS = 14;
  var OPEN_RE = /접수\s*중|공고\s*중/, CLOSED_RE = /마감|종료|소진/;

  // 전환지원금 지급 조건은 연도별 JSON(data.conversion)에서 읽는다. 여기에는 안내 문구만 둔다.
  var CONVERSION_NOTICE = '전환지원금은 기존 차량 처분 및 지급 요건 충족 시 적용되며 실제 지원 여부는 관할 지자체 심사에 따라 결정됩니다.';

  /* ---------- 데이터 ---------- */
  var FETCH_TIMEOUT_MS = 15000;
  function absUrl(u) { try { return new URL(u, document.baseURI).href; } catch (e) { return u; } }
  function fail(kind, msg) { var e = new Error(msg || kind); e.kind = kind; return e; }
  function checkData(d) {
    if (!d || typeof d !== 'object' || !d.regions || !d.models || !d.sido) throw fail('format', '형식 오류');
    return d;
  }
  // 같은 URL 은 한 번만 요청한다. 브라우저 캐시는 매번 재검증(no-cache)해 오래된 JSON 을 쓰지 않는다.
  function loadData(url) {
    var key = absUrl(url);
    if (!cache[key]) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = ctl ? setTimeout(function () { ctl.abort(); }, FETCH_TIMEOUT_MS) : null;
      var cross = false, local = global.location && global.location.protocol === 'file:';
      try { cross = new URL(key).origin !== global.location.origin; } catch (e) { /* ignore */ }
      cache[key] = fetch(key, { credentials: 'omit', cache: 'no-cache', signal: ctl ? ctl.signal : undefined })
        .then(function (r) {
          if (!r.ok) throw fail('http', 'HTTP ' + r.status);
          return r.json().then(null, function () { throw fail('format', 'JSON 오류'); });
        })
        .then(checkData, function (e) {
          if (e && e.kind) throw e;
          if (e && e.name === 'AbortError') throw fail('timeout', '시간 초과');
          throw fail(local ? 'file' : cross ? 'cors' : 'network', String(e));
        })
        .then(function (d) { clearTimeout(timer); return d; }, function (e) { clearTimeout(timer); throw e; });
      cache[key].catch(function () { delete cache[key]; }); // 실패 시 재시도 가능
    }
    return cache[key];
  }
  function provideData(url, obj) { cache[absUrl(url)] = Promise.resolve(checkData(obj)); } // 개발자 검토용 JSON 선택에서 사용
  var LOAD_MSG = {
    http: '보조금 데이터 파일을 찾을 수 없습니다. 잠시 후 다시 시도해 주세요.',
    format: '보조금 데이터 형식이 올바르지 않습니다.',
    timeout: '데이터 응답이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.',
    cors: '보조금 데이터 서버에서 접근이 허용되지 않았거나 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    file: '파일로 직접 열면 브라우저 보안 정책으로 데이터를 읽을 수 없습니다. 로컬 서버로 실행해 주세요.',
    network: '네트워크에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도해 주세요.'
  };

  function kstNow(now) { return now || new Date(); }
  function kstYear(now) { return new Date(kstNow(now).getTime() + 9 * 3600e3).getUTCFullYear(); }
  function parseKst(s) {
    if (!s) return null;
    var d = new Date(/[+Z]/.test(s.slice(10)) ? s : s + (s.length === 16 ? ':00' : '') + '+09:00');
    return isNaN(d) ? null : d;
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // 공식 모델 코드로만 매칭한다. 라인업 키는 benz-model-codes.json 에 사람이 검토해 둔 매핑이며,
  // 복수 모델이 있으면 첫 번째를 고르지 않고 need-model 로 돌려 정확한 트림 선택을 요구한다.
  function resolveModel(d, id) {
    if (!id) return { state: 'need-model', id: '', name: '' };
    if (d.models[id]) return { state: 'ok', id: id, name: d.models[id].name };
    var lu = d.lineup && d.lineup[id];
    if (lu) {
      if (lu.status !== 'listed' || !lu.models.length) return { state: 'unlisted', id: id, name: lu.label };
      if (lu.models.length === 1) return { state: 'ok', id: lu.models[0], name: d.models[lu.models[0]].name, lineup: id };
      return { state: 'need-model', id: '', name: lu.label, lineup: id };
    }
    return { state: 'unknown', id: id, name: id };
  }

  function parseCaptured(s) { // 시간대가 있는 ISO 형식만 허용
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(s)) return null;
    var t = new Date(s); return isNaN(t) ? null : t;
  }

  // 데이터 유효성 — compute·UI·상담 데이터가 모두 이 결과를 쓴다. 한국시간 기준.
  // fresh: 올해 + 공식 수집일 maxDays 이내 / old: 초과 / prev-year: 이전 연도 / invalid: 수집일 누락·형식 오류·미래·연도 불일치
  function validity(d, now, maxDays) {
    var t = kstNow(now), year = kstYear(t);
    var out = { state: 'invalid', capturedAt: null, ageDays: null, maxDays: maxDays };
    if (!isNum(d.year)) return out;
    if (d.stale === true || d.year < year) { out.state = 'prev-year'; return out; }
    if (d.year > year) return out;
    var c = d.capturedAt; // 항목별 공식 수집일(gov·local·conversion·payment). 하나라도 없거나 잘못되면 invalid
    var keys = ['gov', 'local', 'conversion', 'payment'], oldest = null;
    for (var i = 0; i < keys.length; i++) {
      var x = c && parseCaptured(c[keys[i]]);
      if (!x || x > t || kstYear(x) !== d.year) return out;
      if (!oldest || x < oldest) oldest = x;
    }
    out.capturedAt = oldest;
    out.ageDays = Math.floor((t - oldest) / 864e5);
    out.state = (t - oldest) > maxDays * 864e5 ? 'old' : 'fresh';
    return out;
  }

  // 접수 상태: open(접수 중) 으로 확인된 경우에만 계산을 허용한다. 공식 상태가 비어 있으면 unknown.
  function payStatus(r, now) {
    var t = kstNow(now), p = r.p;
    if (!p) return { code: 'unknown', label: '접수 상태 미확인', remain: null, deadline: null };
    var st = typeof p[P.status] === 'string' ? p[P.status] : '';
    var remain = isNum(p[P.selectedRemain]) ? p[P.selectedRemain] : null, dl = parseKst(p[P.deadline]);
    var code = CLOSED_RE.test(st) ? 'closed' : OPEN_RE.test(st) ? 'open' : 'unknown';
    if (code === 'open' && dl && dl < t) code = 'closed';
    var label = code === 'closed' ? '신청 마감' : code === 'open' ? '접수 중' : '접수 상태 미확인';
    if (remain === 0 && code !== 'unknown') { label = code === 'closed' ? '신청 마감 · 예산 소진' : '예산 소진'; code = 'exhausted'; }
    return { code: code, label: label, remain: remain, deadline: dl };
  }

  // 전환지원금 판정 — UI·compute·상담 데이터가 모두 이 함수 결과를 쓴다.
  // confirmed: 해당 연도 지급 조건(data.conversion) 필수 항목 전부 true + 지자체 추가 조건이 공고문으로 검증(verified)되고 그 항목도 전부 true.
  // status: off | rules-missing | incomplete | need-region | region-unverified | confirmed
  function evalConversion(d, code, cv) {
    var out = { requested: !!(cv && cv.requested), status: 'off', confirmed: false, added: 0, excluded: [], missing: [] };
    if (!out.requested) return out;
    var rules = d.conversion;
    if (!rules || rules.year !== d.year || !Array.isArray(rules.required) || !rules.required.length) { out.status = 'rules-missing'; return out; }
    var ans = cv.answers && typeof cv.answers === 'object' ? cv.answers : {};
    var reg = code && rules.regions && rules.regions[code];
    var verified = !!(reg && reg.status === 'verified');
    rules.required.concat(verified && Array.isArray(reg.extras) ? reg.extras : []).forEach(function (c) {
      if (ans[c.id] !== true) out.missing.push(c.id);
    });
    out.status = out.missing.length ? 'incomplete' : !code ? 'need-region' : !verified ? 'region-unverified' : 'confirmed';
    out.confirmed = out.status === 'confirmed';
    return out;
  }

  /**
   * 순수 계산 함수. 금액 필드: number(확정, 0 포함) | null(미확정) — 데이터 자체가 없으면 amounts 가 null(미수집).
   * conversion: { requested, answers: { 조건id: true } } — 조건별 응답을 구조화해 전달(boolean 만으로는 합산 안 됨)
   * verdict: ok | closed | status-unknown | data-old | data-invalid | prev-year | unlisted | unknown | need-model |
   *          no-region | region-missing | model-missing | amount-null.  calc=true(ok)일 때만 total·netPrice 가 채워진다.
   */
  function compute(d, modelId, regionCode, conversion, price, now, maxDays) {
    var cv = conversion && typeof conversion === 'object' ? conversion : { requested: !!conversion }; // boolean 은 '요청'일 뿐 조건 응답이 없으므로 합산되지 않는다
    var md = maxDays || (d.policy && d.policy.maxAgeDays) || DEFAULT_MAX_AGE_DAYS;
    var res = {
      model: resolveModel(d, modelId), region: null, amounts: null, pay: null, calc: false, reference: false,
      validity: validity(d, now, md), general: null, total: null, referenceTotal: null, netPrice: null,
      price: isNum(price) && price > 0 ? price : null,
      conversion: null
    };
    res.conversion = evalConversion(d, regionCode, cv);
    function done(v) { res.verdict = res.state = v; return res; }
    if (res.validity.state === 'prev-year') return done('prev-year');
    if (res.model.state !== 'ok') return done(res.model.state);
    var r = regionCode && d.regions[regionCode];
    if (!r) return done(regionCode ? 'region-missing' : 'no-region');
    res.region = { code: regionCode, name: r.n, sido: d.sido[r.s] || '', sidoCode: r.s };
    res.pay = payStatus(r, now);
    var a = r.a && r.a[res.model.id];
    if (!a) return done('model-missing');
    function pick(i) { return isNum(a[i]) ? a[i] : null; }
    var am = res.amounts = { gov: pick(A.gov), local: pick(A.local), exGov: pick(A.exGov), exLocal: pick(A.exLocal) };
    res.general = am.gov !== null && am.local !== null ? am.gov + am.local : null;
    var cx = res.conversion; // 국비·지방비 전환지원금은 각각 확정된 것만 합산(중복 합산 방지: totalWithEx 는 쓰지 않음)
    if (cx.confirmed) {
      if (am.exGov !== null) cx.added += am.exGov; else cx.excluded.push('국비');
      if (am.exLocal !== null) cx.added += am.exLocal; else cx.excluded.push('지방비');
    }
    if (res.general === null) return done('amount-null');
    res.referenceTotal = res.general + cx.added;
    var vs = res.validity.state;
    if (vs !== 'fresh') { res.reference = true; return done(vs === 'old' ? 'data-old' : 'data-invalid'); }
    if (res.pay.code !== 'open') { res.reference = true; return done(res.pay.code === 'unknown' ? 'status-unknown' : 'closed'); }
    res.calc = true;
    res.total = res.referenceTotal;
    res.netPrice = res.price !== null ? Math.max(0, res.price - res.total) : null;
    return done('ok');
  }

  /* ---------- 포맷 ---------- */
  function won(v) {
    if (v === undefined) return '미수집';
    if (v === null) return '미확정';
    return v.toLocaleString('ko-KR') + '원';
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDate(d) {
    if (!d) return '—';
    var k = new Date(d.getTime() + 9 * 3600e3);
    return k.getUTCFullYear() + '.' + pad(k.getUTCMonth() + 1) + '.' + pad(k.getUTCDate()) + ' ' + pad(k.getUTCHours()) + ':' + pad(k.getUTCMinutes());
  }

  /* ---------- DOM ---------- */
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; } // 불필요한 DOM 갱신 방지
  function option(sel, value, label) { var o = h('option', null, label); o.value = value; sel.appendChild(o); return o; }

  function Calculator(opts) {
    var root = typeof opts.container === 'string' ? document.querySelector(opts.container) : opts.container;
    if (!root) throw new Error('EVSubsidy: container 를 찾을 수 없습니다');
    if (root.__evs) root.__evs.destroy();
    this.root = root;
    this.opts = opts;
    this.id = 'evs' + (++uid);
    this.st = {
      modelId: opts.modelId || '', trimKey: '', lineupKey: '', answers: {},
      price: isNum(+opts.vehiclePrice) && +opts.vehiclePrice > 0 ? +opts.vehiclePrice : null,
      region: opts.region || '', conversion: false
    };
    var t0 = this._trim(opts.trimKey || opts.modelId);
    if (t0 && t0.key) { this.st.trimKey = t0.key; this.st.modelId = trimModel(t0); }
    this.st.price = this._priceFor(this.st.trimKey || this.st.modelId, this.st.price);
    root.__evs = this;
    this._skeleton();
    this._load();
  }

  // 모델별 가격: trims/prices 의 값 → 없으면 fallback(처음 전달된 vehiclePrice)
  function trimModel(t) { return t.modelId || UNLISTED + t.key; }
  // 선택 값(key 또는 modelId)으로 trims 항목을 찾는다
  Calculator.prototype._trim = function (v) {
    return v ? (this.opts.trims || []).filter(function (x) { return (x.key || x.modelId) === v; })[0] : null;
  };
  Calculator.prototype._priceFor = function (id, fallback) {
    var o = this.opts, t = this._trim(id);
    if (t && isNum(t.price) && t.price > 0) return t.price;
    if (o.prices && isNum(o.prices[id]) && o.prices[id] > 0) return o.prices[id];
    return isNum(fallback) && fallback > 0 ? fallback : null;
  };

  Calculator.prototype._skeleton = function () {
    var root = this.root, id = this.id;
    root.innerHTML = '';
    var w = this.el = h('section', 'evs evs--' + (this.opts.theme === 'dark' ? 'dark' : 'light'));
    w.setAttribute('aria-labelledby', id + '-t');
    var head = h('header', 'evs-head');
    if (this.opts.heading === false) head.className += ' evs-head--sr';
    var title = h('h2', 'evs-title', '전기차 구매 보조금'); title.id = id + '-t';
    head.appendChild(title);
    this.yearEl = h('p', 'evs-sub', '');
    head.appendChild(this.yearEl);
    w.appendChild(head);
    this.body = h('div', 'evs-body');
    this.msg = h('p', 'evs-msg', '보조금 데이터를 불러오는 중입니다.');
    this.msg.setAttribute('role', 'status');
    this.body.appendChild(this.msg);
    w.appendChild(this.body);
    root.appendChild(w);
  };

  Calculator.prototype._load = function () {
    var self = this;
    if (!self.opts.dataUrl) return self._fail('dataUrl 이 지정되지 않았습니다.');
    loadData(self.opts.dataUrl).then(function (d) {
      if (self.destroyed) return;
      self.data = d;
      self._build();
      self._update();
    }, function (e) {
      if (self.destroyed) return;
      var offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      self._fail(offline ? LOAD_MSG.network : (LOAD_MSG[e && e.kind] || '보조금 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'), e);
    });
  };

  Calculator.prototype._fail = function (text, err) {
    var self = this;
    self.body.innerHTML = '';
    var m = h('p', 'evs-msg', text);
    m.setAttribute('role', 'alert');
    self.body.appendChild(m);
    var b = h('button', 'evs-retry', '다시 불러오기'); b.type = 'button';
    b.addEventListener('click', function () { self._skeleton(); self._load(); });
    self.body.appendChild(b);
    // 개발자 검토용: file:// 로 열면 fetch 가 막히므로 JSON 파일을 직접 선택해 확인할 수 있다(공개 http(s) 환경에서는 표시하지 않음)
    if (self.opts.devFilePicker === true || (self.opts.devFilePicker !== false && global.location && global.location.protocol === 'file:')) {
      var lb = h('label', 'evs-dev', '개발자 검토용 · JSON 파일 선택 ');
      var fi = h('input'); fi.type = 'file'; fi.accept = '.json,application/json';
      fi.addEventListener('change', function () {
        var f = fi.files && fi.files[0]; if (!f) return;
        var fr = new FileReader();
        fr.onload = function () {
          try { provideData(self.opts.dataUrl, JSON.parse(fr.result)); self._skeleton(); self._load(); }
          catch (x) { setText(m, 'JSON 파일 형식이 올바르지 않습니다.'); }
        };
        fr.readAsText(f);
      });
      lb.appendChild(fi); self.body.appendChild(lb);
    }
    if (err && global.console) console.warn('[EVSubsidy]', err);
  };

  Calculator.prototype._build = function () {
    var self = this, d = self.data, o = self.opts, id = self.id;
    var body = self.body; body.innerHTML = '';
    self._normalizeModel();
    setText(self.yearEl, d.year + '년 공식 데이터 기준 · 거주 지역에 따라 자동 계산');
    var form = h('div', 'evs-form'), out = h('div', 'evs-out');
    out.setAttribute('aria-live', 'polite');
    body.appendChild(form); body.appendChild(out);

    // 2. 구매 차량 정보
    var gv = h('div', 'evs-group'); gv.appendChild(h('h3', 'evs-label', '구매 차량'));
    var choices = self._modelChoices();
    if (o.vehicleName) gv.appendChild(h('p', 'evs-model', o.vehicleName));
    if (choices.length > 1) {
      var ms = self.modelSel = h('select', 'evs-select'); ms.id = id + '-m';
      ms.setAttribute('aria-label', '차량 모델');
      choices.forEach(function (c) { option(ms, c.modelId, c.label); });
      ms.value = self.st.trimKey || self.st.modelId;
      ms.addEventListener('change', function () { self.setModel(ms.value, true); });
      gv.appendChild(ms);
    } else if (!o.vehicleName) {
      self.modelName = h('p', 'evs-model', '');
      gv.appendChild(self.modelName);
    }
    var pr = h('div', 'evs-price');
    pr.appendChild(h('span', 'evs-price-l', '차량 판매가격'));
    if (o.editablePrice) {
      var pi = self.priceIn = h('input', 'evs-input');
      pi.type = 'text'; pi.inputMode = 'numeric'; pi.autocomplete = 'off';
      pi.placeholder = '가격 입력'; pi.setAttribute('aria-label', '차량 판매가격(원)');
      pi.value = self.st.price ? self.st.price.toLocaleString('ko-KR') : '';
      pi.addEventListener('input', function () {
        var n = parseInt(pi.value.replace(/[^\d]/g, ''), 10);
        pi.value = isNaN(n) ? '' : n.toLocaleString('ko-KR');
        self.st.price = isNaN(n) || n <= 0 ? null : n;
        self._update();
      });
      var pw = h('span', 'evs-input-w'); pw.appendChild(pi); pw.appendChild(h('span', 'evs-unit', '원'));
      pr.appendChild(pw);
    } else {
      self.priceText = h('span', 'evs-price-v', '');
      pr.appendChild(self.priceText);
    }
    gv.appendChild(pr);
    form.appendChild(gv);

    // 3. 거주 지역
    var gr = h('div', 'evs-group'); gr.appendChild(h('h3', 'evs-label', '거주 지역'));
    var sido = self.sidoSel = h('select', 'evs-select'); sido.setAttribute('aria-label', '광역시·도');
    option(sido, '', '시·도 선택');
    Object.keys(d.sido).forEach(function (k) { option(sido, k, d.sido[k]); });
    var sgg = self.sggSel = h('select', 'evs-select'); sgg.setAttribute('aria-label', '시·군·구');
    sgg.hidden = true;
    sido.addEventListener('change', function () { self._fillSigungu(sido.value, ''); });
    sgg.addEventListener('change', function () { self.st.region = sgg.value; self._update(); });
    var rw = h('div', 'evs-region'); rw.appendChild(sido); rw.appendChild(sgg);
    gr.appendChild(rw);
    form.appendChild(gr);

    // 4. 전환지원금 — 기본 '적용 안 함'. 고객이 지급 조건을 모두 충족한다고 응답한 경우에만 합산
    var gc = h('div', 'evs-group'); gc.appendChild(h('h3', 'evs-label', '전환지원금'));
    var seg = h('div', 'evs-seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', '전환지원금 적용 여부');
    self.convBtns = [[false, '적용 안 함'], [true, '적용']].map(function (c) {
      var b = h('button', 'evs-seg-b', c[1]); b.type = 'button'; b.setAttribute('role', 'radio');
      b.addEventListener('click', function () { self.setConversion(c[0]); });
      seg.appendChild(b);
      return [c[0], b];
    });
    gc.appendChild(seg);
    var cond = self.condEl = h('div', 'evs-cond'); cond.hidden = true;
    self.condList = h('div', 'evs-cond-list'); cond.appendChild(self.condList);
    var detail = (d.conversion && d.conversion.year === d.year && d.conversion.detail) || [];
    var det = self.detEl = h('details', 'evs-det'); det.appendChild(h('summary', null, '지급 조건 자세히'));
    var cdl = h('dl', 'evs-cond-l');
    detail.forEach(function (r) {
      var row = h('div'); row.appendChild(h('dt', null, r[0])); row.appendChild(h('dd', null, r[1])); cdl.appendChild(row);
    });
    det.appendChild(cdl); det.hidden = !detail.length; cond.appendChild(det);
    cond.appendChild(h('p', 'evs-fine', CONVERSION_NOTICE));
    gc.appendChild(cond);
    form.appendChild(gc);

    // 5~7. 결과
    var rows = [['gov', '국고보조금'], ['local', '지자체 보조금'], ['exGov', '국비 전환지원금'], ['exLocal', '지방비 전환지원금']];
    var list = h('dl', 'evs-rows');
    self.rowEls = {};
    [['price', '차량 판매가격']].concat(rows).forEach(function (r) {
      var row = h('div', 'evs-row'), v = h('dd', null, '—');
      row.appendChild(h('dt', null, r[1])); row.appendChild(v); list.appendChild(row);
      self.rowEls[r[0]] = { row: row, v: v };
    });
    out.appendChild(list);
    var tot = h('div', 'evs-total');
    self.totalLabel = h('span', 'evs-total-l', '총 예상 보조금'); tot.appendChild(self.totalLabel);
    self.totalEl = h('strong', 'evs-total-v', '—'); tot.appendChild(self.totalEl);
    out.appendChild(tot);
    var net = self.netBox = h('div', 'evs-net');
    net.appendChild(h('span', 'evs-net-l', '보조금 적용 후 예상 차량가격'));
    self.netEl = h('strong', 'evs-net-v', '—'); net.appendChild(self.netEl);
    out.appendChild(net);
    self.noteEl = h('p', 'evs-note', ''); out.appendChild(self.noteEl);

    // 8. 기준일·유의사항
    var meta = h('dl', 'evs-meta');
    self.metaEls = {};
    [['pay', '접수 상태'], ['remain', '잔여 대수'], ['upd', '공식 데이터 수집']].forEach(function (m) {
      var row = h('div'), v = h('dd', null, '—');
      row.appendChild(h('dt', null, m[1])); row.appendChild(v); meta.appendChild(row);
      self.metaEls[m[0]] = { row: row, v: v };
    });
    out.appendChild(meta);
    var fine = h('p', 'evs-fine', '');
    fine.appendChild(document.createTextNode('무공해차 통합누리집 공식 자료 기준 예상 금액입니다. 취득세·등록비·금융 조건·프로모션은 제외되며 실제 계약가격과 다를 수 있습니다. 잔여 대수는 참고용이며 지급을 보장하지 않습니다. '));
    var src = h('a', 'evs-link', '공식 안내'); src.href = (d.sources && d.sources.guide) || 'https://ev.or.kr'; src.target = '_blank'; src.rel = 'noopener';
    fine.appendChild(src);
    out.appendChild(fine);

    // 초기 지역
    if (self.st.region && d.regions[self.st.region]) {
      var s = d.regions[self.st.region].s;
      sido.value = s; self._fillSigungu(s, self.st.region);
    }
    self._syncModel();
  };

  // 라인업 키로 전달됐는데 모델이 여럿이면 트림 선택을 요구한다(첫 번째 모델 자동 선택 금지).
  Calculator.prototype._normalizeModel = function () {
    var st = this.st, d = this.data, lu = d.lineup && d.lineup[st.modelId];
    if (st.modelId && !d.models[st.modelId] && lu && lu.status === 'listed') {
      if (lu.models.length === 1) st.modelId = lu.models[0];
      else if (lu.models.length > 1) { st.lineupKey = st.modelId; st.modelId = ''; st.price = this._priceFor('', null); }
    }
  };

  Calculator.prototype._modelChoices = function () {
    var d = this.data, o = this.opts, st = this.st, out = [];
    if (o.trims && o.trims.length) out = o.trims.map(function (t) { return { modelId: t.key || t.modelId, label: t.label || (d.models[t.modelId] || {}).name || t.modelId }; });
    else if (o.selectModel) {
      Object.keys(d.models).forEach(function (k) { out.push({ modelId: k, label: d.models[k].name }); });
      Object.keys(d.lineup || {}).forEach(function (k) { if (d.lineup[k].status !== 'listed') out.push({ modelId: k, label: d.lineup[k].label + ' (공식 목록 미등재)' }); });
    } else if (st.lineupKey) out = d.lineup[st.lineupKey].models.map(function (m) { return { modelId: m, label: d.models[m].name }; });
    else return [{ modelId: st.modelId }];
    if (!st.modelId && !st.trimKey) out.unshift({ modelId: '', label: o.selectModel ? '차량 선택' : '트림 선택' });
    return out;
  };

  Calculator.prototype._fillSigungu = function (s, selected) {
    var d = this.data, sgg = this.sggSel;
    var subs = s ? Object.keys(d.regions).filter(function (c) { return d.regions[c].s === s && c !== s; }) : [];
    sgg.innerHTML = '';
    if (!s) { sgg.hidden = true; this.st.region = ''; }
    else if (!subs.length) { sgg.hidden = true; this.st.region = s; } // 광역 단위 지급(서울·인천 등): 하위 선택 생략
    else {
      subs.sort(function (a, b) { return d.regions[a].n.localeCompare(d.regions[b].n, 'ko'); });
      option(sgg, '', '시·군·구 선택');
      subs.forEach(function (c) { option(sgg, c, d.regions[c].n); });
      sgg.hidden = false;
      sgg.value = selected || '';
      this.st.region = sgg.value;
    }
    this._update();
  };

  Calculator.prototype._syncModel = function () {
    var d = this.data, st = this.st, o = this.opts;
    var sv = st.trimKey || st.modelId;
    if (this.modelSel && this.modelSel.value !== sv) this.modelSel.value = sv;
    if (this.modelName) setText(this.modelName, resolveModel(d, st.modelId).name || '차량 정보 없음');
  };

  var MSG = {
    closed: '현재 보조금 신청이 마감되었습니다.',
    'status-unknown': '보조금 신청 가능 여부를 확인해 주세요.',
    'data-old': '최신 보조금 확인이 필요합니다.',
    'data-invalid': '최신 보조금 확인이 필요합니다.',
    unlisted: '공식 보조금 목록에 등재되지 않아 보조금이 미확정입니다.',
    unknown: '공식 보조금 목록에 등재되지 않아 보조금이 미확정입니다.',
    'need-model': '트림을 선택하면 보조금이 계산됩니다.',
    'no-region': '거주 지역을 선택하면 보조금이 계산됩니다.',
    'region-missing': '선택한 지역의 보조금 데이터가 수집되지 않았습니다.',
    'model-missing': '선택한 지역에서 이 차량의 보조금 데이터가 수집되지 않았습니다.',
    'amount-null': '공식 보조금이 확정되지 않아 합계와 예상 차량가격을 산출하지 않습니다.'
  };

  // 조건 체크 목록: 해당 연도 필수 조건 + (검증된 경우) 선택 지역의 추가 조건. 목록이 바뀔 때만 다시 그린다.
  Calculator.prototype._renderConditions = function () {
    var self = this, cv = self.data.conversion, code = self.st.region;
    var ok = cv && cv.year === self.data.year && Array.isArray(cv.required) && cv.required.length;
    var reg = ok && code && cv.regions && cv.regions[code];
    var list = ok ? cv.required.concat(reg && reg.status === 'verified' && reg.extras ? reg.extras : []) : [];
    var sig = ok ? list.map(function (c) { return c.id; }).join('|') : '-';
    if (sig === self._condSig) return;
    self._condSig = sig;
    var box = self.condList; box.innerHTML = '';
    if (!list.length) { box.appendChild(h('p', 'evs-fine', self.data.year + '년 전환지원금 지급 조건이 확정되지 않아 합산하지 않습니다.')); return; }
    box.appendChild(h('p', 'evs-cond-h', '기존 차량이 아래 조건에 모두 해당하나요?'));
    list.forEach(function (c) {
      var lb = h('label', 'evs-check'), cb = h('input');
      cb.type = 'checkbox'; cb.checked = self.st.answers[c.id] === true;
      cb.addEventListener('change', function () { self.st.answers[c.id] = cb.checked; self._update(); });
      lb.appendChild(cb); lb.appendChild(h('span', null, c.text)); box.appendChild(lb);
    });
  };

  Calculator.prototype._update = function () {
    if (!this.data) return;
    this._renderConditions();
    var st = this.st, d = this.data, R = this.rowEls, M = this.metaEls;
    var conv = { requested: st.conversion, answers: st.answers };
    var r = this.result = compute(d, st.modelId, st.region, conv, st.price, null, this.opts.staleDays);
    var v = r.verdict, am = r.amounts, cv = r.conversion, notes = [];

    if (this.priceText) setText(this.priceText, st.price ? won(st.price) : '가격 정보 없음');
    setText(R.price.v, st.price ? won(st.price) : '—');
    this.convBtns.forEach(function (c) {
      var on = c[0] === st.conversion;
      c[1].setAttribute('aria-checked', on ? 'true' : 'false');
      c[1].classList.toggle('is-on', on);
    });
    this.condEl.hidden = !st.conversion;

    ['gov', 'local', 'exGov', 'exLocal'].forEach(function (k) {
      var ex = k === 'exGov' || k === 'exLocal', txt = '—';
      if (ex && !cv.requested) txt = '미적용';
      else if (ex && cv.status === 'incomplete') txt = '조건 확인 필요';
      else if (ex && cv.status === 'rules-missing') txt = '미확정';
      else if (ex && cv.status === 'region-unverified') txt = am && am[k] !== null ? '참고 ' + won(am[k]) : '미합산';
      else if (ex && cv.status === 'need-region') txt = '—';
      else if (am) txt = won(am[k]);
      else if (v === 'model-missing') txt = '미수집';
      else if (v === 'unlisted' || v === 'unknown') txt = '미확정';
      setText(R[k].v, txt);
      R[k].row.classList.toggle('is-off', ex && !cv.confirmed);
    });

    var label = '총 예상 보조금', totalTxt = '—';
    if (r.calc) totalTxt = won(r.total);
    else if (r.reference) { label = '기존 공시 지원금'; totalTxt = won(r.referenceTotal); }
    else if (v === 'unlisted' || v === 'unknown') totalTxt = '보조금 미확정';
    else if (v === 'amount-null') totalTxt = '미확정';
    setText(this.totalLabel, label);
    setText(this.totalEl, totalTxt);
    // 예상 차량가격은 신청 가능(계산 가능)할 때만 보여 준다. 마감·미확인·오래된 데이터에서는 영역 자체를 숨긴다.
    this.netBox.hidden = !(r.calc || v === 'no-region' || v === 'need-model');
    setText(this.netEl, r.calc ? (r.netPrice != null ? won(r.netPrice) : (this.opts.editablePrice ? '가격 입력 필요' : '가격 정보 없음')) : '—');
    this.el.classList.toggle('is-muted', !r.calc);

    if (v === 'prev-year') notes.push(d.year + '년 보조금 데이터입니다. 새 연도 보조금은 아직 확정되지 않았습니다.');
    else if (v === 'need-model' && this.opts.selectModel) notes.push('차량을 선택하면 보조금이 계산됩니다.');
    else if (MSG[v]) notes.push(MSG[v]);
    if (r.reference) notes.push('표시된 금액은 기존 공시 금액이며 지급을 보장하지 않습니다.');
    if (cv.status === 'incomplete') notes.push('전환지원금은 조건을 모두 확인하면 검토됩니다.');
    else if (cv.status === 'region-unverified') notes.push('관할 지자체의 추가 지급 조건이 확인되지 않아 전환지원금은 합산하지 않았습니다.');
    else if (cv.status === 'rules-missing') notes.push(d.year + '년 전환지원금 지급 조건이 확정되지 않아 합산하지 않았습니다.');
    if (cv.confirmed && cv.excluded.length) notes.push('전환지원금 ' + cv.excluded.join('·') + '은(는) 미확정이라 확정된 금액만 반영했습니다.');
    setText(this.noteEl, notes.join(' '));
    this.noteEl.hidden = !notes.length;

    var pay = r.pay, vd = r.validity;
    setText(M.pay.v, pay ? pay.label + (pay.deadline && pay.code !== 'unknown' ? ' (' + fmtDate(pay.deadline) + ')' : '') : '—');
    setText(M.remain.v, pay && pay.remain != null ? pay.remain.toLocaleString('ko-KR') + '대 (참고)' : (pay ? '공식 자료 없음' : '—'));
    setText(M.upd.v, vd.state === 'prev-year' ? d.year + '년 기준 데이터' : vd.state === 'invalid' ? '수집일 확인 불가'
      : fmtDate(vd.capturedAt) + (vd.state === 'old' ? ' · ' + vd.ageDays + '일 경과' : ''));
    M.upd.row.classList.toggle('is-warn', vd.state !== 'fresh');

    this._emit();
  };

  // 상담 연동용 상태. 신청 가능(applicable)일 때만 보조금·예상가격을 담고, 그 외에는 null 이다.
  // 마감·미확인·오래된 데이터의 공시 금액은 referenceSubsidy(참고용, 지급 보장 아님)로만 전달한다.
  Calculator.prototype.getState = function () {
    var r = this.result || {}, st = this.st, d = this.data || {}, cv = r.conversion || {}, am = r.amounts || {}, vd = r.validity || {};
    var ok = !!r.calc, ex = ok && cv.confirmed;
    return {
      modelId: st.modelId.indexOf(UNLISTED) === 0 ? null : st.modelId, trimKey: st.trimKey || null, modelName: r.model ? r.model.name : null, modelState: r.model ? r.model.state : null,
      vehiclePrice: st.price, region: r.region || null,
      verdict: r.verdict || 'loading', applicable: ok,
      conversion: { requested: !!cv.requested, status: cv.status || 'off', applied: ex, missing: cv.missing || [],
        answers: JSON.parse(JSON.stringify(st.answers)), ruleYear: d.conversion ? d.conversion.year : null },
      gov: ok ? am.gov : null, local: ok ? am.local : null,
      exGov: ex ? am.exGov : null, exLocal: ex ? am.exLocal : null,
      generalSubsidy: ok ? r.general : null, totalSubsidy: ok ? r.total : null, estimatedPrice: ok ? r.netPrice : null,
      referenceSubsidy: r.reference ? r.referenceTotal : null,
      payStatus: r.pay ? r.pay.label : null, remain: r.pay ? r.pay.remain : null,
      data: { year: d.year || null, validity: vd.state || null, ageDays: vd.ageDays == null ? null : vd.ageDays,
        capturedAt: vd.capturedAt ? vd.capturedAt.toISOString() : null, generatedAt: d.generatedAt || d.updatedAt || null }
    };
  };

  Calculator.prototype._emit = function () {
    var s = this.getState();
    if (typeof this.opts.onChange === 'function') { try { this.opts.onChange(s); } catch (e) { console.error(e); } }
    var ev;
    try { ev = new CustomEvent('evsubsidy:change', { detail: s, bubbles: true }); } catch (e) { return; }
    this.root.dispatchEvent(ev);
  };

  Calculator.prototype.setRegion = function (code) {
    if (!this.data) { this.st.region = code; return; }
    var r = this.data.regions[code];
    this.sidoSel.value = r ? r.s : '';
    this._fillSigungu(r ? r.s : '', code);
  };
  // 차량(트림) 변경 시 이전 모델의 가격은 이어받지 않는다. 가격은 trims/prices 값, 없으면 비운다.
  Calculator.prototype.setModel = function (id, fromUi) {
    var o = this.opts, t = this._trim(id);
    if (t && t.key) { this.st.trimKey = t.key; this.st.modelId = trimModel(t); }
    else { this.st.trimKey = ''; this.st.modelId = id; }
    this.st.price = this._priceFor(id, id && id === o.modelId ? +o.vehiclePrice : null);
    if (this.priceIn) this.priceIn.value = this.st.price ? this.st.price.toLocaleString('ko-KR') : '';
    if (this.data && !fromUi) this._syncModel();
    this._update();
  };
  Calculator.prototype.setPrice = function (n) {
    n = +n; this.st.price = isNum(n) && n > 0 ? n : null;
    if (this.priceIn) this.priceIn.value = this.st.price ? this.st.price.toLocaleString('ko-KR') : '';
    this._update();
  };
  Calculator.prototype.setConversion = function (on) { this.st.conversion = !!on; this._update(); };
  Calculator.prototype.setAnswer = function (id, yes) { this.st.answers[id] = yes === true; this._condSig = null; this._update(); };
  Calculator.prototype.destroy = function () {
    this.destroyed = true;
    if (this.root.__evs === this) delete this.root.__evs;
    this.root.innerHTML = '';
  };

  function init(opts) { return new Calculator(opts || {}); }

  global.EVSubsidy = { init: init, compute: compute, loadData: loadData, provideData: provideData, version: VERSION };
  if (!global.initEVSubsidy) global.initEVSubsidy = init;
})(typeof window !== 'undefined' ? window : this);
