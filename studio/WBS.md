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
| 구독 | 월 $12 / 700 · 월 $35 / 2,200 · 연 $120 / 7,600 · 연 $336 / 21,400 크레딧 |
| 마진 (크레딧 전부 사용 시, PayPal 수수료 차감 후) | 50~60% |
| 가입 보너스 | 20 크레딧 (최대 원가 약 $0.15) |

## 11. 지크 화면 참고 추가 (2026-12-02)
| ID | 작업 | 상태 |
|---|---|---|
| 11.1 | 비디오 스튜디오 탭: 텍스트·이미지·레퍼런스→비디오, 비디오 편집(Kling O1), 비디오 확장(Veo 3.1), 모션 따라하기(Kling 2.6) | ✅ |
| 11.2 | 빠른 도구: 영상 번역(ElevenLabs), 세로 영상 변환(MiniMax H3 Max), 뎁스 맵 | ✅ |
| 11.3 | 올린 영상 길이로 과금 (서버가 MP4 헤더에서 길이 확인) | ✅ |
| 11.4 | 동시 생성 한도: 무료 2개, 결제 고객 4개 | ✅ |
| 11.5 | 6자리 코드 로그인 (앱 안 브라우저에서도 화면 유지) | ✅ (메일 템플릿 붙여넣기 🔑) |
| 11.6 | 손님 가입 안내 창 + 오늘 하루 보지 않기, 로그인 전 입력 보존 | ✅ |
| 11.7 | 예시 갤러리 영상 16편 (글자 없는 것만) | ✅ |
| 11.8 | 부분 수정(마스크 그리기 인페인팅) | ⬜ (지금은 "이미지 편집"으로 문장 수정) |

## 12. AI 연결: API·MCP (2026-12-02)
누구나 Claude·ChatGPT·자동화 도구에서 스튜디오를 쓰게 한다. 인증은 사용자가 만드는 API 키(`vs_` + 40자리, 서버에는 SHA-256만 저장) 하나.

| ID | 작업 | 산출물 | 상태 |
|---|---|---|---|
| 12.1 | REST API `/functions/v1/studio/api/v1`: models · credits · estimate · generate(wait) · jobs · jobs/{id}(wait) · uploads | `studio/index.ts` handleApi | ✅ |
| 12.2 | OpenAPI 3.1 문서 `/functions/v1/studio/openapi.json` (GPT 액션 “URL에서 가져오기”용, 모델 목록 자동 반영) | openApiSpec | ✅ |
| 12.3 | MCP 주소에 키 포함 `/mcp/<키>`: Claude.ai·ChatGPT 커넥터에 주소 하나로 추가 (헤더 방식 `/mcp` + Bearer도 유지) | handleMcp | ✅ |
| 12.4 | MCP 도구 7개: list_models · get_credits · estimate_cost · generate · get_job · list_jobs · upload_media, 읽기 전용 표시(readOnlyHint) | MCP_TOOLS | ✅ |
| 12.5 | generate가 결과를 최대 45초 기다려 주소를 바로 돌려줌 (REST는 `wait` 0~55초) | waitJob | ✅ |
| 12.6 | 오류에 해결 방법 문장 포함 (키 없음·크레딧 부족·동시 생성 초과 등) | API_ERRORS | ✅ |
| 12.7 | 서버 안내문: 비싼 작업은 비용 먼저 확인, 100크레딧 넘으면 사용자에게 묻기 | initialize instructions | ✅ |
| 12.8 | 외부 파일 올리기 `/uploads`, `upload_media`: 공개 https 또는 data: URL → 우리 Storage 주소 | uploadMedia | ✅ |
| 12.9 | 보안: IP·localhost·내부 도메인·비표준 포트·http 거부, 리다이렉트 최종 주소 재검사, 업로드 1분 10개, 50MB 제한, 앱이 다른 토큰을 보내도 주소 키만 인정 | publicHttps 외 | ✅ |
| 12.10 | 화면 “AI 연결 (API·MCP)”: 키 만들기 → Claude·ChatGPT·REST·기타 MCP 탭별 단계 안내, 만든 키가 채워진 복사용 주소·명령, 예시 문장 4개 (3개 언어) | `#/connect` | ✅ |
| 12.11 | 서버 테스트 (REST·OpenAPI·주소 키·업로드·차단 규칙) | `tests/studio-functions.test.cjs` 33개 | ✅ |
| 12.12 | 브라우저 테스트 (연결 화면, 11개 화면 모바일 넘침) | `tests/studio-e2e.cjs` 27개 | ✅ |
| 12.13 | 운영 서버 배포 (studio v7) 및 공개 경로 확인: openapi 7개 경로·22개 모델, MCP initialize, 키 없을 때 401 | 실서버 | ✅ |
| 12.14 | 실서버에서 키로 호출하는 확인 (가입자가 아직 0명이라 테스트 키를 만들 계정이 없음) | 첫 가입 후 | ⬜ |
| 12.15 | Claude.ai·ChatGPT 앱에 실제로 커넥터 추가해 보기 | 대표 확인 | 🔑 |

### 연결 방법 요약
| 앱 | 넣는 것 |
|---|---|
| Claude (웹·데스크톱·모바일) | 설정 → 커넥터 → 사용자 지정 커넥터 추가 → 연결 주소 `…/studio/mcp/<키>` |
| Claude Code | `claude mcp add --transport http vibe-studio …/studio/mcp --header "Authorization: Bearer <키>"` |
| ChatGPT 커넥터 | 설정 → 앱·커넥터 → 고급(개발자 모드) → 만들기 → 연결 주소, 인증 없음 |
| 내 GPT(GPTs) 액션 | 스키마 URL `…/studio/openapi.json` 가져오기 → 인증 API Key · Bearer → 키 |
| Cursor·VS Code 등 | mcp.json에 `…/studio/mcp` + Authorization 헤더 |
| 직접 호출 | `POST …/studio/api/v1/generate` + `Authorization: Bearer <키>` |

## 13. 다음 개선 후보 (우선순위 순)
| ID | 할 일 | 이유 |
|---|---|---|
| 13.1 | `FAL_KEY` 등록 후 실제 생성 스모크 테스트 (이미지 1장·영상 1편·도구 1개) | 지금까지는 가짜 서버로만 확인 |
| 13.2 | MCP OAuth 지원 (주소에 키를 넣지 않고 로그인으로 연결) | 키가 든 주소가 새는 위험 제거 |
| 13.3 | 결과 공유 페이지 (작업 하나를 링크로 보여 주기) | AI가 결과를 보여 줄 때 보기 좋은 주소 |
| 13.4 | 부분 수정 (마스크 그리기 인페인팅) | 지크 기능 중 남은 것 |
| 13.5 | API 사용량 화면 (키별 호출 수·사용 크레딧) | 키 관리 |
| 13.6 | 웹훅 알림 (`callback_url`: 끝나면 우리 쪽에서 호출) | 긴 영상 자동화 |
| 13.7 | Google 로그인 켜기 (Supabase에서 공급자 설정) | 가입 마찰 감소 |

## 14. 힉스필드 참고·UI/UX·결제 점검 (2026-12-02)
| ID | 작업 | 상태 |
|---|---|---|
| 14.1 | 힉스필드 조사: 프리셋(카메라 무브·스타일), 예시에서 바로 따라 만들기, 구독 중심 요금(크레딧·동시 생성 차등) | ✅ |
| 14.2 | 프리셋: 영상 8개·이미지 8개, 여러 개 골라 프롬프트에 영어 지시문으로 붙임 | ✅ |
| 14.3 | 예시 갤러리 ‘따라 만들기’: 영상 24편·이미지 8장 각각 장면 프롬프트를 채운 채로 스튜디오 열기 | ✅ |
| 14.4 | 구독 크레딧 상향(700·2,200) → 구독이 1회 충전보다 최대 15~20% 저렴, 카드에 절약률·혜택 표시 | ✅ |
| 14.5 | 결제 안심 문구(카드 결제 가능·즉시 지급·자동 환불) + 환불 정책 링크 | ✅ |
| 14.6 | 팩 선택 시 결제 버튼 위 상품 요약 + 그 위치로 스크롤 | ✅ |
| 14.7 | 요금제(로그인 전) 카드마다 ‘이걸로 시작’ → 로그인 후 그 팩이 선택된 채로 결제 | ✅ |
| 14.8 | 버그 수정: 충전 팩을 누르면 구독 카드 자리가 충전 팩으로 바뀌던 문제 | ✅ |
| 14.9 | 결제 서버 점검: 금액 재확인·중복 지급 방지·웹훅 재조회 이상 없음, studio-pay v4 배포 | ✅ |
| 14.10 | 연간 구독: 베이직 $120/년·프로 $336/년, 월/연 전환 스위치, 월 환산가·할인율 표시, PayPal YEAR 주기·Stripe year (studio-pay v5) | ✅ |
| 14.12 | 화려한 컬러 테마: 핑크·오렌지·바이올렛 그라데이션 (버튼·칩·인기 카드·크레딧 배지·로고·제목) | ✅ |
| 14.13 | 결제 유도: 헤더 업그레이드 버튼, 사이드바 PRO 카드(구독자 숨김), 크레딧 40 미만 충전 배너(하루 숨기기) | ✅ |
| 14.11 | 실제 PayPal 결제 1건 시험 (키 등록 후) | 🔑 |

## 15. 리노이즈(renoise.ai) 참고 (2026-12-02)
| ID | 작업 | 상태 |
|---|---|---|
| 15.1 | 예시 갤러리: 큰 라운드 카드(22px)·그림자·살짝 떠오르는 효과, 가운데 알약 버튼 ‘똑같이 만들기’(아이콘) | ✅ |
| 15.2 | 기간 한정 띠: 출시 기념 ‘첫 결제 크레딧 +20%’ + 실제 마감일(2026-12-31 23:59 KST)까지 카운트다운, 마감·구독자에게는 자동 숨김 | ✅ |
| 15.3 | 모바일 하단 떠 있는 독: 홈 · 만들기(+) · 내 작업 | ✅ |
| 15.4 | 큰 그라데이션 푸터: 제품·모델·영상 도구·이미지 도구 링크 (검색 노출·탐색) | ✅ |
| 15.5 | 소셜 로그인 확대: Google·Apple·카카오·Facebook(메타)·X·GitHub, Supabase에서 켠 것만 자동 표시 | ✅ (공급자 설정 🔑) |
| 15.6 | AI 에이전트 모드 (대화로 목표를 말하면 샷별 프롬프트·모델·비용 제안 → 승인 후 생성) | ⬜ 다음 (FAL_KEY 후, fal LLM 사용) |
| 15.7 | 신규 저가 영상 모델 프로모션 카드 (예: “1080p 초당 ₩44”식 가격 파괴 카드) | ⬜ 검토 |
| 15.8 | 소개·미션 페이지 `studio/about.html` (한·영·일): “AI에게 질문 말고, 일을 시키세요” 미션, 만든 사람(JANDA), 원칙 6개, 문의 | ✅ |
| 15.9 | 자주 묻는 질문 11개 (한·영·일): 요금 화면(로그인 전·후) 아래 아코디언 + 소개 페이지 + FAQPage 구조화 데이터. 실제 정책(자동 환불·1년 유효·7일 환불·동시 2/4개·권리)과 일치 | ✅ |
| 15.10 | Claude Code 플러그인 마켓플레이스 (`.claude-plugin/marketplace.json`, `plugins/vibe-studio`): MCP 서버 + 연출 스킬(비용 먼저 확인, 100크레딧 넘으면 묻기), 설치 때 키를 민감 설정으로 받음. `claude plugin validate` 통과 | ✅ |
| 15.11 | AI 연결 화면 Claude 탭 맨 위에 플러그인 두 줄 설치, 큰 푸터·sitemap에 소개 페이지 | ✅ |

## 16. 출시 전 보안·운영 점검 (2026-12-03)
| ID | 점검 항목 | 결과 |
|---|---|---|
| 16.1 | DB 행 단위 보안(RLS): 공개 키로 크레딧·결제·키·관리자 표 읽기/쓰기 | ✅ 모두 거부 (42501) |
| 16.2 | 크레딧 변경 함수(지급·차감·조정·결제 완료·회수) 외부 호출 | ✅ 서버 전용, 공개 키 호출 불가 |
| 16.3 | 결제 위변조: 금액·통화를 PayPal·토스·Stripe에 서버가 재확인, 결제 1건당 1회 지급 | ✅ |
| 16.4 | 환불·지불 거절(차지백) 시 크레딧 회수 (PayPal 1회·구독, Stripe 환불·분쟁) + 회수된 결제 재지급 차단 + 환불 후 첫 결제 보너스 재수령 차단 | ✅ 신규 |
| 16.5 | 웹훅: fal(비밀 토큰), Stripe(서명), PayPal(본문 불신·재조회) | ✅ 잘못된 요청 403/400 |
| 16.6 | 출처 제한(CORS): 우리 사이트 외 요청 403 | ✅ |
| 16.7 | 내부 주소 접근(SSRF) 차단: 영상 길이 확인·업로드 URL은 공개 https만, 리다이렉트도 검사 | ✅ |
| 16.8 | 화면 XSS: 사용자 입력은 모두 이스케이프 / CSP·리퍼러 정책·다른 사이트 안에 넣기(클릭재킹) 차단 추가 | ✅ 신규 (E2E가 CSP 위반 시 실패) |
| 16.9 | 결과물 저장소: 공개 키 업로드 거부, 이미지·영상·오디오 형식만 허용 (HTML 업로드 415) | ✅ 신규 |
| 16.10 | 남용 방지: 분당 60회, 동시 생성 2/4개, 무료 사용자 월 원가 한도 $20, 업로드 분당 10개, API 키 10개 | ✅ |
| 16.11 | 금지 프롬프트(성적·아동·딥페이크) 서버 1차 차단 | ✅ |
| 16.12 | 가입 CAPTCHA(Cloudflare Turnstile): 로그인 창에 보이지 않는 위젯, 코드 요청마다 새 토큰. 사이트 키는 함수 비밀 `TURNSTILE_SITE_KEY`로 받아 키가 없으면 꺼진 상태 | ✅ (키 등록은 운영자) |

### 출시 전 대표님이 꼭 해야 할 일 (🔑)
1. **이메일 발송(SMTP) 연결 — 가장 급함.** Supabase 기본 메일은 팀원 주소로만, 시간당 몇 통만 보냅니다. 일반 고객은 로그인 코드를 못 받습니다. Supabase → Authentication → Emails → SMTP Settings 에 Resend·SendGrid 등 연결.
2. **통신판매업 신고번호** 기재 (`studio/legal.html` OPERATOR.mailOrderNo). 유료 판매 전 법적 필수.
3. `FAL_KEY` (생성), PayPal 키 3개 (결제) — Supabase → Edge Functions → Secrets.
4. Authentication → URL Configuration: Site URL과 Redirect URL에 `https://aiaijungle.github.io/vibe-ebook/studio/` 추가.
5. Supabase 요금제 확인: 무료 요금제는 1주일 쓰지 않으면 프로젝트가 멈추고 자동 백업이 없습니다. 유료 판매 시작 전 Pro 권장.
6. 가입 남용 방지(CAPTCHA) 순서: ① Cloudflare → Turnstile 에서 위젯 추가(호스트 aiaijungle.github.io, Managed) → ② Supabase Edge Functions → Secrets 에 `TURNSTILE_SITE_KEY`=사이트 키 → ③ 로그인 창에서 코드 메일이 오는지 확인 → ④ 마지막에 Authentication → Bot and Abuse Protection 에서 CAPTCHA 켜고 Turnstile 비밀 키 입력. ②보다 ④를 먼저 하면 이메일 로그인이 막힌다.

## 7. 품질·운영
| ID | 작업 | 상태 |
|---|---|---|
| 7.1 | 브라우저 E2E 30개 + 서버 함수 테스트 34개 | ✅ `tests/studio-e2e.cjs`, `tests/studio-functions.test.cjs` |
| 7.2 | 실제 fal 호출 스모크 테스트 | 🔑 키 등록 후 |
| 7.3 | 관리자 화면: 현황·모델별 사용량·실패 목록·사용자 검색·크레딧 조정 | ✅ |
| 7.4 | 이용약관·개인정보처리방침·환불 정책 (`studio/legal.html`) | ✅ (사업자 정보 🔑) |
| 7.5 | MCP 서버 + REST API + API 키 관리 화면 (자세한 내용은 12장) | ✅ |

## 운영자 체크리스트 (🔑) — 배포는 끝났고, 아래는 키·계정이 필요한 일

1. **AI 생성 켜기**: Supabase → Edge Functions → Secrets 에 `FAL_KEY` 등록. 등록 즉시 생성이 동작한다.
2. **로그인 돌아올 주소**: Authentication → URL Configuration → Redirect URLs 에 `https://aiaijungle.github.io/vibe-ebook/studio/**` 추가.
3. **구글 로그인** (화면 코드는 완료: Supabase에서 켜지는 순간 버튼이 자동으로 보인다)
   1. Google Cloud 콘솔 https://console.cloud.google.com/apis/credentials → 프로젝트 만들기(또는 선택)
   2. OAuth 동의 화면 → 외부(External) → 앱 이름 "Vibe Studio", 지원 이메일 입력 → 범위는 기본(email·profile·openid)만 → 게시(프로덕션)
   3. 사용자 인증 정보 → OAuth 클라이언트 ID 만들기 → 웹 애플리케이션
      - 승인된 자바스크립트 원본: `https://aiaijungle.github.io`
      - 승인된 리디렉션 URI: `https://hzobwciaqtbfaxxvcots.supabase.co/auth/v1/callback`
   4. 나온 클라이언트 ID·보안 비밀을 Supabase → Authentication → Sign In / Providers → Google 에 붙여 넣고 켜기
      https://supabase.com/dashboard/project/hzobwciaqtbfaxxvcots/auth/providers
   5. Authentication → URL Configuration: Site URL `https://aiaijungle.github.io/vibe-ebook/studio/`, Redirect URLs에 `https://aiaijungle.github.io/vibe-ebook/studio/**`
      https://supabase.com/dashboard/project/hzobwciaqtbfaxxvcots/auth/url-configuration
   **다른 로그인** (모두 화면 준비 완료, Supabase → Sign In / Providers 에서 켜면 버튼이 자동으로 보인다. 콜백 주소는 모두 `https://hzobwciaqtbfaxxvcots.supabase.co/auth/v1/callback`)
   - 카카오: https://developers.kakao.com → 내 애플리케이션 → 카카오 로그인 켜기·Redirect URI 등록 → REST API 키·Client Secret
   - Facebook(메타): https://developers.facebook.com/apps → 앱 만들기(소비자) → Facebook 로그인 → 유효한 OAuth 리디렉션 URI → 앱 ID·시크릿
   - Apple: https://developer.apple.com/account/resources/identifiers → Services ID·Sign in with Apple 키(유료 개발자 계정 필요)
   - X(Twitter): https://developer.x.com/en/portal/dashboard → User authentication → Callback URI → API Key·Secret
   - GitHub: https://github.com/settings/developers → New OAuth App → Authorization callback URL → Client ID·Secret
4. **로그인 메일 3개 언어 + 6자리 코드**: Authentication → Email Templates → Magic Link 에 `supabase/templates/magic_link.html` 내용 붙여넣기. 붙여 넣어야 메일에 코드가 나와 화면을 떠나지 않고 로그인할 수 있다.
5. **결제** (필요한 것만):
   - 토스: `TOSS_CLIENT_KEY`, `TOSS_SECRET_KEY`
   - Stripe: `STRIPE_SECRET_KEY`, 그리고 Stripe 대시보드 → Webhooks 에 `https://hzobwciaqtbfaxxvcots.supabase.co/functions/v1/studio-pay?webhook=stripe` 추가 (이벤트: checkout.session.completed, invoice.paid, customer.subscription.updated, customer.subscription.deleted) 후 `STRIPE_WEBHOOK_SECRET`
   - PayPal: `PAYPAL_CLIENT_ID`, `PAYPAL_SECRET`, `PAYPAL_ENV=live`
6. **사업자 정보**: `studio/legal.html` 맨 위 `OPERATOR` 에 상호·대표자·사업자등록번호·통신판매업 신고번호·주소·이메일·전화 입력. 유료 판매 전에 필수.
7. **모델 ID 확인**: `supabase/functions/studio/index.ts` CATALOG 의 fal 엔드포인트를 https://fal.ai/models 에서 확인 (최신 Seedance 2.x·Veo 3.1 등으로 교체 가능).

## 17. 솔루션 메이커 (2026-12-03)

주제 한 줄로 완성품까지 만드는 고객 서비스. 메뉴 '솔루션'(`#/make`), 홈 화면에도 바로가기.

| 번호 | 항목 | 상태 |
|---|---|---|
| 17.1 | 솔루션 4종: AI 드라마 · 만화/웹툰 · 쇼츠/릴스 · 강의 영상 | ✅ |
| 17.2 | AI 기획: 주제 → 장면·대사·슬라이드 글 (fal OpenRouter, gemini-2.5-flash). 성공했을 때만 1크레딧 | ✅ |
| 17.3 | 장면별 생성·다시 만들기·순서 바꾸기, 동시 실행 한도에 걸리면 자동으로 이어서 제출 | ✅ |
| 17.4 | 같은 캐릭터 유지: 사진 있는 캐릭터 → 만화는 이미지 편집, 드라마는 Seedance 레퍼런스 | ✅ |
| 17.5 | 만화 완성: 4컷 격자 · 세로 웹툰 · 인스타 캐러셀, 말풍선은 브라우저에서 얹음(한글 깨짐 없음, 무료) | ✅ |
| 17.6 | 영상 완성: FFmpeg compose로 장면+나레이션+음악을 MP4 한 편으로 (2크레딧). 우리 저장소·fal 주소만 허용 | ✅ |
| 17.7 | 강의: 디자인 배경 슬라이드(무료) 또는 AI 배경, 나레이션 한 번에 생성해 글 길이 비율로 슬라이드 시간 배분 | ✅ |
| 17.8 | 바로 따라 만들기 레시피 8개(장면까지 준비된 4개 + AI 기획용 4개), 3개 언어 | ✅ |
| 17.9 | 내 프로젝트 저장(브라우저, 최근 30개) | ✅ |
| 17.10 | 다음: 오리지널 샘플 결과물 제작(FAL_KEY 필요), 자막 입힌 영상, 프로젝트 서버 저장, 동화책·썸네일 메이커 | ⏳ |

## 18. 바이브 오리지널 (#/originals)

| # | 항목 | 상태 |
|---|---|---|
| 18.1 | 오리지널 애니 「새벽 2:30」 18초 (Higgsfield 장면 4컷 합본, 자막은 화면 언어로 얹음) | 완료 |
| 18.2 | 화풍 팩: 같은 장면 4가지 화풍 → 그 화풍으로 4컷 만화 시작 (만화 메이커에 시네마틱 만화·극장판 애니 화풍 추가) | 완료 |
| 18.3 | 일러스트·표지·마스코트 5장 → '따라 만들기'로 이미지 스튜디오에 프롬프트 채움 | 완료 |
| 18.4 | 무료 B롤 영상 팩 10개 (건축·도시 / 테크·업무 / 자연·제품), 회원만 다운로드, 라이선스 문구 | 완료 |
| 18.5 | 솔루션 허브 배너 + 「새벽 2:30」 만화 레시피 | 완료 |
| 18.6 | 다음: B롤 추가(주 단위), 오리지널 시리즈 2화, 유료 프리미엄 팩(4K·원본) | 예정 |

## 19. 시니어 · 과학 템플릿 + 만화 연재

| # | 항목 | 상태 |
|---|---|---|
| 19.1 | 대상·톤 선택(일반/시니어/어린이/과학 설명) → AI 기획에 대상 안내를 덧붙임. 시니어는 느린 목소리·큰 글씨 자동 | 완료 |
| 19.2 | 말 빠르기(천천히/보통/빠르게), 큰 글씨 슬라이드, 화풍 '따뜻한 감성'·'과학 3D' | 완료 |
| 19.3 | 시니어 레시피 4 (건강 상식, 추억 영상, 손주 생일 축하, 오늘의 좋은 글) · 과학 레시피 4 (하늘은 왜 파랄까, 화산, 어린이 4컷 달, 잠과 뇌) | 완료 |
| 19.4 | 솔루션 허브 테마 필터 (시니어·과학·교육·비즈니스·일상·오리지널) | 완료 |
| 19.5 | 만화 연재: 주인공 외모 고정, '다음 화 만들기'(화풍·형식·외모 유지, 지난 화 줄거리를 AI 기획에 전달), 내 프로젝트에 회차 표시 | 완료 |
| 19.6 | 다음: 자동 연재(예약 생성 + 알림), 유튜브 업로드 연동(구글 앱 심사) | 예정 |

## 20. 솔루션 플랜

- 20.1 요금 화면(로그인 전·후)에 "솔루션 플랜" 2종: 시니어 채널, 만화 연재. 크레딧 대신 "매달 약 N편/화"로 보여 준다
- 20.2 편수는 화면을 열 때 서버 단가표로 계산(레시피 비용 + 영상 합치기). 단가가 바뀌면 숫자도 따라 바뀐다. 현재: 큰 글씨 강의 약 21편, 4컷 만화 약 43화 (베이직 700 크레딧)
- 20.3 결제는 기존 베이직 월 구독을 그대로 사용(새 상품 없음). 로그인 후 "이 플랜으로 시작"을 누르면 해당 구독 결제가 열리고, 로그인 전에는 로그인 뒤 그 구독 카드로 안내
- 20.4 "예시 만들어 보기"는 시니어 톤·AI 배경 강의, 월요병 4컷 레시피로 바로 연결
- 20.5 남은 일: 실제 생성 키(FAL_KEY)와 결제 수단(Stripe/PayPal/Toss) 키 설정 후 실측 비용으로 편수 재확인

## 21. 수익 · 재미 · MCP 워크플로

- 21.1 펀 테마: 4컷 레시피 4종(오늘의 운세, 공룡의 첫 출근, 한밤중 냉장고 회의, 엄마 잔소리 번역기). 모두 가입 무료 크레딧으로 완성 가능
- 21.2 레시피 카드에 "무료 크레딧으로 가능" 표시(실제 단가로 계산, 20크레딧 이하)
- 21.3 "🎲 아무거나 뽑기": 이야기형(만화·쇼츠·드라마) 8개, 강의형 6개 주제, 3개 언어
- 21.4 MCP 도구 `plan_story`(1크레딧), `make_comic`(기획 + 칸 전부, 같은 화풍·주인공, 동시 실행 한도 안에서 차례로 제출)
- 21.5 Claude 플러그인 1.1.0: 스킬에 만화·스토리보드 흐름 추가
- 21.6 결정 근거와 오픈소스 점검은 BUSINESS.md 6장
