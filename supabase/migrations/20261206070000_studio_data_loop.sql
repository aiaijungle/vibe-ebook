-- 데이터·통계 ↔ AI 연결용 기록 칸 (2026-12-05, JANDA-20261205-RHEMA-022, 미적용 · 대표 승인 후 적용)
-- 목적: 주문 1건의 "입금 − 수수료 − 환불 − 제작비"와 광고 1편의 "검수 결과"를 같은 DB에서 잇는다.
-- 모두 서버(service role)만 쓴다. 고객 화면에서는 보이지 않는다.

-- 1) 결제: 결제사 수수료·실제 입금액 (Stripe·PayPal 응답, 토스는 정산 내역으로 채움)
alter table public.studio_payments add column if not exists fee numeric(12,2);
alter table public.studio_payments add column if not exists net numeric(12,2);

-- 2) 작업: 모델 공급사에 실제로 낸 비용(USD). cost(크레딧)와 따로 둔다.
alter table public.studio_jobs add column if not exists provider_cost_usd numeric(10,4);

-- 3) 검수 기록: QA·GPT 사업 QA·고객 판정을 광고(작업) 단위로 남긴다 → AI 평가 세트의 원천
create table if not exists public.studio_reviews (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.studio_jobs(id) on delete cascade,
  stage text not null check (stage in ('qa', 'biz_qa', 'customer')),
  verdict text not null check (verdict in ('pass', 'revise', 'reject')),
  reasons text[] not null default '{}',          -- 예: {'claim','caption_typo','brand_color','pacing'}
  reviewer text not null check (char_length(reviewer) <= 60),  -- 자리 ID(QA-1-01 등) 또는 'customer'
  created_at timestamptz not null default now()
);
create index if not exists studio_reviews_job_idx on public.studio_reviews(job_id);
alter table public.studio_reviews enable row level security;   -- 정책 없음 = 클라이언트 접근 불가
revoke all on table public.studio_reviews from anon, authenticated;
