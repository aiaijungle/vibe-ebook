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
  let h; globalThis.Deno = { env: { get: (k) => (k === 'FAL_KEY' ? 'x' : '') }, serve: (f) => { h = f; } };
  await import(out);
  return (await h(new Request('https://x/', { headers: { origin: 'http://localhost:8000' } }))).json();
}

(async () => {
  const CAT = await catalog();
  const srv = spawn('python3', ['-m', 'http.server', '8000', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = []; let pass = 0;
  const step = async (name, f) => { await f(); pass++; console.log('ok -', name); };

  function mock(page, opts = {}) {
    const st = { credits: opts.credits || 50, jobs: [], chars: [], polls: {} };
    page.on('pageerror', (e) => errors.push(e.message));
    page.route('**/www.paypal.com/**', (r) => r.abort());
    page.route('https://hzobwciaqtbfaxxvcots.supabase.co/**', async (r) => {
      const u = new URL(r.request().url()), m = r.request().method(), body = r.request().postData() ? JSON.parse(r.request().postData()) : null;
      const J = (d, s = 200) => r.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(d) });
      const p = u.pathname;
      if (p === '/functions/v1/studio' && m === 'GET') return J(CAT);
      if (p === '/functions/v1/studio-pay' && m === 'GET') return J({ packages: [{ id: 'starter', label: '스타터', credits: 300, usd: '5.00' }, { id: 'creator', label: '크리에이터', credits: 1000, usd: '15.00', badge: '인기' }], paypalClientId: null });
      if (p === '/functions/v1/studio') {
        if (body.action === 'generate') {
          const mdl = CAT.models.find((x) => x.id === body.model);
          const cost = mdl.perSecond ? mdl.credits * Number(body.params.duration) : mdl.credits;
          if (cost > st.credits) return J({ error: 'insufficient_credits' }, 402);
          st.credits -= cost;
          const job = { id: crypto.randomUUID(), kind: mdl.kind, model: body.model, input: { ...body.params, image: body.params.image ? '(업로드)' : undefined }, status: 'IN_QUEUE', cost, created_at: new Date().toISOString() };
          st.jobs.unshift(job); st.lastGenerate = body; return J({ job, balance: st.credits });
        }
        if (body.action === 'status') return J({ jobs: body.ids.map((id) => { const j = st.jobs.find((x) => x.id === id); st.polls[id] = (st.polls[id] || 0) + 1;
          if (st.polls[id] >= 1) { j.status = 'COMPLETED'; j.output = { type: j.kind === 'video' ? 'video' : j.kind === 'audio' ? 'audio' : 'image', url: j.kind === 'video' ? 'http://127.0.0.1:8000/tests/none.mp4' : 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#345"/><text x="20" y="110" fill="#fff" font-size="24">result</text></svg>') }; }
          return j; }) });
        if (body.action === 'delete' || body.action === 'restore') { st.lastAction = body.action; return J({ job: { id: body.id } }); }
      }
      if (p === '/rest/v1/studio_profiles') return J([{ credits: st.credits }]);
      if (p === '/rest/v1/studio_jobs') return J(st.jobs);
      if (p === '/rest/v1/studio_ledger') return J([{ delta: 50, balance: 50, reason: 'signup_bonus', created_at: new Date().toISOString() }]);
      if (p === '/rest/v1/studio_characters') {
        if (m === 'POST') { const c = { id: crypto.randomUUID(), ...body }; st.chars.unshift(c); return J([c], 201); }
        return J(st.chars);
      }
      if (p === '/auth/v1/otp') { st.otp = body; return J({}); }
      return J({ error: 'unmocked ' + p }, 500);
    });
    if (opts.lang !== null) page.addInitScript((l) => { if (!localStorage.getItem('vstudio.lang')) localStorage.setItem('vstudio.lang', JSON.stringify(l)); }, opts.lang || 'ko');
    if (opts.login !== false) page.addInitScript(() => localStorage.setItem('vstudio.session', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'a@b.c' } })));
    return st;
  }
  const URL0 = 'http://127.0.0.1:8000/studio/';

  // 로그인 전
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const st = mock(page, { login: false });
    await page.goto(URL0); await page.waitForSelector('.hero');
    await step('logged-out generate opens login', async () => {
      await page.fill('.quick textarea', '테스트'); await page.click('.quick .go');
      assert(await page.isVisible('#loginModal'));
      await page.fill('#loginEmail', 'a@b.c'); await page.click('#loginForm button[type=submit]');
      await page.waitForFunction(() => /메일함/.test(document.querySelector('#loginNote').textContent));
      assert.equal(st.otp.email, 'a@b.c');
    });
    await page.close();
  }

  // 로그인 후
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const st = mock(page, { credits: 200 });
  await page.goto(URL0); await page.waitForSelector('.hero');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'home.png') });
  await step('credit badge shows balance', async () => { assert.equal(await page.textContent('#creditNum'), '200'); });
  await step('quick create image → completes', async () => {
    await page.fill('.quick textarea', '수박 에이드 광고'); await page.click('.quick .go');
    await page.waitForSelector('.grid .job'); assert.equal(st.lastGenerate.model, 'flux-dev');
    await page.waitForSelector('.grid .job img', { timeout: 12000 });
    assert.equal(await page.textContent('#creditNum'), '195');
  });
  await step('image → video handoff prefills start image', async () => {
    await page.click('.grid .job [data-a="video"]'); await page.waitForSelector('.studio .model');
    assert.equal(await page.textContent('#title'), '비디오 스튜디오');
    assert(await page.locator('.fields .drop img').count() === 1, 'start image shown');
  });
  await step('video model switch updates per-second cost', async () => {
    await page.click('.model:has-text("Kling")');
    await page.click('.chip:has-text("10")');
    assert.match(await page.textContent('.cv'), /^80 크레딧/);
    await page.fill('#f_prompt', '천천히 다가가는 카메라'); await page.click('.form .go');
    await page.waitForFunction(() => /남은 크레딧/.test(document.querySelector('.form .note').textContent));
    assert.equal(st.lastGenerate.model, 'kling'); assert(st.lastGenerate.params.image.startsWith('data:image/svg'));
    assert.equal(st.lastGenerate.params.duration, 10);
  });
  await step('insufficient credits blocked client-side', async () => {
    await page.click('.model:has-text("Google Veo")'); await page.fill('#f_prompt', 'x'); await page.click('.form .go');
    assert.match(await page.textContent('.form .note'), /크레딧이 부족/);
  });
  await step('audio + tools forms render', async () => {
    await page.goto(URL0 + '#/audio'); await page.waitForSelector('#f_text'); assert(await page.isVisible('.chip:has-text("Calm_Woman")'));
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
    await page.click('.tray button'); await page.waitForSelector('.node');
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
  await step('credits page: packages and ledger', async () => {
    await page.goto(URL0 + '#/credits'); await page.waitForSelector('.pack');
    assert.equal(await page.locator('.pack').count(), 2); assert(await page.isVisible('td:has-text("가입 보너스")'));
  });
  await page.close();

  // 글로벌: 언어 자동 감지·전환
  {
    const gp = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'en-US' }); const gst = mock(gp, { lang: null, login: false });
    await gp.goto(URL0); await gp.waitForSelector('.hero');
    await step('en-US browser defaults to English', async () => {
      assert.equal(await gp.getAttribute('html', 'lang'), 'en');
      assert.equal(await gp.textContent('.hero h2'), 'What do you want to make?');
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
    const jp = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'ja-JP' }); mock(jp, { lang: null, credits: 200 });
    await step('ja-JP browser + ?lang=en override, credits page in English', async () => {
      await jp.goto(URL0 + '#/credits'); await jp.waitForSelector('.pack'); assert.equal(await jp.textContent('#title'), 'クレジット');
      assert(await jp.isVisible('.pack:has-text("人気")'));
      await jp.goto(URL0 + '?lang=en#/credits'); await jp.waitForSelector('.pack'); assert.equal(await jp.textContent('#title'), 'Credits');
      assert(await jp.isVisible('td:has-text("Sign-up bonus")'));
      if (SHOTS) await jp.screenshot({ path: path.join(SHOTS, 'en-credits.png') });
    });
    await jp.close();
  }

  // 모바일 가로 넘침
  const mp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(mp);
  for (const lang of ['ko', 'en', 'ja']) for (const r of ['', 'image', 'video', 'audio', 'tools', 'characters', 'canvas', 'jobs', 'credits']) {
    await mp.goto(URL0 + '?lang=' + lang + '#/' + r); await mp.waitForTimeout(300);
    const w = await mp.evaluate(() => document.documentElement.scrollWidth);
    assert(w <= 390, lang + ' ' + r + ' overflows: ' + w);
  }
  pass++; console.log('ok - mobile: no horizontal overflow on 9 routes × 3 languages');
  if (SHOTS) { await mp.goto(URL0 + '?lang=ja#/video'); await mp.waitForTimeout(400); await mp.screenshot({ path: path.join(SHOTS, 'mobile-ja-video.png') }); }
  await mp.close();

  await browser.close(); srv.kill();
  const real = errors.filter((e) => !/paypal/i.test(e));
  if (real.length) { console.error('page errors:', real); process.exit(1); }
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
