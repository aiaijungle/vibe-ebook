-- 월 원가 한도를 "무료 사용분"에만 적용 (2026-12-02)
-- 결제를 한 번이라도 완료한 사용자는 한도와 상관없이 생성할 수 있다. 돈을 낸 고객이 막히지 않게.
-- monthly_budget_usd 값의 뜻: 이번 달 무료 사용자(결제 이력 없음) 전체가 쓸 수 있는 fal 원가 상한.

-- 이 사용자가 결제를 완료한 적이 있는가
create or replace function public.studio_is_paying(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from studio_payments where user_id = p_user and status = 'COMPLETED');
$$;

-- 이번 달(한국 시간) 무료 사용자들이 소비한 크레딧 합계 (실패·환불 제외, 진행 중 포함)
create or replace function public.studio_month_free_cost()
returns integer language sql stable security definer set search_path = public as $$
  select coalesce(sum(j.cost), 0)::integer from studio_jobs j
  where j.created_at >= (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul')
    and j.refunded = false and j.status <> 'FAILED'
    and not exists (select 1 from studio_payments p where p.user_id = j.user_id and p.status = 'COMPLETED');
$$;

revoke all on function public.studio_is_paying(uuid) from public, anon, authenticated;
revoke all on function public.studio_month_free_cost() from public, anon, authenticated;
grant execute on function public.studio_is_paying(uuid) to service_role;
grant execute on function public.studio_month_free_cost() to service_role;
