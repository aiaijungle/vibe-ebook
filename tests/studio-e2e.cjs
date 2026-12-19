// 브라우저 E2E: studio/index.html 을 띄우고 Supabase·함수 응답을 가짜로 바꿔 주요 흐름을 확인한다.
// 실행: node tests/studio-e2e.cjs [스크린샷폴더]
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.argv[2] || null;

async function catalog() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cat-')), 's.mjs');
  execFileSync('npx', ['-y', 'esbuild@0.24.0', path.join(ROOT, 'supabase/functions/studio/index.ts'), '--format=esm', '--log-level=error', '--outfile=' + out]);
  let h; globalThis.Deno = { env: { get: (k) => ({ FAL_KEY: 'x', STUDIO_DEV_ORIGINS: 'http://localhost:8000' })[k] ?? '' }, serve: (f) => { h = f; } };
  await import(out);
  const res = await h(new Request('https://x/', { headers: { origin: 'http://localhost:8000' } }));
  const cat = await res.json();
  if (!Array.isArray(cat.models)) throw new Error('catalog unavailable: ' + JSON.stringify(cat));
  return cat;
}

(async () => {
  const CAT = await catalog();
  const srv = spawn('python3', ['-m', 'http.server', '8000', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  process.on('exit', () => { try { srv.kill(); } catch (e) { /* 이미 종료 */ } });   // 실패로 끝나도 서버를 남기지 않는다
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = []; let pass = 0;
  const step = async (name, f) => { await f(); pass++; console.log('ok -', name); };

  // 5MB 합성 MP4: 2초 원본 뒤에 표준 'free' 상자를 붙여 크기만 키운다(재생 가능, 조각 3개)
  let PRIV_BIG = null;
  function privBig() { if (PRIV_BIG) return PRIV_BIG; const src = require('fs').readFileSync(require('path').join(__dirname, 'private-2s.mp4')); const n = 5243003 - src.length; const box = Buffer.alloc(n); box.writeUInt32BE(n, 0); box.write('free', 4, 'ascii'); return (PRIV_BIG = Buffer.concat([src, box])); }
  function mock(page, opts = {}) {
    const st = { credits: opts.credits || 50, jobs: [], chars: [], polls: {} };
    // 스크립트 주입 시험: 사용자·외부가 넣을 수 있는 모든 글자 자리에 공격 문구를 넣는다
    const X = '"><img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=9</script>';
    if (opts.priv) {   // 비공개 보관: 결과물은 path만, 주소는 media 액션이 주인에게만 준다
      const at = new Date().toISOString();
      st.jobs = [{ id: 'a1111111-1111-4111-8111-111111111111', kind: 'image', model: 'flux-dev', input: { prompt: '비공개 그림' }, status: 'COMPLETED', output: { type: 'image', path: 'u/a.png' }, cost: 4, created_at: at },
        { id: 'b2222222-2222-4222-8222-222222222222', kind: 'image', model: 'flux-dev', input: { prompt: '저장 실패' }, status: 'COMPLETED', output: { type: 'image', error: 'storage_failed' }, cost: 4, created_at: at }];
    }
    if (opts.privVid) {   // 비공개 결과(서버 v18 계약): 목록에는 버킷·키만, 바이트는 private-media 액션이 주인에게만
      const at = new Date().toISOString();
      st.jobs = [{ id: 'c3333333-3333-4333-8333-333333333333', kind: 'video', model: 'kling', input: { prompt: '비공개 영상' }, status: 'COMPLETED', cost: 40, created_at: at,
        output: { bucket: 'studio-private-media', object_key: 'results/u1/c3333333-3333-4333-8333-333333333333.mp4', type: 'video' } }];
    }
    if (opts.saving) {   // 공급사는 끝났지만 서버가 비공개 저장소로 옮기는 중
      const at = new Date().toISOString();
      st.jobs = [{ id: 'd4444444-4444-4444-8444-444444444444', kind: 'video', model: 'kling', input: { prompt: '저장 중 영상' }, status: 'IN_PROGRESS', delivery: 'saving', cost: 40, created_at: at },
        { id: 'e5555555-5555-4555-8555-555555555555', kind: 'video', model: 'kling', input: { prompt: '만드는 중 영상' }, status: 'IN_PROGRESS', cost: 40, created_at: at }];
    }
    if (opts.xss) {
      const at = new Date().toISOString();
      st.jobs = [{ id: crypto.randomUUID(), kind: 'image', model: X, input: { prompt: X, aspect: X }, status: 'FAILED', error: X, cost: 1, refunded: true, created_at: at },
        { id: crypto.randomUUID(), kind: 'image', model: 'flux-dev', input: { prompt: X }, status: 'COMPLETED', output: { type: 'image', url: 'javascript:window.__xss=7' }, cost: 4, created_at: at },
        { id: crypto.randomUUID(), kind: 'video', model: 'kling', input: { prompt: X }, status: 'COMPLETED', output: { type: X, url: 'https://x.test/"onerror="window.__xss=5' }, cost: 4, created_at: at }];
      st.chars = [{ id: crypto.randomUUID(), name: X, description: X, prompt: X, image_url: 'https://x.test/a.png"onerror="window.__xss=6' }];
      st.keys = [{ id: crypto.randomUUID(), name: X, prefix: X, created_at: at, last_used_at: at }];
      st.X = X;
    }
    page.on('pageerror', (e) => errors.push(e.message));
    // 보안 규칙(CSP)에 막힌 요청이 있으면 실패로 본다 (결제·폰트·저장소 주소가 빠졌는지 확인)
    page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push('CSP: ' + m.text().slice(0, 200)); });
    page.route('**/www.paypal.com/**', (r) => r.abort());
    // 가짜 토스 SDK: 결제창 요청을 기록. cancel 모드면 사용자가 창을 닫은 것처럼 거절, 아니면 결제창에 머무름
    page.route('https://js.tosspayments.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body:
      'window.TossPayments=function(k){return {payment:function(o){return {requestPayment:function(a){window.__tossReq=(window.__tossReq||[]).concat([a]);return window.__tossMode==="cancel"?Promise.reject({code:"USER_CANCEL"}):new Promise(function(){});}};}};};' }));
    // 가짜 Turnstile: render 하면 바로 토큰을 주고, reset 하면 새 토큰을 준다
    page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body:
      'window.__ts={n:0,renders:0};window.turnstile={render:function(el,o){window.__ts.renders++;window.__ts.cb=o.callback;setTimeout(function(){o.callback("tok-"+(++window.__ts.n));},10);return "w1";},reset:function(){setTimeout(function(){window.__ts.cb("tok-"+(++window.__ts.n));},10);}};' }));
    page.route('https://hzobwciaqtbfaxxvcots.supabase.co/**', async (r) => {
      const u = new URL(r.request().url()), m = r.request().method(), body = (() => { try { return r.request().postData() ? JSON.parse(r.request().postData()) : null; } catch (e) { return null; } })();
      const J = (d, s = 200) => r.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(d) });
      const p = u.pathname;
      if (p === '/functions/v1/studio' && m === 'GET' && u.searchParams.get('share')) { st.privShare = (st.privShare || 0) + 1; return u.searchParams.get('share') === 'priv123456' && !opts.shareOff ? J({ ok: true, url: 'http://127.0.0.1:8000/tests/priv.png?token=t600' }) : J({ ok: false }, 404); }
      if (p === '/functions/v1/studio' && m === 'GET') return opts.catFail ? J({ error: 'unavailable' }, 503) : J({ ...CAT, ...(opts.framing ? { models: CAT.models.map((mm) => mm.id === 'seedance-fast' ? { ...mm, imageFraming: ['explicit_9_16'] } : mm) } : {}), ...(opts.planModels ? { planModels: opts.planModels } : {}), ...(opts.planReqId ? { planRequestId: true } : {}), ...(opts.dLlm ? { directorLlm: opts.dLlm } : {}), ...(opts.dVoices ? { directorVoices: opts.dVoices } : {}), ...(opts.dVoiceSel ? { directorVoiceSelect: true } : {}), ...(opts.captcha ? { captchaSiteKey: '0x4AAAAtest' } : {}), ...(opts.rday !== undefined ? { rhemasDay: opts.rday } : {}) });
      if (p === '/functions/v1/studio-voice') { st.voice = JSON.parse(r.request().postData() || '{}'); (st.voices = st.voices || []).push(st.voice.audio); if (st.voiceErr) return J({ error: st.voiceErr }, 400); if (st.voiceFail) { st.voiceFail--; return J({ error: 'transcribe_failed' }, 502); } return J({ text: '빵집 소금빵 광고' }); }
      if (p === '/functions/v1/studio-pay' && m === 'GET' && opts.payFail && (st.payFailed = (st.payFailed || 0) + 1) <= opts.payFail) return J({ error: 'fail' }, 500);
      if (p === '/functions/v1/studio-pay' && m === 'GET') return J({ packages: [{ id: 'starter', credits: 300, price: { USD: '5.00', KRW: '8900', JPY: '750' } }, { id: 'creator', credits: 1000, price: { USD: '15.00', KRW: '25900', JPY: '2200' }, badge: 'popular' }],
        plans: [{ id: 'monthly-basic', interval: 'month', credits: 600, price: { USD: '9.00', JPY: '1300' } }, { id: 'monthly-pro', interval: 'month', credits: 2000, price: { USD: '25.00', JPY: '3600' }, badge: 'popular' },
          { id: 'yearly-basic', interval: 'year', credits: 6500, price: { USD: '90.00', JPY: '13000' } }, { id: 'yearly-pro', interval: 'year', credits: 21000, price: { USD: '240.00', JPY: '36000' }, badge: 'best' }],
        methods: opts.payOff ? { paypal: false, toss: false, stripe: false } : opts.tossOnly ? { paypal: false, toss: true, stripe: false } : opts.paypalOnly ? { paypal: true, toss: false, stripe: false } : { paypal: false, toss: true, stripe: true }, paypalClientId: opts.paypalOnly ? 'pp-client' : null, tossClientKey: 'test_ck', ...(opts.tossNoList ? {} : { tossPackageIds: opts.tossIds || ['starter', 'creator'] }), ...(st.ppPricing ? { paypalPricing: st.ppPricing } : {}) });
      if (p === '/functions/v1/studio-pay') {
        st.payCalls = (st.payCalls || []).concat([body]);
        if (body.action === 'stripe-checkout') return J({ url: 'http://127.0.0.1:8000/studio/?lang=' + body.lang + '#/credits?stripe=cs_test_returnedsession' });
        if (body.action === 'toss-confirm') { st.tossConfirms = (st.tossConfirms || 0) + 1;
          const f = (opts.tossFail || [])[st.tossConfirms - 1]; if (f) return J({ error: f[1] }, f[0]);
          st.credits += 300; return J({ ok: true, credits: 300, balance: st.credits }); }
        if (body.action === 'toss-create') { st.tossOrder = 'vs' + String(st.payCalls.length).padStart(32, '0'); if (opts.tossCreateDelay) await new Promise((z) => setTimeout(z, opts.tossCreateDelay));
          return J({ orderId: st.tossOrder, amount: 8900, orderName: 'Starter', customerKey: 'ck_u1' }); }
        if (body.action === 'stripe-confirm') { st.credits += 1000; return J({ ok: true, credits: 1000, balance: st.credits }); }
        if (body.action === 'paypal-sub-plan') { if (st.subPlan409) { st.subPlan409--; return J({ error: 'currency_mismatch' }, 409); } return J({ paypalPlanId: 'P-PLAN1', customId: 'u1' }); }
        if (body.action === 'paypal-create') { if (st.create409) { st.create409--; return J({ error: 'currency_mismatch' }, 409); } return J({ orderId: 'PP-ORDER1' }); }
        if (body.action === 'paypal-capture') { if (st.capPending) return J({ ok: true, settled: false, credits: 0 }); st.credits += 1000; return J({ ok: true, credits: 1000, balance: st.credits }); }
        if (body.action === 'paypal-sub-confirm') return J({ ok: true, subscription: true, status: st.subStatus || 'ACTIVE', settled: !!st.subSettled, credits: st.subSettled ? 700 : 0, balance: st.credits });
      }
      if (p === '/functions/v1/studio') {
        if (body.action === 'private-media') { st.pm = (st.pm || 0) + 1; st.pmAuth = r.request().headers().authorization;
          if (opts.privDeny) return J({ error: 'not_found' }, 404);
          if (opts.privRange) {   // R-05 v20 계약 흉내: Range는 bytes=a-b, 최대 2MiB, 206 + Content-Range. 잘못된 범위 400, 끝 넘음 416
            const rg = r.request().headers().range; (st.ranges = st.ranges || []).push(rg || null); const B = privBig();
            if (st.loggedOut) return J({ error: 'login_required' }, 401);
            if (!rg) return r.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'cache-control': 'private, no-store' }, body: B });
            const m = /^bytes=(\d+)-(\d+)$/.exec(rg); if (!m || +m[2] < +m[1] || +m[2] - +m[1] + 1 > 2097152) return J({ error: 'invalid_range' }, 400);
            if (+m[1] >= B.length) return J({ error: 'range_outside_file' }, 416);
            const a = +m[1], b = Math.min(+m[2], B.length - 1);
            if (opts.privSlow && st.ranges.length > 1) await new Promise((ok) => setTimeout(ok, 800));
            return r.fulfill({ status: 206, contentType: 'video/mp4', headers: { 'content-range': 'bytes ' + a + '-' + b + '/' + B.length, 'cache-control': 'private, no-store', 'access-control-expose-headers': 'Content-Range' }, body: B.subarray(a, b + 1) }); }
          return r.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'cache-control': 'private, no-store' }, body: require('fs').readFileSync(require('path').join(__dirname, 'private-2s.mp4')) }); }
        if (body.action === 'media') { st.media = (st.media || []).concat([body.ids]); return J({ urls: Object.fromEntries(body.ids.filter((i) => i.startsWith('a1')).map((i) => [i, 'http://127.0.0.1:8000/tests/priv.png?token=t3600'])) }); }
        if (body.action === 'generate' && opts.genPaused) { st.genCalls = (st.genCalls || 0) + 1; return J({ error: 'private_intake_paused' }, 503); }
        if (body.action === 'generate') {
          const mdl = CAT.models.find((x) => x.id === body.model);
          const cost = mdl.perSecond ? mdl.credits * Number(body.params.duration) : mdl.credits;
          if (cost > st.credits) return J({ error: 'insufficient_credits' }, 402);
          st.credits -= cost;
          const job = { id: crypto.randomUUID(), kind: mdl.kind, model: body.model, input: { ...body.params, image: body.params.image ? '(업로드)' : undefined }, status: 'IN_QUEUE', cost, created_at: new Date().toISOString() };
          st.jobs.unshift(job); st.lastGenerate = body; return J({ job, balance: st.credits });
        }
        if (body.action === 'status' && opts.saving) return J({ jobs: st.jobs.filter((j) => body.ids.includes(j.id)) });
        if (body.action === 'status') return J({ jobs: body.ids.map((id) => { const j = st.jobs.find((x) => x.id === id); st.polls[id] = (st.polls[id] || 0) + 1;
          if (st.polls[id] >= 1) { j.status = 'COMPLETED'; j.output = { type: j.kind === 'video' ? 'video' : j.kind === 'audio' ? 'audio' : 'image', url: j.kind === 'video' ? 'http://127.0.0.1:8000/tests/none.mp4' : 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#345"/><text x="20" y="110" fill="#fff" font-size="24">result</text></svg>') }; }
          return j; }) });
        if (body.action === 'plan-status') { st.statusCalls = (st.statusCalls || 0) + 1; st.statusBody = body; if (opts.statusMode === 'unsupported') return J({ error: 'invalid_request' }, 400); if (opts.statusMode === '404') return J({ error: 'not_found' }, 404); if (body.requestId) return J({ error: 'invalid_plan_request_id_field' }, 400); const done = (st.planStore || {})[body.request_id]; if (opts.statusMode === 'db') { if (opts.pendingOnce && st.statusCalls === 1) return J({ state: 'processing' }); return J(done ? { state: 'completed', result: done } : { state: 'not_found' }); } return J(done ? { status: 'done', ...done } : { status: 'none' }); }
        // 견적 경로(시황 director-llm 계약의 목): 견적은 차감 0, 만들기는 quote_id·max_credits·request_id가 맞을 때만
        if (body.action === 'director-llm-quote') { (st.dq = st.dq || []).push(body); const price = opts.dqPrice ? opts.dqPrice(st.dq.length) : 4; if (opts.dqErr) return J({ error: opts.dqErr }, 409); return J({ quote_id: 'q-' + st.dq.length, model_id: body.modelId, credits: price, expires_at: new Date(Date.now() + 600000).toISOString(), charged_credits: 0 }); }
        if (body.action === 'director-llm-plan') { st.dpBody = body; st.dplans = (st.dplans || 0) + 1; const lq = st.dq[st.dq.length - 1]; const price = opts.dqPrice ? opts.dqPrice(st.dq.length) : 4;
          if (body.quote_id !== 'q-' + st.dq.length || (opts.dpChanged && st.dplans === 1)) return J({ error: 'quote_changed' }, 409); if (price > body.max_credits) return J({ error: 'credit_cap_exceeded', credits: price }, 409);
          const res = { plan: { title: '견적 콘티', scenes: Array.from({ length: body.scenes }, (_, i) => ({ visual: 'q shot ' + (i + 1), line: '대사', text: '' })) }, model_id: body.modelId, model_observed: body.modelId, cost: price };
          st.credits -= price; if (opts.dp202 && st.dplans === 1) { (st.dStore = st.dStore || {})[body.request_id] = { result: res, balance: st.credits }; return J({ state: lq && opts.dpRecon ? 'reconciliation_required' : 'processing', request_id: body.request_id }, 202); }
          return J({ result: res, balance: st.credits }); }
        if (body.action === 'director-llm-status') { st.dsBody = body; st.dsCalls = (st.dsCalls || 0) + 1; const v = (st.dStore || {})[body.request_id]; if (opts.dpRecon && st.dsCalls === 1) return J({ state: 'reconciliation_required', request_id: body.request_id }, 202); return v ? J(v) : J({ error: 'request_not_found' }, 404); }
        if (body.action === 'plan') { st.planBody = body; st.plans = (st.plans || 0) + 1; if (opts.planErr) return J({ error: opts.planErr }, 400); if (body.requestId) return J({ error: 'invalid_plan_request_id_field' }, 400); if (body.llm && (opts.planGone || []).includes(body.llm)) return J({ error: 'plan_model_unavailable' }, 409); const pm = (opts.planModels || []).find((m) => m.id === body.llm); const cost = pm ? pm.credits : 1; st.credits -= cost; if (opts.planLost && st.plans <= opts.planLost) { (st.planStore = st.planStore || {})[body.request_id] = { llm: body.llm || 'mock/default', cost, balance: st.credits, plan: { title: '끊긴 뒤 복구', scenes: [{ visual: 'kept 1', line: '대사', text: '' }, { visual: 'kept 2', line: '대사', text: '' }] } }; return r.fulfill({ status: 502, body: 'Bad Gateway' }); } return J({ llm: body.llm || 'mock/default', cost, plan: { title: 'AI 제목', music: 'calm', scenes: Array.from({ length: body.scenes }, (_, i) => ({ visual: 'shot ' + (i + 1), line: '대사 ' + (i + 1), text: '' })) }, balance: st.credits }); }
        if (body.action === 'upload') { st.uploads = (st.uploads || 0) + 1; assert(/^data:image\/jpeg;base64,/.test(body.data)); return J({ url: 'https://hzobwciaqtbfaxxvcots.supabase.co/storage/v1/object/public/studio-outputs/uploads/u1/s' + st.uploads + '.jpg' }); }
        if (body.action === 'delete' || body.action === 'restore') { st.lastAction = body.action; return J({ job: { id: body.id } }); }
        if (body.action === 'admin-check') return J({ admin: !!opts.admin });
        if (body.action === 'direct-preview') {
          st.dirBodies = (st.dirBodies || []).concat([body]);
          const ds = opts.dirState || 'review';
          if (ds === 'error') return J({ error: 'server_error', code: 'server_error' }, 500);
          if (ds === 'slow') await new Promise((r) => setTimeout(r, 600));
          if (ds === 'manual') return J({ state: 'manual', original: body.idea });
          if (ds === 'unavailable') return J({ state: 'unavailable' });
          if (ds === 'invalid-input') return J({ state: 'invalid-input' });
          const n = body.shots || 1;
          return J({ state: 'review', original: body.idea, mode: body.mode, locked: ['병 모양', '라벨 문구'], shots: Array.from({ length: n }, (_, i) => ({ action: '장면 ' + (i + 1) + ' 아주 긴 설명이 모바일에서도 잘리지 않는지 확인합니다', camera: '천천히 돌리 인', light: '측면 역광' })), prompt: body.idea + '\nShot: 장면 1' });
        }
        if (body.action === 'admin-owner-settlement') { st.settleCalls = (st.settleCalls || []).concat([body.days]);
          if (!opts.owner) return J({ error: 'forbidden' }, 403); if (!opts.settle) return J({ error: 'invalid_request' }, 400);
          if (opts.settle === 'empty') return J({ settlement: { as_of: '2026-12-07T03:00:00Z', days: body.days, env: 'sandbox', providers: [] } });
          return J({ settlement: { as_of: '2026-12-07T03:00:00Z', days: body.days, env: 'sandbox', providers: [
            { provider: 'paypal', currency: 'USD', gross: 120, refunds: 15, fees: 6.18, net: 98.82, payouts: { transferred: 80, pending: 18.82, last: [{ date: '2026-12-05', amount: 80, status: 'COMPLETED' }] }, orders: { completed: 12, refunded: 1 }, unmatched: 0, rows: [
              { order_id: 'pp:8DE73622N1745201Y', txn_id: '8DE73622N1745201Y', kind: 'subscription', status: 'approved', paid_at: '2026-12-01T01:00:00Z', settled_at: '2026-12-02T01:00:00Z', deposited_at: null, amount: 12, fee: 0.77, net: 11.23, credits_applied: true, mismatch: null },
              { order_id: 'pp:5TY05013RG002845M', txn_id: '5TY05013RG002845M', kind: 'topup', status: 'disputed', paid_at: '2026-12-03T01:00:00Z', settled_at: null, deposited_at: null, amount: 15, fee: null, net: null, credits_applied: false, mismatch: 'credits not granted for a completed capture' }] },
            { provider: 'toss', currency: 'KRW', gross: 89000, refunds: 8900, fees: null, net: 75000, payouts: null, orders: { completed: 10, refunded: 1 }, unmatched: 2 }] } }); }
        if (body.action === 'admin-owner-funnel') {
          st.ownerCalls = (st.ownerCalls || []).concat([body.days]);
          if (!opts.owner) return J({ error: 'forbidden' }, 403);
          const hrs = Array(24).fill(0); hrs[10] = 3; hrs[21] = 1;
          if (opts.xss) return J({ funnel: { days: 7, as_of: X, signups: 2, sources: [{ source: X, signups: 1 }], signup_hours_kst: hrs } });
          const k = body.days, z = k === 1;
          return J({ funnel: { days: k, as_of: '2026-12-06T05:00:00Z', signups: z ? 0 : 4, free_credit_recipients: z ? 0 : 4, first_video_users: z ? 0 : 1, video_submissions: z ? 0 : 2, video_successes: z ? 0 : 1,
            signup_hours_kst: z ? Array(24).fill(0) : hrs, sources: z ? [] : [{ source: '(direct/unknown)', signups: 3 }, { source: 'instagram', signups: 1 }], visits: null, country: null, age: null, live_payments: null, refunds: null, cost: null } });
        }
        if (body.action === 'admin-stats' && opts.xss) return J({ stats: { users: X, jobs_24h: X, by_model_7d: { [X]: 4 }, payments_30d: { [X]: X } }, failed: [{ id: X, user_id: X, model: X, error: X, created_at: X }] });
        if (body.action === 'admin-stats') return J({ stats: { users: 3, jobs_24h: 5, by_model_7d: { 'flux-dev': 4, kling: 1 }, payments_30d: { KRW: 19900 } }, failed: [] });
        if (body.action === 'apikey-create') { const k = { id: crypto.randomUUID(), name: body.name, prefix: 'vs_abcdef1', created_at: new Date().toISOString() }; st.keys = (st.keys || []).concat([k]); return J({ ...k, key: 'vs_' + 'a'.repeat(40) }); }
      }
      if (p === '/rest/v1/rpc/studio_share_job') { st.shareCalls = (st.shareCalls || []).concat([body]); return J(body.p_on ? { ok: true, on: true, share_id: 'abc1234567', prompt: !!body.p_prompt } : { ok: true, on: false, share_id: 'abc1234567' }); }
      if (p === '/rest/v1/rpc/studio_share_get') { st.shareGet = (st.shareGet || 0) + 1; return J(body.p_id === 'priv123456' ? { ok: true, kind: 'image', url: null, model: 'flux-dev', prompt: '비공개 공유', views: 1 } : body.p_id === 'abc1234567' ? { ok: true, kind: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4', model: 'kling', prompt: '노을 지는 바다 위 고래', aspect: '9:16', views: 12, ref: 'friend01', mine: !!opts.shareMine } : { ok: false }); }
      // 고객 문의
      if (p === '/rest/v1/rpc/studio_kb_search') { st.kbq = (st.kbq || []).concat([body]); const T = opts.xss ? X : null;
        return J(body.p_q && /zzz/.test(body.p_q) ? [] : [{ slug: 'failed-refund', lang: 'ko', category: 'generation', question: T || '만들기가 실패했는데 크레딧은요?', answer: T || '실패한 작업의 크레딧은 자동으로 돌려드려요.', escalate: false, score: 9 },
          { slug: 'save', lang: 'ko', category: 'share', question: '만든 영상을 휴대폰에 저장하려면?', answer: '저장 버튼을 누르세요.', escalate: false, score: 3 }]); }
      if (p === '/rest/v1/rpc/studio_ticket_create') { st.tCreate = body; if (opts.ticketsFull) return J({ ok: false, reason: 'too_many_open' });
        st.tickets = [{ id: '11111111-2222-3333-4444-555555555555', no: 7, status: 'open', subject: body.p_body.slice(0, 60), helpful: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          studio_ticket_messages: [{ id: 1, author: 'user', body: body.p_body, created_at: new Date().toISOString() }] }];
        return J({ ok: true, id: st.tickets[0].id, no: 7 }); }
      if (p === '/functions/v1/studio-support') { st.aiCalls = (st.aiCalls || []).concat([body]); const tk = (st.tickets || [])[0];
        if (tk && tk.status === 'open') { tk.status = 'ai_answered'; tk.studio_ticket_messages.push({ id: tk.studio_ticket_messages.length + 1, author: 'ai', body: opts.xss ? X : '실패한 작업의 크레딧 40은 이미 자동으로 돌아갔어요.', created_at: new Date().toISOString() }); }
        return J({ status: tk ? tk.status : 'open' }); }
      if (p === '/rest/v1/studio_tickets') return J(opts.xss ? [{ id: 'x1', no: X, status: X, subject: X, helpful: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        studio_ticket_messages: [{ id: 1, author: X, body: X, created_at: new Date().toISOString() }, { id: 2, author: 'agent', body: X, created_at: new Date().toISOString() }] }] : (st.tickets || []));
      if (p === '/rest/v1/rpc/studio_ticket_rate') { st.rate = body; const tk = st.tickets[0]; tk.helpful = body.p_helpful; tk.status = body.p_helpful ? 'resolved' : 'waiting_human';
        if (!body.p_helpful) tk.studio_ticket_messages.push({ id: 99, author: 'system', body: 'escalated:unhelpful', created_at: new Date().toISOString() }); return J({ ok: true, status: tk.status }); }
      if (p === '/rest/v1/rpc/studio_ticket_reply') { st.reply = body; const tk = st.tickets[0]; tk.studio_ticket_messages.push({ id: 100, author: 'user', body: body.p_body, created_at: new Date().toISOString() }); return J({ ok: true }); }
      if (p === '/rest/v1/rpc/studio_admin_tickets') return J([{ id: 'a1b2c3d4-0000-0000-0000-000000000001', no: opts.xss ? X : 3, status: 'waiting_human', category: 'refund', priority: 'high', lang: 'ko', subject: opts.xss ? X : '결제 환불 요청', email: 'x@y.z', last_at: new Date().toISOString() }]);
      if (p === '/rest/v1/rpc/studio_admin_ticket') return J({ ticket: { no: 3, subject: opts.xss ? X : '결제 환불 요청' }, email: opts.xss ? X : 'x@y.z', account: { credits: 280, paying: true },
        jobs: [{ status: 'FAILED', refunded: true }], payments: [{ provider: 'toss', amount: '8900', currency: 'KRW', status: 'COMPLETED', days_ago: 1 }],
        thread: [{ id: 1, author: 'user', body: opts.xss ? X : '어제 결제한 거 환불해 주세요', internal: false, at: new Date().toISOString() },
          { id: 2, author: 'ai', body: opts.xss ? X : '결제일로부터 7일 안이고 쓰지 않았다면 전액 환불돼요.', internal: true, meta: { why: ['rule:refund'], confidence: 0.9 }, at: new Date().toISOString() }] });
      if (p === '/rest/v1/rpc/studio_admin_ticket_reply') { st.adminReply = body; return J({ ok: true }); }
      if (p === '/rest/v1/rpc/studio_my_ref') return J({ code: 'abc1234', joined: 0, paid: 0, earned: 0, pct: 15, cap: 10, bonus: 10 });
      if (p === '/rest/v1/rpc/studio_gift_create') { st.giftCreate = body; if (body.p_credits > 0 && !opts.paid) return J({ ok: false, reason: 'need_purchase' }); st.credits -= body.p_credits; return J({ ok: true, code: 'g1a2b3c4d5', balance: st.credits }); }
      if (p === '/rest/v1/rpc/studio_gift_mine') return J(st.giftCreate ? [{ code: 'g1a2b3c4d5', kind: st.giftCreate.p_kind, credits: st.giftCreate.p_credits, to: st.giftCreate.p_to, redeemed: false, canceled: false }] : []);
      if (p === '/rest/v1/rpc/studio_gift_get' && opts.xss) return J({ ok: true, kind: 'owner', credits: 20, to: X, from: X, message: X, media_url: 'javascript:window.__xss=8' });
      if (p === '/rest/v1/rpc/studio_gift_get') return J(body.p_code === 'g1a2b3c4d5' ? { ok: true, kind: 'owner', credits: 20, to: '골목카페 사장님', from: '단골 지훈', message: '사장님 선물이에요', media_url: 'http://127.0.0.1:8000/tests/none.mp4', media_type: 'video', redeemed: !!st.redeemed, expired: false, mine: false } : { ok: false, reason: 'not_found' });
      if (p === '/rest/v1/rpc/studio_gift_redeem') { st.redeemed = body.p_code; st.credits += 20; return J({ ok: true, credits: 20, balance: st.credits, ref_bonus: 10 }); }
      if (p === '/rest/v1/rpc/studio_set_marketing') { st.mkt = body; return J({ on: body.p_on, at: '2026-12-03T01:02:03Z' }); }
      if (p === '/rest/v1/rpc/studio_set_source') { st.src = body; return r.fulfill({ status: 204, body: '' }); }
      if (p === '/rest/v1/rpc/studio_admin_sources' && opts.xss) return J([{ source: X, campaign: X, signups: X, paying: X }]);
      if (p === '/rest/v1/rpc/studio_admin_marketing' && opts.xss) return J([{ email: X, opted_at: X, source: { utm_source: X } }]);
      if (p === '/rest/v1/rpc/studio_admin_sources') return J([{ source: 'instagram', campaign: 'dec', signups: 5, paying: 1 }]);
      if (p === '/rest/v1/rpc/studio_admin_marketing') return J([{ email: 'x@y.z', opted_at: '2026-12-01T00:00:00Z', source: { utm_source: 'instagram' } }]);
      if (p === '/rest/v1/studio_profiles') return J([{ credits: st.credits, created_at: new Date().toISOString(), marketing_opt_in: false, marketing_at: null }]);
      if (p === '/rest/v1/studio_jobs') return J(st.jobs);
      if (p === '/rest/v1/studio_api_keys') return J(st.keys || []);
      if (p === '/rest/v1/studio_subscriptions') return J(opts.subscribed ? [{ plan_id: 'monthly-pro', status: 'active', provider: 'paypal' }] : []);
      if (p.startsWith('/storage/v1/object/rhemas-director-refs-test/')) { const D = opts.dirStore, me = opts.dirUser || 'u1', path = decodeURIComponent(p.slice('/storage/v1/object/rhemas-director-refs-test/'.length));
        const ra = Object.values(D.refs || {}).find((x) => x.path === path); if (!ra || ra.owner !== me || !path.startsWith(me + '/')) return J({ error: 'forbidden' }, 403);
        ra.bytes = (r.request().postDataBuffer() || []).length; ra.type = r.request().headers()['content-type']; return J({ Key: path }); }
      if (p.startsWith('/rest/v1/rpc/rhemas_director_')) {   // 디렉터 1단계 대역 — GPT 테스트 DB 함수와 같은 계약(컷별 revision, PT 오류코드)
        const D = opts.dirStore || (st.dir = st.dir || { boards: {} }), me = opts.dirUser || 'u1', fn = p.slice('/rest/v1/rpc/'.length);
        const E = (code, message, status) => J({ code, message }, status);
        const view = (b) => ({ projectId: b.id, preset: b.preset, brief: b.brief, aspect: '9:16', stage: 'storyboard', shots: b.shots.map((x) => ({ slot: x.no, revision: x.rev, seconds: 5, visual: x.text, subtitle: '' })) });
        if (fn === 'rhemas_director_reserve_ref_v1') { const pb = D.boards[body.p_project];
          if (!pb || pb.owner !== me) return E('PT404', 'project_not_found', 404);
          if (!/^image\/(png|jpeg|webp)$/.test(body.p_mime) || !['character', 'product'].includes(body.p_kind)) return E('PT422', 'invalid_reference', 400);
          D.refs = D.refs || {}; const aid = 'a' + Object.keys(D.refs).length, path = me + '/' + pb.id + '/' + aid + '.png';
          D.refs[aid] = { owner: me, path, state: 'reserved' }; return J({ assetId: aid, bucket: 'rhemas-director-refs-test', objectPath: path, state: 'reserved' }); }
        if (fn === 'rhemas_director_mark_ref_uploaded_v1') { const ra = (D.refs || {})[body.p_asset];
          if (!ra || ra.owner !== me) return E('PT404', 'reference_not_found', 404); if (!ra.bytes) return E('PT409', 'reference_not_uploaded', 409);
          ra.state = 'uploaded'; return J({ assetId: body.p_asset, state: 'uploaded', contentValidated: false }); }
        if (fn === 'rhemas_director_create_v1') {
          const themes = { ad: ['상품을 드러내는 첫 장면', '상품을 사용하는 모습', '제품의 특징을 담은 마무리'], drama: ['인물과 상황 소개', '인물이 마주한 변화', '선택과 여운'], explain: ['핵심 질문', '구체적인 예', '정리'] }[body.p_preset];
          if (!themes || !body.p_brief) return E('PT422', 'invalid_request', 400);
          const dup = Object.values(D.boards).find((b) => b.owner === me && b.req === body.p_request);
          if (dup) return dup.brief === body.p_brief && dup.preset === body.p_preset ? J(dup.id) : E('PT409', 'idempotency_conflict', 409);
          const id = '00000000-0000-4000-8000-00000000000' + (Object.keys(D.boards).length + 1);
          D.boards[id] = { id, req: body.p_request, owner: me, preset: body.p_preset, brief: body.p_brief, shots: themes.map((w, k) => ({ no: k + 1, text: w + ': ' + body.p_brief, rev: 1 })) };
          D.last = id; return J(id); }
        const b = D.boards[body.p_project];
        if (fn === 'rhemas_director_get_v1') return J(b && b.owner === me ? view(b) : null);
        if (fn === 'rhemas_director_edit_v1') {
          if (!b || b.owner !== me) return E('PT404', 'project_not_found', 404);
          const sh = b.shots.find((x) => x.no === body.p_slot);
          if (body.p_expected !== sh.rev) return E('PT409', 'stale_revision', 409);
          sh.text = body.p_visual; sh.rev++; return J(sh.rev); }
      }
      if (p === '/rest/v1/studio_boards') { if (m === 'POST') { st.board = body; return r.fulfill({ status: 201, body: '' }); } return J([]); }
      if (p === '/rest/v1/studio_payments' && u.searchParams.get('order_id')) { st.statusChecks = (st.statusChecks || 0) + 1; const oid = u.searchParams.get('order_id').replace(/^eq\./, '');
        return J(st.orderStatus && st.orderStatus[oid] ? [{ status: st.orderStatus[oid], credits: 300 }] : [{ status: 'PENDING', credits: 300 }]); }
      if (p === '/rest/v1/studio_payments') { const now = Date.now(), at = (m) => new Date(now - m * 60000).toISOString();
        return J(opts.payHist ? [
          { order_id: 'vs' + 'a'.repeat(32), provider: 'toss', amount: '8900', currency: 'KRW', credits: 300, status: 'PENDING', created_at: at(2) },
          { order_id: 'vs' + 'b'.repeat(32), provider: 'toss', amount: '8900', currency: 'KRW', credits: 300, status: 'COMPLETED', created_at: at(60) },
          { order_id: 'vs' + 'c'.repeat(32), provider: 'toss', amount: '8900', currency: 'KRW', credits: 300, status: 'REFUNDED', revoke_shortfall: 0, created_at: at(120) },
          { order_id: 'vs' + 'd'.repeat(32), provider: 'toss', amount: '19900', currency: 'KRW', credits: 1000, status: 'REFUNDED', revoke_shortfall: 200, created_at: at(180) },
          { order_id: 'vs' + 'e'.repeat(32), provider: 'toss', amount: '8900', currency: 'KRW', credits: 300, status: 'PENDING', created_at: at(240) }] : []); }
      if (p === '/rest/v1/studio_ledger') return J([{ delta: 50, balance: 50, reason: 'signup_bonus', created_at: new Date().toISOString() }]);
      if (p === '/rest/v1/studio_characters') {
        if (m === 'POST') { const c = { id: crypto.randomUUID(), ...body }; st.chars.unshift(c); return J([c], 201); }
        return J(st.chars);
      }
      if (p === '/auth/v1/otp') { st.otp = body; st.otpRedirect = u.searchParams.get('redirect_to'); return J({}); }
      if (p === '/auth/v1/settings') { const on = opts.providers || []; return J({ external: { email: true, google: on.includes('google'), kakao: on.includes('kakao'), naver: on.includes('naver'), apple: on.includes('apple'), facebook: on.includes('facebook'), twitter: on.includes('twitter'), github: on.includes('github') } }); }
      if (p === '/auth/v1/authorize') { st.authorize = u.searchParams.toString(); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>google</p>' }); }
      if (p === '/auth/v1/token' && u.searchParams.get('grant_type') === 'pkce') { st.pkce = body;
        if (opts.pkceFail) return J({ error: 'invalid_grant' }, 400);
        return J({ access_token: 'tokG', refresh_token: 'refG', expires_in: 3600, user: { id: 'u7', email: 'g@x.y' } }); }
      if (p === '/auth/v1/token') { st.refreshes = (st.refreshes || 0) + 1;
        if (opts.refresh === 'down') return r.abort('internetdisconnected');
        if (opts.refresh === '503') return J({ error: 'busy' }, 503);
        if (opts.refresh === 'invalid') return J({ error: 'invalid_grant' }, 400);
        return J({ access_token: 't2', refresh_token: 'r2', expires_in: 3600 }); }
      if (p === '/auth/v1/user' && opts.userDown) return r.abort('internetdisconnected');
      if (p === '/auth/v1/user' && opts.userResp) return J(opts.userResp.body, opts.userResp.status);
      if (p === '/auth/v1/user') { const a = (r.request().headers()['authorization'] || ''); return a === 'Bearer tok' ? J({ id: 'u9', email: 'a@b.c' }) : J({ error: 'bad' }, 401); }
      if (p === '/auth/v1/verify') { st.verify = body; return body.token === '123456' ? J({ access_token: 'tok', refresh_token: 'ref', expires_in: 3600, user: { id: 'u9', email: body.email } }) : J({ error: 'bad' }, 403); }
      return J({ error: 'unmocked ' + p }, 500);
    });
    if (opts.lang !== null) page.addInitScript((l) => { if (!localStorage.getItem('vstudio.langPick')) localStorage.setItem('vstudio.langPick', JSON.stringify(l)); }, opts.lang || 'ko');
    if (!opts.intro) page.addInitScript(() => sessionStorage.setItem('vstudio.entered', '1'));
    page.addInitScript(() => localStorage.setItem('vstudio.dirPreview', '1'));
    if (!opts.noConsent) page.addInitScript(() => { if (!localStorage.getItem('vstudio.consent')) localStorage.setItem('vstudio.consent', JSON.stringify({ a: true, m: true, v: 1, at: 0 })); });
    if (!opts.genConfirm) page.addInitScript(() => { window.__genConfirmSkip = true; });
    if (!opts.celebrate) page.addInitScript(() => localStorage.setItem('vstudio.firstDone', '1'));
    if (!opts.doneSheet) page.addInitScript(() => localStorage.setItem('vstudio.noDoneSheet', '1'));
    if (opts.login !== false) page.addInitScript((exp) => { localStorage.setItem('vstudio.session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + exp, user: { id: 'u1', email: 'a@b.c' } })); }, opts.expired ? -10 : 3600);
    return st;
  }
  const URL0 = 'http://127.0.0.1:8000/studio/';

  // 로그인 전
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const st = mock(page, { login: false });
    await page.goto(URL0); await page.waitForSelector('.hero');
    await step('logged-out generate opens login (social buttons hidden until providers are set up)', async () => {
      await page.fill('.quick textarea', '테스트'); await page.click('.quick .go');
      assert(await page.isVisible('#loginModal'));
      assert(!(await page.isVisible('[data-provider="google"]'))); assert(!(await page.isVisible('[data-provider="kakao"]')));
      await page.fill('#loginEmail', 'a@b.c'); await page.click('#loginForm button[type=submit]');
      await page.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
      assert.equal(st.otp.email, 'a@b.c'); assert(!st.otp.gotrue_meta_security, 'no captcha token without a site key');
    });
    await step('email link returns with a session and signs in', async () => {
      await page.goto(URL0 + '?via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await page.waitForSelector('#logoutBtn', { state: 'visible' });
      assert(!/access_token/.test(await page.evaluate(() => location.hash)), 'token removed from the address bar');
      assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('vstudio.session'))).access_token, 'tok');
    });
    await page.close();
  }
  {
    const cp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const cst = mock(cp, { login: false, captcha: true });
    await cp.goto(URL0); await cp.waitForSelector('.hero');
    await step('CAPTCHA: Turnstile token rides along with the email code request, fresh token per send', async () => {
      await cp.click('#loginBtn'); await cp.waitForFunction(() => window.__ts && window.__ts.renders === 1);
      await cp.fill('#loginEmail', 'c@d.e'); await cp.click('#loginForm button[type=submit]');
      await cp.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
      assert.deepEqual(cst.otp.gotrue_meta_security, { captcha_token: 'tok-1' });
      await cp.waitForFunction(() => window.__ts.n >= 2);
    });
    await cp.close();
  }
  {
    const gp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const gst = mock(gp, { login: false, providers: ['google', 'facebook', 'apple'] });
    await gp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
    await gp.goto(URL0 + '?lang=ko'); await gp.waitForSelector('.hero');
    await step('Google login: button shows once the provider is on and starts OAuth back to the studio', async () => {
      await gp.click('#loginBtn'); await gp.waitForSelector('[data-provider="google"]:visible');
      assert(await gp.isVisible('.login-more summary'), 'other sign-in options shown when any is on');
      assert(!(await gp.isVisible('[data-provider="facebook"]')), 'Facebook stays folded under other options');
      assert.equal(await gp.textContent('.login-more summary'), '다른 로그인 방법'); await gp.click('.login-more summary');
      for (const on of ['facebook', 'apple']) assert(await gp.isVisible('[data-provider="' + on + '"]'), on + ' shows when on');
      for (const off of ['kakao', 'naver', 'twitter', 'github']) assert(!(await gp.isVisible('[data-provider="' + off + '"]')), off + ' stays hidden while off');
      assert(!(await gp.isVisible('.social-row')), 'empty X/GitHub row is hidden');
      assert.match(await gp.textContent('[data-provider="facebook"]'), /Facebook\(메타\)로 계속/);
      await gp.click('[data-provider="google"]'); await gp.waitForURL(/\/auth\/v1\/authorize/);
      const q = new URLSearchParams(gst.authorize);
      assert.equal(q.get('provider'), 'google'); assert.equal(q.get('redirect_to'), 'http://127.0.0.1:8000/studio/?lang=ko');
    });
    await gp.close();
  }
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(page, { login: false });
    await page.goto(URL0); await page.waitForSelector('.hero');
    await step('guest sees examples first: no automatic sign-up popup', async () => {
      await page.waitForTimeout(3200); assert(!(await page.isVisible('#loginModal')));
    });
    await page.close();
  }

  {   // SNS 우선 로그인: Google 첫 버튼, 이메일은 대안, PKCE 코드 교환 뒤 원래 제작 화면으로
    const gp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const gst = mock(gp, { login: false, providers: ['google'] });
    await gp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
    await step('login: Google is the first button, email is a fallback, help and marketing are not in the first step', async () => {
      await gp.goto(URL0 + '?lang=ko#/video'); await gp.waitForSelector('#f_prompt');
      await gp.click('#loginBtn'); await gp.waitForSelector('[data-provider="google"]:visible');
      assert.match(await gp.textContent('[data-provider="google"]'), /Google로 계속하기/); assert.match(await gp.textContent('#loginTitle'), /레마스 AI 시작하기/);
      for (const sel of ['#loginEmail', '#mktRow', '.login-help', '#loginForm button[type=submit]']) assert(!(await gp.isVisible(sel)), sel + ' hidden in the first step');
      assert.equal(await gp.evaluate(() => document.activeElement && document.activeElement.dataset.provider), 'google');
      await gp.click('#emailAlt'); assert(await gp.isVisible('#loginEmail')); assert(await gp.isVisible('#loginForm button[type=submit]'));
      await gp.click('#loginCancel'); await gp.click('#loginBtn'); assert(!(await gp.isVisible('#loginEmail')), 'reopening starts from the Google step');
    });
    await step('login: Google uses PKCE and returns to the screen the user was on', async () => {
      await gp.click('[data-provider="google"]'); await gp.waitForURL(/\/auth\/v1\/authorize/);
      const q = new URLSearchParams(gst.authorize); assert.equal(q.get('code_challenge_method'), 's256'); assert.match(q.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
      assert.equal(q.get('redirect_to'), 'http://127.0.0.1:8000/studio/?lang=ko');
      await gp.goto(URL0 + '?lang=ko&code=abc123'); await gp.waitForFunction(() => !!localStorage.getItem('vstudio.session'));
      assert.equal(gst.pkce.auth_code, 'abc123');
      const ver = gst.pkce.code_verifier; const ch = require('crypto').createHash('sha256').update(ver).digest('base64url'); assert.equal(ch, q.get('code_challenge'), 'verifier matches the challenge');
      await gp.waitForFunction(() => location.hash === '#/video'); assert(!/code=/.test(await gp.evaluate(() => location.search)), 'code removed from the address');
      assert.equal(await gp.evaluate(() => localStorage.getItem('vstudio.pkce')), null);
    });
    await gp.close();
    // PKCE를 만들거나 저장하지 못하면 소셜 이동 0건, 이메일 폼으로 안내
    for (const [name, init] of [['no subtle', () => { Object.defineProperty(window.crypto, 'subtle', { get: () => undefined }); }],
      ['digest fails', () => { const d = crypto.subtle; Object.defineProperty(window.crypto, 'subtle', { get: () => ({ digest: () => Promise.reject(new Error('x')) }) }); }],
      ['storage fails', () => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'vstudio.pkce') throw new Error('quota'); return o.call(this, k, v); }; }]]) {
      const fp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const fst = mock(fp, { login: false, providers: ['google'] });
      await fp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10)))); await fp.addInitScript(init);
      await step('login: PKCE failure (' + name + ') stops social and offers email', async () => {
        await fp.goto(URL0 + '?lang=ko#/video'); await fp.waitForSelector('#f_prompt'); await fp.click('#loginBtn'); await fp.waitForSelector('[data-provider="google"]:visible');
        await fp.click('[data-provider="google"]'); await fp.waitForTimeout(600);
        assert.equal(fst.authorize, undefined, 'no redirect to the auth provider'); assert.doesNotMatch(fp.url(), /authorize/);
        assert(await fp.isVisible('#loginEmail'), 'email form shown'); assert.match(await fp.textContent('#loginForm p'), /이메일로 계속/);
        assert.equal(await fp.evaluate(() => localStorage.getItem('vstudio.pkce')), null);
      });
      await fp.close();
    }
    // 운영 주소: 출시 허용 목록에 없는 소셜은 서버가 켜도 숨김 (이메일만)
    {
      const pp = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(pp, { login: false, providers: ['google', 'kakao', 'naver', 'github'] });
      await pp.route('https://rhemastudio.ai/**', async (r) => { const u = new URL(r.request().url()); const res = await fetch('http://127.0.0.1:8000' + u.pathname + u.search);
        return r.fulfill({ status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'text/html' }, body: Buffer.from(await res.arrayBuffer()) }); });
      await step('login: production shows only released social providers (none yet), email stays', async () => {
        await pp.goto('https://rhemastudio.ai/studio/?lang=ko#/video'); await pp.waitForSelector('#f_prompt'); await pp.click('#loginBtn'); await pp.waitForSelector('#loginModal', { state: 'visible' });
        await pp.waitForTimeout(800);
        const vis = await pp.evaluate(() => [...document.querySelectorAll('[data-provider]')].filter((b) => b.checkVisibility()).map((b) => b.dataset.provider));
        assert.deepEqual(vis, [], 'no unreleased social on production'); assert(await pp.isVisible('#loginEmail'), 'email login available');
      });
      await pp.close();
    }
    {   // 첫눈 '비슷한 영상 만들기': 재생과 분리된 버튼 → 고칠 수 있는 5초 세로 초안. 로그인 왕복 뒤에도 고친 초안 유지, 생성 0건
      const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const sst = mock(sp, { login: false, providers: ['google'] });
      const gens = []; sp.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/functions/v1/studio')) { const b = JSON.parse(r.postData() || '{}'); if (b.action === 'generate') gens.push(b); } });
      await sp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
      await step('first snow: "make a similar video" opens an editable 5s vertical draft that survives a login round-trip, with no generation', async () => {
        await sp.goto(URL0 + '?lang=ko#/'); await sp.waitForSelector('#rhema-home-first-snow button');
        const btn = sp.locator('#rhema-home-first-snow button'); assert.equal((await btn.textContent()).trim(), '비슷한 영상 만들기');
        assert.equal(await sp.evaluate(() => !!document.querySelector('#rhema-home-first-snow button').closest('video')), false, 'button is outside the player');
        await sp.evaluate(() => document.querySelector('#rhema-home-first-snow button').click());
        await sp.waitForFunction(() => location.hash === '#/video' && !!document.querySelector('#f_prompt'));
        assert.match(await sp.inputValue('#f_prompt'), /snow/i);
        const model = await sp.evaluate(() => { const b = document.querySelector('.models [aria-pressed="true"]'); return b && b.dataset.model; }); assert(model, 'a catalog model is selected');
        await sp.fill('#f_prompt', (await sp.inputValue('#f_prompt')) + ' EDITED-DRAFT');
        await sp.click('#loginBtn'); await sp.waitForSelector('[data-provider="google"]:visible'); await sp.click('[data-provider="google"]'); await sp.waitForURL(/\/auth\/v1\/authorize/);
        await sp.goto(URL0 + '?lang=ko&code=snow1'); await sp.waitForFunction(() => !!localStorage.getItem('vstudio.session'));
        await sp.waitForFunction(() => location.hash === '#/video' && /EDITED-DRAFT/.test((document.querySelector('#f_prompt') || {}).value || ''));
        assert.equal(await sp.evaluate(() => { const b = document.querySelector('.models [aria-pressed="true"]'); return b && b.dataset.model; }), model, 'same model after login');
        assert.equal(await sp.evaluate(() => localStorage.getItem('vstudio.draft')), null, 'draft is used once');
        await sp.waitForTimeout(600); assert.equal(gens.length, 0, 'nothing generated until the user presses generate');
      });
      await sp.close();
      const xp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(xp, { login: false, catFail: true });
      await xp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
      await step('first snow: when the catalog fails, the draft does not offer generation', async () => {
        await xp.goto(URL0 + '?lang=ko#/'); await xp.waitForSelector('#rhema-home-first-snow button');
        await xp.evaluate(() => document.querySelector('#rhema-home-first-snow button').click()); await xp.waitForFunction(() => location.hash === '#/video');
        await xp.waitForSelector('#view .empty'); assert.equal(await xp.locator('#view form .go').count(), 0, 'no generate button without a catalog');
      });
      await xp.close();
    }
    {   // 서울 가입: 인앱에서 메일 요청 → 메일 앱이 다른(기본) 브라우저로 링크를 열어도 원래 화면 복귀와 첫 유입 꼬리표 유지
      const ap = await browser.newPage({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0' });
      const ast = mock(ap, { login: false, providers: ['google'] });
      await ap.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
      await step('seoul signup: mail link opened in another browser returns to the same screen and keeps the first UTM, without personal data in the link', async () => {
        await ap.goto(URL0 + '?lang=ko&utm_source=aihunter&utm_medium=youtube&utm_campaign=seoul_pilot_1214#/video'); await ap.waitForSelector('#f_prompt');
        await ap.fill('#f_prompt', 'SECRET-PROMPT'); await ap.click('#loginBtn'); await ap.waitForSelector('#loginModal', { state: 'visible' });
        if (!(await ap.isVisible('#loginEmail'))) await ap.click('#emailAlt');
        await ap.fill('#loginEmail', 'pilot@example.com'); await ap.click('#loginForm button[type=submit]'); await ap.waitForFunction(() => true); await ap.waitForTimeout(600);
        const rd = new URL(ast.otpRedirect); assert.equal(rd.searchParams.get('lang'), 'ko'); assert.deepEqual([...rd.searchParams.keys()], ['lang', 'r'], 'one extra value only');
        assert.match(rd.search, /^\?lang=ko&r=[A-Za-z0-9_-]+$/, 'no / . or extra & for the allow-list pattern');
        const co = JSON.parse(Buffer.from(rd.searchParams.get('r'), 'base64url').toString()); assert.equal(co.b, 'video'); assert.equal(co.u2, 'seoul_pilot_1214');
        assert.doesNotMatch(ast.otpRedirect, /pilot@|example\.com|SECRET|access_token/, 'no email, prompt or token in the link');
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); const bp = await ctx.newPage(); mock(bp, { login: false });
        await bp.goto(ast.otpRedirect + '#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
        await bp.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await bp.waitForFunction(() => location.hash === '#/video');
        assert.doesNotMatch(bp.url(), /[?&]r=|utm_|access_token/, 'address cleaned');
        const src = JSON.parse(await bp.evaluate(() => localStorage.getItem('vstudio.src'))); assert.equal(src.utm_campaign, 'seoul_pilot_1214'); assert.equal(src.utm_source, 'aihunter');
        // 다른 브라우저에서 인증 실패: 화면 이동·세션 0
        const fp = await ctx.newPage(); mock(fp, { login: false, userResp: { status: 503, body: {} } });
        await fp.evaluate(() => 0).catch(() => {}); await ctx.clearCookies();
        await fp.goto(URL0 + '?lang=ko&r=' + Buffer.from(JSON.stringify({ b: 'credits' })).toString('base64url') + '#access_token=tok2&refresh_token=ref&expires_in=3600');
        await fp.waitForSelector('#loginModal', { state: 'visible' }); assert.notEqual(await fp.evaluate(() => location.hash), '#/credits', 'no jump on failed sign-in');
        await ctx.close();
      });
      await ap.close();
    }
    {   // 서울 파일럿: 고칠 수 있는 15초·9:16·720p와 견적, 적어 둔 문구 유지, 생성 0
      const pp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pp, { login: false });
      const gens = []; pp.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/functions/v1/studio')) { const b = JSON.parse(r.postData() || '{}'); if (b.action === 'generate') gens.push(b); } });
      await pp.addInitScript(() => { localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))); localStorage.setItem('vstudio.makeOpen', '1'); });
      await step('seoul pilot: product-photo ad opens editable 15s 9:16 720p with a quote and keeps the typed idea', async () => {
        await pp.goto(URL0 + '?lang=ko#/'); await pp.waitForSelector('.reba-product');
        assert.equal((await pp.textContent('.reba-product')).trim(), '내 상품 사진으로 첫 세로 광고 만들기');
        await pp.evaluate(() => { const ta = document.querySelector('form.quick textarea'); ta.value = '우리 가게 수분 크림'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
        await pp.evaluate(() => document.querySelector('.reba-product').click());
        await pp.waitForFunction(() => location.hash === '#/video' && !!document.querySelector('#f_prompt') && document.querySelectorAll('.form .chip[aria-pressed="true"]').length >= 3);
        const pressed = () => pp.evaluate(() => [...document.querySelectorAll('.form .chip[aria-pressed="true"]')].map((c) => c.textContent.trim()));
        const on = await pressed(); assert(on.includes('9:16'), '9:16 ' + on); assert(on.includes('720p'), '720p ' + on); assert(on.some((s) => /^15/.test(s)), '15s ' + on);
        assert.equal(await pp.evaluate(() => { const b = document.querySelector('.models [aria-pressed="true"]'); return b && b.dataset.model; }), 'seedance-fast');
        assert.equal(await pp.inputValue('#f_prompt'), '우리 가게 수분 크림', 'typed idea is not overwritten');
        await pp.waitForFunction(() => /\d/.test((document.querySelector('.form .cost .cv') || {}).textContent || ''));
        await pp.evaluate(() => { const sec = [...document.querySelectorAll('.form .sec')].find((s) => [...s.querySelectorAll('.chip[aria-pressed="true"]')].some((c) => /^15/.test(c.textContent.trim()))); [...sec.querySelectorAll('.chip')].find((c) => /^5(\D|$)/.test(c.textContent.trim())).click(); });
        assert((await pressed()).some((s) => /^5(\D|$)/.test(s)), 'length stays editable');
        assert.match(await pp.textContent('.form .note'), /사진 비율에 맞춰/, 'honest note while the server has not enabled fixed 9:16');
        await pp.waitForTimeout(400); assert.equal(gens.length, 0);
        await pp.waitForTimeout(400); assert.equal(gens.length, 0);
      });
      await pp.close();
    }
    // 서울 파일럿 세로 고정 요청: 서버가 지원을 알릴 때만 사진+9:16 파일럿 요청에 image_framing. 화면 전용 표시는 서버로 안 보냄
    for (const framing of [false, true]) {
      const fp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const fst = mock(fp, { credits: 2000, framing }); await fp.addInitScript(() => localStorage.setItem('vstudio.makeOpen', '1'));
      await step('seoul pilot: explicit 9:16 framing is sent only when the server supports it (' + framing + ')', async () => {
        await fp.goto(URL0 + '?lang=ko#/'); await fp.waitForSelector('.reba-product'); await fp.evaluate(() => document.querySelector('.reba-product').click());
        await fp.waitForFunction(() => location.hash === '#/video' && document.querySelectorAll('.form .chip[aria-pressed="true"]').length >= 3);
        assert.equal(/사진 비율에 맞춰/.test(await fp.textContent('.form .note')), !framing, 'honest note only while fixed 9:16 is off');
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        await fp.setInputFiles('.fields input[type=file]', { name: 'p.png', mimeType: 'image/png', buffer: png }); await fp.waitForTimeout(300);
        await fp.click('#view .go'); await fp.waitForTimeout(800);
        if (await fp.isVisible('#genModal')) await fp.click('#genModal [data-g="ok"]');
        await fp.waitForFunction(() => true); for (let k = 0; k < 40 && !fst.lastGenerate; k++) await fp.waitForTimeout(100);
        const pr = fst.lastGenerate.params; assert.equal(pr._pilot, undefined, 'screen-only key not sent'); assert.equal(pr.aspect, '9:16'); assert.equal(String(pr.duration), '15');
        assert.equal(pr.image_framing, framing ? 'explicit_9_16' : undefined);
      });
      await fp.close();
    }
    {   // 디렉터 쇼츠 완성: MP4가 준비됐을 때만 '자동으로 게시하지 않음 · MP4 저장 → YouTube Studio' 안내
      for (const [st, shown] of [['COMPLETED', true], ['IN_PROGRESS', false], ['FAILED', false]]) {
        const dp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const dst = mock(dp, { credits: 500 });
        const img = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="32"><rect width="20" height="32" fill="red"/></svg>');
        const J0 = (id, type, url, status) => ({ id, kind: type, model: type === 'video' ? 'compose' : 'flux-dev', input: { prompt: id }, status: status || 'COMPLETED', output: status && status !== 'COMPLETED' ? null : { type, url }, cost: 1, created_at: new Date().toISOString() });
        dst.jobs = [J0('s0j', 'image', img), J0('s1j', 'image', img), J0('fin', 'video', 'http://127.0.0.1:8000/tests/none.mp4', st)];
        await dp.route('**/functions/v1/studio', async (r) => { const bd = r.request().method() === 'POST' ? JSON.parse(r.request().postData() || '{}') : {};
          if (bd.action === 'status') return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"jobs":[]}' }); return r.fallback(); });
        await dp.goto(URL0 + '?lang=ko#/make');
        await dp.evaluate(() => localStorage.setItem('vstudio.projects.u1', JSON.stringify([{ id: 'sh1', kind: 'shorts', title: 'T', topic: 'T', n: 2, aspect: '9:16', style: 'clean', bg: 'ai', narr: false, scenes: [{ v: 'a', l: '', t: 'A' }, { v: 'b', l: '', t: 'B' }], jobs: { s0: 's0j', s1: 's1j' }, final: 'fin' }])));
        await step('director shorts: YouTube manual guide only when the MP4 is ready (' + st + ')', async () => {
          await dp.goto(URL0 + '?lang=ko#/make/shorts/sh1'); await dp.reload(); await dp.waitForSelector('.mk-final'); await dp.waitForTimeout(900);
          assert.equal(await dp.locator('.mk-yt').count(), shown ? 1 : 0);
          if (shown) { const tx = await dp.textContent('.mk-yt'); assert.match(tx, /자동으로 게시하지 않습니다/); assert.match(tx, /MP4 저장 → YouTube Studio/); }
          assert.doesNotMatch(await dp.textContent('.mk-final'), /자동 발행|자동 업로드/);
        });
        await dp.close();
      }
    }
    const cp = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(cp, { login: false, providers: ['google'] });
    await cp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
    await step('login: canceling Google brings the user back to the same screen with a retry choice', async () => {
      await cp.goto(URL0 + '?lang=ko#/image'); await cp.waitForSelector('#f_prompt'); await cp.click('#loginBtn'); await cp.click('[data-provider="google"]'); await cp.waitForURL(/\/auth\/v1\/authorize/);
      await cp.goto(URL0 + '?lang=ko&error=access_denied&error_description=user+denied'); await cp.waitForSelector('#loginModal', { state: 'visible' });
      assert.match(await cp.textContent('#loginNote'), /취소됐어요/); assert.equal(await cp.evaluate(() => location.hash), '#/image'); assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.session')), null);
    });
    await cp.close();
  }

  // 가입은 뒤로, 결과는 앞으로: SNS 유입이 가입 없이 첫 장면 A/B를 비교하고, '내 상품으로 만들기'에서만 로그인한 뒤 고른 샘플로 돌아온다
  {
    const tp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ts = mock(tp, { login: false, providers: ['google'] });
    await step('try: guests compare two first scenes without a sign-up popup', async () => {
      await tp.goto(URL0 + '?lang=ko#/try?src=threads'); await tp.waitForSelector('.try-tile');
      assert.match(await tp.textContent('.try h2'), /같은 제품, 다른 첫 장면/); assert.equal(await tp.locator('.try-tile').count(), 2);
      assert.match(await tp.textContent('.try-note'), /샘플 구성 시안 · 실제 영상이나 광고 성과 아님/);
      await tp.waitForTimeout(2900); assert(!(await tp.isVisible('#loginModal')), 'no welcome popup on the sample page');
      await tp.click('.try-go'); assert(!(await tp.isVisible('#loginModal')), 'no sign-in before a sample is picked');
      assert.match(await tp.textContent('.try-st'), /골라 주세요/); assert.equal(await tp.evaluate(() => document.activeElement.getAttribute('aria-controls')), 'try-a');
      await tp.setViewportSize({ width: 360, height: 740 }); assert(await tp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 360px'); await tp.setViewportSize({ width: 390, height: 844 });
      await tp.click('.try-tile.b .try-see'); assert(await tp.isVisible('#try-b')); assert(!(await tp.isVisible('#try-a')));
      assert.match(await tp.textContent('#try-b'), /이 제형 먼저 보세요/); assert.equal(await tp.getAttribute('.try-tile.b .try-see', 'aria-expanded'), 'true');
      assert.equal(await tp.evaluate(() => location.hash), '#/try?src=threads&v=b');
      assert(await tp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 390px');
    });
    await step('try: making it with my product asks for sign-in only then, keeping just the picked sample', async () => {
      await tp.click('.try-go'); await tp.waitForSelector('#loginModal', { state: 'visible' });
      assert.match(await tp.textContent('#loginTitle'), /내 상품으로 첫 영상 만들기/); assert.ok(!/선택한 샘플로 돌아옵니다/.test(await tp.textContent('#loginForm p')), 'no return promise before device QA');
      assert(!(await tp.isVisible('#mktChk')), 'no marketing checkbox');
      const it = JSON.parse(await tp.evaluate(() => localStorage.getItem('vstudio.intent')));
      assert.deepEqual(Object.keys(it).sort(), ['at', 'src', 'v']); assert.equal(it.v, 'b'); assert.equal(it.src, 'threads');
      if (await tp.isVisible('#emailAlt')) await tp.click('#emailAlt');
      await tp.fill('#loginEmail', 'a@b.c'); await tp.click('#loginForm button[type=submit]');
      await tp.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
      assert(!/a@b\.c/.test(await tp.evaluate(() => localStorage.getItem('vstudio.intent'))), 'intent holds no email');
    });
    await step('try: the email link brings the user back to the picked sample, then into a prefilled product short', async () => {
      await tp.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await tp.waitForFunction(() => location.hash === '#/try?src=threads&v=b'); await tp.waitForSelector('.try-tile.b.on');
      await tp.waitForFunction(() => /로그인했어요/.test(document.querySelector('.try-st').textContent));
      assert.match(await tp.textContent('.try-st'), /B · 사용하는 장면/);
      await tp.click('.try-go'); await tp.waitForFunction(() => /^#\/make\/shorts\/p/.test(location.hash));
      assert.equal(await tp.evaluate(() => localStorage.getItem('vstudio.intent')), null, 'intent used once');
      const pj = await tp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u9'))[0]);
      assert.equal(pj.kind, 'shorts'); assert.equal(pj.style, 'product'); assert.equal(pj.aspect, '9:16'); assert.equal(pj.scenes.length, 4);
      assert.match(pj.topic, /제형과 발림/); assert.equal(pj.scenes[0].l, '이 제형 먼저 보세요');
      assert(!ts.lastGenerate, 'nothing generated or charged automatically');
    });
    await step('try: a stale or tampered intent is dropped', async () => {
      await tp.evaluate(() => localStorage.setItem('vstudio.intent', JSON.stringify({ v: 'b', src: 'threads', at: Date.now() - 16 * 60 * 1000 })));
      await tp.goto(URL0 + '?lang=ko#/try'); await tp.waitForSelector('.try-tile');
      assert.equal(await tp.textContent('.try-st'), ''); assert.equal(await tp.locator('.try-tile.on').count(), 0);
      assert.equal(await tp.evaluate(() => localStorage.getItem('vstudio.intent')), null);
      await tp.evaluate(() => localStorage.setItem('vstudio.intent', JSON.stringify({ v: '__proto__', src: 'x', at: Date.now() })));
      await tp.goto(URL0 + '?lang=ko#/try?v=zzz&src=evil'); await tp.waitForSelector('.try-tile');
      assert.equal(await tp.locator('.try-tile.on').count(), 0); assert.equal(await tp.evaluate(() => localStorage.getItem('vstudio.intent')), null);
    });
    await tp.close();
    // 서울 리허설: 기존 공개 예시로 로그인 → 재생 → 저장만 해 본다. 새 생성·차감·작업 기록 없음
    const hp = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); const hs = mock(hp, { login: false, providers: ['google'] });
    await step('rehearsal: guests see an existing example marked as not a real generation, and sign in from it', async () => {
      await hp.goto(URL0 + '?lang=ko#/try'); await hp.waitForSelector('.try-rh video');
      assert.match(await hp.textContent('.try-rh-tag'), /리허설 · 기존 예시 영상 · 실제 생성 아님 · 크레딧 차감 없음/);
      assert.equal(await hp.getAttribute('.try-rh video', 'src'), 'showcase/sand-signal-kling4-flash.mp4'); assert.equal(await hp.getAttribute('.try-rh video', 'preload'), 'none');
      assert.equal(await hp.textContent('.try-rh-go'), '로그인하고 시작'); assert.equal(await hp.locator('.try-rh-steps li.on').count(), 0);
      assert(await hp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 390px');
      await hp.click('.try-rh-go'); await hp.waitForSelector('#loginModal', { state: 'visible' });
      if (await hp.isVisible('#emailAlt')) await hp.click('#emailAlt');
      await hp.fill('#loginEmail', 'a@b.c'); await hp.click('#loginForm button[type=submit]');
      await hp.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
    });
    await step('rehearsal: after the mail link the user plays and saves the example; nothing is generated or recorded', async () => {
      await hp.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await hp.waitForFunction(() => location.hash === '#/try'); await hp.waitForSelector('.try-rh-steps li[data-s="in"].on');
      assert.match(await hp.textContent('.try-rh-st'), /로그인했어요/); assert.equal(await hp.textContent('.try-rh-go'), '휴대폰에 저장');
      await hp.evaluate(() => document.querySelector('.try-rh video').dispatchEvent(new Event('playing'))); await hp.waitForSelector('.try-rh-steps li[data-s="play"].on');
      const [dl] = await Promise.all([hp.waitForEvent('download'), hp.click('.try-rh-go')]);
      assert.equal(dl.suggestedFilename(), 'rhemas-rehearsal-example.mp4');
      // 다운로드 시작은 저장 성공이 아니다: 3단계는 '확인 대기'로만 표시하고, 파일 앱에서 재생을 확인하라고 안내
      await hp.waitForSelector('.try-rh-steps li[data-s="save"].wait'); assert.equal(await hp.locator('.try-rh-steps li[data-s="save"].on').count(), 0, 'download start is not counted as saved');
      assert.match(await hp.textContent('.try-rh-st'), /다운로드를 시작했어요.*재생되면 저장된 거예요.*기존 예시라 내 작업 내역에는 남지 않아요/); assert.doesNotMatch(await hp.textContent('.try-rh-st'), /저장했어요/);
      assert.doesNotMatch(await hp.textContent('#toastText').catch(() => ''), /저장했어요/, 'no saved toast on download start');
      assert(!hs.lastGenerate, 'no generation'); assert.equal(hs.jobs.length, 0, 'no job recorded'); assert.equal(hs.credits, 50, 'no credits charged');
      await hp.setViewportSize({ width: 360, height: 740 });
      for (const l of ['ko', 'en', 'ja', 'zh', 'es']) { await hp.goto(URL0 + '?lang=' + l + '#/try'); await hp.waitForSelector('.try-rh video'); assert(await hp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l + ' fits 360px'); assert((await hp.textContent('.try-rh-tag')).length > 10, l + ' label'); }
    });
    await hp.close();
    // 첫 유입 기록: 메일 복귀 주소의 토큰·출처(웹메일)는 남기지 않고, 들어온 화면은 경로만
    const sp2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(sp2, { login: false });
    await step('first source: a mail-link return records nothing; a normal landing keeps only the route', async () => {
      await sp2.goto(URL0 + '?lang=ko#access_token=tok.abc.def&refresh_token=ref&expires_in=3600&type=magiclink', { referer: 'https://mail.google.com/' });
      await sp2.waitForFunction(() => !/access_token/.test(location.hash)); await sp2.waitForTimeout(300);
      const a = await sp2.evaluate(() => localStorage.getItem('vstudio.src')); assert(!a || !/tok|access|mail\.google/.test(a), 'no token or mail host: ' + a);
      await sp2.evaluate(() => { localStorage.clear(); sessionStorage.setItem('vstudio.entered', '1'); });
      await sp2.goto(URL0 + '?lang=ko&utm_source=ig&utm_campaign=seoul#/video?model=kling&x=1'); await sp2.waitForTimeout(300);
      const b = JSON.parse(await sp2.evaluate(() => localStorage.getItem('vstudio.src')));
      assert.equal(b.utm_source, 'ig'); assert.equal(b.utm_campaign, 'seoul'); assert.equal(b.landing, '#/video');
    });
    await step('sign-up copy: no screen promises 20 credits to every new account (the grant has conditions)', async () => {
      const src = require('fs').readFileSync(path.join(ROOT, 'studio/index.html'), 'utf8');
      const bad = src.match(/[^"'\n]{0,40}20 *(<\/b>)? *(크레딧|クレジット|free credits|credits|积分|免费积分|créditos)[^"'\n]{0,20}/g) || [];
      assert.deepEqual(bad, [], 'unconditional sign-up bonus copy remains');
    });
    await step('backend lock: a preview address never talks to the production DB, and the production domain never talks to another DB', async () => {
      const html = fs.readFileSync(path.join(ROOT, 'studio/index.html'), 'utf8');
      const run = async (origin, src) => {
        const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); const hits = [];
        await pg.route(/\.supabase\.co\//, (r) => { hits.push(r.request().url()); r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
        await pg.route(origin + '/**', (r) => { const u = new URL(r.request().url()); if (u.pathname === '/studio/' || u.pathname === '/studio/index.html') return r.fulfill({ status: 200, contentType: 'text/html', body: src }); const fp = path.join(ROOT, decodeURIComponent(u.pathname)); return fs.existsSync(fp) && fs.statSync(fp).isFile() ? r.fulfill({ path: fp }) : r.fulfill({ status: 404, body: '' }); });
        await pg.addInitScript(() => { sessionStorage.setItem('vstudio.entered', '1'); sessionStorage.setItem('vstudio.welcomed', '1'); });
        await pg.goto(origin + '/studio/?lang=ko#/'); await pg.waitForTimeout(1500);
        const lock = await pg.locator('#backendLock').count(), text = lock ? await pg.textContent('#backendLock') : '';
        const social = await pg.evaluate(() => typeof window.fetch === 'function'); await pg.close(); return { hits, lock, text, social };
      };
      const prev = await run('https://rhema-preview.vercel.app', html);
      assert.equal(prev.lock, 1, 'preview on the production DB shows the lock'); assert.match(prev.text, /보호 미리보기.*로그인·생성·결제를 꺼 두었어요/);
      assert.deepEqual(prev.hits, [], 'no request reaches the production DB from a preview address');
      const prod = await run('https://rhemastudio.ai', html);
      assert.equal(prod.lock, 0, 'production domain on the production DB is open'); assert(prod.hits.length > 0, 'production talks to its DB');
      // 보호 빌드는 앱 설정 줄과 CSP connect-src 두 곳을 함께 바꾼다
      const prot = html.replace("var SB_URL='https://hzobwciaqtbfaxxvcots.supabase.co';", "var SB_URL='https://protectedref00000000.supabase.co';").replace('https://hzobwciaqtbfaxxvcots.supabase.co wss://hzobwciaqtbfaxxvcots.supabase.co', 'https://protectedref00000000.supabase.co wss://protectedref00000000.supabase.co');
      assert.equal((prot.match(/protectedref00000000/g) || []).length, 3, 'both places replaced');
      assert.notEqual(prot, html);
      const ok = await run('https://rhema-preview.vercel.app', prot);
      assert.equal(ok.lock, 0, 'a protected build on a preview address is open'); assert(ok.hits.length > 0 && ok.hits.every((u) => u.startsWith('https://protectedref00000000.supabase.co/')), 'only the protected DB is called: ' + JSON.stringify(ok.hits));
      const wrong = await run('https://rhemastudio.ai', prot);
      assert.equal(wrong.lock, 1, 'a protected build promoted to the production domain is locked'); assert.deepEqual(wrong.hits, []);
    });
    await step('first path: home first button, mobile plus and the director all open the real product-ad example; gift/event sit under More; no signup-credit line', async () => {
      for (const l of ['ko', 'en', 'ja', 'zh', 'es']) {
        const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false });
        await pg.goto(URL0 + '?lang=' + l + '#/'); await pg.waitForSelector('.reba-product');
        assert.equal((await pg.textContent('.reba-product')).trim(), { ko: '제작 예시 보기', en: 'See a real example', ja: '制作例を見る', zh: '查看制作示例', es: 'Ver un ejemplo real' }[l]);
        assert.equal(await pg.locator('.reba-actions p').count(), 0, 'no signup-credit line under the button');
        assert.equal(await pg.locator('.ev-banner').count(), 0); assert.equal(await pg.locator('.mk-strip').count(), 0);
        await pg.click('.reba-product'); await pg.waitForFunction(() => location.hash === '#/originals' && !!document.getElementById('or-product-demo'));
        await pg.waitForFunction(() => document.activeElement && document.activeElement.closest('#or-product-demo'));
        assert.match(await pg.getAttribute('#or-product-demo video', 'src'), /rhema-product-demo-5s\.mp4$/);
        assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l);
        await pg.close();
      }
      const mp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const gens = []; mock(mp, { login: false });
      mp.on('request', (r) => { if (r.method() === 'POST' && /functions\/v1\/studio$/.test(r.url()) && /generate/.test(r.postData() || '')) gens.push(1); });
      await mp.goto(URL0 + '?lang=ko#/help'); await mp.waitForSelector('#view > *');
      if (await mp.locator('#dock .plus').isVisible()) { await mp.click('#dock .plus'); await mp.waitForFunction(() => location.hash === '#/originals' && document.activeElement && document.activeElement.closest('#or-product-demo')); }
      assert.equal(await mp.getAttribute('#dock .plus', 'href'), '#/originals');
      await mp.goto(URL0 + '?lang=ko#/make'); await mp.waitForSelector('.mk-first'); assert.equal((await mp.textContent('.mk-first')).trim(), '제작 예시 보기');
      await mp.click('.mk-first'); await mp.waitForFunction(() => location.hash === '#/originals' && document.activeElement && document.activeElement.closest('#or-product-demo'));
      // 선물·이벤트는 '더보기' 안. 딥링크는 그대로 열린다
      assert.equal(await mp.locator('#navAdv a[href="#/gift"]').count(), 1); assert.equal(await mp.locator('#navAdv a[href="#/event"]').count(), 1);
      assert.equal(await mp.locator('.nav > a[href="#/gift"], .nav > a[href="#/event"]').count(), 0);
      await mp.goto(URL0 + '?lang=ko#/event'); await mp.waitForSelector('.shopwiz');
      assert.equal(gens.length, 0); await mp.close();
    });
    await step('locked preview: pricing says payments are being set up (no load error, no retry), on a phone and in five languages', async () => {
      const html = fs.readFileSync(path.join(ROOT, 'studio/index.html'), 'utf8');
      const want = { ko: /결제 준비 중이에요/, en: /Payments are being set up/, ja: /決済の準備中/, zh: /支付正在准备中/, es: /Los pagos se están preparando/ };
      for (const l of Object.keys(want)) {
        const pg = await browser.newPage({ viewport: { width: 360, height: 780 } }); const hits = [];
        await pg.route(/\.supabase\.co\//, (r) => { hits.push(1); r.abort(); });
        await pg.route('https://rhema-preview.vercel.app/**', (r) => { const u = new URL(r.request().url()); if (u.pathname === '/studio/') return r.fulfill({ status: 200, contentType: 'text/html', body: html }); const fp = path.join(ROOT, decodeURIComponent(u.pathname)); return fs.existsSync(fp) && fs.statSync(fp).isFile() ? r.fulfill({ path: fp }) : r.fulfill({ status: 404, body: '' }); });
        await pg.addInitScript(() => { sessionStorage.setItem('vstudio.entered', '1'); sessionStorage.setItem('vstudio.welcomed', '1'); });
        await pg.goto('https://rhema-preview.vercel.app/studio/?lang=' + l + '#/credits'); await pg.waitForSelector('.pr-st:not([hidden])');
        await pg.waitForTimeout(400);
        const st = await pg.$$eval('.pr-st:not([hidden])', (a) => a.map((x) => x.textContent + '|' + x.querySelectorAll('button').length));
        assert(st.length && st.every((x) => want[l].test(x) && /\|0$/.test(x)), l + ' ' + JSON.stringify(st));
        assert.equal(hits.length, 0); assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l + ' fits 360');
        await pg.close();
      }
    });
    await step('mobile menu: closed drawer is out of the tab order and hidden from screen readers; button reports open state; Escape closes', async () => {
      const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false });
      await pg.goto(URL0 + '#/help'); await pg.waitForSelector('#view > *');
      assert.equal(await pg.$eval('#side', (e) => getComputedStyle(e).visibility), 'hidden');
      assert.equal(await pg.getAttribute('#menuBtn', 'aria-expanded'), 'false');
      // 키보드로 30번 이동해도 닫힌 메뉴 안으로 들어가지 않는다
      await pg.evaluate(() => document.activeElement && document.activeElement.blur());
      for (let i = 0; i < 30; i++) { await pg.keyboard.press('Tab'); assert(!(await pg.evaluate(() => !!document.activeElement.closest('#side'))), 'tab ' + i + ' landed in the closed menu'); }
      await pg.click('#menuBtn'); await pg.waitForFunction(() => getComputedStyle(document.getElementById('side')).visibility === 'visible');
      assert.equal(await pg.getAttribute('#menuBtn', 'aria-expanded'), 'true');
      await pg.waitForFunction(() => document.activeElement.closest('#side'));
      await pg.keyboard.press('Escape'); await pg.waitForFunction(() => !document.getElementById('side').classList.contains('open'));
      assert.equal(await pg.getAttribute('#menuBtn', 'aria-expanded'), 'false'); assert.equal(await pg.evaluate(() => document.activeElement.id), 'menuBtn');
      await pg.click('#menuBtn'); await pg.click('#side a[href="#/originals"]'); await pg.waitForFunction(() => location.hash === '#/originals' && !document.getElementById('side').classList.contains('open'));
      await pg.close();
      const pc = await browser.newPage({ viewport: { width: 1440, height: 900 } }); mock(pc, { login: false });
      await pc.goto(URL0 + '#/help'); await pc.waitForSelector('#view > *'); assert.equal(await pc.$eval('#side', (e) => getComputedStyle(e).visibility), 'visible'); await pc.close();
    });
    await step('public videos: every mp4 the site serves is H.264 4:2:0 (plays on iPhone and Android) and starts without downloading the whole file', async () => {
      const dirs = ['studio/originals', 'studio/showcase', 'studio/help-media']; const files = [];
      const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).forEach((e) => e.isDirectory() ? walk(d + '/' + e.name) : /\.mp4$/.test(e.name) && files.push(d + '/' + e.name));
      dirs.forEach(walk); assert(files.length > 40, 'found ' + files.length);
      const bad = [];
      for (const f of files) {
        const b = fs.readFileSync(path.join(ROOT, f)); const top = []; let i = 0;
        while (i + 8 <= b.length) { let n = b.readUInt32BE(i); const t = b.toString('latin1', i + 4, i + 8); if (n === 1) n = Number(b.readBigUInt64BE(i + 8)); top.push(t); if (n < 8) break; i += n; }
        if (top.indexOf('moov') < 0 || top.indexOf('moov') > top.indexOf('mdat')) bad.push(f + ' moov after mdat');
        const a = b.indexOf('avcC'); if (a < 0) { bad.push(f + ' not H.264'); continue; }
        const prof = b[a + 5]; if (![66, 77, 100].includes(prof)) bad.push(f + ' profile ' + prof);
        // High(100)일 때 SPS에서 chroma_format_idc를 읽는다 (1 = 4:2:0)
        if (prof === 100) { const sps = b.subarray(a + 4 + 8 + 1); let bit = 8 * 3; const rd = () => (sps[bit >> 3] >> (7 - (bit++ & 7))) & 1; const ue = () => { let z = 0; while (!rd() && z < 32) z++; let v = 0; for (let k = 0; k < z; k++) v = v * 2 + rd(); return (1 << z) - 1 + v; }; ue(); const cf = ue(); if (cf !== 1) bad.push(f + ' chroma ' + cf); }
      }
      assert.deepEqual(bad, []);
    });
    await step('FAQ: free credits copy makes no unverified video promise and no first-purchase bonus claim', async () => {
      const src = require('fs').readFileSync(path.join(ROOT, 'studio/index.html'), 'utf8'), a2 = src.match(/"faq\.a2": "[^"]*"/g);
      assert.equal(a2.length, 5); for (const x of a2) assert(!/짧은 영상|short video|短い動画|短视频|video corto|20%/.test(x), x.slice(0, 60));
      for (const [x, re] of a2.map((x, i) => [x, [/사진·로고·인물·음악의 권리/, /rights to any photos, logos, people or music/, /写真・ロゴ・人物・音楽の権利/, /照片、标志、人物、音乐的权利/, /derechos de las fotos, logotipos, personas o música/][i]])) assert(re.test(x), 'commercial-use answer carries the rights caveat: ' + x.slice(0, 40));
    });
    await sp2.close();
    // 실패·진행 중 카드: 실패는 '만들어지지 않음'과 크레딧 상태를 따로, 진행 중에는 다시 보내기 버튼이 없다
    const jp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const js = mock(jp, { saving: true });
    await step('jobs: failed cards say not made plus the credit state; running cards cannot be sent again', async () => {
      const at = new Date().toISOString();
      js.jobs.push({ id: 'f6666666-6666-4666-8666-666666666666', kind: 'video', model: 'kling', input: { prompt: '환불된 실패' }, status: 'FAILED', error: 'provider_failed', cost: 40, refunded: true, created_at: at },
        { id: 'f7777777-7777-4777-8777-777777777777', kind: 'video', model: 'kling', input: { prompt: '복구 확인 중 실패' }, status: 'FAILED', error: 'provider_failed', cost: 40, created_at: at });
      await jp.goto(URL0 + '?lang=ko#/jobs'); await jp.waitForSelector('.job .st-err');
      const card = (txt) => jp.locator('.job', { hasText: txt });
      assert.match(await card('환불된 실패').locator('.screen').textContent(), /만들어지지 않았어요[\s\S]*차감된 40크레딧을 돌려드렸어요/);
      assert.match(await card('복구 확인 중 실패').locator('.screen').textContent(), /만들어지지 않았어요[\s\S]*크레딧 복구를 확인하고 있어요/);
      assert.equal(await card('환불된 실패').locator('.tag-ok').count(), 0, 'a refund is not shown in the success color');
      assert.equal(await card('환불된 실패').locator('[data-a="reuse"]').textContent(), '고쳐서 다시 만들기');
      for (const t of ['저장 중 영상', '만드는 중 영상']) {
        assert.equal(await card(t).locator('[data-a="reuse"]').count(), 0, t + ': no resend while running');
        assert.match(await card(t).locator('.job-hold').textContent(), /같은 요청을 다시 보내면 크레딧이 또 차감돼요/);
      }
      assert(await jp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 390px');
    });
    await jp.close();
    // 생성·콘티 실패: 짧은 안내 + 직접 입력으로. 자동 재시도 없음
    const gfp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const gfs = mock(gfp, { genPaused: true, credits: 500 });
    await step('generation failure keeps the input, says nothing is resent, and does not retry', async () => {
      await gfp.goto(URL0 + '?lang=ko#/image'); await gfp.waitForSelector('#f_prompt'); await gfp.fill('#f_prompt', '창가의 화분');
      await gfp.click('#view .go'); if (await gfp.isVisible('#genModal')) await gfp.click('#genModal [data-g="ok"]');
      await gfp.waitForFunction(() => /자동으로 다시 보내지 않아요/.test(document.querySelector('#view').textContent));
      assert.equal(await gfp.inputValue('#f_prompt'), '창가의 화분'); await gfp.waitForTimeout(1500); assert.equal(gfs.genCalls, 1, 'one request only');
    });
    await gfp.close();
    const pfp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pfp, { planErr: 'plan_failed' });
    await step('storyboard failure offers writing the scenes by hand', async () => {
      await pfp.goto(URL0 + '?lang=ko#/make/shorts'); await pfp.waitForSelector('.mk-plan'); await pfp.fill('#mkTopic', '동네 빵집 소개');
      await pfp.click('.mk-plan'); await pfp.waitForSelector('.mk-manual'); assert.equal(await pfp.textContent('.mk-manual'), '장면 직접 쓰기');
      const n0 = await pfp.locator('.mk-scene').count(); await pfp.click('.mk-manual');
      if (!n0) await pfp.waitForFunction(() => document.querySelectorAll('.mk-scene').length === 1);
      assert(await pfp.evaluate(() => document.activeElement && document.activeElement.closest('.mk-scene')), 'focus moves into a scene to type');
    });
    await pfp.close();
    const rp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(rp, { login: false });
    await step('rates: guests see per-model credits from the server catalog, grouped and filterable, without status claims', async () => {
      await rp.goto(URL0 + '?lang=ko#/credits'); await rp.waitForSelector('.rates-link'); await rp.click('.rates-link');
      await rp.waitForSelector('.rates-t'); assert.equal(await rp.evaluate(() => location.hash), '#/rates');
      const shown = CAT.models.filter((m) => !m.hidden && m.enabled !== false);
      assert.equal(await rp.locator('.rates-t tbody tr').count(), shown.length, 'every listed model, none hidden');
      assert.equal(await rp.locator('tr[data-id="compose"]').count(), 0, 'hidden model not shown');
      const sp = await rp.textContent('tr[data-id="seedance-pro"]'); assert.match(sp, /480p 18/); assert.match(sp, /1080p 91/); assert.match(sp, /초당/); assert.match(sp, /5초 90~455/);
      const veo = await rp.textContent('tr[data-id="veo"]'); assert.match(veo, /4초 80 크레딧 · 6초 120 크레딧/); assert.ok(!/5초|10초/.test(veo), 'veo example uses only allowed lengths');
      const intro = await rp.textContent('.rates'); assert.match(intro, /작업 내역에서 복구 상태/); assert.match(intro, /카탈로그에 표시된 모델별 기준 크레딧/); assert.ok(!/자동으로 환불|연결된 모델/.test(intro));
      assert.match(await rp.textContent('tr[data-id="kling"]'), /소리 포함 23/);
      assert.match(await rp.textContent('tr[data-id="flux-dev"]'), /4개 16/);
      assert.doesNotMatch(await rp.textContent('.rates'), /사용 가능|무제한|Unlimited/);
      await rp.click('.rates-tabs [data-k="video"]'); assert.equal(await rp.locator('.rates-sec').count(), 1); assert.equal(await rp.getAttribute('.rates-tabs [data-k="video"]', 'aria-pressed'), 'true');
      assert(await rp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 390px');
      await rp.setViewportSize({ width: 360, height: 740 }); assert(await rp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 360px');
    });
    await rp.close();
    const rf = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(rf, { login: false, catFail: true });
    await step('rates: when the catalog fails, it says so with a retry instead of showing numbers', async () => {
      await rf.goto(URL0 + '?lang=ko#/rates'); await rf.waitForFunction(() => /불러오지 못했어요/.test((document.querySelector('.rates-list') || {}).textContent || ''));
      assert.equal(await rf.locator('.rates-t').count(), 0); assert(await rf.isVisible('.rates-list button'));
    });
    await rf.close();
    const ip = await browser.newPage({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0' });
    mock(ip, { login: false, providers: ['google', 'facebook'] });
    await step('try: inside the Instagram app Google is hidden and email stays available', async () => {
      await ip.goto(URL0 + '?lang=ko#/try?src=instagram'); await ip.waitForSelector('.try-tile'); await ip.click('.try-tile.a .try-see'); await ip.click('.try-go');
      await ip.waitForSelector('#loginModal', { state: 'visible' }); await ip.waitForSelector('[data-provider="facebook"]:visible'); assert(await ip.$eval('.login-more', (d) => d.open), 'opens when it is the only choice');
      assert(!(await ip.isVisible('[data-provider="google"]')), 'Google refuses in-app browsers');
      assert.match(await ip.textContent('#loginInApp'), /브라우저에서 열기/); assert(await ip.isVisible('#loginInApp'));
      if (await ip.isVisible('#emailAlt')) await ip.click('#emailAlt'); assert(await ip.isVisible('#loginEmail'));
    });
    await ip.close();
    const sp = await browser.newPage({ viewport: { width: 320, height: 700 } }); mock(sp, { login: false, providers: ['apple', 'naver', 'kakao', 'google', 'github'] });
    await step('login: Google, Kakao, Naver come first as large buttons, email stays below, fits 320px', async () => {
      await sp.goto(URL0 + '?lang=ko#/credits'); await sp.waitForSelector('.social:not([hidden])', { state: 'attached' });
      await sp.evaluate(() => document.querySelector('#loginBtn').click()); await sp.waitForSelector('#loginModal', { state: 'visible' });
      const order = await sp.$$eval('.social [data-provider]', (bs) => bs.filter((b) => b.checkVisibility()).map((b) => b.dataset.provider)); assert.deepEqual(order, ['google', 'kakao', 'naver'], 'Apple/GitHub folded away: ' + order);
      assert.match(await sp.textContent('[data-provider="naver"]'), /네이버로 계속하기/); assert(await sp.isVisible('.login-more summary'));
      const hs = await sp.$$eval('.social [data-provider]', (bs) => bs.filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect().height)); assert(hs.every((x) => x >= 48), 'touch targets ≥48px');
      assert(!(await sp.isVisible('#loginInApp'))); assert(await sp.isVisible('#emailAlt'));
      assert(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 320px');
    });
    await sp.close();
    const lp2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(lp2, { login: false, providers: ['google'] });
    await lp2.route('**/auth/v1/settings', async (r) => { await new Promise((res) => setTimeout(res, 1500)); r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ external: { email: true, google: true } }) }); });
    await step('login: provider settings arriving late do not hide the email the user is typing', async () => {
      await lp2.goto(URL0 + '?lang=ko#/credits'); await lp2.evaluate(() => document.querySelector('#loginBtn').click());
      await lp2.waitForSelector('#loginEmail:visible'); await lp2.fill('#loginEmail', 'me@ex.com');
      await lp2.waitForSelector('.social:not([hidden])', { state: 'attached', timeout: 5000 }); await lp2.waitForTimeout(100);
      assert(await lp2.isVisible('#loginEmail'), 'email field kept'); assert.equal(await lp2.inputValue('#loginEmail'), 'me@ex.com');
      assert(await lp2.isVisible('[data-provider="google"]'), 'Google still offered');
    });
    await lp2.close();
  }
  {   // 한국어로 길게 말하기: 중간에 쉬어도 끊기지 않고, '말하기 완료' 뒤 마지막 문장까지 확인·수정
    const vp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(vp, { credits: 50 });
    await vp.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1');
      const lines = [['승마장에서 말을 타는 여성을 찍어 줘.'], ['햇빛은 오후 느낌으로,'], ['만화 말고 실사 영상으로 만들어 줘.']];
      window.__sr = { starts: 0, stops: 0 };
      class FakeSR { constructor() { this.n = window.__sr.starts++; } start() { const L = lines[this.n]; setTimeout(() => {
          if (!L) return;   // 더 말하지 않음: '말하기 완료'를 기다린다
          const res = [Object.assign([{ transcript: L[0] }], { isFinal: true })]; this.onresult && this.onresult({ results: res, resultIndex: 0 });
          if (this.n < 2) setTimeout(() => this.onend && this.onend(), 30);   // 쉬는 동안 브라우저가 듣기를 끝냄
        }, 30); }
        stop() { window.__sr.stops++; setTimeout(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; });
    await step('voice: pauses do not end listening; review shows every sentence and can be edited before inserting', async () => {
      await vp.goto(URL0 + '?lang=ko'); await vp.waitForSelector('.quick textarea');
      await vp.fill('.quick textarea', ''); await vp.click('.quick .mic');
      await vp.waitForFunction(() => window.__sr.starts >= 3 && /실사 영상으로/.test(document.querySelector('#micSheet .mstx').textContent));
      assert.equal(await vp.isVisible('#micSheet .ms-ok'), true); assert.match(await vp.textContent('#micSheet .ms-ok'), /말하기 완료/);
      assert.match(await vp.textContent('#micSheet .mshint'), /잠깐 쉬어도 계속/);
      await vp.click('#micSheet .ms-ok'); await vp.waitForSelector('#micSheet .msedit:visible');
      const said = await vp.inputValue('#micSheet .msedit');
      assert.match(said, /^승마장에서 말을 타는 여성을 찍어 줘\. 햇빛은 오후 느낌으로, 만화 말고 실사 영상으로 만들어 줘\.$/, said);
      await vp.fill('#micSheet .msedit', said.replace('오후', '늦은 오후')); await vp.click('#micSheet .ms-ok');
      await vp.waitForSelector('#micSheet', { state: 'hidden' }); assert.match(await vp.inputValue('.quick textarea'), /늦은 오후 느낌으로, 만화 말고 실사 영상으로 만들어 줘\.$/);
    });
    await step('voice: "speak again" clears only what was just said; cancel restores the earlier text', async () => {
      await vp.fill('.quick textarea', '기존 메모'); await vp.evaluate(() => { window.__sr.starts = 0; });
      await vp.click('.quick .mic'); await vp.waitForFunction(() => window.__sr.starts >= 3); await vp.click('#micSheet .ms-ok'); await vp.waitForSelector('#micSheet .msedit:visible');
      await vp.click('#micSheet .ms-re'); assert.equal(await vp.inputValue('.quick textarea'), '기존 메모');
      await vp.waitForSelector('#micSheet[data-st="rec"]'); await vp.click('#micSheet .ms-x'); await vp.waitForSelector('#micSheet', { state: 'hidden' });
      assert.equal(await vp.inputValue('.quick textarea'), '기존 메모');
    });
    await vp.close();
  }
  {   // 만들기 전 확인: 종류·스타일·모델·길이·차감·잔액, 영상 요청인데 이미지 모델이면 경고, 자동 변경 없음
    const gp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const gs = mock(gp, { credits: 20, genConfirm: true });
    await step('confirm: an image request shows type, style, model, cost and balance and sends only after the user agrees', async () => {
      await gp.goto(URL0 + '?lang=ko#/image'); await gp.waitForSelector('#f_prompt');
      await gp.fill('#f_prompt', '승마장에서 말 타는 여성, 만화 말고 실사로'); await gp.click('#view .go'); await gp.waitForSelector('#genModal', { state: 'visible' });
      const sum = await gp.textContent('#genModal .gen-sum'); assert.match(sum, /종류이미지/); assert.match(sum, /스타일실사 사진/); const cr = +(sum.match(/차감(\d+) cr/) || [])[1]; assert(cr > 0, 'cost shown'); assert(sum.includes('잔액20 → ' + (20 - cr)), 'balance after shown');
      assert(!(await gp.isVisible('#genModal .gen-warn')), 'no video warning for a picture request');
      await gp.click('#genModal [data-g="x"]'); await gp.waitForSelector('#genModal', { state: 'hidden' }); assert.equal(gs.lastGenerate, undefined, 'cancel sends nothing');
      await gp.click('#view .go'); await gp.click('#genModal [data-g="ok"]'); await gp.waitForSelector('.grid .job');
      assert.equal(gs.lastGenerate.intent, 'image'); assert.equal(gs.lastGenerate.expectedCredits, cr); assert(gs.lastGenerate.model);
      assert.doesNotMatch(gs.lastGenerate.params.prompt, /Style:/, 'the text already says realistic, nothing appended');
    });
    await step('confirm: video wording on an image model warns and offers a switch, without switching on its own', async () => {
      gs.lastGenerate = undefined; await gp.fill('#f_prompt', '말 타는 장면을 영상으로'); await gp.click('#view .go'); await gp.waitForSelector('#genModal .gen-warn:visible');
      assert.match(await gp.textContent('#genModal .gen-warn'), /이미지 모델이라/); assert(await gp.isVisible('#genModal [data-g="switch"]'));
      await gp.click('#genModal [data-g="switch"]'); await gp.waitForFunction(() => location.hash === '#/video'); assert.equal(gs.lastGenerate, undefined, 'switch does not generate');
      assert.match(await gp.inputValue('#f_prompt'), /말 타는 장면을 영상으로/);
    });
    await step('confirm: with 20 credits a 60-credit video is blocked before any dialog and is not turned into an image', async () => {
      const before = gs.lastGenerate; await gp.click('#view .go'); await gp.waitForTimeout(400);
      assert(!(await gp.isVisible('#genModal')), 'no confirm when the balance is short'); assert.equal(gs.lastGenerate, before, 'nothing sent');
    });
    await step('confirm: no style in the text lets the user pick one, and the choice is added to the prompt', async () => {
      await gp.goto(URL0 + '?lang=ko#/image'); await gp.waitForSelector('#f_prompt'); await gp.fill('#f_prompt', '해변의 카페'); await gp.click('#view .go');
      await gp.waitForSelector('#genModal', { state: 'visible' }); assert.match(await gp.textContent('#genModal .gen-sum'), /지정 안 함/);
      await gp.click('#genModal .gen-chips [data-s="real"]'); assert.match(await gp.textContent('#genModal .gen-sum'), /스타일실사 사진/);
      await gp.click('#genModal [data-g="ok"]'); await gp.waitForFunction(() => true); for (let i = 0; i < 30 && !(gs.lastGenerate && /해변/.test(gs.lastGenerate.params.prompt)); i++) await gp.waitForTimeout(100);
      assert.match(gs.lastGenerate.params.prompt, /해변의 카페[\s\S]*Style: photorealistic photo/);
    });
    await gp.close();
  }

  {   // 출시 관문: 같은 사용자 흐름에서 말하기(25초, 쉼 2번) → 형식·스타일 확인 → 결과가 요청과 맞는지 사람이 확인
    const fp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const fs0 = mock(fp, { credits: 20, genConfirm: true, doneSheet: true });
    await fp.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1');
      const lines = ['승마장에서 갈색 말을 탄 삼십대 여성이 천천히 걷고 있어요.', '오후 햇빛이 비스듬히 들어오고,', '만화 말고 실사 영상으로 만들어 줘.'];
      window.__sr = { starts: 0 };
      class FakeSR { constructor() { this.n = window.__sr.starts++; } start() { const L = lines[this.n]; setTimeout(() => { if (!L) return;
          this.onresult && this.onresult({ results: [Object.assign([{ transcript: L }], { isFinal: true })], resultIndex: 0 });
          if (this.n < 2) setTimeout(() => this.onend && this.onend(), 30); }, 30); }
        stop() { setTimeout(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; });
    const said = '승마장에서 갈색 말을 탄 삼십대 여성이 천천히 걷고 있어요. 오후 햇빛이 비스듬히 들어오고, 만화 말고 실사 영상으로 만들어 줘.';
    await step('gate: the whole spoken request survives two pauses and reaches the confirm step with video and realistic intent', async () => {
      await fp.goto(URL0 + '?lang=ko'); await fp.waitForSelector('.quick textarea'); await fp.click('.quick .chip[data-k=image]');
      await fp.fill('.quick textarea', ''); await fp.click('.quick .mic');
      await fp.waitForFunction(() => window.__sr.starts >= 3 && /실사 영상으로/.test(document.querySelector('#micSheet .mstx').textContent));
      await fp.click('#micSheet .ms-ok'); await fp.waitForSelector('#micSheet .msedit:visible');
      assert.equal(await fp.inputValue('#micSheet .msedit'), said, 'last sentence kept');
      await fp.click('#micSheet .ms-ok'); await fp.waitForSelector('#micSheet', { state: 'hidden' });
      assert.equal(await fp.inputValue('.quick textarea'), said);
      await fp.click('.quick .go'); await fp.waitForSelector('#genModal', { state: 'visible' });
      const sum = await fp.textContent('#genModal .gen-sum'); assert.match(sum, /종류이미지/); assert.match(sum, /스타일실사 사진/, '"만화 말고" reads as realistic');
      assert.match(await fp.textContent('#genModal .gen-warn'), /이미지 모델이라/, 'video wording on the image tab is pointed out');
      assert.match(await fp.textContent('#genModal .gen-note'), /그대로 모델에 전달/, 'Korean-only text: say it is sent as written');
      await fp.click('#genModal [data-g="switch"]'); await fp.waitForFunction(() => location.hash === '#/video');
      assert.equal(await fp.inputValue('#f_prompt'), said); assert.equal(fs0.lastGenerate, undefined, 'nothing generated or charged yet');
    });
    await step('gate: 20 credits cannot buy the video, so nothing is sent and it is not swapped for an image', async () => {
      await fp.click('#view .go'); await fp.waitForTimeout(400);
      assert(!(await fp.isVisible('#genModal'))); assert.equal(fs0.lastGenerate, undefined); assert.equal(fs0.credits, 20);
      assert(await fp.isVisible('#payModal'), 'the top-up sheet explains the shortfall instead'); await fp.click('#payClose');
    });
    await step('gate: with enough credits the confirm shows video, realistic, seconds and the charge; "not what I asked" never remakes on its own', async () => {
      fs0.credits = 300; await fp.goto(URL0 + '?lang=ko#/video'); await fp.reload(); await fp.waitForSelector('#f_prompt'); await fp.waitForFunction(() => document.querySelector('#creditNum').textContent === '300'); await fp.fill('#f_prompt', said);
      await fp.click('#view .go'); await fp.waitForSelector('#genModal', { state: 'visible' });
      const sum = await fp.textContent('#genModal .gen-sum'); assert.match(sum, /종류영상/); assert.match(sum, /스타일실사 사진/); assert.match(sum, /길이\d+초/);
      const cr = +(sum.match(/차감([\d,]+) cr/) || [])[1].replace(/,/g, ''); assert(!(await fp.isVisible('#genModal .gen-warn')));
      await fp.click('#genModal [data-g="ok"]'); await fp.waitForSelector('#doneSheet video', { timeout: 12000 });
      assert.equal(fs0.lastGenerate.intent, 'video'); assert.equal(fs0.lastGenerate.expectedCredits, cr); assert.equal(fs0.lastGenerate.params.prompt, said);
      assert.match(await fp.textContent('#doneSheet h3'), /결과가 나왔어요/); assert.match(await fp.textContent('#doneSheet'), /요청과 맞나요/);
      const sent = fs0.lastGenerate; await fp.click('#doneSheet [data-a="qcbad"]'); await fp.waitForSelector('#doneSheet', { state: 'detached' });
      await fp.waitForSelector('#f_prompt'); assert.equal(await fp.inputValue('#f_prompt'), said, 'back to the form with the same words to fix');
      await fp.waitForTimeout(500); assert.equal(fs0.lastGenerate, sent, 'no automatic paid retry');
      await fp.goto(URL0 + '?lang=ko#/jobs'); await fp.waitForSelector('.job .tag-bad');
      assert.match(await fp.textContent('.job'), /요청과 다름/); assert.match(await fp.textContent('.job .qc-bad'), /자동으로 다시 만들지 않아요/);
      assert.equal(await fp.locator('.job [data-a="share"]').count(), 0, 'a wrong result is not offered for showing off');
      assert.equal(await fp.locator('.job [data-a="gift"]').count(), 0);
      assert.equal(await fp.locator('.job [data-a="help"]').count(), 1);
    });
    await step('gate: an image result asks the same question on its card; "yes" just records it', async () => {
      await fp.goto(URL0 + '?lang=ko#/image'); await fp.waitForSelector('#f_prompt'); await fp.fill('#f_prompt', 'a red apple on a table, photorealistic');
      await fp.click('#view .go'); await fp.click('#genModal [data-g="ok"]');
      await fp.goto(URL0 + '?lang=ko#/jobs'); await fp.waitForSelector('.job .qc [data-a="qcok"]', { timeout: 12000 });
      assert.equal(await fp.locator('.job').first().locator('.qc').count(), 1);
      await fp.locator('.job').first().locator('[data-a="qcok"]').click(); await fp.waitForFunction(() => !document.querySelector('.job .qc'));
      assert.equal(await fp.locator('.job').first().locator('[data-a="share"]').count(), 1);
    });
    await fp.close();
  }

  {   // 기기 언어: 목록에 한국어가 있으면 일본어가 앞에 있어도 한국어, 한국어가 없으면 첫 지원 언어
    for (const [langs, tz, want] of [[['ja-JP', 'ko-KR'], 'Asia/Tokyo', 'ko'], [['ja-JP', 'en-US'], 'Asia/Tokyo', 'ja'], [['ja-JP'], 'Asia/Seoul', 'ko'], [['en-US'], 'Asia/Seoul', 'en']]) {
      const lp = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: tz }); mock(lp, { login: false, lang: null });
      await lp.addInitScript((l) => Object.defineProperty(navigator, 'languages', { get: () => l }), langs);
      await step('language: device list ' + langs.join(',') + ' in ' + tz + ' opens in ' + want, async () => {
        await lp.goto(URL0); await lp.waitForSelector('#loginBtn'); await lp.waitForTimeout(300);
        assert.equal(await lp.evaluate(() => document.documentElement.lang), want);
      });
      await lp.close();
    }
  }

  // 로그인 후
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const st = mock(page, { credits: 600 });
  await page.goto(URL0); await page.waitForSelector('.hero');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'home.png') });
  await step('credit badge shows balance', async () => { assert.equal(await page.textContent('#creditNum'), '600'); });
  await step('quick create image → completes', async () => {
    await page.click('.quick .chip[data-k=image]'); await page.fill('.quick textarea', '수박 에이드 광고'); await page.click('.quick .go');
    await page.waitForSelector('.grid .job'); assert.equal(st.lastGenerate.model, 'flux-dev');
    await page.waitForSelector('.grid .job img', { state: 'attached', timeout: 12000 });
    await page.waitForSelector('.grid .job img', { timeout: 12000 });
    assert.equal(await page.textContent('#creditNum'), '596');
  });
  await step('image → video handoff prefills start image', async () => {
    await page.click('.grid .job [data-a="video"]'); await page.waitForSelector('.studio .model');
    assert.equal(await page.textContent('#title'), '비디오 스튜디오');
    assert(await page.locator('.fields .drop img').count() === 1, 'start image shown');
  });
  await step('video model switch updates per-second cost', async () => {
    await page.click('.model:has-text("Kling")');
    assert.match(await page.textContent('.model:has-text("Kling") em'), /15–23cr\/s/);
    await page.click('.chip:has-text("10")');
    assert.match(await page.textContent('.cv'), /^150 크레딧/);
    await page.click('.chip:has-text("on")');
    assert.match(await page.textContent('.cv'), /^230 크레딧/);
    await page.fill('#f_prompt', '천천히 다가가는 카메라'); await page.click('.form .go');
    await page.waitForFunction(() => /남은 크레딧/.test(document.querySelector('.form .note').textContent));
    assert.equal(st.lastGenerate.model, 'kling'); assert(st.lastGenerate.params.image.startsWith('data:image/svg'));
    assert.equal(st.lastGenerate.params.duration, 10); assert.equal(st.lastGenerate.params.audio, 'on');
  });
  await step('video tabs: motion mode bills by uploaded clip length', async () => {
    const clip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clip-')), 'm.mp4');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=4.2', '-c:v', 'libvpx-vp9', '-y', clip]);
    assert.equal(await page.locator('.vtabs button').count(), 6);
    await page.click('.vtabs button:has-text("모션 따라하기")');
    await page.waitForSelector('.model:has-text("모션 따라하기")');
    assert.equal(await page.locator('.models .model').count(), 1);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'motion.png') });
    await page.setInputFiles('.fields .sec:has-text("동작 영상") input[type=file]', clip);
    await page.waitForFunction(() => /^50 크레딧/.test(document.querySelector('.cv').textContent));
    await page.click('.vtabs button:has-text("텍스트 → 비디오")');
    await page.waitForSelector('.model:has-text("Kling")');
    const lbls = await page.locator('.fields .lbl').allTextContents(); assert(!lbls.some((x) => /이미지/.test(x)), 'text→video hides the start image: ' + lbls.join('|'));
  });
  await step('presets: chosen camera moves are added to the prompt', async () => {
    await page.click('.vtabs button:has-text("텍스트 → 비디오")'); await page.waitForSelector('.presetbox');
    await page.click('.model:has-text("Seedance 2.0 Fast")');
    await page.click('.presetbox .chip:has-text("드론 항공샷")'); await page.click('.presetbox .chip:has-text("골든아워")');
    await page.click('.presetbox .chip:has-text("골든아워")');   // 다시 누르면 해제
    await page.fill('#f_prompt', '바닷가 마을'); await page.click('.form .go');
    await page.waitForFunction(() => /남은 크레딧/.test(document.querySelector('.form .note').textContent));
    assert.equal(st.lastGenerate.params.prompt, '바닷가 마을\n\nStyle: sweeping aerial drone shot');
  });
  await step('gallery remix: prompt is prefilled in the studio', async () => {
    await page.goto(URL0 + '#/'); await page.waitForSelector('.show-more'); await page.click('.show-more > summary'); await page.waitForSelector('.remix[data-remix="hf_perfume"]');
    await page.click('.remix[data-remix="hf_perfume"]'); await page.waitForSelector('#f_prompt');
    assert.match(await page.inputValue('#f_prompt'), /^Luxury perfume bottle/);
    assert.equal(await page.getAttribute('.model[aria-pressed="true"]', 'data-model'), 'seedance-fast');
    assert(await page.isVisible('.chip[aria-pressed="true"]:has-text("9:16")'));
    await page.goto(URL0 + '#/'); await page.click('.show-more > summary'); await page.click('.remix[data-remix="im_supercar"]'); await page.waitForSelector('#f_prompt');
    assert.match(await page.inputValue('#f_prompt'), /red supercar/); assert.equal(await page.textContent('#title'), '이미지 스튜디오');
    await page.goto(URL0 + '#/video'); await page.waitForSelector('.model[data-model="seedance-fast"]');
  });
  await step('nudges: upgrade button and promo for non-subscribers, low-credit bar hides for today', async () => {
    assert(await page.isVisible('#upBtn')); assert(await page.isVisible('#sidePromo'));
    assert(!(await page.isVisible('#lowBar')), 'enough credits: no low bar');
    const lp = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(lp, { credits: 15 });
    await lp.goto(URL0 + '#/image'); await lp.waitForSelector('#lowBar:not([hidden])');
    assert.match(await lp.textContent('#lowBar'), /크레딧이 15 남았어요/);
    await lp.click('#lowBar .x'); assert(!(await lp.isVisible('#lowBar')));
    await lp.reload(); await lp.waitForSelector('.studio'); await lp.waitForTimeout(400); assert(!(await lp.isVisible('#lowBar')), 'hidden for today');
    await lp.close();
    const sp = await browser.newPage({ viewport: { width: 1280, height: 800 } }); mock(sp, { subscribed: true });
    await sp.goto(URL0); await sp.waitForSelector('.hero'); await sp.waitForTimeout(500);
    assert(!(await sp.isVisible('#upBtn')) && !(await sp.isVisible('#sidePromo')), 'subscribers see no upsell');
    await sp.close();
  });
  await step('insufficient credits blocked client-side', async () => {
    await page.click('.model[data-model="seedance-pro"]'); await page.click('.chip:text-is("15")'); await page.click('.chip:text-is("1080p")');
    assert.match(await page.textContent('.cv'), /^1,365 크레딧/);
    await page.fill('#f_prompt', 'x'); await page.click('.form .go');
    assert.match(await page.textContent('.form .note'), /크레딧이 부족/);
  });
  await step('audio + tools forms render', async () => {
    await page.goto(URL0 + '#/audio'); await page.waitForSelector('#f_text'); assert(await page.isVisible('.chip:has-text("차분한 여성")'));
    await page.goto(URL0 + '#/tools'); await page.waitForSelector('.model:has-text("배경 제거")');
    await page.click('.model:has-text("프레임 보간")'); assert(await page.isVisible('.drop'));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'tools.png') });
  });
  await step('character create → use in image studio', async () => {
    await page.goto(URL0 + '#/characters'); await page.waitForSelector('#cn');
    await page.fill('#cn', '민지'); await page.fill('#cd', '단발 검은 머리, 둥근 안경');
    await page.click('.form .go'); await page.waitForSelector('.char h3:has-text("민지")');
    await page.click('.char [data-a="img"]'); await page.waitForSelector('.ctx');
    await page.fill('#f_prompt', '카페에서 웃는 모습'); await page.click('.form .go');
    await page.waitForFunction(() => /남은 크레딧/.test(document.querySelector('.form .note').textContent));
    assert.match(st.lastGenerate.params.prompt, /^\[민지\] 단발/);
  });
  await step('canvas: add from tray and drag', async () => {
    await page.goto(URL0 + '#/canvas'); await page.waitForSelector('.tray button');
    await page.click('.tray button'); await page.waitForSelector('.node'); await page.evaluate(() => window.scrollTo(0, 0));
    const hd = await page.locator('.node .handle').boundingBox();
    await page.mouse.move(hd.x + 20, hd.y + 8); await page.mouse.down(); await page.mouse.move(hd.x + 220, hd.y + 108, { steps: 5 }); await page.mouse.up();
    const b = await page.evaluate(() => JSON.parse(localStorage.getItem('vstudio.board.u1')).nodes[0]);
    assert(b.x > 150, 'moved ' + b.x);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'canvas.png') });
  });
  await step('jobs: delete then undo', async () => {
    await page.goto(URL0 + '#/jobs'); await page.waitForSelector('.grid .job');
    const n = await page.locator('.grid .job').count();
    await page.click('.grid .job [data-a="del"]'); assert.equal(await page.locator('.grid .job').count(), n - 1);
    await page.click('#toastAct'); await page.waitForFunction((n) => document.querySelectorAll('.grid .job').length === n, n);
    assert.equal(st.lastAction, 'restore');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'jobs.png') });
  });
  await step('credits page: Toss KRW first in Korean, ledger, plans', async () => {
    await page.goto(URL0 + '#/credits'); await page.waitForSelector('.methods .chip');
    assert.equal(await page.textContent('.methods .chip[aria-pressed="true"]'), '카드 (원화)');
    assert(!(await page.textContent('.methods')).includes('간편결제'), 'unapproved wallets are not offered');
    assert.equal(await page.locator('.topup .pack').count(), 2);
    assert(await page.isVisible('.pack:has-text("₩25,900")')); assert(await page.isVisible('td:has-text("가입 보너스")'));
    assert.equal(await page.locator('.subsec .pack').count(), 2);
    // 자주 묻는 질문: 11개, 닫힌 상태로 시작, 누르면 답이 보이고 환불 링크에 언어가 붙는다
    assert.equal(await page.locator('.faq-i').count(), 11);
    assert(!(await page.isVisible('.faq-i:nth-of-type(8) div')));
    await page.click('.faq-i:has-text("환불받을 수 있나요") summary');
    assert.equal(await page.getAttribute('.faq-i[open] a', 'href'), 'legal.html?doc=refund&lang=ko');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'credits-ko.png'), fullPage: true });
  });
  await step('stripe checkout round-trip confirms and adds credits', async () => {
    await page.click('.methods .chip:has-text("Stripe")');
    assert(await page.isVisible('.pack:has-text("$15.00")'));
    const before = Number((await page.textContent('#creditNum')).replace(/,/g, ''));
    await page.click('.topup .pack:has-text("$15.00")'); await page.click('.payzone .go');
    await page.waitForFunction((b) => Number(document.querySelector('#creditNum').textContent.replace(/,/g, '')) === b + 1000, before, { timeout: 15000 });
    assert(st.payCalls.some((c) => c.action === 'stripe-confirm' && c.sessionId === 'cs_test_returnedsession'));
    assert(!page.url().includes('stripe='), 'return params cleaned');
  });
  await step('AI 연결: before the limited beta only admins make keys; key shown once and filled into Claude/ChatGPT/API snippets', async () => {
    // 제한 베타 전: 일반 계정은 메뉴·설정 카드·새 키 만들기가 없고 안내만, 이미 만든 키는 보고 폐기할 수 있다
    await page.goto(URL0 + '#/connect'); await page.waitForSelector('.cn-beta'); await page.waitForSelector('.keys');
    assert(!(await page.$('.keyform')), 'no new keys before the limited beta'); assert(await page.isHidden('#connectLink'));
    assert.match(await page.textContent('.cn-beta'), /제한 베타/);
    await page.goto(URL0 + '#/settings'); await page.waitForSelector('.langs .chip'); await page.waitForTimeout(300); assert(!(await page.$('a[href="#/connect"].btn')));
    const cp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(cp, { admin: true, credits: 600 });
    await cp.goto(URL0 + '#/connect'); await cp.waitForSelector('.keyform'); assert(!(await cp.$('.cn-beta'))); await cp.waitForSelector('#connectLink:not([hidden])', { state: 'attached' });
    assert.match(await cp.textContent('.cn-body'), /키를 만들면/);
    await cp.fill('.keyform input', 'Claude Desktop'); await cp.click('.keyform button');
    await cp.waitForSelector('.newkey code'); assert.match(await cp.textContent('.newkey code'), /^vs_a{40}$/);
    await cp.waitForSelector('.keyrow:has-text("Claude Desktop")');
    const urls = await cp.locator('.cn-body code').allTextContents();
    assert(!urls.some((u) => /\/mcp\/vs_/.test(u)), 'no connection URL with the key inside: ' + urls.join('|'));
    assert.match(await cp.textContent('.cn-body .cn-soon'), /OAuth/);
    assert.match(await cp.textContent('.cn-body'), /claude mcp add --transport http rhema .*\/studio\/mcp --header "Authorization: Bearer vs_a{40}"/);
    await cp.click('.cn-tabs button:has-text("ChatGPT")');
    assert.match(await cp.textContent('.cn-body'), /openapi\.json/); assert.match(await cp.textContent('.cn-body'), /legal\.html/);
    assert.doesNotMatch(await cp.textContent('.cn-body'), /\/mcp\/vs_/); assert.match(await cp.textContent('.cn-body .cn-soon'), /ChatGPT/);
    for (const tab of await cp.locator('.cn-tabs button').allTextContents()) { await cp.click('.cn-tabs button:has-text("' + tab + '")'); assert.doesNotMatch(await cp.textContent('.cn-body'), /\/mcp\/vs_/, tab); }
    await cp.click('.cn-tabs button:has-text("ChatGPT")');
    await cp.click('.cn-tabs button:has-text("REST API")');
    assert.match(await cp.textContent('.cn-body pre'), /curl -X POST .*\/api\/v1\/generate/);
    assert.equal(await cp.locator('.cn-list li').count(), 4);
    await cp.click('.cn-tabs button:has-text("Claude")'); if (SHOTS) await cp.screenshot({ path: path.join(SHOTS, 'connect.png'), fullPage: true });
    await cp.goto(URL0 + '#/settings'); await cp.waitForSelector('a[href="#/connect"].btn'); await cp.close();
  });
  await step('canvas layout syncs to server', async () => {
    await page.goto(URL0 + '#/canvas'); await page.waitForSelector('.node');
    await page.waitForTimeout(1300);
    assert(st.board && st.board.data.nodes.length >= 1, 'board posted');
  });
  await step('admin link hidden for non-admin; legal links present', async () => {
    // 스타일시트가 중간에 깨지면(닫히지 않은 @media 등) 데스크톱 화면이 무너진다
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.legal')).display), 'flex', 'stylesheet parsed to the end');
    assert(await page.isHidden('#adminLink'));
    assert.equal(await page.locator('#legalLinks a').count(), 3);
    assert(await page.isVisible('#loginBtn') === false);
  });
  await page.close();

  // PayPal만 켜진 경우
  {
    const pp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const pst = mock(pp, { paypalOnly: true });
    await pp.route('https://www.paypal.com/**', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.__ppNs=(document.currentScript&&document.currentScript.dataset.namespace)||"paypal";window[window.__ppNs]={Buttons:function(o){return{render:function(el){window.__ppOpts=o;el.insertAdjacentHTML("beforeend","<div class=fake-pp>PayPal</div>");}};}};' }));
    await step('paypal-only: one method, USD packs, monthly plans via PayPal', async () => {
      await pp.goto(URL0 + '#/credits'); await pp.waitForSelector('.methods .chip');
      assert.equal(await pp.locator('.methods .chip').count(), 1); assert.equal(await pp.textContent('.methods .chip'), 'PayPal');
      assert(await pp.isVisible('.pack:has-text("$15.00")'));
      assert.equal(await pp.locator('.subsec .pack').count(), 2);
      await pp.click('.subsec .pack:has-text("$9.00") button');
      // USD 금액을 먼저 보여 주고, 확인 체크 전에는 PayPal 버튼을 열지 않는다
      await pp.waitForSelector('.subsec .pp-usd'); assert.match(await pp.textContent('.subsec .pp-usd'), /미국 달러\(USD\).*\$9\.00 \(USD\) · 매월/);
      assert(await pp.isDisabled('.subsec .pp-usd .pp-go')); assert.equal((pst.payCalls || []).filter((c) => c.action === 'paypal-sub-plan').length, 0, 'no plan call before agreeing');
      await pp.check('.subsec .pp-usd input'); await pp.click('.subsec .pp-usd .pp-go'); await pp.waitForSelector('.subsec .fake-pp');
      assert(pst.payCalls.some((c) => c.action === 'paypal-sub-plan' && c.planId === 'monthly-basic' && c.currency === 'USD'));
      // 취소하면 안내가 돌아오고, 승인만 되고 정산 전이면 '결제 확인 중' + 다시 확인 (완료 토스트 없음)
      await pp.evaluate(() => window.__ppOpts.onCancel());
      assert.match(await pp.textContent('.subsec'), /결제를 취소했어요/);
      pst.subStatus = 'APPROVED';
      await pp.evaluate(() => window.__ppOpts.onApprove({ subscriptionID: 'I-TEST123456' }));
      await pp.waitForFunction(() => /승인 완료 · 결제 확인 중/.test(document.querySelector('.subsec').textContent), null, { timeout: 9000 });
      assert.equal(pst.payCalls.filter((c) => c.action === 'paypal-sub-confirm').length, 2, 'checks twice before saying pending');
      assert.ok(!(await pp.isVisible('#toast')) || !/구독이 시작/.test(await pp.textContent('#toastText')), 'no "subscription started" toast before settlement');
      pst.subStatus = 'ACTIVE';   // PayPal은 ACTIVE여도 거래·크레딧이 아직이면 완료가 아니다
      await pp.click('.subsec button:has-text("다시 확인")');
      await pp.waitForFunction(() => /승인 완료 · 결제 확인 중/.test(document.querySelector('.subsec').textContent) && document.querySelector('.subsec button:not([disabled])'), null, { timeout: 5000 });
      assert.ok(!(await pp.isVisible('#toast')) || !/구독이 시작/.test(await pp.textContent('#toastText')), 'ACTIVE alone is not shown as done');
      pst.subSettled = true;
      await pp.click('.subsec button:has-text("다시 확인")');
      await pp.waitForFunction(() => /700/.test(document.querySelector('#toastText').textContent), null, { timeout: 5000 });
      await pp.waitForFunction(() => !/결제 확인 중/.test(document.querySelector('.subsec') ? document.querySelector('.subsec').textContent : ''), null, { timeout: 5000 });
      // 구독 카드: 1회 충전보다 싸다는 표시와 혜택, 결제 안심 문구
      assert.match(await pp.textContent('.subsec .pack:has-text("$25.00") .subref'), /1회 충전 단가로 환산 \$30\.00 -17%/); assert.equal(await pp.locator('.subsec .pack:has-text("$25.00") .save').count(), 0, 'one discount number per card');
      assert.equal(await pp.locator('.subsec .pack').first().locator('.perks li').count(), 3);
      assert(await pp.isVisible('.trust a[href*="doc=refund"]'));
      // 팩을 고르면 결제 버튼 위에 무엇을 사는지 요약
      await pp.click('.topup .pack:has-text("1,000 cr")');
      await pp.waitForSelector('.payzone .paysum'); assert.match(await pp.textContent('.payzone .paysum'), /1,000 cr.*\$15\.00/);
      assert.equal(await pp.locator('.subsec .pack').count(), 2); assert(await pp.isVisible('.subsec .pack:has-text("/월")'), 'picking a pack must not replace the plans');
      // 연 결제로 바꾸면 연간 플랜만, 월 환산가와 할인율 표시
      await pp.click('.subsec .billsw button[data-b="year"]');
      assert.equal(await pp.locator('.subsec .pack').count(), 2);
      const yt = await pp.textContent('.subsec .pack:has-text("$240.00")');
      assert.match(yt, /\/년/); assert.match(yt, /월 \$20\.00 꼴/); assert.match(yt, /월 결제 12개월 \$\d+\.\d\d -\d+%/); assert.match(yt, /1년치 21,000 크레딧/);
      await pp.click('.subsec .pack:has-text("$240.00") button'); await pp.waitForSelector('.subsec .pack:has-text("$240.00") .pp-usd');
      assert.match(await pp.textContent('.subsec .pack:has-text("$240.00") .pp-usd'), /\$240\.00 \(USD\) · 매년/);
      await pp.check('.subsec .pack:has-text("$240.00") .pp-usd input'); await pp.click('.subsec .pack:has-text("$240.00") .pp-usd .pp-go'); await pp.waitForSelector('.subsec .pack:has-text("$240.00") .fake-pp');
      assert(pst.payCalls.some((c) => c.action === 'paypal-sub-plan' && c.planId === 'yearly-pro'));
      await pp.click('.subsec .billsw button[data-b="month"]'); assert.equal(await pp.locator('.subsec .pack:has-text("/월")').count(), 2);
      if (SHOTS) await pp.screenshot({ path: path.join(SHOTS, 'credits-paypal.png'), fullPage: true });
    });
    await step('paypal one-time: server USD amount first, agree, currency=USD, 409 re-confirm, settled=false is processing', async () => {
      pst.ppPricing = { packages: [{ id: 'starter', USD: '5.00' }, { id: 'creator', amount: '16.00', currency: 'USD' }] };   // 배열 카탈로그도 읽는다
      await pp.reload(); await pp.goto(URL0 + '#/credits'); await pp.waitForSelector('.topup .pack:has-text("1,000 cr")');
      await pp.click('.topup .pack:has-text("1,000 cr")'); await pp.waitForSelector('.payzone .pp-usd');
      assert.match(await pp.textContent('.payzone .paysum'), /\$16\.00 USD/, 'server paypalPricing wins');
      assert.match(await pp.textContent('.payzone .pp-usd'), /\$16\.00 \(USD\)/); assert.match(await pp.textContent('.payzone .pp-usd'), /환율/);
      assert(await pp.isDisabled('.payzone .pp-go')); assert.equal(await pp.locator('.payzone .fake-pp').count(), 0, 'no PayPal button before agreeing');
      assert.equal((pst.payCalls || []).filter((c) => c.action === 'paypal-create').length, 0);
      assert.ok(!(await pp.evaluate(() => Object.keys(localStorage).some((k) => /USD|agree/i.test(localStorage.getItem(k) || '') && /pp|paypal/i.test(k)))), 'agreement not stored');
      await pp.check('.payzone .pp-usd input'); await pp.click('.payzone .pp-go'); await pp.waitForSelector('.payzone .fake-pp');
      // 409: 통화·금액 재확인 → 최신 정보로 다시 동의 받기
      pst.create409 = 1; pst.ppPricing = { packages: { creator: '17.00' } };
      await pp.evaluate(() => window.__ppOpts.createOrder().catch(() => window.__ppOpts.onError(new Error('x'))));
      await pp.waitForFunction(() => /최신 USD 금액을 다시 확인/.test(document.querySelector('.note') ? document.body.textContent : '') && document.querySelector('.payzone .pp-usd'), null, { timeout: 5000 });
      assert.match(await pp.textContent('.payzone .pp-usd'), /\$17\.00 \(USD\)/); assert(await pp.isDisabled('.payzone .pp-go'));
      await pp.check('.payzone .pp-usd input'); await pp.click('.payzone .pp-go'); await pp.waitForSelector('.payzone .fake-pp');
      const oid = await pp.evaluate(() => window.__ppOpts.createOrder()); assert.equal(oid, 'PP-ORDER1');
      const cc = pst.payCalls.filter((c) => c.action === 'paypal-create'); assert(cc.length === 2 && cc.every((c) => c.currency === 'USD' && c.packageId === 'creator')); assert.deepEqual(cc.map((c) => c.amount), ['16.00', '17.00'], 'sends the amount the customer confirmed');
      // settled=false → 처리 중, 완료·크레딧 표시 없음
      pst.capPending = true; const before = pst.credits;
      await pp.evaluate(() => window.__ppOpts.onApprove({ orderID: 'PP-ORDER1' }));
      await pp.waitForFunction(() => /결제를 처리하고 있어요/.test(document.body.textContent), null, { timeout: 5000 });
      assert.ok(!/크레딧이 들어왔|1,000 크레딧/.test(await pp.textContent('.payzone')), 'no credit claim while processing'); assert.equal(pst.credits, before);
      for (const w of [320, 390]) { await pp.setViewportSize({ width: w, height: 800 }); assert.ok(await pp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'fits ' + w); }
      await pp.setViewportSize({ width: 1280, height: 860 }); pst.capPending = false; pst.ppPricing = null;
      // 구독 플랜 409: 재확인 안내 후 '구독하기' 버튼이 돌아오고 PayPal 버튼은 사라진다
      pst.subPlan409 = 1; await pp.click('.subsec .pack:has-text("$9.00") button'); await pp.check('.subsec .pack:has-text("$9.00") .pp-usd input'); await pp.click('.subsec .pack:has-text("$9.00") .pp-go');
      await pp.waitForFunction(() => /최신 USD 금액을 다시 확인/.test(document.querySelector('.subsec .subnote').textContent), null, { timeout: 5000 });
      assert(await pp.isVisible('.subsec .pack:has-text("$9.00") button.primary')); assert.equal(await pp.locator('.subsec .pack:has-text("$9.00") .ppsub').count(), 0);
    });
    await pp.close();
    await step('cookie consent: off by default, reject = 0 tracker requests and no source stored, analytics only = no ad requests, withdraw clears', async () => {
      const cp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const cst = mock(cp, { noConsent: true });
      await cp.addInitScript(() => { window.__rhemaTrack = { metaPixel: '123456', ga4: 'G-TEST1' }; });
      const reqs = { ga: 0, fb: 0 };
      await cp.route('https://www.googletagmanager.com/**', (r) => { reqs.ga++; r.fulfill({ contentType: 'application/javascript', body: '' }); });
      await cp.route('https://connect.facebook.net/**', (r) => { reqs.fb++; r.fulfill({ contentType: 'application/javascript', body: '' }); });
      await cp.goto(URL0 + '?lang=ko&utm_source=ig&utm_campaign=seoul#/'); await cp.waitForSelector('#ckBar');
      assert.equal(reqs.ga + reqs.fb, 0, 'nothing before a choice'); assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.src')), null);
      const bx = await cp.$$eval('#ckBar .ck-row .btn', (b) => b.map((x) => [x.textContent, Math.round(x.getBoundingClientRect().width), Math.round(x.getBoundingClientRect().height), getComputedStyle(x).backgroundColor]));
      assert.deepEqual(bx.map((x) => x[0]), ['거부', '모두 허용']); assert.equal(bx[0][1], bx[1][1]); assert.equal(bx[0][2], bx[1][2]); assert.equal(bx[0][3], bx[1][3], 'reject looks the same as accept');
      assert.ok(await cp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await cp.click('#ckBar [data-ck-no]'); assert.equal(await cp.locator('#ckBar').count(), 0);
      const c0 = JSON.parse(await cp.evaluate(() => localStorage.getItem('vstudio.consent'))); assert.equal(c0.a, false); assert.equal(c0.m, false);
      await cp.reload(); await cp.waitForTimeout(400); assert.equal(await cp.locator('#ckBar').count(), 0, 'choice remembered');
      assert.equal(reqs.ga + reqs.fb, 0); assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.src')), null, 'no first-touch source without analytics consent');
      // 항목별: 분석만 켜면 GA만, 광고 SDK 요청 0. 동의 전 메모리 값이 그때 저장된다
      await cp.click('.ck-open'); await cp.waitForSelector('#ckBar .ck-opts:not([hidden])');
      assert.equal(await cp.locator('#ckBar .ck-opts input[disabled]').count(), 1);
      await cp.check('#ckBar [data-ck="a"]'); await cp.click('#ckBar [data-ck-pick]');
      await cp.waitForFunction(() => !document.getElementById('ckBar'));
      await cp.waitForTimeout(300); assert.ok(reqs.ga >= 1, 'analytics loads'); assert.equal(reqs.fb, 0, 'no ad requests with analytics only');
      assert.equal(JSON.parse(await cp.evaluate(() => localStorage.getItem('vstudio.src'))).utm_campaign, 'seoul');
      // 철회: 분석을 끄면 유입 기록 삭제 + 새로고침으로 SDK 내림
      await cp.click('.ck-open'); await cp.waitForSelector('#ckBar .ck-opts:not([hidden])'); await cp.uncheck('#ckBar [data-ck="a"]');
      await Promise.all([cp.waitForNavigation(), cp.click('#ckBar [data-ck-pick]')]);
      assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.src')), null, 'withdraw clears the source'); const g0 = reqs.ga;
      await cp.waitForTimeout(400); assert.equal(reqs.ga, g0, 'no analytics after withdrawal'); assert.equal(reqs.fb, 0);
      assert.equal((cst.payCalls || []).length, 0);
      await cp.close();
    });
  }

  // 관리자 화면
  {
    const ap = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(ap, { admin: true });
    await ap.goto(URL0); await ap.waitForSelector('#adminLink:not([hidden])');
    await step('admin sees dashboard', async () => {
      await ap.click('#adminLink'); await ap.waitForSelector('.statgrid');
      assert.equal(await ap.locator('.barrow').count(), 2);
      await ap.waitForSelector('#owner .own-body:has-text("대표 전용 통계입니다")');   // 관리자여도 대표가 아니면 서버가 거부
      if (SHOTS) await ap.screenshot({ path: path.join(SHOTS, 'admin.png') });
    });
    await ap.close();
  }
  // 홈: 한 줄을 영화 장면으로 (디렉터 미리보기 direct-preview)
  {
    const dp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ds = mock(dp, { credits: 100, dirState: 'slow' });
    const gens = []; dp.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/functions/v1/studio')) { const b = JSON.parse(r.postData()); if (b.action === 'generate') gens.push(b); } });
    await dp.goto(URL0); await dp.waitForSelector('#director .dir-card');
    await step('director: 4 example tabs, one suggestion (no credit), edit, apply fills the box without generating', async () => {
      assert.equal(await dp.locator('#director .dir-tab').count(), 4);
      assert.match(await dp.textContent('form.quick .dir-head h2'), /한 줄을 영화 장면으로/);
      assert.equal(await dp.evaluate(() => { const f = document.querySelector('form.quick'), t = f.querySelector('textarea'), d = f.querySelector('#director'); return !!(f.contains(d) && t.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING && f.querySelector('.dir-head').compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING); }), true, 'input lives inside the director block');
      await dp.click('#director .dir-tab[data-m="portrait"]');
      assert.equal(await dp.getAttribute('#director .dir-tab[data-m="portrait"]', 'aria-selected'), 'true');
      assert.match(await dp.textContent('#director .dir-card'), /창가에서 책을 읽는 노인/);
      await dp.focus('#director .dir-tab[data-m="portrait"]'); await dp.keyboard.press('ArrowLeft');
      assert.equal(await dp.getAttribute('#director .dir-tab[data-m="landscape"]', 'aria-selected'), 'true');
      await dp.click('#director .dir-use');
      assert.equal(await dp.inputValue('form.quick textarea[maxlength="20000"]'), '구름 위에 떠 있는 성');
      const before = ds.credits;
      await dp.click('#director .dir-go'); await dp.click('#director .dir-go', { force: true }).catch(() => {});
      assert.equal(await dp.isDisabled('#director .dir-go'), true);
      await dp.waitForSelector('#director .dir-shot');
      assert.equal(ds.dirBodies.length, 1, 'double click sends one request');
      assert.equal(ds.dirBodies[0].mode, 'landscape'); assert.equal(ds.dirBodies[0].shots, 1); assert.equal(ds.dirBodies[0].idea, '구름 위에 떠 있는 성');
      assert.equal(ds.credits, before, 'suggestion spends no credit');
      assert.match(await dp.textContent('#director .dir-orig'), /구름 위에 떠 있는 성/);
      assert.equal(await dp.locator('#director .dir-lock .dir-chip').count(), 2);
      await dp.fill('#director .dir-shot [data-f="camera"]', '드론 상승');
      assert.match(await dp.inputValue('#director .dir-prompt'), /Camera: 드론 상승/);
      await dp.click('#director .dir-more'); await dp.waitForSelector('#director .dir-shot >> nth=1');
      assert.equal(ds.dirBodies[1].shots, 2);
      await dp.fill('#director .dir-prompt', '내가 고친 프롬프트');
      await dp.click('#director .dir-apply');
      assert.equal(await dp.inputValue('form.quick textarea[maxlength="20000"]'), '내가 고친 프롬프트');
      assert.equal(await dp.getAttribute('form.quick .chip[data-k="video"]', 'aria-pressed'), 'true');
      assert.equal(gens.length, 0, 'apply never generates');
    });
    for (const w of [280, 360, 390, 1280]) {
      await step('director: no clipping or sideways scroll at ' + w + 'px', async () => {
        await dp.setViewportSize({ width: w, height: 844 });
        await dp.waitForTimeout(150);
        const r = await dp.evaluate(() => {
          const bad = [];
          document.querySelectorAll('#director button, #director .dir-tab, #director textarea, #director p, #director legend').forEach((e) => {
            const b = e.getBoundingClientRect(), s = document.querySelector('#director').getBoundingClientRect();
            if (b.width && (b.right > s.right + 1 || b.left < s.left - 1 || e.scrollWidth > e.clientWidth + 1 && e.tagName === 'BUTTON')) bad.push(e.className || e.tagName);
          });
          document.querySelectorAll('#director .dir-shot textarea').forEach((t) => { if (t.scrollHeight > t.clientHeight + 2) bad.push('clipped:' + t.dataset.f); });
          return { ov: document.documentElement.scrollWidth - innerWidth, bad };
        });
        assert.equal(r.ov, 0); assert.deepEqual(r.bad, []);
      });
    }
    await dp.setViewportSize({ width: 390, height: 844 });
    await step('director: "Generate video" is a separate button that submits the form', async () => {
      await dp.click('#director .dir-make');
      await dp.waitForTimeout(300);
      assert.equal(gens.length, 1); assert.match(JSON.stringify(gens[0]), /내가 고친 프롬프트/);
    });
    await dp.close();
    for (const [st, re, orig] of [['manual', /원문을 그대로/, true], ['unavailable', /준비 중/, true], ['invalid-input', /구체적으로/, false], ['error', /다시 시도/, false]]) {
      const pg = await browser.newPage({ viewport: { width: 360, height: 800 } }); mock(pg, { credits: 100, dirState: st });
      await pg.goto(URL0); await pg.waitForSelector('#director .dir-card');
      await step('director: ' + st + ' state shows a clear message', async () => {
        await pg.fill('form.quick textarea[maxlength="20000"]', '비 오는 밤, 빈 골목'); await pg.click('#director .dir-go');
        await pg.waitForSelector('#director .dir-msg');
        assert.match(await pg.textContent('#director .dir-msg'), re);
        assert.equal(await pg.locator('#director .dir-orig-go').count(), orig ? 1 : 0);
        if (st === 'error') { assert.equal(await pg.locator('#director .dir-retry').count(), 1); assert.equal(await pg.isDisabled('#director .dir-go'), false); }
      });
      await pg.close();
    }
    const gp2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(gp2, { login: false });
    await gp2.goto(URL0); await gp2.waitForSelector('#director .dir-card');
    await step('director: empty input asks for a line, guests are asked to sign in', async () => {
      await gp2.click('#director .dir-go'); assert.match(await gp2.textContent('#director .dir-note'), /먼저/);
      await gp2.click('#director .dir-use'); await gp2.click('#director .dir-go'); await gp2.waitForSelector('#loginModal', { state: 'visible' });
    });
    await gp2.close();
  }
  // 레마스 데이: 서버가 active 라고 할 때만, 남은 자리는 서버 숫자만
  for (const [name, rday, expect] of [['hidden without server', undefined, null], ['open with spots left', { active: true, cap: 1000, credits: 20, remaining: 37 }, /선착순 1,000명.*20크레딧.*남은 자리 37명/s], ['closed at zero', { active: true, cap: 1000, credits: 20, remaining: 0 }, /마감되었습니다/], ['hidden on bad data', { active: true, cap: '1000', credits: 20 }, null], ['hidden when inactive', { active: false, cap: 1000, credits: 20, remaining: 5 }, null], ['reward pops once when the server confirms the claim', { active: true, cap: 1000, credits: 20, remaining: 900, claimed: true }, /받았어요/]]) {
    const rp = await browser.newPage({ viewport: { width: 360, height: 800 } }); mock(rp, { login: !!(rday && rday.claimed), rday });
    await rp.goto(URL0); await rp.waitForSelector('form.quick');
    await step('rhemas day: ' + name, async () => {
      await rp.waitForTimeout(300);
      const vis = await rp.locator('.view .rgame').isVisible();
      if (!expect) assert.equal(vis, false);
      else { assert.equal(vis, true); assert.match(await rp.textContent('.view .rgame'), expect); assert.equal(await rp.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0); }
      if (rday && rday.claimed) { await rp.waitForSelector('.rg-pop'); await rp.waitForFunction(() => document.querySelector('.rg-pop-amt b').textContent === '+20'); await rp.keyboard.press('Escape'); assert.equal(await rp.locator('.rg-pop').count(), 0); }
      else assert.equal(await rp.locator('.rg-pop').count(), 0, 'no reward popup without server confirmation');
    });
    await rp.close();
  }
  // 토스 결제 복귀: 취소는 '취소' 안내, 성공은 확인 중 → 한 번만 확정, 로그인 풀림은 로그인 요청
  {
    const tp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(tp, { credits: 5 });
    await step('toss: closing the payment window says canceled, not failed', async () => {
      await tp.goto(URL0 + '?toss=fail&code=PAY_PROCESS_CANCELED&message=x'); await tp.waitForSelector('#tossBox.cancel');
      assert.match(await tp.textContent('#tossBox'), /결제 취소.*돈은 나가지 않았/); assert.doesNotMatch(await tp.textContent('#tossBox'), /실패/);
      assert.doesNotMatch(tp.url(), /toss=|code=/);
    });
    await step('toss: a real failure shows the reason', async () => {
      await tp.goto(URL0 + '?toss=fail&code=REJECT_CARD_COMPANY&message=' + encodeURIComponent('카드사 거절')); await tp.waitForSelector('#tossBox.fail');
      assert.match(await tp.textContent('#tossBox'), /결제 실패.*크레딧은 들어오지 않았.*카드사 거절/);
      await tp.click('#tossBox [data-t="close"]'); assert.equal(await tp.locator('#tossBox').count(), 0);
    });
    await tp.close();
    for (const vw of [390, 1280]) await step('toss checkout (' + vw + 'px): price and credits before paying, one order per click, wait/expired/approved after returning', async () => {
      const kp = await browser.newPage({ viewport: { width: vw, height: 844 } }); const ks = mock(kp, { credits: 5, tossCreateDelay: 300 });
      await kp.goto(URL0 + '?lang=ko#/credits'); await kp.click('.methods .chip >> text=카드'); await kp.click('.topup .pack >> nth=0'); await kp.waitForSelector('button.go');
      assert.match(await kp.textContent('.payzone'), /300 cr.*₩8,900/); assert.match(await kp.textContent('.toss-pre'), /₩8,900 결제 → 300 크레딧.*승인이 확인된 뒤/);
      assert.doesNotMatch(await kp.textContent('body'), /결제 완료/, 'nothing says paid before the server confirms');
      await kp.evaluate(() => { const b = document.querySelector('button.go'); b.click(); b.click(); b.click(); });
      await kp.waitForFunction(() => (window.__tossReq || []).length === 1); await kp.waitForTimeout(300);
      assert.equal(ks.payCalls.filter((c) => c.action === 'toss-create').length, 1, 'triple click makes one order');
      const req = await kp.evaluate(() => window.__tossReq[0]); assert.equal(req.method, 'CARD'); assert.equal(req.amount.value, 8900); assert.match(req.failUrl, /toss=fail/);
      const start = JSON.parse(await kp.evaluate(() => localStorage.getItem('vstudio.tossStart'))); assert.equal(start.orderId, ks.tossOrder);
      // 앱 복귀(새로고침)했는데 아직 인증 전 → 서버 상태 확인 후 '카드 인증 대기' + 상태 확인/새로 결제
      await kp.reload(); await kp.waitForSelector('#tossBox.wait'); assert(ks.statusChecks >= 1, 'asks the server first');
      assert.match(await kp.textContent('#tossBox'), /결제사 인증 대기/);
      const bx = await kp.$eval('#tossBox', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }); assert(bx[0] >= 0 && bx[1] <= vw);
      const c1 = ks.payCalls.filter((c) => c.action === 'toss-create').length;
      await kp.click('.topup .pack >> nth=0'); await kp.click('button.go'); await kp.waitForTimeout(300);
      assert.equal(ks.payCalls.filter((c) => c.action === 'toss-create').length, c1, 'no second order while the first one is waiting');
      // 다른 기기에서 인증을 마쳐 승인됨 → '상태 확인'이 완료를 알려 주고 대기 기록을 지운다
      ks.orderStatus = { [ks.tossOrder]: 'COMPLETED' }; await kp.click('#tossBox [data-t="status"]');
      await kp.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent)); assert.equal(await kp.locator('#tossBox').count(), 0);
      assert.equal(await kp.evaluate(() => localStorage.getItem('vstudio.tossStart')), null);
      // 새로 결제 → 결제창에서 닫음(취소): 대기 기록 지우고 다시 결제 가능
      await kp.evaluate(() => { window.__tossMode = 'cancel'; }); await kp.click('.topup .pack >> nth=0'); await kp.click('button.go');
      await kp.waitForFunction(() => /취소했어요/.test(document.querySelector('.payzone').parentNode.textContent));
      assert.equal(await kp.evaluate(() => localStorage.getItem('vstudio.tossStart')), null); assert.equal(await kp.isEnabled('button.go'), true);
      // 10분 넘게 인증하지 않은 주문 → 복귀 시 '결제 만료', 새 결제 가능
      await kp.evaluate(() => localStorage.setItem('vstudio.tossStart', JSON.stringify({ orderId: 'vs' + '9'.repeat(32), amount: 8900, credits: 300, at: Date.now() - 11 * 60000 })));
      await kp.reload(); await kp.waitForSelector('#tossBox.expired'); assert.match(await kp.textContent('#tossBox'), /결제 만료.*크레딧은 들어오지 않았/);
      assert.equal(await kp.evaluate(() => localStorage.getItem('vstudio.tossStart')), null);
      // 상태를 모르는 동안(10분 이내)은 새 결제를 열지 않는다 — 상태 확인만 (PAY-04)
      await kp.evaluate(() => localStorage.setItem('vstudio.tossStart', JSON.stringify({ orderId: 'vs' + '8'.repeat(32), amount: 8900, credits: 300, at: Date.now() })));
      await kp.reload(); await kp.waitForSelector('#tossBox.wait'); assert.equal(await kp.locator('#tossBox [data-t="fresh"]').count(), 0, 'no new-payment button while unknown');
      assert.match(await kp.textContent('#tossBox'), /이중 결제 방지/);
      await kp.close();
    });
    const ts = await browser.newPage({ viewport: { width: 390, height: 844 } }); const tst = mock(ts, { credits: 5 });
    await step('toss: success return confirms once and adds credits', async () => {
      await ts.goto(URL0 + '?toss=success&paymentKey=pk_1&orderId=o_1&amount=8900');
      await ts.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      assert.equal(tst.tossConfirms, 1); assert.doesNotMatch(ts.url(), /paymentKey/);
      await ts.reload(); await ts.waitForTimeout(500); assert.equal(tst.tossConfirms, 1, 'reload does not confirm again');
    });
    await ts.close();
    const tg = await browser.newPage({ viewport: { width: 390, height: 844 } }); const tgs = mock(tg, { login: false });
    await step('toss: success return while signed out asks to sign in, then the mail-link login confirms the payment once', async () => {
      await tg.goto(URL0 + '?toss=success&paymentKey=pk_1&orderId=o_1&amount=8900'); await tg.waitForSelector('#loginModal', { state: 'visible' });
      assert.match(await tg.textContent('#loginNote'), /다시 로그인/); assert.doesNotMatch(tg.url(), /paymentKey/);
      assert.equal(tgs.tossConfirms || 0, 0);
      await tg.goto(URL0 + '?lang=ko#access_token=tok&refresh_token=ref&expires_in=3600');   // 메일 링크로 새로 열림
      await tg.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      assert.equal(tgs.tossConfirms, 1);
      const body = tgs.payCalls.find((c) => c.action === 'toss-confirm'); assert.equal(body.paymentKey, 'pk_1'); assert.equal(body.amount, '8900');
      await tg.reload(); await tg.waitForTimeout(500); assert.equal(tgs.tossConfirms, 1, 'not confirmed twice');
    });
    await tg.close();
    await step('toss: a failed confirm keeps the order and shows "check again"; a retry confirms once', async () => {
      const rp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const rs = mock(rp, { tossFail: [[503, 'unavailable'], [503, 'unavailable']] });
      await rp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_2&orderId=o_2&amount=8900');
      await rp.waitForSelector('#tossBox.retry'); assert.match(await rp.textContent('#tossBox'), /승인 확인 중.*아직 끝나지 않았어요/);
      assert.equal(rs.tossConfirms, 1); assert.doesNotMatch(rp.url(), /paymentKey/);
      assert.equal(JSON.parse(await rp.evaluate(() => localStorage.getItem('vstudio.tossPending'))).paymentKey, 'pk_2', 'order kept on this device');
      await rp.reload(); await rp.waitForSelector('#tossBox.retry'); await rp.waitForFunction(() => !document.querySelector('#tossBox.checking')); assert.equal(rs.tossConfirms, 2, 'reload resumes the check');
      const creates = () => rs.payCalls.filter((c) => c.action === 'toss-create').length, c0 = creates();
      await rp.click('.topup .pack >> nth=0'); await rp.waitForSelector('button.go'); await rp.click('button.go'); await rp.waitForTimeout(300);
      assert.equal(creates(), c0, 'no new Toss order while one is pending'); assert.match(await rp.textContent('body'), /확인 중인 결제가 있어요/);
      const bx = await rp.$eval('#tossBox', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }); assert(bx[0] >= 0 && bx[1] <= 390, 'fits on phone');
      await rp.click('#tossBox [data-t="again"]');
      await rp.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      assert.equal(rs.tossConfirms, 3); assert.equal(await rp.locator('#tossBox').count(), 0);
      assert.equal(await rp.evaluate(() => localStorage.getItem('vstudio.tossPending')), null);
      await rp.reload(); await rp.waitForTimeout(500); assert.equal(rs.tossConfirms, 3, 'not confirmed again after reload');
      await rp.close();
    });
    await step('toss: server allow-list disables other KRW packs; payment_status_pending checks the same order again', async () => {
      const ap = await browser.newPage({ viewport: { width: 390, height: 844 } }); const as = mock(ap, { tossIds: ['starter'] });
      await ap.goto(URL0 + '?lang=ko#/credits'); await ap.click('.methods .chip >> text=카드'); await ap.waitForSelector('.topup .pack');
      const packs = await ap.$$eval('.topup .pack', (els) => els.map((e) => [e.disabled, e.textContent]));
      assert.equal(packs.length, 2); assert.equal(packs[0][0], false); assert.equal(packs[1][0], true); assert.match(packs[1][1], /원화 결제 준비 중/);
      await ap.click('.topup .pack >> nth=1', { force: true }); await ap.waitForTimeout(200); assert.equal((as.payCalls || []).filter((c) => c.action === 'toss-create').length, 0, 'disabled pack makes no order');
      await ap.close();
      // 공개(비로그인) 가격 화면도 같은 승인 목록을 따른다: 승인 안 된 원화 팩은 '원화 결제 준비 중'이고 눌러도 로그인 안내가 뜨지 않는다
      for (const [o, want] of [[{ tossIds: [] }, [false, false]], [{ tossNoList: true }, [false, false]], [{ tossIds: ['starter'] }, [true, false]]]) {
        const gp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(gp, { ...o, login: false });
        await gp.goto(URL0 + '?lang=ko#/credits'); await gp.waitForSelector('.onetime .pack button');
        const bs = await gp.$$eval('.onetime .pack button', (els) => els.map((e) => [!e.disabled && e.hasAttribute('data-start'), e.textContent]));
        assert.deepEqual(bs.map((x) => x[0]), want, JSON.stringify(o));
        bs.forEach((x) => { if (!x[0]) assert.match(x[1], /원화 결제 준비 중/); });
        const off = bs.findIndex((x) => !x[0]); await gp.click('.onetime .pack button >> nth=' + off, { force: true }); await gp.waitForTimeout(200);
        assert.equal(await gp.locator('#loginModal').isVisible(), false, 'a locked pack does not ask for sign-in');
        assert.equal(await gp.evaluate(() => localStorage.getItem('vstudio.wantPack')), null, 'no pack remembered');
        await gp.close();
      }
      // 서버가 승인 목록을 안 주면(누락·빈 목록) 원화 상품은 모두 준비 중, 신규 주문 0건
      for (const o of [{ tossNoList: true }, { tossIds: [] }]) {
        const np = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ns = mock(np, o);
        await np.goto(URL0 + '?lang=ko#/credits'); await np.click('.methods .chip >> text=카드'); await np.waitForSelector('.topup .pack');
        const all = await np.$$eval('.topup .pack', (els) => els.map((e) => [e.disabled, e.textContent]));
        assert.equal(all.length, 2); assert(all.every((x) => x[0] && /원화 결제 준비 중/.test(x[1])), JSON.stringify(o) + ': every KRW pack is off');
        await np.click('.topup .pack >> nth=0', { force: true }); await np.waitForTimeout(200);
        assert.equal((ns.payCalls || []).filter((c) => /^toss-/.test(c.action || '')).length, 0, 'no new toss order');
        await np.close();
      }
      const qp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const qs = mock(qp, { tossFail: [[409, 'payment_status_pending']] });
      await qp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_q&orderId=o_q&amount=8900'); await qp.waitForSelector('#tossBox.retry');
      assert.equal(JSON.parse(await qp.evaluate(() => localStorage.getItem('vstudio.tossPending'))).orderId, 'o_q', 'same order kept');
      await qp.click('#tossBox [data-t="again"]'); await qp.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      assert.equal(qs.tossConfirms, 2); assert.equal(qs.payCalls.filter((c) => c.action === 'toss-create').length, 0, 'no new order');
      assert.deepEqual(qs.payCalls.filter((c) => c.action === 'toss-confirm').map((c) => c.orderId), ['o_q', 'o_q']);
      await qp.close();
    });
    await step('toss: 503 confirmation pending keeps the same order; a closed order (409 payment_not_pending) stops without a new order', async () => {
      const cp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const cs = mock(cp, { tossFail: [[503, 'payment_confirmation_pending'], [409, 'payment_not_pending']] });
      await cp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_c&orderId=o_c&amount=8900'); await cp.waitForSelector('#tossBox.retry');
      assert.equal(JSON.parse(await cp.evaluate(() => localStorage.getItem('vstudio.tossPending'))).orderId, 'o_c', 'pending kept for the same order');
      await cp.click('#tossBox [data-t="again"]'); await cp.waitForSelector('#tossBox.fail');
      assert.match(await cp.textContent('#tossBox'), /이미 끝났어요/);
      assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.tossPending')), null, 'closed order is not retried');
      assert.equal(cs.tossConfirms, 2); assert.equal(cs.payCalls.filter((c) => c.action === 'toss-create').length, 0, 'no new order');
      await cp.reload(); await cp.waitForTimeout(500); assert.equal(cs.tossConfirms, 2, 'not confirmed again after reload');
      await cp.close();
    });
    await step('purchase analytics: the same Toss order is reported once even when confirmed again', async () => {
      const gp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const gs = mock(gp, {});
      await gp.addInitScript(() => { window.gtag = function (a, b) { if (b === 'purchase') { const n = Number(localStorage.getItem('__gtagPurchase') || 0) + 1; localStorage.setItem('__gtagPurchase', String(n)); } }; });
      await gp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_d&orderId=o_dup&amount=8900'); await gp.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      await gp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_d&orderId=o_dup&amount=8900'); await gp.waitForFunction(() => /300/.test(document.querySelector('#toastText').textContent));
      assert.equal(gs.tossConfirms, 2, 'server asked twice'); assert.equal(await gp.evaluate(() => localStorage.getItem('__gtagPurchase')), '1', 'purchase reported once');
      await gp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_e&orderId=o_new&amount=8900'); for (let i = 0; i < 40 && gs.tossConfirms < 3; i++) await gp.waitForTimeout(100);
      await gp.waitForTimeout(500); assert.equal(await gp.evaluate(() => localStorage.getItem('__gtagPurchase')), '2', 'a different order is reported');
      await gp.close();
    });
    await step('private intake paused: generation stopped before charging says so, sends once, keeps credits', async () => {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { credits: 20, genPaused: true });
      await ip.goto(URL0 + '?lang=ko#/image'); await ip.waitForSelector('#f_prompt'); await ip.fill('#f_prompt', '바다 위 노을');
      await ip.click('#view .go'); if (await ip.isVisible('#genModal')) await ip.click('#genModal [data-g="ok"]');
      await ip.waitForFunction(() => /새 제작을 잠시 멈췄어요. 크레딧은 빠지지 않았어요/.test(document.body.innerText), null, { timeout: 8000 });
      await ip.waitForTimeout(1500); assert.equal(is.genCalls, 1, 'no automatic retry'); assert.equal(is.credits, 20);
      await ip.close();
    });
    await step('private delivery: a job being saved privately says so instead of "generating"', async () => {
      const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(sp, { saving: true });
      await sp.goto(URL0 + '?lang=ko#/jobs'); await sp.waitForSelector('.screen .state');
      const txt = await sp.$$eval('.screen .state span', (els) => els.map((e) => e.textContent).join('|'));
      assert.match(txt, /안전하게 저장 중/); assert.match(txt, /생성 중/);
      await sp.close();
    });
    await step('toss: session expired during confirm keeps the order and asks to sign in; wrong amount clears it', async () => {
      const lp2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ls2 = mock(lp2, { tossFail: [[401, 'login_required']] });
      await lp2.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_3&orderId=o_3&amount=8900');
      await lp2.waitForSelector('#tossBox.login'); assert.match(await lp2.textContent('#tossBox'), /다시 로그인/);
      assert.equal(JSON.parse(await lp2.evaluate(() => localStorage.getItem('vstudio.tossPending'))).paymentKey, 'pk_3');
      await lp2.click('#tossBox [data-t="login"]'); await lp2.waitForSelector('#loginModal', { state: 'visible' });
      await lp2.close();
      const mp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ms = mock(mp, { tossFail: [[400, 'amount_mismatch']] });
      await mp.goto(URL0 + '?lang=ko&toss=success&paymentKey=pk_4&orderId=o_4&amount=100');
      await mp.waitForSelector('#tossBox.fail'); assert.match(await mp.textContent('#tossBox'), /결제 실패/); assert.equal(await mp.locator('#tossBox [data-t="again"]').count(), 0, 'final failure offers no re-check');
      assert.equal(await mp.evaluate(() => localStorage.getItem('vstudio.tossPending')), null);
      assert.equal(ms.tossConfirms, 1);
      await mp.close();
    });
  }
  await step('payments list: each order shows payment status and credit status separately; unfinished refunds are not shown as done', async () => {
    for (const w of [390, 280, 1280]) {
      const hp = await browser.newPage({ viewport: { width: w, height: 900 } }); mock(hp, { payHist: true, tossFail: [[503, 'unavailable'], [503, 'unavailable']] });
      await hp.addInitScript(() => localStorage.setItem('vstudio.tossPending', JSON.stringify({ paymentKey: 'pk_x', orderId: 'vs' + 'a'.repeat(32), amount: '8900', at: Date.now() })));
      await hp.goto(URL0 + '?lang=ko#/credits'); await hp.waitForSelector('#tossBox.retry'); await hp.waitForSelector('.payh .payh-i');
      const items = await hp.$$eval('.payh .payh-i', (a) => a.map((x) => x.textContent.replace(/\s+/g, ' ')));
      assert.equal(items.length, 5);
      assert.match(items[0], /승인 확인 중.*지급 전.*다시 확인/);
      assert.match(items[1], /승인 완료.*\+300 지급 완료/);
      assert.match(items[2], /환불\(취소\) 완료.*회수 반영 완료/);
      assert.match(items[3], /환불\(취소\) 완료.*반영 확인 중/); assert.doesNotMatch(items[3], /200|반영 완료/, 'shortfall detail stays internal, not shown as done');
      assert.match(items[4], /만료 · 결제 안 됨.*지급 없음/);
      assert(await hp.evaluate(() => document.documentElement.scrollWidth) <= w, 'no sideways scroll at ' + w);
      const bb = await hp.$eval('.payh [data-a="recheck"]', (e) => { const r = e.getBoundingClientRect(); return [r.right, r.height]; }); assert(bb[0] <= w && bb[1] >= 40, 'recheck fits and is tappable');
      await hp.close();
    }
  });
  await step('login stays on a dropped connection or server error during refresh; only an invalid refresh token signs out', async () => {
    for (const [mode, kept] of [['down', true], ['503', true], ['invalid', false], ['ok', true]]) {
      const lp3 = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ls3 = mock(lp3, { expired: true, refresh: mode });
      await lp3.goto(URL0 + '?lang=ko#/credits'); await lp3.waitForFunction(() => document.readyState === 'complete'); await lp3.waitForTimeout(800);
      assert(ls3.refreshes >= 1, mode + ' refresh attempted');
      const s = await lp3.evaluate(() => localStorage.getItem('vstudio.session'));
      assert.equal(!!s, kept, mode + ': session kept=' + kept);
      assert.equal(await lp3.isVisible('#loginBtn'), !kept, mode + ': login button');
      if (mode === 'ok') assert.equal(JSON.parse(s).access_token, 't2');
      await lp3.close();
    }
    // 메일 링크 복귀: 서버가 유효한 사용자 ID를 준 뒤에만 새 세션 저장. 장애·오프라인이면 저장 0, 결제 재개 0, 기존 세션 유지, '다시 확인' 안내
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = b64({ alg: 'HS256' }) + '.' + b64({ sub: 'u9', email: 'a@b.c', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
    const cases = [['200', { status: 200, body: { id: 'u9', email: 'a@b.c' } }, true], ['200-no-id', { status: 200, body: { email: 'a@b.c' } }, false], ['200-blank-id', { status: 200, body: { id: '  ' } }, false],
      ['401', { status: 401, body: { error: 'x' } }], ['403', { status: 403, body: { error: 'x' } }], ['429', { status: 429, body: { error: 'x' } }], ['500', { status: 500, body: {} }], ['503', { status: 503, body: {} }], ['offline', null]];
    for (const [name, resp, good] of cases) for (const had of good === undefined ? [false, true] : [false]) {
      const ep = await browser.newPage({ viewport: { width: 390, height: 844 } }); const est = mock(ep, { login: false, userDown: !resp, userResp: resp || undefined });
      await ep.addInitScript((had) => { if (sessionStorage.getItem('_init')) return; sessionStorage.setItem('_init', '1');
        if (!had) localStorage.setItem('vstudio.tossPending', JSON.stringify({ paymentKey: 'pk_auth', orderId: 'vs' + 'b'.repeat(32), amount: '8900', at: Date.now() }));
        if (had) localStorage.setItem('vstudio.session', JSON.stringify({ access_token: 'old', refresh_token: 'r0', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u_old', email: 'o@b.c' } })); }, had);
      await ep.goto(URL0 + '?lang=ko#access_token=' + jwt + '&refresh_token=ref&expires_in=3600&type=magiclink');
      await ep.waitForFunction(() => !/access_token/.test(location.hash)); await ep.waitForTimeout(700);
      const sess = JSON.parse(await ep.evaluate(() => localStorage.getItem('vstudio.session')) || 'null');
      if (good) { assert.equal(sess && sess.user.id, 'u9', name + ': session saved after server check'); }
      else {
        if (had) assert.equal(sess && sess.access_token, 'old', name + ': existing session untouched'); else assert.equal(sess, null, name + ': no new session');
        if (!had) assert.equal(est.tossConfirms || 0, 0, name + ': payment resume not called');
        if (!had) { await ep.waitForSelector('#loginModal', { state: 'visible' }); assert.match(await ep.textContent('#loginNote'), /다시 확인/, name + ': recheck notice'); }
      }
      await ep.close();
    }
  });
  // 약관 페이지
  {
    const lp = await browser.newPage({ viewport: { width: 390, height: 844 } }); lp.on('pageerror', (e) => errors.push(e.message));
    await step('legal pages render in 3 languages without overflow', async () => {
      for (const [lang, h1] of [['ko', '환불 정책'], ['en', 'Refunds'], ['ja', '返金ポリシー']]) {
        await lp.goto(URL0 + 'legal.html?doc=refund&lang=' + lang); await lp.waitForSelector('h1');
        assert.equal(await lp.textContent('h1'), h1);
        assert(await lp.evaluate(() => document.documentElement.scrollWidth) <= 390);
      }
    });
    await lp.close();
  }

  // 글로벌: 언어 자동 감지·전환
  {
    const gp = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'en-US' }); const gst = mock(gp, { lang: null, login: false });
    await gp.goto(URL0); await gp.waitForSelector('.hero');
    await step('en-US browser defaults to English', async () => {
      assert.equal(await gp.getAttribute('html', 'lang'), 'en');
      assert.match(await gp.textContent('.hero h2'), /^[^\uAC00-\uD7A3]*[A-Za-z][^\uAC00-\uD7A3]*$/, 'hero headline switched to English');
      assert.equal(await gp.textContent('#loginBtn'), 'Log in');
    });
    await step('English model labels and field labels', async () => {
      await gp.goto(URL0 + '#/tools'); await gp.waitForSelector('.model');
      assert(await gp.isVisible('.model:has-text("Remove background")'));
      await gp.click('.model:has-text("Upscale")'); assert(await gp.isVisible('.lbl:has-text("Scale")'));
      if (SHOTS) await gp.screenshot({ path: path.join(SHOTS, 'en-tools.png') });
    });
    await step('switch to Japanese keeps route and updates URL', async () => {
      await gp.selectOption('#langSel', 'ja');
      assert.equal(await gp.textContent('#title'), 'クイックツール');
      assert.match(gp.url(), /lang=ja/); assert.equal(await gp.getAttribute('html', 'lang'), 'ja');
    });
    await step('magic link returns to same language', async () => {
      await gp.click('#loginBtn'); await gp.fill('#loginEmail', 'a@b.c'); await gp.click('#loginForm button[type=submit]');
      await gp.waitForFunction(() => /a@b\.c/.test(document.querySelector('#loginNote').textContent));
      assert.equal(gst.otp.data.locale, 'ja');
    });
    await gp.close();
    const jp = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' }); mock(jp, { lang: null, credits: 200 });
    await step('ja-JP browser + ?lang=en override, credits page in English', async () => {
      await jp.goto(URL0 + '#/credits'); await jp.waitForSelector('.pack'); assert.equal(await jp.textContent('#title'), 'クレジット');
      assert(await jp.isVisible('.pack:has-text("人気")'));
      await jp.goto(URL0 + '?lang=en#/credits'); await jp.waitForSelector('.pack'); assert.equal(await jp.textContent('#title'), 'Credits');
      assert(await jp.isVisible('td:has-text("Sign-up bonus")'));
      assert(await jp.isVisible('.faq h2:has-text("Frequently asked questions")'));
      if (SHOTS) await jp.screenshot({ path: path.join(SHOTS, 'en-credits.png') });
    });
    await step('a ?lang= link applies to that visit only; only picking a language in the app sticks', async () => {
      await jp.goto(URL0 + '#/credits'); await jp.reload(); await jp.waitForSelector('.pack');
      assert.equal(await jp.textContent('#title'), 'クレジット', 'after a ?lang=en visit, the next plain visit follows the browser language again');
      await jp.selectOption('#langSel', 'ko'); await jp.goto(URL0 + '#/credits'); await jp.reload(); await jp.waitForSelector('.pack');
      assert.equal(await jp.textContent('#title'), '크레딧', 'an explicit pick is remembered');
      await jp.evaluate(() => localStorage.removeItem('vstudio.langPick'));
    });
    await jp.close();
  }

  // 솔루션 메이커
  {
    const sp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const sst = mock(sp, { credits: 500 });
    const gens = []; sp.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/functions/v1/studio')) { const b = JSON.parse(r.postData()); if (b.action === 'generate') gens.push(b); } });
    await sp.goto(URL0 + '#/make'); await sp.waitForSelector('.mk-sol');
    await step('solutions hub: 4 makers, 8 recipes, linked from home and the menu', async () => {
      assert.equal(await sp.locator('.mk .mk-sols .mk-sol').count(), 4); assert.equal(await sp.locator('.mk-rc').count(), 21); assert(await sp.isVisible('.or-banner'));
      assert(await sp.isVisible('.nav a[href="#/make"]'));
      // 첫 고객 경로에서는 홈에 드라마·만화 묶음이 없다 (MAKE_OPEN 뒤에만)
      await sp.goto(URL0 + '#/'); await sp.waitForSelector('.reba-product'); assert.equal(await sp.locator('.mk-strip').count(), 0);
      await sp.evaluate(() => localStorage.setItem('vstudio.makeOpen', '1')); await sp.goto(URL0 + '#/'); await sp.reload(); await sp.waitForSelector('.mk-strip .mk-sol'); assert.equal(await sp.locator('.mk-strip .mk-sol').count(), 4);
      await sp.evaluate(() => localStorage.removeItem('vstudio.makeOpen'));
    });
    await step('comic recipe: 4 panels made with one click, finished in the browser with speech bubbles', async () => {
      await sp.goto(URL0 + '#/make'); await sp.click('.mk-rc:has-text("월요병")'); await sp.waitForSelector('.mk-scene');
      assert.equal(await sp.locator('.mk-scene').count(), 4); assert.match(await sp.textContent('.mk-cost'), /16/);
      await sp.click('.mk-gen'); await sp.waitForFunction(() => document.querySelectorAll('.mk-th img').length === 4, null, { timeout: 20000 });
      assert.equal(gens.length, 4); assert(gens.every((g) => g.model === 'seedream' && g.params.aspect === '1:1' && /no speech bubbles/.test(g.params.prompt)));
      await sp.click('.mk-final .go'); await sp.waitForSelector('.mk-files img');
      const proj = await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1')));
      assert.equal(proj[0].kind, 'comic'); assert.equal(Object.keys(proj[0].jobs).length, 4);
    });
    await step('AI plan splits a drama topic into scenes for 1 credit', async () => {
      await sp.goto(URL0 + '#/make/drama'); await sp.waitForSelector('#mkTopic');
      await sp.fill('#mkTopic', '편의점 야간 알바'); await sp.click('.mk-plan'); await sp.waitForSelector('.mk-scene');
      assert.equal(await sp.locator('.mk-scene').count(), 4); assert.equal(sst.planBody.kind, 'drama'); assert.equal(sst.planBody.lang, 'ko');
      assert.equal(await sp.inputValue('#mkTitle'), 'AI 제목');
    });
    await step('lecture: free designed slides + one narration, joined into one MP4 with compose', async () => {
      gens.length = 0;
      await sp.goto(URL0 + '#/make'); await sp.click('.mk-rc:has-text("생성형 AI")'); await sp.waitForSelector('.mk-scene');
      assert.match(await sp.textContent('.mk-cost'), /14/);
      await sp.click('.mk-gen'); await sp.waitForFunction(() => { const b = document.querySelector('.mk-final .go'); return b && !b.disabled; }, null, { timeout: 20000 });
      assert.deepEqual(gens.map((g) => g.model), ['tts']);
      await sp.click('.mk-final .go'); await sp.waitForFunction(() => document.querySelector('.mk-final video, .mk-final .mut'), null, { timeout: 20000 });
      const c = gens.find((g) => g.model === 'compose'); assert(c, 'compose was called');
      assert.equal(c.params.tracks[0].type, 'image'); assert.equal(c.params.tracks[0].keyframes.length, 4); assert.equal(sst.uploads, 4);
      assert.equal(c.params.tracks[1].type, 'audio');
    });
    await step('remake one cut: the old cut and the joined video stay until the new cut is open and picked', async () => {
      const rp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const rst = mock(rp, { credits: 500 }); let mode = 'ok', sent = 0;
      const img = (c) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"><rect width="32" height="20" fill="' + c + '"/></svg>');
      const J0 = (id, type, url) => ({ id, kind: type, model: type === 'video' ? 'compose' : 'flux-dev', input: { prompt: id }, status: 'COMPLETED', output: { type, url }, cost: 1, created_at: new Date().toISOString() });
      rst.jobs = [J0('old0', 'image', img('red')), J0('old1', 'image', img('blue')), J0('fin', 'video', 'http://127.0.0.1:8000/tests/none.mp4')];
      await rp.route('**/functions/v1/studio', async (r) => {
        const b = r.request().method() === 'POST' ? JSON.parse(r.request().postData()) : {};
        if (b.action === 'status' && mode === 'hold') return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"jobs":[]}' });
        if (b.action !== 'generate') return r.fallback();
        sent++;
        if (mode === 'error') return r.fulfill({ status: 502, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"error":"provider_error"}' });
        if (mode === 'lost') return r.abort();
        if (mode === 'cut') { rst.jobs.unshift({ id: 'cutjob', kind: 'image', model: b.model, input: b.params, status: 'IN_QUEUE', cost: 1, created_at: new Date().toISOString() }); return r.abort(); }
        return r.fallback();
      });
      await rp.goto(URL0 + '#/make');
      await rp.evaluate(() => localStorage.setItem('vstudio.projects.u1', JSON.stringify([{ id: 'pr1', kind: 'lecture', title: 'T', topic: 'T', n: 4, aspect: '16:9', style: 'clean', bg: 'ai', narr: false, scenes: [{ v: 'a', l: '', t: 'A' }, { v: 'b', l: '', t: 'B' }], jobs: { s0: 'old0', s1: 'old1' }, final: 'fin' }])));
      const open = async () => { await rp.goto(URL0 + '#/make/lecture/pr1'); await rp.reload(); await rp.waitForSelector('.mk-scene .mk-th img'); await rp.waitForSelector('.mk-out video'); };
      const proj = async () => { await rp.waitForTimeout(450); return rp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1'))[0]); };
      const kept = async (why) => { const p = await proj(); assert.deepEqual([p.jobs.s0, p.jobs.s1, p.final], ['old0', 'old1', 'fin'], why); assert(await rp.isVisible('.mk-out video'), why); return p; };
      const re = '.mk-scene:nth-child(1) [data-a="re"]';
      rst.credits = 0; await open(); await rp.click(re); await rp.waitForSelector('.mk-gnote a[href="#/credits"]'); await kept('short credits'); assert.equal(sent, 0);
      rst.credits = 500; await open(); mode = 'error'; await rp.click(re); await rp.waitForFunction(() => !document.querySelector('.mk-scene [data-a="re"]').disabled && document.querySelector('.mk-gnote').textContent); await kept('server error'); assert.equal(sent, 1);
      mode = 'lost'; await rp.click(re); await rp.waitForSelector('.mk-gnote a[href="#/jobs"]'); await kept('no answer'); assert.equal(sent, 2, 'never resent by itself');
      // 응답이 끊긴 뒤 같은 문구의 작업이 목록에 보여도 붙이지 않는다(정확한 요청 번호가 없으므로)
      mode = 'cut'; await rp.click(re); await rp.waitForSelector('.mk-gnote a[href="#/jobs"]'); assert(!(await rp.$('.mk-redo')), 'a job with the same text is not attached'); assert.equal(((await kept('answer lost, same-text job not attached')).redo || {}).s0, undefined); assert.equal(sent, 3);
      await open(); assert(!(await rp.$('.mk-redo'))); rst.jobs = rst.jobs.filter((j) => j.id !== 'cutjob');
      mode = 'hold'; await rp.click(re); await rp.waitForSelector('.mk-redo'); assert(await rp.isDisabled(re), 'no second request while one is running'); await kept('while making');
      await open(); await rp.waitForSelector('.mk-redo'); assert(await rp.isDisabled(re)); await kept('reload while making');
      mode = 'ok'; await rp.waitForSelector('.mk-redo [data-a="use"]:not([disabled])', { timeout: 20000 }); await open(); await rp.waitForSelector('.mk-redo [data-a="use"]:not([disabled])'); const c = (await kept('made but not picked')).redo.s0;
      assert(await rp.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); if (SHOTS) await rp.locator('.mk-scene').first().screenshot({ path: path.join(SHOTS, 'redo-cut.png') });
      await rp.click('.mk-redo [data-a="use"]'); const p = await proj(); assert.deepEqual([p.jobs.s0, p.jobs.s1, p.final, p.prev], [c, 'old1', null, 'fin']);
      assert.match(await rp.textContent('.mk-old'), /이전 내보내기/); assert(await rp.isVisible('.mk-final .go')); assert.equal(sent, 4);
      // 새 영상 컷이 재생되지 않으면(파일 없음) 바꾸기 버튼은 꺼진 채이고 기존 컷이 남는다
      rst.jobs.unshift({ id: 'vbad', kind: 'video', model: 'kling', input: { prompt: 'b' }, status: 'COMPLETED', output: { type: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4' }, cost: 1, created_at: new Date().toISOString() });
      await rp.evaluate(() => { const a = JSON.parse(localStorage.getItem('vstudio.projects.u1')); a[0].redo = { s1: 'vbad' }; localStorage.setItem('vstudio.projects.u1', JSON.stringify(a)); });
      await rp.reload(); await rp.waitForSelector('.mk-scene:nth-child(2) .mk-redo .st-err', { timeout: 20000 });
      assert(await rp.isDisabled('.mk-scene:nth-child(2) .mk-redo [data-a="use"]'), 'no swap before the first frame can show');
      assert.equal((await proj()).jobs.s1, 'old1'); await rp.close();
    });
    await step('themes: senior and science recipes, filtered on the hub', async () => {
      await sp.goto(URL0 + '#/make'); await sp.waitForSelector('.mk-themes');
      await sp.click('.mk-themes .chip[data-th="senior"]'); assert.equal(await sp.locator('.mk-rc:not([hidden])').count(), 4);
      await sp.click('.mk-themes .chip[data-th="science"]'); assert.equal(await sp.locator('.mk-rc:not([hidden])').count(), 4);
      await sp.click('.mk-themes .chip[data-th="all"]'); assert.equal(await sp.locator('.mk-rc:not([hidden])').count(), 21);
    });
    await step('fun: fun recipes fit the free sign-up credits, and "surprise me" fills a topic', async () => {
      await sp.goto(URL0 + '#/make'); await sp.waitForSelector('.mk-themes');
      await sp.click('.mk-themes .chip[data-th="fun"]'); assert.equal(await sp.locator('.mk-rc:not([hidden])').count(), 4);
      assert.equal(await sp.locator('.mk-rc:not([hidden]) .free').count(), 4);
      assert.equal(await sp.locator('.mk-rc:has-text("성인") .free, .mk-rc:has-text("직장인 브이로그") .free').count(), 0);
      await sp.click('.mk-rc:has-text("공룡의 첫 출근")'); await sp.waitForSelector('#mkTopic');
      await sp.fill('#mkTopic', ''); await sp.click('.mk-dice'); const t1 = await sp.inputValue('#mkTopic'); assert(t1.length > 5);
      await sp.click('.mk-dice'); assert.notEqual(await sp.inputValue('#mkTopic'), t1);
      const tv = await sp.inputValue('#mkTopic'); await sp.waitForTimeout(450); assert(await sp.evaluate((v) => JSON.parse(localStorage.getItem('vstudio.projects.u1')).some((x) => x.kind === 'comic' && x.topic === v), tv), 'the picked topic is saved');
      await sp.goto(URL0 + '#/make/lecture'); await sp.waitForSelector('.mk-dice'); await sp.click('.mk-dice'); assert.match(await sp.inputValue('#mkTopic'), /[?？]|과학|이유/);
    });
    await step('senior lecture: large slides, slow narration in the chosen voice', async () => {
      gens.length = 0;
      await sp.goto(URL0 + '#/make'); await sp.click('.mk-rc:has-text("아침 물 한 잔")'); await sp.waitForSelector('.mk-scene');
      assert.equal(await sp.locator('.mk-scene').count(), 4);
      assert.equal(await sp.getAttribute('.chip:has-text("시니어")', 'aria-pressed'), 'true');
      assert.equal(await sp.getAttribute('.chip:has-text("천천히")', 'aria-pressed'), 'true');
      await sp.click('.mk-gen'); await sp.waitForFunction(() => { const b = document.querySelector('.mk-final .go'); return b && !b.disabled; }, null, { timeout: 20000 });
      const tts = gens.find((g) => g.model === 'tts'); assert(tts); assert.equal(tts.params.speed, 0.8); assert.equal(tts.params.voice, 'Wise_Woman');
      const proj = await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1'))[0]); assert.equal(proj.big, true);
    });
    await step('tone: choosing seniors slows the voice and adds an audience hint to the AI plan', async () => {
      await sp.goto(URL0 + '#/make/shorts'); await sp.waitForSelector('#mkTopic');
      await sp.click('.chip:has-text("시니어")'); await sp.waitForSelector('.chip:has-text("천천히")[aria-pressed="true"]');
      await sp.fill('#mkTopic', '봄나물 무치는 법'); await sp.click('.mk-plan'); await sp.waitForSelector('.mk-scene');
      assert.match(sst.planBody.topic, /^봄나물 무치는 법\nAudience: people in their 60s/); assert.equal(sst.planBody.kind, 'shorts');
    });
    await step('comic series: next episode keeps style, layout and look, and passes the last episode to the AI plan', async () => {
      await sp.goto(URL0 + '#/make'); await sp.click('.mk-rc:has-text("월요병")'); await sp.waitForSelector('.mk-scene');
      await sp.fill('#mkLook', '노란 후드티를 입은 단발머리 직장인');
      await sp.click('.mk-gen'); await sp.waitForSelector('.mk-final .mk-next', { timeout: 20000 });
      await sp.click('.mk-final .mk-next'); await sp.waitForSelector('.mk-series');
      assert.match(await sp.textContent('.mk-series'), /2화/); assert.match(await sp.inputValue('#mkTitle'), /2화$/);
      assert.equal(await sp.inputValue('#mkLook'), '노란 후드티를 입은 단발머리 직장인');
      const [ep2, ep1] = await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1')));
      assert.equal(ep2.series.ep, 2); assert.equal(ep2.series.id, ep1.series.id); assert.equal(ep2.style, 'webtoon'); assert.equal(ep2.layout, '4cut');
      await sp.fill('#mkTopic', '화요일 아침'); await sp.click('.mk-plan'); await sp.waitForSelector('.mk-scene');
      assert.match(sst.planBody.topic, /episode 2 of a series\. Previous episode: .*5분만/); assert.match(sst.planBody.topic, /노란 후드티/);
      gens.length = 0; await sp.click('.mk-gen'); await sp.waitForFunction(() => document.querySelectorAll('.mk-th img').length === 4, null, { timeout: 20000 });
      assert(gens.every((g) => /Main character: 노란 후드티/.test(g.params.prompt)));
      await sp.goto(URL0 + '#/make'); assert.match(await sp.textContent('.mk-list'), /2화/);
    });
    await step('originals: anime short with captions, style pack starts a comic in that style, free B-roll downloads', async () => {
      await sp.goto(URL0 + '#/originals'); await sp.waitForSelector('#or-anime .or-player video');
      assert(await sp.isVisible('.nav a[href="#/originals"]'));
      assert.equal(await sp.locator('.or-st').count(), 4); assert.equal(await sp.locator('.or-bv').count(), 15); assert.equal(await sp.locator('.or-il').count(), 5);
      for (const f of ['anime-230am.mp4', 'style/manga.jpg', 'broll/arch-waterfall.mp4', 'broll/arch-waterfall.jpg']) {
        const r = await sp.request.get(URL0.replace(/\?.*$/, '').replace(/#.*$/, '') + 'originals/' + f); assert.equal(r.status(), 200, f);
      }
      await sp.evaluate(() => { const v = document.querySelector('#or-anime .or-player video'); Object.defineProperty(v, 'currentTime', { get: () => 10, configurable: true }); v.dispatchEvent(new Event('timeupdate')); });
      assert.match(await sp.textContent('#or-anime .or-cap'), /아침/);
      await sp.click('.or-cats .chip:has-text("건축")'); assert.equal(await sp.locator('.or-bv:not([hidden])').count(), 2);
      const [dl] = await Promise.all([sp.waitForEvent('download'), sp.click('.or-bv:not([hidden]) button >> nth=0')]);
      assert.equal(dl.suggestedFilename(), 'rhema-arch-waterfall.mp4');
      await sp.click('.or-st:has-text("흑백 망가") button'); await sp.waitForSelector('#mkTopic');
      const proj = await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1'))[0]);
      assert.equal(proj.kind, 'comic'); assert.equal(proj.style, 'manga');
      await sp.goto(URL0 + '#/originals'); await sp.click('.or-remake'); await sp.waitForSelector('.mk-scene');
      assert.equal(await sp.locator('.mk-scene').count(), 4);
      assert.equal((await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1'))[0])).style, 'animefilm');
      if (SHOTS) { await sp.goto(URL0 + '#/originals'); await sp.waitForTimeout(600); await sp.screenshot({ path: path.join(SHOTS, 'originals.png'), fullPage: true }); }
    });
    await step('solution plans: counts come from real prices, picking one opens that subscription', async () => {
      await sp.goto(URL0 + '#/credits'); await sp.waitForSelector('.sol-card');
      assert.equal(await sp.locator('.sol-card').count(), 2);
      const eq = await sp.textContent('.sol-card[data-sol="comic"] .sol-eq'); const n = Number(eq.match(/약 (\d+)화/)[1]);
      assert(n >= 10, eq);
      sst.payCalls = []; await sp.click('.sol-card[data-sol="senior"] .sol-go');
      await sp.waitForFunction(() => location.hash.includes('stripe=') || document.querySelector('.pack.plan.picked'));
      assert((sst.payCalls || []).some((c) => c.action === 'stripe-checkout' && c.planId === 'monthly-basic'));
    });
    await step('solution plans: "try an example" opens a senior lecture with AI backgrounds', async () => {
      await sp.goto(URL0 + '#/credits'); await sp.waitForSelector('.sol-card');
      await sp.click('.sol-card[data-sol="senior"] .sol-try'); await sp.waitForSelector('.mk-scene');
      assert.equal(await sp.getAttribute('.chip:has-text("시니어")', 'aria-pressed'), 'true');
      const proj = await sp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.projects.u1'))[0]); assert.equal(proj.bg, 'ai'); assert.equal(proj.tone, 'senior');
    });
    await sp.close();
  }
  {
    const gp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(gp, { login: false });
    await gp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
    await gp.goto(URL0 + '#/originals'); await gp.waitForSelector('.or-bv');
    await step('originals: guests are asked to sign up before a free download', async () => {
      await gp.click('.or-dl'); await gp.waitForSelector('#loginModal', { state: 'visible' });
      await gp.locator('body').press('Escape'); await gp.waitForSelector('#loginModal', { state: 'hidden' });
    });
    await step('solution plans: guests see them on the pricing page and are asked to sign in', async () => {
      await gp.goto(URL0 + '#/credits'); await gp.reload(); await gp.waitForSelector('.sol-card'); assert.equal(await gp.locator('.sol-card').count(), 2);
      await gp.click('.sol-card[data-sol="comic"] .sol-go'); await gp.waitForSelector('#loginModal', { state: 'visible' });
      assert.equal(await gp.evaluate(() => localStorage.getItem('vstudio.wantSol')), JSON.stringify('monthly-basic'));
    });
    await step('subscription discount: struck-through reference is a real price we sell (one-time packs / monthly × 12)', async () => {
      await gp.goto(URL0 + '#/credits'); await gp.reload(); await gp.waitForSelector('.plan');
      const refs = await gp.$$eval('.plan .subref', (els) => els.map((e) => e.textContent));
      assert.ok(refs.some((x) => /\$30\.00/.test(x) && /-17%/.test(x)), 'monthly-pro 2000cr vs best pack $15/1000 → $30.00, -17%: ' + refs.join(' | '));
      await gp.click('.billsw [data-b="year"]'); await gp.waitForTimeout(200);
      const yrefs = await gp.$$eval('.plan .subref', (els) => els.map((e) => e.textContent));
      assert.ok(yrefs.some((x) => /\$300\.00/.test(x) && /-20%/.test(x)), 'yearly-pro $240 vs monthly-pro $25×12: ' + yrefs.join(' | '));
      await gp.click('.billsw [data-b="month"]');
      assert.ok(refs.every((x) => !/-[0-4]%/.test(x)));
    });
    await gp.close();
  }
  {
    const op = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(op, { login: false, payOff: true });
    await step('payments off: public pricing shows "coming soon" instead of buy buttons, and nothing opens', async () => {
      await op.goto(URL0 + '#/credits'); await op.waitForSelector('.onetime .pack');
      await op.waitForFunction(() => document.querySelectorAll('[data-start]').length === 0);
      // 한국어 + 해외 결제 꺼짐: 원화 1회 충전만 보이고 달러 구독·솔루션 카드는 없다 (토스 심사 화면)
      assert.match(await op.textContent('.onetime'), /₩8,900/); assert.equal(await op.locator('.sol-card').count(), 0); assert.equal(await op.locator('.plans').isVisible(), false);
      const btn = op.locator('.onetime .pack button').first(); assert.equal(await btn.isDisabled(), true); assert.match(await btn.textContent(), /결제 준비 중/);
      assert.match(await op.textContent('.note'), /결제 수단/);
      await op.waitForTimeout(1200); assert.equal(await op.locator('#promoBar').isVisible(), false, 'no first-purchase promo while payments are off');
      assert.equal(await op.locator('.pricing-hd .prfirst').isVisible(), false, 'no first-purchase bonus line in pricing header while payments are off');
    });
    await op.close();
  }

  // 광고: 가입 안내 · 수신 동의 · 유입 경로 · 브랜드 로고
  {
    const gp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const gst = mock(gp, { login: false, providers: ['kakao'] });
    await gp.goto(URL0 + '?utm_source=instagram&utm_campaign=dec#/'); await gp.waitForSelector('.g-cta');
    await step('ads: guests see a sign-up banner listing the enabled login ways', async () => {
      await gp.waitForFunction(() => /Kakao/.test(document.querySelector('.g-cta .ways').textContent));
      await gp.click('.g-cta .go'); await gp.waitForSelector('#loginModal', { state: 'visible' });
      assert(!(await gp.isVisible('#mktChk')), 'marketing consent is not part of the first (social) step');
      await gp.click('#emailAlt'); assert(await gp.isVisible('#loginEmail')); assert(!(await gp.isVisible('#mktChk')), 'no marketing consent during sign-in (asked later in settings)');
      assert.deepEqual(JSON.parse(await gp.evaluate(() => localStorage.getItem('vstudio.src'))).utm_source, 'instagram');
    });
    await step('ads: after sign-in, consent and first-touch source are saved once', async () => {
      await gp.fill('#loginEmail', 'n@b.c'); await gp.click('#loginForm button[type=submit]'); for (let i = 0; i < 50 && !gst.otp; i++) await gp.waitForTimeout(100); assert(gst.otp, 'sign-in link requested');
      await gp.goto(URL0 + '?via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await gp.waitForFunction(() => !!localStorage.getItem('vstudio.srcSent.u9'));
      assert(!gst.mkt, 'no marketing consent call from sign-in'); assert.equal(gst.src.p_src.utm_campaign, 'dec');
      await gp.goto(URL0 + '#/'); await gp.waitForTimeout(300); assert.equal(await gp.locator('.g-cta').count(), 0, 'no banner once signed in');
    });
    await gp.close();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const st = mock(page, { admin: true, owner: true, celebrate: true });
    await step('ads: settings can turn email news on, recording the time', async () => {
      await page.goto(URL0 + '#/settings'); await page.waitForSelector('#mktSet');
      await page.check('#mktSet'); await page.waitForFunction(() => /2026/.test(document.querySelector('.mktwhen').textContent));
      assert.equal(st.mkt.p_on, true);
    });
    await step('ads: brand logo is saved and offered on image results', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7IFqkAAAAASUVORK5CYII=', 'base64');
      await page.setInputFiles('.brandbox input[type=file]', { name: 'logo.png', mimeType: 'image/png', buffer: png });
      await page.waitForSelector('.brand-prev img'); await page.click('.brandbox .chip:has-text("왼쪽 위")');
      const b = await page.evaluate(() => JSON.parse(localStorage.getItem('vstudio.brand.u1')));
      assert.equal(b.pos, 'tl'); assert(/^data:image\/png/.test(b.logo));
      st.jobs.unshift({ id: 'j-logo', kind: 'image', model: 'flux-dev', input: {}, status: 'COMPLETED', cost: 1, created_at: new Date().toISOString(), output: { type: 'image', url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#345"/></svg>') } });
      await page.goto(URL0 + '#/jobs'); await page.reload(); await page.waitForSelector('[data-a="logo"]');
      const dl = page.waitForEvent('download'); await page.click('[data-a="logo"]'); assert(/logo\.png$/.test((await dl).suggestedFilename()));
    });
    await step('share: link preview tags, KakaoTalk button, per-channel utm, first-creation card', async () => {
      assert.match(await page.getAttribute('meta[property="og:image"]', 'content'), /^https:\/\/rhemastudio\.ai\/studio\/.+\.(jpg|png)$/);
      assert.equal(await page.getAttribute('meta[name="twitter:card"]', 'content'), 'summary_large_image');
      st.jobs.unshift({ id: 'j-first', kind: 'image', model: 'flux-dev', input: {}, status: 'IN_QUEUE', cost: 1, created_at: new Date().toISOString() });
      await page.goto(URL0 + '#/jobs'); await page.reload(); await page.waitForSelector('.celebrate', { timeout: 15000 });
      await page.click('.celebrate .primary'); await page.waitForSelector('#shareModal', { state: 'visible' }); await page.click('[data-s="mk"]'); await page.waitForSelector('#shareUrl:visible');
      assert(await page.isVisible('#shareGrid [data-s="kakao"]'));
      assert(/utm_source%3Dx%26utm_medium%3Dshare|utm_source=x&utm_medium=share/.test(await page.getAttribute('#shareGrid a:has-text("X")', 'href')));
      await page.click('#shareClose');
      await page.reload(); await page.waitForTimeout(800); assert.equal(await page.locator('.celebrate').count(), 0, 'only once');
    });
    await step('home gallery: product videos first; tabs filter; card button opens the maker', async () => {
      await page.goto(URL0 + '#/'); await page.waitForSelector('.gal-it');
      const galN = await page.locator('.gal-it').count(); assert(galN >= 3, 'gallery has samples');
      assert.equal(await page.locator('.gal-it.gal-hero').count(), 1);
      if (galN > 6) { assert.equal(await page.locator('.gal-it:not([hidden])').count(), 6); await page.click('.gal-morebtn'); }
      assert.equal(await page.locator('.gal-it:not([hidden])').count(), galN);
      assert.equal(await page.locator('.gal-morebtn').isVisible(), false);
      // 샘플 카드 버튼 → 같은 설정이 채워진 생성 화면 (샘플 내용은 GPT 화면이 바꿀 수 있어 동작만 확인)
      await page.click('.gal-it:not([hidden]) .btn >> nth=0'); await page.waitForURL(/#\/(video|image|audio)/);
      await page.waitForFunction(() => ((document.querySelector('form textarea') || {}).value || '').length > 3);
    });
    await step('first visit: pro tools folded, free-trial offer to collect real reviews', async () => {
      await page.goto(URL0 + '#/'); await page.waitForSelector('.rv-beta');
      assert.equal(await page.evaluate(() => document.getElementById('navAdv').hidden), true);
      assert.equal(await page.evaluate(() => document.querySelector('.tools-more').open), false);
      assert.match(await page.getAttribute('.rv-beta a', 'href'), /^mailto:.*subject=/);
      await page.goto(URL0 + '#/video'); await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => document.getElementById('navAdv').hidden), false);
    });
    await step('done-for-you: Korean pricing shows three service packages with a prefilled email', async () => {
      await page.goto(URL0 + '#/credits'); await page.waitForSelector('.dfy-card');
      assert.equal(await page.locator('.dfy-card').count(), 4);
      const href = await page.getAttribute('.dfy-card a', 'href'); assert(/^mailto:[^?]+\?subject=/.test(href) && /%EA%B0%80%EA%B2%8C/.test(href));
    });
    await step('owner console: server-checked aggregates, 1/7/30 days, uncollected items say so instead of 0', async () => {
      await page.goto(URL0 + '#/admin'); await page.waitForSelector('#owner .own-tbl td');
      const own = await page.textContent('#owner');
      assert(/instagram/.test(own) && /신규 가입\s*4/.test(own) && /첫 영상 성공\s*1\s*25%/.test(own) && /성공률 50%/.test(own), own.slice(0, 300));
      assert.equal(await page.locator('#owner .own-chip').count(), 6, 'visits, country, age, revenue, refunds, cost are "not collected"');
      assert(/기준 12월 6일/.test(await page.textContent('#owner .own-meta')) && /KST/.test(await page.textContent('#owner .own-meta')));
      assert.equal(await page.locator('#owner .own-h i').count(), 24);
      await page.click('#owner .own-days button[data-days="1"]'); await page.waitForSelector('#owner .own-body:has-text("이 기간에 가입이 없습니다")');
      assert.deepEqual(st.ownerCalls.slice(-2), [7, 1]); assert.equal(await page.getAttribute('#owner .own-days button[data-days="1"]', 'aria-pressed'), 'true');
      assert(/1/.test(await page.textContent('.mktline')));
    });
    await step('owner settlement: per-provider gross/refunds/fees/net/payouts; missing values say not collected; mismatches flagged', async () => {
      assert(/아직 제공되지 않는 통계/.test(await page.textContent('#settle')), 'no server aggregate yet → says so, not 0');
      const sp = await browser.newPage({ viewport: { width: 390, height: 900 } }); const ss = mock(sp, { admin: true, owner: true, settle: true });
      await sp.goto(URL0 + '#/admin'); await sp.waitForSelector('#settle .settle-card');
      const cards = await sp.$$eval('#settle .settle-card', (a) => a.map((x) => x.textContent.replace(/\s+/g, ' ')));
      assert(/PAYPAL · USD/.test(cards[0]) && /결제액\s*\$120/.test(cards[0]) && /수수료\s*\$6\.18/.test(cards[0]) && /순액\s*\$98\.82/.test(cards[0]) && /은행 입금 완료\s*\$80/.test(cards[0]) && /대조 이상 없음/.test(cards[0]), cards[0]);
      assert(/TOSS · KRW/.test(cards[1]) && /수수료\s*미확인/.test(cards[1]) && /은행 입금 완료\s*미확인/.test(cards[1]) && /대조 불일치\s*2/.test(cards[1]), cards[1]);
      assert.match(await sp.textContent('#settle .settle-env'), /테스트 데이터/);
      assert(/거래 2건.*대조 불일치 1/.test(cards[0]) && /구독 · 승인/.test(cards[0]) && /\$12\.00 − \$0\.77 = \$11\.23/.test(cards[0]) && /입금 미확인/.test(cards[0]), 'rows: kind, status, amount − fee = net, unconfirmed deposit');
      assert(/1회 충전 · 분쟁·차지백/.test(cards[0]) && /수수료|−\s*미확인/.test(cards[0]) && /크레딧 미반영/.test(cards[0]) && /credits not granted/.test(cards[0]));
      assert.equal(await sp.locator('#settle .settle-list li.bad').count(), 1); assert.equal(await sp.locator('#settle .settle-rows[open]').count(), 1, 'opens when a row is unmatched');
      assert.deepEqual(ss.settleCalls, [30]); await sp.click('#settle .own-days button[data-days="7"]'); await sp.waitForFunction(() => document.querySelector('#settle .own-days button[data-days="7"]').getAttribute('aria-pressed') === 'true');
      assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'fits at 390');
      await sp.close();
      const ep = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(ep, { admin: true, owner: true, settle: 'empty' });
      await ep.goto(URL0 + '#/admin'); await ep.waitForSelector('#settle .own-meta'); assert.match(await ep.textContent('#settle'), /이 기간에 결제가 없습니다/); await ep.close();
      const np = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(np, { admin: true, owner: false, settle: true });
      await np.goto(URL0 + '#/admin'); await np.waitForFunction(() => document.querySelector('#settle') && !/불러오는/.test(document.querySelector('#settle').textContent));
      assert.equal(await np.locator('#settle .settle-card').count(), 0, 'non-owner admin sees no money');
      await np.close();
    });
    await page.close();
  }

  // 선물하기
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const st = mock(page);
    st.jobs.push({ id: 'job-v1', kind: 'video', model: 'seedance-fast', input: { prompt: 'cafe' }, status: 'COMPLETED', cost: 8, output: { type: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4' }, created_at: new Date().toISOString() });
    await step('gift: owner gets a promo video link; credit gifts need a past purchase', async () => {
      await page.goto(URL0 + '#/jobs'); await page.waitForSelector('[data-a="gift"]'); await page.click('[data-a="gift"]');
      await page.waitForSelector('.gp[aria-pressed="true"]');
      assert.equal(await page.getAttribute('.gift-k[data-k="owner"]', 'aria-pressed'), 'true');
      await page.fill('#gTo', '골목카페 사장님');
      const sum = await page.textContent('.gift-sum');
      assert(/골목카페 사장님/.test(sum) && /영상만 선물/.test(sum) && /90일/.test(sum) && /누구나 열어 볼 수/.test(sum), 'summary: recipient, no credits, 90 days, link visibility');
      assert.equal(await page.isDisabled('.gift-go'), true, 'send stays off until the details are confirmed');
      await page.check('#gOk'); assert.equal(await page.isDisabled('.gift-go'), false);
      await page.fill('#gTo', '골목카페 사장님!'); assert.equal(await page.isChecked('#gOk'), false, 'editing the recipient asks for confirmation again');
      await page.fill('#gTo', '골목카페 사장님'); await page.check('#gOk'); await page.click('.gift-go');
      await page.waitForSelector('.gift-done:not([hidden]) input');
      assert.equal(await page.isDisabled('.gift-go'), true, 'no second gift until confirmed again');
      assert(/#\/gift\/g1a2b3c4d5$/.test(await page.inputValue('.gift-done input')));
      assert.equal(st.giftCreate.p_kind, 'owner'); assert.equal(st.giftCreate.p_job, 'job-v1'); assert.equal(st.giftCreate.p_credits, 0);
      await page.waitForSelector('.gift-list li');
      await page.click('.gift-k[data-k="friend"]'); assert(/100 ?크레딧.*잔액/.test(await page.textContent('.gift-sum')), 'friend gift shows the deduction');
      await page.check('#gOk'); await page.click('.gift-go');
      await page.waitForFunction(() => /충전한 회원만/.test(document.querySelector('.gift-note').textContent));
    });
    await page.close();
    const g = await browser.newPage({ viewport: { width: 390, height: 844 } }); const gs = mock(g, { login: false });
    await step('gift: a guest opens the link, sees the video and claims it after signing up', async () => {
      await g.goto(URL0 + '#/gift/g1a2b3c4d5'); await g.waitForSelector('.gift-card');
      assert(/골목카페 사장님/.test(await g.textContent('.gift-letter'))); assert(await g.isVisible('.gift-media video'));
      assert(/\+20/.test(await g.textContent('.gift-amount')));
      await g.click('.gift-take'); assert(await g.isVisible('#loginModal'));
      await g.fill('#loginEmail', 'n@b.c'); await g.click('#loginForm button[type=submit]');
      for (let i = 0; i < 50 && !gs.otp; i++) await g.waitForTimeout(100); assert(gs.otp, 'sign-in link requested');
      await g.goto(URL0 + '?via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await g.waitForFunction(() => location.hash === '#/gift/g1a2b3c4d5', null, { timeout: 8000 }); await g.waitForFunction(() => /선물/.test(document.body.innerText) && !document.querySelector('#loginModal:not([hidden])'));
      await g.waitForFunction(() => document.querySelector('.gift-acts') && /이미 받은/.test(document.querySelector('.gift-acts').textContent));
      assert.equal(gs.redeemed, 'g1a2b3c4d5');
      const bad = await browser.newPage(); mock(bad, { login: false }); await bad.goto(URL0 + '#/gift/zzzzzzzz'); await bad.waitForFunction(() => /찾을 수 없/.test(document.body.innerText)); await bad.close();
    });
    await g.close();
  }

  // 이벤트·가게 영상 마법사
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(page); await page.addInitScript(() => localStorage.setItem('vstudio.makeOpen', '1'));
    await step('event: home banner opens the challenge; shop wizard opens the video maker with a vertical promo prompt', async () => {
      await page.goto(URL0 + '#/'); await page.waitForSelector('.ev-banner'); await page.click('.ev-banner');
      await page.waitForSelector('.shopwiz'); assert(/#협찬/.test(await page.textContent('.ev-tags')));
      assert.equal(await page.locator('[data-a="apply"]').count(), 0, 'no email entry until entries open');
      await page.fill('#swName', '골목빵집'); await page.click('.sw-type [data-v="bakery"]'); await page.fill('#swMenu', 'salt bread');
      await page.click('.sw-go [data-a="t2v"]'); await page.waitForURL(/#\/video/); await page.waitForSelector('#f_prompt');
      const pr = await page.inputValue('#f_prompt'); assert(/bakery/.test(pr) && /salt bread/.test(pr) && /no on-screen text/.test(pr), pr);
      assert(/✦ \d/.test(await page.textContent('.go .gl')), 'cost on the generate button');
      await page.goto(URL0 + '#/gift'); await page.click('.gift-k[data-k="owner"]'); await page.waitForSelector('#gTo');
      assert.equal(await page.inputValue('#gTo'), '골목빵집');
    });
    await page.close();
  }

  // 음성 입력: 브라우저 음성인식 → 입력칸, 안 되는 브라우저는 녹음 → 서버 Whisper
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const vst = mock(page);
    await page.addInitScript(() => {
      window.SpeechRecognition = function () { const r = this; r.start = () => setTimeout(() => {
        r.onresult && r.onresult({ results: [[{ transcript: '골목 카페 딸기라떼' }]] }); setTimeout(() => r.onend && r.onend(), 30); }, 30); r.stop = () => {}; };
    });
    await step('voice: mic fills the home prompt via browser speech recognition and nudges Create', async () => {
      await page.goto(URL0 + '#/'); await page.waitForSelector('.quick .mic');
      assert(/말로/.test(await page.textContent('.voice-hint')));
      await page.click('.quick .mic'); await page.waitForSelector('#micSheet[data-st="ask"]:not([hidden])');
      assert(/허용/.test(await page.textContent('#micSheet .mstx'))); await page.click('#micSheet .ms-ok');
      await page.waitForFunction(() => /딸기라떼/.test(document.querySelector('#micSheet .mstx').textContent));
      await page.click('#micSheet .ms-ok'); await page.waitForSelector('#micSheet .msedit:visible'); await page.click('#micSheet .ms-ok');
      await page.waitForSelector('#micSheet', { state: 'hidden' }); assert.match(await page.inputValue('.quick textarea'), /딸기라떼/);
      await page.click('.quick .mic'); await page.waitForTimeout(150); assert.notEqual(await page.getAttribute('#micSheet', 'data-st'), 'ask', 'permission explainer shows only once');
      await page.goto(URL0 + '#/video'); await page.waitForSelector('#f_prompt'); await page.waitForSelector('.micwrap #f_prompt + .mic');
    });
    await page.close();
    const p2 = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const st2 = mock(p2);
    await p2.addInitScript(() => {
      delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
      navigator.mediaDevices.getUserMedia = () => Promise.resolve({ getTracks: () => [{ stop() {} }] });
      window.MediaRecorder = function () { const m = this; m.state = 'inactive'; m.mimeType = 'audio/webm';
        m.start = () => { m.state = 'recording'; }; m.stop = () => { m.state = 'inactive'; m.ondataavailable({ data: new Blob([new Uint8Array(4000)], { type: 'audio/webm' }) }); m.onstop(); }; };
      window.MediaRecorder.isTypeSupported = (t) => t === 'audio/webm';
    });
    await step('voice fallback: records and transcribes on the server when the browser has no speech recognition', async () => {
      await p2.goto(URL0 + '#/'); await p2.waitForSelector('.quick .mic'); await p2.click('.quick .mic'); await p2.click('#micSheet .ms-ok');
      await p2.waitForSelector('.quick .mic.rec'); await p2.waitForSelector('#micSheet[data-st="rec"] .bars'); await p2.click('#micSheet .ms-ok');
      await p2.waitForSelector('#micSheet .msedit:visible'); assert.match(await p2.inputValue('#micSheet .msedit'), /소금빵/); await p2.click('#micSheet .ms-ok');
      await p2.waitForFunction(() => document.querySelector('.quick textarea').value.includes('소금빵'));
      assert(/^data:audio\/webm;base64,/.test(st2.voice.audio)); assert.equal(st2.voice.lang, 'ko');
    });
    await p2.close();
  }

  await step('save and show off: done sheet, one-tap save, showcase link with utm before #, app buttons, prompt toggle, make private', async () => {
    const sp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const ss = mock(sp, { credits: 500, doneSheet: true });
    await sp.goto(URL0 + '#/image'); await sp.waitForSelector('#f_prompt');
    await sp.fill('#f_prompt', '고양이'); await sp.click('.form .go');
    await sp.goto(URL0 + '#/jobs'); await sp.waitForSelector('.job [data-a="save"]', { timeout: 12000 });
    assert.equal(await sp.locator('.job a[download]').count(), 0, 'old cross-origin download link is gone');
    const [dl] = await Promise.all([sp.waitForEvent('download'), sp.click('.job [data-a="save"]')]);
    assert.match(dl.suggestedFilename(), /^rhema-[0-9a-f]{8}\.svg/);
    // 영상 만들기 → 완성 시트 → 자랑하기
    await sp.goto(URL0 + '#/video'); await sp.waitForSelector('#f_prompt');
    await sp.fill('#f_prompt', '고래가 뛰는 바다'); await sp.click('.form .go');
    await sp.waitForSelector('#doneSheet video', { timeout: 12000 });
    assert(!(await sp.isVisible('#doneSheet [data-a="brag"]')), 'show-off waits until the user says the result matches');
    await sp.click('#doneSheet [data-a="qcok"]'); await sp.click('#doneSheet [data-a="brag"]');
    await sp.waitForSelector('#shareModal:not([hidden])');
    assert(!ss.shareCalls, 'opening the share window does not publish anything'); assert(!(await sp.isVisible('#shareUrl'))); assert.match(await sp.textContent('#shareSub'), /공개되지 않아요/);
    if (SHOTS) await sp.screenshot({ path: path.join(SHOTS, 'share-before.png') });
    await sp.click('[data-s="mk"]'); await sp.waitForSelector('#shareUrl:visible');
    assert.deepEqual(ss.shareCalls[0], { p_job: ss.jobs[0].id, p_on: true, p_prompt: false });
    assert.equal(await sp.inputValue('#shareUrl'), 'https://aiaijungle.github.io/vibe-ebook/studio/#/s/abc1234567');
    const x = await sp.getAttribute('#shareGrid a:has-text("X")', 'href');
    assert(decodeURIComponent(x).includes('studio/?utm_source=x&utm_medium=share#/s/abc1234567'), 'utm goes before the hash: ' + decodeURIComponent(x));
    assert(await sp.isVisible('#shareGrid a:has-text("Telegram")'));
    assert.deepEqual(await sp.locator('.sh-app').allTextContents(), ['Instagram', 'TikTok', '저장 후 YouTube에 올리기']);
    await sp.evaluate(() => { window.__sh = 0; navigator.share = () => { window.__sh++; return Promise.resolve(); }; navigator.canShare = () => true; });
    const pages0 = sp.context().pages().length; await sp.click('.sh-yt'); await sp.waitForTimeout(1200);
    assert.equal(await sp.evaluate(() => window.__sh), 0, 'YouTube button saves the file instead of opening the share sheet');
    for (const pg of sp.context().pages().slice(pages0)) await pg.close();
    assert(await sp.isVisible('#shareGrid .sh-save'));
    await sp.check('#shPrompt'); await sp.waitForFunction(() => document.querySelector('.toast') && /프롬프트/.test(document.body.innerText));
    assert.equal(ss.shareCalls[1].p_prompt, true);
    await sp.click('#shOff'); await sp.waitForSelector('#shareModal', { state: 'hidden' });
    assert.equal(ss.shareCalls[2].p_on, false);
    // 다시 보지 않기: 다음 영상부터 창이 뜨지 않는다
    await sp.fill('#f_prompt', '두 번째 고래'); await sp.click('.form .go');
    await sp.waitForSelector('#doneSheet', { timeout: 12000 }); assert.match(await sp.textContent('#doneSheet h3'), /결과가 나왔어요/);
    await sp.click('#doneSheet [data-a="never"]'); await sp.waitForSelector('#doneSheet', { state: 'detached' });
    await sp.fill('#f_prompt', '세 번째 고래'); await sp.click('.form .go'); await sp.waitForTimeout(7000);
    assert.equal(await sp.locator('#doneSheet').count(), 0, 'sheet stays off');
    await sp.close();
  });
  await step('showcase page: anyone can watch, AI label, remix the prompt, referral kept; private link shows a notice', async () => {
    const vp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const vs = mock(vp, { login: false });
    await vp.goto(URL0 + '#/s/abc1234567'); await vp.waitForSelector('.shv-card video');
    assert.equal(await vp.getAttribute('.shv-card video', 'src'), 'http://127.0.0.1:8000/tests/none.mp4');
    const meta = await vp.textContent('.shv-meta');
    assert(/레마스 ?AI로 만들었어요/.test(meta) && /AI 생성/.test(meta) && /12/.test(meta), meta);
    assert.match(await vp.textContent('.shv-p'), /노을 지는 바다 위 고래/);
    assert.equal(await vp.locator('.shv-own').count(), 0, 'no owner controls for visitors');
    assert.equal(await vp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.ref'))), 'friend01');
    assert(await vp.isVisible('.shv-cta .go'));
    await vp.waitForTimeout(3000); assert(!(await vp.isVisible('#loginModal')), 'sign-up popup does not cover the showcase');
    const w = await vp.evaluate(() => document.documentElement.scrollWidth); assert(w <= 390, 'no overflow ' + w);
    await vp.click('[data-a="remix"]'); await vp.waitForSelector('#f_prompt');
    assert.equal(await vp.inputValue('#f_prompt'), '노을 지는 바다 위 고래');
    await vp.goto(URL0 + '?lang=es#/s/zzzzzzzzzz'); await vp.waitForFunction(() => /privada o no existe/.test(document.body.innerText));
    await vp.goto(URL0 + '#/s/bad'); await vp.waitForFunction(() => /없는 페이지/.test(document.body.innerText));
    await vp.close();
    const op = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(op, { shareMine: true });
    await op.goto(URL0 + '#/s/abc1234567'); await op.waitForSelector('.shv-own');
    assert(await op.isVisible('.shv-own [data-a="off"]'));
    await op.close();
  });
  await step('private result: owner plays and downloads through private-media as a Blob, other accounts get a refusal, logout and delete release it', async () => {
    const pp = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); const ps = mock(pp, { privVid: true });
    const leaks = []; pp.on('request', (q) => { if (/fal\.media|object\/public|object\/sign|studio-private-media/.test(q.url())) leaks.push(q.url()); });
    await pp.goto(URL0 + '?lang=ko#/jobs'); await pp.waitForSelector('.grid .job [data-a="pplay"]');
    const card = pp.locator('.grid .job').first();
    assert.match(await card.textContent(), /비공개 결과 · 본인만 볼 수 있어요/);
    for (const a of ['share', 'gift', 'save', 'board']) assert.equal(await card.locator('[data-a="' + a + '"]').count(), 0, 'no ' + a + ' on a private result');
    assert.equal(ps.pm || 0, 0, 'nothing fetched before the owner asks');
    await card.locator('[data-a="pplay"]').click(); await pp.waitForSelector('.grid .job video');
    assert.match(await pp.getAttribute('.grid .job video', 'src'), /^blob:/); assert.equal(ps.pm, 1); assert.equal(ps.pmAuth, 'Bearer t');
    await pp.waitForFunction(() => { const v = document.querySelector('.grid .job video'); return v && v.readyState >= 1 && v.duration > 1; });
    assert.ok(await pp.evaluate(() => new Promise((ok) => { const v = document.querySelector('.grid .job video'); v.onseeked = () => ok(Math.abs(v.currentTime - 1.2) < 0.3); v.currentTime = 1.2; })), 'seek within the Blob');
    const [dl] = await Promise.all([pp.waitForEvent('download'), card.locator('[data-a="pdl"]').click()]);
    assert.match(dl.suggestedFilename(), /^rhema-c3333333\.mp4$/); assert.equal(ps.pm, 1, 'download reuses the same Blob');
    await pp.evaluate(() => document.getElementById('logoutBtn').click()); await pp.waitForFunction(() => !localStorage.getItem('vstudio.session'));
    assert.equal(await pp.locator('.grid .job video').count(), 0, 'video gone after logout'); assert.equal(await pp.evaluate(() => window.__privOpen()), 0, 'logout releases the Blob');
    assert.deepEqual(leaks, [], 'no public, signed or provider address'); await pp.close();
    const dp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ds = mock(dp, { privVid: true });
    await dp.goto(URL0 + '?lang=ko#/jobs'); await dp.waitForSelector('.grid .job [data-a="pplay"]');
    await dp.click('.grid .job [data-a="pplay"]'); await dp.waitForSelector('.grid .job video'); await dp.click('.grid .job [data-a="del"]');
    assert.equal(await dp.evaluate(() => window.__privOpen()), 0, 'delete releases the Blob'); assert.equal(ds.lastAction, 'delete'); await dp.close();
    const np = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ns = mock(np, { privVid: true, privDeny: true });
    await np.goto(URL0 + '?lang=ko#/jobs'); await np.waitForSelector('.grid .job [data-a="pplay"]'); await np.click('.grid .job [data-a="pplay"]');
    await np.waitForFunction(() => /열지 못했어요/.test(document.body.innerText)); assert.equal(await np.locator('.grid .job video').count(), 0); assert.equal(ns.pm, 1);
    assert.equal(await np.evaluate(() => window.__privOpen()), 0); await np.close();
    // R-05 v20: 2MiB 조각 3개로 받아 원본과 같은 바이트, 탐색·다운로드 동작, 조각마다 새 토큰 요청
    const rp = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); const rs = mock(rp, { privVid: true, privRange: true });
    await rp.goto(URL0 + '?lang=ko#/jobs'); await rp.click('.grid .job [data-a="pplay"]'); await rp.waitForSelector('.grid .job video');
    assert.deepEqual(rs.ranges, ['bytes=0-2097151', 'bytes=2097152-4194303', 'bytes=4194304-5243002']);
    await rp.waitForFunction(() => { const v = document.querySelector('.grid .job video'); return v && v.readyState >= 1 && v.duration > 1; });
    assert.ok(await rp.evaluate(() => new Promise((ok) => { const v = document.querySelector('.grid .job video'); v.onseeked = () => ok(true); v.currentTime = 1.2; })), 'seek after chunked load');
    const [rdl] = await Promise.all([rp.waitForEvent('download'), rp.click('.grid .job [data-a="pdl"]')]);
    const h = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
    assert.equal(h(require('fs').readFileSync(await rdl.path())), h(privBig()), 'downloaded bytes equal the source'); assert.equal(rs.ranges.length, 3);
    await rp.close();
    // 받는 도중 로그아웃: 남은 조각을 요청하지 않고 플레이어를 만들지 않는다
    const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ss = mock(sp, { privVid: true, privRange: true, privSlow: true });
    await sp.goto(URL0 + '?lang=ko#/jobs'); await sp.click('.grid .job [data-a="pplay"]');
    await sp.waitForFunction(() => /불러오는 중… \d+%/.test((document.querySelector('.grid .job [data-a="pplay"]') || {}).textContent || ''));
    await sp.evaluate(() => document.getElementById('logoutBtn').click()); ss.loggedOut = true; await sp.waitForTimeout(1500);
    assert(ss.ranges.length <= 2, 'no more chunks after logout: ' + ss.ranges.length); assert.equal(await sp.locator('.grid .job video').count(), 0);
    assert.equal(await sp.evaluate(() => window.__privOpen()), 0); await sp.close();
  });
  await step('private storage: my results get signed links, a failed save shows no link, shared links fetch a short link and stop after sharing is off', async () => {
    const pp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ps = mock(pp, { priv: true });
    await pp.goto(URL0 + '#/jobs'); await pp.waitForSelector('.grid .job img');
    const srcs = await pp.$$eval('.grid .job img', (a) => a.map((x) => x.getAttribute('src')));
    assert.deepEqual(srcs.filter((s) => /priv\.png/.test(s)), ['http://127.0.0.1:8000/tests/priv.png?token=t3600'], JSON.stringify(srcs));
    assert.equal(ps.media.length, 1); assert.deepEqual(ps.media[0].sort(), ['a1111111-1111-4111-8111-111111111111', 'b2222222-2222-4222-8222-222222222222']);
    assert(!(await pp.$$eval('.grid .job', (a) => a.map((x) => x.outerHTML).join(''))).includes('fal.media'));
    await pp.close();
    const vp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const vs = mock(vp, { login: false });
    await vp.goto(URL0 + '#/s/priv123456'); await vp.waitForSelector('.shv-card img');
    assert.equal(await vp.getAttribute('.shv-card img', 'src'), 'http://127.0.0.1:8000/tests/priv.png?token=t600'); assert.equal(vs.privShare, 1);
    await vp.close();
    const op = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(op, { login: false, shareOff: true });
    await op.goto(URL0 + '#/s/priv123456'); await op.waitForSelector('.shv .empty');
    assert.equal(await op.locator('.shv-card').count(), 0);
    await op.close();
  });
  await step('help center: search the knowledge base, ask, AI answers from my records, rate, hand over to a person, admin inbox', async () => {
    const gp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(gp, { login: false });
    await gp.goto(URL0 + '#/help'); await gp.waitForSelector('.hp-kb:not(.hp-first-video)');
    assert.match(await gp.textContent('.hp-kb:not(.hp-first-video) summary'), /실패했는데 크레딧/);
    assert(await gp.isVisible('.hp-form #cl'), 'guests are asked to log in to send a message');
    await gp.fill('.hp-q', 'zzz 없는말'); await gp.waitForFunction(() => /맞는 글이 없어요/.test(document.querySelector('.hp-faq').innerText));
    const w = await gp.evaluate(() => document.documentElement.scrollWidth); assert(w <= 390, 'no overflow ' + w);
    await gp.close();
    const hp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const hs = mock(hp, { admin: true });
    const failedId = crypto.randomUUID();
    hs.jobs = [{ id: failedId, kind: 'video', model: 'kling', input: { prompt: '고래' }, status: 'FAILED', error: 'timeout', cost: 40, refunded: true, created_at: new Date().toISOString() }];
    await hp.goto(URL0 + '#/jobs'); await hp.waitForSelector('.job [data-a="help"]');
    assert.match(await hp.textContent('.job .tags'), /크레딧 복구 완료/, 'refunded failure says credits restored');
    await hp.click('.job [data-a="help"]'); await hp.waitForSelector('.hp-f');
    assert.equal(await hp.inputValue('.hp-f select[name="job"]'), failedId, 'failed job is preselected');
    assert.equal(await hp.inputValue('.hp-f select[name="cat"]'), 'generation');
    await hp.click('.hp-f .go'); await hp.waitForFunction(() => /조금만 더/.test(document.querySelector('.hp-note').innerText));
    assert.equal(hs.tCreate, undefined, 'empty message is not sent');
    await hp.fill('.hp-f textarea', '영상이 실패했는데 크레딧이 사라졌어요'); await hp.click('.hp-f .go');
    await hp.waitForSelector('.hp-t[open] .hp-ai');
    assert.deepEqual({ ...hs.tCreate, p_body: undefined }, { p_subject: '', p_body: undefined, p_category: 'generation', p_lang: 'ko', p_job: failedId, p_order: null });
    assert.deepEqual(hs.aiCalls[0], { action: 'answer', ticketId: '11111111-2222-3333-4444-555555555555' });
    assert.match(await hp.textContent('.hp-t[open] .hp-ai'), /AI 답변[\s\S]*자동으로 돌아갔어요/);
    assert.match(await hp.textContent('.hp-t[open] summary'), /#7[\s\S]*AI 답변/);
    await hp.click('.hp-rate [data-h="0"]'); await hp.waitForSelector('.hp-t[open] .hp-sys');
    assert.equal(hs.rate.p_helpful, false);
    assert.match(await hp.textContent('.hp-t[open] .hp-sys'), /담당자에게 전달됐어요/);
    assert.match(await hp.textContent('.hp-t[open] summary'), /담당자 확인 중/);
    await hp.fill('.hp-t[open] .hp-reply textarea', '어제 밤 9시쯤이에요'); await hp.click('.hp-t[open] .hp-reply button');
    await hp.waitForFunction(() => /어제 밤 9시쯤/.test(document.querySelector('.hp-t[open] .hp-thread').innerText));
    assert.equal(hs.reply.p_body, '어제 밤 9시쯤이에요'); assert.equal(hs.aiCalls.length, 2, 'AI looks again after a reply');
    // 관리자 문의함
    await hp.goto(URL0 + '#/admin'); await hp.waitForSelector('.cx-t tr');
    assert.match(await hp.textContent('.cx-t tr'), /#3[\s\S]*담당자 확인 중[\s\S]*환불[\s\S]*!/);
    await hp.click('.cx-t tr'); await hp.waitForSelector('.cx-reply');
    assert.match(await hp.textContent('.cx-one .cx-int'), /내부 메모[\s\S]*rule:refund[\s\S]*90%/);
    assert.match(await hp.textContent('.cx-ctx'), /결제 회원[\s\S]*toss 8900 KRW COMPLETED/);
    await hp.click('.cx-reply [data-a="draft"]'); assert.match(await hp.inputValue('.cx-reply textarea'), /7일 안이고/);
    await hp.selectOption('.cx-reply select[name="st"]', 'waiting_user'); await hp.click('.cx-reply .btn.primary');
    await hp.waitForFunction(() => /저장했어요/.test(document.body.innerText));
    assert.deepEqual(hs.adminReply, { p_ticket: 'a1b2c3d4-0000-0000-0000-000000000001', p_body: '결제일로부터 7일 안이고 쓰지 않았다면 전액 환불돼요.', p_internal: false, p_status: 'waiting_user' });
    await hp.close();
    const fp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(fp, { ticketsFull: true });
    await fp.goto(URL0 + '#/help'); await fp.waitForSelector('.hp-f');
    await fp.fill('.hp-f textarea', '또 문의'); await fp.click('.hp-f .go');
    await fp.waitForFunction(() => /5개 있어요/.test(document.querySelector('.hp-note').innerText));
    await fp.close();
  });
  await step('help menu shows a dot when a ticket has a new answer, and clears it after opening help', async () => {
    const bp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const bs = mock(bp, {});
    bs.tickets = [{ id: '11111111-2222-3333-4444-555555555555', no: 9, status: 'waiting_user', subject: '문의', helpful: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      studio_ticket_messages: [{ id: 1, author: 'user', body: '문의', created_at: new Date().toISOString() }, { id: 2, author: 'agent', body: '확인했어요', created_at: new Date().toISOString() }] }];
    await bp.goto(URL0 + '#/jobs'); await bp.waitForSelector('.nav a[href="#/help"].has-new');
    await bp.click('.nav a[href="#/help"]'); await bp.waitForSelector('.hp-t');
    assert.equal(await bp.$('.nav a[href="#/help"].has-new'), null, 'dot clears on the help page');
    await bp.goto(URL0 + '#/jobs'); await bp.reload(); await bp.waitForSelector('.job, .empty, main');
    await bp.waitForTimeout(400);
    assert.equal(await bp.$('.nav a[href="#/help"].has-new'), null, 'stays cleared after reload (already seen)');
    await bp.close();
  });
  await step('no script injection from job, character, key, gift, admin or typed text', async () => {
    const xp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const xs = mock(xp, { xss: true, admin: true, owner: true, credits: 500 });
    for (const r of ['', 'jobs', 'image', 'video', 'characters', 'canvas', 'connect', 'settings', 'credits', 'admin', 'gift/g1a2b3c4d5', 'gift', 'help']) {
      await xp.goto(URL0 + '#/' + r); await xp.waitForTimeout(700);
      assert.equal(await xp.evaluate(() => window.__xss || 0), 0, 'script ran on #/' + r);
      assert(await xp.evaluate(() => !document.querySelector('a[href^="javascript"],img[src^="javascript"],video[src^="javascript"]')), 'javascript: URL rendered on #/' + r);
    }
    await xp.goto(URL0 + '#/'); await xp.waitForSelector('.quick textarea');
    await xp.evaluate((X) => { const ta = document.querySelector('.quick textarea'); ta.value = X; ta.dispatchEvent(new Event('input', { bubbles: true })); }, xs.X);
    await xp.waitForTimeout(300);
    assert.equal(await xp.evaluate(() => window.__xss || 0), 0, 'typed text');
    await xp.close();
  });

  // 모바일 가로 넘침
  const mp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(mp);
  for (const lang of ['ko', 'en', 'ja', 'zh', 'es']) for (const r of ['', 'make', 'make/lecture', 'originals', 'gift', 'gift/g1a2b3c4d5', 's/abc1234567', 'help', 'event', 'image', 'video', 'audio', 'tools', 'characters', 'canvas', 'jobs', 'credits', 'settings', 'connect']) {
    await mp.goto(URL0 + '?lang=' + lang + '#/' + r); await mp.waitForTimeout(300);
    const w = await mp.evaluate(() => document.documentElement.scrollWidth);
    const wide = w <= 390 ? '' : await mp.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > 391).slice(-4).map((e) => e.tagName + '.' + e.className).join(' | '));
    assert(w <= 390, lang + ' ' + r + ' overflows: ' + w + ' ' + wide);
  }
  pass++; console.log('ok - mobile: no horizontal overflow on 17 routes × 5 languages');
  for (const [lang, title, nav, opt] of [['zh', '你想做什么？', '积分', '简体中文'], ['es', '¿Qué quieres crear?', 'Créditos', 'Español']]) {
    await mp.goto(URL0 + '?lang=' + lang + '#/'); await mp.waitForSelector('.hero h2');
    { const ht = await mp.textContent('.hero h2'); assert(ht.trim() && !/[\uAC00-\uD7A3]/.test(ht), lang + ' headline translated: ' + ht); }
    assert.equal(await mp.getAttribute('html', 'lang'), lang);
    assert(new RegExp(nav).test(await mp.textContent('.nav')), lang + ' nav');
    assert(new RegExp(opt).test(await mp.textContent('#langSel')), lang + ' picker');
  }
  pass++; console.log('ok - Chinese and Spanish: home, menu and language picker are translated');
  await mp.goto(URL0 + '?lang=ko#/video'); await mp.waitForSelector('.cv');
  assert(/약 ₩[\d,]+/.test(await mp.textContent('.cv')), 'ko cost shows won');
  await mp.goto(URL0 + '?lang=en#/video'); await mp.waitForSelector('.cv');
  assert(!/₩/.test(await mp.textContent('.cv')), 'en cost has no won');
  pass++; console.log('ok - Korean cost shows an approximate won amount next to credits');
  if (SHOTS) { await mp.goto(URL0 + '?lang=ja#/video'); await mp.waitForTimeout(400); await mp.screenshot({ path: path.join(SHOTS, 'mobile-ja-video.png') }); }
  await mp.close();

  { // 디렉터 1단계: 프리셋 → 3컷 저장 → 컷 2만 수정 → 새로고침 유지 → 다른 탭 충돌 → 다른 계정 차단
    const store = { boards: {} };
    const sp = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(sp, { dirStore: store });
    await sp.goto(URL0); await sp.waitForSelector('#director .dir-card');
    assert.equal(await sp.locator('.sb').count(), 0, 'storyboard hidden without the dev flag');
    await sp.goto(URL0 + '?dirv1=1'); await sp.waitForSelector('.sb .sb-make');
    assert(/크레딧을 쓰지 않아요/.test(await sp.textContent('.sb-note')));
    await sp.click('.sb-p button[data-p="drama"]'); assert.equal(await sp.getAttribute('.sb-p button[data-p="drama"]', 'aria-pressed'), 'true');
    await sp.locator('form.quick textarea').first().fill(''); await sp.click('.sb-make');
    assert(/한 줄 적어/.test(await sp.textContent('.sb-note')), 'empty brief asks for a line first'); assert.equal(Object.keys(store.boards).length, 0);
    await sp.locator('form.quick textarea').first().fill('비 오는 골목'); await sp.click('.sb-make');
    await sp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3);
    const txt = () => sp.$$eval('.sb-shot textarea', (a) => a.map((t) => t.value));
    const before = await txt(); assert(/인물과 상황 소개: 비 오는 골목/.test(before[0]));
    await sp.fill('.sb-shot[data-no="2"] textarea', '갈등: 우산을 놓친다'); await sp.click('.sb-shot[data-no="2"] .sb-save');
    await sp.waitForFunction(() => /다른 컷은 그대로/.test(document.querySelector('.sb-note').textContent));
    let now = await txt(); assert.equal(now[0], before[0]); assert.equal(now[2], before[2]); assert.equal(now[1], '갈등: 우산을 놓친다');
    assert(/버전 2/.test(await sp.textContent('.sb-shot[data-no="2"] .sb-v')));
    assert(/이전 버전 \(버전 1\): 인물이 마주한 변화/.test(await sp.textContent('.sb-shot[data-no="2"] .sb-old')));
    await sp.click('.sb-shot[data-no="2"] .sb-use'); assert.equal(await sp.inputValue('.sb-shot[data-no="2"] textarea'), before[1]);
    assert.equal(store.boards[store.last].shots[1].text, '갈등: 우산을 놓친다', 'using a previous version does not save until asked');
    await sp.reload(); await sp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3);
    now = await txt(); assert.equal(now[1], '갈등: 우산을 놓친다'); assert.equal(now[0], before[0]);
    assert.equal(await sp.getAttribute('.sb-p button[data-p="drama"]', 'aria-pressed'), 'true');
    const b = store.boards[store.last]; b.shots[0].text = '다른 탭에서 고친 등장'; b.shots[0].rev++;   // 다른 탭이 같은 컷을 먼저 저장
    await sp.fill('.sb-shot[data-no="1"] textarea', '내가 고친 등장'); await sp.click('.sb-shot[data-no="1"] .sb-save');
    await sp.waitForFunction(() => /다른 탭에서 먼저/.test(document.querySelector('.sb-note').textContent));
    now = await txt(); assert.equal(now[0], '다른 탭에서 고친 등장', 'latest server value shown, not overwritten'); assert.equal(b.shots[0].text, '다른 탭에서 고친 등장');
    assert(/내가 쓴 내용: 내가 고친 등장/.test(await sp.textContent('.sb-shot[data-no="1"] .sb-mine')));
    // 비공개 레퍼런스: 형식·용량·권리 확인 후 예약 → 업로드 → 완료 표시(사용 승인 아님)
    assert.equal(await sp.isVisible('.sb-ref'), true);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082', 'hex');
    await sp.setInputFiles('.sb-file', { name: 'a.gif', mimeType: 'image/gif', buffer: png }); await sp.click('.sb-up');
    assert(/PNG·JPEG·WebP 사진만/.test(await sp.textContent('.sb-rnote')));
    await sp.setInputFiles('.sb-file', { name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(5242881) }); await sp.click('.sb-up');
    assert(/5MB 이하/.test(await sp.textContent('.sb-rnote')));
    await sp.setInputFiles('.sb-file', { name: 'me.png', mimeType: 'image/png', buffer: png }); await sp.click('.sb-up');
    assert(/권리를 확인/.test(await sp.textContent('.sb-rnote'))); assert.equal(Object.keys(store.refs || {}).length, 0, 'nothing reserved before checks pass');
    await sp.check('.sb-rights input'); await sp.selectOption('.sb-kind', 'product'); await sp.click('.sb-up');
    await sp.waitForSelector('.sb-refs li');
    assert(/제품 · 대표 — 업로드됨 · 사용 승인 전/.test(await sp.textContent('.sb-refs li')));
    const ref = Object.values(store.refs)[0]; assert.equal(ref.state, 'uploaded'); assert.equal(ref.bytes, png.length); assert.equal(ref.type, 'image/png');
    assert.equal(await sp.isChecked('.sb-rights input'), false, 'rights must be confirmed again for the next photo');
    for (const w of [280, 1280]) { await sp.setViewportSize({ width: w, height: 800 });
      assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll at ' + w); }
    await sp.close();
    const op = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(op, { dirStore: store, dirUser: 'u2' });
    await op.addInitScript((id) => localStorage.setItem('rh.dirBoard', id), store.last);
    await op.goto(URL0 + '?dirv1=1'); await op.waitForFunction(() => /열 수 없어요/.test((document.querySelector('.sb-note') || {}).textContent || ''));
    assert.equal(await op.locator('.sb-shot').count(), 0); assert.equal(await op.evaluate(() => localStorage.getItem('rh.dirBoard')), null);
    await op.close();
    pass++; console.log('ok - director step 1: preset storyboard saves, one-shot edit keeps others, survives reload, stale tab and other account handled');
  }
  { // 디렉터 모델 고르기 (목 응답: planModels는 테스트용 가짜 목록). 서버 목록만 '사용 가능', 빈 목록·목록 실패·오래된 선택·409 거절은 다른 모델로 몰래 돌리지 않는다
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: 'test/llm-' + i, name: 'Test LLM ' + i, kind: 'llm', publisher: i % 2 ? 'alpha' : 'beta', status: 'openrouter_candidate' }))
      .concat([{ id: 'fal/voice-a', name: 'Test Voice A', kind: 'voice', publisher: 'gamma', status: 'fal_documented' }, { id: 'fal/voice-b', name: 'Test Voice B', kind: 'voice', publisher: 'delta', status: 'verified' }]);
    const PM2 = [{ id: 'mock/flash', label: 'Mock Flash', publisher: 'mockco', credits: 2, kind: 'llm', status: 'available' }, { id: 'mock/mini', label: 'Mock Mini', publisher: 'mockco', credits: 3, kind: 'llm', status: 'available' }];
    const catRoute = (pg) => pg.route('**/director-models.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ rows }) }));
    const noOverflow = async (pg, w) => { await pg.setViewportSize({ width: w, height: 900 }); assert(await pg.evaluate((x) => document.documentElement.scrollWidth <= x + 1, w), 'no overflow at ' + w + 'px'); };
    // 0개: 기본 모델 + '추가 모델 준비 중', 카탈로그는 접혀 있고 고를 수 없다
    const z = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(z, { dirStore: { boards: {} } }); await catRoute(z);
    await z.addInitScript(() => localStorage.setItem('rh.dirModels', JSON.stringify({ voice: 'fal/voice-b' })));
    await z.goto(URL0 + '?dirv1=1'); await z.waitForFunction(() => /추가 모델 준비 중/.test((document.querySelector('.mp-note') || {}).textContent || ''));
    assert.equal(await z.locator('.mp-ok .mp-row').count(), 1); assert.match(await z.textContent('.mp-ok'), /기본 모델로 콘티 만들기/);
    assert.equal(await z.getAttribute('.mp-ok .mp-row', 'aria-pressed'), 'true'); assert.equal(await z.locator('.mp-more[open]').count(), 0, 'catalog folded');
    await z.click('.mp-more > summary'); await z.waitForSelector('.mp-cat .mp-row');
    assert.equal(await z.locator('.mp-cat button').count(), 0, 'catalog rows are not selectable'); assert.equal(await z.locator('.mp-cat .mp-row').count(), 24);
    assert.doesNotMatch(await z.textContent('.mp-cat'), /사용 가능/); assert.match(await z.textContent('.mp-count'), /30개 · 1\/2쪽/);
    await z.click('.mp-nav button >> nth=1'); assert.equal(await z.locator('.mp-cat .mp-row').count(), 6);
    await z.fill('.mp-bar input', 'llm 27'); assert.equal(await z.locator('.mp-cat .mp-row').count(), 1);
    await z.fill('.mp-bar input', ''); await z.selectOption('.mp-bar select', 'beta'); assert.equal(await z.locator('.mp-cat .mp-row').count(), 15);
    await z.focus('#mpT-llm'); await z.keyboard.press('ArrowRight'); assert.equal(await z.getAttribute('#mpT-voice', 'aria-selected'), 'true');
    assert.doesNotMatch(await z.textContent('.mp-cat'), /사용 가능/, 'verified voice in catalog is not shown as available'); assert.match(await z.textContent('.mp-note'), /서버 확인/);
    assert.match(await z.textContent('.mp-sum'), /기본 모델.*기본 보이스/);
    for (const w of [320, 390, 1280]) await noOverflow(z, w);
    await z.close();
    // 1개·2개: 서버 목록만 사용 가능, 고르면 견적·버튼·요청 llm·결과 모델 이름이 같다
    for (const list of [PM2.slice(0, 1), PM2]) {
      const o = await browser.newPage({ viewport: { width: 390, height: 900 } }); const st = mock(o, { dirStore: { boards: {} }, planModels: list }); await catRoute(o);
      await o.goto(URL0 + '?dirv1=1'); await o.waitForSelector('.mp-ok .mp-row >> nth=' + list.length);
      assert.equal(await o.locator('.mp-ok .mp-row').count(), list.length + 1); assert.doesNotMatch(await o.textContent('.mp-note'), /준비 중/);
      const last = list[list.length - 1];
      await o.click('.mp-ok .mp-row >> nth=' + list.length); assert.equal(await o.getAttribute('.mp-ok .mp-row >> nth=' + list.length, 'aria-pressed'), 'true');
      assert.match(await o.textContent('.mp-sum'), new RegExp(last.label + ' \\(' + last.credits + ' 크레딧\\)'));
      await o.click('.mp-more > summary'); await o.fill('.mp-bar input', 'llm 3'); assert.doesNotMatch(await o.textContent('.mp-cat'), /사용 가능/);
      for (const w of [320, 1280]) await noOverflow(o, w);
      await o.setViewportSize({ width: 390, height: 900 });
      await o.goto(URL0 + '#/make/shorts'); await o.waitForSelector('.mk-plan');
      assert.match(await o.textContent('.mk-plan'), new RegExp('\\(' + last.credits + ' 크레딧\\)')); assert.match(await o.textContent('.mk-llm'), new RegExp(last.label));
      await o.fill('#mkTopic', '모델 테스트'); await o.click('.mk-plan'); await o.waitForSelector('.mk-scene');
      assert.equal(st.planBody.llm, last.id); assert.match(await o.textContent('.mk-pnote'), new RegExp('모델: ' + last.label + ' · ' + last.credits + ' 크레딧 사용'));
      await o.close();
    }
    // 오래된 선택: 서버 목록에 없으면 기본 모델로 바꾸고 눈에 보이게 알린다 (요청은 보내지 않음)
    const s = await browser.newPage({ viewport: { width: 390, height: 900 } }); const ss = mock(s, { dirStore: { boards: {} }, planModels: PM2.slice(0, 1) }); await catRoute(s);
    await s.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mock/retired' })); } });
    await s.goto(URL0 + '#/make/shorts'); await s.waitForSelector('.mk-plan'); await s.fill('#mkTopic', '오래된 선택'); await s.click('.mk-plan');
    await s.waitForFunction(() => /mock\/retired.*콘티를 만들지 않았어요/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(ss.plans || 0, 0, 'no plan request for a stale model');
    await s.click('.mk-plan'); await s.waitForSelector('.mk-scene'); assert.equal(ss.planBody.llm, undefined, 'second press uses the default model on purpose');
    assert.match(await s.textContent('.mk-pnote'), /모델: 기본 모델/);
    await s.close();
    // 서버가 409 plan_model_unavailable로 거절: 다른 모델로 다시 보내지 않는다
    const g = await browser.newPage({ viewport: { width: 390, height: 900 } }); const gs = mock(g, { dirStore: { boards: {} }, planModels: PM2, planGone: ['mock/mini'] }); await catRoute(g);
    await g.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mock/mini' })); } });
    await g.goto(URL0 + '#/make/shorts'); await g.waitForSelector('.mk-plan'); await g.fill('#mkTopic', '거절'); await g.click('.mk-plan');
    await g.waitForFunction(() => /Mock Mini.*콘티를 만들지 않았어요/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(gs.plans, 1); assert.equal(gs.planBody.llm, 'mock/mini'); assert.equal(await g.locator('.mk-scene').count(), 0);
    assert.equal(await g.evaluate(() => JSON.parse(localStorage.getItem('rh.dirModels')).llm), undefined);
    await g.close();
    // 목록 실패: 사용 가능 확인 실패 + 다시 불러오기, 고른 모델이 있으면 콘티를 만들지 않는다. 카탈로그 실패도 표시
    const f = await browser.newPage({ viewport: { width: 390, height: 900 } }); const fs = mock(f, { dirStore: { boards: {} }, catFail: true });
    await f.route('**/director-models.json', (r) => r.fulfill({ status: 404, body: '' }));
    await f.addInitScript(() => localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mock/flash' })));
    await f.goto(URL0 + '?dirv1=1'); await f.waitForFunction(() => /확인하지 못했어요/.test((document.querySelector('.mp-note') || {}).textContent || ''));
    assert.equal(await f.locator('.mp-retry').count(), 1); assert.match(await f.textContent('.mp-count'), /불러오지 못했어요/);
    await f.goto(URL0 + '#/make/shorts'); await f.waitForSelector('.mk-plan'); await f.fill('#mkTopic', '목록 실패'); await f.click('.mk-plan');
    await f.waitForFunction(() => /mock\/flash.*만들 수 없어요/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(fs.plans || 0, 0);
    await f.close();
    // 응답이 끊김(502, 목): 같은 요청 ID로 결과만 확인, 새 콘티 요청·차감 없음, 새로고침해도 유지
    const l = await browser.newPage({ viewport: { width: 390, height: 900 } }); const ls2 = mock(l, { dirStore: { boards: {} }, planModels: PM2, planLost: 1, planReqId: true }); await catRoute(l);
    await l.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mock/flash' })); } });
    await l.goto(URL0 + '#/make/shorts'); await l.waitForSelector('.mk-plan'); await l.fill('#mkTopic', '끊김'); await l.click('.mk-plan');
    await l.waitForFunction(() => /새로 요청하지 않았어요/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    const rid = ls2.planBody.request_id; assert(rid && rid.length >= 8, 'plan carries a request id'); assert.equal(ls2.planBody.requestId, undefined, 'only request_id'); assert.equal(ls2.plans, 1);
    assert.match(await l.textContent('.mk-plan'), /결과 확인/); assert(await l.isVisible('.mk-fresh'));
    await l.reload(); await l.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
    await l.click('.mk-plan'); await l.waitForSelector('.mk-scene');
    assert.equal(ls2.plans, 1, 'no second plan request'); assert.equal(ls2.statusBody.request_id, rid, 'same request id after reload'); assert.equal(ls2.statusBody.requestId, undefined);
    assert.match(await l.textContent('.mk-pnote'), /Mock Flash · 2 크레딧 사용/); assert.equal(await l.locator('.mk-scene').count(), 2);
    assert(!(await l.isVisible('.mk-fresh'))); assert.doesNotMatch(await l.textContent('.mk-plan'), /결과 확인/);
    await l.close();
    // 서버 DB 모양({state, result}): 처음엔 processing → 기다림 안내, 다음엔 completed → 같은 결과 복구. 요청 ID는 UUID
    const q = await browser.newPage({ viewport: { width: 390, height: 900 } }); const qs = mock(q, { dirStore: { boards: {} }, planLost: 1, statusMode: 'db', pendingOnce: true, planReqId: true }); await catRoute(q);
    await q.goto(URL0 + '#/make/shorts'); await q.waitForSelector('.mk-plan'); await q.fill('#mkTopic', 'DB 모양'); await q.click('.mk-plan');
    await q.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
    assert.match(qs.planBody.request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); assert.equal(qs.planBody.requestId, undefined);
    await q.click('.mk-plan'); await q.waitForFunction(() => /아직 만드는 중/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    await q.click('.mk-plan'); await q.waitForSelector('.mk-scene'); assert.equal(qs.plans, 1); assert.equal(qs.statusCalls, 2);
    assert.match(await q.textContent('.mk-pnote'), /기본 모델 \(mock\/default\) · 1 크레딧 사용/);
    await q.close();
    // 서버가 결과 확인을 아직 모름: 안내만, 새로 만들기는 확인창을 거쳐야 새 ID로 요청
    const u = await browser.newPage({ viewport: { width: 390, height: 900 } }); const us = mock(u, { dirStore: { boards: {} }, planLost: 1, statusMode: 'unsupported' }); await catRoute(u);
    await u.goto(URL0 + '#/make/shorts'); await u.waitForSelector('.mk-plan'); await u.fill('#mkTopic', '미지원'); await u.click('.mk-plan');
    await u.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
    assert.equal(us.planBody.request_id, undefined, 'no request_id without server flag'); await u.click('.mk-plan');
    await u.waitForFunction(() => /지원하지 않아요/.test((document.querySelector('.mk-pnote') || {}).textContent || '')); assert.equal(us.plans, 1); assert.equal(us.statusCalls || 0, 0);
    u.once('dialog', (d) => d.dismiss()); await u.click('.mk-fresh'); assert.equal(us.plans, 1, 'dismissed confirm sends nothing');
    u.once('dialog', (d) => d.accept()); await u.click('.mk-fresh'); await u.waitForSelector('.mk-scene');
    assert.equal(us.plans, 2);
    await u.close();
    // 편집 보존: 응답 끊김 뒤 장면을 직접 고치면, 복구 결과가 와도 자동 교체하지 않고 미리보기 + 명시 선택만
    for (const choice of ['keep', 'use']) {
      const v = await browser.newPage({ viewport: { width: 390, height: 900 } }); const vs = mock(v, { dirStore: { boards: {} }, planLost: 1, statusMode: 'db', planReqId: true }); await catRoute(v);
      await v.goto(URL0 + '#/make/shorts'); await v.waitForSelector('.mk-plan'); await v.fill('#mkTopic', '편집 보존'); await v.click('.mk-plan');
      await v.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
      await v.click('.mk-add'); await v.waitForSelector('.mk-scene textarea'); await v.fill('.mk-scene textarea >> nth=0', '내가 고친 장면'); await v.waitForTimeout(400);
      await v.reload(); await v.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
      const before = await v.locator('.mk-scene').count();
      await v.click('.mk-plan'); await v.waitForSelector('.mk-draft:not([hidden])');
      assert.equal(vs.plans, 1); assert.match(await v.textContent('.mk-draft'), /2장면/); assert.equal(await v.locator('.mk-scene').count(), before, 'edits not replaced');
      assert.equal(await v.inputValue('.mk-scene textarea >> nth=0'), '내가 고친 장면');
      if (choice === 'keep') { await v.click('.mk-keep'); assert(await v.locator('.mk-draft[hidden]').count()); assert.equal(await v.inputValue('.mk-scene textarea >> nth=0'), '내가 고친 장면'); }
      else { v.once('dialog', (d) => d.accept()); await v.click('.mk-use-draft'); await v.waitForFunction(() => document.querySelectorAll('.mk-scene').length === 2); assert(await v.evaluate(() => [...document.querySelectorAll('.mk-scene textarea')].some((t) => t.value === 'kept 1')), 'recovered plan applied'); assert(await v.evaluate(() => ![...document.querySelectorAll('.mk-scene textarea')].some((t) => t.value === '내가 고친 장면'))); }
      assert.doesNotMatch(await v.textContent('.mk-plan'), /결과 확인/);
      await v.close();
    }
    // 그 요청이 서버에 없음(404)은 ID를 비우고, 연결 실패와 구분한다
    const n = await browser.newPage({ viewport: { width: 390, height: 900 } }); const ns = mock(n, { dirStore: { boards: {} }, planLost: 1, statusMode: '404', planReqId: true }); await catRoute(n);
    await n.goto(URL0 + '#/make/shorts'); await n.waitForSelector('.mk-plan'); await n.fill('#mkTopic', '404'); await n.click('.mk-plan');
    await n.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || '')); await n.click('.mk-plan');
    await n.waitForFunction(() => /서버에 이 요청이 없어요/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.doesNotMatch(await n.textContent('.mk-plan'), /결과 확인/); assert.equal(ns.plans, 1);
    await n.close();
    {
    // 견적 경로(목): 첫 클릭은 견적만(차감 0), 두 번째 클릭에 quote_id·max_credits·request_id로 만든다. 가격이 바뀌면 비교만 보여주고 자동 재제출하지 않는다
    const DL = [{ model_id: 'mockco/quote-llm', name: 'Mock Quote LLM with a really long model name for fold screens', developer: 'mockco', state: 'verified' }, { model_id: 'mockco/cand', name: 'Candidate', developer: 'mockco', state: 'candidate' }];
    const DV = [{ id: 'xai-tts', name: 'xAI TTS', languages: ['ko', 'en', 'ja', 'zh'], status: 'available' }, { id: 'kokoro-japanese', name: 'Kokoro Japanese', languages: ['ja'], status: 'available' }, { id: 'minimax-speech-28-hd', name: 'MiniMax 2.8 HD', languages: ['ko', 'en'], status: 'verification_pending' }];
    const qp = await browser.newPage({ viewport: { width: 390, height: 900 } }); const qs = mock(qp, { dirStore: { boards: {} }, dLlm: DL, dVoices: DV, dqPrice: (n) => (n >= 2 ? 6 : 4), dpChanged: true }); await catRoute(qp);
    await qp.goto(URL0 + '?dirv1=1'); await qp.waitForSelector('.mp-ok .mp-row >> nth=1');
    assert.equal(await qp.locator('.mp-ok .mp-row').count(), 2, 'only verified model selectable'); assert.match(await qp.textContent('.mp-ok'), /견적 후 표시/); assert.doesNotMatch(await qp.textContent('.mp-ok'), /Candidate/);
    const nb = await qp.evaluate(() => { const b = document.querySelectorAll('.mp-ok .mp-row b')[1]; return Math.round(b.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)); }); assert(nb <= 2, 'long name wraps to at most 2 lines');
    await qp.click('#mpT-voice'); const vt = await qp.textContent('.mp-ok');
    assert.match(vt, /xAI TTS/); assert.match(vt, /ja 전용/); assert.match(vt, /검증 중/); assert.equal(await qp.locator('.mp-ok button.mp-row').count(), 1, 'voices browse-only until server opens selection');
    await qp.click('#mpT-llm'); await qp.click('.mp-ok .mp-row >> nth=1');
    for (const w of [320, 1280]) await noOverflow(qp, w);
    await qp.setViewportSize({ width: 390, height: 900 }); await qp.goto(URL0 + '#/make/shorts'); await qp.waitForSelector('.mk-plan');
    assert.match(await qp.textContent('.mk-plan'), /가격 확인/); await qp.fill('#mkTopic', '견적 테스트'); await qp.click('.mk-plan');
    await qp.waitForFunction(() => /이 작업 4 크레딧 · 보유 50 크레딧 · \d\d:\d\d까지/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(qs.credits, 50, 'quote charges nothing'); assert.equal(qs.dq[0].modelId, 'mockco/quote-llm'); assert.equal(qs.dq[0].scenes > 0, true);
    assert.match(await qp.textContent('.mk-plan'), /4 크레딧로 콘티 만들기/);
    await qp.click('.mk-plan'); await qp.waitForFunction(() => /4 크레딧 → 6 크레딧/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(qs.dplans, 1, 'no automatic resubmit after price change'); assert.equal(qs.dpBody.quote_id, 'q-1'); assert.equal(qs.dpBody.max_credits, 4); assert.match(qs.dpBody.request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    assert.equal(await qp.locator('.mk-scene').count(), 0); assert.match(await qp.textContent('.mk-plan'), /6 크레딧로 콘티 만들기/);
    await qp.click('.mk-plan'); await qp.waitForSelector('.mk-scene');
    assert.equal(qs.dplans, 2); assert.equal(qs.dpBody.quote_id, 'q-2'); assert.equal(qs.dpBody.max_credits, 6); assert.equal(qs.credits, 44);
    assert.match(await qp.textContent('.mk-pnote'), /Mock Quote LLM/); assert.match(await qp.textContent('.mk-plan'), /가격 확인/, 'quote used once');
    await qp.close();
    // 202 → 새로 만들지 않고 director-llm-status로 확인(정산 확인 중 한 번 → 완료)
    const r2 = await browser.newPage({ viewport: { width: 390, height: 900 } }); const rs = mock(r2, { dirStore: { boards: {} }, dLlm: DL, dp202: true, dpRecon: true }); await catRoute(r2);
    await r2.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mockco/quote-llm' })); } });
    await r2.goto(URL0 + '#/make/shorts'); await r2.waitForSelector('.mk-plan'); await r2.fill('#mkTopic', '202'); await r2.click('.mk-plan');
    await r2.waitForFunction(() => /크레딧로 콘티 만들기/.test((document.querySelector('.mk-plan') || {}).textContent || '')); await r2.click('.mk-plan');
    await r2.waitForFunction(() => /결과를 확인하는 중인 요청/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    const rid2 = rs.dpBody.request_id; assert.match(await r2.textContent('.mk-plan'), /결과 확인/);
    await r2.reload(); await r2.waitForFunction(() => /결과 확인/.test((document.querySelector('.mk-plan') || {}).textContent || ''));
    await r2.click('.mk-plan'); await r2.waitForFunction(() => /결과를 확인하는 중인 요청/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    await r2.click('.mk-plan'); await r2.waitForSelector('.mk-scene');
    assert.equal(rs.dplans, 1, 'no second plan'); assert.equal(rs.dsBody.request_id, rid2); assert.equal(rs.dsCalls, 2);
    await r2.close();
    // 견적 거절: 가격 확인 중(pricing_unverified)은 다른 모델로 바꾸지 않고 그대로 알린다
    const u = await browser.newPage({ viewport: { width: 390, height: 900 } }); const us = mock(u, { dirStore: { boards: {} }, dLlm: DL, dqErr: 'pricing_unverified' }); await catRoute(u);
    await u.addInitScript(() => localStorage.setItem('rh.dirModels', JSON.stringify({ llm: 'mockco/quote-llm' })));
    await u.goto(URL0 + '#/make/shorts'); await u.waitForSelector('.mk-plan'); await u.fill('#mkTopic', 'x'); await u.click('.mk-plan');
    await u.waitForFunction(() => /가격을 확인하는 중입니다/.test((document.querySelector('.mk-pnote') || {}).textContent || ''));
    assert.equal(us.plans || 0, 0); assert.equal(us.dplans || 0, 0); assert.match(await u.textContent('.mk-llm'), /Mock Quote LLM/);
    await u.close();
    pass++; console.log('ok - director quote flow (mock): verified LLM only, quote first (no charge), plan sends quote_id/max_credits/request_id, price change compared without resubmit, 202/reconciliation checked by status after reload, voice list browse-only with language/verification status');
    }
    pass++; console.log('ok - director model picker (mock): only server planModels selectable, 0/1/2 models, folded catalog, no voice available, stale choice, 409 no fallback, load failure, 320/390/PC, lost reply keeps request id and checks instead of re-planning');
  }
  { // 홈 샘플 영상이 막히면 첫 프레임 포스터와 안내를 보여 준다
    const v = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(v, { login: false });
    await v.route('**/showcase/sample-*.mp4*', (r) => r.abort());
    await v.goto(URL0 + '?lang=ko'); await v.waitForSelector('.vid-fail.has-poster img');
    assert.match(await v.getAttribute('.vid-fail img', 'src'), /reba-demo-poster\.jpg/); assert.match(await v.textContent('.vid-fail'), /불러오지 못했어요/);
    assert.ok(await v.evaluate(() => document.documentElement.scrollWidth <= 390)); await v.close();
    pass++; console.log('ok - home sample video failure keeps the first-frame poster with a notice');
  }
  { // 출시 QA: 요금제 상태(불러오기 실패·다시 시도·국내 카드만·결제 준비 중), 이벤트 접수 준비 중
    const a = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(a, { login: false, payFail: 1 });
    await a.goto(URL0 + '?lang=ko#/credits'); await a.waitForSelector('.pr-st[data-st="fail"] button');
    assert.match(await a.textContent('.pr-st[data-st="fail"]'), /불러오지 못했어요/);
    await a.click('.pr-st[data-st="fail"] button'); await a.waitForSelector('.onetime .pack');
    assert.equal(await a.locator('.pr-st[data-st="fail"]').count(), 0); await a.close();
    const b = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(b, { login: false, tossOnly: true });
    await b.goto(URL0 + '?lang=ko#/credits'); await b.waitForSelector('.onetime .pack');
    assert.equal(await b.locator('.plans').isVisible(), false, 'domestic-only: KRW top-ups only'); assert.match(await b.textContent('.onetime'), /₩8,900/); assert.equal(await b.locator('.plans .pack').count(), 0, 'no subscription cards without a subscription method');
    assert.match(await b.textContent('.onetime'), /₩/, 'domestic card only: prices in KRW');
    assert.match(await b.textContent('.dfy-note'), /이메일 상담/); assert.equal(await b.locator('.dfy-card a.btn.primary').count(), 0, 'inquiry is not styled as checkout');
    await b.close();
    const d = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(d, { login: false });
    await d.goto(URL0 + '?lang=ko#/credits'); await d.waitForSelector('.onetime .pack'); await d.waitForSelector('.plans .pack');
    assert.match(await d.textContent('.onetime'), /₩8,900/, 'domestic top-ups in KRW from the start'); assert.match(await d.textContent('.plans'), /\$9/, 'subscriptions in USD');
    await d.close();
    const f = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(f, { login: false, payFail: 9 });
    await f.goto(URL0 + '?lang=ko#/credits'); await f.waitForSelector('.pr-st[data-st="fail"]'); assert.equal(await f.locator('.dfy-card').count() > 0, true, 'done-for-you stays when prices fail'); await f.close();
    const c = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(c, { login: false, payOff: true });
    await c.goto(URL0 + '?lang=ko#/credits'); await c.waitForSelector('.pr-st[data-st="paySoon"]'); await c.close();
    const e = await browser.newPage({ viewport: { width: 320, height: 900 } }); mock(e);
    await e.goto(URL0 + '?lang=ko#/event'); await e.waitForSelector('.ev-reward');
    const txt = await e.textContent('.evv');
    assert(!/30초/.test(txt), 'no unmeasured 30-second claim'); assert(/접수 준비 중/.test(txt)); assert(!/선착순|100명|7일 안에|100\s?크레딧/.test(txt), 'no reward promises before entries open');
    assert.equal(await e.locator('.evv a[href^="mailto:"]').count(), 0, 'no email entry button'); assert(/허락받은 것만/.test(txt));
    assert.equal(await e.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await e.click('[data-a="start"]'); await e.close();
    pass++; console.log('ok - launch QA: pricing load/fail/retry, KRW-only, payments pending, event entries pending');
  }
  {   // 비로그인으로 제작 화면에 바로 들어와 말하는 동안 자동 가입창이 끼어들지 않는다
    const wp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(wp, { login: false, intro: true });
    await wp.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1');
      const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => st(f, ms, ...a);   // 2.5초 타이머를 시험이 직접 울린다
      class FakeSR { start() { if (window.__said) return; window.__said = 1; st(() => this.onresult && this.onresult({ results: [Object.assign([{ transcript: '승마장에서 말을 타는 여성.' }], { isFinal: true })], resultIndex: 0 }), 30); }
        stop() { st(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; });
    await step('guest voice on a direct link: the automatic sign-up offer never interrupts speaking or editing', async () => {
      await wp.goto(URL0 + '?lang=ko#/video'); await wp.waitForSelector('.mic:visible'); await wp.click('.mic:visible');
      await wp.waitForFunction(() => /승마장/.test(document.querySelector('#micSheet .mstx').textContent));
      await wp.waitForTimeout(2700); assert.equal(await wp.isVisible('#loginModal'), false);
      await wp.click('#micSheet .ms-ok'); await wp.waitForSelector('#micSheet .msedit:visible'); await wp.fill('#micSheet .msedit', '승마장에서 말을 타는 여성, 실사.');
      assert.equal(await wp.isVisible('#loginModal'), false);
      assert.equal(await wp.evaluate(() => document.activeElement.classList.contains('msedit')), true);
      await wp.click('#micSheet .ms-ok'); await wp.waitForSelector('#micSheet', { state: 'hidden' });
      assert((await wp.$$eval('textarea', a => a.map(x => x.value))).some(v => /여성, 실사\.$/.test(v)));
      await wp.evaluate(() => document.activeElement.blur()); await wp.waitForTimeout(2700); assert.equal(await wp.isVisible('#loginModal'), false);   // 자동 가입창은 없다
    });
    await wp.close();
  }
  {   // 말하기 안정화: 녹음 보존 · 로그인 뒤 이어가기 · 앱 안 안내 · 소리/시간 표시 · 반복 정리
    const shot = async (pg, n) => { if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); };
    const recorder = (wave) => { localStorage.setItem('vstudio.micAsked', '1'); delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
      const C = window.AudioContext; navigator.mediaDevices.getUserMedia = () => { const c = new C(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = window.__gain = c.createGain(); g.gain.value = wave; o.connect(g); g.connect(d); o.start(); return Promise.resolve(d.stream); };
      window.MediaRecorder = function () { const m = this; m.state = 'inactive'; m.mimeType = 'audio/webm;codecs=opus';
        m.start = () => { m.state = 'recording'; }; m.stop = () => { m.state = 'inactive'; m.ondataavailable({ data: new Blob([new Uint8Array(4000).fill(7)]) }); m.onstop(); }; };
      window.MediaRecorder.isTypeSupported = () => true; };
    const ARGS = { viewport: { width: 360, height: 740 } };
    const a = await browser.newPage(ARGS); const as = mock(a); as.voiceFail = 1; await a.addInitScript(recorder, 0.3);
    await step('voice: real level bars, clock and silence hint; a failed conversion keeps the recording and retries the same audio', async () => {
      await a.goto(URL0 + '?lang=ko#/'); await a.click('.quick .mic'); await a.waitForSelector('#micSheet[data-st="rec"] .bars.lvl');
      await a.waitForFunction(() => parseInt(document.querySelectorAll('#micSheet .bars i')[4].style.height) > 14); assert.match(await a.textContent('.mstime'), /^0:0\d \/ 1:00$/); assert(await a.evaluate(() => { const bs = document.querySelector('#micSheet .bars').getBoundingClientRect(), i = [...document.querySelectorAll('#micSheet .bars i')].map((x) => x.getBoundingClientRect()); return i.every((r) => Math.round(r.width) === 5) && Math.abs((i[0].left + i[8].right) / 2 - (bs.left + bs.right) / 2) < 2; }), 'bars are centered and full width'); await shot(a, 'voice-rec');
      await a.evaluate(() => { window.__gain.gain.value = 0; }); await a.waitForSelector('.mshint.warn', { timeout: 7000 }); assert.match(await a.textContent('.mshint'), /소리가 안 들려요/); await shot(a, 'voice-quiet');
      await a.mouse.click(180, 8); assert(await a.isVisible('#micSheet'), 'tapping outside does not throw the speech away');
      await a.click('.ms-ok'); await a.waitForSelector('#micSheet[data-st="retry"]'); assert.match(await a.textContent('#micSheet'), /녹음은 그대로/); await shot(a, 'voice-retry');
      assert(await a.evaluate(() => document.querySelector('.msbox').scrollWidth <= innerWidth));
      await a.click('.ms-ok'); await a.waitForSelector('.msedit:visible'); assert.equal(as.voices.length, 2); assert.equal(as.voices[0], as.voices[1]); assert.match(as.voices[0], /^data:audio\/webm;base64,/);
    });
    await a.close();
    const vm = await browser.newPage(ARGS); const vms = mock(vm); vms.voiceErr = 'invalid_request'; await vm.addInitScript(recorder, 0.3);
    await step('voice: a conversion the server cannot do closes the sheet and moves to typing', async () => {
      await vm.goto(URL0 + '?lang=ko#/'); await vm.fill('.quick textarea', '기존 문장'); await vm.click('.quick .mic'); await vm.waitForSelector('#micSheet[data-st="rec"]');
      await vm.waitForTimeout(600); await vm.click('.ms-ok');
      await vm.waitForFunction(() => /직접 적어 주세요/.test((document.querySelector('.toast') || {}).textContent || ''));
      assert(!(await vm.isVisible('#micSheet .ms-ok')), 'sheet closed'); assert.equal(vms.voices.length, 1, 'sent once');
      assert(await vm.evaluate(() => document.activeElement && document.activeElement.tagName === 'TEXTAREA'), 'typing box focused');
      assert.match(await vm.inputValue('.quick textarea'), /기존 문장/);
    });
    await vm.close();
    const z = await browser.newPage(ARGS); const zs = mock(z); await z.addInitScript(recorder, 0);
    await step('voice: a silent recording is kept and not sent until the user decides', async () => {
      await z.goto(URL0 + '?lang=ko#/'); await z.click('.quick .mic'); await z.waitForSelector('#micSheet .bars.lvl'); await z.waitForTimeout(400); await z.click('.ms-ok');
      await z.waitForSelector('#micSheet[data-st="retry"]'); assert.match(await z.textContent('.mstx'), /소리가 안 들려요/); assert(!zs.voice);
      await z.click('.ms-re'); await z.waitForSelector('#micSheet[data-st="rec"]');
    });
    await z.close();
    const g = await browser.newPage(ARGS); const gs = mock(g, { login: false, intro: true }); await g.addInitScript(recorder, 0.3);
    const signIn = () => localStorage.setItem('vstudio.session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'a@b.c' } }));
    await step('voice: a guest records first, logs in, then converts the same recording; it expires after 30 minutes', async () => {
      await g.goto(URL0 + '?lang=ko'); await g.click('#intro .mic:visible'); await g.waitForSelector('#micSheet[data-st="rec"] .bars.lvl'); assert(!(await g.isVisible('#loginModal'))); await g.waitForTimeout(250); await g.click('.ms-ok');
      await g.waitForSelector('#loginModal', { state: 'visible' }); assert.match(await g.textContent('#loginNote'), /30분 동안 보관/); assert(!gs.voice); await shot(g, 'voice-login');
      await g.evaluate(signIn); await g.reload(); await g.waitForSelector('#micSheet[data-st="retry"]'); assert(!gs.voice, 'nothing is sent until the user taps'); await shot(g, 'voice-held');
      await g.click('.ms-ok'); await g.waitForSelector('.msedit:visible'); await g.click('.ms-ok');
      assert.match(await g.inputValue('#intro textarea >> nth=0'), /소금빵/); assert.equal(await g.evaluate(() => localStorage.getItem('vstudio.micHeld')), null);
      await g.evaluate(() => localStorage.setItem('vstudio.micHeld', JSON.stringify({ audio: 'data:audio/webm;base64,AA', lang: 'ko', base: '', at: Date.now() - 1800001 })));
      await g.reload(); await g.waitForSelector('#intro .mic:visible'); await g.waitForTimeout(500); assert(!(await g.isVisible('#micSheet'))); assert.equal(await g.evaluate(() => localStorage.getItem('vstudio.micHeld')), null);
    });
    await g.close();
    const kk = await browser.newPage({ ...ARGS, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36 KAKAOTALK 11.0' }); mock(kk, { login: false, intro: true }); await kk.addInitScript(recorder, 0.3);
    await step('voice: inside an app browser a guest is guided to Chrome or Safari before recording', async () => {
      await kk.goto(URL0 + '?lang=ko'); await kk.click('#intro .mic:visible'); await kk.waitForSelector('#micSheet[data-st="app"]'); assert.match(await kk.textContent('#micSheet'), /크롬이나 사파리/); assert(!(await kk.isVisible('#loginModal'))); await shot(kk, 'voice-app');
    });
    await step('voice: the copied address keeps the language and screen but no other parameters', async () => {
      for (const [from, btn, want] of [['?lang=ko&x=secret', '#intro .mic:visible', '?lang=ko'], ['?lang=ko&x=secret2#/video?token=secret', '#view .mic:visible', '?lang=ko#/video']]) {
        await kk.goto(URL0 + from); await kk.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x) => { window.__copied = x; return Promise.resolve(); } } }));
        await kk.click(btn); await kk.click('#micSheet .ms-ok'); assert.equal(await kk.evaluate(() => window.__copied), URL0.replace(/[?#].*$/, '') + want);
      }
    });
    await kk.close();
    for (const [ua, want] of [['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', '빵집 광고 세로로 만들어 줘'], [undefined, '빵집 빵집 광고 빵집 광고 세로로 만들어 줘']]) {
      const d = await browser.newPage({ ...ARGS, ...(ua ? { userAgent: ua } : {}) }); mock(d);
      await d.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1');
        class F { start() { setTimeout(() => this.onresult({ results: ['빵집', '빵집 광고', '빵집 광고', ' 세로로 만들어 줘'].map((x) => Object.assign([{ transcript: x }], { isFinal: true })) }), 30); } stop() { setTimeout(() => this.onend(), 5); } abort() { this.stop(); } }
        window.SpeechRecognition = F; window.webkitSpeechRecognition = F; });
      await step('voice: repeated Android phrases are merged, desktop is untouched (' + (ua ? 'android' : 'desktop') + ')', async () => {
        await d.goto(URL0 + '?lang=ko#/'); await d.click('.quick .mic'); await d.waitForFunction(() => /만들어 줘/.test(document.querySelector('#micSheet .mstx').textContent));
        await d.click('.ms-ok'); await d.waitForSelector('.msedit:visible'); assert.equal(await d.inputValue('.msedit'), want);
      });
      await d.close();
    }
    const n = await browser.newPage(ARGS); mock(n); await n.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1');
      class F { start() { setTimeout(() => { this.onerror({ error: 'not-allowed' }); this.onend(); }, 20); } stop() {} abort() {} } window.SpeechRecognition = F; window.webkitSpeechRecognition = F; });
    await step('voice: a blocked microphone says it is blocked, not "did not hear you"', async () => {
      await n.goto(URL0 + '?lang=ko#/'); await n.click('.quick .mic'); await n.waitForSelector('#toast:visible'); assert.match(await n.textContent('#toastText'), /권한이 꺼져/);
    });
    await n.close();
  }
  await step('first screen: the language can be changed without losing the text being written', async () => {
    const lp = await browser.newPage({ viewport: { width: 320, height: 640 } }); mock(lp, { login: false, intro: true });
    await lp.goto(URL0); await lp.fill('#intro .in-box textarea', '바다 위 고래');
    for (const [l, x] of [['en', 'Send'], ['ja', '送信'], ['zh', '发送'], ['es', 'Enviar']]) {
      await lp.selectOption('.in-lang', l); assert.equal(await lp.inputValue('#intro .in-box textarea'), '바다 위 고래'); assert.equal((await lp.textContent('#intro .in-box .go')).trim(), x);
      assert.equal(await lp.evaluate(() => document.documentElement.lang.slice(0, 2)), l); assert(await lp.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#intro').scrollWidth <= innerWidth), l);
    }
    await lp.close();
  });
  await step('first screen: the logo brings the user back from any screen and keeps the text', async () => {
    const hp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(hp, { intro: true });
    await hp.goto(URL0 + '?lang=ko#/credits'); await hp.waitForSelector('.rh-wordmark-top:visible'); assert.equal(await hp.locator('#intro').count(), 0);
    await hp.click('.rh-wordmark-top'); await hp.waitForSelector('#intro .in-box textarea:visible'); assert.match(await hp.evaluate(() => location.hash), /^#?\/?$/);
    await hp.waitForTimeout(200); assert(await hp.isVisible('#intro')); await hp.fill('#intro .in-box textarea', '노란 우산'); await hp.click('button.in-all'); await hp.waitForSelector('.quick textarea:visible');
    assert.equal(await hp.inputValue('.quick textarea'), '노란 우산'); await hp.click('.rh-wordmark-top'); assert.equal(await hp.inputValue('#intro .in-box textarea'), '노란 우산');
    await hp.reload(); await hp.waitForSelector('#intro .in-box textarea:visible');
    await hp.close();
  });
  await step('device sweep: phone mic clears the prompt, gone-share button, remix pill and refund link fit', async () => {
    const dp = await browser.newPage({ viewport: { width: 344, height: 882 } }); mock(dp, { login: false });
    await dp.goto(URL0 + '?lang=ko#/video'); await dp.waitForSelector('.micwrap .mic:visible');
    const gap = await dp.evaluate(() => { const mic = [...document.querySelectorAll('.micwrap .mic')].find((x) => x.offsetWidth); const ta = mic.parentElement.querySelector('textarea'); const cs = getComputedStyle(ta);
      const c = document.createElement('div'); c.style.cssText = 'position:absolute;visibility:hidden;white-space:pre-wrap;word-break:' + cs.wordBreak + ';font:' + cs.font + ';line-height:' + cs.lineHeight + ';width:' + (ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) + 'px';
      c.textContent = ta.placeholder; document.body.appendChild(c); const bottom = ta.getBoundingClientRect().top + parseFloat(cs.paddingTop) + c.offsetHeight; c.remove(); return mic.getBoundingClientRect().top - bottom; });
    assert(gap >= 8, 'mic covers the placeholder: ' + gap);
    await dp.goto(URL0 + '?lang=ko#/s/zzzzzzzzzz'); await dp.waitForSelector('.empty a.btn');
    const gone = await dp.evaluate(() => { const a = document.querySelector('.empty a.btn'); const r = document.createRange(); r.selectNodeContents(a.parentElement.firstChild); return a.getBoundingClientRect().top - r.getBoundingClientRect().bottom; });
    assert(gone >= 8, 'gone-share button overlaps the text: ' + gone);
    await dp.goto(URL0 + '?lang=ko#/credits'); await dp.waitForSelector('.trust a');
    const tap = await dp.locator('.trust a').boundingBox(); assert(tap.height >= 40 && tap.width >= 44, 'refund link tap area ' + JSON.stringify(tap));
    await dp.close();
    for (const w of [344, 1366]) {
      const op = await browser.newPage({ viewport: { width: w, height: 882 } }); mock(op, { credits: 50 });
      await op.goto(URL0 + '?lang=ko#/originals'); await op.waitForSelector('.or-il .remix');
      await op.locator('.or-il').first().scrollIntoViewIfNeeded();
      await op.waitForFunction(() => document.querySelector('.or-il').getBoundingClientRect().width > 0);
      const pill = await op.locator('.or-il .remix').evaluateAll((a) => a.map((e) => e.scrollWidth - e.clientWidth)); assert(pill.every((d) => d <= 1), w + ' remix pill text overflows: ' + pill);
      await op.close();
    }
  });
  await step('merge: narration longer than the video stops before compose; shorter keeps its full length; music may be trimmed', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'studio', 'index.html'), 'utf8');
    const body = src.slice(src.indexOf('function composeTracks(p,note){'), src.indexOf('function solStrip(){'));
    const run = async (narrSec, musicSec) => {
      const jobs = [{ id: 'a', status: 'COMPLETED', output: { url: 'v1' }, input: { duration: 10 } }, { id: 'b', status: 'COMPLETED', output: { url: 'v2' }, input: { duration: 10 } },
        { id: 'n', status: 'COMPLETED', output: { url: 'narr' } }, { id: 'm', status: 'COMPLETED', output: { url: 'music' } }];
      const jobById = (id) => jobs.find((j) => j.id === id) || null; const jobUrl = (id) => { const j = jobById(id); return j ? j.output.url : null; };
      const audioSeconds = (u) => Promise.resolve(u === 'narr' ? narrSec : musicSec);
      const f = new Function('jobById', 'jobUrl', 'audioSeconds', 't', body + '; return composeTracks;')(jobById, jobUrl, audioSeconds, (k) => k);
      return f({ kind: 'shorts', scenes: [{}, {}], jobs: { s0: 'a', s1: 'b', narr: 'n', music: musicSec == null ? null : 'm' } }, { textContent: '' }).then((tr) => ({ tr }), (e) => ({ e }));
    };
    for (const s of [22, 20.001, 0, NaN]) { const r = await run(s, null); assert(r.e && /^narr_(long|unknown)$/.test(r.e.code), 'should stop at ' + s); }
    const long = await run(22, null); assert.equal(long.e.code, 'narr_long'); assert.equal(long.e.a, 22); assert.equal(long.e.b, 20);
    for (const s of [19.7, 20]) { const r = await run(s, null); assert(r.tr, 'should keep ' + s); assert.equal(r.tr[1].keyframes[0].duration, Math.round(s * 1000)); }
    const m = await run(19.7, 45); assert.equal(m.tr[2].keyframes[0].duration, 20000, 'music trimmed to the video');
  });
  // 첫 화면 채팅
  {
    const shot = async (pg, n) => { if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); };
    const fits = (pg) => pg.evaluate(() => { const e = document.querySelector('#intro'); return e.scrollWidth <= innerWidth && document.documentElement.scrollWidth <= innerWidth; });
    for (const [vw, vh] of [[1280, 860], [390, 844], [360, 740]]) {
      const ip = await browser.newPage({ viewport: { width: vw, height: vh } }); const is = mock(ip, { intro: true, login: false, providers: ['google'] });
      await ip.goto(URL0); await ip.waitForSelector('#intro .in-box');
      await step('intro ' + vw + ': one chat box, no menu or signup popup, business info kept', async () => {
        assert(!(await ip.isVisible('#side'))); assert(!(await ip.isVisible('.hero'))); assert(await fits(ip));
        assert(/592-55-00270/.test(await ip.textContent('.in-foot')));
        await ip.waitForTimeout(2900); assert(!(await ip.isVisible('#loginModal')), 'no automatic signup popup');
        await shot(ip, 'intro_' + vw);
      });
      await step('intro ' + vw + ': chat shows features, asks, and never generates before the button', async () => {
        await ip.fill('.in-box textarea', '비 오는 저녁 창가에 놓인 커피 한 잔'); await ip.click('.in-box .go');
        assert.equal(await ip.locator('.in-feats button').count(), 11);
        await ip.click('.in-opts [data-v="video"]'); await ip.click('.in-opts [data-v="9:16"]'); await ip.click('.in-opts [data-v="real"]');
        const c = await ip.textContent('.in-card'); assert(/세로/.test(c) && /실사/.test(c) && /75크레딧/.test(c) && /로그인하면 잔액/.test(c) && !/20크레딧/.test(c), c);
        assert(await fits(ip)); assert(!is.lastGenerate); await ip.waitForTimeout(300); await shot(ip, 'chat_' + vw);
        await ip.click('.in-make'); assert(await ip.isVisible('#loginModal')); assert(!is.lastGenerate);
      });
      await ip.close();
    }
    await step('intro: after login the same card comes back and one click makes one job', async () => {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { intro: true, login: false, genConfirm: true });
      await ip.goto(URL0); await ip.fill('.in-box textarea', '세로 실사 영상, 창가의 커피'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-card');
      await ip.click('.in-img'); await ip.waitForFunction(() => /이미지/.test(document.querySelector('.in-card dl').textContent)); await ip.click('.in-make');
      await ip.goto(URL0 + '?via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await ip.waitForSelector('#intro .in-card'); assert(!is.lastGenerate, 'login alone must not generate');
      await ip.dblclick('.in-make'); await ip.waitForSelector('.in-out .job');
      assert.equal(is.jobs.length, 1); assert.equal(is.lastGenerate.intent, 'image'); assert(/창가의 커피/.test(is.lastGenerate.params.prompt)); assert(!(await ip.isVisible('#genModal')), 'no second confirmation');
      await ip.waitForSelector('.in-out .job img', { timeout: 15000 }); assert(/결과가 나왔어요/.test(await ip.textContent('.in-log'))); await ip.waitForTimeout(300); await shot(ip, 'result_390');
      assert.equal(await ip.evaluate(() => localStorage.getItem('vstudio.pending')), null); await ip.close();
    });
    await step('intro: short credits block the button, offer an image or top-up, never switch by themselves', async () => {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { intro: true, credits: 12 });
      await ip.goto(URL0); await ip.waitForFunction(() => /12/.test(document.querySelector('.in-gift').textContent));
      await ip.fill('.in-box textarea', '가로 실사 영상, 바다'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-card');
      assert(await ip.isDisabled('.in-make')); assert(/63크레딧이 부족/.test(await ip.textContent('.in-card'))); assert(await ip.isVisible('.in-img'));
      await ip.fill('.in-bar textarea', '세로로 바꿔줘'); await ip.click('.in-bar .go'); await ip.waitForFunction(() => /세로/.test(document.querySelector('.in-card dl').textContent));
      assert(!/바꿔줘/.test(await ip.textContent('.in-card')), 'a change request is not mixed into the scene');
      await ip.click('[data-set="style"]'); await ip.click('[data-v="illu"]'); await ip.waitForFunction(() => /일러스트/.test((document.querySelector('.in-card dl') || {}).textContent || ''));
      await ip.fill('.in-bar textarea', '갈매기 두 마리 추가'); await ip.click('.in-bar .go'); await ip.waitForFunction(() => /갈매기/.test((document.querySelector('.in-card dl') || {}).textContent || ''));
      await ip.goBack(); await ip.waitForSelector('.in-box'); assert(/바다\n갈매기/.test(await ip.inputValue('.in-box textarea')), 'back keeps the text'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-card');
      await ip.fill('.in-bar textarea', '요금이 얼마예요?'); await ip.click('.in-bar .go'); await ip.waitForSelector('.in-hit');
      assert(!/얼마/.test(await ip.textContent('.in-card')), 'price question stays out of the scene');
      await ip.click('.in-hit'); await ip.waitForFunction(() => location.hash === '#/credits' && !document.querySelector('#intro')); assert(await ip.isVisible('#view')); assert(!is.lastGenerate); await ip.close();
    });
    await step('intro: full menu and every feature open the existing screens with the text', async () => {
      const ip = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(ip, { intro: true });
      await ip.goto(URL0); await ip.waitForFunction(() => /50/.test(document.querySelector('.in-gift').textContent));
      await ip.fill('.in-box textarea', '파란 우산'); await ip.click('button.in-all'); await ip.waitForSelector('.quick textarea'); assert.equal(await ip.inputValue('.quick textarea[maxlength="20000"]'), '파란 우산'); assert(await ip.isVisible('#side'));
      await ip.reload(); await ip.waitForSelector('.hero'); assert.equal(await ip.locator('#intro').count(), 0, 'shown once per visit');
      for (const f of ['video', 'image', 'make', 'audio', 'tools', 'characters', 'originals', 'jobs', 'credits', 'gift', 'help']) {
        await ip.evaluate(() => sessionStorage.removeItem('vstudio.entered')); await ip.goto(URL0 + '?x=' + f); await ip.waitForSelector('.in-box');
        await ip.waitForFunction(() => /50/.test(document.querySelector('.in-gift').textContent)); await ip.fill('.in-box textarea', '파란 우산'); await ip.click('.in-box .go'); await ip.click('[data-f="' + f + '"]');
        await ip.waitForFunction((x) => location.hash === '#/' + x && !document.querySelector('#intro') && document.querySelector('#view').children.length > 0, f);
        if (f === 'video' || f === 'image') assert.equal(await ip.inputValue('#f_prompt'), '파란 우산');
      }
      await ip.close();
    });
    await step('intro: photo goes to image-to-video; a server error keeps the card and the text', async () => {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { intro: true, credits: 500 });
      await ip.goto(URL0); await ip.waitForFunction(() => /500/.test(document.querySelector('.in-gift').textContent));
      const png = await ip.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(0, 0, 40, 40); return c.toDataURL().split(',')[1]; });
      await ip.setInputFiles('.in-box input[type=file]', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await ip.waitForSelector('.in-pic img');
      await ip.fill('.in-box textarea', '세로 실사로 천천히 다가가는 장면'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-card');
      const keep = is.credits; is.credits = 0; await ip.click('.in-make'); await ip.waitForFunction(() => /부족/.test((document.querySelector('.in-card') || {}).textContent || ''));
      assert(/천천히 다가가는/.test(await ip.textContent('.in-card'))); assert(!is.lastGenerate); is.credits = keep;
      await ip.reload(); await ip.waitForFunction(() => /500/.test(document.querySelector('.in-gift').textContent));
      await ip.setInputFiles('.in-box input[type=file]', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await ip.waitForSelector('.in-pic img');
      await ip.fill('.in-box textarea', '세로 실사로 천천히 다가가는 장면'); await ip.click('.in-box .go'); await ip.click('.in-make'); await ip.waitForSelector('.in-out .job');
      assert.equal(is.lastGenerate.intent, 'video'); assert(/^data:image\/jpeg/.test(is.lastGenerate.params.image)); await ip.close();
    });
    await step('intro: deep links and payment returns skip it; five languages fit 360px', async () => {
      const ip = await browser.newPage({ viewport: { width: 360, height: 740 } }); mock(ip, { intro: true, login: false, lang: null });
      await ip.goto(URL0 + '#/credits'); await ip.waitForSelector('#view > *'); assert.equal(await ip.locator('#intro').count(), 0);
      await ip.goto(URL0 + '?toss=fail&code=PAY_PROCESS_CANCELED'); await ip.waitForSelector('#view > *'); assert.equal(await ip.locator('#intro').count(), 0);
      for (const l of ['ko', 'en', 'ja', 'zh', 'es']) { await ip.goto(URL0 + '?lang=' + l); await ip.waitForSelector('.in-box'); assert(await fits(ip), l); await ip.click('[data-ex="0"]'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-opts button'); assert(await fits(ip), l + ' chat'); }
      await ip.close();
    });
  }
  const fitsW = (pg) => pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  // 홈 간편 생성 초안: 로그인 전후 같은 문구·모드. 사진은 브라우저 저장소에 남기지 않고, 같은 창(인증번호)에서만 내용이 같은 B를 다시 붙인다.
  await step('home draft: code login keeps text/mode/photo B in the same window; link login brings text back and asks for the photo; other account and deleted photo stay closed', async () => {
    const pngOf = async (pg, color) => pg.evaluate((c) => { const k = document.createElement('canvas'); k.width = k.height = 24; const g = k.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 24, 24); return k.toDataURL('image/png'); }, color);
    const TEXT = '나무 탁자 위 세럼 병, 아침 햇살, 천천히 다가가는 세로 광고 DRAFT-' ;
    const noMediaStored = (pg) => pg.evaluate(() => { const bad = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), v = localStorage.getItem(k) || ''; if (/data:image|data:video|blob:/.test(v)) bad.push(k); } for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i), v = sessionStorage.getItem(k) || ''; if (/data:image|data:video|blob:/.test(v)) bad.push('s:' + k); } return bad; });
    async function prep(w, email, opts = {}) {
      const pg = await browser.newPage({ viewport: { width: w, height: 860 } }); const st = mock(pg, { login: false });
      const calls = { gen: 0, pay: 0 }; pg.on('request', (r) => { const u = r.url(); if (r.method() !== 'POST') return; if (/functions\/v1\/studio$/.test(u) && /"generate"/.test(r.postData() || '')) calls.gen++; if (/functions\/v1\/studio-pay/.test(u)) calls.pay++; });
      await pg.goto(URL0 + '?lang=ko#/'); await pg.waitForSelector('.quick textarea');
      await pg.click('.quick [data-k="video"]'); await pg.click('.quick [data-qmode="i2v"]'); await pg.waitForSelector('.quick .q-image input[type=file]', { state: 'attached' });
      const A = await pngOf(pg, '#c33'), B = await pngOf(pg, '#36c');
      const file = (d) => ({ name: 'product.png', mimeType: 'image/png', buffer: Buffer.from(d.split(',')[1], 'base64') });
      await pg.setInputFiles('.quick .q-image input[type=file]', file(A)); await pg.waitForSelector('.quick .q-image .drop img');
      await pg.setInputFiles('.quick .q-image input[type=file]', file(B)); await pg.waitForFunction((b) => (document.querySelector('.quick .q-image .drop img') || {}).src === b, B);
      if (opts.removePhoto) { await pg.click('.quick .q-image .drop .x'); await pg.waitForFunction(() => !document.querySelector('.quick .q-image .drop img')); }
      await pg.fill('.quick textarea', TEXT + w);
      await pg.click('#loginBtn'); await pg.waitForSelector('#loginModal', { state: 'visible' });
      await pg.fill('#loginEmail', email); await pg.click('#loginForm button[type=submit]');
      await pg.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
      return { pg, st, calls, A, B };
    }
    for (const w of [320, 390, 1280]) {
      // ① 같은 창 인증번호: 문구·영상 모드·사진 B 그대로, A 아님, 자동 생성·결제 0
      { const { pg, st, calls, A, B } = await prep(w, 'a@b.c');
        assert(await pg.isVisible('#codeBox'), 'code box after sending'); assert.match(await pg.textContent('#codeBox'), /인증번호/);
        assert(!/크레딧/.test(await pg.textContent('#loginModal')), 'no credit promise in the login window');
        assert.deepEqual(await noMediaStored(pg), [], 'photo is not in browser storage before login');
        await pg.fill('#loginCode', '000000'); await pg.click('#codeGo'); await pg.waitForFunction(() => /맞지 않거나/.test(document.querySelector('#loginNote').textContent));
        assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.session')), null, 'wrong code: no session');
        await pg.fill('#loginCode', '123456'); await pg.press('#loginCode', 'Enter');
        await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await pg.waitForSelector('.quick textarea');
        assert.equal(st.verify.email, 'a@b.c'); assert.equal(st.verify.type, 'email');
        assert(await pg.isHidden('#loginModal'));
        assert.equal(await pg.inputValue('.quick textarea'), TEXT + w, 'same text');
        assert.equal(await pg.getAttribute('.quick [data-qmode="i2v"]', 'aria-pressed'), 'true', 'same input mode');
        const src = await pg.getAttribute('.quick .q-image .drop img', 'src'); assert.equal(src, B, 'photo B, not A'); assert.notEqual(src, A);
        assert.deepEqual(await noMediaStored(pg), [], 'photo still not in browser storage after login');
        assert(await fitsW(pg), 'fits ' + w);
        await pg.waitForTimeout(500); assert.equal(calls.gen, 0, 'no generation'); assert.equal(calls.pay, 0, 'no payment call');
        await pg.close(); }
      // ② 메일 링크(새로 열린 창): 문구·모드만 복원, 사진은 다시 선택 안내, A로 진행 없음
      { const { pg, calls } = await prep(w, 'a@b.c');
        assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.pending')), null, 'no pending request with a photo');
        await pg.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
        await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await pg.waitForFunction(() => /DRAFT-/.test((document.querySelector('.quick textarea') || {}).value || ''));
        assert.equal(await pg.inputValue('.quick textarea'), TEXT + w);
        assert.equal(await pg.getAttribute('.quick [data-qmode="i2v"]', 'aria-pressed'), 'true');
        assert.equal(await pg.locator('.quick .q-image .drop img').count(), 0, 'no photo restored from a new window');
        assert.equal((await pg.textContent('.quick .note')).trim(), '문구는 돌아왔어요. 상품 사진만 다시 선택해 주세요.');
        assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.homeDraft')), null, 'draft used once');
        assert.deepEqual(await noMediaStored(pg), []);
        assert(await fitsW(pg), 'link fits ' + w);
        await pg.waitForTimeout(500); assert.equal(calls.gen, 0); assert.equal(calls.pay, 0);
        await pg.close(); }
    }
    // ③ 다른 계정: 요청한 이메일과 다른 계정으로 들어오면 문구·사진 모두 열리지 않음
    { const { pg } = await prep(390, 'x@y.z');
      await pg.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await pg.waitForSelector('.quick textarea'); await pg.waitForTimeout(300);
      assert.equal(await pg.inputValue('.quick textarea'), '', 'other account sees no text');
      assert.equal(await pg.locator('.quick .q-image .drop img').count(), 0); assert.doesNotMatch(await pg.textContent('.quick .note'), /문구는 돌아왔어요/);
      assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.homeDraft')), null);
      await pg.close(); }
    // ④ 로그인 전에 지운 사진은 되살리지 않음 (같은 창·새 창 모두)
    { const { pg } = await prep(390, 'a@b.c', { removePhoto: true });
      await pg.fill('#loginCode', '123456'); await pg.click('#codeGo'); await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await pg.waitForSelector('.quick textarea');
      assert.equal(await pg.locator('.quick .q-image .drop img').count(), 0); assert.equal(await pg.inputValue('.quick textarea'), TEXT + 390); await pg.close(); }
    { const { pg } = await prep(390, 'a@b.c', { removePhoto: true });
      await pg.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session')); await pg.waitForFunction(() => /DRAFT-/.test((document.querySelector('.quick textarea') || {}).value || ''));
      assert.doesNotMatch(await pg.textContent('.quick .note'), /사진만 다시/, 'deleted photo: no re-select prompt'); await pg.close(); }
    // ⑤ 로그아웃하면 화면에 남은 초안과 사진을 버린다
    { const { pg } = await prep(390, 'a@b.c');
      await pg.fill('#loginCode', '123456'); await pg.click('#codeGo'); await pg.waitForFunction(() => !!localStorage.getItem('vstudio.session'));
      await pg.evaluate(() => document.querySelector('#logoutBtn').click()); await pg.waitForFunction(() => !localStorage.getItem('vstudio.session')); await pg.waitForSelector('.quick textarea');
      assert.equal(await pg.inputValue('.quick textarea'), ''); assert.equal(await pg.locator('.quick .q-image .drop img').count(), 0); await pg.close(); }
  });
  await step('video form: link login restores the text but not the photo, and asks for the photo again', async () => {
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false });
    await pg.goto(URL0 + '?lang=ko#/video'); await pg.waitForSelector('#f_prompt');
    const tab = pg.locator('.vtabs button').nth(1); await tab.click(); await pg.waitForSelector('.fields input[type=file]', { state: 'attached' });
    const png = await pg.evaluate(() => { const k = document.createElement('canvas'); k.width = k.height = 24; k.getContext('2d').fillRect(0, 0, 24, 24); return k.toDataURL('image/png').split(',')[1]; });
    await pg.setInputFiles('.fields input[type=file] >> nth=0', { name: 'product.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await pg.waitForSelector('.fields .drop img');
    await pg.fill('#f_prompt', 'VIDEO-DRAFT 세럼 병');
    await pg.click('#loginBtn'); await pg.fill('#loginEmail', 'a@b.c'); await pg.click('#loginForm button[type=submit]');
    await pg.waitForFunction(() => /로그인 메일을 보냈어요/.test(document.querySelector('#loginNote').textContent));
    assert(!/data:image/.test(await pg.evaluate(() => JSON.stringify(localStorage))), 'no photo in storage');
    await pg.goto(URL0 + '?lang=ko&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
    await pg.waitForFunction(() => location.hash === '#/video' && /VIDEO-DRAFT/.test((document.querySelector('#f_prompt') || {}).value || ''));
    assert.equal(await pg.locator('.fields .drop img').count(), 0);
    assert.match(await pg.textContent('.studio .note'), /사진만 다시 선택/);
    await pg.close();
  });
  await step('first ad coach (team flag): photo + goal → 3 drafts (3/8/4s); only the first 3s and voice change; photo never stored; lost photo keeps the text; 0 generate/pay calls', async () => {
    const pg0 = await browser.newPage(); mock(pg0, { login: false }); await pg0.goto(URL0 + '?lang=ko#/coach'); await pg0.waitForSelector('#view > *');
    assert.equal(await pg0.locator('.coach').count(), 0, 'hidden without the team flag'); await pg0.close();
    for (const w of [320, 390, 1280]) {
      const pg = await browser.newPage({ viewport: { width: w, height: 860 } }); mock(pg, { login: false });
      const calls = { gen: 0, pay: 0, other: [] }; pg.on('request', (r) => { const u = r.url(); if (r.method() !== 'POST') return; if (/functions\/v1\/studio$/.test(u)) calls.gen++; if (/studio-pay/.test(u)) calls.pay++; if (/rpc\//.test(u)) calls.other.push(u); });
      await pg.goto(URL0 + '?lang=ko&coach=1#/coach'); await pg.waitForSelector('.coach');
      assert.equal((await pg.textContent('.co-hero h2')).trim(), '상품 사진 한 장으로, 우리 가게 첫 광고.'); assert.equal(await pg.textContent('.co-promise'), '내 상품답게. 첫 영상부터.');
      assert.equal(await pg.locator('.co-hero video').count(), 1, 'one real example'); assert(await pg.isHidden('.co-in'), 'form waits for the start button');
      assert.equal(await pg.locator('.coach button:visible').count(), 1, 'one button on the first view');
      const bg = await pg.$eval('.coach', (e) => getComputedStyle(e).backgroundColor); assert.equal(bg, 'rgb(244, 246, 238)', 'cream background');
      await pg.click('.co-start'); await pg.waitForSelector('.co-in:not([hidden])'); assert(await pg.isHidden('.co-start'));
      assert.equal(await pg.$eval('.co-make', (e) => getComputedStyle(e).backgroundColor), 'rgb(24, 75, 64)', 'green action');
      assert.equal(await pg.getAttribute('.co-steps [aria-current="step"]', 'data-s'), '0', 'step 1 of 4');
      assert.equal(await pg.getAttribute('.coach', 'data-next'), 'line'); assert(await pg.isDisabled('.co-make'));
      assert.equal(await pg.getAttribute('[data-t="vivid"]', 'aria-pressed'), 'true', 'default style'); assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.coachTaste')), null, 'style not kept until asked');
      await pg.click('[data-t="warm"]'); assert.equal(await pg.evaluate(() => localStorage.getItem('vstudio.coachTaste')), null);
      await pg.fill('.co-line input', '매일 구운 우리밀 식빵'); await pg.click('[data-g="book"]');
      assert.equal(await pg.getAttribute('.coach', 'data-next'), 'drafts');
      await pg.click('.co-make'); await pg.waitForSelector('.co-card >> nth=2');
      const cards = await pg.$$eval('.co-card', (a) => a.map((c) => [...c.querySelectorAll('.co-t')].map((x) => x.textContent)));
      assert.equal(cards.length, 3); cards.forEach((c) => assert.deepEqual(c, ['0–3초 · 첫 장면', '3–11초 · 상품', '11–15초 · 구매·예약']));
      assert.match(await pg.textContent('.co-card >> nth=0'), /따뜻한 조명, 매장 분위기/, 'chosen style used in the drafts');
      assert.match(await pg.textContent('.co-card >> nth=0'), /지금 예약하세요/); assert.match(await pg.textContent('.co-card >> nth=0'), /우리밀 식빵/);
      assert.equal(await pg.getAttribute('.coach', 'data-next'), 'pick');
      await pg.click('.co-card >> nth=1 >> .co-pick'); await pg.waitForSelector('.co-edit:not([hidden])');
      assert.equal(await pg.getAttribute('.coach', 'data-next'), 'photo');
      assert.equal(await pg.getAttribute('.co-steps [aria-current="step"]', 'data-s'), '2', 'step 3 after picking');
      const png = await pg.evaluate(() => { const k = document.createElement('canvas'); k.width = k.height = 24; k.getContext('2d').fillRect(0, 0, 24, 24); return k.toDataURL('image/png').split(',')[1]; });
      await pg.setInputFiles('.co-photo input[type=file]', { name: 'product.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await pg.waitForSelector('.co-pic img');
      assert.equal(await pg.getAttribute('.coach', 'data-next'), 'ok');
      const rows = () => pg.$$eval('.co-edit .co-shots li', (a) => a.map((x) => x.querySelector('b').textContent + '|' + x.querySelector('small').textContent));
      const r0 = await rows(); await pg.click('.co-hook'); const r1 = await rows();
      assert.notEqual(r1[0], r0[0], 'first 3s changed'); assert.equal(r1[1], r0[1], 'product shot fixed'); assert.equal(r1[2], r0[2], 'CTA fixed');
      assert.match(await pg.textContent('.co-hn'), /첫 장면 수정 1회/);
      await pg.click('[data-v="bright"]'); assert.equal(await pg.getAttribute('[data-v="bright"]', 'aria-pressed'), 'true');
      assert.deepEqual(await rows(), r1, 'voice change keeps every shot');
      assert(await pg.isVisible('.co-edit .co-shots img'), 'photo shown in the product shot');
      assert(await pg.isDisabled('.co-quote'), 'no quote/generate yet');
      const dl = pg.waitForEvent('download'); await pg.click('.co-save'); const f = await dl; const plan = JSON.parse(fs.readFileSync(await f.path(), 'utf8'));
      assert.deepEqual(plan.shots.map((s) => [s.start, s.end]), [[0, 3], [3, 11], [11, 15]]); assert.equal(plan.voice, 'bright'); assert.equal(plan.goal, 'book'); assert.equal(plan.taste, 'warm');
      assert.match(await pg.textContent('.co-fixed'), /상품 사진 · 로고·라벨 색 · 구매·예약 문구/); assert(!/data:|blob:/.test(JSON.stringify(plan)), 'plan has no photo');
      const stored = await pg.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)); assert(!/data:image|blob:/.test(stored), 'photo not in browser storage');
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits ' + w);
      // 새로고침: 문구·목표·초안·첫 3초 수정·목소리는 그대로, 사진만 다시 선택 안내
      await pg.reload(); await pg.waitForSelector('.co-edit:not([hidden])');
      assert.equal(await pg.inputValue('.co-line input'), '매일 구운 우리밀 식빵'); assert.deepEqual(await rows(), r1); assert.equal(await pg.getAttribute('[data-v="bright"]', 'aria-pressed'), 'true');
      assert.equal(await pg.locator('.co-pic img').count(), 0); assert.equal(await pg.textContent('.co-next span'), '문구는 돌아왔어요. 상품 사진만 다시 선택해 주세요.');
      // 취향 저장은 체크했을 때만, 다음 광고(새 초안)에서 불러온다
      await pg.check('.co-keep input'); assert.equal(JSON.parse(await pg.evaluate(() => localStorage.getItem('vstudio.coachTaste'))).taste, 'warm');
      await pg.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pg.reload(); await pg.waitForSelector('.co-start'); await pg.click('.co-start');
      assert.equal(await pg.getAttribute('[data-t="warm"]', 'aria-pressed'), 'true', 'saved style reused'); assert(await pg.isVisible('.co-kept'));
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits after reuse ' + w);
      await pg.waitForTimeout(300); assert.equal(calls.gen, 0); assert.equal(calls.pay, 0); assert.deepEqual(calls.other, []);
      await pg.close();
    }
    const pe = await browser.newPage({ viewport: { width: 360, height: 780 } }); mock(pe, { login: false, lang: null });
    for (const l of ['en', 'ja', 'zh', 'es']) { await pe.goto(URL0 + '?lang=' + l + '&coach=1#/coach'); await pe.waitForSelector('.coach'); assert.equal(await pe.locator('.co-l10n').count(), l === 'en' ? 0 : 1, l + ': fallback is labeled'); await pe.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pe.reload(); await pe.waitForSelector('.co-start'); await pe.click('.co-start'); await pe.fill('.co-line input', 'Bread'); await pe.click('.co-make'); await pe.waitForSelector('.co-card >> nth=2'); assert(await pe.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l); }
    await pe.close();
  });
  await step('director review (team flag): 3 openings compared; timecode fix rejects the version; a change makes a new version with before/after; approval needs the checklist and never carries over; nothing stored or sent', async () => {
    for (const w of [1280, 390]) {
      const pg = await browser.newPage({ viewport: { width: w, height: 900 } }); mock(pg, { login: false });
      const calls = []; pg.on('request', (r) => { if (/functions\/v1|rest\/v1\/rpc/.test(r.url())) calls.push(r.url()); });
      await pg.goto(URL0 + '?lang=ko&coach=1#/coach'); await pg.waitForSelector('.co-start'); await pg.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pg.reload(); await pg.waitForSelector('.co-start');
      await pg.click('.co-start'); await pg.fill('.co-line input', '수분 진정 크림 50ml'); await pg.click('.co-make'); await pg.click('.co-card >> nth=1 >> .co-pick'); await pg.waitForSelector('.co-rv'); await pg.waitForTimeout(300); const boot = calls.splice(0);
      assert.equal(await pg.textContent('.co-ver'), '버전 1'); assert.equal(await pg.locator('.co-hc').count(), 3, '3 openings');
      assert.equal(await pg.locator('.co-hc[aria-pressed="true"]').count(), 1); assert(await pg.isDisabled('.co-ok'), 'no approval before checklist');
      const fixed = await pg.$$eval('.co-edit .co-shots li', (x) => x.slice(1).map((e) => e.textContent));
      await pg.click('.co-tl [data-s="1"]'); assert.equal(await pg.textContent('.co-tlv'), '0:01'); await pg.selectOption('.co-ncode', 'claim'); assert(await pg.isDisabled('.co-nadd'), 'empty fix not recorded');
      await pg.fill('.co-nfix input', '제형을 보여 주는 장면으로 교체'); await pg.click('.co-nadd');
      assert.match(await pg.textContent('.co-notes li'), /0:01근거 없는 효능 문구 → 제형을 보여 주는 장면으로 교체/); assert.equal(await pg.getAttribute('.co-tl [data-s="1"]', 'data-m'), 'open', 'timeline marks the fix'); assert.match(await pg.textContent('.co-vs'), /버전 1 반려/);
      for (let k = 0; k < 5; k++) await pg.check('[data-ck="' + k + '"]');
      assert(await pg.isDisabled('.co-ok'), 'open fix blocks approval'); assert.match(await pg.textContent('.co-vs'), /버전 1 반려/);
      await pg.click('.co-hc >> nth=2');
      assert.equal(await pg.textContent('.co-ver'), '버전 2', 'revision is a new version'); assert.equal(await pg.locator('.co-redo').count(), 1);
      assert.equal(await pg.locator('.co-bar').count(), 1, 'only the opening differs'); assert.match(await pg.textContent('.co-bar'), /수정 전 · 버전 1[\s\S]*수정 후 · 버전 2/);
      assert.deepEqual(await pg.$$eval('.co-edit .co-shots li', (x) => x.slice(1).map((e) => e.textContent)), fixed, 'product and buy line unchanged');
      assert.match(await pg.textContent('.co-notes li'), /버전 2에서 반영/); assert.equal(await pg.locator('[data-ck]:checked').count(), 0, 'checklist resets');
      for (let k = 0; k < 4; k++) await pg.check('[data-ck="' + k + '"]'); assert(await pg.isDisabled('.co-ok'));
      await pg.check('[data-ck="4"]'); await pg.click('.co-ok'); assert.equal(await pg.textContent('.co-vs'), '버전 2 기획 승인됨');
      const dl = pg.waitForEvent('download'); await pg.click('.co-save'); const f = await (await dl).path(); const plan = JSON.parse(fs.readFileSync(f, 'utf8'));
      assert.equal(plan.review.version, 2); assert.equal(plan.review.verdict, 'ok'); assert.equal(plan.review.fixes[0].time, '0:01'); assert.equal(plan.review.fixes[0].reason, 'claim'); assert.match(plan.review.scope, /plan only/);
      await pg.click('[data-v="bright"]'); assert.equal(await pg.textContent('.co-ver'), '버전 3', 'approval does not carry over'); assert(await pg.isDisabled('.co-ok'));
      assert(!/제형|claim/.test(await pg.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))), 'review never stored');
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), w + ': fits');
      assert.deepEqual(calls, [], 'review makes no server calls'); assert(boot.every((u) => !/paypal|toss|stripe|generate|quote|review/.test(u)), 'page load: no pay/generate calls ' + boot.join(',')); await pg.close();
    }
  });
  await step('opening effect (team flag): product reveal moves only the background light; before/after side by side; revert costs nothing; preview-only state and build id; 0 server calls', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7IFqkAAAAASUVORK5CYII=', 'base64');
    for (const w of [1280, 390]) {
      const pg = await browser.newPage({ viewport: { width: w, height: 900 } }); mock(pg, { login: false });
      const calls = []; pg.on('request', (r) => { if (/functions\/v1|rest\/v1\/rpc/.test(r.url())) calls.push(r.method() + ' ' + r.url()); });
      await pg.goto(URL0 + '?lang=ko&coach=1#/coach'); await pg.waitForSelector('.co-start'); await pg.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pg.reload(); await pg.waitForSelector('.co-start');
      await pg.click('.co-start'); await pg.fill('.co-line input', '수분 진정 크림 50ml'); await pg.click('.co-make'); await pg.click('.co-card >> nth=1 >> .co-pick'); await pg.waitForSelector('.co-op'); await pg.waitForTimeout(300); calls.splice(0);
      assert.equal(await pg.getAttribute('[data-op="base"]', 'aria-pressed'), 'true', 'current opening by default'); assert.equal(await pg.locator('.co-opundo').count(), 0);
      assert.equal(await pg.getAttribute('.co-opst', 'data-state'), 'preview-only'); assert.match(await pg.textContent('.co-opst'), /아직 쓸 수 없어요/); assert.doesNotMatch(await pg.textContent('.co-op'), /사용 가능/);
      assert.match(await pg.textContent('.co-opbd'), /보호 빌드 coach-op-\d{8}[a-z]/);
      const rows = async () => pg.$$eval('.co-edit .co-shots li', (x) => x.map((e) => e.textContent));
      const before = await rows();
      await pg.click('[data-op="reveal"]'); assert.equal(await pg.getAttribute('[data-op="reveal"]', 'aria-pressed'), 'true');
      assert.equal(await pg.locator('.co-opnp').count(), 1, 'asks for a photo before showing frames'); assert.equal(await pg.locator('.co-fr').count(), 0);
      const after = await rows(); assert.notEqual(after[0], before[0], 'opening scene changes'); assert.match(after[0], /상품 사진 그대로 · 사진 바깥 배경 빛만/);
      assert.deepEqual(after.slice(1), before.slice(1), 'product 8s and buy 4s unchanged'); assert.match(after[0], /오늘 소개할 건 이거예요|가까이서 보면 달라요|손에 쥐는 순간|대표 상품/, 'opening line (voice) unchanged');
      assert.match(await pg.textContent('.co-oplk'), /상품 사진 · 상품명 · 구매·예약 문구 · 안내 목소리 · 뒤 12초/);
      await pg.setInputFiles('.co-photo input[type=file]', { name: 'product.png', mimeType: 'image/png', buffer: png }); await pg.waitForSelector('.co-fr img');
      assert.equal(await pg.locator('.co-fr').count(), 2, 'before and after side by side'); assert.equal(await pg.locator('.co-fr.lit').count(), 1, 'only the after frame has the light');
      const srcs = await pg.$$eval('.co-fr img', (x) => x.map((e) => e.getAttribute('src'))); assert.equal(srcs[0], srcs[1], 'same product photo in both'); assert.match(srcs[0], /^blob:/);
      assert.equal(await pg.$eval('.co-fr img', (e) => getComputedStyle(e).animationName), 'none', 'the photo itself never moves');
      assert.notEqual(await pg.$eval('.co-fr.lit', (e) => getComputedStyle(e, '::before').animationName), 'none', 'background light moves');
      assert.match(await pg.textContent('.co-opv'), /수정 전 · 지금 첫 장면[\s\S]*수정 후 · 제품 등장/);
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), w + ': fits');
      const dl = pg.waitForEvent('download'); await pg.click('.co-save'); const plan = JSON.parse(fs.readFileSync(await (await dl).path(), 'utf8'));
      assert.equal(plan.opening.effect, 'reveal'); assert.equal(plan.opening.appliedToVideo, false); assert.match(plan.opening.build, /^coach-op-/); assert.match(plan.opening.scope, /preview only/); assert.equal(plan.shots[0].end, 3); assert.equal(plan.shots[2].end, 15);
      assert.equal(JSON.parse(await pg.evaluate(() => localStorage.getItem('vstudio.coachDraft'))).op, 'reveal');
      assert(!/data:image|blob:/.test(await pg.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))), 'photo never stored');
      await pg.click('.co-opundo'); assert.equal(await pg.getAttribute('[data-op="base"]', 'aria-pressed'), 'true'); assert.match(await pg.textContent('.co-opmsg'), /원래 오프닝으로 돌아왔어요. 비용은 나가지 않았어요/);
      assert.deepEqual(await rows(), before, 'revert restores the original opening exactly'); assert.equal(await pg.locator('.co-fr').count(), 0);
      assert.equal(await pg.evaluate(() => document.activeElement && document.activeElement.dataset.op), 'base', 'focus stays on the opening choice');
      await pg.waitForTimeout(300); assert.deepEqual(calls, [], 'choose, compare and revert make no server calls'); await pg.close();
    }
    const pr = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: 'reduce' }); mock(pr, { login: false });
    await pr.goto(URL0 + '?lang=en&coach=1#/coach'); await pr.waitForSelector('.co-start'); await pr.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pr.reload(); await pr.waitForSelector('.co-start');
    await pr.click('.co-start'); await pr.fill('.co-line input', 'Calming cream 50ml'); await pr.click('.co-make'); await pr.click('.co-card >> nth=0 >> .co-pick');
    await pr.setInputFiles('.co-photo input[type=file]', { name: 'product.png', mimeType: 'image/png', buffer: png }); await pr.click('[data-op="reveal"]'); await pr.waitForSelector('.co-fr.lit');
    assert.equal(await pr.$eval('.co-fr.lit', (e) => getComputedStyle(e, '::before').animationName), 'none', 'reduced motion: still'); assert.match(await pr.textContent('.co-op'), /Reduced motion is on/);
    assert.match(await pr.textContent('.co-opst'), /not available until the server is connected/); assert(await pr.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'en 390 fits'); await pr.close();
  });
  await step('opening effect contract v1: server responses map to screen states; only a verified completed revision counts as applied; nothing is called while the route is not up', async () => {
    const pg = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(pg, { login: false });
    await pg.goto(URL0 + '?lang=ko&coach=1#/coach'); await pg.waitForSelector('.co-start');
    const res = await pg.evaluate(() => {
      const base = { job_id: 'j1', status: 'completed', build: 'b', revision: 3, scope: 'opening_0_3s', applied_to_video: true, charged_credits: 0, original_asset_id: 'a', revised_asset_id: 'b' };
      const C = { revision: 3, protectedMode: true }, w = (o) => Object.assign({}, base, o), np = { applied_to_video: false, revised_asset_id: undefined };
      const cases = [['done', base], ['queued', w(Object.assign({ status: 'queued' }, np))], ['running', w(Object.assign({ status: 'running' }, np))], ['failed', w(Object.assign({ status: 'failed' }, np))], ['reverted', w(Object.assign({ status: 'reverted' }, np))],
        ['stale', w({ revision: 2 })], ['unverified', w({ revised_asset_id: undefined })], ['unverified', w({ revised_asset_id: 'a' })], ['unverified', w({ applied_to_video: false })],
        ['mismatch', w({ scope: 'full_15s' })], ['charge', w({ charged_credits: 5 })], ['mismatch', w({ status: 'running' })], ['charge', w({ charged_credits: '0' })], ['mismatch', null]];
      return cases.map(([want, r]) => { const v = window.__coachOp.view(r, C); return [want, v.state, v.applied]; });
    });
    for (const [want, got, applied] of res) { assert.equal(got, want); assert.equal(applied, want === 'done', want + ' applied'); }
    await pg.evaluate(() => localStorage.removeItem('vstudio.coachDraft')); await pg.reload(); await pg.waitForSelector('.co-start');
    await pg.click('.co-start'); await pg.fill('.co-line input', '크림'); await pg.click('.co-make'); await pg.click('.co-card >> nth=0 >> .co-pick'); await pg.click('[data-op="reveal"]');
    assert.equal(await pg.getAttribute('.co-opst', 'data-state'), 'preview-only', 'no response yet: preview only');
    await pg.evaluate(() => { window.__coachOp.set({ revision: 3, res: { status: 'running', revision: 3, scope: 'opening_0_3s', applied_to_video: false, charged_credits: 0 } }); }); await pg.click('[data-op="base"]'); await pg.click('[data-op="reveal"]');
    assert.equal(await pg.getAttribute('.co-opst', 'data-state'), 'running'); assert.match(await pg.textContent('.co-opst'), /기존 영상은 그대로 받을 수 있어요\. \(차감 0 크레딧\)$/);
    await pg.evaluate(() => { window.__coachOp.set({ revision: 3, res: { status: 'completed', revision: 3, scope: 'opening_0_3s', applied_to_video: true, charged_credits: 0, original_asset_id: 'a', revised_asset_id: 'a' } }); }); await pg.click('[data-op="base"]'); await pg.click('[data-op="reveal"]');
    assert.equal(await pg.getAttribute('.co-opst', 'data-state'), 'unverified', 'same file is not a revision');
    await pg.evaluate(() => { window.__coachOp.set(null); }); await pg.close();
    const pn = await browser.newPage(); mock(pn, { login: false }); await pn.goto(URL0 + '?lang=ko#/'); await pn.waitForSelector('#view > *'); assert.equal(await pn.evaluate(() => typeof window.__coachOp), 'undefined', 'no hook without the team flag'); await pn.close();
  });
  await step('login copy: no sign-up credit promise; email guidance covers code and link in five languages', async () => {
    const pg = await browser.newPage({ viewport: { width: 360, height: 780 } }); mock(pg, { login: false, lang: null });
    const want = { ko: /인증번호/, en: /code/, ja: /認証番号/, zh: /验证码/, es: /código/ };
    for (const l of ['ko', 'en', 'ja', 'zh', 'es']) {
      await pg.goto(URL0 + '?lang=' + l + '#/'); await pg.waitForSelector('.quick textarea');
      await pg.click('#loginBtn'); await pg.waitForSelector('#loginModal', { state: 'visible' });
      const txt = await pg.evaluate(() => document.querySelector('#loginModal').innerText + ' ' + [...document.querySelectorAll('#loginModal [data-i18n]')].map((e) => e.textContent).join(' '));
      assert.doesNotMatch(txt, /\d+\s*(크레딧|クレジット|credits?|积分|créditos)/i, l + ': no credit amount promised');
      assert.doesNotMatch(txt, /(积分|créditos al instante)/, l);
      assert.match(txt, want[l], l + ': mentions the code');
      assert(await fitsW(pg), l);
    }
    await pg.close();
  });
  await browser.close(); srv.kill();
  const real = errors.filter((e) => !/paypal/i.test(e));
  if (real.length) { console.error('page errors:', real); process.exit(1); }
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
