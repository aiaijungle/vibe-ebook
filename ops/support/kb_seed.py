#!/usr/bin/env python3
"""지식베이스 원본 → supabase/migrations/20261206020000_studio_kb_seed.sql
고칠 때는 여기서 고치고 다시 실행한다. 답은 약관(studio/legal.html)·가격(studio-pay)·실제 기능과 같아야 한다.
escalate=True: AI가 안내는 하되 사람이 꼭 확인 (돈·계정·안전)."""
import os
import sys

sys.dont_write_bytecode = True  # ops/ 에 __pycache__ 를 남기지 않는다
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kb_i18n import KB_I18N  # noqa: E402  (ja·zh·es)

KB = [
    # slug, category, sort, escalate, keywords, ko(q, a), en(q, a)
    ('credits', 'billing', 10, False, '크레딧 credit 포인트 가격 비용 얼마 cost price',
     ('크레딧은 무엇이고 얼마나 드나요?',
      '크레딧은 레마에서 만들 때 쓰는 단위예요. 가입하면 20크레딧을 드려요. 만들기 버튼 옆에 필요한 크레딧이 미리 보이고, 만들 때 빠져요. 이미지는 몇 크레딧, 영상은 길이와 모델에 따라 더 들어요. 남은 크레딧은 왼쪽 메뉴 [크레딧]에서 볼 수 있어요.'),
     ('What are credits and how much do things cost?',
      'Credits are what you spend to create in Rhema. You get 20 free credits when you sign up. The cost is shown next to the Create button before you start and is taken when you create. Images cost a few credits; videos cost more depending on length and model. See your balance under Credits in the menu.')),
    ('failed-refund', 'generation', 20, False, '실패 에러 오류 안됨 환불 돌려 크레딧 사라 failed error refund missing',
     ('만들기가 실패했는데 크레딧은요?',
      '모델이 결과를 못 만든 작업의 크레딧은 자동으로 돌려드려요. 따로 신청할 필요가 없어요. [작업] 화면에서 실패한 작업을 보면 "환불됨"으로 표시되고, [크레딧] 화면의 사용 내역에도 환불이 보여요. 같은 내용으로 다시 시도하거나, 문구를 조금 바꿔 보세요.'),
     ('My creation failed. What about my credits?',
      'Credits for a job the model could not finish are returned automatically. You do not need to ask. In Jobs the failed item shows as refunded, and the refund also appears in your credit history. Try again, or reword the prompt a little.')),
    ('slow-job', 'generation', 30, False, '오래 느림 대기 멈춤 진행 안끝 기다 slow stuck waiting queue long',
     ('작업이 오래 걸려요 / 멈춘 것 같아요',
      '이미지는 보통 몇 초~1분, 영상은 1~5분 걸려요. 사람이 많으면 대기열에서 조금 더 기다릴 수 있어요. 화면을 닫아도 계속 만들어지고, [작업]에서 이어서 볼 수 있어요. 1시간이 지나도 끝나지 않으면 이 문의에 작업을 골라 알려 주세요. 확인 후 크레딧을 돌려드려요.'),
     ('My job is slow or looks stuck',
      'Images usually take seconds to a minute, videos 1 to 5 minutes. When it is busy you may wait a little in the queue. You can close the page; it keeps going and you can find it in Jobs. If it is still not done after an hour, tell us which job here and we will check and return the credits.')),
    ('buy', 'billing', 40, False, '충전 결제 구매 카드 토스 페이팔 스트라이프 패키지 buy purchase pay card paypal stripe package',
     ('크레딧은 어떻게 충전하나요?',
      '[크레딧] 화면에서 팩을 고르세요. 스타터 300크레딧, 크리에이터 1,000크레딧, 스튜디오 3,500크레딧이 있어요. 원화는 토스(카드·간편결제), 달러는 카드·PayPal, 엔화는 카드로 낼 수 있어요. 첫 결제에는 크레딧을 20% 더 드려요. 매달 쓰신다면 구독이 크레딧당 더 저렴해요.'),
     ('How do I buy credits?',
      'Open Credits and pick a pack: Starter 300, Creator 1,000 or Studio 3,500 credits. Pay in KRW with Toss, in USD by card or PayPal, or in JPY by card. Your first purchase gets 20% extra credits. If you create every month, a subscription costs less per credit.')),
    ('refund-policy', 'refund', 50, True, '환불 취소 결제취소 돈 돌려 청약철회 refund cancel money back chargeback',
     ('결제한 금액을 환불받을 수 있나요?',
      '결제일로부터 7일 안이고 산 크레딧을 한 번도 쓰지 않았다면 전액 환불돼요. 일부 썼다면 쓴 크레딧을 팩 단가로 빼고 남은 금액을 돌려드려요. 7일이 지나면 디지털 콘텐츠 특성상 환불이 어려워요. 결제 일시와 결제 수단을 알려 주시면 담당자가 확인해 영업일 3일 안에 답드려요. 환불은 결제 수단에 따라 3~7영업일 걸려요.'),
     ('Can I get a refund for a purchase?',
      'Within 7 days of payment, unused credits are refunded in full. If you used some, we deduct the used credits at the pack price and refund the rest. After 7 days refunds are generally not possible for digital content. Tell us the payment date and method; a person will reply within 3 business days. Refunds take 3 to 7 business days depending on the payment method.')),
    ('subscription', 'billing', 60, False, '구독 해지 취소 갱신 월간 연간 subscription cancel renew monthly yearly plan',
     ('구독은 어떻게 해지하나요?',
      '[크레딧] 화면의 구독 관리 버튼에서 언제든 해지할 수 있어요. 해지해도 이번 기간이 끝날 때까지는 그대로 쓸 수 있고, 이미 받은 크레딧도 남아요. 이번 달 결제분의 크레딧을 하나도 쓰지 않았다면 7일 안에 환불을 요청할 수 있어요. PayPal로 구독했다면 PayPal 계정의 자동 결제에서도 해지할 수 있어요.'),
     ('How do I cancel my subscription?',
      'Use Manage subscription on the Credits page at any time. You keep access until the current period ends, and credits you already received stay. If you have not used any credits from this month\'s payment, you can ask for a refund within 7 days. If you subscribed with PayPal, you can also cancel under automatic payments in PayPal.')),
    ('free-limit', 'generation', 70, False, '무료 한도 막힘 사용불가 제한 limit free blocked busy budget',
     ('무료로 쓰는데 "잠시 후"라며 막혀요',
      '무료 사용은 한 달 전체 사용량에 한도가 있어서, 사람이 몰리면 무료 생성이 잠시 멈출 수 있어요. 한 번이라도 충전한 회원은 이 한도와 상관없이 바로 만들 수 있어요. 동시에 만들 수 있는 개수는 무료 2개, 충전 회원 4개예요.'),
     ('I am on the free plan and creating is paused',
      'Free usage has a shared monthly limit, so free creation can pause when it is busy. Members who have bought credits at least once can always create. You can run 2 jobs at once on the free plan and 4 after buying credits.')),
    ('save', 'share', 80, False, '저장 다운로드 갤러리 사진첩 아이폰 안드로이드 save download gallery iphone android',
     ('만든 영상을 휴대폰에 저장하려면?',
      '영상이 완성되면 뜨는 창에서 [저장]을 누르거나, [작업]의 결과 카드에서 저장 버튼을 누르세요. 아이폰은 공유 창이 뜨면 "비디오 저장"을, 안 뜨면 새 탭에서 영상을 길게 눌러 저장하세요. 안드로이드는 다운로드 폴더에 저장돼요.'),
     ('How do I save a video to my phone?',
      'Tap Save on the pop-up when your video is ready, or the save button on the result card in Jobs. On iPhone choose "Save Video" in the share sheet; if a new tab opens instead, press and hold the video to save it. On Android it goes to your Downloads folder.')),
    ('share', 'share', 90, False, '공유 자랑 링크 인스타 틱톡 쇼츠 공개 비공개 share link instagram tiktok shorts public private',
     ('만든 걸 SNS에 자랑하거나 링크로 보내려면?',
      '결과 카드의 [공유]를 누르면 자랑 페이지 링크가 생겨요. 누구나 로그인 없이 볼 수 있고, 프롬프트 공개는 고를 수 있어요. 인스타그램·틱톡·쇼츠는 영상을 저장한 뒤 앱에서 올리면 돼요. 공개를 끄면 링크가 바로 닫혀요. 그 링크로 친구가 가입하면 초대 보상도 받아요.'),
     ('How do I share or show off what I made?',
      'Tap Share on the result card to get a showcase link anyone can watch without logging in; you choose whether to show your prompt. For Instagram, TikTok and Shorts, save the video and post it from the app. Turning sharing off closes the link right away. If a friend signs up from your link, you get referral rewards.')),
    ('commercial', 'account', 100, False, '상업 광고 판매 저작권 권리 수익 commercial copyright rights ads sell license',
     ('만든 결과물을 광고나 판매에 써도 되나요?',
      '네. 만든 결과물의 권리는 관련 법과 각 AI 모델 제공사의 정책이 허용하는 범위에서 만든 분께 있어요. 다만 남의 얼굴·목소리·상표·저작물을 허락 없이 쓰면 안 되고, 실존 인물로 오해하게 만드는 콘텐츠도 안 돼요. 광고에 쓸 때는 플랫폼 규칙에 따라 AI 생성 표시를 해 주세요.'),
     ('Can I use my results for ads or to sell?',
      'Yes. You own the rights to what you make, as far as the law and each AI model provider\'s policy allow. Do not use other people\'s faces, voices, trademarks or works without permission, and do not make content that could be mistaken for a real person. When using it in ads, label it as AI-generated as the platform requires.')),
    ('blocked', 'safety', 110, False, '차단 거절 금지 안만들어 blocked refused not allowed policy',
     ('"만들 수 없는 내용"이라며 거절돼요',
      '성적인 내용, 아동, 실존 인물 사칭·딥페이크, 폭력·혐오를 부추기는 내용은 만들 수 없어요. 문제없는 내용인데 막혔다면 단어 하나 때문일 수 있으니 표현을 바꿔 보세요. 거절된 요청은 크레딧이 빠지지 않아요.'),
     ('My request was refused as not allowed',
      'We do not create sexual content, anything involving minors in that way, impersonation or deepfakes of real people, or content that promotes violence or hate. If your request is harmless, a single word may have triggered the filter; try rephrasing. Refused requests do not use credits.')),
    ('gift', 'gift', 120, False, '선물 보내기 받기 코드 만료 gift send receive code expire',
     ('크레딧 선물은 어떻게 하나요?',
      '[선물하기] 화면에서 친구에게 크레딧을 보내거나, 가게 사장님께 홍보 영상과 편지를 보낼 수 있어요. 크레딧 선물은 한 번이라도 충전한 회원만 보낼 수 있고, 한 번에 10~1,000크레딧, 한 달 3,000크레딧까지예요. 받은 사람이 90일 안에 열지 않으면 크레딧이 보낸 사람에게 돌아가요.'),
     ('How do gifts work?',
      'On the Gift page you can send credits to a friend, or send a promo video and a note to a shop owner. Credit gifts are for members who have bought credits at least once: 10 to 1,000 credits per gift, up to 3,000 a month. If the gift is not opened within 90 days, the credits go back to the sender.')),
    ('referral', 'gift', 130, False, '초대 친구 추천 보상 코드 referral invite friend reward',
     ('친구를 초대하면 무엇을 받나요?',
      '내 초대 링크로 친구가 가입하면 친구는 10크레딧을 더 받아요. 그 친구가 처음 충전하면 친구가 받은 크레딧의 15%를 보상으로 드려요. 한 달에 10명까지 보상돼요. 만든 결과를 공유하면 링크에 내 초대 코드가 자동으로 붙어요.'),
     ('What do I get for inviting friends?',
      'When a friend signs up with your invite link, they get 10 extra credits. When that friend makes their first purchase, you get 15% of the credits they bought. Rewards count for up to 10 friends a month. Any link you share from Rhema automatically carries your invite code.')),
    ('login', 'account', 140, False, '로그인 이메일 링크 안옴 메일 스팸 login email link not received magic',
     ('로그인 메일이 오지 않아요',
      '스팸함·프로모션함을 먼저 확인해 주세요. 1분쯤 기다린 뒤 다시 요청하고, 메일 주소에 오타가 없는지 봐 주세요. 메일 속 링크는 같은 브라우저에서 열어야 해요. 구글·카카오 로그인도 쓸 수 있어요.'),
     ('I did not get the login email',
      'Check your spam or promotions folder first. Wait about a minute, request again, and check the address for typos. Open the link in the same browser you requested it from. You can also log in with Google or Kakao.')),
    ('account-delete', 'account', 150, True, '탈퇴 계정 삭제 개인정보 데이터 지워 delete account privacy data remove gdpr',
     ('계정을 지우고 싶어요 / 내 정보를 지워 주세요',
      '이 문의로 요청해 주시면 담당자가 본인 확인 후 처리해요. 탈퇴하면 개인정보와 결과물은 지체 없이 지워져요. 다만 법에 따라 결제·환불 기록은 5년, 접속 기록은 3개월 보관해요. 남은 크레딧은 탈퇴와 함께 사라지니, 환불 가능 기간이라면 먼저 환불을 요청하세요.'),
     ('Delete my account or my data',
      'Ask here and a person will verify and process it. When you leave, your personal data and creations are deleted without delay, except payment and refund records kept for 5 years and access logs for 3 months, as the law requires. Remaining credits are lost, so request a refund first if you are still within the refund period.')),
    ('api', 'api', 160, False, 'api mcp 키 연동 개발 에이전트 클로드 key developer agent integration',
     ('API나 AI 에이전트(MCP)로 쓸 수 있나요?',
      '네. [AI 연결] 화면에서 API 키를 만들면 REST API와 MCP로 레마를 쓸 수 있어요. 키는 만들 때 한 번만 보여요. 크레딧은 화면에서 쓸 때와 똑같이 빠져요. 키가 새어 나갔다면 바로 그 화면에서 지우고 새로 만드세요.'),
     ('Can I use Rhema through an API or an AI agent (MCP)?',
      'Yes. Create an API key on the AI Connect page to use the REST API and MCP. The key is shown only once. Credits are used the same way as in the app. If a key leaks, revoke it on that page right away and create a new one.')),
    ('quality', 'generation', 170, False, '품질 이상 얼굴 손 글자 깨짐 원하는대로 quality weird face hands text wrong',
     ('결과가 원하는 대로 안 나와요',
      'AI 결과는 매번 조금씩 달라요. 누가·무엇을·어디서·어떤 느낌으로를 한 문장에 구체적으로 써 보세요. 영상은 먼저 이미지로 장면을 맞춘 뒤 그 이미지로 영상을 만들면 더 잘 나와요. 글자는 그림 속보다 자막으로 넣는 게 깔끔해요. 결과 품질 자체로는 크레딧을 돌려드리기 어려워요.'),
     ('The result is not what I wanted',
      'AI results vary each time. Describe who, what, where and the mood in one specific sentence. For video, get the scene right as an image first, then make a video from that image. Text looks cleaner as captions than inside the picture. We generally cannot refund credits for result quality alone.')),
    ('contact', 'other', 180, False, '사람 상담원 연락 전화 메일 직원 human agent contact phone email',
     ('사람과 이야기하고 싶어요',
      'AI 답이 도움이 안 됐다면 "도움이 안 됐어요"를 눌러 주세요. 바로 담당자에게 넘어가고, 영업일 기준 3일 안에 이 화면으로 답드려요. 돈·계정·안전에 관한 문의는 처음부터 담당자가 확인해요.'),
     ('I want to talk to a person',
      'If the AI answer did not help, tap "No (talk to a person)". It goes straight to a person, who will reply here within 3 business days. Questions about money, your account or safety are always checked by a person.')),
]


def q(s):
    return "$kb$" + s + "$kb$"


rows = []
for slug, cat, sort, esc, kw, ko, en in KB:
    for lang, (qq, aa) in (('ko', ko), ('en', en)):
        rows.append("(%s,'%s','%s',%s,%s,%s,%s,%d)" % (q(slug), lang, cat, q(qq), q(aa), q(kw), 'true' if esc else 'false', sort))
    tr = KB_I18N.get(slug, {})
    assert set(tr) == {'ja', 'zh', 'es'}, slug + ' needs ja/zh/es'
    for lang in ('ja', 'zh', 'es'):
        qq, aa, kw2 = tr[lang]
        assert '$kb$' not in qq + aa + kw2
        rows.append("(%s,'%s','%s',%s,%s,%s,%s,%d)" % (q(slug), lang, cat, q(qq), q(aa), q(kw2 + ' ' + kw), 'true' if esc else 'false', sort))
assert set(KB_I18N) == {r[0] for r in KB}, 'kb_i18n slugs must match KB'

sql = ("-- 지식베이스 기본 글 (ops/support/kb_seed.py 로 만든다. 직접 고치지 말 것)\n"
       "insert into public.studio_kb (slug, lang, category, question, answer, keywords, escalate, sort) values\n" +
       ",\n".join(rows) +
       "\non conflict (slug, lang) do update set category = excluded.category, question = excluded.question, answer = excluded.answer,\n"
       "  keywords = excluded.keywords, escalate = excluded.escalate, sort = excluded.sort, updated_at = now();\n")
root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
open(os.path.join(root, 'supabase/migrations/20261206020000_studio_kb_seed.sql'), 'w').write(sql)
print(len(rows), 'rows')
