// 작품 공유 주소(/s/<번호>) 시험: node tests/share-preview.cjs
const assert = require('assert'), h = require('../api/s.js');
const PUB = 'https://hzobwciaqtbfaxxvcots.supabase.co/storage/v1/object/public/studio-outputs/';
const KAKAO = 'facebookexternalhit/1.1; kakaotalk-scrap/1.0; +https://devtalk.kakao.com/';
let calls = 0, reply = null;
global.fetch = async () => { calls++; if (reply === 'down') throw new Error('down'); return { ok: true, json: async () => reply }; };
const run = async (url, ua) => { const r = { h: {}, setHeader(k, v) { this.h[k] = v; }, end(b) { this.body = b || ''; } }; await h({ url, headers: { 'user-agent': ua } }, r); return r; };
(async () => {
  let r = await run('/api/s?id=abc1234567&utm_source=kakao&utm_medium=share&x=1', 'Mozilla/5.0 (iPhone) KAKAOTALK 11.0');
  assert.equal(r.statusCode, 302); assert.equal(r.h.Location, '/studio/?utm_source=kakao&utm_medium=share#/s/abc1234567'); assert.equal(calls, 0, '사람이 열 때 조회수를 두 번 올리지 않는다');
  r = await run('/api/s?id=//evil.test', KAKAO); assert.equal(r.h.Location, '/studio/'); assert.equal(calls, 0);
  reply = { ok: true, kind: 'image', url: PUB + 'u/a.jpg', prompt: '"><script>alert(1)</script> 고래' };
  r = await run('/api/s?id=abc1234567', KAKAO); assert.equal(r.statusCode, 200); assert(r.body.includes('og:image" content="' + PUB + 'u/a.jpg"')); assert(!r.body.includes('<script>')); assert(!r.body.includes('고래'), '카드 제목에 프롬프트를 넣지 않는다'); assert(r.body.includes('AI로 만든 그림')); assert(/no-store/.test(r.h['Cache-Control'])); assert(/noindex/.test(r.h['X-Robots-Tag']));
  reply = { ok: true, kind: 'video', url: PUB + 'u/a.mp4', prompt: null }; r = await run('/api/s?id=abc1234567', KAKAO); assert(r.body.includes('AI로 만든 영상')); assert(r.body.includes('bloom-share.jpg'));
  reply.poster = PUB + 'u/a-poster.jpg'; r = await run('/api/s?id=abc1234567', KAKAO); assert(r.body.includes('a-poster.jpg'));
  reply.poster = 'https://evil.test/x.jpg'; r = await run('/api/s?id=abc1234567', KAKAO); assert(!r.body.includes('evil.test'), '우리 저장소 그림만 쓴다');
  const CARD = 'https://rhemastudio.ai/api/share-poster/abc1234567';
  reply = { ok: true, kind: 'video', url: null, poster: PUB + 'u/a-poster.jpg', card_image: CARD }; r = await run('/api/s?id=abc1234567', KAKAO); assert(r.body.includes('og:image" content="' + CARD + '"'), '카드 그림 주소를 먼저 쓴다');
  for (const bad of ['https://rhemastudio.ai/api/share-poster/zzz9999999', 'https://evil.test/api/share-poster/abc1234567', CARD + '?x=1', CARD + '"><b>', 'http://rhemastudio.ai/api/share-poster/abc1234567', null]) {
    reply = { ok: true, kind: 'video', url: null, card_image: bad }; r = await run('/api/s?id=abc1234567', KAKAO); assert(r.body.includes('bloom-share.jpg'), '다른 작품·도메인·꼬리표가 붙은 주소는 받지 않는다: ' + bad); }
  reply = { ok: false, card_image: CARD }; r = await run('/api/s?id=abc1234567', KAKAO); assert(!r.body.includes('share-poster'), '공유가 꺼지면 카드 그림 주소도 쓰지 않는다');
  for (const x of [{ ok: false }, 'down']) { reply = x; r = await run('/api/s?id=abc1234567', KAKAO); assert.equal(r.statusCode, 200); assert(r.body.includes('말하면, 장면이 됩니다')); }
  console.log('ok - share preview: people go to the work, bots get its card, private or broken falls back, no injection');
})().catch((e) => { console.error(e); process.exit(1); });
