-- 선물하기
--   friend: 친구에게 크레딧 선물 (보내는 사람 크레딧에서 차감, 받는 사람이 링크를 열어 받기)
--   owner : 사장님에게 홍보 영상 선물 (내가 만든 영상·이미지 + 메시지, 크레딧 선택)
--           받은 사장님이 가입하면 보낸 사람의 초대로 연결 → 사장님 첫 결제 시 보낸 사람에게 초대 보상
-- 악용 방지
--   · 크레딧 선물은 결제한 적이 있는 회원만 (무료 가입 보너스를 모아 옮기는 것 차단)
--   · 한 번에 10~1000, 한 달(한국 시간) 합계 3000까지
--   · 90일 안에 안 받으면 보낸 사람이 취소해 돌려받을 수 있음 (받기 전이면 언제든 취소 가능)

create table if not exists public.studio_gifts (
  code text primary key,
  sender uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('friend','owner')),
  credits integer not null default 0 check (credits >= 0 and credits <= 1000),
  to_name text not null default '' check (char_length(to_name) <= 40),
  from_name text not null default '' check (char_length(from_name) <= 40),
  message text not null default '' check (char_length(message) <= 300),
  job_id uuid references public.studio_jobs(id) on delete set null,
  media_url text,
  media_type text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days',
  redeemed_by uuid references auth.users(id) on delete set null,
  redeemed_at timestamptz,
  canceled_at timestamptz
);
create index if not exists studio_gifts_sender_idx on public.studio_gifts(sender, created_at desc);
alter table public.studio_gifts enable row level security;
revoke all on public.studio_gifts from anon, authenticated;

insert into public.studio_settings(key, value) values
  ('gift_min', '10'), ('gift_max', '1000'), ('gift_monthly_cap', '3000')
on conflict (key) do nothing;

-- 선물 만들기
create or replace function public.studio_gift_create(p_kind text, p_credits integer, p_to text, p_from text, p_msg text, p_job uuid)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_code text; v_url text; v_type text; v_kind text; v_month int; v_bal int;
        v_min int; v_max int; v_cap int; v_credits int := coalesce(p_credits, 0);
begin
  if v_user is null then raise exception 'login_required'; end if;
  if p_kind not in ('friend','owner') then return json_build_object('ok', false, 'reason', 'invalid'); end if;
  if v_credits < 0 then return json_build_object('ok', false, 'reason', 'invalid'); end if;
  if p_kind = 'friend' and v_credits = 0 then return json_build_object('ok', false, 'reason', 'invalid'); end if;
  if p_kind = 'owner' and p_job is null then return json_build_object('ok', false, 'reason', 'need_media'); end if;
  -- 처음 선물하는 사람도 초대 코드를 갖게 한다 (사장님 가입을 보낸 사람 초대로 연결)
  perform studio_my_ref();

  if p_job is not null then
    select kind, output->>'url', coalesce(output->>'type', kind) into v_kind, v_url, v_type from studio_jobs
      where id = p_job and user_id = v_user and status = 'COMPLETED' and deleted_at is null;
    if v_url is null or v_kind not in ('image','video') then return json_build_object('ok', false, 'reason', 'need_media'); end if;
    v_type := v_kind;
  end if;

  if v_credits > 0 then
    select value::int into v_min from studio_settings where key = 'gift_min';
    select value::int into v_max from studio_settings where key = 'gift_max';
    select value::int into v_cap from studio_settings where key = 'gift_monthly_cap';
    if v_credits < v_min or v_credits > v_max then return json_build_object('ok', false, 'reason', 'amount', 'min', v_min, 'max', v_max); end if;
    if not exists (select 1 from studio_payments where user_id = v_user and status = 'COMPLETED') then
      return json_build_object('ok', false, 'reason', 'need_purchase');
    end if;
    select coalesce(sum(credits), 0) into v_month from studio_gifts
      where sender = v_user and canceled_at is null
        and created_at >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
    if v_month + v_credits > v_cap then return json_build_object('ok', false, 'reason', 'monthly_cap', 'cap', v_cap, 'left', greatest(v_cap - v_month, 0)); end if;
  end if;

  loop
    v_code := substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 10);
    exit when not exists (select 1 from studio_gifts where code = v_code);
  end loop;

  if v_credits > 0 then
    v_bal := studio_spend(v_user, v_credits, 'gift:' || v_code);
    if v_bal < 0 then return json_build_object('ok', false, 'reason', 'insufficient_credits'); end if;
    update studio_ledger set reason = 'gift_out' where user_id = v_user and ref = 'gift:' || v_code and reason = 'spend';
  end if;

  insert into studio_gifts(code, sender, kind, credits, to_name, from_name, message, job_id, media_url, media_type)
    values (v_code, v_user, p_kind, v_credits, left(coalesce(trim(p_to), ''), 40), left(coalesce(trim(p_from), ''), 40),
            left(coalesce(trim(p_msg), ''), 300), p_job, v_url, v_type);
  return json_build_object('ok', true, 'code', v_code, 'balance', v_bal);
end $$;

-- 선물 보기 (링크만 있으면 누구나: 받는 사람 화면)
create or replace function public.studio_gift_get(p_code text)
returns json language plpgsql stable security definer set search_path = public as $$
declare g studio_gifts;
begin
  select * into g from studio_gifts where code = p_code;
  if g.code is null or g.canceled_at is not null then return json_build_object('ok', false, 'reason', 'not_found'); end if;
  return json_build_object('ok', true, 'kind', g.kind, 'credits', g.credits, 'to', g.to_name, 'from', g.from_name,
    'message', g.message, 'media_url', g.media_url, 'media_type', g.media_type,
    'redeemed', g.redeemed_at is not null, 'expired', g.expires_at < now(),
    'mine', auth.uid() is not null and auth.uid() = g.sender);
end $$;

-- 선물 받기 (로그인 후)
create or replace function public.studio_gift_redeem(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); g studio_gifts; v_bal int; v_ref json; v_refcode text;
begin
  if v_user is null then raise exception 'login_required'; end if;
  select * into g from studio_gifts where code = p_code for update;
  if g.code is null or g.canceled_at is not null then return json_build_object('ok', false, 'reason', 'not_found'); end if;
  if g.sender = v_user then return json_build_object('ok', false, 'reason', 'self'); end if;
  if g.redeemed_at is not null then return json_build_object('ok', false, 'reason', 'already'); end if;
  if g.expires_at < now() then return json_build_object('ok', false, 'reason', 'expired'); end if;
  update studio_gifts set redeemed_by = v_user, redeemed_at = now() where code = g.code;
  if g.credits > 0 then v_bal := studio_grant(v_user, g.credits, 'gift_in', 'gift:' || g.code); end if;
  -- 새로 가입한 사람이면 보낸 사람의 초대로 연결 (조건은 초대와 같음: 가입 7일 이내·결제 전·처음 1회)
  select ref_code into v_refcode from studio_profiles where user_id = g.sender;
  if v_refcode is not null then
    begin v_ref := studio_claim_ref(v_refcode); exception when others then v_ref := null; end;
  end if;
  select credits into v_bal from studio_profiles where user_id = v_user;
  return json_build_object('ok', true, 'credits', g.credits, 'balance', v_bal,
    'ref_bonus', case when (v_ref->>'ok')::boolean then (v_ref->>'bonus')::int else 0 end);
end $$;

-- 내가 보낸 선물
create or replace function public.studio_gift_mine()
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('code', code, 'kind', kind, 'credits', credits, 'to', to_name,
    'created_at', created_at, 'redeemed', redeemed_at is not null, 'canceled', canceled_at is not null, 'media_type', media_type)
    order by created_at desc), '[]'::json)
  from (select * from studio_gifts where sender = auth.uid() order by created_at desc limit 50) s;
$$;

-- 받기 전 선물 취소 (크레딧 돌려받기)
create or replace function public.studio_gift_cancel(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); g studio_gifts; v_bal int;
begin
  if v_user is null then raise exception 'login_required'; end if;
  select * into g from studio_gifts where code = p_code and sender = v_user for update;
  if g.code is null or g.canceled_at is not null then return json_build_object('ok', false, 'reason', 'not_found'); end if;
  if g.redeemed_at is not null then return json_build_object('ok', false, 'reason', 'already'); end if;
  update studio_gifts set canceled_at = now() where code = g.code;
  if g.credits > 0 then v_bal := studio_grant(v_user, g.credits, 'gift_refund', 'gift:' || g.code); end if;
  return json_build_object('ok', true, 'balance', v_bal);
end $$;

revoke all on function public.studio_gift_create(text, integer, text, text, text, uuid) from public, anon;
revoke all on function public.studio_gift_get(text) from public;
revoke all on function public.studio_gift_redeem(text) from public, anon;
revoke all on function public.studio_gift_mine() from public, anon;
revoke all on function public.studio_gift_cancel(text) from public, anon;
grant execute on function public.studio_gift_create(text, integer, text, text, text, uuid) to authenticated;
grant execute on function public.studio_gift_get(text) to anon, authenticated;
grant execute on function public.studio_gift_redeem(text) to authenticated;
grant execute on function public.studio_gift_mine() to authenticated;
grant execute on function public.studio_gift_cancel(text) to authenticated;
