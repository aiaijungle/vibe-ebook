// 작품 공유 주소 /s/<작품번호>
// · 사람: 작품 페이지(/studio/#/s/<번호>)로 바로 보낸다
// · 카카오톡·페이스북 같은 미리보기 봇: 그 작품의 제목과 그림이 담긴 짧은 페이지를 준다
// 만든 사람이 공유를 켠 작품만 보인다(studio_share_get). 만든 사람 정보는 받지도 내보내지도 않는다.
const SB = 'https://hzobwciaqtbfaxxvcots.supabase.co';
// 화면(studio/index.html)에 이미 공개된 익명 키
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh6b2J3Y2lhcXRiZmF4eHZjb3RzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg2NTMxMTYsImV4cCI6MjA5NDIyOTExNn0.9VatQ5UxJrAKEE9gOcknvVvd_9I0j9GgQWe_UvtcfCg';
const SITE = 'https://rhemastudio.ai';
const COVER = SITE + '/studio/showcase/seedance-25-bloom-share.jpg';
const BOT = /kakaotalk-scrap|facebookexternalhit|facebot|twitterbot|slackbot|discordbot|telegrambot|whatsapp\/|linkedinbot|line-poker|linespider|skypeuripreview|yeti\/|googlebot|bingbot/i;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const media = (u) => (typeof u === 'string' && u.startsWith(SB + '/storage/v1/object/public/') && !/["'<>\s]/.test(u) ? u : '');

module.exports = async (req, res) => {
  const u = new URL(req.url, SITE);
  const id = String((req.query && req.query.id) || u.searchParams.get('id') || '');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, noai, noimageai');
  if (!/^[A-Za-z0-9]{10}$/.test(id)) { res.statusCode = 302; res.setHeader('Location', '/studio/'); return res.end(); }
  const q = new URLSearchParams();
  for (const k of ['utm_source', 'utm_medium', 'lang']) { const v = u.searchParams.get(k); if (v && /^[\w-]{1,30}$/.test(v)) q.set(k, v); }
  const to = '/studio/' + (q.size ? '?' + q : '') + '#/s/' + id;
  if (!BOT.test(req.headers['user-agent'] || '')) { res.statusCode = 302; res.setHeader('Location', to); return res.end(); }

  let g = null;
  try {
    const r = await fetch(SB + '/rest/v1/rpc/studio_share_get', { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_id: id }), signal: AbortSignal.timeout(4000) });
    g = r.ok ? await r.json() : null;
  } catch (e) { /* 못 읽으면 기본 소개 카드 */ }
  const on = !!(g && g.ok), video = on && g.kind === 'video';
  // 카드 제목에는 프롬프트를 넣지 않는다: 카카오 등은 카드를 따로 저장해 두어 공유를 꺼도 이미 받은 카드는 남는다
  const title = on ? (video ? 'AI로 만든 영상을 보여 드릴게요' : 'AI로 만든 그림을 보여 드릴게요') : '레마스 AI | 쇼츠·릴스·광고 영상 제작';
  const desc = on ? '레마스AI로 만든 작품이에요 (AI 생성). 보고 나도 만들어 보세요.' : '말하면, 장면이 됩니다.';
  // 서버가 공유 중에만 주는 카드 그림(card_image)은 이 작품 번호의 정해진 주소일 때만 쓴다(시황 합의 12/9)
  // 없으면 그림 작품은 그 그림을, 영상은 대표 장면(poster)을 쓴다
  const card = on && g.card_image === SITE + '/api/share-poster/' + id ? g.card_image : '';
  const img = card || (on && (media(g.poster) || (!video && media(g.url)))) || COVER;
  const m = (p, c) => '<meta property="' + p + '" content="' + esc(c) + '">';
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>' + esc(title) + '</title>' + m('og:type', 'website') + m('og:site_name', '레마스AI') + m('og:url', SITE + '/s/' + id) +
    m('og:title', title) + m('og:description', desc) + m('og:image', img) + '<meta name="twitter:card" content="summary_large_image"></head><body><a href="' + esc(to) + '">' + esc(title) + '</a></body></html>');
};
