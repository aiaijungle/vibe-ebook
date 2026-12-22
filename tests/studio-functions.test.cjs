// 실제 edge function 코드를 가짜 Supabase·fal·PayPal·토스·Stripe 위에서 돌려 흐름을 검증한다.
// 실행: node tests/studio-functions.test.cjs   (esbuild는 npx로 받음)
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), nodeCrypto = require('crypto');
const assert = require('assert');
const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-fn-'));

function bundle(name) {
  const out = path.join(tmp, name + '.mjs');
  execFileSync('npx', ['-y', 'esbuild@0.24.0', path.join(ROOT, 'supabase/functions', name, 'index.ts'),
    '--format=esm', '--log-level=error', '--outfile=' + out], { stdio: 'inherit' });
  return out;
}

const ENV = { FAL_KEY: 'fal-test', SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc',
  PAYPAL_CLIENT_ID: 'pp-id', PAYPAL_SECRET: 'pp-secret', PAYPAL_WEBHOOK_ID: 'WH-TEST', TOSS_CLIENT_KEY: 'test_ck', TOSS_SECRET_KEY: 'test_sk',
  STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_test', STUDIO_WEBHOOK_SECRET: 'hooksecret', STUDIO_DEV_ORIGINS: 'http://localhost:8000' };
let handler = null;
// DNS: 기본은 공개 IP. rebind.test는 공개 이름이 내부 IP를 가리키는 경우, nodns.test는 풀리지 않는 경우
const DNS = { 'rebind.test': { A: ['169.254.169.254'] }, 'rebind6.test': { A: ['8.8.8.8'], AAAA: ['::1'] }, 'nodns.test': {} };
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; },
  resolveDns: async (host, type) => { const d = DNS[host]; const r = d ? d[type] : (type === 'A' ? ['93.184.216.34'] : undefined); if (!r) throw new Error('NotFound'); return r; } };

let state, calls;
function reset() {
  state = { credits: 50, jobs: {}, payments: {}, refunded: new Set(), falStatus: 'COMPLETED', falOk: true, ppStatus: 'COMPLETED',
    keys: [], admins: new Set(), subs: {}, uploads: [], tossStatus: 'DONE', stripeSession: null };
  calls = [];
}
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });
function mp4(sec) { // ftyp + moov(mvhd v0, timescale 1000)
  const box = (type, payload) => { const b = Buffer.alloc(8 + payload.length); b.writeUInt32BE(b.length, 0); b.write(type, 4, 'ascii'); payload.copy(b, 8); return b; };
  const mv = Buffer.alloc(100); mv.writeUInt32BE(0, 0); mv.writeUInt32BE(1000, 12); mv.writeUInt32BE(Math.round(sec * 1000), 16);
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('mvhd', mv))]);
}
const mp4Data = (sec) => 'data:video/mp4;base64,' + mp4(sec).toString('base64');
const sha = (s) => nodeCrypto.createHash('sha256').update(s).digest('hex');
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const method = init.method || 'GET';
  let body = init.body;
  if (typeof body === 'string' && (body[0] === '{' || body[0] === '[')) body = JSON.parse(body);
  calls.push({ url, method, body });
  const auth = init.headers && (init.headers.Authorization || init.headers.authorization);
  if (url === 'https://sb.test/auth/v1/user') {
    if (auth === 'Bearer unconfirmed') return J({ id: 'user-1', email: 'boss@x.test', email_confirmed_at: null });
    if (auth === 'Bearer other') return J({ id: 'user-2', email: 'other@x.test', email_confirmed_at: '2026-12-01T00:00:00Z' });
    return auth === 'Bearer good' ? J({ id: 'user-1', email: 'boss@x.test', email_confirmed_at: '2026-12-01T00:00:00Z' }) : J({}, 401);
  }
  if (url.startsWith('https://sb.test/rest/v1/rpc/')) {
    const fn = url.split('/rpc/')[1];
    if (fn === 'studio_spend') { if (state.credits < body.p_amount) return J(-1); state.credits -= body.p_amount; return J(state.credits); }
    if (fn === 'studio_refund_job') { const j = state.jobs[body.p_job]; if (!j || state.refunded.has(j.id)) return J(null); state.refunded.add(j.id); state.credits += j.cost; return J(state.credits); }
    if (fn === 'studio_revoke_payment') {   // 실제 함수와 같은 규칙: COMPLETED 1건당 한 번, 잔액 안에서, 부족분 기록
      const p = state.payments[body.p_order]; if (!p || p.status !== 'COMPLETED') return J(null);
      const take = Math.min(state.credits, p.credits); p.status = 'REFUNDED'; p.revoke_shortfall = p.credits - take; state.credits -= take; return J(state.credits);
    }
    if (fn === 'studio_complete_payment') { const p = state.payments[body.p_order]; if (!p || p.status === 'COMPLETED') return J(null); p.status = 'COMPLETED'; state.credits += p.credits; return J(state.credits); }
    if (fn === 'studio_admin_stats') return J({ users: 3 });
    if (fn === 'studio_owner_funnel') return J({ days: body.p_days, signups: 3, live_payments: null });
    if (fn === 'studio_is_paying') return J(!!state.paying);
    if (fn === 'studio_month_free_cost') return J(state.freeUsed || 0);
    if (fn === 'studio_admin_find_user') return J(body.p_email === 'u@x.test' ? 'user-2' : null);
    if (fn === 'studio_adjust') { state.credits = Math.max(0, state.credits + body.p_delta); return J(state.credits); }
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_jobs')) {
    const id = (url.match(/[?&]id=eq\.([0-9a-f-]+)/) || [])[1];
    if (method === 'POST') { const j = { id: nodeCrypto.randomUUID(), refunded: false, created_at: new Date().toISOString(), ...body }; state.jobs[j.id] = j; return J([j], 201); }
    if (method === 'PATCH') {
      const j = state.jobs[id]; if (!j) return J([]);
      if (url.includes('status=in.(IN_QUEUE,IN_PROGRESS)') && !['IN_QUEUE', 'IN_PROGRESS'].includes(j.status)) return J([]);
      Object.assign(j, body); return J([j]);
    }
    if (method === 'DELETE') { delete state.jobs[id]; return new Response(null, { status: 204 }); }
    if (url.includes('status=in.(IN_QUEUE,IN_PROGRESS)&deleted_at=is.null')) {
      if (!state.countRunning) return J([]);
      return J(Object.values(state.jobs).filter((j) => ['IN_QUEUE', 'IN_PROGRESS'].includes(j.status)).map((j) => ({ id: j.id })));
    }
    const rid = (url.match(/provider_request_id=eq\.([^&]+)/) || [])[1];
    if (rid) return J(Object.values(state.jobs).filter((j) => j.provider_request_id === rid));
    if (id) return J(state.jobs[id] ? [state.jobs[id]] : []);
    const uid = (url.match(/[?&]user_id=eq\.([^&]+)/) || [])[1];
    const own = (j) => !uid || j.user_id === uid;
    const shid = (url.match(/share_id=eq\.([^&]+)/) || [])[1];
    if (shid) return J(Object.values(state.jobs).filter((j) => j.share_id === shid && j.shared_at && !j.deleted_at && j.status === 'COMPLETED'));
    const m = url.match(/id=in\.\(([^)]*)\)/);
    if (m) return J(m[1].split(',').map((i) => state.jobs[i]).filter(Boolean).filter(own).filter((j) => !url.includes('status=eq.COMPLETED') || j.status === 'COMPLETED'));
    return J(Object.values(state.jobs));
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_profiles')) return J([{ credits: state.credits }]);
  if (url.startsWith('https://sb.test/rest/v1/studio_ledger') || url.startsWith('https://sb.test/rest/v1/studio_payments?user_id')) return J([]);
  if (url.startsWith('https://sb.test/rest/v1/studio_admins')) { const e = decodeURIComponent(url.match(/email=eq\.([^&]+)/)[1]); return J(state.admins.has(e) ? [{ email: e }] : []); }
  if (url.startsWith('https://sb.test/rest/v1/studio_api_keys')) {
    if (method === 'POST') { const k = { id: nodeCrypto.randomUUID(), created_at: 'now', ...body }; state.keys.push(k); return J([k], 201); }
    if (method === 'PATCH') { const id = url.match(/id=eq\.([0-9a-f-]+)/)[1]; state.keys.filter((k) => k.id === id).forEach((k) => Object.assign(k, body)); return J([]); }
    const h = (url.match(/key_hash=eq\.([0-9a-f]+)/) || [])[1];
    return J(state.keys.filter((k) => k.key_hash === h && !k.revoked_at));
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_payments')) {
    if (method === 'POST') { if (!state.payments[body.order_id]) state.payments[body.order_id] = { ...body, status: 'CREATED' }; return J('', 201); }
    const inm = url.match(/order_id=in\.\(([^)]*)\)/);
    if (inm) { const want = /status=eq\.COMPLETED/.test(url); return J(inm[1].split(',').map(decodeURIComponent).map((k) => state.payments[k]).filter((x) => x && (!want || x.status === 'COMPLETED'))); }
    const oid = url.match(/order_id=eq\.([A-Za-z0-9_]+)/)[1]; return J(state.payments[oid] ? [state.payments[oid]] : []);
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_settings')) {
    state.settings = state.settings || {};
    if (method === 'POST') { state.settings[body.key] = body.value; return J('', 201); }
    const k = decodeURIComponent(url.match(/key=eq\.([^&]+)/)[1]); return J(k in state.settings ? [{ value: state.settings[k] }] : []);
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_subscriptions')) {
    if (method === 'POST') { state.subs[body.subscription_id] = { ...(state.subs[body.subscription_id] || {}), ...body }; return J('', 201); }
    const sid = decodeURIComponent((url.match(/subscription_id=eq\.([^&]+)/) || [])[1] || '');
    if (method === 'PATCH') { if (state.subs[sid]) Object.assign(state.subs[sid], body); return J([]); }
    if (!sid) return J(Object.values(state.subs).filter((x) => ['active', 'approved', 'suspended'].includes(x.status)));
    return J(state.subs[sid] ? [state.subs[sid]] : []);
  }
  if (url.startsWith('https://sb.test/storage/v1/object/studio-private/')) {
    if (state.privFail) return J({ message: 'down' }, 500);
    state.privUploads = (state.privUploads || []).concat([{ path: url.split('/studio-private/')[1], type: init.headers['Content-Type'] }]); return J({ Key: 'ok' });
  }
  if (url.startsWith('https://sb.test/storage/v1/object/sign/studio-private/')) {
    const path = url.split('/sign/studio-private/')[1]; state.signs = (state.signs || []).concat([{ path, sec: body.expiresIn }]);
    return J({ signedURL: '/object/sign/studio-private/' + path + '?token=t' + body.expiresIn });
  }
  if (url.startsWith('https://sb.test/storage/v1/object/studio-outputs/')) { state.uploads.push({ url, type: init.headers['Content-Type'], size: body.byteLength }); return J({ Key: 'ok' }); }
  if (url === 'https://v.fal.media/out.mp4') return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'video/mp4', 'content-length': '4' } });
  if (url === 'https://fal.run/openrouter/router') {
    state.planCalls = (state.planCalls || 0) + 1; state.planBody = body;
    if (state.planOut === 'bad') return J({ output: 'sorry, no json' });
    return J({ output: '```json\n' + JSON.stringify({ title: '야간 알바', music: 'calm lofi', scenes: [{ visual: 'a clerk at a store at night', line: '어서 오세요', text: '' }, { visual: 'a cat walks in', line: '고양이?', text: '' }, { visual: 'x', line: 'y' }] }) + '\n```' });
  }
  if (url.startsWith('https://queue.fal.run/')) {
    if (method === 'POST') return state.falOk ? J({ request_id: 'req-123456', status_url: 'https://queue.fal.run/x/requests/req-123456/status', response_url: 'https://queue.fal.run/x/requests/req-123456' }) : J({ detail: 'bad' }, 422);
    if (url.includes('/status')) return state.falStatusCode ? J({ detail: 'x' }, state.falStatusCode) : J({ status: state.falStatus });
    return state.falResult === 'fail' ? J({ detail: 'nsfw' }, 422) : J({ video: { url: 'https://v.fal.media/out.mp4' } });
  }
  if (url.startsWith('https://v3b.fal.media/')) return new Response(mp4(state.probeSec || 6), { status: 200 });
  if (url.startsWith('https://127.0.0.1/')) { state.internalFetched = true; return new Response(mp4(3), { headers: { 'Content-Type': 'video/mp4' } }); }
  if (url.startsWith('https://redir.test/')) {
    if (state.redirectTo) return init.redirect === 'manual' ? new Response(null, { status: 302, headers: { location: state.redirectTo } }) : fetch(state.redirectTo, init);
    return new Response(mp4(3), { headers: { 'Content-Type': 'video/mp4' } });
  }
  if (url.startsWith('https://big.test/')) return new Response(new ReadableStream({ pull(c) { state.bigChunks = (state.bigChunks || 0) + 1; c.enqueue(new Uint8Array(1024 * 1024)); } }), { headers: { 'Content-Type': 'video/mp4' } });
  if (/^https:\/\/(rebind6?|nodns)\.test\//.test(url)) { state.internalFetched = true; return new Response(mp4(3), { headers: { 'Content-Type': 'video/mp4' } }); }
  if (url.startsWith('https://evil.test/')) { state.evilFetched = true; return new Response(mp4(5)); }
  if (url.includes('paypal.com/v1/oauth2/token')) return J({ access_token: 'pp' });
  if (url.includes('paypal.com/v1/catalogs/products')) { state.ppProducts = (state.ppProducts || 0) + 1; return J({ id: 'PROD-1' }, 201); }
  if (url.includes('paypal.com/v1/billing/plans')) { state.ppPlans = (state.ppPlans || 0) + 1; state.lastPlan = body; return J({ id: 'P-PLAN' + state.ppPlans }, 201); }
  if (url.includes('paypal.com/v1/notifications/verify-webhook-signature')) {
    state.ppVerify = (state.ppVerify || 0) + 1;
    const ok = body.transmission_sig === 'good-sig' && body.webhook_id === 'WH-TEST' && body.webhook_event && typeof body.webhook_event === 'object';
    return J({ verification_status: ok ? 'SUCCESS' : 'FAILURE' });
  }
  if (url.includes('paypal.com/v1/notifications/webhooks/') && method === 'PATCH') { state.ppHookPatch = { url, body }; return J({ id: url.split('/').pop() }); }
  if (url.endsWith('paypal.com/v1/notifications/webhooks') && method === 'GET') return J({ webhooks: [{ id: 'WH-OLD', url: 'https://sb.test/functions/v1/studio-pay?webhook=paypal' }] });
  if (url.includes('paypal.com/v1/notifications/webhooks')) { state.ppHooks = (state.ppHooks || 0) + 1; state.hookBody = body;
    if (state.ppHookExists) return J({ name: 'WEBHOOK_URL_ALREADY_EXISTS' }, 400); return J({ id: 'WH-1' }, 201); }
  if (url.includes('paypal.com/v1/billing/subscriptions/')) {
    if (url.endsWith('/cancel')) { state.ppCanceled = true; return new Response(null, { status: 204 }); }
    if (url.includes('/transactions')) return J({ transactions: state.ppTx || [] });
    return J({ id: 'I-SUB1AB', custom_id: state.ppSubUser || 'user-1', plan_id: state.ppPlanId || 'P-PLAN1', status: 'ACTIVE', create_time: '2026-12-01T00:00:00Z', billing_info: { next_billing_time: '2027-01-01T00:00:00Z' } });
  }
  if (url.includes('paypal.com/v1/payments/sale/')) return J({ id: url.split('/').pop(), state: 'completed', billing_agreement_id: 'I-SUB1AB' });
  if (url.includes('paypal.com/v2/checkout/orders') && url.endsWith('/capture')) {
    const p = Object.values(state.payments).find((x) => x.provider === 'paypal');
    return J({ status: state.ppStatus, purchase_units: [{ payments: { captures: [{ status: state.ppStatus, amount: { value: p.amount, currency_code: 'USD' } }] } }] });
  }
  if (url.includes('paypal.com/v2/checkout/orders/') && method === 'GET' && state.ppOrderGet) return J(state.ppOrderGet);
  if (url.includes('paypal.com/v2/checkout/orders')) return J({ id: 'ORDER123' });
  if (url.startsWith('https://api.tosspayments.com/v1/payments/orders/')) {
    assert.equal(auth, 'Basic ' + Buffer.from('test_sk:').toString('base64'));
    state.tossLookups = (state.tossLookups || 0) + 1;
    return J({ orderId: url.split('/').pop(), status: state.tossLookup || 'DONE' });
  }
  if (url === 'https://api.tosspayments.com/v1/payments/confirm') {
    assert.equal(auth, 'Basic ' + Buffer.from('test_sk:').toString('base64'));
    assert.equal(init.headers['Idempotency-Key'], 'confirm-' + body.orderId);
    state.tossConfirmCalls = (state.tossConfirmCalls || 0) + 1;
    const p = { status: state.tossStatus, totalAmount: state.tossPaidAmount ?? body.amount, orderId: body.orderId, paymentKey: body.paymentKey, currency: 'KRW' };
    if (state.tossStatus === 'DONE' && !state.tossPay) state.tossPay = p;   // 토스 쪽에선 승인 완료
    if (state.tossDrop) { state.tossDrop--; throw new Error('connection reset'); }   // 승인 후 응답이 끊김
    if (state.tossAlready) return J({ code: 'ALREADY_PROCESSED_PAYMENT' }, 400);
    return J(p);
  }
  if (url.startsWith('https://api.tosspayments.com/v1/payments/') && method === 'GET') {
    state.tossGets = (state.tossGets || 0) + 1;
    if (state.tossGetDown) return J({ code: 'FAILED_INTERNAL_SYSTEM_PROCESSING' }, 500);
    return state.tossPay ? J(state.tossPay) : J({ code: 'NOT_FOUND_PAYMENT' }, 404);
  }
  if (url === 'https://api.stripe.com/v1/checkout/sessions') { state.lastStripe = new URLSearchParams(init.body); return J({ id: 'cs_test_abcdefghijk', url: 'https://checkout.stripe.com/c/pay/cs_test' }); }
  if (url.startsWith('https://api.stripe.com/v1/checkout/sessions/')) return J(state.stripeSession);
  throw new Error('unexpected fetch ' + method + ' ' + url);
};

const ORIGIN = 'http://localhost:8000';
const PP_SIG = (sig = 'good-sig') => ({ 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-1',
  'paypal-transmission-id': 'tx-1', 'paypal-transmission-sig': sig, 'paypal-transmission-time': '2026-12-04T00:00:00Z' });
async function call(method, body, auth = 'good', origin = ORIGIN, query = '', headers = {}) {
  const h = { 'content-type': 'application/json', ...headers };
  if (origin) h.origin = origin;
  if (auth) h.authorization = 'Bearer ' + auth;
  const res = await handler(new Request('https://fn.test/' + query, { method, headers: h, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }));
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

(async () => {
  let pass = 0; const t = async (name, f) => { reset(); await f(); pass++; console.log('ok -', name); };

  // ───────── studio
  const studio = await import(bundle('studio'));
  await t('isPrivateIp: internal addresses are private, public ones are not', async () => {
    for (const ip of ['10.1.2.3', '169.254.169.254', '127.0.0.1', '0.0.0.0', '100.64.0.1', '172.16.5.5', '192.168.0.1', '224.0.0.1', '240.0.0.1',
      '::', '::1', 'fd00::1', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', 'not-an-ip']) assert.equal(studio.isPrivateIp(ip), true, ip);
    for (const ip of ['8.8.8.8', '2606:4700::1111', '172.32.0.1', '100.128.0.1', '::ffff:8.8.8.8']) assert.equal(studio.isPrivateIp(ip), false, ip);
  });
  await t('fetchPublic: refuses hosts whose DNS points inside or does not resolve, on every redirect hop', async () => {
    for (const host of ['rebind.test', 'rebind6.test', 'nodns.test']) {
      assert.equal(await studio.fetchPublic('https://' + host + '/a.mp4', 1000), null, host);
      state.redirectTo = 'https://' + host + '/b.mp4';
      assert.equal(await studio.fetchPublic('https://redir.test/a.mp4', 1000), null, 'redirect to ' + host);
    }
    assert(!state.internalFetched, 'hosts resolving to internal IPs are never contacted');
    state.redirectTo = null;
    assert.equal((await studio.fetchPublic('https://redir.test/a.mp4', 1000)).status, 200, 'public host still works');
  });
  await t('mcpErrorText: known codes pass, anything else becomes unavailable', async () => {
    const ce = console.error; const logged = []; console.error = (...a) => logged.push(a.join(' '));
    try {
      assert.equal(studio.mcpErrorText(new Error('insufficient_credits: Not enough credits.')), 'insufficient_credits: Not enough credits.');
      assert.equal(studio.mcpErrorText(new Error('rate_limited')), 'rate_limited');
      assert.equal(studio.mcpErrorText(new Error('db 500 {"message":"relation studio_jobs secret detail"}')), 'unavailable');
      assert.equal(studio.mcpErrorText(new Error('not_found_but_more')), 'unavailable');
      assert.equal(studio.mcpErrorText('boom'), 'unavailable');
      assert(logged.some((l) => /secret detail/.test(l)), 'original goes to server log');
    } finally { console.error = ce; }
  });
  await t('catalog lists every kind', async () => {
    const r = await call('GET');
    assert.equal(r.status, 200); assert.equal(r.data.configured, true);
    const kinds = new Set(r.data.models.map((m) => m.kind));
    for (const k of ['image', 'video', 'audio', 'tool']) assert(kinds.has(k), k);
  });
  await t('rejects foreign origin', async () => { assert.equal((await call('GET', null, 'good', 'https://evil.test')).status, 403); });
  await t('production origins only: localhost needs STUDIO_DEV_ORIGINS', async () => {
    assert.equal((await call('GET', null, 'good', 'http://127.0.0.1:8000')).status, 403);
    assert.equal((await call('GET', null, 'good', 'http://localhost:8000')).status, 200);
  });
  await t('unexpected error after spend refunds credits', async () => {
    const f = globalThis.fetch;
    globalThis.fetch = async (u, i) => { if (String(u).startsWith('https://queue.fal.run/')) throw new TypeError('boom'); return f(u, i); };
    // fal 호출 오류는 기존 경로(provider_error)로, 그 뒤 DB 오류는 새 경로로 환불되는지 본다
    let r = await call('POST', { action: 'generate', model: 'flux-dev', params: { prompt: 'x' } });
    assert.equal(r.status, 502); assert.equal(state.credits, 50);
    globalThis.fetch = async (u, i) => { if (String(u).startsWith('https://queue.fal.run/')) return new Response(JSON.stringify({ request_id: 'req-123456', status_url: 'https://queue.fal.run/x/requests/req-123456/status', response_url: 'https://queue.fal.run/x/requests/req-123456' }));
      if (String(u).includes('studio_jobs') && i && i.method === 'PATCH' && String(i.body).includes('provider_status_url')) throw new TypeError('db down'); return f(u, i); };
    r = await call('POST', { action: 'generate', model: 'flux-dev', params: { prompt: 'x' } });
    globalThis.fetch = f;
    assert.equal(r.status, 503); assert.equal(state.credits, 50);
    assert.equal(Object.values(state.jobs).pop().status, 'FAILED');
  });
  await t('solutions: AI plan charges 1 credit only on success and returns scenes', async () => {
    let r = await call('POST', { action: 'plan', kind: 'drama', topic: '편의점 야간 알바의 이상한 손님', scenes: 2, lang: 'ko' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.plan.scenes.length, 2); assert.equal(r.data.plan.scenes[0].line, '어서 오세요');
    assert.equal(state.credits, 49); assert.equal(state.planBody.model, 'google/gemini-2.5-flash'); assert(/exactly 2 scenes/i.test(state.planBody.system_prompt));
    state.planOut = 'bad'; r = await call('POST', { action: 'plan', kind: 'comic', topic: '월요일' });
    assert.equal(r.status, 502); assert.equal(r.data.error, 'plan_failed'); assert.equal(state.credits, 49);
    r = await call('POST', { action: 'plan', kind: 'comic', topic: 'nude photo' }); assert.equal(r.data.error, 'blocked_content');
    r = await call('POST', { action: 'plan', kind: 'nope', topic: 'x' }); assert.equal(r.status, 400);
    state.credits = 0; const before = state.planCalls; r = await call('POST', { action: 'plan', kind: 'lecture', topic: 'x' });
    assert.equal(r.status, 402); assert.equal(state.planCalls, before, 'no LLM call without credits');
  });
  await t('solutions: compose only accepts our own media and one visual track', async () => {
    state.credits = 100;
    const own = 'https://sb.test/storage/v1/object/public/studio-outputs/user-1/a.mp4';
    let r = await call('POST', { action: 'generate', model: 'compose', params: { tracks: [{ type: 'video', keyframes: [{ url: 'https://evil.test/a.mp4', timestamp: 0, duration: 5000 }] }] } });
    assert.equal(r.data.error, 'invalid_tracks');
    r = await call('POST', { action: 'generate', model: 'compose', params: { tracks: [{ type: 'audio', keyframes: [{ url: own, timestamp: 0, duration: 5000 }] }] } });
    assert.equal(r.data.error, 'invalid_tracks', 'needs a visual track');
    r = await call('POST', { action: 'generate', model: 'compose', params: { tracks: [
      { type: 'video', keyframes: [{ url: own, timestamp: 0, duration: 5000 }, { url: 'https://v3.fal.media/files/b.mp4', timestamp: 5000, duration: 5000 }] },
      { type: 'audio', keyframes: [{ url: own.replace('a.mp4', 'n.mp3'), timestamp: 0, duration: 10000 }] }] } });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.job.cost, 2);
    const sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(new URL(sub.url).pathname, '/fal-ai/ffmpeg-api/compose'); assert.equal(sub.body.tracks.length, 2); assert.equal(sub.body.tracks[0].keyframes[1].timestamp, 5000);
    const cat = await call('GET'); assert.equal(cat.data.models.find((m) => m.id === 'compose').hidden, true);
  });
  await t('solutions: browser upload takes data URLs only', async () => {
    let r = await call('POST', { action: 'upload', data: 'https://evil.test/x.png' }); assert.equal(r.status, 400);
    r = await call('POST', { action: 'upload', data: 'data:image/jpeg;base64,' + Buffer.from('jpg').toString('base64') });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert(/\/storage\/v1\/object\/public\/studio-outputs\/uploads\/user-1\/.+\.jpg$/.test(r.data.url));
  });
  await t('requires login', async () => { assert.equal((await call('POST', { action: 'generate' }, 'bad')).status, 401); });
  await t('validates fields', async () => {
    let r = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '21:9', duration: 5 } });
    assert.equal(r.data.error, 'invalid_aspect');
    r = await call('POST', { action: 'generate', model: 'remove-bg', params: { image: 'http://insecure' } });
    assert.equal(r.data.error, 'invalid_image');
    r = await call('POST', { action: 'generate', model: 'nope', params: {} }); assert.equal(r.data.error, 'unknown_model');
  });
  await t('video generate charges by resolution × seconds, submits with webhook', async () => {
    state.credits = 500;
    const r = await call('POST', { action: 'generate', model: 'seedance-fast', params: { prompt: '비 오는 골목', aspect: '9:16', duration: 10, resolution: '480p' } });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.job.cost, 150); assert.equal(r.data.balance, 350);
    const sub = calls.find((c) => c.url.startsWith('https://queue.fal.run/') && c.method === 'POST');
    const u = new URL(sub.url);
    assert.equal(u.pathname, '/bytedance/seedance-2.0/fast/text-to-video');
    assert.equal(u.searchParams.get('fal_webhook'), 'https://sb.test/functions/v1/studio?webhook=fal&token=hooksecret');
    assert.equal(sub.body.duration, '10'); assert.equal(sub.body.aspect_ratio, '9:16'); assert.equal(sub.body.resolution, '480p'); assert.equal(sub.body.generate_audio, true);
    assert(!('provider_status_url' in r.data.job));
    assert.equal(state.jobs[r.data.job.id].provider_request_id, 'req-123456');
  });
  await t('image upload switches to image-to-video and is not stored', async () => {
    const img = 'data:image/png;base64,' + Buffer.from('png').toString('base64');
    state.credits = 500;
    const r = await call('POST', { action: 'generate', model: 'seedance-fast', params: { prompt: 'move', image: img, aspect: '16:9', duration: 5 } });
    const sub = calls.find((c) => c.url.startsWith('https://queue.fal.run/'));
    assert.equal(new URL(sub.url).pathname, '/bytedance/seedance-2.0/fast/image-to-video'); assert.equal(sub.body.image_url, img); assert.equal(sub.body.aspect_ratio, 'auto');
    assert.equal(r.data.job.input.image, '(업로드)');
  });
  await t('insufficient credits removes job, no fal call', async () => {
    state.credits = 3;
    const r = await call('POST', { action: 'generate', model: 'veo', params: { prompt: 'x', aspect: '16:9', duration: 8 } });
    assert.equal(r.status, 402); assert.equal(Object.keys(state.jobs).length, 0);
    assert(!calls.some((c) => c.url.startsWith('https://queue.fal.run/')));
  });
  await t('provider rejection refunds', async () => {
    state.falOk = false;
    const r = await call('POST', { action: 'generate', model: 'flux-dev', params: { prompt: 'x' } });
    assert.equal(r.status, 502); assert.equal(state.credits, 50);
  });
  await t('completed job is copied to storage', async () => {
    state.credits = 500;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    const j = r.data.jobs[0];
    assert.equal(j.status, 'COMPLETED');
    assert.equal(j.output.url, 'https://sb.test/storage/v1/object/public/studio-outputs/user-1/' + g.data.job.id + '.mp4');
    assert.equal(state.uploads[0].type, 'video/mp4'); assert.equal(state.uploads[0].size, 4);
    assert.equal(state.jobs[g.data.job.id].provider_output_url, 'https://v.fal.media/out.mp4');
  });
  await t('failed generation refunds exactly once', async () => {
    const g = await call('POST', { action: 'generate', model: 'tts', params: { text: '안녕하세요' } });
    assert.equal(state.credits, 36); state.falResult = 'fail';
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    assert.equal(r.data.jobs[0].status, 'FAILED'); assert.equal(state.credits, 50);
    await call('POST', { action: 'status', ids: [g.data.job.id] }); assert.equal(state.credits, 50);
  });
  await t('fal status outage (5xx) keeps the job running; 4xx fails and refunds', async () => {
    const g = await call('POST', { action: 'generate', model: 'tts', params: { text: '안녕하세요' } });
    state.falStatus = 'IN_PROGRESS'; state.falStatusCode = 503;
    let r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    assert.notEqual(r.data.jobs[0].status, 'FAILED'); assert.equal(state.credits, 36);
    state.falStatusCode = 404;
    r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    assert.equal(r.data.jobs[0].status, 'FAILED'); assert.equal(state.credits, 50);
  });
  await t('fal webhook: bad token rejected, good token completes job', async () => {
    state.credits = 500;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    let r = await call('POST', { request_id: 'req-123456', status: 'OK' }, null, null, '?webhook=fal&token=wrong');
    assert.equal(r.status, 403); assert.equal(state.jobs[g.data.job.id].status, 'IN_QUEUE');
    r = await call('POST', { request_id: 'req-123456', status: 'OK', payload: { video: { url: 'https://evil.test/x.mp4' } } }, null, null, '?webhook=fal&token=hooksecret');
    assert.equal(r.status, 200);
    const j = state.jobs[g.data.job.id];
    assert.equal(j.status, 'COMPLETED'); assert(j.output.url.startsWith('https://sb.test/storage/'), 'payload url must not be trusted');
  });
  await t('model-specific inputs and prices (Kling, H3, Veo, TTS)', async () => {
    state.credits = 10000;
    let r = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', image: 'https://x.test/a.png', duration: 10, audio: 'on' } });
    assert.equal(r.data.job.cost, 230);
    let sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(new URL(sub.url).pathname, '/fal-ai/kling-video/v3/pro/image-to-video'); assert.equal(sub.body.start_image_url, 'https://x.test/a.png');
    assert.equal(sub.body.generate_audio, true); assert(!('image_url' in sub.body));
    r = await call('POST', { action: 'generate', model: 'hailuo', params: { prompt: 'x', duration: 15, resolution: '2K' } });
    assert.equal(r.data.job.cost, 270); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(new URL(sub.url).pathname, '/minimax/h3/text-to-video'); assert.strictEqual(sub.body.duration, 15);
    r = await call('POST', { action: 'generate', model: 'veo', params: { prompt: 'x', duration: 6 } });
    assert.equal(r.data.job.cost, 120); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(new URL(sub.url).pathname, '/fal-ai/veo3.1/fast'); assert.equal(sub.body.duration, '6s');
    r = await call('POST', { action: 'generate', model: 'tts', params: { text: 'a'.repeat(2500) } });
    assert.equal(r.data.job.cost, 42); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(sub.body.output_format, 'url'); assert.equal(sub.body.language_boost, 'auto');
    r = await call('GET'); const k = r.data.models.find((m) => m.id === 'kling');
    assert.deepEqual(k.price, { unit: 'second', by: 'audio', table: { off: 15, on: 23 } });
  });
  await t('monthly cap blocks only free users; paying customers keep generating', async () => {
    const realNow = Date.now; Date.now = () => realNow() + 10 * 60000;   // 한도 값 캐시(60초) 만료시키기
    state.settings = { monthly_budget_usd: '1' };          // $1 → 133 크레딧 한도
    state.freeUsed = 130;
    let r = await call('POST', { action: 'generate', model: 'flux-dev', params: { prompt: 'x' } });
    assert.equal(r.status, 503); assert.equal(r.data.error, 'budget_reached'); assert.equal(state.credits, 50, 'no charge when blocked');
    state.paying = true;
    r = await call('POST', { action: 'generate', model: 'flux-dev', params: { prompt: 'x' } });
    assert.equal(r.status, 200, 'paying customer is not blocked');
    state.settings = {}; Date.now = () => realNow() + 20 * 60000;     // 다음 테스트를 위해 한도 해제
  });
  await t('delete and restore', async () => {
    const g = await call('POST', { action: 'generate', model: 'remove-bg', params: { image: 'https://x.test/a.png' } });
    let r = await call('POST', { action: 'delete', id: g.data.job.id }); assert(r.data.job.deleted_at);
    r = await call('POST', { action: 'restore', id: g.data.job.id }); assert.equal(r.data.job.deleted_at, null);
  });
  await t('API key + MCP: initialize, auth, tools', async () => {
    let r = await call('POST', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, null, null, '?mcp');
    assert.equal(r.data.result.serverInfo.name, 'rhema');
    r = await call('POST', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, null, null, '?mcp');
    assert.equal(r.status, 401);
    const k = await call('POST', { action: 'apikey-create', name: 'Claude' });
    assert.match(k.data.key, /^vs_[0-9a-f]{40}$/); assert.equal(state.keys[0].key_hash, sha(k.data.key)); assert(!JSON.stringify(state.keys).includes(k.data.key));
    r = await call('POST', { jsonrpc: '2.0', id: 3, method: 'tools/list' }, k.data.key, null, '?mcp');
    assert(r.data.result.tools.some((x) => x.name === 'generate'));
    r = await call('POST', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'generate', arguments: { model: 'flux-schnell', params: { prompt: 'cat' } } } }, k.data.key, null, '?mcp');
    const out = r.data.result.structuredContent; assert.equal(out.job.model, 'flux-schnell'); assert.equal(state.credits, 49);
    assert.equal(out.job.status, 'COMPLETED', 'generate waits for the result'); assert(out.job.output_url.startsWith('https://'));
    assert.match(r.data.result.content[0].text, /^Done \(1 credits\)/);
    r = await call('POST', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_job', arguments: { id: out.job.id } } }, k.data.key, null, '?mcp');
    assert.equal(r.data.result.structuredContent.job.status, 'COMPLETED');
    await call('POST', { action: 'apikey-revoke', id: k.data.id });
    r = await call('POST', { jsonrpc: '2.0', id: 6, method: 'tools/list' }, k.data.key, null, '?mcp');
    assert.equal(r.status, 401);
  });
  await t('admin: non-admin blocked, admin sees stats and adjusts', async () => {
    let r = await call('POST', { action: 'admin-check' }); assert.equal(r.data.admin, false);
    r = await call('POST', { action: 'admin-stats' }); assert.equal(r.status, 403);
    state.admins.add('boss@x.test');
    r = await call('POST', { action: 'admin-check' }); assert.equal(r.data.admin, true);
    r = await call('POST', { action: 'admin-check' }, 'unconfirmed'); assert.equal(r.data.admin, false, 'unconfirmed email must not be admin');
    r = await call('POST', { action: 'admin-stats' }, 'unconfirmed'); assert.equal(r.status, 403);
    r = await call('POST', { action: 'admin-stats' }); assert.equal(r.data.stats.users, 3);
    r = await call('POST', { action: 'admin-user', email: 'u@x.test' }); assert.equal(r.data.user.id, 'user-2');
    r = await call('POST', { action: 'admin-user', email: 'nobody@x.test' }); assert.equal(r.status, 404);
    r = await call('POST', { action: 'admin-adjust', userId: '00000000-0000-4000-8000-000000000000', delta: -20, note: 'test' }); assert.equal(r.data.balance, 30);
  });

  // ───────── studio-pay
  await t('video-length billing: probe MP4 duration, limits, trusted hosts only', async () => {
    state.credits = 10000;
    let r = await call('POST', { action: 'generate', model: 'video-edit', params: { prompt: 'x', video: mp4Data(7.2) } });
    assert.equal(r.status, 200); assert.equal(r.data.job.cost, 8 * 23);
    let sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(new URL(sub.url).pathname, '/fal-ai/kling-video/o1/video-to-video/edit'); assert.equal(sub.body.keep_audio, true);
    r = await call('POST', { action: 'generate', model: 'video-edit', params: { prompt: 'x', video: mp4Data(12) } });
    assert.equal(r.data.error, 'video_too_long');
    r = await call('POST', { action: 'generate', model: 'video-edit', params: { prompt: 'x', video: 'data:video/mp4;base64,AAAA' } });
    assert.equal(r.data.error, 'video_unreadable');
    for (const bad of ['https://127.0.0.1/a.mp4', 'https://localhost/a.mp4', 'https://db.internal/a.mp4', 'http://evil.test/a.mp4', 'https://evil.test:8443/a.mp4']) {
      r = await call('POST', { action: 'generate', model: 'motion', params: { video: bad, image: 'https://x.test/a.png' } });
      assert.equal(r.data.error, bad.startsWith('http:') ? 'invalid_video' : 'video_unreadable', bad);
    }
    assert(!state.evilFetched, 'must not fetch IP/internal/non-https/odd-port hosts');
    r = await call('POST', { action: 'generate', model: 'motion', params: { video: 'https://evil.test/a.mp4', image: 'https://x.test/a.png' } });
    assert.equal(r.data.job.cost, 50, 'public https video is probed'); assert(state.evilFetched);
    state.probeSec = 20;
    r = await call('POST', { action: 'generate', model: 'motion', params: { video: 'https://v3b.fal.media/files/a.mp4', image: 'https://x.test/a.png', follow: 'video' } });
    assert.equal(r.data.job.cost, 200); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(sub.body.character_orientation, 'video'); assert.equal(sub.body.keep_original_sound, true);
    state.probeSec = 61;
    r = await call('POST', { action: 'generate', model: 'dubbing', params: { video: 'https://v3b.fal.media/files/b.mp4', lang: 'ja' } });
    assert.equal(r.data.job.cost, 160); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.equal(sub.body.target_lang, 'ja');
    r = await call('POST', { action: 'generate', model: 'reframe', params: { video: mp4Data(10), aspect: '9:16', resolution: '1080p' } });
    assert.equal(r.data.job.cost, 220);
    r = await call('POST', { action: 'generate', model: 'seedance-ref', params: { prompt: '@Image1 walks', image: 'https://x.test/a.png', image3: 'https://x.test/c.png', duration: 6, resolution: '720p' } });
    assert.equal(r.data.job.cost, 198); sub = calls.filter((c) => c.url.startsWith('https://queue.fal.run/')).pop();
    assert.deepEqual(sub.body.image_urls, ['https://x.test/a.png', 'https://x.test/c.png']);
    r = await call('POST', { action: 'generate', model: 'video-extend', params: { prompt: 'x', video: mp4Data(8) } });
    assert.equal(r.data.job.cost, 140);
    r = await call('GET'); assert.equal(r.data.models.find((m) => m.id === 'motion').mode, 'motion');
  });
  await t('REST API: key auth, models, estimate, generate+wait, jobs, uploads, OpenAPI', async () => {
    state.credits = 1000;
    const api = (m, path, body, key, headers = {}) => call(m, body, key, null, 'functions/v1/studio/api/v1' + path, headers);
    let r = await call('GET', null, null, null, 'functions/v1/studio/openapi.json');
    assert.equal(r.status, 200); assert.equal(r.data.openapi, '3.1.0'); assert(r.data.paths['/generate'].post.operationId === 'generate');
    assert.equal(r.data.servers[0].url, 'https://sb.test/functions/v1/studio/api/v1');
    assert(r.data.paths['/generate'].post.requestBody.content['application/json'].schema.properties.model.enum.includes('seedance-ref'));
    r = await api('GET', '/models', null, null); assert.equal(r.status, 401); assert.equal(r.data.error, 'unauthorized');
    r = await api('GET', '/models', null, 'vs_' + '0'.repeat(40)); assert.equal(r.status, 401);
    const k = (await call('POST', { action: 'apikey-create', name: 'GPT' })).data.key;
    r = await api('GET', '/models?kind=video', null, k); assert(r.data.models.every((m) => m.kind === 'video'));
    const ref = r.data.models.find((m) => m.id === 'seedance-ref'); assert.equal(ref.tab, 'ref'); assert(ref.params.some((p) => p.key === 'image' && p.type === 'image_url' && p.required));
    r = await api('GET', '/credits', null, null, { 'x-api-key': k }); assert.equal(r.data.credits, 1000);
    r = await api('POST', '/estimate', { model: 'seedance-fast', params: { prompt: 'x', duration: 10, resolution: '720p' } }, k); assert.equal(r.data.credits, 330);
    assert.equal(state.credits, 1000, 'estimate is free');
    r = await api('POST', '/estimate', { model: 'motion', params: {} }, k); assert.equal(r.data.credits, null); assert.match(r.data.note, /10 credits\/second/);
    r = await api('POST', '/estimate', { model: 'nope' }, k); assert.equal(r.status, 400); assert.equal(r.data.error, 'unknown_model');
    r = await api('POST', '/generate', { model: 'flux-schnell', params: { prompt: 'dog' }, wait: 20 }, k);
    assert.equal(r.status, 200); assert.equal(r.data.job.status, 'COMPLETED'); assert(r.data.job.output_url); assert.equal(r.data.balance, 999);
    const id = r.data.job.id;
    r = await api('GET', '/jobs/' + id, null, k); assert.equal(r.data.job.id, id);
    r = await api('GET', '/jobs?limit=5', null, k); assert(r.data.jobs.some((j) => j.id === id));
    r = await api('POST', '/generate', { model: 'flux-schnell', params: {} }, k); assert.equal(r.status, 400); assert.equal(r.data.error, 'missing_prompt');
    r = await api('POST', '/generate', 'not json', k); assert.equal(r.data.error, 'invalid_json');
    state.credits = 0; r = await api('POST', '/generate', { model: 'flux-dev', params: { prompt: 'x' } }, k);
    assert.equal(r.status, 402); assert.match(r.data.message, /Top up/);
    r = await api('POST', '/uploads', { data: mp4Data(3) }, k); assert.match(r.data.url, /^https:\/\/sb\.test\/storage\/v1\/object\/public\/studio-outputs\/uploads\/user-1\/[0-9a-f-]+\.mp4$/);
    assert.equal(state.uploads.pop().type, 'video/mp4');
    r = await api('POST', '/uploads', { url: 'https://127.0.0.1/x.png' }, k); assert.equal(r.data.error, 'invalid_url');
    r = await api('POST', '/uploads', { data: 'data:text/html;base64,PGgxPg==' }, k); assert.equal(r.data.error, 'unsupported_type');
    r = await api('GET', '/nope', null, k); assert.equal(r.status, 404);
    state.redirectTo = 'https://127.0.0.1/secret.mp4';
    r = await api('POST', '/uploads', { url: 'https://redir.test/a.mp4' }, k); assert.equal(r.data.error, 'fetch_failed', 'redirect to internal host is rejected');
    assert(!state.internalFetched, 'internal host is never contacted');
    state.redirectTo = 'https://evil.test/ok.mp4';
    r = await api('POST', '/uploads', { url: 'https://redir.test/a.mp4' }, k); assert.match(r.data.url || '', /\.mp4$/, 'public redirect is followed');
    state.redirectTo = null;
    r = await api('POST', '/uploads', { url: 'https://big.test/huge.mp4' }, k); assert.equal(r.data.error, 'too_large', 'endless body without length is cut off');
    assert(state.bigChunks <= 60, 'stops reading after the size cap: ' + state.bigChunks);
  });
  await t('MCP: plan_story and make_comic (story + every panel in one call, same style and character)', async () => {
    state.credits = 100; state.falStatus = 'COMPLETED'; state.planOut = null;
    const k = (await call('POST', { action: 'apikey-create', name: 'Agent' })).data.key;
    const mcp = (name, args) => call('POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, null, 'functions/v1/studio/mcp/' + k);
    let r = await mcp('plan_story', { kind: 'shorts', topic: 'night shift', scenes: 3, lang: 'ko' });
    assert.equal(r.data.result.structuredContent.plan.scenes.length, 3); assert.equal(state.credits, 99);
    const before = calls.length;
    r = await mcp('make_comic', { topic: 'a cat visits a night store', panels: 2, style: 'manga', character: 'a clerk with round glasses' });
    const out = r.data.result.structuredContent; assert(!r.data.result.isError, r.data.result.content[0].text);
    assert.equal(out.panels.length, 2); assert(out.panels.every((x) => x.status === 'COMPLETED' && x.image_url && x.line));
    assert.match(r.data.result.content[0].text, /2\/2 panels ready/);
    const subs = calls.slice(before).filter((c) => c.url.startsWith('https://queue.fal.run/') && c.method === 'POST');
    assert.equal(subs.length, 2); assert(subs.every((c) => /screentone/.test(c.body.prompt) && /Main character: a clerk with round glasses/.test(c.body.prompt) && /no speech bubbles/.test(c.body.prompt)));
    assert.equal(state.credits, 99 - 1 - 8);
    state.credits = 5; r = await mcp('make_comic', { topic: 'x', panels: 4 });
    assert.equal(r.data.result.isError, true); assert.match(r.data.result.content[0].text, /needs about 17 credits/);
  });
  await t('MCP: key in URL (Claude.ai / ChatGPT connectors), estimate + upload tools', async () => {
    state.credits = 100;
    const k = (await call('POST', { action: 'apikey-create', name: 'Claude' })).data.key;
    const mcp = (msg, path) => call('POST', { jsonrpc: '2.0', id: 1, ...msg }, null, null, 'functions/v1/studio/mcp' + path);
    let r = await mcp({ method: 'tools/list' }, '/' + k);
    assert.deepEqual(r.data.result.tools.map((x) => x.name), ['list_models', 'get_credits', 'estimate_cost', 'generate', 'get_job', 'list_jobs', 'plan_story', 'make_comic', 'upload_media']);
    assert.equal(r.data.result.tools.find((x) => x.name === 'list_models').annotations.readOnlyHint, true);
    r = await mcp({ method: 'tools/list' }, '/vs_' + 'f'.repeat(40)); assert.equal(r.status, 401);
    r = await call('POST', { jsonrpc: '2.0', id: 9, method: 'tools/list' }, 'some-oauth-token', null, 'functions/v1/studio/mcp/' + k);
    assert.equal(r.status, 200, 'URL key wins over a foreign bearer token');
    r = await mcp({ method: 'tools/list' }, ''); assert.equal(r.status, 401);
    r = await mcp({ method: 'tools/call', params: { name: 'estimate_cost', arguments: { model: 'veo', params: { prompt: 'x', duration: 8 } } } }, '/' + k);
    assert.equal(r.data.result.structuredContent.credits, 160);
    r = await mcp({ method: 'tools/call', params: { name: 'upload_media', arguments: { url: 'https://v3b.fal.media/files/z.mp4' } } }, '/' + k);
    assert.match(r.data.result.structuredContent.url, /uploads\/user-1\//);
    r = await mcp({ method: 'tools/call', params: { name: 'generate', arguments: { model: 'veo', params: { prompt: 'x', duration: 8 } } } }, '/' + k);
    assert.equal(r.data.result.isError, true); assert.match(r.data.result.content[0].text, /insufficient_credits: Not enough credits/);
    r = await mcp({ method: 'tools/call', params: { name: 'get_job', arguments: { id: 'x' } } }, '/' + k); assert.equal(r.data.result.isError, true);
    const f0 = globalThis.fetch, ce = console.error; console.error = () => {};
    globalThis.fetch = async (u, i) => String(u).startsWith('https://sb.test/rest/v1/studio_jobs') ? new Response('{"message":"internal schema detail"}', { status: 500 }) : f0(u, i);
    try { r = await mcp({ method: 'tools/call', params: { name: 'get_job', arguments: { id: '00000000-0000-4000-8000-000000000000' } } }, '/' + k); }
    finally { globalThis.fetch = f0; console.error = ce; }
    assert.equal(r.data.result.isError, true); assert.equal(r.data.result.content[0].text, 'Error: unavailable', 'db error text is not sent to clients');
    r = await call('GET', null, null, null, 'functions/v1/studio/mcp/' + k); assert.equal(r.status, 405);
    let last; for (let i = 0; i < 31; i++) last = await mcp({ method: 'tools/call', params: { name: 'upload_media', arguments: { url: 'https://v3b.fal.media/files/z.mp4' } } }, '/' + k);
    assert.equal(last.data.result.isError, true); assert.match(last.data.result.content[0].text, /rate_limited/, 'uploads are capped per minute');
  });
  await t('concurrency cap: free users 2 running jobs, paying users 4', async () => {
    state.credits = 10000; state.countRunning = true;
    const go = () => call('POST', { action: 'generate', model: 'flux-schnell', params: { prompt: 'x' } });
    assert.equal((await go()).status, 200); assert.equal((await go()).status, 200);
    let r = await go(); assert.equal(r.status, 429); assert.equal(r.data.error, 'too_many_running'); assert.equal(r.data.cap, 2);
    assert.equal(state.credits, 10000 - 2, 'blocked request must not spend');
    state.paying = true; assert.equal((await go()).status, 200);
  });
  await import(bundle('studio-pay') + '?pay');
  await t('pay GET lists methods, packages and plans', async () => {
    const r = await call('GET');
    assert.deepEqual(r.data.methods, { paypal: true, toss: true, stripe: true });
    assert.equal(r.data.packages[0].price.KRW, '8900'); assert(r.data.plans.length >= 2);
    assert.equal(r.data.tossClientKey, 'test_ck');
  });
  await t('paypal create → capture grants once', async () => {
    let r = await call('POST', { action: 'create', packageId: 'creator' }); assert.equal(r.data.orderId, 'ORDER123');
    r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.data.ok, true); assert.equal(state.credits, 1050);
    r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.data.already, true); assert.equal(state.credits, 1050);
  });
  await t('paypal one-time: first order registers the payment webhook once (with CAPTURE.COMPLETED); an existing hook is found and its events updated', async () => {
    await call('POST', { action: 'paypal-create', packageId: 'starter' });
    assert.equal(state.ppHooks, 1); assert.equal(state.hookBody.url, 'https://sb.test/functions/v1/studio-pay?webhook=paypal');
    assert(state.hookBody.event_types.some((e) => e.name === 'PAYMENT.CAPTURE.COMPLETED') && state.hookBody.event_types.some((e) => e.name === 'PAYMENT.CAPTURE.REFUNDED'));
    assert.equal(state.settings['paypal:sandbox:webhook:v2'], 'WH-1');
    await call('POST', { action: 'paypal-create', packageId: 'starter' }); assert.equal(state.ppHooks, 1, 'not registered twice');
    state.settings = {}; state.ppHookExists = true;
    await call('POST', { action: 'paypal-create', packageId: 'starter' });
    assert.equal(state.ppHookPatch.url, 'https://api-m.sandbox.paypal.com/v1/notifications/webhooks/WH-OLD');
    assert(state.ppHookPatch.body[0].value.some((e) => e.name === 'PAYMENT.CAPTURE.COMPLETED')); assert.equal(state.settings['paypal:sandbox:webhook:v2'], 'WH-OLD');
  });
  await t('paypal one-time: capture done at PayPal but the buyer never came back → CAPTURE.COMPLETED webhook grants once; wrong owner/amount, unknown or refunded orders grant nothing', async () => {
    await call('POST', { action: 'paypal-create', packageId: 'starter' });
    const ok = (o = {}) => ({ id: 'ORDER123', status: 'COMPLETED', purchase_units: [{ custom_id: 'user-1', payments: { captures: [{ status: 'COMPLETED', amount: { value: state.payments.ORDER123.amount, currency_code: 'USD' } }] } }], ...o });
    const ev = (oid = 'ORDER123') => ({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP1', supplementary_data: { related_ids: { order_id: oid } } } });
    state.ppOrderGet = ok({ purchase_units: [{ custom_id: 'user-2', payments: { captures: [{ status: 'COMPLETED', amount: { value: state.payments.ORDER123.amount, currency_code: 'USD' } }] } }] });
    await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 50, 'other owner');
    state.ppOrderGet = ok({ purchase_units: [{ custom_id: 'user-1', payments: { captures: [{ status: 'COMPLETED', amount: { value: '0.01', currency_code: 'USD' } }] } }] });
    await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 50, 'wrong amount');
    state.ppOrderGet = ok({ status: 'APPROVED' });
    await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 50, 'not completed');
    const before = calls.length; await call('POST', ev('NOSUCHORDER1'), null, null, '?webhook=paypal', PP_SIG());
    assert.equal(state.credits, 50); assert(!calls.slice(before).some((c) => c.url.includes('/v2/checkout/orders/')), 'unknown order: no PayPal lookup');
    state.ppOrderGet = ok();
    let r = await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(r.status, 200); assert.equal(state.credits, 350);
    await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 350, 'repeat webhook');
    r = await call('POST', { action: 'paypal-capture', orderId: 'ORDER123' }); assert.equal(r.data.already, true); assert.equal(state.credits, 350, 'buyer returns later');
    state.payments.ORDER123.status = 'REFUNDED'; await call('POST', ev(), null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 350, 'refunded stays refunded');
  });
  await t('paypal webhook: without PAYPAL_WEBHOOK_ID the auto-registered id is used to verify; with neither it is refused', async () => {
    delete ENV.PAYPAL_WEBHOOK_ID;
    try {
      const ev = { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: '5TY05013RG002845M' } };
      let r = await call('POST', ev, null, null, '?webhook=paypal', PP_SIG()); assert.equal(r.status, 503);
      state.settings = { 'paypal:sandbox:webhook:v2': 'WH-TEST' };
      r = await call('POST', ev, null, null, '?webhook=paypal', PP_SIG()); assert.equal(r.status, 200);
      assert.equal(calls.filter((c) => c.url.includes('verify-webhook-signature')).pop().body.webhook_id, 'WH-TEST');
    } finally { ENV.PAYPAL_WEBHOOK_ID = 'WH-TEST'; }
  });
  await t('paypal incomplete capture grants nothing', async () => {
    await call('POST', { action: 'paypal-create', packageId: 'starter' }); state.ppStatus = 'PENDING';
    const r = await call('POST', { action: 'paypal-capture', orderId: 'ORDER123' }); assert.equal(r.status, 402); assert.equal(state.credits, 50);
  });
  await t('paypal subscription: plan auto-created once, confirm grants each payment once', async () => {
    let r = await call('POST', { action: 'paypal-sub-plan', planId: 'monthly-basic' });
    assert.equal(r.data.paypalPlanId, 'P-PLAN1'); assert.equal(r.data.customId, 'user-1');
    assert.equal(state.lastPlan.billing_cycles[0].pricing_scheme.fixed_price.value, '12.00');
    assert.equal(state.lastPlan.name, 'Rhema 700 credits / month');
    assert.equal(state.hookBody.url, 'https://sb.test/functions/v1/studio-pay?webhook=paypal');
    r = await call('POST', { action: 'paypal-sub-plan', planId: 'monthly-basic' });
    assert.equal(r.data.paypalPlanId, 'P-PLAN1'); assert.equal(state.ppProducts, 1); assert.equal(state.ppPlans, 1); assert.equal(state.ppHooks, 1);
    state.ppTx = [];   // ACTIVE지만 아직 완료된 거래가 없으면 settled=false, 크레딧 0
    r = await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUB1AB' });
    assert.equal(r.data.ok, true); assert.equal(r.data.settled, false); assert.equal(r.data.credits, 0); assert.equal(state.credits, 50);
    state.ppTx = [{ id: '8DE73622N1745201Y', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '12.00', currency_code: 'USD' } } }];
    r = await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUB1AB' });
    assert.equal(r.data.ok, true); assert.equal(r.data.settled, true); assert.equal(r.data.credits, 700); assert.equal(state.credits, 750); assert.equal(state.subs['I-SUB1AB'].provider, 'paypal');
    await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUB1AB' }); assert.equal(state.credits, 750);
    // 다음 달: 웹훅은 판매 ID만 믿고 PayPal에 다시 확인
    state.ppTx.push({ id: '5TY05013RG002845M', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '12.00', currency_code: 'USD' } } });
    r = await call('POST', { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: '5TY05013RG002845M', amount: { total: '9999' } } }, null, null, '?webhook=paypal', PP_SIG());
    assert.equal(r.status, 200); assert.equal(state.credits, 1450);
    await call('POST', { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: '5TY05013RG002845M' } }, null, null, '?webhook=paypal', PP_SIG()); assert.equal(state.credits, 1450);
    r = await call('POST', { action: 'paypal-sub-cancel' }); assert.equal(r.data.ok, true); assert(state.ppCanceled); assert.equal(state.subs['I-SUB1AB'].status, 'canceled');
  });
  await t('paypal yearly plan: YEAR billing cycle, full year of credits per payment', async () => {
    let r = await call('POST', { action: 'paypal-sub-plan', planId: 'yearly-pro' });
    assert.equal(state.lastPlan.billing_cycles[0].frequency.interval_unit, 'YEAR');
    assert.equal(state.lastPlan.billing_cycles[0].pricing_scheme.fixed_price.value, '336.00');
    assert.equal(state.lastPlan.name, 'Rhema 21400 credits / year');
    state.ppPlanId = r.data.paypalPlanId;
    state.ppTx = [{ id: '7YR00000000000001', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '336.00', currency_code: 'USD' } } }];
    r = await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUBYEAR1' });
    assert.equal(r.data.ok, true); assert.equal(state.credits, 50 + 21400);
    r = await call('GET'); const y = r.data.plans.filter((p) => p.interval === 'year');
    assert.equal(y.length, 2); assert(r.data.plans.every((p) => ['month', 'year'].includes(p.interval)));
  });
  await t('paypal subscription: another user\'s subscription is rejected, underpaid tx ignored', async () => {
    await call('POST', { action: 'paypal-sub-plan', planId: 'monthly-basic' });
    state.ppSubUser = 'someone-else';
    let r = await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUB1AB' }); assert.equal(r.status, 404); assert.equal(state.credits, 50);
    state.ppSubUser = 'user-1'; state.ppTx = [{ id: '9AA00000000000001', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '0.01', currency_code: 'USD' } } }];
    r = await call('POST', { action: 'paypal-sub-confirm', subscriptionId: 'I-SUB1AB' }); assert.equal(state.credits, 50);
  });
  await t('toss: create → confirm checks amount and grants once', async () => {
    const c = await call('POST', { action: 'toss-create', packageId: 'starter' });
    assert.match(c.data.orderId, /^vs[0-9a-f]{32}$/); assert.equal(c.data.amount, 8900);
    let r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 100 });
    assert.equal(r.data.error, 'amount_mismatch'); assert.equal(state.credits, 50);
    r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.data.ok, true); assert.equal(state.credits, 350);
    r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.data.already, true); assert.equal(state.credits, 350);
  });
  await t('paypal webhook: bad/missing signature rejected, no webhook id → refused, capture flow unaffected', async () => {
    await call('POST', { action: 'paypal-sub-plan', planId: 'monthly-basic' });
    state.ppTx = [{ id: '5TY05013RG002845M', status: 'COMPLETED', amount_with_breakdown: { gross_amount: { value: '12.00', currency_code: 'USD' } } }];
    const ev = { event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: '5TY05013RG002845M' } };
    let r = await call('POST', ev, null, null, '?webhook=paypal', PP_SIG('forged'));
    assert.equal(r.status, 400); assert.equal(r.data.error, 'bad_signature'); assert.equal(state.credits, 50);
    r = await call('POST', ev, null, null, '?webhook=paypal');   // 서명 헤더 없음 → PayPal에 묻지도 않고 거부
    assert.equal(r.status, 400); assert.equal(state.ppVerify, 1); assert.equal(state.credits, 50);
    r = await call('POST', 'not json', null, null, '?webhook=paypal', PP_SIG()); assert.equal(r.status, 400);
    assert(!calls.some((c) => c.url.includes('/v1/payments/sale/')), 'unverified events must not trigger lookups');
    delete ENV.PAYPAL_WEBHOOK_ID; delete state.settings['paypal:sandbox:webhook:v2'];   // 비밀값도, 자동 등록된 ID도 없음
    try {
      r = await call('POST', ev, null, null, '?webhook=paypal', PP_SIG());
      assert.equal(r.status, 503); assert.equal(state.credits, 50);
      // 웹훅 ID가 없어도 결제 완료 후 캡처(사용자 요청)는 그대로 동작
      await call('POST', { action: 'create', packageId: 'creator' });
      r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.data.ok, true); assert.equal(state.credits, 1050);
    } finally { ENV.PAYPAL_WEBHOOK_ID = 'WH-TEST'; }
    r = await call('POST', ev, null, null, '?webhook=paypal', PP_SIG()); assert.equal(r.status, 200); assert.equal(state.credits, 1750);
    assert.equal(calls.filter((c) => c.url.includes('verify-webhook-signature')).pop().body.webhook_event.resource.id, '5TY05013RG002845M');
  });
  await t('toss cancel webhook: revokes once after API re-check, duplicates ignored, shortfall recorded', async () => {
    const c = await call('POST', { action: 'toss-create', packageId: 'starter' }); const oid = c.data.orderId;
    await call('POST', { action: 'toss-confirm', orderId: oid, paymentKey: 'tgen_abcdefghij', amount: 8900 }); assert.equal(state.credits, 350);
    const hook = (o = oid, status = 'CANCELED') => call('POST', { eventType: 'PAYMENT_STATUS_CHANGED', data: { orderId: o, status, paymentKey: 'tgen_abcdefghij' } }, null, null, '?webhook=toss');
    // 본문이 CANCELED 라고 해도 토스 API가 DONE 이면 회수하지 않는다
    let r = await hook(); assert.equal(r.status, 200); assert.equal(state.credits, 350); assert.equal(state.payments[oid].status, 'COMPLETED');
    state.tossLookup = 'CANCELED';
    r = await hook(); assert.equal(r.status, 200); assert.equal(state.credits, 50); assert.equal(state.payments[oid].status, 'REFUNDED');
    assert.equal(state.payments[oid].revoke_shortfall, 0);
    const lookups = state.tossLookups;
    r = await hook(); assert.equal(r.status, 200); assert.equal(state.credits, 50, 'duplicate webhook must not revoke twice');
    assert.equal(state.tossLookups, lookups, 'already refunded: no provider lookup');
    assert.equal(calls.filter((x) => x.url.endsWith('/rpc/studio_revoke_payment')).length, 1);
    // 부분 취소는 자동 회수하지 않는다 (운영자 검토)
    const c2 = await call('POST', { action: 'toss-create', packageId: 'starter' });
    await call('POST', { action: 'toss-confirm', orderId: c2.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    state.credits = 100; state.tossLookup = 'PARTIAL_CANCELED';
    const before = calls.filter((x) => x.url.endsWith('/rpc/studio_revoke_payment')).length;
    await hook(c2.data.orderId, 'PARTIAL_CANCELED');
    assert.equal(state.credits, 100, 'partial cancel must not revoke'); assert.equal(state.payments[c2.data.orderId].status, 'COMPLETED');
    assert.equal(calls.filter((x) => x.url.endsWith('/rpc/studio_revoke_payment')).length, before);
    // 이미 써 버린 경우: 전체 취소는 0 아래로 내리지 않고 부족분 기록
    state.tossLookup = 'CANCELED';
    await hook(c2.data.orderId); await hook(c2.data.orderId);
    assert.equal(state.credits, 0); assert.equal(state.payments[c2.data.orderId].revoke_shortfall, 200);
    assert.equal(calls.filter((x) => x.url.endsWith('/rpc/studio_revoke_payment')).pop().body.p_reason, 'toss_canceled');
    // 모르는·형식이 틀린 주문은 무시
    r = await hook('vs' + '0'.repeat(32)); assert.equal(r.status, 200); r = await hook('../../x'); assert.equal(r.status, 200);
    assert.equal(state.credits, 0);
  });
  await t('toss: approval response lost → retry looks the payment up and grants exactly once', async () => {
    const c = await call('POST', { action: 'toss-create', packageId: 'starter' }); state.tossDrop = 1;
    let r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.data.ok, true); assert.equal(state.credits, 350); assert.equal(state.tossGets, 1);
    state.tossAlready = true;   // 같은 주문을 다시 눌러도
    r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.data.already, true); assert.equal(state.credits, 350);
  });
  await t('toss: "already processed" on a fresh retry is recovered by lookup; lookup down → 503 and no grant until it is back', async () => {
    const c = await call('POST', { action: 'toss-create', packageId: 'starter' });
    state.tossAlready = true; state.tossGetDown = true; state.tossPay = { status: 'DONE', totalAmount: 8900, orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', currency: 'KRW' };
    let r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.status, 503); assert.equal(r.data.error, 'unavailable'); assert.equal(state.credits, 50);
    state.tossGetDown = false;
    r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.data.ok, true); assert.equal(state.credits, 350);
  });
  await t('toss: lookup with a different amount, order or key grants nothing', async () => {
    for (const bad of [{ totalAmount: 100 }, { orderId: 'vs' + 'f'.repeat(32) }, { paymentKey: 'tgen_otherkey123' }, { currency: 'USD' }, { status: 'CANCELED' }]) {
      reset();
      const c = await call('POST', { action: 'toss-create', packageId: 'starter' }); state.tossAlready = true;
      state.tossPay = { status: 'DONE', totalAmount: 8900, orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', currency: 'KRW', ...bad };
      const r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
      assert.equal(r.status, 402, JSON.stringify(bad)); assert.equal(state.credits, 50);
    }
  });
  await t('toss: provider not DONE grants nothing', async () => {
    const c = await call('POST', { action: 'toss-create', packageId: 'starter' }); state.tossStatus = 'ABORTED';
    const r = await call('POST', { action: 'toss-confirm', orderId: c.data.orderId, paymentKey: 'tgen_abcdefghij', amount: 8900 });
    assert.equal(r.status, 402); assert.equal(state.credits, 50);
  });
  await t('stripe checkout: JPY one-time and USD subscription params', async () => {
    let r = await call('POST', { action: 'stripe-checkout', packageId: 'creator', currency: 'JPY', lang: 'ja' });
    assert.equal(r.data.url, 'https://checkout.stripe.com/c/pay/cs_test');
    assert.equal(state.lastStripe.get('line_items[0][price_data][unit_amount]'), '2800');
    assert.equal(state.lastStripe.get('line_items[0][price_data][currency]'), 'jpy');
    assert.equal(state.lastStripe.get('mode'), 'payment'); assert.equal(state.lastStripe.get('locale'), 'ja');
    assert(state.lastStripe.get('success_url').startsWith('http://localhost:8000/studio/?lang=ja#/credits?stripe='));
    r = await call('POST', { action: 'stripe-checkout', planId: 'monthly-pro', currency: 'USD', lang: 'en' });
    assert.equal(state.lastStripe.get('mode'), 'subscription');
    assert.equal(state.lastStripe.get('line_items[0][price_data][unit_amount]'), '3500');
    assert.equal(state.lastStripe.get('line_items[0][price_data][recurring][interval]'), 'month');
    assert.equal(state.lastStripe.get('subscription_data[metadata][plan]'), 'monthly-pro');
    for (const lang of ['zh', 'es']) {   // 결제 뒤 같은 화면 언어로 돌아온다
      await call('POST', { action: 'stripe-checkout', packageId: 'starter', currency: 'USD', lang });
      assert.equal(state.lastStripe.get('locale'), lang); assert.match(state.lastStripe.get('success_url'), new RegExp('\\?lang=' + lang + '#'));
    }
    await call('POST', { action: 'stripe-checkout', packageId: 'starter', currency: 'USD', lang: 'xx' });
    assert.equal(state.lastStripe.get('locale'), 'en');
  });
  await t('stripe confirm on return grants once, rejects other users', async () => {
    state.stripeSession = { id: 'cs_test_abcdefghijk', mode: 'payment', payment_status: 'paid', client_reference_id: 'user-1', amount_total: 1500, currency: 'usd', metadata: { package: 'creator', credits: '1000' } };
    let r = await call('POST', { action: 'stripe-confirm', sessionId: 'cs_test_abcdefghijk' });
    assert.equal(r.data.ok, true); assert.equal(state.credits, 1050); assert.equal(state.payments.cs_test_abcdefghijk.amount, '15.00');
    r = await call('POST', { action: 'stripe-confirm', sessionId: 'cs_test_abcdefghijk' }); assert.equal(state.credits, 1050);
    state.stripeSession.client_reference_id = 'someone-else';
    r = await call('POST', { action: 'stripe-confirm', sessionId: 'cs_test_abcdefghijk' }); assert.equal(r.status, 404);
  });
  function signed(obj, secret = 'whsec_test', ts = Math.floor(Date.now() / 1000)) {
    const payload = JSON.stringify(obj);
    const sig = nodeCrypto.createHmac('sha256', secret).update(ts + '.' + payload).digest('hex');
    return { payload, header: 't=' + ts + ',v1=' + sig };
  }
  await t('stripe webhook: bad or stale signature rejected', async () => {
    const ev = { type: 'checkout.session.completed', data: { object: { id: 'cs_x', mode: 'payment', payment_status: 'paid', client_reference_id: 'user-1', amount_total: 500, currency: 'usd', metadata: { package: 'starter', credits: '300' } } } };
    let s = signed(ev, 'wrong');
    let r = await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header }); assert.equal(r.status, 400);
    s = signed(ev, 'whsec_test', Math.floor(Date.now() / 1000) - 3600);
    r = await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header }); assert.equal(r.status, 400);
    assert.equal(state.credits, 50);
  });
  await t('stripe webhook: one-time payment + subscription renewals grant credits once each', async () => {
    let s = signed({ type: 'checkout.session.completed', data: { object: { id: 'cs_once', mode: 'payment', payment_status: 'paid', client_reference_id: 'user-1', amount_total: 500, currency: 'usd', metadata: { package: 'starter', credits: '300' } } } });
    let r = await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header });
    assert.equal(r.status, 200); assert.equal(state.credits, 350);
    await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header }); assert.equal(state.credits, 350);
    s = signed({ type: 'checkout.session.completed', data: { object: { id: 'cs_sub', mode: 'subscription', subscription: 'sub_1', customer: 'cus_1', client_reference_id: 'user-1', metadata: { plan: 'monthly-basic' } } } });
    await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header });
    assert.equal(state.subs.sub_1.plan_id, 'monthly-basic');
    for (const inv of ['in_1', 'in_1', 'in_2']) {
      s = signed({ type: 'invoice.paid', data: { object: { id: inv, subscription: 'sub_1', amount_paid: 900, currency: 'usd', lines: { data: [{ period: { end: 1800000000 } }] } } } });
      await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header });
    }
    assert.equal(state.credits, 350 + 700 * 2);
    s = signed({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } });
    await call('POST', s.payload, null, null, '?webhook=stripe', { 'stripe-signature': s.header });
    assert.equal(state.subs.sub_1.status, 'canceled');
  });
  await import(bundle('studio') + '?priv');   // 새 모듈 = 분당 호출 한도 초기화
  // ── 고객 결과물 비공개 보관 (STUDIO_PRIVATE_MEDIA=1)
  await t('private media: result goes to the private bucket, owner gets a 1h signed URL, no provider URL in the response', async () => {
    ENV.STUDIO_PRIVATE_MEDIA = '1'; state.credits = 500;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    const j = r.data.jobs[0], id = g.data.job.id;
    assert.equal(j.status, 'COMPLETED');
    assert.equal(state.jobs[id].output.path, 'user-1/' + id + '.mp4'); assert.equal(state.jobs[id].output.url, undefined);
    assert.equal(j.output.url, 'https://sb.test/storage/v1/object/sign/studio-private/user-1/' + id + '.mp4?token=t3600');
    assert(!JSON.stringify(r.data).includes('fal.media'), 'provider URL never returned');
    assert.equal(state.uploads.length, 0, 'nothing written to the public bucket');
    const m = await call('POST', { action: 'media', ids: [id] });
    assert.match(m.data.urls[id], /sign\/studio-private\/user-1\//);
  });
  await t('private media: another user cannot get a signed URL for my job', async () => {
    ENV.STUDIO_PRIVATE_MEDIA = '1'; state.credits = 500;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    await call('POST', { action: 'status', ids: [g.data.job.id] });
    const n = (state.signs || []).length;
    const m = await call('POST', { action: 'media', ids: [g.data.job.id] }, 'other');
    assert.deepEqual(m.data.urls, {}); assert.equal((state.signs || []).length, n);
    const s = await call('POST', { action: 'status', ids: [g.data.job.id] }, 'other'); assert.deepEqual(s.data.jobs, []);
  });
  await t('private media: storage failure leaves no public link, a later media call retries and recovers', async () => {
    ENV.STUDIO_PRIVATE_MEDIA = '1'; state.credits = 500; state.privFail = true;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    const j = r.data.jobs[0];
    assert.equal(j.status, 'COMPLETED'); assert.equal(j.output.url, undefined); assert.equal(j.output.error, 'storage_failed');
    assert(!JSON.stringify(r.data).includes('fal.media'));
    state.privFail = false;
    const m = await call('POST', { action: 'media', ids: [g.data.job.id] });
    assert.match(m.data.urls[g.data.job.id], /sign\/studio-private\//); assert.equal(state.jobs[g.data.job.id].output.path, 'user-1/' + g.data.job.id + '.mp4');
  });
  await t('private media: share link gives a 10-minute URL, turning sharing off stops new URLs', async () => {
    ENV.STUDIO_PRIVATE_MEDIA = '1'; state.credits = 500;
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    await call('POST', { action: 'status', ids: [g.data.job.id] });
    Object.assign(state.jobs[g.data.job.id], { share_id: 'abcDEF1234', shared_at: new Date().toISOString() });
    let r = await call('GET', null, null, ORIGIN, '?share=abcDEF1234');
    assert.equal(r.status, 200); assert.match(r.data.url, /token=t600$/);
    state.jobs[g.data.job.id].shared_at = null;
    r = await call('GET', null, null, ORIGIN, '?share=abcDEF1234'); assert.equal(r.status, 404); assert.equal(r.data.url, undefined);
    r = await call('GET', null, null, ORIGIN, '?share=../../x'); assert.equal(r.status, 404);
  });
  await t('private media: uploads are private with a 6h signed URL; flag off keeps the old public bucket', async () => {
    ENV.STUDIO_PRIVATE_MEDIA = '1';
    let r = await call('POST', { action: 'upload', data: 'data:image/png;base64,iVBORw0KGgo=' });
    assert.equal(r.status, 200); assert.match(r.data.path, /^uploads\/user-1\//); assert.match(r.data.url, /studio-private.*token=t21600$/);
    delete ENV.STUDIO_PRIVATE_MEDIA;
    r = await call('POST', { action: 'upload', data: 'data:image/png;base64,iVBORw0KGgo=' });
    assert.match(r.data.url, /\/object\/public\/studio-outputs\/uploads\/user-1\//);
  });
  await t('owner console: only the admin whose id is the owner id gets the funnel; days limited to 1/7/30', async () => {
    let r = await call('POST', { action: 'admin-owner-funnel', days: 7 }); assert.equal(r.status, 403, 'not admin');
    state.admins.add('boss@x.test');
    r = await call('POST', { action: 'admin-owner-funnel', days: 7 }); assert.equal(r.status, 403, 'owner id not set');
    ENV.STUDIO_OWNER_USER_ID = 'user-2';
    r = await call('POST', { action: 'admin-owner-funnel', days: 7 }); assert.equal(r.status, 403, 'admin but not owner');
    ENV.STUDIO_OWNER_USER_ID = 'user-1';
    r = await call('POST', { action: 'admin-owner-funnel', days: 30 }); assert.equal(r.status, 200); assert.equal(r.data.funnel.days, 30);
    r = await call('POST', { action: 'admin-owner-funnel', days: 999 }); assert.equal(r.data.funnel.days, 7);
    r = await call('POST', { action: 'admin-owner-funnel', days: 7 }, 'unconfirmed'); assert.equal(r.status, 403, 'unconfirmed email');
    delete ENV.STUDIO_OWNER_USER_ID;
  });
  delete ENV.STUDIO_PRIVATE_MEDIA;
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
