-- 첫 결제 보너스: 사용자의 첫 결제(1회 충전·구독 첫 결제 모두)에 크레딧 20% 추가. 비율은 studio_settings.first_bonus_pct (0이면 끔)
insert into public.studio_settings(key, value) values ('first_bonus_pct', '20') on conflict (key) do nothing;

create or replace function public.studio_complete_payment(p_order text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer; v_balance integer; v_pct integer; v_done integer;
begin
  update studio_payments set status = 'COMPLETED', completed_at = now()
    where order_id = p_order and status <> 'COMPLETED'
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  v_balance := studio_grant(v_user, v_credits, 'purchase', p_order);
  select coalesce(nullif(value, '')::integer, 0) into v_pct from studio_settings where key = 'first_bonus_pct';
  select count(*) into v_done from studio_payments where user_id = v_user and status = 'COMPLETED';
  if coalesce(v_pct, 0) > 0 and v_done = 1 then
    v_balance := studio_grant(v_user, ceil(v_credits * v_pct / 100.0)::integer, 'first_bonus', p_order || ':bonus');
  end if;
  return v_balance;
end $$;
revoke all on function public.studio_complete_payment(text) from public, anon, authenticated;
grant execute on function public.studio_complete_payment(text) to service_role;
