# 레마

`studio/index.html`: 이미지·영상·오디오·도구·캐릭터·캔버스·크레딧을 갖춘 AI 콘텐츠 스튜디오. 전체 범위와 진행 상태는 비공개 운영 문서에 있다.
`supabase/functions/studio`(생성), `supabase/functions/studio-pay`(PayPal 충전), `supabase/migrations/20261201000000_studio.sql`(DB).

## 1. 조사: 지크(ZCRE, zcre.co.kr) 비디오 스튜디오

2026-12-01 기준. 이 작업 환경에서는 zcre.co.kr에 직접 접속할 수 없었다. 아래 내용은 검색 결과에 노출된 공식 페이지 요약을 바탕으로 정리했다.

- **정체**: 마케터를 위한 AI 이미지·영상 제작 플랫폼.
- **메뉴**: 간편 생성, 이미지 스튜디오, 비디오 스튜디오, 캔버스, 오디오 스튜디오. 빠른 도구로 배경 제거, 고화질 변환, 프레임 보간이 있다.
- **모델**: 한국어 페이지는 이미지 4개 + 영상 12개(16개), 영문 zcre.ai는 이미지 13개 + 영상 16개(29개)로 집계가 다르다. Seedance 2.5 / 2.0, MiniMax, Google Veo 3.1, xAI Grok, Seedream, GPT Image 2 계열이 언급된다.
- **업데이트(2026년 9월)**
  - 9/9: 이미지·영상 개선, GPT Image 2.5 계열 추가
  - 9/15: 프롬프트·워크플로 개선. Seedance 2.5 프롬프트 최대 20,000자
  - 9/18: 작업 탭, 캐릭터 시트
  - 9/30: 생성한 영상 삭제 + 실행 취소
- **그 밖에**: 크레딧 기반 과금(/credits), MCP 연동 페이지(/mcp), 스레드(Threads) 중심 마케팅(link_in_bio 유입).
- **확인하지 못한 것**: 정확한 요금표, 모델별 크레딧 단가, 화면 구성 세부.

출처: zcre.co.kr/ai-models · /credits · /help · /mcp · /announcements/2026-09-{09,15,18,30} (검색 요약), brunch.co.kr/@yo100/95

## 2. 구성

작업 범위, 가격 원칙, 파트너 관련 내용은 비공개 운영 문서에 있다 (공개 저장소에는 두지 않는다).

| 경로 | 역할 |
|---|---|
| `studio/index.html` | 스튜디오 앱. 간편 생성 · 이미지 · 비디오 · 오디오 · 빠른 도구 · 캐릭터 · 캔버스 · 작업 · 크레딧 |
| `studio/video.html` | 예전 주소. `#/video`로 이동한다 |
| `en/studio/`, `ja/studio/` | 영어·일본어 단축 주소 (`?lang=`로 이동) |
| `supabase/migrations/20261201000000_studio.sql` | 테이블, RLS, 크레딧 차감·환불·지급 함수, 가입 보너스 |
| `supabase/functions/studio` | 모델 카탈로그, 생성 요청, 상태 조회, 삭제·복원 (fal.ai) |
| `supabase/functions/studio-pay` | PayPal 크레딧 충전 |
| `studio/legal.html` | 이용약관·개인정보처리방침·환불 정책 (3개 언어) |
| `supabase/migrations/20261201010000_studio_v2.sql` | 결과물 버킷, 캔버스 동기화, API 키, 구독, 관리자 |
| `supabase/migrations/20261201020000_studio_v3.sql` | 결제 설정 저장소 (PayPal 플랜·웹훅 ID) |
| `supabase/templates/magic_link.html` | 로그인 메일 3개 언어 |
| `tests/studio-functions.test.cjs` | 서버 함수 테스트 (가짜 Supabase·fal·PayPal) |
| `tests/studio-e2e.cjs` | 브라우저 E2E (Playwright, 응답 모킹) |
| `tests/studio-mock.cjs` | E2E·화면 검수가 함께 쓰는 가짜 Supabase·함수 응답 |
| `tests/studio-gui-sweep.cjs` | 모바일 화면 일괄 검수 (폭 5 × 언어 5 × 화면 9, 캔버스 무과금 조작) · 기준선 `tests/gui-baseline.json` |

## 3. 켜는 방법

배포(DB·함수·사이트)는 끝났다. 남은 키·계정 설정은 비공개 운영자 체크리스트를 따른다.

<details><summary>처음부터 다시 배포할 때</summary>


1. `supabase db push` 로 마이그레이션을 적용한다.
2. Supabase 대시보드 → Authentication → URL Configuration 의 Redirect URLs 에 `https://aiaijungle.github.io/vibe-ebook/studio/` 를 추가한다.
3. 시크릿을 등록한다.
   ```bash
   supabase secrets set FAL_KEY=… PAYPAL_CLIENT_ID=… PAYPAL_SECRET=… PAYPAL_ENV=live
   ```
4. `supabase functions deploy studio --no-verify-jwt && supabase functions deploy studio-pay --no-verify-jwt` 로 배포한다 (인증은 함수 안에서 한다).
5. `supabase/functions/studio/index.ts`의 CATALOG `endpoint`를 https://fal.ai/models 에서 하나씩 확인한다. 최신 모델로 바꿔도 된다. 화면은 서버 카탈로그를 그대로 따른다.

</details>

## 4. 테스트

```bash
node tests/studio-functions.test.cjs   # 서버 34개
node tests/studio-e2e.cjs              # 브라우저 173개
node tests/studio-gui-sweep.cjs out/   # 화면 225개: 가로 넘침·글자 세로 쌓임·깨진 이미지·스크립트 오류·캔버스 과금 요청은 실패,
                                       # 44px 미만 터치 영역은 기준선보다 늘면 실패. out/report.json + 문제 화면 스크린샷
```

두 테스트 모두 8000번 포트를 쓰므로 하나씩 돌린다.

## 4-1. API·MCP (Claude·ChatGPT 연결)

스튜디오 화면 **AI 연결 (API·MCP)** 에서 키를 만들고, 키는 인증 헤더로만 보낸다. 키를 주소에 넣는 연결(`/mcp/<키>`)은 쓰지 않는다(주소는 기록·공유 과정에서 새기 쉽다).
고객용 유료 API·MCP는 아직 열지 않는다. 표준 OAuth·기능별 권한, 서버의 최대 크레딧 강제와 같은 요청 1회 차감, 권한 있는 사용자만 결과 파일 받기를 검증한 뒤 제한 베타로 연다. Claude·ChatGPT 커넥터는 OAuth 준비 전까지 '준비 중'.

| 용도 | 주소 |
|---|---|
| MCP (헤더 인증, 내부 시험용) | `https://hzobwciaqtbfaxxvcots.supabase.co/functions/v1/studio/mcp` + `Authorization: Bearer <API키>` |
| REST API | `…/functions/v1/studio/api/v1` (`/models` `/credits` `/estimate` `/generate` `/jobs` `/jobs/{id}` `/uploads`) |
| OpenAPI (GPT 액션) | `…/functions/v1/studio/openapi.json` |

```bash
curl -X POST https://hzobwciaqtbfaxxvcots.supabase.co/functions/v1/studio/api/v1/generate \
  -H "Authorization: Bearer vs_..." -H "Content-Type: application/json" \
  -d '{"model":"flux-schnell","params":{"prompt":"a cat in Seoul at night","aspect":"9:16"},"wait":30}'
```

## 5. 다국어

- 지원: 한국어(ko), English(en), 日本語(ja). 번역은 `studio/index.html`의 `I18N`, `MODEL_T`, `FIELD_T`에 있다.
- 언어 결정 순서: `?lang=` → 저장된 선택 → 브라우저 언어 → English.
- 새 언어 추가: `LANGS`에 코드를 넣고 세 테이블에 같은 키로 번역을 넣는다. 빠진 키는 English로 표시된다.

## 6. 주의

- fal 결과 URL은 일정 기간 뒤 만료될 수 있다. 오래 보관하려면 Storage로 복사해야 한다 (WBS 2.6).
- 지크의 이름·로고·문구는 쓰지 않았다. 기능 범위만 참고했다.
