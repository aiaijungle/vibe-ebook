-- 환불 회수 부족분 기록 (2026-12-04)
-- studio_revoke_payment 는 잔액 안에서만 회수한다(0 아래로 내리지 않음). 이미 써 버려 회수하지 못한
-- 크레딧(부족분)을 결제 행에 남겨 재무 확인이 가능하게 한다. 결제 1건당 한 번(COMPLETED → REFUNDED)은 그대로.
alter table public.studio_payments add column if not exists revoke_shortfall integer;
alter table public.studio_payments add column if not exists revoked_at timestamptz;

create or replace function public.studio_revoke_payment(p_order text, p_reason text default 'refund')
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer; v_bonus integer; v_take integer; v_balance integer;
begin
  update studio_payments set status = 'REFUNDED', revoked_at = now()
    where order_id = p_order and status = 'COMPLETED'
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  select coalesce(sum(delta), 0) into v_bonus from studio_ledger
    where user_id = v_user and reason = 'first_bonus' and ref = p_order || ':bonus';
  insert into studio_profiles(user_id) values (v_user) on conflict do nothing;
  select credits into v_balance from studio_profiles where user_id = v_user for update;
  v_take := greatest(0, least(v_balance, v_credits + v_bonus));
  update studio_profiles set credits = credits - v_take where user_id = v_user returning credits into v_balance;
  update studio_payments set revoke_shortfall = (v_credits + v_bonus) - v_take where order_id = p_order;
  insert into studio_ledger(user_id, delta, balance, reason, ref)
    values (v_user, -v_take, v_balance, 'refund_revoke', left(p_order || ':' || coalesce(p_reason, 'refund'), 200));
  return v_balance;
end $$;
revoke all on function public.studio_revoke_payment(text, text) from public, anon, authenticated;
