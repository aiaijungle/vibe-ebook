-- 월 원가 한도 (fal 지출 상한). 값은 USD, 비우거나 지우면 한도 없음.
insert into public.studio_settings(key, value) values ('monthly_budget_usd', '20')
on conflict (key) do update set value = excluded.value, updated_at = now();

-- 이번 달(한국 시간) 실제로 소비된 크레딧 합계: 실패·환불 작업 제외, 진행 중 작업 포함
create or replace function public.studio_month_cost()
returns integer language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost), 0)::integer from studio_jobs
  where created_at >= (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul')
    and refunded = false and status <> 'FAILED';
$$;
revoke all on function public.studio_month_cost() from public, anon, authenticated;
grant execute on function public.studio_month_cost() to service_role;
