-- 바이브 스튜디오 v2: 결과물 보관, 웹훅, 캔버스 동기화, API 키(MCP), 구독, 관리자

-- 결과물 보관 버킷 (공개 읽기, 쓰기는 service_role만)
insert into storage.buckets (id, name, public, file_size_limit)
values ('studio-outputs', 'studio-outputs', true, 52428800)
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit;

alter table public.studio_jobs add column if not exists provider_request_id text;
alter table public.studio_jobs add column if not exists provider_output_url text;
create index if not exists studio_jobs_request_idx on public.studio_jobs(provider_request_id);

-- 캔버스 배치
create table if not exists public.studio_boards (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) < 500000),
  updated_at timestamptz not null default now()
);
alter table public.studio_boards enable row level security;
drop policy if exists studio_boards_own on public.studio_boards;
create policy studio_boards_own on public.studio_boards for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.studio_boards to authenticated;

-- API 키 (MCP·외부 호출). 원문은 저장하지 않고 SHA-256만 저장
create table if not exists public.studio_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists studio_api_keys_user_idx on public.studio_api_keys(user_id);
alter table public.studio_api_keys enable row level security;
drop policy if exists studio_api_keys_own on public.studio_api_keys;
create policy studio_api_keys_own on public.studio_api_keys for select to authenticated using (user_id = auth.uid());
revoke all on public.studio_api_keys from anon;
revoke insert, update, delete on public.studio_api_keys from authenticated;
grant select (id, name, prefix, created_at, last_used_at, revoked_at) on public.studio_api_keys to authenticated;

-- 구독
create table if not exists public.studio_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'stripe',
  subscription_id text not null unique,
  customer_id text,
  plan_id text not null,
  status text not null,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.studio_subscriptions enable row level security;
drop policy if exists studio_subscriptions_own on public.studio_subscriptions;
create policy studio_subscriptions_own on public.studio_subscriptions for select to authenticated using (user_id = auth.uid());
revoke all on public.studio_subscriptions from anon;
revoke insert, update, delete on public.studio_subscriptions from authenticated;
grant select on public.studio_subscriptions to authenticated;

-- 관리자 (이메일 기준, 서버만 읽음)
create table if not exists public.studio_admins (
  email text primary key,
  created_at timestamptz not null default now()
);
alter table public.studio_admins enable row level security;
revoke all on public.studio_admins from anon, authenticated;

-- 관리자 크레딧 조정 (음수 가능, 0 아래로는 내려가지 않음)
create or replace function public.studio_adjust(p_user uuid, p_delta integer, p_ref text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_balance integer; v_applied integer;
begin
  if p_delta = 0 then raise exception 'invalid_amount'; end if;
  insert into studio_profiles(user_id) values (p_user) on conflict do nothing;
  select credits into v_balance from studio_profiles where user_id = p_user for update;
  v_applied := greatest(p_delta, -v_balance);
  update studio_profiles set credits = credits + v_applied where user_id = p_user returning credits into v_balance;
  insert into studio_ledger(user_id, delta, balance, reason, ref) values (p_user, v_applied, v_balance, 'admin', p_ref);
  return v_balance;
end $$;
revoke all on function public.studio_adjust(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.studio_adjust(uuid, integer, text) to service_role;

-- 관리자 통계
create or replace function public.studio_admin_stats()
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'users', (select count(*) from studio_profiles),
    'jobs_24h', (select count(*) from studio_jobs where created_at > now() - interval '24 hours'),
    'jobs_total', (select count(*) from studio_jobs),
    'failed_24h', (select count(*) from studio_jobs where status = 'FAILED' and created_at > now() - interval '24 hours'),
    'credits_spent_24h', (select coalesce(-sum(delta), 0) from studio_ledger where reason = 'spend' and created_at > now() - interval '24 hours'),
    'credits_outstanding', (select coalesce(sum(credits), 0) from studio_profiles),
    'payments_30d', (select coalesce(jsonb_object_agg(currency, total), '{}'::jsonb) from (
        select currency, sum(amount::numeric) total from studio_payments
        where status = 'COMPLETED' and completed_at > now() - interval '30 days' group by currency) p),
    'active_subscriptions', (select count(*) from studio_subscriptions where status in ('active', 'trialing')),
    'by_model_7d', (select coalesce(jsonb_object_agg(model, n), '{}'::jsonb) from (
        select model, count(*) n from studio_jobs where created_at > now() - interval '7 days' group by model) m)
  );
$$;
revoke all on function public.studio_admin_stats() from public, anon, authenticated;
grant execute on function public.studio_admin_stats() to service_role;

-- 가입 트리거: 어떤 경우에도 가입 자체를 막지 않도록 예외를 삼킨다
create or replace function public.studio_on_signup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into studio_profiles(user_id, credits) values (new.id, 50) on conflict do nothing;
    if found then
      insert into studio_ledger(user_id, delta, balance, reason) values (new.id, 50, 50, 'signup_bonus');
    end if;
  exception when others then
    raise warning 'studio_on_signup failed: %', sqlerrm;
  end;
  return new;
end $$;

-- 관리자: 이메일로 사용자 찾기
create or replace function public.studio_admin_find_user(p_email text)
returns uuid language sql security definer set search_path = public, auth as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1;
$$;
revoke all on function public.studio_admin_find_user(text) from public, anon, authenticated;
grant execute on function public.studio_admin_find_user(text) to service_role;

-- 트리거 함수는 RPC로 노출하지 않는다 (보안 점검 권고)
revoke all on function public.studio_on_signup() from public, anon, authenticated;
