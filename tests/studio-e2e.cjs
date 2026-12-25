// 브라우저 E2E: studio/index.html 을 띄우고 Supabase·함수 응답을 가짜로 바꿔 주요 흐름을 확인한다.
// 실행: node tests/studio-e2e.cjs [스크린샷폴더]
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { catalog, makeMock, ROOT } = require('./studio-mock.cjs');
const SHOTS = process.argv[2] || null;


(async () => {
  const CAT = await catalog();
  const srv = spawn('python3', ['-m', 'http.server', '8000', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  process.on('exit', () => { try { srv.kill(); } catch (e) { /* 이미 종료 */ } });   // 실패로 끝나도 서버를 남기지 않는다
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = []; let pass = 0;
  const step = async (name, f) => { if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return; if (!process.env.E2E_CONTINUE) { await f(); pass++; console.log('ok -', name); return; } try { await f(); pass++; console.log('ok -', name); } catch (e) { console.log('FAIL -', name, '::', String(e && e.message || e).split('\n')[0].slice(0, 200)); } };

  const mock = makeMock({ CAT, errors });
  const URL0 = 'http://127.0.0.1:8000/studio/';

  await step('first-run gate: home shows the preview path only (no bonus line, no guest price, no unready model list, no event/day banners, gift/event off the menu); ?pilot=1 keeps the product entry', async () => {
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false });
    await pg.goto(URL0 + '#/'); await pg.waitForSelector('.reba-product');
    assert.equal(await pg.getAttribute('.reba-product', 'href'), '#/originals'); assert.equal((await pg.textContent('.reba-product')).trim(), '작품 보기');
    const txt = await pg.evaluate(() => document.body.innerText);
    assert(!/가입 보너스|20 ?크레딧/.test(txt), 'no sign-up bonus line'); assert(/작품 미리보기 기간/.test(txt));
    assert.equal(await pg.locator('.mp-tabs').count(), 0, 'no unready model list'); assert.equal(await pg.locator('.ev-banner').count(), 0); assert.equal(await pg.locator('.rgame').count(), 0);
    assert(!(await pg.isVisible('#side a[href="#/gift"]')) && !(await pg.isVisible('#side a[href="#/event"]')), 'gift/event off the menu');
    assert(!/예상|크레딧:/.test(await pg.textContent('.qc')), 'no guest price: ' + await pg.textContent('.qc'));
    assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await pg.goto(URL0 + '?pilot=1#/'); await pg.waitForSelector('.reba-product'); assert.equal(await pg.getAttribute('.reba-product', 'href'), '#/video', 'pilot keeps the product entry');
    await pg.goto(URL0 + '#/gift'); await pg.waitForSelector('#view > *'); assert.equal(await pg.evaluate(() => location.hash), '#/gift', 'deep link still opens');
    await pg.close();
  });
  await step('first-run draft: photo is never stored; text and settings survive sign-in; the chat asks for the photo again before any quote; no generate call', async () => {
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false, intro: true });
    await pg.goto(URL0 + '#/'); await pg.waitForSelector('#intro .in-box textarea');
    await pg.setInputFiles('#intro .in-box input[type=file]', 'studio/showcase/reba-demo-poster.jpg'); await pg.waitForSelector('#intro .in-pic:not([hidden])');
    await pg.fill('#intro .in-box textarea', '나무 탁자 위 크림 병, 아침 햇살'); await pg.click('#intro .in-box button[type=submit]');
    for (let i = 0; i < 4 && !(await pg.locator('#intro .in-make').count()); i++) { await pg.waitForSelector('#intro .in-live .in-opts button, #intro .in-make'); if (!(await pg.locator('#intro .in-make').count())) await pg.click('#intro .in-live .in-opts button >> nth=0'); }
    assert.equal((await pg.textContent('#intro .in-pay strong')).trim(), '확정 견적은 로그인한 뒤 보여드려요.', 'no pre-login price');
    await pg.click('#intro .in-make'); assert(await pg.isVisible('#loginModal'));
    const raw = await pg.evaluate(() => localStorage.getItem('vstudio.pending')); const pend = JSON.parse(raw);
    assert(!/data:|blob:/.test(raw), 'photo not stored'); assert.match(pend.chat.text, /크림 병/); assert.deepEqual(pend.need, ['image']); await pg.close();
    const p2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); const st2 = mock(p2, { credits: 500 }); await p2.addInitScript((r) => localStorage.setItem('vstudio.pending', r), raw);
    const gens = []; p2.on('request', (r) => { if (r.method() === 'POST' && /functions\/v1\/studio$/.test(r.url())) gens.push(r.postData()); });
    await p2.goto(URL0 + '#/'); await p2.waitForSelector('#intro .in-repick');
    assert.equal(await p2.locator('#intro .in-make').count(), 0, 'no quote card before the photo'); assert.match(await p2.textContent('#intro .in-log'), /크림 병/); assert.match(await p2.textContent('#intro .in-log'), /사진만 다시 골라/);
    await p2.setInputFiles('#intro .in-box input[type=file]', 'studio/showcase/reba-demo-poster.jpg');
    for (let i = 0; i < 4 && !(await p2.locator('#intro .in-make').count()); i++) { await p2.waitForSelector('#intro .in-live .in-opts button, #intro .in-make'); if (!(await p2.locator('#intro .in-make').count())) await p2.click('#intro .in-live .in-opts button >> nth=0'); }
    assert.match(await p2.textContent('#intro .in-pay strong'), /크레딧/, 'signed-in card shows credits'); assert.equal(gens.filter((b) => /"model"/.test(b || '')).length, 0, 'nothing generated: ' + gens.join(' | ')); await p2.close();
  });
  await step('first-run draft: the code from the email in the same window keeps the photo (memory only) and reaches the quote; wrong code refused; no generate call', async () => {
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); const st = mock(pg, { login: false, intro: true, credits: 500 });
    const gens = []; pg.on('request', (r) => { if (r.method() === 'POST' && /functions\/v1\/studio$/.test(r.url())) gens.push(r.postData()); });
    await pg.goto(URL0 + '#/'); await pg.waitForSelector('#intro .in-box textarea');
    await pg.setInputFiles('#intro .in-box input[type=file]', 'studio/showcase/reba-demo-poster.jpg'); await pg.waitForSelector('#intro .in-pic:not([hidden])');
    await pg.fill('#intro .in-box textarea', '나무 탁자 위 크림 병, 아침 햇살'); await pg.click('#intro .in-box button[type=submit]');
    for (let i = 0; i < 4 && !(await pg.locator('#intro .in-make').count()); i++) { await pg.waitForSelector('#intro .in-live .in-opts button, #intro .in-make'); if (!(await pg.locator('#intro .in-make').count())) await pg.click('#intro .in-live .in-opts button >> nth=0'); }
    await pg.click('#intro .in-make'); await pg.waitForSelector('#loginModal:not([hidden])');
    assert(!/data:|blob:/.test(await pg.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))), 'photo not in browser storage');
    if (!(await pg.isVisible('#loginEmail'))) await pg.click('#emailAlt');
    await pg.fill('#loginEmail', 'a@b.c'); await pg.click('#loginForm [type=submit]'); await pg.waitForSelector('#codeBox:not([hidden])');
    assert.match(await pg.textContent('#loginNote'), /인증번호가 있으면/);
    await pg.fill('#loginCode', '999999'); await pg.click('#codeGo'); await pg.waitForFunction(() => /맞지 않거나/.test(document.querySelector('#loginNote').textContent));
    assert(await pg.isVisible('#loginModal'), 'wrong code keeps the modal');
    await pg.fill('#loginCode', '123456'); await pg.click('#codeGo'); await pg.waitForSelector('#loginModal', { state: 'hidden' });
    assert.equal(st.verify.email, 'a@b.c'); assert.equal(st.verify.type, 'email');
    await pg.waitForSelector('#intro .in-me img[src^="data:image"]');
    assert.equal(await pg.locator('#intro .in-repick').count(), 0, 'no re-pick prompt');
    for (let i = 0; i < 4 && !(await pg.locator('#intro .in-make').count()); i++) { await pg.waitForSelector('#intro .in-live .in-opts button, #intro .in-make'); if (!(await pg.locator('#intro .in-make').count())) await pg.click('#intro .in-live .in-opts button >> nth=0'); }
    assert.match(await pg.textContent('#intro .in-pay strong'), /크레딧/, 'signed-in quote'); assert.match(await pg.textContent('#intro .in-log'), /잔액 500/, 'quote after sign-in');
    assert.equal(gens.filter((b) => /"model"/.test(b || '')).length, 0, 'nothing generated'); await pg.close();
  });
  await step('provider paused (v15 503): text stays, "no charge" only when the refund is confirmed, "checking" when unconfirmed, no automatic or double send while waiting', async () => {
    for (const [cap, want, not] of [[{ charged_credits: 0, refund_status: 'confirmed', balance: 20, retry_after_seconds: 30 }, /차감된 크레딧을 돌려드렸어요/, /복구 확인 중|차감되지 않았어요/], [{ charged_credits: 0, retry_after_seconds: 40 }, /이번 요청은 크레딧이 차감되지 않았어요/, /돌려드렸어요|복구 확인 중/], [{ refund_status: 'unconfirmed', retry_after_seconds: 30 }, /크레딧 복구 확인 중/, /차감되지 않았어요|환불됐습니다/], [{}, /작업 내역에서 확인/, /차감되지 않았어요|복구 확인 중/]]) {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { credits: 20, cap });
      await ip.goto(URL0 + '?lang=ko#/image'); await ip.waitForSelector('#f_prompt'); await ip.fill('#f_prompt', '바다 위 노을, 크림 병');
      await ip.click('#view .go'); if (await ip.isVisible('#genModal')) await ip.click('#genModal [data-g="ok"]');
      await ip.waitForFunction(() => /영상 생성이 잠시 중단됐어요/.test(document.body.innerText), null, { timeout: 8000 });
      const txt = await ip.evaluate(() => document.body.innerText); assert.match(txt, want); assert(!not.test(txt), 'wrong credit claim: ' + cap.refund_status);
      assert.match(txt, /다시 시도할 수 있어요/); assert.equal(await ip.inputValue('#f_prompt'), '바다 위 노을, 크림 병', 'text kept');
      assert(await ip.isDisabled('#view .go'), 'button held while paused'); await ip.waitForTimeout(1500); assert.equal(is.genCalls, 1, 'no automatic retry');
      await ip.evaluate(() => document.querySelector('#view .go').click()); await ip.waitForTimeout(500); assert.equal(is.genCalls, 1, 'no double send');
      assert(!(await ip.isVisible('#payModal')), 'not treated as low credits'); await ip.close();
    }
    const p2 = await browser.newPage({ viewport: { width: 390, height: 844 } }); const s2 = mock(p2, { credits: 20, cap: { charged_credits: 0 } });
    await p2.addInitScript(() => localStorage.setItem('vstudio.capUntil', String(Date.now() + 60000)));
    await p2.goto(URL0 + '?lang=ko#/image'); await p2.waitForSelector('#f_prompt'); await p2.fill('#f_prompt', '다른 탭');
    await p2.click('#view .go'); if (await p2.isVisible('#genModal')) await p2.click('#genModal [data-g="ok"]');
    await p2.waitForFunction(() => /잠시 중단된 상태예요/.test(document.body.innerText)); assert.equal(s2.genCalls || 0, 0, 'another tab also waits'); await p2.close();
    const p3 = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(p3, { credits: 20, lang: 'en', cap: { charged_credits: 0, retry_after_seconds: 20 } });
    await p3.goto(URL0 + '?lang=en#/image'); await p3.waitForSelector('#f_prompt'); await p3.fill('#f_prompt', 'sunset');
    await p3.click('#view .go'); if (await p3.isVisible('#genModal')) await p3.click('#genModal [data-g="ok"]');
    await p3.waitForFunction(() => /Video generation is paused/.test(document.body.innerText)); const et = await p3.evaluate(() => document.body.innerText);
    assert.match(et, /No credits were deducted/); assert.match(et, /about 20 seconds/); assert(await p3.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no overflow'); await p3.close();
  });
  await step('language: unsupported or inherited ?lang= values (constructor, toString, __proto__, xx) fall back to the default; supported values still work', async () => {
    const lp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(lp, { lang: null });
    for (const v of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'xx', 'KO']) {
      await lp.goto(URL0 + '?lang=' + v + '#/'); await lp.waitForSelector('#view > *');
      assert.equal(await lp.evaluate(() => document.documentElement.lang), 'en', v + ' falls back');
      assert(!/undefined|\{[a-z]+\}/.test(await lp.textContent('#side')), v + ' renders text');
    }
    await lp.evaluate(() => localStorage.setItem('vstudio.langPick', JSON.stringify('constructor'))); await lp.goto(URL0 + '#/'); await lp.waitForSelector('#view > *');
    assert.equal(await lp.evaluate(() => document.documentElement.lang), 'en', 'stored bad value ignored');
    await lp.goto(URL0 + '?lang=ja#/'); await lp.waitForSelector('#view > *'); assert.equal(await lp.evaluate(() => document.documentElement.lang), 'ja');
    await lp.close();
  });
  // 로그인 전
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const st = mock(page, { login: false });
    await page.goto(URL0); await page.waitForSelector('.hero');
    await step('logged-out generate opens login (social buttons hidden until providers are set up)', async () => {
      await page.fill('.quick textarea', '테스트'); const gt = (await page.textContent('.quick .go')).trim(); assert.equal(gt, '로그인하고 견적 보기', 'guest button asks to log in, not to make'); assert(!/✦|\d/.test(gt), 'no price on the guest button');
      await page.click('.quick .go');
      assert(await page.isVisible('#loginModal'));
      assert(!(await page.isVisible('[data-provider="google"]'))); assert(!(await page.isVisible('[data-provider="kakao"]')));
      await page.fill('#loginEmail', 'a@b.c'); await page.click('#loginForm button[type=submit]');
      await page.waitForFunction(() => /로그인 링크|링크를 보냈|로그인 메일을 보냈/.test(document.querySelector("#loginNote").textContent));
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
      await cp.waitForFunction(() => /로그인 링크|링크를 보냈|로그인 메일을 보냈/.test(document.querySelector("#loginNote").textContent));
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
      for (const on of ['facebook', 'apple']) assert(await gp.isVisible('[data-provider="' + on + '"]'), on + ' shows when on');
      for (const off of ['kakao', 'twitter', 'github']) assert(!(await gp.isVisible('[data-provider="' + off + '"]')), off + ' stays hidden while off');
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
    await step('guest: no automatic sign-up popup; login opens only when asked', async () => {
      await page.waitForTimeout(3200); assert(!(await page.isVisible('#loginModal')), 'no popup on its own');
      await page.reload(); await page.waitForSelector('.hero'); await page.waitForTimeout(3200);
      assert(!(await page.isVisible('#loginModal')));
      await page.click('#loginBtn'); await page.waitForSelector('#loginModal', { state: 'visible' }); assert.doesNotMatch(await page.textContent('#loginModal'), /20 ?크레딧/);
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
    const cp = await browser.newPage({ viewport: { width: 390, height: 800 } }); mock(cp, { login: false, providers: ['google'] });
    await cp.addInitScript(() => localStorage.setItem('vstudio.welcome', JSON.stringify(new Date().toISOString().slice(0, 10))));
    await step('login: canceling Google brings the user back to the same screen with a retry choice', async () => {
      await cp.goto(URL0 + '?lang=ko#/image'); await cp.waitForSelector('#f_prompt'); await cp.click('#loginBtn'); await cp.click('[data-provider="google"]'); await cp.waitForURL(/\/auth\/v1\/authorize/);
      await cp.goto(URL0 + '?lang=ko&error=access_denied&error_description=user+denied'); await cp.waitForSelector('#loginModal', { state: 'visible' });
      assert.match(await cp.textContent('#loginNote'), /취소됐어요/); assert.equal(await cp.evaluate(() => location.hash), '#/image'); assert.equal(await cp.evaluate(() => localStorage.getItem('vstudio.session')), null);
    });
    await cp.close();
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
      assert.match(await vp.textContent('#micSheet .mshint'), /잠깐 쉬어도 계속 들어요\. 3초 동안 말이 없으면 자동으로 끝나요/);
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
  {   // 한 번 말하고 멈추면: 다시 듣기를 반복하지 않고 3초 뒤 확인 화면으로 (안드로이드 크롬처럼 쉬면 듣기가 끝나고, 다음 듣기는 말이 없어 끝남)
    const ap = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(ap, { credits: 50 });
    await ap.addInitScript(() => { localStorage.setItem('vstudio.micAsked', '1'); window.__sr = { starts: 0 };
      class FakeSR { constructor() { this.n = window.__sr.starts++; } start() {
          if (this.n === 0) setTimeout(() => { this.onresult && this.onresult({ results: [Object.assign([{ transcript: '비 오는 날 오후 사람 두 명' }], { isFinal: true })] }); setTimeout(() => this.onend && this.onend(), 300); }, 100);
          else this._t = setTimeout(() => { this.onerror && this.onerror({ error: 'no-speech' }); this.onend && this.onend(); }, 400); }
        stop() { clearTimeout(this._t); setTimeout(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; });
    await step('voice: after one sentence and silence, it stops listening on its own and shows the review (no endless restarts)', async () => {
      await ap.goto(URL0 + '?lang=ko'); await ap.waitForSelector('.quick textarea'); await ap.fill('.quick textarea', ''); await ap.click('.quick .mic');
      await ap.waitForSelector('#micSheet[data-st="review"]', { timeout: 6000 });
      assert.equal(await ap.inputValue('#micSheet .msedit'), '비 오는 날 오후 사람 두 명');
      const n = await ap.evaluate(() => window.__sr.starts); assert(n <= 9, 'restarts stop: ' + n);
      await ap.waitForTimeout(1500); assert.equal(await ap.evaluate(() => window.__sr.starts), n, 'no listening after the review opens');
      await ap.click('#micSheet .ms-ok'); await ap.waitForSelector('#micSheet', { state: 'hidden' });
      assert.equal(await ap.inputValue('.quick textarea'), '비 오는 날 오후 사람 두 명');
    });
    await ap.close();
  }
  {   // 사용자 여정: 휴대폰 홈에서 말하기 → 확인 → 넣기 → 만들기 → 확인 창 → 작업 1건 (크레딧 있음 / 0 크레딧·결제 꺼짐)
    const sr = () => { localStorage.setItem('vstudio.micAsked', '1'); window.__sr = { starts: 0 };
      class FakeSR { constructor() { this.n = window.__sr.starts++; } start() {
          if (this.n === 0) setTimeout(() => { this.onresult && this.onresult({ results: [Object.assign([{ transcript: '비 오는 날 오후 우산 쓴 사람 두 명' }], { isFinal: true })] }); setTimeout(() => this.onend && this.onend(), 300); }, 100);
          else this._t = setTimeout(() => { this.onerror && this.onerror({ error: 'no-speech' }); this.onend && this.onend(); }, 400); }
        stop() { clearTimeout(this._t); setTimeout(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; };
    const speak = async (pg) => { await pg.goto(URL0 + '?lang=ko'); await pg.waitForSelector('.quick textarea'); await pg.fill('.quick textarea', '');
      await pg.click('.quick .mic'); await pg.waitForSelector('#micSheet[data-st="review"]', { timeout: 6000 }); await pg.click('#micSheet .ms-ok'); await pg.waitForSelector('#micSheet', { state: 'hidden' });
      assert.equal(await pg.inputValue('.quick textarea'), '비 오는 날 오후 우산 쓴 사람 두 명'); };
    await step('journey: speak on the phone home, insert, Create, confirm, one job starts with the spoken text', async () => {
      const jp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const js = mock(jp, { credits: 300, genConfirm: true }); await jp.addInitScript(sr);
      { await jp.goto(URL0 + '?lang=ko'); await jp.waitForSelector('.reba-tail .seed25-home-copy span', { state: 'attached' });
        const w = await jp.$eval('.reba-tail .seed25-home-copy span', (e) => e.getBoundingClientRect().width); assert(w > 120, 'Seedance card text is not squeezed into one character per line: ' + w); }
      await speak(jp); js.lastGenerate = undefined;
      await jp.click('.quick .go'); await jp.waitForSelector('#genModal', { state: 'visible' });
      assert.equal(js.lastGenerate, undefined, 'nothing is sent before the user agrees');
      await jp.click('#genModal [data-g="ok"]'); await jp.waitForFunction(() => !document.querySelector('#genModal') || document.querySelector('#genModal').hidden || getComputedStyle(document.querySelector('#genModal')).display === 'none');
      const t0 = Date.now(); while (!js.lastGenerate && Date.now() - t0 < 6000) await jp.waitForTimeout(100);
      assert(js.lastGenerate, 'one job request after confirming'); assert.match(JSON.stringify(js.lastGenerate), /비 오는 날 오후 우산 쓴 사람 두 명/);
      await jp.close();
    });
    await step('journey: short on credits with payments off, Create after speaking sends nothing, says why, keeps the spoken text', async () => {
      const zp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const zs = mock(zp, { credits: 0, payOff: true, genConfirm: true }); await zp.addInitScript(sr);
      await speak(zp); zs.lastGenerate = undefined;
      await zp.click('.quick .go'); await zp.waitForTimeout(1200);
      if (await zp.isVisible('#genModal')) { const ok = zp.locator('#genModal [data-g="ok"]'); if (await ok.count() && await ok.isEnabled()) await ok.click(); await zp.waitForTimeout(800); }
      assert.equal(zs.lastGenerate, undefined, 'no job request with 0 credits');
      assert.match(await zp.textContent('.toast'), /크레딧이 부족해요 \(필요 75, 보유 \d+\)\. 결제는 준비 중이에요\./, 'the user sees why nothing started');
      assert(!/충전하기/.test(await zp.textContent('.toast')), 'no top-up link while payments are off');
      assert.equal(await zp.inputValue('.quick textarea'), '비 오는 날 오후 우산 쓴 사람 두 명', 'spoken text kept');
      console.log('   [journey 0cr] visible after Create:', JSON.stringify(await zp.evaluate(() => [...document.querySelectorAll('#genModal,#payModal,#pwModal,.pw,.toast,[role=dialog]')].filter((e) => e.offsetParent || getComputedStyle(e).position === 'fixed' && getComputedStyle(e).display !== 'none' && !e.hidden).map((e) => (e.id || e.className) + ': ' + e.innerText.replace(/\s+/g, ' ').slice(0, 160)))));
      await zp.screenshot({ path: require('path').join(require('os').tmpdir(), 'journey-0cr.png') });
      await zp.close();
    });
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
    await page.click('.quick .chip[data-k=image]'); await page.fill('.quick textarea', '수박 에이드 광고'); assert(/✦ ?\d/.test(await page.textContent('.quick .go')), 'signed-in button keeps the cost'); await page.click('.quick .go');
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
    for (const o of [{ payOff: true, lang: 'en' }, { paypalOnly: true, lang: 'en' }]) {   // 영국·호주·캐나다에 같은 영어 샘플을 보여도 열리지 않은 결제·구독을 홍보하지 않는다
      const np = await browser.newPage({ viewport: { width: 1280, height: 800 } }); mock(np, { ...o, credits: 15 });
      await np.goto(URL0 + '?lang=en#/originals'); await np.waitForSelector('#or-anime'); await np.waitForTimeout(800);
      assert(!(await np.isVisible('#sidePromo')), JSON.stringify(o) + ': no PRO/yearly promo when subscriptions are not open');
      if (o.payOff) assert(!(await np.isVisible('#lowBar')), 'payments off: no "first purchase +20% / Top up" bar');
      await np.close(); }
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
  await step('SKY-06 edit by voice: an instruction finds the shot (or asks), shows a proposal, saves only on approval; other shots untouched; cancel/conflict save nothing; no credits', async () => {
    const store = { boards: {} };
    const sp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const ss = mock(sp, { dirStore: store, credits: 300 });
    await sp.goto(URL0 + '?dirv1=1'); await sp.waitForSelector('.sb .sb-make');
    assert(!(await sp.isVisible('.sb-ask')), 'edit box only once a storyboard exists');
    await sp.locator('form.quick textarea').first().fill('비 오는 골목'); await sp.click('.sb-make');
    await sp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3); await sp.waitForSelector('.sb-ask:not([hidden])');
    assert.equal(await sp.locator('.sb-ask .mic').count(), 1, 'microphone button on the instruction box');
    const shots = () => store.boards[store.last].shots.map((x) => [x.text, x.rev]); const before = shots();
    await sp.click('.sb-go'); assert(/말하거나 적어/.test(await sp.textContent('.sb-note')), 'empty instruction asks first');
    await sp.fill('#sbAsk', '첫 장면을 더 밝게 해 줘'); await sp.click('.sb-go'); await sp.waitForSelector('.sb-prop:not([hidden])');
    assert(/컷 1 변경안/.test(await sp.textContent('.sb-prop strong')));
    const prop = await sp.inputValue('.sb-next'); assert(prop.startsWith(before[0][0]) && /첫 장면을 더 밝게/.test(prop), prop);
    assert(/다른 컷과 자막은 그대로/.test(await sp.textContent('.sb-keep')));
    assert.deepEqual(shots(), before, 'nothing saved before approval');
    const hs = await sp.$$eval('.sb-ask .btn', (b) => b.map((x) => x.getBoundingClientRect().height)); assert(Math.min(...hs) >= 44, 'buttons >= 44px');
    await sp.click('.sb-no'); assert(/아무것도 바뀌지 않았어요/.test(await sp.textContent('.sb-note'))); assert.deepEqual(shots(), before, 'cancel saves nothing');
    await sp.click('.sb-go'); await sp.waitForSelector('.sb-prop:not([hidden])'); await sp.fill('.sb-next', '밝은 아침 햇살 속 골목');
    await sp.click('.sb-ok'); await sp.waitForFunction(() => /다른 컷은 그대로/.test(document.querySelector('.sb-note').textContent));
    let now = shots(); assert.deepEqual(now[0], ['밝은 아침 햇살 속 골목', 2]); assert.deepEqual(now[1], before[1]); assert.deepEqual(now[2], before[2]);
    assert(await sp.isHidden('.sb-prop'), 'proposal closed after saving'); assert.equal(await sp.inputValue('#sbAsk'), '');
    assert.equal(await sp.inputValue('.sb-shot[data-no="1"] textarea'), '밝은 아침 햇살 속 골목'); assert(/이전 버전 \(버전 1\)/.test(await sp.textContent('.sb-shot[data-no="1"] .sb-old')), 'previous version offered');
    await sp.fill('#sbAsk', '좀 더 따뜻하게'); await sp.click('.sb-go'); await sp.waitForSelector('.sb-which:not([hidden])');
    assert(/어느 컷/.test(await sp.textContent('.sb-which'))); assert.equal(await sp.locator('.sb-which button').count(), 3);
    await sp.click('.sb-which button[data-no="2"]'); await sp.waitForSelector('.sb-prop:not([hidden])'); assert(/컷 2 변경안/.test(await sp.textContent('.sb-prop strong')));
    const b = store.boards[store.last]; b.shots[1].text = '다른 탭에서 고친 갈등'; b.shots[1].rev++;   // 승인 전에 다른 탭이 같은 컷 저장
    await sp.click('.sb-ok'); await sp.waitForFunction(() => /다른 탭에서 먼저/.test(document.querySelector('.sb-note').textContent));
    assert.equal(b.shots[1].text, '다른 탭에서 고친 갈등', 'conflict: never overwritten'); assert(await sp.isHidden('.sb-prop'), 'stale proposal closed');
    assert(/내가 쓴 내용: .*좀 더 따뜻하게/.test(await sp.textContent('.sb-shot[data-no="2"] .sb-mine')), 'my text kept');
    await sp.fill('#sbAsk', 'make the last shot warmer'); await sp.click('.sb-go'); await sp.waitForSelector('.sb-prop:not([hidden])'); assert(/컷 3 변경안/.test(await sp.textContent('.sb-prop strong')));
    assert(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    if (SHOTS) await sp.locator('.sb').screenshot({ path: path.join(SHOTS, 'sb-ask.png') });
    assert.equal(ss.lastGenerate, undefined, 'no generate request');
    const html = fs.readFileSync(path.join(ROOT, 'studio/index.html'), 'utf8'), fsrc = html.slice(html.indexOf('function sbShotOf('), html.indexOf('return 0;}', html.indexOf('function sbShotOf(')) + 10);
    const sbShotOf = new Function(fsrc + '; return sbShotOf;')();   // 5개 언어 컷 찾기
    const shotOf = ['맨 처음 장면', 'Make the second shot slower', '最後のカットを暗く', '把第一个镜头调亮', 'la última toma más cálida', '두 번째 컷 줌인', '전체적으로 밝게'].map((x) => sbShotOf(x, 3));
    assert.deepEqual(shotOf, [1, 2, 3, 1, 3, 2, 0]);
    await sp.close();
  });
  await step('SKY-05/06 server proposal (dev flag): shown with its reason, saved only on approval; late proposals are dropped after the instruction, the account or the shot changes; ask-which from the server', async () => {
    const store = { boards: {} };
    const sp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const ss = mock(sp, { dirStore: store, credits: 300 });
    await sp.goto(URL0 + '?dirv1=1&dirpropose=1'); await sp.waitForSelector('.sb .sb-make');
    await sp.locator('form.quick textarea').first().fill('비 오는 골목'); await sp.click('.sb-make');
    await sp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3); await sp.waitForSelector('.sb-ask:not([hidden])');
    const shots = () => store.boards[store.last].shots.map((x) => [x.text, x.rev]); const before = shots();
    await sp.fill('#sbAsk', '첫 장면을 더 밝게'); await sp.click('.sb-go'); await sp.waitForSelector('.sb-prop:not([hidden])');
    assert.equal(await sp.inputValue('.sb-next'), 'AI: ' + before[0][0] + ' (첫 장면을 더 밝게)', 'server proposal text');
    assert(/바꾼 이유: 요청: 첫 장면을 더 밝게/.test(await sp.textContent('.sb-why'))); assert(!/준비 중/.test(await sp.textContent('.sb-keep')), 'no local-fallback notice for a server proposal');
    assert.deepEqual(shots(), before, 'a proposal saves nothing');
    await sp.click('.sb-ok'); await sp.waitForFunction(() => /다른 컷은 그대로/.test(document.querySelector('.sb-note').textContent));
    assert.equal(shots()[0][0], 'AI: ' + before[0][0] + ' (첫 장면을 더 밝게)'); assert.deepEqual(shots().slice(1), before.slice(1));
    // 1) 늦게 도착: 기다리는 사이 지시를 고치면 버린다
    ss.proposeDelay = 700; const n0 = ss.proposes;
    await sp.fill('#sbAsk', '두 번째 컷을 느리게'); await sp.click('.sb-go'); await sp.type('#sbAsk', '요');
    await sp.waitForTimeout(1200); assert.equal(ss.proposes, n0 + 1); assert(await sp.isHidden('.sb-prop'), 'late proposal dropped after the instruction changed');
    // 2) 기다리는 사이 계정이 바뀌면 버린다
    await sp.fill('#sbAsk', '두 번째 컷을 느리게'); await sp.click('.sb-go');
    await sp.evaluate(() => { const v = JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u2', email: 'b@b.c' } });
      localStorage.setItem('vstudio.session', v); window.dispatchEvent(new StorageEvent('storage', { key: 'vstudio.session', newValue: v })); });
    await sp.waitForTimeout(1200); assert.equal(await sp.locator('.sb-prop:not([hidden])').count(), 0, 'late proposal dropped after the account changed');
    await sp.close();
    // 3) 기다리는 사이 같은 컷이 다른 곳에서 저장되면 제안을 보여 주지 않고 다시 요청하라고 한다
    const sp2 = await browser.newPage({ viewport: { width: 390, height: 800 } }); const s2 = mock(sp2, { dirStore: store, credits: 300 });
    await sp2.addInitScript((id) => localStorage.setItem('rh.dirBoard', id), store.last);   // 같은 콘티를 연다
    await sp2.goto(URL0 + '?dirv1=1&dirpropose=1'); await sp2.waitForSelector('.sb-ask:not([hidden])');
    s2.proposeDelay = 300; s2.beforePropose = (b) => { b.shots[2].text = '다른 탭의 마무리'; b.shots[2].rev++; };
    const rev3 = store.boards[store.last].shots[2].rev;
    await sp2.fill('#sbAsk', '마지막 컷을 따뜻하게'); await sp2.click('.sb-go');
    await sp2.waitForFunction(() => /그사이 이 컷이 바뀌었어요/.test(document.querySelector('.sb-note').textContent));
    assert(await sp2.isHidden('.sb-prop')); assert.equal(store.boards[store.last].shots[2].rev, rev3 + 1, 'nothing written by the screen');
    // 4) 컷을 말하지 않으면 서버가 되묻고, 고른 컷으로 다시 제안
    s2.proposeDelay = 0; s2.beforePropose = null;
    await sp2.reload(); await sp2.waitForSelector('.sb-ask:not([hidden])');
    await sp2.fill('#sbAsk', '좀 더 따뜻하게'); await sp2.click('.sb-go'); await sp2.waitForSelector('.sb-which:not([hidden])');
    await sp2.click('.sb-which button[data-no="2"]'); await sp2.waitForSelector('.sb-prop:not([hidden])'); assert(/컷 2 변경안/.test(await sp2.textContent('.sb-prop strong')));
    assert.equal(s2.lastGenerate, undefined, 'no generate request'); assert.equal(ss.lastGenerate, undefined);
    await sp2.close();
  });
  await step('SKY-05 spec: manual_edit opens hand editing, keep list shown (max 5 x 24 chars), no base version blocks apply, approve re-checks the version and saves nothing when it moved', async () => {
    const store = { boards: {} };
    const sp = await browser.newPage({ viewport: { width: 390, height: 800 } }); const ss = mock(sp, { dirStore: store, credits: 300 });
    await sp.goto(URL0 + '?dirv1=1&dirpropose=1'); await sp.waitForSelector('.sb .sb-make');
    await sp.locator('form.quick textarea').first().fill('비 오는 골목'); await sp.click('.sb-make');
    await sp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3); await sp.waitForSelector('.sb-ask:not([hidden])');
    const shots = () => store.boards[store.last].shots.map((x) => [x.text, x.rev]); const before = shots();
    // 1) 지원하지 않는 지시 → 수동 편집 안내, 그 컷 칸에 초점, 아무것도 저장 안 함
    ss.proposeReply = (sh) => ({ manual_edit: true, slot: sh.no });
    await sp.fill('#sbAsk', '두 번째 컷에 배경음악 바꿔줘'); await sp.click('.sb-go');
    await sp.waitForFunction(() => /컷 2 칸에서 직접 고친 뒤/.test(document.querySelector('.sb-note').textContent));
    assert(await sp.isHidden('.sb-prop')); assert.equal(await sp.evaluate(() => document.activeElement === document.querySelector('[data-no="2"] textarea')), true, 'focus on shot 2');
    assert.deepEqual(shots(), before);
    // 2) keep 목록: 최대 5개, 각 24자. reason 은 120자에서 자른다
    ss.proposeReply = (sh, ins) => ({ slot: sh.no, expected: sh.rev, visual: 'B: ' + ins, reason: 'r'.repeat(300), keep: ['제품 라벨', 'CTA', '자막', '컷 순서', '음성', '여섯째', 'x'.repeat(40)] });
    await sp.fill('#sbAsk', '첫 장면 조명만 밝게'); await sp.click('.sb-go'); await sp.waitForSelector('.sb-prop:not([hidden])');
    assert.equal(await sp.textContent('.sb-keeps'), '그대로 두는 것: 제품 라벨 · CTA · 자막 · 컷 순서 · 음성');
    assert.equal((await sp.textContent('.sb-why')).length, '바꾼 이유: '.length + 120, 'reason capped at 120');
    // 3) 승인 직전에 다른 곳에서 같은 컷이 저장되면 → 저장하지 않고 다시 요청하라고 한다
    const b0 = store.boards[store.last]; b0.shots[0].text = '다른 탭'; b0.shots[0].rev++; const after = shots();
    await sp.click('.sb-ok'); await sp.waitForFunction(() => document.querySelector('.sb-prop').hidden);
    assert.deepEqual(shots(), after, 'nothing written over the newer version');
    // 4) 서버 제안에 기준 버전(expected)이 없으면 적용 버튼을 보여 주지 않는다
    await sp.reload(); await sp.waitForSelector('.sb-ask:not([hidden])');
    ss.proposeReply = (sh, ins) => ({ slot: sh.no, visual: 'C: ' + ins });
    await sp.fill('#sbAsk', '세 번째 컷을 느리게'); await sp.click('.sb-go');
    await sp.waitForFunction(() => /기준 버전을 확인할 수 없어/.test(document.querySelector('.sb-note').textContent));
    assert(await sp.isHidden('.sb-prop')); assert.equal(await sp.locator('.sb-ok').count(), 0);
    assert.deepEqual(shots(), after); assert.equal(ss.lastGenerate, undefined, 'no generate request');
    // 컷 2를 직접 지정했는데 서버가 컷 3 변경안을 주면: 변경안·승인 버튼 없음, 저장 0
    await sp.reload(); await sp.waitForSelector('.sb-ask:not([hidden])');
    ss.proposeReply = (sh, ins) => { const o = store.boards[store.last].shots[2]; return { slot: o.no, expected: o.rev, visual: 'X: ' + ins }; };
    const p0 = ss.proposes; await sp.fill('#sbAsk', '두 번째 컷을 더 밝게'); await sp.click('.sb-go');
    await sp.waitForFunction(() => /요청한 컷 2 대신 다른 컷/.test(document.querySelector('.sb-note').textContent));
    assert.equal(ss.proposes, p0 + 1); assert(await sp.isHidden('.sb-prop')); assert.equal(await sp.locator('.sb-ok').count(), 0); assert.deepEqual(shots(), after, 'nothing saved');
    for (const [l, re] of [['en', /Edit shot 2 yourself/], ['ja', /カット2の欄/], ['zh', /镜头 2 栏/], ['es', /la toma 2/]]) {
      await sp.goto(URL0 + '?lang=' + l + '&dirv1=1&dirpropose=1'); await sp.waitForSelector('.sb-ask:not([hidden])');
      ss.proposeReply = (sh) => ({ manual_edit: true, slot: sh.no });
      await sp.fill('#sbAsk', 'second shot music'); await sp.click('.sb-go');
      await sp.waitForFunction((src) => new RegExp(src).test(document.querySelector('.sb-note').textContent), re.source); }
    await sp.close();
  });
  await step('visitor counter (studio-traffic candidate): off without ?traffic=1; with it the footer shows today/total/online, keeps them across screens, sends only a random v4 id, and shows a dash, not 0, on failure', async () => {
    const vp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const vs = mock(vp, { credits: 300 });
    await vp.goto(URL0 + '#/make'); await vp.waitForSelector('.bigfoot'); await vp.waitForTimeout(500);
    assert.equal(await vp.locator('.rh-traffic').count(), 0); assert.equal(vs.traffic, undefined, 'no request without the flag');
    await vp.goto(URL0 + '?traffic=1#/make'); await vp.waitForSelector('.bigfoot .rh-traffic');
    await vp.waitForFunction(() => document.querySelector('.rh-traffic strong[data-k="total"]').textContent === '1,234');
    assert.equal(await vp.$eval('.rh-traffic', (e) => [...e.children].map((c) => c.textContent).join(' | ')), '오늘 56 | 누적 1,234 | 접속 중 3');
    assert.equal(vs.traffic.length, 1); assert.deepEqual(Object.keys(vs.traffic[0]), ['id']); assert.match(vs.traffic[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const id0 = vs.traffic[0].id;
    await vp.evaluate(() => { location.hash = '#/home'; }); await vp.waitForSelector('.bigfoot .rh-traffic', { state: 'attached' });
    assert.equal(await vp.textContent('.rh-traffic strong[data-k="today"]'), '56', 'values kept when the footer is redrawn');
    await vp.reload(); await vp.waitForSelector('.rh-traffic');
    await vp.waitForFunction(() => document.querySelector('.rh-traffic strong[data-k="today"]').textContent === '56');
    assert.equal(vs.traffic[vs.traffic.length - 1].id, id0, 'same browser id after reload');
    vs.trafficFail = true; await vp.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });   // 정상값 뒤 503 → 이전 숫자를 남기지 않는다
    await vp.waitForFunction(() => document.querySelector('.rh-traffic strong[data-k="today"]').textContent === '—');
    assert(await vp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    const fp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const fs2 = mock(fp, { credits: 300 }); fs2.trafficFail = true;
    await fp.goto(URL0 + '?traffic=1&lang=en#/make'); await fp.waitForSelector('.rh-traffic'); await fp.waitForTimeout(600); assert.equal(fs2.traffic.length, 1, 'request was made');
    assert.equal(await fp.$eval('.rh-traffic', (e) => [...e.children].map((c) => c.textContent).join(' | ')), 'Today — | Total — | Online —', 'failure shows dashes, never 0');
    assert.equal(vs.lastGenerate, undefined);
    await vp.close(); await fp.close();
  });
  await step('video import (CINEMA-01, ?vimport=1): MP4 saved privately at 0 credits with no generate call; a fresh browser on the same account plays it without re-picking the file; another account does not see it; wrong type/too long/server off/foreign upload URL/upload failure are refused with a no-credit message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vimp-')), mp4 = path.join(dir, 'cinema01.mp4'), long = path.join(dir, 'long.mp4'), webm = path.join(dir, 'x.webm');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2060ff:s=1920x1080:d=5.04:r=24', '-f', 'lavfi', '-i', 'sine=f=330:d=5.04', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', mp4]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=61:r=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', long]);
    fs.writeFileSync(webm, Buffer.from('1a45dfa3', 'hex'));
    const store = { jobs: [] }, gen = [];
    const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); const is = mock(ip, { credits: 300, vimpStore: store });
    await ip.addInitScript(() => { const o = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (b) { if (b && b.size != null) window.__vimpSent = (window.__vimpSent || []).concat([b.size]); return o.apply(this, arguments); }; });
    ip.on('request', (q) => { if (/functions\/v1\/studio$/.test(q.url()) && /"action":"(generate|plan)"/.test(q.postData() || '')) gen.push(q.postData()); });
    await ip.goto(URL0 + '#/jobs'); await ip.waitForSelector('.out-hd .filters'); await ip.waitForTimeout(300);
    assert.equal(await ip.locator('.vimp').count(), 0, 'off without the flag');
    await ip.goto(URL0 + '?vimport=1#/jobs'); await ip.waitForSelector('.vimp .vimp-btn');
    assert.match(await ip.textContent('.vimp-btn'), /영상 가져오기 · 0크레딧/); assert.match(await ip.textContent('.vimp-note'), /생성이 아니라.*크레딧이 들지 않고/);
    assert((await ip.$eval('.vimp-btn', (e) => e.getBoundingClientRect().height)) >= 44);
    await ip.setInputFiles('.vimp input[type=file]', mp4);
    await ip.waitForFunction(() => /저장했어요/.test(document.querySelector('.vimp-st').textContent));
    assert.deepEqual(await ip.evaluate(() => window.__vimpSent), [fs.statSync(mp4).size], 'the whole file, once'); assert.equal(store.puts, 1); assert.equal(store.putType, 'video/mp4');
    assert(Math.abs(store.lastStart.duration - 5.04) < 0.1, 'duration sent: ' + store.lastStart.duration); assert.equal(store.lastStart.type, 'video/mp4');
    assert.equal(gen.length, 0, 'no generate/plan request'); assert.equal(is.credits, 300); assert.equal(is.lastGenerate, undefined);
    const card = ip.locator('.job').first(); await card.waitFor();
    assert.match(await card.locator('.tags').textContent(), /가져온 영상.*0cr/);
    assert.equal(await card.locator('[data-a="reuse"]').count(), 0); assert.equal(await card.locator('[data-a="share"]').count(), 0); assert.equal(await card.locator('.qc').count(), 0);
    assert.equal(await ip.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll at 390px');
    if (SHOTS) await ip.screenshot({ path: path.join(SHOTS, 'vimport-saved.png') });
    // 새 브라우저(저장소 비어 있음) + 같은 계정: 파일을 다시 고르지 않고 열어 재생
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } }); const np = await ctx2.newPage(); const ns = mock(np, { credits: 300, vimpStore: store });
    await np.goto(URL0 + '#/jobs'); await np.waitForSelector('.job [data-a="pplay"]');
    assert.match(await np.locator('.job').first().locator('.tags').textContent(), /가져온 영상/);
    await np.click('.job [data-a="pplay"]'); await np.waitForFunction(() => { const v = document.querySelector('.job .screen video'); return v && v.readyState >= 1 && v.src.startsWith('blob:'); });
    assert.equal(ns.pm, 1, 'bytes came from private-media (owner only)'); assert.equal(store.starts, 1, 'no second upload');
    await ctx2.close();
    // 다른 계정: 보이지 않음
    const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 } }); const op = await ctx3.newPage(); mock(op, { credits: 300, vimpStore: store, vimpUser: 'u2' });
    await op.goto(URL0 + '#/jobs'); await op.waitForSelector('.out-hd .filters'); await op.waitForTimeout(300); assert.equal(await op.locator('.job').count(), 0); await ctx3.close();
    // 거절: 형식·길이(서버 요청 없음)
    const starts = store.starts;
    await ip.setInputFiles('.vimp input[type=file]', webm); await ip.waitForFunction(() => /MP4 또는 MOV만/.test(document.querySelector('.vimp-st').textContent));
    await ip.setInputFiles('.vimp input[type=file]', long); await ip.waitForFunction(() => /60초 이하/.test(document.querySelector('.vimp-st').textContent));
    assert.equal(store.starts, starts, 'refused locally without a server call');
    // 서버 미준비·외부 업로드 주소·업로드 실패: 크레딧 안 씀 문구, 저장 완료 처리 없음
    for (const [o, re] of [[{ vimpOff: true }, /아직 준비 중.*크레딧은 쓰지 않았어요/], [{ vimpBadUrl: 'https://evil.example/upload?token=t-up' }, /저장하지 못했어요.*크레딧은 쓰지 않았어요/], [{ vimpPutFail: true }, /저장하지 못했어요/]]) {
      const S2 = { jobs: [] }, xp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(xp, { credits: 300, vimpStore: S2, ...o }); const off = [];
      xp.on('request', (q) => { if (!q.url().startsWith('http://127.0.0.1') && !q.url().includes('hzobwciaqtbfaxxvcots.supabase.co')) off.push(q.url()); });
      await xp.goto(URL0 + '?vimport=1#/jobs'); await xp.waitForSelector('.vimp'); await xp.setInputFiles('.vimp input[type=file]', mp4);
      await xp.waitForFunction((r) => new RegExp(r).test(document.querySelector('.vimp-st').textContent), re.source);
      assert.equal(S2.finish || 0, 0, 'no finish call'); assert.equal(S2.jobs.length, 0); assert.equal(off.filter((u) => /evil/.test(u)).length, 0, 'nothing sent to a foreign host');
      assert.equal(await xp.getAttribute('.vimp-btn', 'aria-disabled'), null, 'button usable again'); await xp.close();
    }
    // 영어
    await ip.goto(URL0 + '?vimport=1&lang=en#/jobs'); await ip.waitForSelector('.vimp'); assert.match(await ip.textContent('.vimp-btn'), /Import video · 0 credits/);
    await ip.close();
  });
  await step('one-shot direction buttons (Open Generative AI benchmark): pick a shot + close-up/soft light/push-in → proposal with kept items first, honest local label; cancel keeps the original; approve saves only that shot; late server proposals dropped; no generate or credit request; KO/EN/JA at 390px', async () => {
    const store = { boards: {} };
    const dp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ds = mock(dp, { dirStore: store, credits: 300 });
    await dp.goto(URL0 + '?dirv1=1'); await dp.waitForSelector('.sb .sb-make');
    await dp.locator('form.quick textarea').first().fill('수분 크림 광고'); await dp.click('.sb-make');
    await dp.waitForFunction(() => document.querySelectorAll('.sb-shot').length === 3); await dp.waitForSelector('.sb-dir .sb-pre');
    const shots = () => store.boards[store.last].shots.map((x) => [x.text, x.rev]); const before = shots();
    assert.deepEqual(await dp.$$eval('.sb-pre', (b) => b.map((x) => x.textContent)), ['제품 클로즈업', '부드러운 조명', '천천히 다가가기']);
    assert.equal(await dp.getAttribute('.sb-dshot[data-no="1"]', 'aria-pressed'), 'true', 'shot 1 picked by default');
    const hs = await dp.$$eval('.sb-dir button', (b) => b.map((x) => x.getBoundingClientRect().height)); assert(Math.min(...hs) >= 44, 'buttons >= 44px');
    // 컷 2 + 부드러운 조명 → 변경안 먼저, 유지 항목, 화면 예시라는 표시
    await dp.click('.sb-dshot[data-no="2"]'); await dp.click('.sb-pre[data-pre="soft"]'); await dp.waitForSelector('.sb-prop:not([hidden])');
    assert(/컷 2 변경안/.test(await dp.textContent('.sb-prop strong')));
    assert.equal(await dp.inputValue('.sb-next'), before[1][0] + ' — 빛을 부드럽게 퍼뜨려 그림자를 옅게, 색은 그대로');
    assert.equal(await dp.textContent('.sb-keeps'), '그대로 두는 것: 제품 라벨 · 다른 컷 · CTA');
    assert(/서버 AI가 아니라 화면에서 만든 예시/.test(await dp.textContent('.sb-keep')), 'does not pretend to be the server');
    assert.deepEqual(shots(), before, 'proposal saves nothing');
    // 취소 → 원본 그대로
    await dp.click('.sb-no'); assert(await dp.isHidden('.sb-prop')); assert.deepEqual(shots(), before);
    // 컷 바꾸면 보던 변경안은 닫힌다
    await dp.click('.sb-pre[data-pre="close"]'); await dp.waitForSelector('.sb-prop:not([hidden])'); await dp.click('.sb-dshot[data-no="3"]'); assert(await dp.isHidden('.sb-prop'));
    // 컷 3 + 천천히 다가가기 → 승인 → 컷 3만 저장
    await dp.click('.sb-pre[data-pre="push"]'); await dp.waitForSelector('.sb-prop:not([hidden])'); await dp.click('.sb-ok');
    await dp.waitForFunction(() => document.querySelector('.sb-prop').hidden);
    const after = shots(); assert.deepEqual(after.slice(0, 2), before.slice(0, 2), 'other shots unchanged');
    assert.equal(after[2][0], before[2][0] + ' — 카메라가 천천히 앞으로 다가가다 끝에서 멈추게'); assert.equal(after[2][1], before[2][1] + 1);
    assert.equal(ds.lastGenerate, undefined, 'no generate request'); assert.equal(ds.lastAction, undefined, 'no credit request');
    await dp.close();
    // 서버 제안 모드: 기다리는 사이 계정이 바뀌면 늦게 온 제안을 버린다
    const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ss = mock(sp, { dirStore: store, credits: 300 });
    await sp.addInitScript((id) => localStorage.setItem('rh.dirBoard', id), store.last);
    await sp.goto(URL0 + '?dirv1=1&dirpropose=1'); await sp.waitForSelector('.sb-dir .sb-pre');
    ss.proposeDelay = 600; await sp.click('.sb-pre[data-pre="close"]');
    await sp.evaluate(() => { const v = JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u2', email: 'b@b.c' } });
      localStorage.setItem('vstudio.session', v); window.dispatchEvent(new StorageEvent('storage', { key: 'vstudio.session', newValue: v })); });
    await sp.waitForTimeout(1100); assert.equal(await sp.locator('.sb-prop:not([hidden])').count(), 0, 'late proposal dropped after the account changed');
    assert.equal(ss.proposes, 1); assert.deepEqual(shots(), after);
    await sp.close();
    // 영어·일본어 390px: 버튼 이름, 넘침 없음
    for (const [l, names, keep] of [['en', ['Product close-up', 'Soft lighting', 'Slow push-in'], 'Kept as is: Product label · Other shots · CTA'], ['ja', ['商品のクローズアップ', 'やわらかい照明', 'ゆっくり寄る'], 'そのまま残すもの: 商品ラベル · 他のカット · CTA']]) {
      const lp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(lp, { dirStore: store, credits: 300 });
      await lp.addInitScript((id) => localStorage.setItem('rh.dirBoard', id), store.last);
      await lp.goto(URL0 + '?lang=' + l + '&dirv1=1'); await lp.waitForSelector('.sb-dir .sb-pre');
      assert.deepEqual(await lp.$$eval('.sb-pre', (b) => b.map((x) => x.textContent)), names, l);
      await lp.click('.sb-pre[data-pre="soft"]'); await lp.waitForSelector('.sb-prop:not([hidden])'); assert.equal(await lp.textContent('.sb-keeps'), keep, l);
      assert(await lp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), l + ': no horizontal overflow');
      if (SHOTS) await lp.screenshot({ path: path.join(SHOTS, 'direct-' + l + '.png'), fullPage: false });
      await lp.close(); }
  });
  await step('canvas CAN-02: phones open in card view with title, how-to and tray on top; cards add/remove with 44px buttons; free layout keeps coordinates; no generate request', async () => {
    const cp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const cs = mock(cp, { credits: 300 }); const at = new Date().toISOString();
    cs.jobs = [{ id: 'c0000000-0000-4000-8000-000000000001', kind: 'image', model: 'flux-dev', input: { prompt: '책상 위의 책' }, status: 'COMPLETED', output: { type: 'image', url: 'http://127.0.0.1:8000/studio/originals/broll/object-book.jpg' }, cost: 4, created_at: at },
      { id: 'c0000000-0000-4000-8000-000000000002', kind: 'video', model: 'kling', input: { prompt: '책장이 넘어가는 영상' }, status: 'COMPLETED', output: { type: 'video', url: 'http://127.0.0.1:8000/tests/private-2s.mp4' }, cost: 40, created_at: at }];
    await cp.goto(URL0 + '#/canvas'); await cp.waitForSelector('.tray button');
    assert.equal((await cp.textContent('.cv-title')).trim(), '제작 캔버스'); assert(/카드 버튼/.test(await cp.textContent('.cv-desc')));
    assert.equal(await cp.getAttribute('.cv-mode [data-m="cards"]', 'aria-pressed'), 'true', 'card view by default on a phone');
    assert(await cp.$eval('.cv-how', (d) => d.open), 'how-to open while the canvas is empty'); assert(await cp.isVisible('.cv-empty')); assert(!(await cp.isVisible('.board-wrap')));
    assert(await cp.evaluate(() => !!(document.querySelector('.cv-tray').compareDocumentPosition(document.querySelector('.clist')) & 4)), 'tray above the cards');
    await cp.locator('.tray button').nth(0).click(); await cp.locator('.tray button').nth(1).click();
    assert.equal(await cp.locator('.ccard').count(), 2); assert.equal(await cp.locator('.tray button[aria-pressed="true"]').count(), 2);
    assert.equal(await cp.locator('.ccard').nth(0).locator('[data-a]').count(), 3, 'image: video/bg/upscale'); assert.equal(await cp.locator('.ccard').nth(1).locator('[data-a]').count(), 1, 'video: smooth');
    const hs = await cp.$$eval('.ccard button,.cv-mode button,.cv-how summary', (b) => b.map((x) => x.getBoundingClientRect().height)); assert(Math.min(...hs) >= 44, 'buttons >= 44px: ' + Math.min(...hs));
    assert(await cp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    if (SHOTS) await cp.screenshot({ path: path.join(SHOTS, 'canvas-cards.png'), fullPage: true });
    await cp.locator('.ccard .cc-rm').nth(1).click(); assert.equal(await cp.locator('.ccard').count(), 1);
    const saved = await cp.evaluate(() => JSON.parse(localStorage.getItem('vstudio.board.u1')).nodes); assert.equal(saved.length, 1); assert(typeof saved[0].x === 'number' && typeof saved[0].y === 'number', 'coordinates kept');
    await cp.click('.cv-mode [data-m="free"]'); await cp.waitForSelector('.node');
    assert.equal(await cp.$eval('.node', (e) => e.style.left), saved[0].x + 'px', 'free layout uses the stored coordinates');
    await cp.reload(); await cp.waitForSelector('.node'); assert.equal(await cp.getAttribute('.cv-mode [data-m="free"]', 'aria-pressed'), 'true', 'mode remembered');
    await cp.click('.cv-mode [data-m="cards"]'); await cp.waitForSelector('.ccard'); await cp.waitForTimeout(1200);
    assert.equal(cs.lastGenerate, undefined, 'no generate request'); assert(cs.board && cs.board.data.nodes.length === 1, 'board saved for the account');
    for (const [l, ti] of [['en', 'Production canvas'], ['ja', '制作キャンバス'], ['zh', '创作画布'], ['es', 'Lienzo de producción']]) {
      await cp.goto(URL0 + '?lang=' + l + '#/canvas'); await cp.waitForSelector('.cv-title'); assert.equal((await cp.textContent('.cv-title')).trim(), ti, l); }
    await cp.close();
  });
  await step('canvas: a board change right before switching accounts is never written to the next account', async () => {
    const cp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const cs = mock(cp, { expUrl: 'priv' });
    await cp.addInitScript(() => localStorage.setItem('vstudio.canvasMode', '"free"'));   // 자유 배치(확대 단추)로 보드를 바꾼다
    await cp.goto(URL0 + '#/canvas'); await cp.waitForSelector('.tray button'); await cp.click('.tray button'); await cp.waitForSelector('.node');
    await cp.waitForTimeout(1400); assert(cs.board && cs.board.user_id, 'control: a normal change is saved for the signed-in user');
    cs.board = undefined; await cp.click('[data-z="+"]');   // 보드 변경 → 1초 뒤 저장 예약
    await cp.evaluate(() => { const v = JSON.stringify({ access_token: 't2', refresh_token: 'r2', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u2', email: 'b@b.c' } });
      localStorage.setItem('vstudio.session', v); window.dispatchEvent(new StorageEvent('storage', { key: 'vstudio.session', newValue: v })); });   // 다른 탭에서 계정 B로 로그인(로그아웃 없이 바뀜)
    await cp.waitForTimeout(1800);
    assert.equal(cs.board, undefined, 'account A board is not written under account B: ' + JSON.stringify(cs.board && { user: cs.board.user_id, nodes: cs.board.data && cs.board.data.nodes.length }));
    await cp.close();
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
    await page.click('.topup .pack:has-text("₩25,900")'); await page.waitForTimeout(300);
    assert.equal(await page.locator('.payzone .pay-agree').count(), 0, 'KRW (Toss) keeps the Korean refund terms, no extra consent');
    await page.click('.methods .chip:has-text("Stripe")');
    assert(await page.isVisible('.pack:has-text("$15.00")'));
    const before = Number((await page.textContent('#creditNum')).replace(/,/g, ''));
    await page.click('.topup .pack:has-text("$15.00")');
    // 해외(달러) 결제는 환불 조건 동의 전에는 결제로 넘어가지 않는다
    assert(await page.isVisible('.payzone .pay-agree input'), 'USD checkout shows refund consent');
    assert.equal(await page.getAttribute('.payzone .pay-agree a', 'href'), 'legal.html?doc=refund&lang=ko');
    const n0 = (st.payCalls || []).filter((c) => c.action === 'stripe-checkout').length;
    await page.click('.payzone .go'); await page.waitForTimeout(300);
    assert.equal((st.payCalls || []).filter((c) => c.action === 'stripe-checkout').length, n0, 'no checkout before consent');
    assert.match(await page.textContent('#view'), /환불 조건에 동의해야/);
    await page.check('.payzone .pay-agree input'); await page.click('.payzone .go');
    await page.waitForFunction((b) => { const n = document.querySelector('#creditNum'); return !!n && Number(n.textContent.replace(/,/g, '')) === b + 1000; }, before, { timeout: 15000 });   // 결제 후 돌아오는 새 문서가 그려지기 전에는 잔액 칸이 없다
    assert(st.payCalls.some((c) => c.action === 'stripe-confirm' && c.sessionId === 'cs_test_returnedsession'));
    assert(st.payCalls.some((c) => c.action === 'stripe-checkout' && c.refundTerms === '2026-12-20'), 'consent version sent with the order');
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
    await pp.addInitScript(() => localStorage.setItem('vstudio.ppfull', '1'));   // 팀 확인용 전체 보기
    await step('paypal-only: one method, USD packs, monthly plans via PayPal', async () => {
      await pp.goto(URL0 + '#/credits'); await pp.waitForSelector('.methods .chip');
      assert.equal(await pp.locator('.methods .chip').count(), 1); assert.equal(await pp.textContent('.methods .chip'), 'PayPal');
      assert(await pp.isVisible('.pack:has-text("$15.00")'));
      assert.equal(await pp.locator('.subsec .pack').count(), 2);
      await pp.click('.subsec .pack:has-text("$9.00") button'); await pp.waitForSelector('.subsec .fake-pp');
      assert(pst.payCalls.some((c) => c.action === 'paypal-sub-plan' && c.planId === 'monthly-basic'));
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
      await pp.click('.subsec .pack:has-text("$240.00") button'); await pp.waitForSelector('.subsec .fake-pp');
      assert(pst.payCalls.some((c) => c.action === 'paypal-sub-plan' && c.planId === 'yearly-pro'));
      await pp.click('.subsec .billsw button[data-b="month"]'); assert.equal(await pp.locator('.subsec .pack:has-text("/월")').count(), 2);
      if (SHOTS) await pp.screenshot({ path: path.join(SHOTS, 'credits-paypal.png'), fullPage: true });
    });
    await pp.close();
  }

  // PayPal 첫 출시 범위(Starter 1회 충전만) + 끊긴 결제 복구: 새 주문 대신 기존 주문부터 확인
  {
    const pq = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const qs = mock(pq, { paypalOnly: true });
    const sdk = []; pq.on('request', (r) => { if (r.url().startsWith('https://www.paypal.com/')) sdk.push(r.url()); });
    await pq.route('https://www.paypal.com/**', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.paypal={Buttons:function(o){return{render:function(el){window.__ppOpts=o;el.insertAdjacentHTML("beforeend","<div class=fake-pp>PayPal</div>");}};}};' }));
    const pend = () => pq.evaluate(() => JSON.parse(localStorage.getItem('vstudio.ppPending') || 'null'));
    const toastHas = (re) => pq.waitForFunction((src) => { const t = document.querySelector('#toastText'); return t && new RegExp(src).test(t.textContent); }, re.source, { timeout: 6000 }).catch(async (e) => { throw new Error('toast: ' + await pq.evaluate(() => (document.querySelector('#toastText') || {}).textContent) + ' | caps ' + JSON.stringify(qs.ppCaps) + ' | ' + e.message); });
    await step('paypal launch scope: Starter only, no plans, wallet-only SDK, order saved to account', async () => {
      await pq.goto(URL0 + '#/credits'); await pq.waitForSelector('.methods .chip');
      assert.equal(await pq.locator('.subsec .pack').count(), 0, 'no subscriptions at launch');
      assert.equal(await pq.locator('.topup .pack').count(), 1); assert(await pq.isVisible('.topup .pack:has-text("$5.00")')); assert(!(await pq.isVisible('.pack:has-text("$15.00")')));
      await pq.click('.topup .pack:has-text("300 cr")'); await pq.waitForSelector('.payzone .fake-pp');
      assert(sdk.some((u) => /disable-funding=card,credit,paylater/.test(u)), 'guest card off: ' + sdk.join('|'));
      assert.equal(await pq.evaluate(() => window.__ppOpts.createOrder()), 'PPORDER1');
      const p = await pend(); assert.equal(p.orderId, 'PPORDER1'); assert.equal(p.user, 'u1'); assert.equal(p.credits, 300);
      // 환불 조건 동의 전에는 PayPal 창을 열지 않고, 동의하면 연다. 주문에 약관 버전이 함께 간다
      assert(await pq.isVisible('.payzone .pay-agree input'));
      assert.equal(await pq.evaluate(() => window.__ppOpts.onClick({}, { resolve: () => 'ok', reject: () => 'no' })), 'no');
      assert.match(await pq.textContent('#view'), /환불 조건에 동의해야/);
      await pq.check('.payzone .pay-agree input');
      assert.equal(await pq.evaluate(() => window.__ppOpts.onClick({}, { resolve: () => 'ok', reject: () => 'no' })), 'ok');
      assert(qs.payCalls.some((c) => c.action === 'paypal-create' && c.refundTerms === '2026-12-20'));
    });
    await step('paypal: USD charge is stated in every language; ja/es show US$ (not yen/pesos)', async () => {
      assert.match(await pq.textContent('.payzone .ppcur'), /미국 달러\(USD\)로 청구돼요.*한국에서 만든 PayPal 계정으로는 결제가 안 될 수 있어요/);
      assert.match(await pq.textContent('.payzone .ppseller'), /판매자: JANDA.*레마스AI 크레딧.*결제가 확인된 뒤에만/, 'seller and product shown (PAY-1224)');
      assert(qs.payCalls.filter((c) => c.action === 'paypal-create').every((c) => !('amount' in c) && !('price' in c) && !('value' in c) && !('currency' in c)), 'the browser never sends an amount');
      assert.equal(await pq.locator('a[href*="checkout.html"]').count(), 0, 'never sends Rhemas buyers to the AI Bible checkout');
      for (const [lang, re] of [['ja', /米ドル\(USD\)で請求.*円での請求ではありません/], ['es', /dólares estadounidenses \(USD\), no en pesos.*comisión/], ['en', /Charged in US dollars \(USD\)/]]) {
        const lp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(lp, { paypalOnly: true, lang });
        await lp.route('https://www.paypal.com/**', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.paypal={Buttons:function(o){return{render:function(el){el.insertAdjacentHTML("beforeend","<div class=fake-pp>PayPal</div>");}};}};' }));
        await lp.goto(URL0 + '?lang=' + lang + '#/credits'); await lp.waitForSelector('.topup .pack');
        const price = await lp.textContent('.topup .pack');
        if (lang === 'en') assert.match(price, /(^|[^S])\$5\.00/); else assert.match(price, /US\$5\.00/, lang + ': ' + price);
        assert.doesNotMatch(price, /¥|CLP|€/, lang);
        await lp.click('.topup .pack'); await lp.waitForSelector('.payzone .fake-pp');
        assert.match(await lp.textContent('.payzone .ppcur'), re, lang);
        await lp.close();
      }
    });
    await step('trust line matches open payment methods: no guest-card claim; "not open" when none', async () => {
      const cases = [['en', { payOff: true }, /Payments are not open yet/], ['es', { payOff: true }, /Los pagos aún no están abiertos/], ['ja', { paypalOnly: true }, /決済の確認後にクレジットを付与/], ['en', { paypalOnly: true }, /Credits are added once the payment is confirmed/]];
      for (const [lang, o, re] of cases) {
        const tp = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(tp, Object.assign({ lang }, o));
        await tp.route('https://www.paypal.com/**', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.paypal={Buttons:function(){return{render:function(){}};}};' }));
        await tp.goto(URL0 + '?lang=' + lang + '#/credits'); await tp.waitForSelector('.trust-t');
        await tp.waitForFunction((src) => new RegExp(src).test(document.querySelector('.trust-t').textContent), re.source, { timeout: 6000 });
        const body = await tp.evaluate(() => document.body.innerText);
        assert.doesNotMatch(body, /without a PayPal account|PayPalアカウントなしでも|aunque no tengas cuenta de PayPal|没有 PayPal 账户也能/, lang);
        await tp.close();
      }
    });
    await step('paypal: Australian English sees US$ so $ is not read as AUD', async () => {
      const ctx = await browser.newContext({ locale: 'en-AU', viewport: { width: 390, height: 844 } }); const ap = await ctx.newPage(); mock(ap, { paypalOnly: true, lang: 'en' });
      await ap.goto(URL0 + '?lang=en#/credits'); await ap.waitForSelector('.topup .pack');
      assert.match(await ap.textContent('.topup .pack'), /US\$5\.00/); await ctx.close();
    });
    await step('paypal: connection drop after approve → check again (no new order) → confirmed with balance', async () => {
      qs.ppCapFail = [[500, 'fail']]; const bal0 = qs.credits;
      await pq.evaluate(() => window.__ppOpts.onApprove({ orderID: 'PPORDER1' }));
      await pq.waitForSelector('.payzone button:has-text("다시 확인")');
      assert.match(await pq.textContent('.paynote'), /다시 결제하지 말고/); assert.equal(await pq.locator('.payzone .fake-pp').count(), 0, 'no pay button while unsure');
      assert.ok(!(await pq.isVisible('#toast')) || !/확인됐어요/.test(await pq.textContent('#toastText')), 'no done before server confirms');
      await pq.click('.payzone button:has-text("다시 확인")');
      await toastHas(/300 크레딧 결제가 확인됐어요 · 지금 잔액/);
      assert.match(await pq.textContent('#toastText'), new RegExp((bal0 + 300).toLocaleString('en-US')));
      assert.equal(await pend(), null); assert.equal(qs.ppOrders, 1, 'one order only'); assert.deepEqual(qs.ppCaps, ['PPORDER1', 'PPORDER1']);
    });
    await step('paypal: reload with an approved order → recovered once; already-confirmed is not paid twice', async () => {
      qs.ppCaps = []; qs.ppBonus = 60;
      await pq.evaluate(() => localStorage.setItem('vstudio.ppPending', JSON.stringify({ orderId: 'PPORDER7', user: 'u1', pkg: 'starter', credits: 300, at: Date.now() })));
      await pq.reload(); await toastHas(/300 크레딧 결제가 확인됐어요.*보너스 \+60 포함/);
      assert.deepEqual(qs.ppCaps, ['PPORDER7']); assert.equal(await pend(), null); qs.ppBonus = 0;
      const c0 = qs.credits;
      await pq.evaluate(() => localStorage.setItem('vstudio.ppPending', JSON.stringify({ orderId: 'PPORDER7', user: 'u1', pkg: 'starter', credits: 300, at: Date.now() })));
      await pq.reload(); await toastHas(/이미 확인된 결제예요/);
      assert.equal(qs.credits, c0, 'no double grant'); assert.equal(await pend(), null);
    });
    await step('paypal: not approved yet → tell once, then choose check again or new payment', async () => {
      qs.ppCaps = []; qs.ppCapFail = [[402, 'payment_not_completed'], [402, 'payment_not_completed']];
      await pq.evaluate(() => localStorage.setItem('vstudio.ppPending', JSON.stringify({ orderId: 'PPORDER8', user: 'u1', pkg: 'starter', credits: 300, at: Date.now() })));
      await pq.reload(); await toastHas(/아직 완료되지 않았어요/);
      await pq.click('.topup .pack:has-text("300 cr")'); await pq.waitForSelector('.payzone button:has-text("새로 결제하기")');
      assert.equal(qs.ppCaps.length, 2, 'checks the saved order before showing a pay button'); assert.equal((await pend()).orderId, 'PPORDER8');
      await pq.click('.payzone button:has-text("새로 결제하기")'); await pq.waitForSelector('.payzone .fake-pp'); assert.equal(await pend(), null);
    });
    await step('paypal: another account\u2019s saved order is ignored; cancel before approve clears it', async () => {
      qs.ppCaps = [];
      await pq.evaluate(() => localStorage.setItem('vstudio.ppPending', JSON.stringify({ orderId: 'PPORDER9', user: 'u2', pkg: 'starter', credits: 300, at: Date.now() })));
      await pq.reload(); await pq.waitForSelector('.methods .chip'); await pq.waitForTimeout(400);
      assert.deepEqual(qs.ppCaps, [], 'not this user');
      await pq.click('.topup .pack:has-text("300 cr")'); await pq.waitForSelector('.payzone .fake-pp');
      await pq.evaluate(() => window.__ppOpts.createOrder()); qs.ppCapFail = [[402, 'payment_not_completed']];
      await pq.evaluate(() => window.__ppOpts.onCancel());
      await pq.waitForFunction(() => !localStorage.getItem('vstudio.ppPending') || JSON.parse(localStorage.getItem('vstudio.ppPending')).user !== 'u1', null, { timeout: 5000 });
      assert.match(await pq.textContent('.paynote'), /결제를 취소했어요/);
    });
    await pq.close();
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
      assert.equal(await rp.locator('.view .rgame').isVisible(), false, 'home strip stays off while the Rhemas Day card is inactive');
      assert.equal(await rp.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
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
    // 메일 링크를 여는 순간 연결이 끊겨도 로그인은 유지(서명 정보에서 계정 확인)
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = b64({ alg: 'HS256' }) + '.' + b64({ sub: 'u9', email: 'a@b.c', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
    const ep = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(ep, { login: false, userDown: true });
    await ep.goto(URL0 + '?lang=ko#access_token=' + jwt + '&refresh_token=ref&expires_in=3600&type=magiclink');
    await ep.waitForFunction(() => !!localStorage.getItem('vstudio.session'));
    assert.equal(JSON.parse(await ep.evaluate(() => localStorage.getItem('vstudio.session'))).user.id, 'u9');
    assert.doesNotMatch(ep.url(), /access_token/);
    await ep.close();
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
      await sp.goto(URL0 + '#/'); await sp.waitForSelector('.mk-strip .mk-sol'); assert.equal(await sp.locator('.mk-strip .mk-sol').count(), 4);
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
    await step('fun: fun recipes show no free-credit badge (sign-up credits not promised), and "surprise me" fills a topic', async () => {
      await sp.goto(URL0 + '#/make'); await sp.waitForSelector('.mk-themes');
      await sp.click('.mk-themes .chip[data-th="fun"]'); assert.equal(await sp.locator('.mk-rc:not([hidden])').count(), 4);
      assert.equal(await sp.locator('.mk-rc:not([hidden]) .free, .preset .free').count(), 0);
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
      await sp.goto(URL0 + '#/originals'); await sp.waitForSelector('.or-player video');
      assert(await sp.isVisible('.nav a[href="#/originals"]'));
      assert.equal(await sp.locator('.or-st').count(), 4); assert.equal(await sp.locator('.or-bv').count(), 15); assert.equal(await sp.locator('.or-il').count(), 5);
      for (const f of ['anime-230am.mp4', 'style/manga.jpg', 'broll/arch-waterfall.mp4', 'broll/arch-waterfall.jpg']) {
        const r = await sp.request.get(URL0.replace(/\?.*$/, '').replace(/#.*$/, '') + 'originals/' + f); assert.equal(r.status(), 200, f);
      }
      await sp.evaluate(() => { const v = document.querySelector('#or-anime .or-player video'); Object.defineProperty(v, 'currentTime', { get: () => 10, configurable: true }); v.dispatchEvent(new Event('timeupdate')); });
      assert.match(await sp.textContent('.or-cap'), /아침/);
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
    const gp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(gp, { login: false, intro: true });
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
      await gp.click('#emailAlt'); assert.equal(await gp.locator('#loginModal input[type=checkbox]:visible').count(), 0, 'no marketing consent in sign-in; it lives in settings only');
      assert.deepEqual(JSON.parse(await gp.evaluate(() => localStorage.getItem('vstudio.src'))).utm_source, 'instagram');
    });
    await step('ads: after sign-in, only the first-touch source is saved once (no marketing consent)', async () => {
      await gp.fill('#loginEmail', 'n@b.c'); await gp.click('#loginForm button[type=submit]'); for (let i = 0; i < 50 && !gst.otp; i++) await gp.waitForTimeout(100); assert(gst.otp, 'sign-in link requested');
      await gp.goto(URL0 + '?via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await gp.waitForFunction(() => !!localStorage.getItem('vstudio.srcSent.u9'));
      assert.equal(gst.mkt, undefined, 'sign-in never turns on marketing'); assert.equal(gst.src.p_src.utm_campaign, 'dec');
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); mock(page);
    await step('event: hidden from home and menu; the challenge page still opens directly; shop wizard opens the video maker with a vertical promo prompt', async () => {
      await page.goto(URL0 + '#/'); await page.waitForSelector('form.quick'); assert.equal(await page.locator('.ev-banner').count(), 0, 'no event banner on home');
      assert(!(await page.isVisible('.nav a[href="#/event"]')), 'event link hidden'); await page.goto(URL0 + '#/event');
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
    assert.equal(await sp.inputValue('#shareUrl'), 'https://rhemastudio.ai/s/abc1234567', 'share links always use the RHEMAS domain');
    const x = await sp.getAttribute('#shareGrid a:has-text("X")', 'href');
    assert(decodeURIComponent(x).includes('rhemastudio.ai/s/abc1234567?utm_source=x&utm_medium=share'), 'utm on the share link: ' + decodeURIComponent(x));
    assert(await sp.isVisible('#shareGrid a:has-text("Telegram")'));
    assert.deepEqual(await sp.locator('.sh-app').allTextContents(), ['Instagram', 'TikTok', 'YouTube Shorts']);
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
  await step('phone save: video goes to the share sheet (Save Video → Photos); closing it stops there; expired touch offers one tap; no share sheet downloads; desktop still downloads', async () => {
    const at = new Date().toISOString();
    const job = { id: 'e5555555-5555-4555-8555-555555555555', kind: 'video', model: 'kling', input: { prompt: '사진첩 저장' }, status: 'COMPLETED', cost: 40, created_at: at, output: { type: 'video', url: 'http://127.0.0.1:8000/tests/private-2s.mp4' } };
    for (const mode of ['ok', 'abort', 'expired', 'none']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true });
      await ctx.addInitScript((m) => { window.__sh = []; if (m === 'none') { delete Navigator.prototype.share; delete Navigator.prototype.canShare; return; }
        navigator.canShare = (d) => !!(d && d.files); let n = 0;
        navigator.share = (d) => { window.__sh.push(d.files.map((f) => f.name + '|' + f.type + '|' + f.size)); n++;
          if (m === 'abort') return Promise.reject(new DOMException('x', 'AbortError'));
          if (m === 'expired' && n === 1) return Promise.reject(new DOMException('x', 'NotAllowedError')); return Promise.resolve(); }; }, mode);
      const pg = await ctx.newPage(); mock(pg, { seedJobs: [job] });
      await pg.goto(URL0 + '?lang=ko#/jobs'); await pg.waitForSelector('.grid .job [data-a="save"]');
      const dl = pg.waitForEvent('download', { timeout: 4000 }).catch(() => null);
      await pg.click('.grid .job [data-a="save"]'); const d = await dl; await pg.waitForTimeout(300);
      const sh = await pg.evaluate(() => window.__sh);
      if (mode === 'none') { assert(d && /^rhema-e5555555\.mp4$/.test(d.suggestedFilename()), 'no share sheet: download'); }
      else {
        assert.equal(d, null, mode + ': no download when the share sheet is used');
        assert.match(sh[0][0], /^rhema-e5555555\.mp4\|video\/mp4\|\d{4,}$/, mode + ': the video file itself goes to the share sheet');
        if (mode === 'expired') { await pg.waitForSelector('#toast:not([hidden])'); assert.equal((await pg.textContent('#toastAct')).trim(), '사진첩에 저장');
          await pg.click('#toastAct'); await pg.waitForFunction(() => window.__sh.length === 2); }
        else assert.equal(sh.length, 1, mode + ': asked once');
      }
      await ctx.close();
    }
    const dp = await browser.newPage({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
    await dp.addInitScript(() => { window.__sh = 0; navigator.canShare = () => true; navigator.share = () => { window.__sh++; return Promise.resolve(); }; });
    mock(dp, { seedJobs: [job] }); await dp.goto(URL0 + '?lang=ko#/jobs'); await dp.waitForSelector('.grid .job [data-a="save"]');
    const [d2] = await Promise.all([dp.waitForEvent('download'), dp.click('.grid .job [data-a="save"]')]);
    assert.match(d2.suggestedFilename(), /\.mp4$/); assert.equal(await dp.evaluate(() => window.__sh), 0, 'desktop never opens the share sheet'); await dp.close();
  });

  await step('phone save account isolation (MOBILE-SAVE-1225): retry button and download fallback never hand account A\'s video over after logout; same account still falls back', async () => {
    const at = new Date().toISOString();
    const job = { id: 'e6666666-6666-4666-8666-666666666666', kind: 'video', model: 'kling', input: { prompt: '계정 격리' }, status: 'COMPLETED', cost: 40, created_at: at, output: { type: 'video', url: 'http://127.0.0.1:8000/tests/private-2s.mp4' } };
    for (const mode of ['retry-after-logout', 'pending-then-logout', 'error-same-account']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true });
      await ctx.addInitScript((m) => { window.__sh = 0; navigator.canShare = () => true;
        navigator.share = () => { window.__sh++;
          if (m === 'retry-after-logout') return Promise.reject(new DOMException('x', 'NotAllowedError'));
          if (m === 'pending-then-logout') return new Promise((ok, no) => { window.__fail = () => no(new Error('target failed')); });
          return Promise.reject(new Error('target failed')); }; }, mode);
      const pg = await ctx.newPage(); mock(pg, { seedJobs: [job] }); let dls = 0; pg.on('download', () => { dls++; });
      await pg.goto(URL0 + '?lang=ko#/jobs'); await pg.waitForSelector('.grid .job [data-a="save"]');
      await pg.click('.grid .job [data-a="save"]'); await pg.waitForFunction(() => window.__sh === 1);
      if (mode === 'retry-after-logout') {
        await pg.waitForSelector('#toast:not([hidden])'); assert.equal((await pg.textContent('#toastAct')).trim(), '사진첩에 저장');
        await pg.evaluate(() => document.getElementById('logoutBtn').click()); await pg.waitForFunction(() => !localStorage.getItem('vstudio.session'));
        assert(await pg.locator('#toast').isHidden(), 'retry toast removed on logout');
        await pg.evaluate(() => document.getElementById('toastAct').click()); await pg.waitForTimeout(400);
        assert.equal(await pg.evaluate(() => window.__sh), 1, 'no second share after logout');
      } else if (mode === 'pending-then-logout') {
        await pg.evaluate(() => document.getElementById('logoutBtn').click()); await pg.waitForFunction(() => !localStorage.getItem('vstudio.session'));
        await pg.evaluate(() => window.__fail()); await pg.waitForTimeout(800);
        assert.equal(dls, 0, 'no download fallback of the old account\'s video');
      } else { await pg.waitForTimeout(800); assert.equal(dls, 1, 'same account: a failed share falls back to download'); }
      await ctx.close();
    }
  });

  await step('help: guests (not signed up yet, incl. business leads) get an email contact next to sign-in, in 5 languages; signed-in users keep the ticket form', async () => {
    for (const [lang, re] of [['ko', /이메일로 물어보세요/], ['en', /Ask us by email/], ['ja', /メール/], ['zh', /邮件/], ['es', /Escríbenos/]]) {
      const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pg, { login: false });
      await pg.goto(URL0 + '?lang=' + lang + '#/help'); await pg.waitForSelector('.hp-mail');
      assert.match(await pg.textContent('.hp-mail'), re, lang);
      const href = await pg.getAttribute('.hp-mail a', 'href'); assert.match(href, /^mailto:[^@?\s]+@[^?\s]+\?subject=/, lang + ': mailto with a subject');
      assert(await pg.isVisible('.hp-form #cl'), lang + ': sign-in button stays'); await pg.close();
    }
    const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(sp, {});
    await sp.goto(URL0 + '?lang=ko#/help'); await sp.waitForSelector('.hp-f'); assert.equal(await sp.locator('.hp-mail').count(), 0, 'signed in: ticket form only'); await sp.close();
  });

  await step('old github.io address moves to the same page on rhemastudio.ai (path, query and hash kept); other pages are not touched', async () => {
    const fs2 = require('fs'), path2 = require('path');
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } }); const landed = [];
    await pg.route('https://aiaijungle.github.io/**', (r) => { const u = new URL(r.request().url()); let f = u.pathname.replace(/^\/vibe-ebook/, ''); if (f.endsWith('/')) f += 'index.html';
      return r.fulfill({ status: 200, contentType: 'text/html', body: fs2.readFileSync(path2.join(ROOT, f)) }); });
    await pg.route('https://rhemastudio.ai/**', (r) => { landed.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p id=ok>new home</p>' }); });
    for (const [from, to] of [['/vibe-ebook/studio/?lang=en&utm_source=x#/invite', 'https://rhemastudio.ai/studio/?lang=en&utm_source=x#/invite'],
      ['/vibe-ebook/studio/legal.html?doc=privacy', 'https://rhemastudio.ai/studio/legal.html?doc=privacy'], ['/vibe-ebook/studio/share/ko.html?ref=abc1234', 'https://rhemastudio.ai/studio/share/ko.html?ref=abc1234']]) {
      await pg.goto('https://aiaijungle.github.io' + from); await pg.waitForSelector('#ok'); assert.equal(pg.url(), to, from); }
    await pg.close();
  });

  await step('invite sheet: #/invite, sidebar and credits open it; my ref code and per-channel utm on every link; reward text from the server; five languages; logged out asks to log in', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const pg = await ctx.newPage(); mock(pg);
    await pg.goto(URL0 + '#/invite'); await pg.waitForSelector('#inviteModal:not([hidden]) #invCh [data-ch="kakao"]');
    await pg.waitForFunction(() => /ref=abc1234/.test(document.querySelector('#invUrl').textContent));
    assert.equal(await pg.evaluate(() => location.hash), '#/', 'invite link lands on home');
    assert.equal(await pg.textContent('#invTitle'), '친구를 레마스에 초대하기');
    assert.match(await pg.textContent('#invSub'), /10 크레딧.*15%.*10명/); assert.match(await pg.textContent('#invStat'), /가입 0명/);
    assert.deepEqual(await pg.$$eval('#invCh [data-ch]', (b) => b.map((x) => x.dataset.ch)), ['copy', 'kakao', 'ig', 'sms', 'threads']);
    const sms = decodeURIComponent(await pg.getAttribute('#invCh [data-ch="sms"]', 'href')); assert.match(sms, /^sms:\?&body=.*ref=abc1234&utm_source=sms&utm_medium=invite/);
    const th = decodeURIComponent(await pg.getAttribute('#invCh [data-ch="threads"]', 'href')); assert.match(th, /threads\.net\/intent\/post\?text=.*ref=abc1234&utm_source=threads/);
    await pg.click('#invCh [data-ch="copy"]'); await pg.waitForTimeout(200);
    assert.match(await pg.evaluate(() => navigator.clipboard.readText()), /ref=abc1234&utm_source=link&utm_medium=invite/);
    assert(await pg.evaluate(() => document.documentElement.scrollWidth <= 390), 'fits 390px');
    await pg.keyboard.press('Escape'); assert.equal(await pg.isHidden('#inviteModal'), true, 'Escape closes');
    await pg.goto(URL0 + '#/credits'); await pg.waitForSelector('.refbox button'); await pg.click('.refbox button'); await pg.waitForSelector('#inviteModal:not([hidden])');
    await pg.click('#invClose'); assert.equal(await pg.isHidden('#inviteModal'), true);
    assert.equal(await pg.getAttribute('#inviteLink', 'href'), '#/invite');
    for (const [lg, ch, re] of [['en', 'wa', /Invite friends to RHEMAS/], ['ja', 'line', /RHEMASに招待/], ['zh', 'wa', /邀请好友/], ['es', 'wa', /Invita a tus amigos/]]) {
      await pg.goto(URL0 + '?lang=' + lg + '#/invite'); await pg.waitForSelector('#inviteModal:not([hidden]) #invCh [data-ch="' + ch + '"]');
      assert.match(await pg.textContent('#invTitle'), re, lg); assert.equal(await pg.locator('#invCh [data-ch="kakao"]').count(), 0, lg + ': Kakao only in Korean');
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= 390), lg + ' fits'); }
    await ctx.close();
    const op = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(op, { login: false });
    await op.goto(URL0 + '#/invite'); await op.waitForSelector('#inviteModal:not([hidden]) #invLogin button');
    assert.doesNotMatch(await op.textContent('#invUrl'), /ref=/, 'no ref code when logged out'); assert.match(await op.textContent('#invSub'), /로그인하면/);
    await op.click('#invLogin button'); await op.waitForSelector('#loginModal:not([hidden])'); assert.equal(await op.isHidden('#inviteModal'), true);
    await op.close();
  });

  await step('security: hostile text in prompts, model names, share data and job errors never runs; other people\'s shared videos cannot be saved with a right click', async () => {
    const X = '<img src=x onerror="window.__x=9"><svg onload="window.__x=10">';
    const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mock(pg, { seedJobs: [{ id: 'b5555555-5555-4555-8555-555555555555', kind: 'video', model: X, input: { prompt: X, aspect: X }, status: 'FAILED', error: X, cost: 1, refunded: true, created_at: new Date().toISOString() },
      { id: 'b6666666-6666-4666-8666-666666666666', kind: 'image', model: 'flux-dev', input: { prompt: X }, status: 'COMPLETED', output: { type: 'image', url: 'javascript:window.__x=11' }, cost: 1, created_at: new Date().toISOString() }] });
    for (const r of ['#/jobs', '#/s/xss1234567']) { await pg.goto(URL0 + r); await pg.waitForTimeout(1500);
      assert.equal(await pg.evaluate(() => window.__x), undefined, r + ': injected code ran');
      assert.equal(await pg.locator('#view img[src="x"], #view svg[onload]').count(), 0, r + ': injected tag rendered'); }
    await pg.click('[data-a="remix"]').catch(() => {}); await pg.waitForTimeout(500); assert.equal(await pg.evaluate(() => window.__x), undefined, 'remix');
    await pg.goto(URL0 + '#/s/abc1234567'); await pg.waitForSelector('.shv-card video');
    assert.match(await pg.getAttribute('.shv-card video', 'controlslist'), /nodownload/);
    assert.equal(await pg.evaluate(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.querySelector('.shv-card video').dispatchEvent(e); return e.defaultPrevented; }), true, 'right click blocked for visitors');
    await pg.close();
    const op = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(op, { shareMine: true });
    await op.goto(URL0 + '#/s/abc1234567'); await op.waitForSelector('.shv-card video');
    assert.equal(await op.getAttribute('.shv-card video', 'controlslist'), null, 'the owner keeps normal controls');
    await op.close();
  });

  await step('HYBRID-1224: models the server marks execution/billing off show as greyed "in review", cannot be picked, priced or reused', async () => {
    const rev = [{ id: 'seedance-26-flash-hybrid-pilot', kind: 'video', label: 'Seedance 2.6 Flash', desc: 'qa', price: { unit: 'second', rate: 39 }, fields: [{ key: 'prompt', type: 'textarea', required: true }], acceptsImage: false, execution_enabled: false, billing_enabled: false, qa_only: true },
      { id: 'kling-40-flash-edit-hybrid-pilot', kind: 'video', label: 'Kling 4.0 Flash Edit', desc: 'qa', mode: 'edit', price: { unit: 'second', rate: 24 }, fields: [{ key: 'video', type: 'video', required: true }], execution_enabled: false, billing_enabled: false, qa_only: true }];
    for (const lg of ['ko', 'en', 'ja', 'zh', 'es']) {
      const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const gens = []; pg.on('request', (q) => { if (q.method() === 'POST' && /"action":"(generate|estimate)"/.test(q.postData() || '') && /seedance-26-flash|kling-40-flash/.test(q.postData() || '')) gens.push(1); });
      mock(pg, { extraModels: rev, seedJobs: lg === 'ko' ? [{ id: 'b4444444-4444-4444-8444-444444444444', kind: 'video', model: 'seedance-26-flash-hybrid-pilot', input: { prompt: 'x', duration: 5 }, status: 'COMPLETED', output: { type: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4' }, cost: 0, created_at: new Date().toISOString() }] : undefined });
      await pg.addInitScript(() => localStorage.setItem('vstudio.vmode', 't2v'));
      await pg.goto(URL0 + '?lang=' + lg + '#/video'); await pg.waitForSelector('.models .model[data-model]');
      const b = pg.locator('[data-model-review="seedance-26-flash-hybrid-pilot"]');
      assert.equal(await b.count(), 1, lg + ': shown'); assert.equal(await b.isDisabled(), true, lg + ': cannot be picked');
      assert.match(await b.textContent(), { ko: /검수 중/, en: /In review/, ja: /検証中/, zh: /审核中/, es: /En revisión/ }[lg]);
      assert.doesNotMatch(await b.textContent(), /\d+\s*(cr|크레딧|✦)/, lg + ': no price on a review model');
      assert.equal(await pg.locator('.models .model[data-model="seedance-26-flash-hybrid-pilot"]').count(), 0, lg + ': not in the runnable list');
      assert.equal(await pg.locator('[data-model-review="kling-40-flash-edit-hybrid-pilot"]').count(), 0, lg + ': edit model only on its own tab');
      assert(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), lg + ': fits');
      if (lg === 'ko') {
        await pg.goto(URL0 + '#/jobs'); await pg.waitForSelector('[data-a="reuse"]'); await pg.click('[data-a="reuse"]'); await pg.waitForSelector('.models .model[data-model]');
        assert.equal(await pg.isDisabled('.go'), true, 'reusing a review-model job asks for a runnable model first');
        assert.equal(await pg.locator('.models .model[aria-pressed="true"]').count(), 0);
      }
      assert.equal(gens.length, 0, lg + ': no estimate or generate sent for review models');
      await pg.close();
    }
  });

  await step('analytics keeps only the three utm values; copyright refusals say why and that credits came back', async () => {
    const fs2 = require('fs'), path2 = require('path');
    const ap = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await ap.route('https://rhemastudio.ai/**', (r) => { const u = new URL(r.request().url());
      if (u.pathname === '/_vercel/insights/script.js') return r.fulfill({ contentType: 'text/javascript', body: "(window.vaq||[]).forEach(function(a){if(a[0]==='beforeSend')window.__bs=a[1];});" });
      let f = u.pathname.endsWith('/') ? u.pathname + 'index.html' : u.pathname; f = path2.join(ROOT, decodeURIComponent(f));
      if (!f.startsWith(ROOT) || !fs2.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: f.endsWith('.html') ? 'text/html' : undefined, body: fs2.readFileSync(f) }); });
    await ap.route('https://hzobwciaqtbfaxxvcots.supabase.co/**', (r) => r.fulfill({ status: 503, body: '' }));
    const send = async (url) => { await ap.goto(url); await ap.waitForFunction(() => typeof window.__bs === 'function');
      return ap.evaluate(() => { const r = window.__bs({ type: 'pageview', url: location.href }); return r && r.url; }); };
    assert.equal(await send('https://rhemastudio.ai/studio/?lang=en&utm_source=email&utm_medium=outreach&utm_campaign=us_beauty_100'),
      'https://rhemastudio.ai/studio/?utm_source=email&utm_medium=outreach&utm_campaign=us_beauty_100', 'utm kept, lang dropped');
    assert.equal(await send('https://rhemastudio.ai/studio/?lang=ko'), 'https://rhemastudio.ai/studio/', 'no query when no utm');
    await ap.goto('https://rhemastudio.ai/studio/?utm_source=a%40b.com'); await ap.waitForTimeout(500);
    assert.equal(await ap.evaluate(() => typeof window.__bs), 'undefined', 'an email-like utm value turns analytics off for that visit');
    await ap.close();
    const cp = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mock(cp, { seedJobs: [{ id: 'b3333333-3333-4333-8333-333333333333', kind: 'video', model: 'kling', input: { prompt: 'logo ad' }, status: 'FAILED', error: 'content_blocked', cost: 75, refunded: true, created_at: new Date().toISOString() }] });
    for (const [lg, re] of [['ko', /저작권·안전 기준.*환불됐습니다/], ['en', /copyright or safety.*refunded/], ['es', /derechos de autor.*devolvieron/]]) {
      await cp.goto(URL0 + '?lang=' + lg + '#/jobs'); await cp.waitForFunction((r) => new RegExp(r).test(document.querySelector('#view').innerText), re.source); }
    await cp.close();
  });

  await step('FLOW-1224: share CTA starts text-to-video; reuse keeps Kling 3 settings; a missing model blocks price and Create until the user picks one', async () => {
    const at = new Date().toISOString(), vid = { type: 'video', url: 'http://127.0.0.1:8000/tests/none.mp4' };
    // 1) 공유 화면의 '나도 만들기'는 이전에 고른 편집 탭을 물려받지 않는다 (남의 원본을 올리라고 하지 않게)
    for (const [id, pr] of [['abc1234567', '노을 지는 바다 위 고래'], ['nopr123456', '']]) {
      const sp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(sp, { login: false });
      await sp.addInitScript(() => localStorage.setItem('vstudio.vmode', 'edit'));
      await sp.goto(URL0 + '#/s/' + id); await sp.waitForSelector('[data-a="remix"]'); await sp.click('[data-a="remix"]'); await sp.waitForSelector('#f_prompt');
      assert.equal(await sp.locator('.vtabs button[aria-pressed="true"]').textContent(), '텍스트 → 비디오', id + ': text-to-video tab');
      assert.equal(await sp.inputValue('#f_prompt'), pr, id + ': only a public prompt is filled');
      await sp.close();
    }
    // 2) 정상 Kling 3.0 작업 다시 만들기: 소리 켬·5초·9:16 그대로, 견적 115
    const rp = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mock(rp, { seedJobs: [{ id: 'b1111111-1111-4111-8111-111111111111', kind: 'video', model: 'kling', input: { prompt: '비 오는 골목', audio: 'on', duration: 5, aspect: '9:16' }, status: 'COMPLETED', output: vid, cost: 115, created_at: at }] });
    await rp.goto(URL0 + '#/jobs'); await rp.waitForSelector('[data-a="reuse"]'); await rp.click('[data-a="reuse"]'); await rp.waitForSelector('#f_prompt');
    assert.equal(await rp.getAttribute('.models .model[data-model="kling"]', 'aria-pressed'), 'true');
    const on1 = await rp.$$eval('.fields .chip[aria-pressed="true"]', (b) => b.map((x) => x.textContent.trim()));
    assert(on1.includes('9:16') && on1.some((x) => /^5\b/.test(x)) && on1.length >= 3, 'aspect, 5s and audio kept: ' + on1.join(','));
    assert.match(await rp.textContent('.go'), /115/); assert.equal(await rp.isDisabled('.go'), false);
    await rp.close();
    // 3) 사라진 QA 모델 다시 만들기: 다른 모델을 몰래 고르지 않고, 고를 때까지 견적 비움·생성 막힘 (탭을 옮겨도 그대로)
    for (const lg of ['ko', 'en', 'ja', 'zh', 'es']) {
      const mp = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const gens = []; mp.on('request', (q) => { if (q.method() === 'POST' && /functions\/v1\/studio$/.test(q.url()) && /"action":"generate"/.test(q.postData() || '')) gens.push(1); });
      mock(mp, { seedJobs: [{ id: 'b2222222-2222-4222-8222-222222222222', kind: 'video', model: 'kling-40-pilot', input: { prompt: 'duel', aspect: '9:16', duration: 5, resolution: '1080p' }, status: 'COMPLETED', output: vid, cost: 160, created_at: at }] });
      await mp.goto(URL0 + '?lang=' + lg + '#/jobs'); await mp.waitForSelector('[data-a="reuse"]'); await mp.click('[data-a="reuse"]'); await mp.waitForSelector('.models .model[data-model]');
      const warn = mp.locator('.ctxbox [role="status"]');
      assert.equal(await warn.count(), 1, lg + ': warning shown');
      assert.match(await warn.textContent(), { ko: /직접 고르고/, en: /Choose a model/, ja: /モデルを選び/, zh: /请选择模型/, es: /Elige un modelo|modelo/ }[lg]);
      assert.equal(await mp.locator('.models .model[aria-pressed="true"]').count(), 0, lg + ': no model silently picked');
      assert.equal((await mp.textContent('.cv')).trim(), '–', lg + ': no estimate'); assert.equal(await mp.isDisabled('.go'), true, lg + ': Create blocked');
      assert.equal(await mp.locator('#f_prompt').count(), 0, lg + ': no provisional form with defaults');
      assert.equal(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, lg + ': fits 390px');
      if (lg === 'ko') {
        const other = mp.locator('.vtabs button[aria-pressed="false"]').first();
        if (await other.count()) { await other.click(); await mp.waitForTimeout(200);
          assert.equal(await mp.isDisabled('.go'), true, 'tab change cannot bypass the choice'); assert.equal(await mp.locator('.models .model[aria-pressed="true"]').count(), 0);
          await mp.click('.vtabs button:has-text("텍스트 → 비디오")'); await mp.waitForTimeout(200); }
        await mp.click('.models .model[data-model="kling"]'); await mp.waitForSelector('#f_prompt');
        assert.equal(await mp.isDisabled('.go'), false, 'explicit pick enables Create');
        assert.match(await warn.textContent(), /선택한 모델의 설정을 확인하세요/); assert.match(await warn.textContent(), /resolution: 1080p → —/);
        const on2 = await mp.$$eval('.fields .chip[aria-pressed="true"]', (b) => b.map((x) => x.textContent.trim()));
        assert(on2.includes('9:16') && on2.some((x) => /^5\b/.test(x)), 'supported aspect and duration kept: ' + on2.join(','));
        assert.match(await mp.textContent('.go'), /\d/); assert.notEqual((await mp.textContent('.cv')).trim(), '–');
        assert.equal(gens.length, 0, 'nothing generated');
      }
      await mp.close();
    }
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
  // 휴대폰 에뮬레이션(실기기 아님): 영어 고객이 초안 → 로그인 → 같은 초안·견적 → 비공개 MP4 저장 → 오프라인 재생
  for (const dn of ['iPhone 14', 'Pixel 7']) {
    await step('mobile ' + dn + ' (en): draft survives sign-in, quote shows, MP4 saves and plays offline', async () => {
      const { devices } = require('playwright'); const d = Object.assign({}, devices[dn]); delete d.defaultBrowserType;
      const ctx = await browser.newContext(Object.assign(d, { acceptDownloads: true })); const mp = await ctx.newPage();
      const ms = mock(mp, { intro: true, login: false, genConfirm: true, lang: 'en' });
      await mp.goto(URL0 + '?lang=en'); await mp.waitForSelector('.in-box textarea', { timeout: 8000 }).catch(async (e) => { throw new Error('no intro box; hash=' + await mp.evaluate(() => location.href) + ' body=' + (await mp.evaluate(() => document.body.innerText)).slice(0, 300)); }); await mp.fill('.in-box textarea', 'Vertical live-action video, a coffee cup by the window'); await mp.click('.in-box .go');
      await mp.waitForSelector('.in-card'); await mp.click('.in-make'); assert(await mp.isVisible('#loginModal'), 'login asked first'); assert(!ms.lastGenerate);
      await mp.goto(URL0 + '?lang=en&via=link#access_token=tok&refresh_token=ref&expires_in=3600&type=magiclink');
      await mp.waitForSelector('#intro .in-card'); assert.match(await mp.textContent('#intro .in-card'), /coffee cup/i, 'same draft after sign-in');
      assert.match(await mp.textContent('.in-pay'), /\d/, 'quote shown after sign-in'); assert(!ms.lastGenerate, 'sign-in alone does not generate');
      assert(await mp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
      await ctx.close();
      const d2 = Object.assign({}, devices[dn]); delete d2.defaultBrowserType; const c2 = await browser.newContext(Object.assign(d2, { acceptDownloads: true })); const sp = await c2.newPage();
      mock(sp, { privVid: true, lang: 'en' }); await sp.goto(URL0 + '?lang=en#/jobs'); await sp.waitForSelector('.grid .job [data-a="pplay"]');
      const card = sp.locator('.grid .job').first(); await card.locator('[data-a="pplay"]').tap(); await sp.waitForSelector('.grid .job video');
      const [dl] = await Promise.all([sp.waitForEvent('download'), card.locator('[data-a="pdl"]').tap()]);
      const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mob-')), dl.suggestedFilename()); await dl.saveAs(out);
      assert.match(path.basename(out), /\.mp4$/); assert(fs.statSync(out).size > 1000, 'file saved');
      await c2.setOffline(true); await sp.goto('file://' + out);
      await sp.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1 && v.duration > 1; }, null, { timeout: 8000 });
      await c2.close();
    });
  }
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
    const gp = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(gp, { login: false, intro: true });
    await gp.goto(URL0 + '#/help'); await gp.waitForSelector('.hp-kb');
    assert.match(await gp.textContent('.hp-kb:not(.hp-first-video) summary'), /실패했는데 크레딧/);
    assert(await gp.isVisible('.hp-form #cl'), 'guests are asked to log in to send a message');
    await gp.fill('.hp-q', 'zzz 없는말'); await gp.waitForFunction(() => /맞는 글이 없어요/.test(document.querySelector('.hp-faq').innerText));
    const w = await gp.evaluate(() => document.documentElement.scrollWidth); assert(w <= 390, 'no overflow ' + w);
    await gp.close();
    const hp = await browser.newPage({ viewport: { width: 1280, height: 900 } }); const hs = mock(hp, { admin: true });
    const failedId = crypto.randomUUID();
    hs.jobs = [{ id: failedId, kind: 'video', model: 'kling', input: { prompt: '고래' }, status: 'FAILED', error: 'timeout', cost: 40, refunded: true, created_at: new Date().toISOString() }];
    await hp.goto(URL0 + '#/jobs'); await hp.waitForSelector('.job [data-a="help"]');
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
  { // 디렉터 모델 고르기: LLM·보이스 탭, 검색·공급사, 쪽 넘김, 선택 저장, 실행 미검증 표시, 280px, 목록 실패
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: 'test/llm-' + i, name: 'Test LLM ' + i, kind: 'llm', publisher: i % 2 ? 'alpha' : 'beta', status: 'openrouter_candidate' }))
      .concat([{ id: 'fal/voice-a', name: 'Test Voice A', kind: 'voice', publisher: 'gamma', status: 'fal_documented' }, { id: 'fal/voice-b', name: 'Test Voice B', kind: 'voice', publisher: 'delta', status: 'verified' }]);
    const mp = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(mp, { dirStore: { boards: {} } });
    await mp.route('**/director-models.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ rows }) }));
    await mp.goto(URL0 + '?dirv1=1'); await mp.waitForSelector('.mp .mp-row');
    assert.equal(await mp.getAttribute('#mpT-llm', 'aria-selected'), 'true');
    assert.equal(await mp.locator('.mp-row').count(), 24); assert.match(await mp.textContent('.mp-count'), /30개 · 1\/2쪽/);
    assert.match(await mp.textContent('.mp-row >> nth=0'), /준비 중/); assert.match(await mp.textContent('.mp-off'), /과금/);
    await mp.click('.mp-nav button >> nth=1'); assert.equal(await mp.locator('.mp-row').count(), 6);
    await mp.fill('.mp-bar input', 'llm 27'); assert.equal(await mp.locator('.mp-row').count(), 1);
    await mp.click('.mp-row'); assert.equal(await mp.getAttribute('.mp-row', 'aria-pressed'), 'true'); assert.match(await mp.textContent('.mp-sum'), /Test LLM 27/);
    await mp.fill('.mp-bar input', ''); await mp.selectOption('.mp-bar select', 'beta'); assert.equal(await mp.locator('.mp-row').count(), 15);
    await mp.focus('#mpT-llm'); await mp.keyboard.press('ArrowRight'); assert.equal(await mp.getAttribute('#mpT-voice', 'aria-selected'), 'true');
    assert.equal(await mp.locator('.mp-row').count(), 2); assert.match(await mp.textContent('.mp-list'), /카탈로그 확인 · 실행 전/); assert.doesNotMatch(await mp.textContent('.mp-list'), /사용 가능/, 'catalog-checked voice is not shown as runnable'); assert.equal(await mp.locator('.mp-st.ok').count(), 0, 'no green available badge');
    await mp.click('.mp-row >> nth=1'); assert.match(await mp.textContent('.mp-sum'), /Test LLM 27.*Test Voice B/);
    await mp.reload(); await mp.waitForSelector('.mp .mp-row'); assert.match(await mp.textContent('.mp-sum'), /Test LLM 27.*Test Voice B/, 'choice survives reload');
    await mp.setViewportSize({ width: 280, height: 900 }); assert(await mp.evaluate(() => document.documentElement.scrollWidth <= 281), 'no overflow at 280px');
    await mp.close();
    const fp = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(fp, { dirStore: { boards: {} } });
    await fp.route('**/director-models.json', (r) => r.fulfill({ status: 404, body: '' }));
    await fp.goto(URL0 + '?dirv1=1'); await fp.waitForFunction(() => /불러오지 못했어요/.test((document.querySelector('.mp-count') || {}).textContent || ''));
    await fp.close();
    for (const [lg, re] of [['ja', /未検証です/], ['zh', /尚未验证/], ['es', /no se han verificado/]]) {   // 5개 언어 모두 '실행·과금·언어별 음질 미검증' 안내
      const lp = await browser.newPage({ viewport: { width: 360, height: 900 } }); mock(lp, { dirStore: { boards: {} } });
      await lp.route('**/director-models.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ rows }) }));
      await lp.goto(URL0 + '?dirv1=1&lang=' + lg); await lp.waitForSelector('.mp .mp-row');
      assert.match(await lp.textContent('.mp-off'), re, lg + ' off notice'); assert(await lp.evaluate(() => document.documentElement.scrollWidth <= 360), lg + ' fits');
      await lp.close(); }
    pass++; console.log('ok - director model picker: LLM/voice tabs, search, provider, paging, saved choice, unverified label, 280px, load failure');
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
    await f.goto(URL0 + '?lang=ko#/credits'); await f.waitForSelector('.pr-st[data-st="fail"]'); assert.equal(await f.locator('.dfy-card').count() > 0, true, 'done-for-you stays when prices fail'); assert.equal(await f.locator('.pricing-hd .prfirst').isVisible(), false, 'prices failed to load: no first-purchase bonus line'); await f.close();
    const c = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(c, { login: false, payOff: true });
    await c.goto(URL0 + '?lang=ko#/credits'); await c.waitForSelector('.pr-st[data-st="paySoon"]'); await c.close();
    for (const lg of ['en', 'ja', 'es']) { const o = await browser.newPage({ viewport: { width: 390, height: 900 } }); mock(o, { login: false, payOff: true });
      await o.goto(URL0 + '?lang=' + lg + '#/credits'); await o.waitForSelector('.pr-st:not([hidden])');
      const body = await o.textContent('#view');
      // 구독 결제가 꺼져 있으면 구독 제목·솔루션 플랜이 남지 않는다 (제목만 동떨어져 보이던 문제)
      assert.equal(await o.locator('.subs-h').isVisible(), false, lg + ': no lonely subscriptions heading');
      assert.equal(await o.locator('.sol-card').count(), 0, lg + ': no solution plans that cannot be bought');
      if (lg === 'en') {   // 미국 방문자: 제품 사진 1장 → 15초 광고 제작 의뢰가 맨 위에, 결제창이 아니라 이메일로
        assert.equal(await o.locator('.ad-offer .dfy-card').count(), 1);
        const ah = await o.getAttribute('.ad-offer a', 'href');
        assert(/^mailto:[^?]+\?subject=RHEMAS%20product%20ad/.test(ah), 'email inquiry, not checkout');
        assert.match(await o.textContent('.ad-offer'), /\$100/); assert.match(await o.textContent('.ad-offer'), /no medical claims/);
        assert.equal(await o.evaluate(() => document.querySelector('.ad-offer').getBoundingClientRect().top < document.querySelector('.onetime').getBoundingClientRect().top), true, 'offer comes before top-ups');
        assert.equal(await o.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } else assert.equal(await o.locator('.ad-offer').count(), 0, lg + ': US offer is English-only');
      assert(!/top up once for now|都度チャージをご利用いただけます|Sign in to buy credits|comprar créditos/i.test(body), lg + ': payments off -> no "you can top up now" copy');
      await o.close(); }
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
      const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => ms === 2500 ? (window.__welcome = f, 0) : st(f, ms, ...a);   // 2.5초 타이머를 시험이 직접 울린다
      class FakeSR { start() { if (window.__said) return; window.__said = 1; st(() => this.onresult && this.onresult({ results: [Object.assign([{ transcript: '승마장에서 말을 타는 여성.' }], { isFinal: true })], resultIndex: 0 }), 30); }
        stop() { st(() => this.onend && this.onend(), 10); } abort() { this.stop(); } }
      window.SpeechRecognition = FakeSR; window.webkitSpeechRecognition = FakeSR; });
    await step('guest voice on a direct link: no automatic sign-up popup while speaking, editing or idle', async () => {
      await wp.goto(URL0 + '?lang=ko#/video'); await wp.waitForSelector('.mic:visible'); await wp.click('.mic:visible');
      await wp.waitForFunction(() => /승마장/.test(document.querySelector('#micSheet .mstx').textContent));
      assert.equal(await wp.isVisible('#loginModal'), false);
      await wp.click('#micSheet .ms-ok'); await wp.waitForSelector('#micSheet .msedit:visible'); await wp.fill('#micSheet .msedit', '승마장에서 말을 타는 여성, 실사.');
      assert.equal(await wp.isVisible('#loginModal'), false);
      assert.equal(await wp.evaluate(() => document.activeElement.classList.contains('msedit')), true);
      await wp.click('#micSheet .ms-ok'); await wp.waitForSelector('#micSheet', { state: 'hidden' });
      assert((await wp.$$eval('textarea', a => a.map(x => x.value))).some(v => /여성, 실사\.$/.test(v)));
      await wp.evaluate(() => document.activeElement.blur()); await wp.waitForTimeout(3200); assert.equal(await wp.isVisible('#loginModal'), false, 'no automatic popup when idle either');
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
    await hp.waitForTimeout(200); assert(await hp.isVisible('#intro')); await hp.fill('#intro .in-box textarea', '노란 우산'); await hp.click('.in-all'); await hp.waitForSelector('.quick textarea:visible');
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
      await op.locator('.or-illust').scrollIntoViewIfNeeded(); // 그림은 loading=lazy라 화면에 들어와야 폭이 생긴다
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
        const c = await ip.textContent('.in-card'); assert(/세로/.test(c) && /실사/.test(c), c); const pay = await ip.textContent('.in-pay strong'); assert(/확정 견적은 로그인한 뒤/.test(pay) && !/\d+ ?크레딧/.test(pay), 'guest quote: ' + pay + ' | card: ' + c.slice(-160));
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
    await step('short-lived result link: an expired address is re-fetched once by job ID and plays; never stored; a second failure shows a message, no public fallback', async () => {
      const ep = await browser.newPage({ viewport: { width: 390, height: 844 } }); const es = mock(ep, { expUrl: 'ok' });
      await ep.goto(URL0 + '?lang=ko#/jobs'); await ep.waitForSelector('.grid .job video');
      await ep.waitForFunction(() => /token=new/.test((document.querySelector('.grid .job video') || {}).src || ''), null, { timeout: 15000 });
      assert.deepEqual(es.reSign, [['e8888888-8888-4888-8888-888888888888']], 'one status call for that job only');
      const stored = await ep.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
      assert(!/token=(new|old)/.test(stored), 'result links are not kept in browser storage');
      await ep.close();
      const dp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ds = mock(dp, { expUrl: 'dead', lang: 'en' });
      const opened = []; dp.on('popup', (x) => opened.push(x.url()));
      await dp.goto(URL0 + '?lang=en#/jobs'); await dp.waitForSelector('.grid .job .st-err', { timeout: 15000 });
      assert.match(await dp.textContent('.grid .job .st-err'), /Could not refresh the playback link/);
      assert.equal((ds.reSign || []).length, 1, 'no retry loop'); assert.equal(opened.length, 0);
      await dp.click('.grid .job [data-a="save"]'); await dp.waitForTimeout(1200);
      assert.equal(opened.length, 0, 'a failed save never opens the link in a new tab');
      await dp.close();
      const pv = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(pv, { expUrl: 'priv', lang: 'en' });
      await pv.goto(URL0 + '?lang=en#/jobs'); await pv.waitForSelector('.grid .job video');
      for (const a of ['share', 'gift']) assert.equal(await pv.locator('.grid .job [data-a="' + a + '"]').count(), 0, 'private result: no ' + a);
      assert.equal(await pv.locator('.grid .job .tag-pub').count(), 0);
      assert(await pv.isVisible('.grid .job [data-a="save"]'), 'private result can still be saved by its owner');
      const dls = [], pvPops = []; pv.on('download', (d) => dls.push(d)); pv.on('popup', (x) => pvPops.push(x));
      await pv.click('.grid .job [data-a="save"]'); { const t1 = Date.now(); while (!dls.length && Date.now() - t1 < 5000) await pv.waitForTimeout(100); }
      assert.equal(dls.length, 1, 'control: the owner save produces one file');
      await pv.route('**/tests/private-2s.mp4*', async (r) => { await new Promise((ok) => setTimeout(ok, 1500));
        try { await r.fulfill({ status: 200, contentType: 'video/mp4', body: require('fs').readFileSync(require('path').join(__dirname, 'private-2s.mp4')) }); } catch (e) {} });
      await pv.click('.grid .job [data-a="save"]'); await pv.waitForTimeout(300);
      await pv.evaluate(() => document.getElementById('logoutBtn').click()); await pv.waitForTimeout(2600);
      assert.equal(dls.length, 1, 'a save started before switching accounts never produces the previous account file');
      assert.equal(pvPops.length, 0, 'and never opens it in a new tab');
      await pv.close();
      // 받는 중에 계정이 바뀌면 이전 계정의 파일은 저장하지 않는다
      const dg = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); mock(dg, { expUrl: 'priv', lang: 'en' });
      await dg.goto(URL0 + '?lang=en#/jobs'); await dg.waitForSelector('.grid .job [data-a="save"]');
      await dg.route('**/tests/private-2s.mp4?token=t300*', async (r) => { await new Promise((z) => setTimeout(z, 1500)); r.fulfill({ status: 200, contentType: 'video/mp4', body: require('fs').readFileSync(path.join(__dirname, 'private-2s.mp4')) }); });
      let got = 0; dg.on('download', () => { got++; }); const pops = []; dg.on('popup', (x) => pops.push(x));
      await dg.click('.grid .job [data-a="save"]'); await dg.waitForTimeout(200);
      await dg.evaluate(() => document.getElementById('logoutBtn').click());
      await dg.waitForTimeout(2500);
      assert.equal(got, 0, 'no download of the previous account file after sign-out'); assert.equal(pops.length, 0, 'no new tab either');
      await dg.close();
      const gd = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(gd, { credits: 300, genConfirm: true, doneSheet: true, privDone: true });
      await gd.goto(URL0 + '?lang=ko#/video'); await gd.waitForSelector('#f_prompt'); await gd.fill('#f_prompt', '바닷가를 걷는 강아지');
      await gd.click('#view .go'); await gd.waitForSelector('#genModal', { state: 'visible' }); await gd.click('#genModal [data-g="ok"]');
      await gd.waitForSelector('#doneSheet video', { timeout: 12000 }); await gd.click('#doneSheet [data-a="qcok"]');
      assert.equal(await gd.locator('#doneSheet [data-a="brag"]').count(), 0, 'done sheet: no share step for a private result');
      assert.equal(await gd.locator('.celebrate').count(), 0);
      await gd.close();
      const sw = await browser.newPage({ viewport: { width: 390, height: 844 } }); const ss = mock(sw, { expUrl: 'slow' });
      await sw.goto(URL0 + '?lang=ko#/jobs'); await sw.waitForFunction(() => true); await sw.waitForSelector('.grid .job video');
      const t0 = Date.now(); while (!(ss.reSign || []).length && Date.now() - t0 < 10000) await sw.waitForTimeout(100);
      await sw.evaluate(() => document.getElementById('logoutBtn').click());
      await sw.waitForTimeout(2200);
      assert(!(await sw.evaluate(() => document.documentElement.innerHTML)).includes('token=new'), 'a reply that arrives after signing out is dropped');
      await sw.close();
    });
    await step('failed job: credits show as being checked until the ledger confirms the return (5 languages)', async () => {
      for (const lg of ['ko', 'en', 'ja', 'zh', 'es']) {
        const rp = await browser.newPage({ viewport: { width: 390, height: 844 } }); const rs = mock(rp, { retFail: true, lang: lg });
        await rp.goto(URL0 + '?lang=' + lg + '#/jobs'); await rp.waitForSelector('.grid .job .tag-ret');
        const txt = await rp.locator('.grid .job').first().innerText();
        assert(!/환불됐|were refunded|返却されました|已退回|devolvimos/.test(txt), lg + ': no refund claim before ledger: ' + txt);
        assert.strictEqual(await rp.locator('.grid .job .tag-ret').count(), 1, lg + ': only the charged job is pending');
        if (lg === 'en') {
          await rp.waitForFunction(() => !document.querySelector('.grid .job .tag-ret'), null, { timeout: 15000 });
          assert(rs.retIds.includes('f6666666-6666-4666-8666-666666666666') && !rs.retIds.includes('f7777777-7777-4777-8777-777777777777'), 'polls only the pending return');
          assert.match(await rp.locator('.grid .job').first().innerText(), /refunded/);
        }
        await rp.close();
      }
    });
    await step('mobile: one sign-in button on the intro, 48px drawer rows, guest jobs show sign-in and first creation without empty filters', async () => {
      for (const w of [360, 390]) {
        const gp = await browser.newPage({ viewport: { width: w, height: 800 } }); mock(gp, { login: false, intro: true });
        await gp.goto(URL0); await gp.waitForSelector('#intro .in-gift');
        assert.equal(await gp.isVisible('#intro .in-login'), false, w + ': no second sign-in button'); assert(await gp.isVisible('#intro .in-gift'));
        await gp.goto(URL0 + '?lang=ko#/jobs'); await gp.waitForSelector('#view .empty #cl');
        assert.equal(await gp.isVisible('#view .filters'), false, w + ': no empty filters for a guest');
        assert.equal(await gp.locator('#view .empty a[href="#/"]').count(), 1, w + ': first creation link');
        await gp.click('#menuBtn'); await gp.waitForTimeout(300);
        const hs = await gp.$$eval('#side .nav > a', (as) => as.filter((a) => a.offsetParent).map((a) => a.getBoundingClientRect().height));
        assert(hs.length && hs.every((x) => x >= 48), w + ': drawer rows ' + hs.join(','));
        await gp.close();
      }
    });
    await step('intro: full menu and every feature open the existing screens with the text', async () => {
      const ip = await browser.newPage({ viewport: { width: 1280, height: 860 } }); mock(ip, { intro: true });
      await ip.goto(URL0); await ip.waitForFunction(() => /50/.test(document.querySelector('.in-gift').textContent));
      await ip.fill('.in-box textarea', '파란 우산'); await ip.click('.in-all'); await ip.waitForSelector('.quick textarea'); assert.equal(await ip.inputValue('.quick textarea[maxlength="20000"]'), '파란 우산'); assert(await ip.isVisible('#side'));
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
    await step('intro: First Snow card shows its thumbnail; when the deploy lacks originals/ (staging 12/20) the card hides instead of a broken image', async () => {
      const ip = await browser.newPage({ viewport: { width: 390, height: 844 } }); mock(ip, { intro: true, login: false, lang: null });
      await ip.goto(URL0 + '?lang=en'); await ip.waitForSelector('#rhema-intro-first-snow img');
      await ip.waitForFunction(() => document.querySelector('#rhema-intro-first-snow img').complete);
      assert(await ip.$eval('#rhema-intro-first-snow img', (i) => i.naturalWidth > 0), 'thumbnail loads'); assert(await ip.isVisible('#rhema-intro-first-snow'));
      await ip.route('**/originals/**', (r) => r.fulfill({ status: 404, body: '' }));
      await ip.goto(URL0 + '?lang=en&_=nocache'); await ip.waitForSelector('.in-box');
      await ip.waitForFunction(() => document.querySelector('#rhema-intro-first-snow').hidden, null, { timeout: 5000 });
      assert.equal(await ip.evaluate(() => [...document.images].filter((i) => i.offsetParent && i.complete && i.getAttribute('src') && !i.naturalWidth).length), 0, 'no visible broken image');
      await ip.close();
    });
    await step('intro: deep links and payment returns skip it; five languages fit 360px', async () => {
      const ip = await browser.newPage({ viewport: { width: 360, height: 740 } }); mock(ip, { intro: true, login: false, lang: null });
      await ip.goto(URL0 + '#/credits'); await ip.waitForSelector('#view > *'); assert.equal(await ip.locator('#intro').count(), 0);
      await ip.goto(URL0 + '?toss=fail&code=PAY_PROCESS_CANCELED'); await ip.waitForSelector('#view > *'); assert.equal(await ip.locator('#intro').count(), 0);
      for (const l of ['ko', 'en', 'ja', 'zh', 'es']) { await ip.goto(URL0 + '?lang=' + l); await ip.waitForSelector('.in-box'); assert(await fits(ip), l); await ip.click('[data-ex="0"]'); await ip.click('.in-box .go'); await ip.waitForSelector('.in-opts button'); assert(await fits(ip), l + ' chat'); }
      await ip.close();
    });
  }
  await browser.close(); srv.kill();
  const real = errors.filter((e) => !/paypal/i.test(e));
  if (real.length) { console.error('page errors:', real); process.exit(1); }
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
