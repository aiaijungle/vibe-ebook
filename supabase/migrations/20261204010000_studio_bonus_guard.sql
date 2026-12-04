-- 무료 크레딧 악용 막기: 같은 메일(지메일 점·+별칭)로 다시 가입하거나 일회용 메일이면 가입 보너스 없음
create or replace function public.studio_norm_email(p text)
returns text language sql immutable set search_path = public as $$
  select case when split_part(lower(p), '@', 2) in ('gmail.com', 'googlemail.com')
    then replace(split_part(split_part(lower(p), '@', 1), '+', 1), '.', '') || '@gmail.com'
    else split_part(split_part(lower(p), '@', 1), '+', 1) || '@' || split_part(lower(p), '@', 2) end;
$$;

create table if not exists public.studio_blocked_domains (domain text primary key);
alter table public.studio_blocked_domains enable row level security;
insert into public.studio_blocked_domains(domain) values
  ('mailinator.com'),('guerrillamail.com'),('guerrillamail.net'),('sharklasers.com'),('10minutemail.com'),('10minutemail.net'),
  ('temp-mail.org'),('tempmail.com'),('tempmail.net'),('tempmailo.com'),('yopmail.com'),('yopmail.net'),('trashmail.com'),
  ('getnada.com'),('nada.email'),('dispostable.com'),('maildrop.cc'),('mailnesia.com'),('mintemail.com'),('fakeinbox.com'),
  ('throwawaymail.com'),('emailondeck.com'),('mohmal.com'),('mail.tm'),('moakt.com'),('tmail.ws'),('burnermail.io'),
  ('spamgourmet.com'),('mytemp.email'),('tempr.email'),('discard.email'),('mailcatch.com'),('inboxkitten.com'),('1secmail.com')
on conflict do nothing;

-- 보너스를 받아도 되는 가입인가
create or replace function public.studio_bonus_ok(p_user uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_email text; v_norm text;
begin
  select email into v_email from auth.users where id = p_user;
  if v_email is null then return true; end if;   -- 전화·소셜 등 메일 없는 가입은 통과
  if exists (select 1 from studio_blocked_domains where domain = split_part(lower(v_email), '@', 2)) then return false; end if;
  v_norm := studio_norm_email(v_email);
  return not exists (select 1 from auth.users u where u.id <> p_user and u.email is not null and studio_norm_email(u.email) = v_norm);
end $$;

create or replace function public.studio_on_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_bonus int := 20;
begin
  begin
    if not studio_bonus_ok(new.id) then v_bonus := 0; end if;
    insert into studio_profiles(user_id, credits) values (new.id, v_bonus) on conflict do nothing;
    if found and v_bonus > 0 then
      insert into studio_ledger(user_id, delta, balance, reason) values (new.id, v_bonus, v_bonus, 'signup_bonus');
    end if;
  exception when others then
    raise warning 'studio_on_signup failed: %', sqlerrm;
  end;
  return new;
end $$;

-- 초대 보너스도 같은 기준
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
  if not studio_bonus_ok(v_user) then return json_build_object('ok', false, 'reason', 'not_eligible'); end if;
  insert into studio_referrals(referee, referrer) values (v_user, v_ref);
  select coalesce(nullif(value, '')::int, 0) into v_bonus from studio_settings where key = 'ref_signup_bonus';
  if coalesce(v_bonus, 0) > 0 then v_bal := studio_grant(v_user, v_bonus, 'ref_signup', 'ref:' || v_ref); end if;
  return json_build_object('ok', true, 'bonus', coalesce(v_bonus, 0), 'balance', v_bal);
end $$;

revoke all on function public.studio_bonus_ok(uuid), public.studio_norm_email(text) from public, anon, authenticated;
