# 바이브 스튜디오 WBS

목표: 지크(ZCRE)와 같은 범위의 AI 콘텐츠 스튜디오를 만든다. 마케터가 이미지·영상·오디오를 한곳에서 만들고 크레딧으로 결제하는 서비스다.
기준일: 2026-12-01. 지크의 이름·로고·문구는 쓰지 않고 기능 범위만 맞춘다.

상태 표기: ✅ 구현 완료 · 🟡 일부 구현 · ⬜ 미착수 · 🔑 운영자 작업 필요(키·계정·배포)

## 아키텍처

```
브라우저 (studio/index.html, GitHub Pages)
  ├─ Supabase Auth (이메일 매직링크)
  ├─ Supabase REST (RLS: 본인 데이터만 읽기)  ← 크레딧 잔액, 작업 목록, 캐릭터
  ├─ Edge Function  studio      ← 생성 요청·상태 조회·삭제/복원 (크레딧 차감·환불)
  │     └─ fal.ai 큐 API (이미지/영상/오디오/도구 모델)
  └─ Edge Function  studio-pay  ← PayPal 주문 생성·캡처 → 크레딧 지급
Postgres: studio_profiles · studio_ledger · studio_jobs · studio_characters · studio_payments
```

## 1. 기획·조사
| ID | 작업 | 산출물 | 상태 |
|---|---|---|---|
| 1.1 | 경쟁 서비스(지크) 기능 조사 | `studio/README.md` §1 | ✅ |
| 1.2 | 기능 범위·우선순위 정의 | 이 문서 | ✅ |
| 1.3 | 모델 선정과 크레딧 단가표 (fal 공식 문서로 ID·입력·원가 확인, 원가 ≤ 매출 60%) | `supabase/functions/studio/index.ts` CATALOG | ✅ |
| 1.4 | 요금제·크레딧 패키지 | `studio-pay` PACKAGES | ✅ |

## 2. 인프라·데이터
| ID | 작업 | 산출물 | 상태 |
|---|---|---|---|
| 2.1 | DB 스키마 (프로필·원장·작업·캐릭터·결제) | `supabase/migrations/20261201000000_studio.sql` | ✅ |
| 2.2 | RLS: 본인 데이터만 읽기, 쓰기는 서버만 | 같은 파일 | ✅ |
| 2.3 | 원자적 크레딧 차감·환불·지급 함수 | `studio_spend` / `studio_refund` / `studio_grant` | ✅ |
| 2.4 | 가입 보너스 크레딧 트리거 | `studio_on_signup` (기본 50) | ✅ |
| 2.5 | 마이그레이션 적용 | 운영 DB에 적용 완료 | ✅ |
| 2.6 | 결과물 영구 보관 (Storage 복사) | `studio-outputs` 버킷, 완료 시 자동 복사 (50MB 이하) | ✅ |

## 3. 인증·계정
| ID | 작업 | 산출물 | 상태 |
|---|---|---|---|
| 3.1 | 이메일 매직링크 로그인/로그아웃 | 프론트 로그인 모달 | ✅ |
| 3.2 | 리다이렉트 URL 등록 | Supabase Auth 설정 | 🔑 |
| 3.3 | 소셜 로그인 (Google·카카오) | 로그인 모달 버튼 | ✅ (공급자 설정 🔑) |

## 4. 생성 백엔드 (`studio` 함수)
| ID | 작업 | 상태 |
|---|---|---|
| 4.1 | 사용자 JWT 확인 | ✅ |
| 4.2 | 카탈로그 API (종류·모델·필드·단가) | ✅ |
| 4.3 | 입력 검증 (필드 타입·선택지·길이·이미지 크기) | ✅ |
| 4.4 | 크레딧 선차감 → fal 큐 제출 → 실패 시 즉시 환불 | ✅ |
| 4.5 | 상태 조회, 완료 시 결과 저장, 실패 시 환불 | ✅ |
| 4.6 | 삭제(소프트) + 실행 취소 | ✅ |
| 4.7 | 분당 요청 제한 | ✅ |
| 4.8 | 함수 배포 완료 / FAL_KEY 시크릿 등록 | ✅ / 🔑 |
| 4.9 | fal 웹훅으로 상태 푸시 (본문은 믿지 않고 fal에 재조회) | ✅ |

## 5. 스튜디오 화면 (`studio/index.html`)
| ID | 작업 | 상태 |
|---|---|---|
| 5.1 | 앱 셸: 사이드바, 해시 라우팅, 크레딧 표시, 모바일 대응 | ✅ |
| 5.2 | 간편 생성: 한 줄 입력 → 이미지/영상 자동 선택 | ✅ |
| 5.3 | 이미지 스튜디오: 텍스트→이미지, 이미지 편집 | ✅ |
| 5.4 | 비디오 스튜디오: 텍스트→영상, 이미지→영상, 화면비·길이·해상도 | ✅ |
| 5.5 | 오디오 스튜디오: 음성(TTS), 배경음악 | ✅ |
| 5.6 | 빠른 도구: 배경 제거, 고화질 변환, 프레임 보간 | ✅ |
| 5.7 | 캐릭터 시트: 캐릭터 저장 → 프롬프트·참조 이미지로 재사용 | ✅ |
| 5.8 | 캔버스: 결과물을 보드에 배치하고 이어서 생성, 기기 간 동기화 (`studio_boards`) | ✅ |
| 5.9 | 작업 탭: 진행 상태, 다운로드, 재사용, 삭제/실행 취소 | ✅ |
| 5.10 | 예상 크레딧 표시와 잔액 부족 안내 | ✅ |
| 5.11 | 긴 프롬프트 (20,000자) | ✅ |

## 6. 결제·크레딧
| ID | 작업 | 상태 |
|---|---|---|
| 6.1 | 크레딧 패키지 화면 | ✅ |
| 6.2 | PayPal 주문 생성·캡처, 금액 검증, 중복 지급 방지 | ✅ |
| 6.3 | 사용 내역(원장) 화면 | ✅ |
| 6.4 | PayPal 시크릿 등록 | 🔑 |
| 6.5 | 국내 결제: 토스페이먼츠 (원화, 금액 검증·중복 지급 방지) | ✅ (키 🔑) |
| 6.6 | 월 구독 (Stripe, 서명 검증 웹훅으로 매달 지급, 구독 관리 포털) | ✅ (키 🔑) |

## 8. 글로벌 (다국어)
| ID | 작업 | 상태 |
|---|---|---|
| 8.1 | 화면 문구 전체 번역 테이블: 한국어·English·日本語 | ✅ |
| 8.2 | 브라우저 언어 자동 감지 (지원하지 않는 언어는 English), `?lang=` 우선, 선택 기억 | ✅ |
| 8.3 | 언어 선택 메뉴, 전환해도 현재 화면 유지 | ✅ |
| 8.4 | 모델 이름·설명·입력 항목 번역 (서버 카탈로그는 그대로) | ✅ |
| 8.5 | 날짜·숫자 현지화, 일본어 줄바꿈 처리 | ✅ |
| 8.6 | hreflang, `en/studio/`·`ja/studio/` 단축 주소 | ✅ |
| 8.7 | 로그인 메일이 같은 언어 화면으로 돌아오게 하기, 가입 언어 저장(`locale`) | ✅ |
| 8.8 | PayPal 버튼 언어 맞춤, USD 결제 | ✅ |
| 8.9 | 로그인 메일 다국어 템플릿 (`supabase/templates/magic_link.html`) | ✅ (대시보드에 붙여넣기 🔑) |
| 8.10 | 현지 결제: 한국 토스(KRW), 일본 Stripe(JPY), 그 외 Stripe·PayPal(USD) | ✅ (키 🔑) |
| 8.11 | 약관·개인정보·환불 3개 언어 | ✅ |

## 9. 마무리 (PayPal 단일 결제)
| ID | 작업 | 상태 |
|---|---|---|
| 9.1 | 모델 최신화: Seedance 2.0 / Kling 3.0 Pro / MiniMax H3 / Veo 3.1 Fast / Seedream 4 | ✅ |
| 9.2 | 가격을 해상도·소리·글자 수에 따라 계산 (서버·화면 같은 규칙) | ✅ |
| 9.3 | PayPal 월 구독: 플랜·웹훅 자동 생성, 결제마다 PayPal API로 재확인 후 1회 지급, 해지 | ✅ |
| 9.4 | 결제 화면 PayPal 기준 정리 (토스·Stripe는 키를 넣을 때만 표시) | ✅ |
| 9.5 | 약관: 상호·대표·문의처 기재, 처리 위탁사를 실제 사용 업체로 정정 | ✅ (사업자등록번호·통신판매업 번호·주소 🔑) |

## 10. 수익 구조 (2026-12-02)
| 항목 | 내용 |
|---|---|
| 원가 기준 | 1크레딧 = fal 원가 최대 $0.0075 (모든 모델 동일 비율로 단가 설정) |
| 1회 충전 | $6 / 300 · $19 / 1,000 · $55 / 3,500 크레딧 |
| 월 구독 | $12 / 600 · $35 / 2,000 크레딧 |
| 마진 (크레딧 전부 사용 시, PayPal 수수료 차감 후) | 50~60% |
| 가입 보너스 | 20 크레딧 (최대 원가 약 $0.15) |

## 7. 품질·운영
| ID | 작업 | 상태 |
|---|---|---|
| 7.1 | 브라우저 E2E 24개 + 서버 함수 테스트 26개 | ✅ `tests/studio-e2e.cjs`, `tests/studio-functions.test.cjs` |
| 7.2 | 실제 fal 호출 스모크 테스트 | 🔑 키 등록 후 |
| 7.3 | 관리자 화면: 현황·모델별 사용량·실패 목록·사용자 검색·크레딧 조정 | ✅ |
| 7.4 | 이용약관·개인정보처리방침·환불 정책 (`studio/legal.html`) | ✅ (사업자 정보 🔑) |
| 7.5 | MCP 서버 (`/functions/v1/studio?mcp`, API 키 인증, 도구 5개) + API 키 관리 화면 | ✅ |

## 운영자 체크리스트 (🔑) — 배포는 끝났고, 아래는 키·계정이 필요한 일

1. **AI 생성 켜기**: Supabase → Edge Functions → Secrets 에 `FAL_KEY` 등록. 등록 즉시 생성이 동작한다.
2. **로그인 돌아올 주소**: Authentication → URL Configuration → Redirect URLs 에 `https://aiaijungle.github.io/vibe-ebook/studio/**` 추가.
3. **소셜 로그인**: Authentication → Providers 에서 Google, Kakao 를 켜고 각 개발자 콘솔의 Client ID/Secret 입력.
4. **로그인 메일 3개 언어**: Authentication → Email Templates → Magic Link 에 `supabase/templates/magic_link.html` 내용 붙여넣기.
5. **결제** (필요한 것만):
   - 토스: `TOSS_CLIENT_KEY`, `TOSS_SECRET_KEY`
   - Stripe: `STRIPE_SECRET_KEY`, 그리고 Stripe 대시보드 → Webhooks 에 `https://hzobwciaqtbfaxxvcots.supabase.co/functions/v1/studio-pay?webhook=stripe` 추가 (이벤트: checkout.session.completed, invoice.paid, customer.subscription.updated, customer.subscription.deleted) 후 `STRIPE_WEBHOOK_SECRET`
   - PayPal: `PAYPAL_CLIENT_ID`, `PAYPAL_SECRET`, `PAYPAL_ENV=live`
6. **사업자 정보**: `studio/legal.html` 맨 위 `OPERATOR` 에 상호·대표자·사업자등록번호·통신판매업 신고번호·주소·이메일·전화 입력. 유료 판매 전에 필수.
7. **모델 ID 확인**: `supabase/functions/studio/index.ts` CATALOG 의 fal 엔드포인트를 https://fal.ai/models 에서 확인 (최신 Seedance 2.x·Veo 3.1 등으로 교체 가능).
