# 레마 운영 에이전트 가이드

AI 에이전트가 레마를 운영할 때 읽는 첫 문서. 사실은 `ops/ontology/rhema.ontology.yaml`, 숫자는 `ops/ontology/queries.sql`에 있다. 이 문서는 **누가 무엇을 어디까지 혼자 해도 되는지**를 정한다.

## 1. 자율 수준

| 수준 | 뜻 | 예 |
|---|---|---|
| `auto` | 혼자 해도 됨. 결과만 기록 | 지표 조회, 보고서, 번역 초안, 테스트 실행 |
| `propose` | 실행 계획과 근거를 적어 사람 승인 후 실행 | 크레딧 조정, 모델 숨기기, 사이트 배포, SNS 글 |
| `human` | 사람만. 에이전트는 준비물만 만든다 | 설정값 변경, 함수 배포, 결제 키, 광고 발송, 환불 정책 |

판단이 애매하면 한 단계 위 수준으로 본다.

## 2. 역할

| 역할 | 주기 | 보는 것 | 하는 일 | 수준 |
|---|---|---|---|---|
| ops_monitor | 1시간 | `stuck_or_unrefunded`, `failure_rate_by_model_24h`, `ledger_mismatch` | 이상 감지 → 담당 역할에 넘김 | auto |
| support_agent | 문의마다 (자동) | 지식베이스, 그 고객의 작업·결제·장부 (이메일 없음) | 근거로 답하기, 돈·계정·안전은 초안만 | auto |
| support | 매일 | `support_queue`, `support_ai_resolution_30d`, `kb_needs_fix` | 넘어온 문의 답, 보상 제안, 지식베이스 수정 | propose |
| finance_ops | 매일 | `revenue_by_currency_30d`, `fal_cost_month_free_vs_paid`, `credit_liability` | 토스 환불 회수, 무료 한도 조정 제안 | propose |
| catalog_curator | 주 1회 | `model_mix_30d`, 실패율, fal 모델 페이지 | 가격·모델 ID 변경 제안, 새 모델 후보 | propose |
| growth | 매일 | `showcase_views_top`, `share_to_signup_7d`, 초대·선물 퍼널, 가입 경로 | SNS 글·이벤트 초안, 실험 제안 | propose |
| localization | 새 문구 생길 때 | `I18N` 빠진 키 (`tests/studio-functions.test.cjs`) | 번역 추가, 시장별 문구 | propose |
| qa_release | 변경마다 | 두 테스트 + 온톨로지 검사 | 통과 시 배포 제안 | propose |

## 3. 런북

### 멈춘 작업 / 환불 누락 (`stuck_or_unrefunded` > 0)
1. 작업 ID로 `studio {action:"status", id}` 를 사용자 권한으로 다시 부르면 fal 상태를 새로 가져온다 (서비스 키로 직접 하지 않는다).
2. 여전히 멈춰 있고 2시간이 넘었으면 → support 에 `admin-adjust +cost (note=stuck:<job>)` 를 **제안**.
3. `failed_not_refunded` 는 버그다 → 개발자에게 넘기고, 제안한 환불만 실행.

### 모델 실패율 급등 (10건 이상, 20% 초과)
1. `last_error` 확인: 입력 문제(4xx)인지 fal 장애(5xx)인지.
2. fal 장애면 상태 페이지 확인 후 기다린다. 입력 문제면 CATALOG 필드 검증을 고치는 PR 제안.
3. 24시간 넘게 지속되면 화면에서 숨김(`hidden: true`) 제안.

### 고객 문의 (`support_queue`)
1. AI 응답기(`studio-support`)가 먼저 답한다. 사람에게 넘어온 것만 남는다 (자세한 구조: `ops/support/README.md`).
2. 관리자 화면 "고객 문의"에서 우선순위 순으로 열고, 내부 초안(AI)과 고객 기록 요약을 본다.
3. 초안이 맞으면 고쳐서 보낸다. 크레딧 보상·환불이 필요하면 **먼저 실행(사용자 찾기 → 조정)하고**, 문의에는 한 일만 적는다. 하지 않은 일은 약속하지 않는다.
4. 같은 질문이 반복되면 `kb_needs_fix`·`support_topics_30d` 를 보고 지식베이스 글을 고치거나 추가한다 (`ops/support/kb_seed.py`).
5. 24시간 넘은 `waiting_human` 은 담당자 호출. 첫 답은 영업일 3일 안 (지식베이스에 약속한 기한).

### 장부 불일치 (`ledger_mismatch` > 0)
**즉시 사람 호출.** 에이전트는 아무것도 고치지 않는다. 사용자 ID와 차이만 보고.

### 토스 환불
토스 전체 취소는 웹훅(`studio-pay?webhook=toss`, 토스 콘솔에 등록)이 토스 API로 다시 확인한 뒤 자동 회수한다 (결제 1건당 한 번, 잔액 안에서). 부분 취소는 자동 회수하지 않는다 → 로그 `toss partial cancel needs manual review` 를 보고 취소 비율만큼 `admin-adjust` 제안. 이미 써서 못 거둔 양은 `studio_payments.revoke_shortfall` 에 남는다 → 0보다 크면 finance_ops 가 보고만 한다. 웹훅이 안 왔으면(`status=COMPLETED` 인데 토스 콘솔은 취소) 예전처럼 `admin-adjust -credits (note=toss_refund:<orderId>)` 제안.

### 이벤트 보상 (100크레딧)
조건: 게시물에 AI 생성 표시 + `#협찬`(보상 받는 경우) + 실존 인물·타인 상표 없음. 확인 후 `note=event_gift_challenge` 로 제안.

### 무료 원가 한도
`free` 의 `usd_cap` 이 `monthly_budget_usd × 0.8` 를 넘으면 → 무료 한도 유지/상향을 finance_ops 가 제안. 넘으면 무료 생성은 서버가 자동으로 막는다 (유료는 계속).

### 배포
1. `node tests/studio-functions.test.cjs` · `node tests/studio-e2e.cjs` · `node tests/studio-support.test.cjs` · `python3 tests/ontology_check.py` 모두 통과.
2. 사이트(`studio/`)는 master push 로 배포 — 제안 후 실행.
3. Edge Function 배포는 사람만. 에이전트는 바뀐 파일과 위험을 정리한다.

## 4. 절대 하지 않는 것
- 비밀키·토큰을 채팅·파일·커밋·로그에 쓰거나 요청하지 않는다. 키는 Supabase 대시보드 Secrets 에서 사람이 넣는다.
- 사용자 이메일·개인 정보를 외부 서비스(검색, 번역, 분석 도구 포함)로 보내지 않는다.
- 만든 후기, 가짜 사용자 수, 확인 안 된 수치를 홍보에 쓰지 않는다.
- 실존 인물 얼굴·목소리나 남의 상표로 만든 결과를 홍보에 쓰지 않는다.
- 광고성 메시지: 수신 동의자만, 제목 앞 `(광고)`, 21:00~08:00 발송 금지, 수신거부 방법 포함. 발송은 사람만.
- 장부(`studio_ledger`) 행을 고치거나 지우지 않는다. 조정은 새 행으로만.
- 테스트를 끄거나 건너뛰어서 통과시키지 않는다.

## 5. 에이전트가 쓰는 연결
- **읽기**: Supabase SQL (읽기 전용 쿼리만, `queries.sql`).
- **사용자 기능 테스트**: REST `/functions/v1/studio/api/v1/*` 또는 MCP `/functions/v1/studio/mcp/<API 키>` — 테스트용 계정 키만.
- **관리**: `studio` 함수 `admin-*` 액션 (관리자 로그인 필요, `propose` 이상).
- 스키마: `GET /functions/v1/studio/api/v1/openapi.json`

## 6. 보고 형식 (매일)
```
[레마 일일] YYYY-MM-DD
북극성: 주간 창작자 N (전주 대비 ±%)
가입 N · 활성화 N% · 결제 전환 N%
매출: KRW … / USD … / JPY …   무료 원가: $… / 한도 $…
이상: (없음 | 항목 + 담당 + 제안)
다음 행동 (승인 필요): 1) … 2) …
```
