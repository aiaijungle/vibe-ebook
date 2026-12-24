// studio/index.html 을 띄울 때 쓰는 가짜 Supabase·함수 응답. studio-e2e.cjs와 studio-gui-sweep.cjs가 함께 쓴다.
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const ROOT = path.resolve(__dirname, '..');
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

// errors: 페이지 오류를 모을 배열, CAT: catalog() 결과
function makeMock({ CAT, errors }) {
  return function mock(page, opts = {}) {
    const st = { credits: opts.credits || 50, jobs: [], chars: [], polls: {} };
    // 영상 가져오기 대역(CINEMA-01 제안 계약): 같은 vimpStore를 넘기면 다른 브라우저(새 컨텍스트)도 같은 계정의 저장 결과를 본다
    if (opts.seedJobs) st.jobs = opts.seedJobs.slice();   // 테스트가 정한 작업 목록 (다시 만들기·사라진 모델 재현)
    const VS = opts.vimpStore; if (VS && (VS.owner || 'u1') === (opts.vimpUser || 'u1')) st.jobs = VS.jobs.slice();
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
    if (opts.retFail) {   // 실패 후 크레딧 반환이 아직 장부에 없음 → 두 번째 조회에서 반환 확인
      const at = new Date().toISOString();
      st.jobs = [{ id: 'f6666666-6666-4666-8666-666666666666', kind: 'video', model: 'kling', input: { prompt: '반환 대기 영상' }, status: 'FAILED', error: 'generation_failed', cost: 75, refunded: false, created_at: at },
        { id: 'f7777777-7777-4777-8777-777777777777', kind: 'image', model: 'flux-dev', input: { prompt: '무차감 실패' }, status: 'FAILED', error: 'generation_failed', cost: 0, created_at: at }];
    }
    if (opts.expUrl) {   // 결과 주소가 5분 서명 주소: 목록의 주소는 이미 만료, status로 같은 작업을 다시 받으면 새 주소
      const at = new Date().toISOString();
      st.jobs = [{ id: 'e8888888-8888-4888-8888-888888888888', kind: 'video', model: 'kling', input: { prompt: '만료 주소 영상' }, status: 'COMPLETED', cost: 40, created_at: at,
        output: opts.expUrl === 'priv' ? { type: 'video', visibility: 'private', url: 'http://127.0.0.1:8000/tests/private-2s.mp4?token=t300' }
          : { type: 'video', url: 'http://127.0.0.1:8000/tests/expired-' + (opts.expUrl === 'dead' ? 'x' : 'a') + '.mp4?token=old' }, ...(opts.expUrl === 'priv' ? {} : { shared_at: at, share_id: 'oldshare1' }) }];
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
      if (p === '/functions/v1/studio' && m === 'GET') return J({ ...CAT, ...(opts.extraModels ? { models: CAT.models.concat(opts.extraModels) } : {}), ...(opts.captcha ? { captchaSiteKey: '0x4AAAAtest' } : {}), ...(opts.rday !== undefined ? { rhemasDay: opts.rday } : {}) });
      if (p === '/functions/v1/studio-traffic') { st.traffic = (st.traffic || []).concat([JSON.parse(r.request().postData() || '{}')]);   // 방문 통계 후보(시황): 숫자만 돌려준다
        if (st.trafficFail) return J({ error: 'unavailable' }, 503); return J({ day: '2026-12-20', total: 1234, today: 56, active: 3 }); }
      if (p === '/functions/v1/studio-voice') { st.voice = JSON.parse(r.request().postData() || '{}'); (st.voices = st.voices || []).push(st.voice.audio); if (st.voiceFail) { st.voiceFail--; return J({ error: 'transcribe_failed' }, 502); } return J({ text: '빵집 소금빵 광고' }); }
      if (p === '/functions/v1/studio-pay' && m === 'GET' && opts.payFail && (st.payFailed = (st.payFailed || 0) + 1) <= opts.payFail) return J({ error: 'fail' }, 500);
      if (p === '/functions/v1/studio-pay' && m === 'GET') return J({ packages: [{ id: 'starter', credits: 300, price: { USD: '5.00', KRW: '8900', JPY: '750' } }, { id: 'creator', credits: 1000, price: { USD: '15.00', KRW: '25900', JPY: '2200' }, badge: 'popular' }],
        plans: [{ id: 'monthly-basic', interval: 'month', credits: 600, price: { USD: '9.00', JPY: '1300' } }, { id: 'monthly-pro', interval: 'month', credits: 2000, price: { USD: '25.00', JPY: '3600' }, badge: 'popular' },
          { id: 'yearly-basic', interval: 'year', credits: 6500, price: { USD: '90.00', JPY: '13000' } }, { id: 'yearly-pro', interval: 'year', credits: 21000, price: { USD: '240.00', JPY: '36000' }, badge: 'best' }],
        methods: opts.payOff ? { paypal: false, toss: false, stripe: false } : opts.tossOnly ? { paypal: false, toss: true, stripe: false } : opts.paypalOnly ? { paypal: true, toss: false, stripe: false } : { paypal: false, toss: true, stripe: true }, paypalClientId: opts.paypalOnly ? 'pp-client' : null, tossClientKey: 'test_ck', ...(opts.tossIds ? { tossPackageIds: opts.tossIds } : {}) });
      if (p === '/functions/v1/studio-pay') {
        st.payCalls = (st.payCalls || []).concat([body]);
        if (body.action === 'stripe-checkout') return J({ url: 'http://127.0.0.1:8000/studio/?lang=' + body.lang + '#/credits?stripe=cs_test_returnedsession' });
        if (body.action === 'toss-confirm') { st.tossConfirms = (st.tossConfirms || 0) + 1;
          const f = (opts.tossFail || [])[st.tossConfirms - 1]; if (f) return J({ error: f[1] }, f[0]);
          st.credits += 300; return J({ ok: true, credits: 300, balance: st.credits }); }
        if (body.action === 'toss-create') { st.tossOrder = 'vs' + String(st.payCalls.length).padStart(32, '0'); if (opts.tossCreateDelay) await new Promise((z) => setTimeout(z, opts.tossCreateDelay));
          return J({ orderId: st.tossOrder, amount: 8900, orderName: 'Starter', customerKey: 'ck_u1' }); }
        if (body.action === 'stripe-confirm') { st.credits += 1000; return J({ ok: true, credits: 1000, balance: st.credits }); }
        if (body.action === 'paypal-create') { st.ppOrders = (st.ppOrders || 0) + 1; return J({ orderId: 'PPORDER' + st.ppOrders }); }
        if (body.action === 'paypal-capture') { st.ppCaps = (st.ppCaps || []).concat([body.orderId]);
          const f = (st.ppCapFail || []).shift(); if (f) return J({ error: f[1] }, f[0]);
          if (st.ppDone && st.ppDone[body.orderId]) return J({ ok: true, already: true });
          (st.ppDone = st.ppDone || {})[body.orderId] = 1; st.credits += 300 + (st.ppBonus || 0); return J({ ok: true, credits: 300, balance: st.credits }); }
        if (body.action === 'paypal-sub-plan') return J({ paypalPlanId: 'P-PLAN1', customId: 'u1' });
        if (body.action === 'paypal-sub-confirm') return J({ ok: true, subscription: true, status: st.subStatus || 'ACTIVE', settled: !!st.subSettled, credits: st.subSettled ? 700 : 0, balance: st.credits });
      }
      if (p === '/functions/v1/studio') {
        if (body.action === 'private-media') { st.pm = (st.pm || 0) + 1; st.pmAuth = r.request().headers().authorization;
          if (opts.privDeny) return J({ error: 'not_found' }, 404);
          return r.fulfill({ status: 200, contentType: 'video/mp4', headers: { 'cache-control': 'private, no-store' }, body: require('fs').readFileSync(require('path').join(__dirname, 'private-2s.mp4')) }); }
        if (body.action === 'media') { st.media = (st.media || []).concat([body.ids]); return J({ urls: Object.fromEntries(body.ids.filter((i) => i.startsWith('a1')).map((i) => [i, 'http://127.0.0.1:8000/tests/priv.png?token=t3600'])) }); }
        if (body.action === 'generate' && opts.cap) { st.genCalls = (st.genCalls || 0) + 1; return J({ error: 'provider_capacity_unavailable', ...opts.cap }, 503); }
        if (body.action === 'generate' && opts.genPaused) { st.genCalls = (st.genCalls || 0) + 1; return J({ error: 'private_intake_paused' }, 503); }
        if (body.action === 'generate') {
          const mdl = CAT.models.find((x) => x.id === body.model);
          const cost = mdl.perSecond ? mdl.credits * Number(body.params.duration) : mdl.credits;
          if (cost > st.credits) return J({ error: 'insufficient_credits' }, 402);
          st.credits -= cost;
          const job = { id: crypto.randomUUID(), kind: mdl.kind, model: body.model, input: { ...body.params, image: body.params.image ? '(업로드)' : undefined }, status: 'IN_QUEUE', cost, created_at: new Date().toISOString() };
          st.jobs.unshift(job); st.lastGenerate = body; return J({ job, balance: st.credits });
        }
        if (body.action === 'status' && opts.retFail) { st.retPolls = (st.retPolls || 0) + 1; st.retIds = body.ids;
          return J({ jobs: st.jobs.filter((j) => body.ids.includes(j.id)).map((j) => { if (st.retPolls >= 2 && j.cost > 0 && !j.refunded) { j.refunded = true; st.credits += j.cost; } return j; }) }); }
        if (body.action === 'status' && opts.expUrl) { st.reSign = (st.reSign || []).concat([body.ids]); if (opts.expUrl === 'slow') await new Promise((res) => setTimeout(res, 1500));
          return J({ jobs: st.jobs.filter((j) => body.ids.includes(j.id)).map((j) => ({ ...j, output: { type: 'video', url: opts.expUrl === 'dead' ? j.output.url : 'http://127.0.0.1:8000/tests/private-2s.mp4?token=new' } })) }); }
        if (body.action === 'status' && opts.saving) return J({ jobs: st.jobs.filter((j) => body.ids.includes(j.id)) });
        if (body.action === 'status') return J({ jobs: body.ids.map((id) => { const j = st.jobs.find((x) => x.id === id); st.polls[id] = (st.polls[id] || 0) + 1;
          if (st.polls[id] >= 1) { j.status = 'COMPLETED'; j.output = { ...(opts.privDone ? { visibility: 'private' } : {}), type: j.kind === 'video' ? 'video' : j.kind === 'audio' ? 'audio' : 'image', url: j.kind === 'video' ? 'http://127.0.0.1:8000/tests/none.mp4' : 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#345"/><text x="20" y="110" fill="#fff" font-size="24">result</text></svg>') }; }
          return j; }) });
        if (body.action === 'plan') { st.planBody = body; st.credits -= 1; return J({ plan: { title: 'AI 제목', music: 'calm', scenes: Array.from({ length: body.scenes }, (_, i) => ({ visual: 'shot ' + (i + 1), line: '대사 ' + (i + 1), text: '' })) }, balance: st.credits, cost: 1 }); }
        if (body.action === 'import-start') { const S = VS || (st.vimp = st.vimp || { jobs: [] }); S.starts = (S.starts || 0) + 1; S.lastStart = body;
          if (opts.vimpOff) return J({ error: 'invalid_request' }, 400);
          const id = 'd' + String(S.starts).padStart(7, '0') + '-4444-4444-8444-444444444444';
          S.pending = { id, key: 'imports/u1/' + id + '.mp4', type: body.type, size: body.size, duration: body.duration, name: body.name };
          return J({ job_id: id, upload_url: opts.vimpBadUrl || ('https://hzobwciaqtbfaxxvcots.supabase.co/storage/v1/object/upload/sign/studio-private-media/' + S.pending.key + '?token=t-up') }); }
        if (body.action === 'import-finish') { const S = VS || st.vimp; S.finish = (S.finish || 0) + 1;
          if (!S.pending || S.pending.id !== body.job_id || !S.puts) return J({ error: 'not_found' }, 404);
          const job = { id: S.pending.id, kind: 'video', model: 'import', input: { prompt: S.pending.name, duration: S.pending.duration }, status: 'COMPLETED', cost: 0, created_at: new Date().toISOString(),
            output: { bucket: 'studio-private-media', object_key: S.pending.key, type: 'video' } };
          S.jobs = [job].concat(S.jobs || []); st.jobs = [job].concat(st.jobs); S.pending = null; return J({ job }); }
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
      if (p === '/rest/v1/rpc/studio_share_get') { st.shareGet = (st.shareGet || 0) + 1; return J(body.p_id === 'priv123456' ? { ok: true, kind: 'image', url: null, model: 'flux-dev', prompt: '비공개 공유', views: 1 } : body.p_id === 'abc1234567' ? { ok: true, kind: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4', model: 'kling', prompt: '노을 지는 바다 위 고래', aspect: '9:16', views: 12, ref: 'friend01', mine: !!opts.shareMine } : body.p_id === 'xss1234567' ? { ok: true, kind: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4" onerror="window.__x=1', model: '<img src=x onerror=window.__x=2>', prompt: '<img src=x onerror=window.__x=3><script>window.__x=4</script>', aspect: '9:16', views: 1, ref: '"><svg onload=window.__x=5>' } : body.p_id === 'nopr123456' ? { ok: true, kind: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4', model: 'kling', prompt: null, aspect: '9:16', views: 3 } : { ok: false }); }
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
      if (p.startsWith('/storage/v1/object/upload/sign/studio-private-media/')) { const S = VS || st.vimp;
        if (m !== 'PUT' || u.searchParams.get('token') !== 't-up' || !S || !S.pending || p !== '/storage/v1/object/upload/sign/studio-private-media/' + S.pending.key) return J({ error: 'forbidden' }, 403);
        if (opts.vimpPutFail) return J({ error: 'fail' }, 500);
        S.puts = (S.puts || 0) + 1; S.bytes = (r.request().postDataBuffer() || []).length || null;   // 큰 파일 본문은 Playwright가 넘기지 않는다: 크기는 브라우저 쪽에서 확인
         S.putType = r.request().headers()['content-type']; return J({ Key: S.pending.key }); }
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
        if (fn === 'rhemas_director_propose_v1') {   // SKY-05 초안 모양: 제안만 주고 저장하지 않는다. st.proposeDelay로 늦게 도착시키기, st.beforePropose로 그사이 변경
          st.proposes = (st.proposes || 0) + 1;
          if (!b || b.owner !== me) return E('PT404', 'project_not_found', 404);
          const ins = String(body.p_instruction || '').trim(); if (!ins || ins.length > 500) return E('PT422', 'invalid_instruction', 400);
          if (!body.p_slot) return J({ ask: 'which_slot' });
          if (st.proposeDelay) await new Promise((res) => setTimeout(res, st.proposeDelay));
          if (st.beforePropose) st.beforePropose(b);
          const sh = b.shots.find((x) => x.no === body.p_slot);
          if (st.proposeReply) return J(st.proposeReply(sh, ins));   // 규격 후보의 다른 응답(manual_edit, expected 없음, 긴 keep) 시험용
          return J({ slot: sh.no, expected: sh.rev, visual: 'AI: ' + sh.text + ' (' + ins + ')', reason: '요청: ' + ins, keep: ['다른 컷', '자막'] }); }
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
      if (p === '/auth/v1/otp') { st.otp = body; return J({}); }
      if (p === '/auth/v1/settings') { const on = opts.providers || []; return J({ external: { email: true, google: on.includes('google'), kakao: on.includes('kakao'), apple: on.includes('apple'), facebook: on.includes('facebook'), twitter: on.includes('twitter'), github: on.includes('github') } }); }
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
      if (p === '/auth/v1/user') { const a = (r.request().headers()['authorization'] || ''); return a === 'Bearer tok' ? J({ id: 'u9', email: 'a@b.c' }) : J({ error: 'bad' }, 401); }
      if (p === '/auth/v1/verify') { st.verify = body; return body.token === '123456' ? J({ access_token: 'tok', refresh_token: 'ref', expires_in: 3600, user: { id: 'u9', email: body.email } }) : J({ error: 'bad' }, 403); }
      return J({ error: 'unmocked ' + p }, 500);
    });
    if (opts.lang !== null) page.addInitScript((l) => { if (!localStorage.getItem('vstudio.langPick')) localStorage.setItem('vstudio.langPick', JSON.stringify(l)); }, opts.lang || 'ko');
    if (!opts.intro) page.addInitScript(() => sessionStorage.setItem('vstudio.entered', '1'));
    page.addInitScript(() => localStorage.setItem('vstudio.dirPreview', '1'));
    if (!opts.genConfirm) page.addInitScript(() => { window.__genConfirmSkip = true; });
    if (!opts.celebrate) page.addInitScript(() => localStorage.setItem('vstudio.firstDone', '1'));
    if (!opts.doneSheet) page.addInitScript(() => localStorage.setItem('vstudio.noDoneSheet', '1'));
    if (opts.login !== false) page.addInitScript((exp) => { localStorage.setItem('vstudio.session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + exp, user: { id: 'u1', email: 'a@b.c' } })); }, opts.expired ? -10 : 3600);
    return st;
  };
}

module.exports = { catalog, makeMock, ROOT };
