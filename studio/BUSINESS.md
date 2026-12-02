# 바이브 스튜디오 사업 메모

최종 갱신: 2026-12-02. 운영 구조와 수익 구조, 공급처(fal.ai) 관련 결정 사항을 정리한다.
기술 구성은 [README.md](README.md), 작업 진행 상태는 [WBS.md](WBS.md)를 본다.

## 1. 구조 한눈에

```
고객 ──(PayPal 결제)──▶ 바이브 스튜디오 크레딧 ──(생성 요청)──▶ fal.ai ──▶ Seedance·Kling·Veo·MiniMax·Flux 등
                                  │
                                  └ 매출 − PayPal 수수료 − fal 원가 = 남는 돈
```

- 고객은 크레딧을 사고, 이미지·영상·음성을 만들 때마다 크레딧을 쓴다.
- 우리는 fal.ai에 원가를 내고 모델을 쓴다. fal 키 하나로 모든 모델을 쓰고, 요금도 fal 한 곳에서 나간다.
- 같은 구조의 서비스로 Higgsfield가 있다. Higgsfield는 fal을 파트너 중 하나로 쓰고, 그 위에 자체 기획·편집 기능을 얹어 판다.

## 2. 가격과 마진 (2026-12-02 적용)

**원가 원칙**: 1크레딧을 쓸 때 fal에 나가는 돈은 최대 약 $0.0075. 모든 모델의 크레딧 단가를 이 기준으로 맞췄다.
가격 출처: fal 공식 모델 문서 `https://fal.ai/models/<모델 ID>/llms.txt`.

| 상품 | 가격 | 크레딧 | PayPal 수수료 뺀 매출* | fal 원가(최대) | 남는 돈 | 마진 |
|---|---|---|---|---|---|---|
| 스타터 | $6 (₩8,900) | 300 | $5.44 | $2.25 | 약 $3.2 | 59% |
| 크리에이터 | $19 (₩25,900) | 1,000 | $17.86 | $7.50 | 약 $10.4 | 58% |
| 스튜디오 | $55 (₩72,900) | 3,500 | $52.28 | $26.25 | 약 $26.0 | 50% |
| 월 베이직 | $12 | 매달 600 | $11.17 | $4.50 | 약 $6.7 | 60% |
| 월 프로 | $35 | 매달 2,000 | $33.16 | $15.00 | 약 $18.2 | 55% |

\* PayPal 해외 결제 수수료를 약 4.4% + $0.30으로 가정한 추정치. 실제 수수료는 계정 조건으로 확인할 것.

- 위 마진은 크레딧을 전부 썼을 때 기준이다. 사놓고 안 쓰는 크레딧(유료 크레딧 1년 만료)만큼 실제로는 더 남는다.
- 가입 보너스는 20크레딧이다. 가입자 1명당 최대 원가는 약 $0.15다.
- 생성 단가 예시:
  - Seedance 2.0 Fast 480p 5초 = 75크레딧 (fal 원가 약 $0.54)
  - Veo 3.1 Fast 8초 = 160크레딧 (fal 원가 약 $1.20)
- 가격을 바꿀 때 고칠 곳: `supabase/functions/studio-pay/index.ts`의 PACKAGES·PLANS. 화면은 이 값을 그대로 따른다.
- 모델 단가를 바꿀 때 고칠 곳: `supabase/functions/studio/index.ts`의 CATALOG `price`.
- 가격 변경 이력:
  - 2026-12-01: $5/$15/$45, 월 $9/$25, 가입 50크레딧. 마진 36~50%.
  - 2026-12-02: 현재 가격으로 인상. 마진 50~60%. 가입 보너스 20크레딧.

## 3. fal.ai와의 관계

조사일: 2026-12-02.

### 일반 API 이용: 누구나 가능 (현재 방식)
- 가입하고 결제 카드를 등록하면 바로 API 키가 나온다. 심사나 계약은 없다.
- 이렇게 받은 API로 서비스를 만들어 유료로 파는 것이 바이브 스튜디오의 구조다. 재판매 조건은 fal 이용약관에서 확인할 것.

### 공식 파트너·지원 프로그램: 신청·심사 필요
| 프로그램 | 내용 | 우리 해당 여부 |
|---|---|---|
| 스타트업 프로그램 | 생성 AI 서비스를 만드는 유럽·아시아 스타트업 대상. 크레딧 $1,000부터 시작, 월 fal 사용액이 $1,000·$2,500을 넘으면 지원 확대. 투자 유치가 필수는 아니고 실적으로도 신청 가능 | 해당 가능성 있음. 신청 권장 |
| Enterprise | 대량 사용 시 영업팀 상담으로 맞춤 단가 | 월 사용액이 수천 달러가 되면 검토 |
| 투자사·액셀러레이터 혜택 | YC, a16z, Entrepreneur's First 포트폴리오 전용 크레딧 | 해당 없음 |
| 공식 리셀러 계약 | 공개 프로그램 확인 안 됨 | — |

Higgsfield 같은 공식 파트너는 사용량이 아주 큰 회사가 fal과 따로 맺은 관계로 보인다. 계약 세부 내용은 공개되어 있지 않다.

### 단계별 계획
1. **지금:** fal 일반 가입 → 키 발급 → Supabase에 `FAL_KEY` 등록 → 스튜디오 켜기. fal 대시보드에 월 사용 한도를 꼭 건다.
2. **동시에 (2026-12-02 신청 완료):** 스타트업 프로그램을 신청한다. 크레딧 $1,000을 받으면 초기 원가가 0이 되어 그만큼 순이익이 된다.
3. **월 fal 사용액이 수천 달러가 되면:** Enterprise 상담으로 단가를 낮춘다. 판매가가 같으면 단가가 내려간 만큼 마진이 커진다.

### 출처
- fal 스타트업 프로그램: https://fal.ai/startup-program
- fal startups: https://fal.ai/startups
- fal 빌더 그랜트: https://fal.ai/builder-grant
- fal Enterprise(에이전트 요금제): https://fal.ai/docs/documentation/agent/access-and-pricing.md
- fal FAQ: https://fal.ai/docs/faq
- Higgsfield 소개(파트너 목록): https://higgsfield.ai/about
- Higgsfield 대표 인터뷰(Sacra): https://sacra.com/research/alex-mashrabov-higgsfield-ai-video-production/

## 4. 결제 (PayPal)

- AI바이블 해외 결제에 쓰는 PayPal 앱을 그대로 쓴다. 새 앱은 필요 없다.
- Supabase Secrets에 넣을 값:
  - `PAYPAL_CLIENT_ID`: AI바이블 결제 페이지의 live ID (`ARYadv…`)
  - `PAYPAL_SECRET`: 같은 앱의 Secret. PayPal 개발자 사이트 Live 탭이나 AI바이블 결제 서버(Render) 환경 변수에서 확인한다.
  - `PAYPAL_ENV`: `live`
- 스튜디오 주문은 "Vibe Studio credits"로 따로 기록된다. 월 구독용 알림 주소는 첫 구독 때 자동으로 추가된다. AI바이블 결제에는 영향이 없다.
- 월 구독은 PayPal 비즈니스 계정에서 정기결제가 허용되어 있어야 한다.

## 5. 남은 일 (대표 직접)

| 순서 | 할 일 | 상태 |
|---|---|---|
| 1 | fal.ai 가입·충전·월 한도 설정, `FAL_KEY`를 Supabase Secrets에 등록 | 대기 |
| 2 | PayPal 키 3개를 Supabase Secrets에 등록 | 대기 |
| 3 | Supabase Auth Redirect URLs에 `https://aiaijungle.github.io/vibe-ebook/studio/**` 추가 | 대기 |
| 4 | `studio/legal.html`에 사업자등록번호·통신판매업 신고번호·주소·전화 기재 | 대기 |
| 5 | fal 스타트업 프로그램 신청 | ✅ 2026-12-02 신청 (결과 대기: 크레딧 $1,000부터, 승인 메일 확인) |
| 6 | (선택) Supabase Auth CAPTCHA 켜기: 무료 크레딧 악용 방지 | 대기 |
| 7 | (장기) 스튜디오 전용 도메인: 전자책 사이트와 로그인 정보 분리 | 검토 |
