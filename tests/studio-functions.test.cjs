// 실제 edge function 코드를 가짜 Supabase·fal·PayPal 위에서 돌려 흐름을 검증한다.
// 실행: node tests/studio-functions.test.cjs   (esbuild는 npx로 받음)
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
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
  PAYPAL_CLIENT_ID: 'pp-id', PAYPAL_SECRET: 'pp-secret' };
let handler = null;
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; } };

// 가짜 백엔드
let state, calls;
function reset() { state = { credits: 50, jobs: {}, payments: {}, refunded: new Set(), falStatus: 'COMPLETED', falOk: true, ppStatus: 'COMPLETED' }; calls = []; }
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const method = init.method || 'GET'; const body = init.body && typeof init.body === 'string' && init.body[0] === '{' ? JSON.parse(init.body) : init.body;
  calls.push({ url, method, body });
  if (url === 'https://sb.test/auth/v1/user') return init.headers.Authorization === 'Bearer good' ? J({ id: 'user-1' }) : J({}, 401);
  if (url.startsWith('https://sb.test/rest/v1/rpc/studio_spend')) {
    if (state.credits < body.p_amount) return J(-1); state.credits -= body.p_amount; return J(state.credits);
  }
  if (url.startsWith('https://sb.test/rest/v1/rpc/studio_refund_job')) {
    const j = state.jobs[body.p_job]; if (!j || state.refunded.has(j.id)) return J(null);
    state.refunded.add(j.id); state.credits += j.cost; return J(state.credits);
  }
  if (url.startsWith('https://sb.test/rest/v1/rpc/studio_complete_payment')) {
    const p = state.payments[body.p_order]; if (p.status === 'COMPLETED') return J(null); p.status = 'COMPLETED'; state.credits += p.credits; return J(state.credits);
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_jobs')) {
    const id = (url.match(/id=eq\.([0-9a-f-]+)/) || [])[1];
    if (method === 'POST') { const j = { id: crypto.randomUUID(), refunded: false, created_at: new Date().toISOString(), ...body }; state.jobs[j.id] = j; return J([j], 201); }
    if (method === 'PATCH') { const j = state.jobs[id]; if (!j) return J([]); Object.assign(j, body); return J([j]); }
    if (method === 'DELETE') { delete state.jobs[id]; return new Response(null, { status: 204 }); }
    const ids = (url.match(/id=in\.\(([^)]*)\)/) || [])[1].split(','); return J(ids.map((i) => state.jobs[i]).filter(Boolean));
  }
  if (url.startsWith('https://sb.test/rest/v1/studio_payments')) {
    if (method === 'POST') { state.payments[body.order_id] = { ...body, status: 'CREATED' }; return J('', 201); }
    const oid = url.match(/order_id=eq\.([A-Z0-9]+)/)[1]; return J(state.payments[oid] ? [state.payments[oid]] : []);
  }
  if (url.startsWith('https://queue.fal.run/')) {
    if (method === 'POST') return state.falOk ? J({ request_id: 'r1', status_url: 'https://queue.fal.run/x/requests/r1/status', response_url: 'https://queue.fal.run/x/requests/r1' }) : J({ detail: 'bad' }, 422);
    if (url.includes('/status')) return J({ status: state.falStatus });
    return J({ video: { url: 'https://v.fal.media/out.mp4' } });
  }
  if (url.includes('paypal.com/v1/oauth2/token')) return J({ access_token: 'pp' });
  if (url.includes('paypal.com/v2/checkout/orders') && url.endsWith('/capture')) {
    const p = Object.values(state.payments)[0];
    return J({ status: state.ppStatus, purchase_units: [{ payments: { captures: [{ status: state.ppStatus, amount: { value: p.amount, currency_code: 'USD' } }] } }] });
  }
  if (url.includes('paypal.com/v2/checkout/orders')) return J({ id: 'ORDER123' });
  throw new Error('unexpected fetch ' + method + ' ' + url);
};

const ORIGIN = 'http://localhost:8000';
async function call(method, body, auth = 'good', origin = ORIGIN) {
  const res = await handler(new Request('https://fn.test/', { method, headers: { origin, authorization: 'Bearer ' + auth, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json() };
}

(async () => {
  let pass = 0; const t = async (name, f) => { reset(); await f(); pass++; console.log('ok -', name); };

  await import(bundle('studio'));
  const studio = handler;

  await t('catalog lists every kind', async () => {
    const r = await call('GET');
    assert.equal(r.status, 200); assert.equal(r.data.configured, true);
    const kinds = new Set(r.data.models.map((m) => m.kind));
    for (const k of ['image', 'video', 'audio', 'tool']) assert(kinds.has(k), k);
    fs.writeFileSync(path.join(tmp, 'catalog.json'), JSON.stringify(r.data));
  });
  await t('rejects foreign origin', async () => { const r = await call('GET', null, 'good', 'https://evil.test'); assert.equal(r.status, 403); });
  await t('requires login', async () => { const r = await call('POST', { action: 'generate' }, 'bad'); assert.equal(r.status, 401); });
  await t('validates fields', async () => {
    let r = await call('POST', { action: 'generate', model: 'seedance-lite', params: { prompt: 'x', aspect: '21:9', duration: 5 } });
    assert.equal(r.data.error, 'invalid_aspect');
    r = await call('POST', { action: 'generate', model: 'remove-bg', params: { image: 'http://insecure' } });
    assert.equal(r.data.error, 'invalid_image');
    r = await call('POST', { action: 'generate', model: 'nope', params: {} }); assert.equal(r.data.error, 'unknown_model');
  });
  await t('video generate spends per-second credits and submits', async () => {
    const r = await call('POST', { action: 'generate', model: 'seedance-lite', params: { prompt: '비 오는 골목', aspect: '9:16', duration: 10, resolution: '480p' } });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.job.cost, 40); assert.equal(r.data.balance, 10);
    const sub = calls.find((c) => c.url.startsWith('https://queue.fal.run/') && c.method === 'POST');
    assert(sub.url.endsWith('seedance/v1/lite/text-to-video')); assert.equal(sub.body.duration, '10'); assert.equal(sub.body.aspect_ratio, '9:16');
    assert(!('provider_status_url' in r.data.job), 'internal url must not leak');
  });
  await t('image upload switches to image-to-video and is not stored', async () => {
    const img = 'data:image/png;base64,' + Buffer.from('png').toString('base64');
    const r = await call('POST', { action: 'generate', model: 'seedance-lite', params: { prompt: 'move', image: img, aspect: '16:9', duration: 5 } });
    const sub = calls.find((c) => c.url.startsWith('https://queue.fal.run/'));
    assert(sub.url.endsWith('image-to-video')); assert.equal(sub.body.image_url, img);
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
  await t('status completes job with output', async () => {
    const g = await call('POST', { action: 'generate', model: 'kling', params: { prompt: 'x', aspect: '1:1', duration: 5 } });
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    assert.equal(r.data.jobs[0].status, 'COMPLETED'); assert.equal(r.data.jobs[0].output.url, 'https://v.fal.media/out.mp4');
  });
  await t('status of failed generation refunds once', async () => {
    const g = await call('POST', { action: 'generate', model: 'tts', params: { text: '안녕하세요' } });
    assert.equal(state.credits, 47);
    state.falStatus = 'COMPLETED';
    globalThis.__orig = globalThis.fetch;
    const f = globalThis.fetch; globalThis.fetch = async (u, i) => String(u) === 'https://queue.fal.run/x/requests/r1' ? J({ detail: 'nsfw' }, 422) : f(u, i);
    const r = await call('POST', { action: 'status', ids: [g.data.job.id] });
    globalThis.fetch = f;
    assert.equal(r.data.jobs[0].status, 'FAILED'); assert.equal(state.credits, 50);
    await call('POST', { action: 'status', ids: [g.data.job.id] }); assert.equal(state.credits, 50);
  });
  await t('delete and restore', async () => {
    const g = await call('POST', { action: 'generate', model: 'remove-bg', params: { image: 'https://x.test/a.png' } });
    let r = await call('POST', { action: 'delete', id: g.data.job.id }); assert(r.data.job.deleted_at);
    r = await call('POST', { action: 'restore', id: g.data.job.id }); assert.equal(r.data.job.deleted_at, null);
  });

  await import(bundle('studio-pay') + '?pay');
  await t('paypal create → capture grants once', async () => {
    let r = await call('GET'); assert.equal(r.data.paypalClientId, 'pp-id'); assert(r.data.packages.length >= 3);
    r = await call('POST', { action: 'create', packageId: 'creator' }); assert.equal(r.data.orderId, 'ORDER123');
    r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.data.ok, true); assert.equal(state.credits, 1050);
    r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.data.already, true); assert.equal(state.credits, 1050);
  });
  await t('paypal incomplete capture grants nothing', async () => {
    await call('POST', { action: 'create', packageId: 'starter' }); state.ppStatus = 'PENDING';
    const r = await call('POST', { action: 'capture', orderId: 'ORDER123' }); assert.equal(r.status, 402); assert.equal(state.credits, 50);
  });
  void studio;
  console.log(pass + ' passed'); console.log('CATALOG=' + path.join(tmp, 'catalog.json'));
})().catch((e) => { console.error(e); process.exit(1); });
