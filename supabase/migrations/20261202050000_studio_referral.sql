-- 친구 초대(추천) 크레딧
-- 보상은 "친구의 첫 결제"가 완료될 때만 지급 → 가짜 계정으로는 보상이 생기지 않는다.
--   초대한 사람: 친구 첫 결제 크레딧의 ref_reward_pct(15%) · 한 달 ref_monthly_cap(10)명까지
--   초대받은 친구: 초대 링크로 가입하면 ref_signup_bonus(10) 크레딧 (가입 7일 이내, 결제 전 1회)
-- 마진 검산(크레딧 전부 사용·원가 최대 $0.0075 가정): $6 팩 44% · $19 팩 43% · $55 팩 32% (첫 결제 +20% 보너스 포함)

insert into public.studio_settings(key, value) values
  ('ref_reward_pct', '15'), ('ref_monthly_cap', '10'), ('ref_signup_bonus', '10')
on conflict (key) do nothing;

alter table public.studio_profiles add column if not exists ref_code text unique;

create table if not exists public.studio_referrals (
  referee uuid primary key references auth.users(id) on delete cascade,
  referrer uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  rewarded_at timestamptz,
  reward_credits integer
);
create index if not exists studio_referrals_referrer_idx on public.studio_referrals(referrer);
alter table public.studio_referrals enable row level security;
revoke all on public.studio_referrals from anon, authenticated;

-- 내 초대 코드 + 현황 (로그인 사용자)
create or replace function public.studio_my_ref()
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_code text; v_joined int; v_paid int; v_earned int;
begin
  if v_user is null then raise exception 'login_required'; end if;
  insert into studio_profiles(user_id) values (v_user) on conflict do nothing;
  select ref_code into v_code from studio_profiles where user_id = v_user;
  while v_code is null loop
    v_code := substr(md5(random()::text || clock_timestamp()::text || v_user::text), 1, 7);
    begin
      update studio_profiles set ref_code = v_code where user_id = v_user and ref_code is null;
    exception when unique_violation then v_code := null;
    end;
    select ref_code into v_code from studio_profiles where user_id = v_user;
  end loop;
  select count(*), count(rewarded_at), coalesce(sum(reward_credits), 0)
    into v_joined, v_paid, v_earned from studio_referrals where referrer = v_user;
  return json_build_object('code', v_code, 'joined', v_joined, 'paid', v_paid, 'earned', v_earned,
    'pct', (select value::int from studio_settings where key = 'ref_reward_pct'),
    'cap', (select value::int from studio_settings where key = 'ref_monthly_cap'),
    'bonus', (select value::int from studio_settings where key = 'ref_signup_bonus'));
end $$;

-- 초대 코드 등록 (초대받은 사람이 로그인 직후 1회)
create or replace function public.studio_claim_ref(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_ref uuid; v_created timestamptz; v_bonus int; v_bal int;
begin
  if v_user is null then raise exception 'login_required'; end if;
  select user_id into v_ref from studio_profiles where ref_code = lower(trim(p_code));
  if v_ref is null then return json_build_object('ok', false, 'reason', 'unknown_code'); end if;
  if v_ref = v_user then return json_build_object('ok', false, 'reason', 'self'); end if;
  select created_at into v_created from auth.users where id = v_user;
  if v_created < now() - interval '7 days' then return json_build_object('ok', false, 'reason', 'too_late'); end if;
  if exists (select 1 from studio_referrals where referee = v_user) then return json_build_object('ok', false, 'reason', 'already'); end if;
  if exists (select 1 from studio_payments where user_id = v_user and status = 'COMPLETED') then return json_build_object('ok', false, 'reason', 'paid'); end if;
  insert into studio_referrals(referee, referrer) values (v_user, v_ref);
  select coalesce(nullif(value, '')::int, 0) into v_bonus from studio_settings where key = 'ref_signup_bonus';
  if coalesce(v_bonus, 0) > 0 then v_bal := studio_grant(v_user, v_bonus, 'ref_signup', 'ref:' || v_ref); end if;
  return json_build_object('ok', true, 'bonus', coalesce(v_bonus, 0), 'balance', v_bal);
end $$;

revoke all on function public.studio_my_ref() from public, anon;
revoke all on function public.studio_claim_ref(text) from public, anon;
grant execute on function public.studio_my_ref() to authenticated;
grant execute on function public.studio_claim_ref(text) to authenticated;

-- 결제 완료: 첫 결제 보너스 + 초대한 사람 보상
create or replace function public.studio_complete_payment(p_order text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer; v_balance integer; v_pct integer; v_done integer;
        v_referrer uuid; v_rpct integer; v_cap integer; v_month integer; v_reward integer;
begin
  update studio_payments set status = 'COMPLETED', completed_at = now()
    where order_id = p_order and status <> 'COMPLETED'
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  v_balance := studio_grant(v_user, v_credits, 'purchase', p_order);
  select count(*) into v_done from studio_payments where user_id = v_user and status = 'COMPLETED';
  if v_done = 1 then
    select coalesce(nullif(value, '')::integer, 0) into v_pct from studio_settings where key = 'first_bonus_pct';
    if coalesce(v_pct, 0) > 0 then
      v_balance := studio_grant(v_user, ceil(v_credits * v_pct / 100.0)::integer, 'first_bonus', p_order || ':bonus');
    end if;
    select referrer into v_referrer from studio_referrals where referee = v_user and rewarded_at is null;
    if v_referrer is not null then
      select coalesce(nullif(value, '')::integer, 0) into v_rpct from studio_settings where key = 'ref_reward_pct';
      select coalesce(nullif(value, '')::integer, 0) into v_cap from studio_settings where key = 'ref_monthly_cap';
      select count(*) into v_month from studio_referrals
        where referrer = v_referrer and rewarded_at >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
      if coalesce(v_rpct, 0) > 0 and v_month < coalesce(v_cap, 0) then
        v_reward := ceil(v_credits * v_rpct / 100.0)::integer;
        perform studio_grant(v_referrer, v_reward, 'ref_reward', p_order || ':ref');
        update studio_referrals set rewarded_at = now(), reward_credits = v_reward where referee = v_user;
      end if;
    end if;
  end if;
  return v_balance;
end $$;
revoke all on function public.studio_complete_payment(text) from public, anon, authenticated;
grant execute on function public.studio_complete_payment(text) to service_role;
