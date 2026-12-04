-- 레마 운영 지표 쿼리 (읽기 전용). 이름 = rhema.ontology.yaml metrics 와 같다.
-- 에이전트 규칙: 이 파일의 쿼리만 그대로 실행한다. 결과에 이메일이 나오면 외부로 보내지 않는다.
-- 시간 기준: 한국 시간(Asia/Seoul) 하루·월.

-- name: weekly_creators
-- 이번 주(최근 7일) 1개 이상 완성한 사람 수 — 북극성 지표
select count(distinct user_id) as weekly_creators
from studio_jobs where status = 'COMPLETED' and created_at > now() - interval '7 days';

-- name: signups_today
select count(*) as signups_today from studio_profiles
where created_at >= (date_trunc('day', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul');

-- name: activation_rate_7d
-- 최근 30일 가입자 중 가입 7일 안에 첫 완성한 비율
with c as (
  select p.user_id, p.created_at,
    exists (select 1 from studio_jobs j where j.user_id = p.user_id and j.status = 'COMPLETED'
            and j.created_at < p.created_at + interval '7 days') as activated
  from studio_profiles p where p.created_at > now() - interval '30 days'
)
select count(*) as cohort, count(*) filter (where activated) as activated,
  round(100.0 * count(*) filter (where activated) / nullif(count(*), 0), 1) as pct from c;

-- name: jobs_by_status_24h
select kind, status, count(*) as jobs, sum(cost) as credits
from studio_jobs where created_at > now() - interval '24 hours'
group by 1, 2 order by 1, 2;

-- name: failure_rate_by_model_24h
-- 알림: 작업 10개 이상이고 실패율 20% 넘으면 catalog_curator
select model, count(*) as jobs, count(*) filter (where status = 'FAILED') as failed,
  round(100.0 * count(*) filter (where status = 'FAILED') / count(*), 1) as fail_pct,
  (array_agg(error order by created_at desc) filter (where error is not null))[1] as last_error
from studio_jobs where created_at > now() - interval '24 hours'
group by model order by fail_pct desc, jobs desc;

-- name: stuck_or_unrefunded
-- 1시간 넘게 안 끝난 작업 + 실패했는데 환불 안 된 작업. 0 이어야 한다
select 'stuck' as problem, id, model, status, cost, created_at from studio_jobs
where status in ('IN_QUEUE', 'IN_PROGRESS') and created_at < now() - interval '1 hour' and deleted_at is null
union all
select 'failed_not_refunded', id, model, status, cost, created_at from studio_jobs
where status = 'FAILED' and refunded = false and cost > 0
order by created_at;

-- name: ledger_mismatch
-- 잔액과 마지막 장부 잔액이 다른 사용자. 0 이어야 한다 (아니면 사람 호출)
select p.user_id, p.credits, l.balance as ledger_balance
from studio_profiles p
left join lateral (select balance from studio_ledger where user_id = p.user_id order by id desc limit 1) l on true
where p.credits <> coalesce(l.balance, 0);

-- name: fal_cost_month_free_vs_paid
-- 이번 달 크레딧 사용 (실패·환불 제외). usd = 크레딧 × 0.0075 (원가 상한 추정)
with m as (select (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul') as start)
select
  case when exists (select 1 from studio_payments p where p.user_id = j.user_id and p.status = 'COMPLETED') then 'paid' else 'free' end as segment,
  sum(j.cost) as credits, round(sum(j.cost) * 0.0075, 2) as usd_cap,
  (select value from studio_settings where key = 'monthly_budget_usd') as free_budget_usd
from studio_jobs j, m
where j.created_at >= m.start and j.refunded = false and j.status <> 'FAILED'
group by 1;

-- name: revenue_by_currency_30d
select provider, currency, count(*) as orders, sum(amount::numeric) as revenue, sum(credits) as credits
from studio_payments where status = 'COMPLETED' and completed_at > now() - interval '30 days'
group by 1, 2 order by 1, 2;

-- name: paying_conversion_30d
with c as (select user_id from studio_profiles where created_at > now() - interval '30 days')
select count(*) as signups,
  count(*) filter (where exists (select 1 from studio_payments p where p.user_id = c.user_id and p.status = 'COMPLETED')) as payers,
  round(100.0 * count(*) filter (where exists (select 1 from studio_payments p where p.user_id = c.user_id and p.status = 'COMPLETED')) / nullif(count(*), 0), 2) as pct
from c;

-- name: active_subscriptions
select provider, plan_id, status, count(*) from studio_subscriptions group by 1, 2, 3 order by 1, 2, 3;

-- name: showcase_views_top
-- 많이 본 자랑 페이지 (공개 중인 것만). 이메일·사용자 ID 는 뽑지 않는다
select share_id, model, output->>'type' as kind, share_views, shared_at
from studio_jobs where shared_at is not null and deleted_at is null
order by share_views desc limit 20;

-- name: share_to_signup_7d
-- 자랑 페이지 수·조회수와, 그 기간 초대로 들어온 가입 수 (share_ref → 초대 코드)
select
  (select count(*) from studio_jobs where shared_at > now() - interval '7 days') as new_showcases,
  (select coalesce(sum(share_views), 0) from studio_jobs where shared_at is not null) as total_views,
  (select count(*) from studio_referrals where created_at > now() - interval '7 days') as referral_signups_7d;

-- name: referral_funnel_30d
select count(*) as referred_signups, count(*) filter (where rewarded_at is not null) as converted,
  coalesce(sum(reward_credits), 0) as reward_credits
from studio_referrals where created_at > now() - interval '30 days';

-- name: gifts_funnel_30d
select kind, count(*) as created, count(*) filter (where redeemed_at is not null) as redeemed,
  count(*) filter (where canceled_at is not null) as canceled,
  count(*) filter (where redeemed_at is null and canceled_at is null and expires_at < now()) as expired,
  sum(credits) as credits
from studio_gifts where created_at > now() - interval '30 days' group by kind;

-- name: credit_liability
-- 사용자에게 남은 크레딧 총합 = 앞으로 줘야 할 생성 (원가 상한 추정 포함)
select sum(credits) as credits_outstanding, round(sum(credits) * 0.0075, 2) as usd_cost_cap from studio_profiles;

-- name: signup_sources_30d
select coalesce(signup_source->>'utm_source', '(direct)') as source, count(*)
from studio_profiles where created_at > now() - interval '30 days' group by 1 order by 2 desc;

-- name: model_mix_30d
-- 무엇이 팔리는가: 모델별 완성 수·크레딧
select model, kind, count(*) as done, sum(cost) as credits
from studio_jobs where status = 'COMPLETED' and created_at > now() - interval '30 days'
group by 1, 2 order by credits desc;
