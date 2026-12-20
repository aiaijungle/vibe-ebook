// SKY-03 모바일 화면 일괄 검수: 폭 5종 × 언어 5종 × 주요 화면을 띄워 사람이 매번 눈으로 보던 것을 자동으로 잰다.
//   반드시 실패: 가로 넘침, 글자가 한두 자씩 세로로 쌓임, 깨진 이미지, 스크립트 오류,
//               캔버스를 보기·배치·확대·제거만 했는데 생성·업로드·결제 요청이 나감
//   기준선과 비교: 44px보다 작은 터치 영역 (기준선보다 늘면 실패. 기존 작은 칩은 기준선에 기록)
// 실행: node tests/studio-gui-sweep.cjs [결과폴더]          결과폴더에 report.json과 문제 화면 스크린샷
//       GUI_UPDATE_BASELINE=1 node tests/studio-gui-sweep.cjs   현재 상태를 tests/gui-baseline.json에 기록
//       GUI_WIDTHS=360,390 GUI_LANGS=ko,en GUI_SCREENS=home,canvas  일부만
// 가짜 서버(studio-mock.cjs)만 쓴다: 운영 DB·결제·생성 호출 없음. 8000번 포트를 쓰므로 studio-e2e.cjs와 동시에 돌리지 않는다.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { catalog, makeMock, ROOT } = require('./studio-mock.cjs');

const OUT = process.argv[2] || null;
const BASE_FILE = path.join(__dirname, 'gui-baseline.json');
const list = (v, d) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : d);
const WIDTHS = list(process.env.GUI_WIDTHS, ['320', '360', '390', '430', '480']).map(Number);
const LANGS = list(process.env.GUI_LANGS, ['ko', 'en', 'ja', 'zh', 'es']);
const URL0 = 'http://127.0.0.1:8000/studio/';
const IMG = 'http://127.0.0.1:8000/studio/originals/broll/object-book.jpg';
const VID = 'http://127.0.0.1:8000/tests/private-2s.mp4';

// 화면: 해시, 로그인 여부, 열기 전 동작
const SCREENS = {
  home: { hash: '#/', login: false },
  drawer: { hash: '#/', login: false, open: async (pg) => { await pg.click('#menuBtn'); await pg.waitForTimeout(350); } },
  make: { hash: '#/make', login: true },
  video: { hash: '#/video', login: true },
  jobs: { hash: '#/jobs', login: true },
  jobsGuest: { hash: '#/jobs', login: false },
  canvas: { hash: '#/canvas', login: true, board: true },
  credits: { hash: '#/credits', login: true },
  settings: { hash: '#/settings', login: true },
};
const PICK = list(process.env.GUI_SCREENS, Object.keys(SCREENS));

function seedJobs(st) {
  const at = new Date().toISOString();
  st.jobs = [
    { id: 'a1000000-0000-4000-8000-000000000001', kind: 'image', model: 'flux-dev', input: { prompt: '책상 위의 책, 아침 햇살' }, status: 'COMPLETED', output: { type: 'image', url: IMG }, cost: 4, created_at: at },
    { id: 'a1000000-0000-4000-8000-000000000002', kind: 'video', model: 'kling', input: { prompt: '책장이 넘어가는 5초 영상' }, status: 'COMPLETED', output: { type: 'video', url: VID }, cost: 40, created_at: at },
  ];
}

// 페이지 안에서 재는 것. 반환값은 JSON으로 저장할 수 있는 요약만.
function measure() {
  const W = innerWidth, out = { overflow: [], squeezed: [], broken: [], small: [] };
  const vis = (el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity !== 0; };
  const name = (el) => { let s = el.tagName.toLowerCase(); if (el.id) s += '#' + el.id; const c = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2); if (c.length) s += '.' + c.join('.');
    const tx = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('href') || '').trim().replace(/\s+/g, ' ').slice(0, 24); return tx ? s + ' "' + tx + '"' : s; };
  // 가로로 스크롤되는 상자(칩 줄, 캔버스 판, 트레이) 안쪽은 넘쳐도 정상
  const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  const side = document.querySelector('#side'), sideOpen = side && side.classList.contains('open');
  const skip = (el) => !sideOpen && side && side.contains(el);   // 닫힌 서랍은 화면 밖에 있다
  out.pageWidth = document.documentElement.scrollWidth;
  for (const el of document.querySelectorAll('body *')) {
    if (skip(el) || !vis(el)) continue;
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (s.position !== 'fixed' && (r.right > W + 1 || r.left < -1) && r.width < W * 3 && !inScroller(el) && out.overflow.length < 8) out.overflow.push({ el: name(el), left: Math.round(r.left), right: Math.round(r.right) });
    // 직접 가진 글자가 4자 이상인데 한 줄에 두 글자도 못 들어가고 세 줄 이상으로 쌓임 (12/20 Seedance 카드 사례)
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    if (own.length >= 4) { const fs = parseFloat(s.fontSize) || 16, lh = parseFloat(s.lineHeight) || fs * 1.3;
      if (r.width < fs * 2.2 && r.height > lh * 2.5) out.squeezed.push({ el: name(el), w: Math.round(r.width), h: Math.round(r.height) }); }
    if (el.tagName === 'IMG' && el.complete && el.getAttribute('src') && el.naturalWidth === 0) out.broken.push({ el: name(el), src: el.getAttribute('src').slice(0, 80) });
    if (el.matches('a[href],button,input:not([type=hidden]),select,textarea,[role=button],summary') && !el.closest('p,li>span')) {
      if (Math.min(r.width, r.height) < 43.5) out.small.push(name(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
  }
  return out;
}

(async () => {
  const t0 = Date.now();
  const CAT = await catalog();
  const srv = spawn('python3', ['-m', 'http.server', '8000', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  process.on('exit', () => { try { srv.kill(); } catch (e) { /* 이미 종료 */ } });
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = [];
  const mock = makeMock({ CAT, errors });
  const base = fs.existsSync(BASE_FILE) ? JSON.parse(fs.readFileSync(BASE_FILE, 'utf8')) : {};
  const report = { startedAt: new Date(t0).toISOString(), widths: WIDTHS, langs: LANGS, screens: PICK, results: {}, failures: [], canvas: null };
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  const fail = (key, kind, detail) => report.failures.push({ key, kind, detail });

  for (const lang of LANGS) for (const w of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 780 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
    for (const sc of PICK) {
      const S = SCREENS[sc]; const key = sc + '@' + w + ':' + lang;
      const pg = await ctx.newPage(); const errAt = errors.length;
      const st = mock(pg, { lang, login: S.login, credits: 300 }); seedJobs(st);
      if (S.board) await pg.addInitScript(([img]) => localStorage.setItem('vstudio.board.u1', JSON.stringify({ nodes: [{ id: 'a1000000-0000-4000-8000-000000000001', x: 40, y: 40, job: { id: 'a1000000-0000-4000-8000-000000000001', kind: 'image', model: 'flux-dev', status: 'COMPLETED', output: { type: 'image', url: img } } }], view: { x: 0, y: 0, z: 1 }, savedAt: 1 })), [IMG]);
      await pg.goto(URL0 + S.hash, { waitUntil: 'load' });
      await pg.waitForTimeout(900);
      if (S.open) await S.open(pg);
      await pg.evaluate(() => Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 1500); }))));
      const m = await pg.evaluate(measure);
      const pe = errors.slice(errAt);
      report.results[key] = { pageWidth: m.pageWidth, overflow: m.overflow, squeezed: m.squeezed, broken: m.broken, small: m.small.length, smallList: m.small, errors: pe };
      let bad = false;
      if (m.pageWidth > w + 1 || m.overflow.length) { fail(key, 'overflow', m.overflow.length ? m.overflow : 'page ' + m.pageWidth + 'px'); bad = true; }
      if (m.squeezed.length) { fail(key, 'squeezed', m.squeezed); bad = true; }
      if (m.broken.length) { fail(key, 'broken-image', m.broken); bad = true; }
      if (pe.length) { fail(key, 'script-error', pe); bad = true; }
      if (!process.env.GUI_UPDATE_BASELINE && base[key] !== undefined && m.small.length > base[key]) { fail(key, 'small-targets', m.small.length + ' > baseline ' + base[key] + ': ' + m.small.slice(0, 6).join(' | ')); bad = true; }
      if (OUT && (bad || (lang === 'ko' && w === 390))) await pg.screenshot({ path: path.join(OUT, key.replace(/[@:]/g, '_') + '.png'), fullPage: true });
      await pg.close();
    }
    await ctx.close();
    process.stdout.write('.');
  }
  console.log();

  // 캔버스: 보기·올리기·끌기·확대·축소·되돌리기·판 이동·빼기만으로는 생성·업로드·결제·크레딧 요청이 0건이어야 한다. 새로고침 뒤에도 배치 유지.
  if (PICK.includes('canvas')) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const pg = await ctx.newPage(); const st = mock(pg, { lang: 'ko', credits: 300 }); seedJobs(st);
    for (let i = 3; i <= 6; i++) st.jobs.push({ ...st.jobs[0], id: 'a1000000-0000-4000-8000-00000000000' + i, input: { prompt: '추가 그림 ' + i } });   // 6장: 휴대폰에서 줄이 넘쳐도 보이는지
    await pg.addInitScript(() => localStorage.setItem('vstudio.canvasMode', '"free"'));   // 끌기·확대·판 이동은 자유 배치에서
    const reqs = []; pg.on('request', (r) => { const u = r.url(); if (/supabase\.co|paypal|toss|stripe|fal\.(ai|run)/.test(u)) reqs.push(r.method() + ' ' + u.replace(/^https:\/\/[^/]+/, '') + (r.postData() ? ' ' + r.postData().slice(0, 60) : '')); });
    await pg.goto(URL0 + '#/canvas'); await pg.waitForSelector('.tray button');
    const startN = reqs.length;
    const trayN = await pg.locator('.tray button').count();
    for (let i = 0; i < trayN; i++) await pg.locator('.tray button').nth(i).click();   // 올릴 때마다 트레이를 다시 그린다
    await pg.waitForSelector('.node');
    // 올린 카드는 모두 지금 보이는 판 안에서 시작해야 한다 (머리줄·빼기 단추를 누를 수 있게)
    const offscreen = await pg.evaluate(() => { const w = document.querySelector('.board-wrap').getBoundingClientRect();
      return [...document.querySelectorAll('.node .handle')].map((h) => h.getBoundingClientRect()).filter((r) => r.left < w.left - 1 || r.right > w.right + 1 || r.top < w.top - 1 || r.bottom > w.bottom + 1).length; });
    const nodesBefore = await pg.locator('.node').count();
    let removeOk = true;   // 마지막에 올린 카드 빼기. 판 밖에 있으면 누를 수 없다
    try { await pg.locator('.node .handle button').last().click({ timeout: 3000 }); } catch (e) { removeOk = false; }
    await pg.evaluate(() => scrollTo(0, 0));   // 트레이를 누르느라 내려간 화면을 판 맨 위로 (머리줄이 판 윗부분을 가리지 않게)
    const n0 = await pg.$eval('.node', (e) => [e.style.left, e.style.top]);
    const hb = await pg.locator('.node .handle').first().boundingBox();
    await pg.mouse.move(hb.x + 20, hb.y + hb.height / 2); await pg.mouse.down(); await pg.mouse.move(hb.x + 80, hb.y + hb.height / 2 + 50, { steps: 6 }); await pg.mouse.up();
    await pg.click('[data-z="+"]'); await pg.click('[data-z="-"]'); await pg.click('[data-z="+"]');
    const wb = await pg.locator('.board-wrap').boundingBox();
    await pg.mouse.move(wb.x + wb.width - 10, wb.y + wb.height - 10); await pg.mouse.down(); await pg.mouse.move(wb.x + wb.width - 60, wb.y + wb.height - 40, { steps: 4 }); await pg.mouse.up();
    await pg.waitForTimeout(1400);   // 1초 뒤 저장 요청까지 기다린다
    const moved = await pg.$eval('.node', (e) => [e.style.left, e.style.top]);
    const zoomTxt = await pg.textContent('[data-z="0"]');
    const after = reqs.slice(startN);
    const costly = after.filter((r) => !/^(GET \/rest\/v1\/studio_(jobs|boards)|POST \/rest\/v1\/studio_boards|GET \/functions\/v1\/studio)\b/.test(r));
    await pg.reload(); await pg.waitForSelector('.node');
    const kept = await pg.$eval('.node', (e) => [e.style.left, e.style.top]);
    const keptN = await pg.locator('.node').count();
    report.canvas = { offscreenOnAdd: offscreen, requestsDuringEdit: after, costly, added: nodesBefore, afterRemove: keptN, firstNodeStart: n0, firstNodeMoved: moved, afterReload: kept, zoom: zoomTxt.trim(), savedBoard: !!st.board };
    if (offscreen) fail('canvas-interaction', 'card-offscreen', offscreen + ' of ' + nodesBefore + ' added cards start outside the visible board');
    if (costly.length) fail('canvas-interaction', 'costly-request', costly);
    if (nodesBefore < 2) fail('canvas-interaction', 'tray-add', 'nodes ' + nodesBefore);
    if (!removeOk) fail('canvas-interaction', 'remove-unreachable', 'the remove button of the last added card cannot be pressed');
    else if (keptN !== nodesBefore - 1) fail('canvas-interaction', 'remove', keptN + ' nodes after remove+reload');
    if (moved[0] === n0[0] && moved[1] === n0[1]) fail('canvas-interaction', 'drag', 'node did not move');
    if (kept[0] !== moved[0] || kept[1] !== moved[1]) fail('canvas-interaction', 'layout-kept', moved + ' -> ' + kept);
    if (!st.board) fail('canvas-interaction', 'board-saved', 'no studio_boards POST');
    await ctx.close();
  }

  await browser.close();
  report.seconds = Math.round((Date.now() - t0) / 1000);
  report.checkedScreens = Object.keys(report.results).length;
  if (process.env.GUI_UPDATE_BASELINE) {
    const nb = { ...base }; for (const [k, v] of Object.entries(report.results)) nb[k] = v.small;
    fs.writeFileSync(BASE_FILE, JSON.stringify(nb, Object.keys(nb).sort(), 1) + '\n');
    console.log('baseline written:', Object.keys(nb).length, 'screens');
  }
  if (OUT) fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const byKind = {}; report.failures.forEach((f) => { byKind[f.kind] = (byKind[f.kind] || 0) + 1; });
  console.log('screens', report.checkedScreens, '· failures', report.failures.length, JSON.stringify(byKind), '· canvas', report.canvas ? (report.canvas.costly.length ? 'COSTLY' : 'no cost requests') : '-', '·', report.seconds + 's');
  report.failures.slice(0, 40).forEach((f) => console.log('FAIL', f.key, f.kind, JSON.stringify(f.detail).slice(0, 220)));
  process.exit(report.failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
