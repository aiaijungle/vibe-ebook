-- 바이브 스튜디오: 크레딧·작업·캐릭터·결제
-- 읽기는 RLS로 본인 것만, 크레딧 변경은 service_role 전용 함수로만.

create table if not exists public.studio_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  credits integer not null default 0 check (credits >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.studio_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  delta integer not null,
  balance integer not null,
  reason text not null,          -- signup_bonus | spend | refund | purchase | admin
  ref text,                      -- job id / order id
  created_at timestamptz not null default now()
);
create index if not exists studio_ledger_user_idx on public.studio_ledger(user_id, created_at desc);

create table if not exists public.studio_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('image','video','audio','tool')),
  model text not null,
  input jsonb not null default '{}'::jsonb,   -- 프롬프트·옵션 (이미지 데이터 제외)
  status text not null default 'IN_QUEUE' check (status in ('IN_QUEUE','IN_PROGRESS','COMPLETED','FAILED')),
  cost integer not null default 0,
  refunded boolean not null default false,
  provider_status_url text,
  provider_response_url text,
  output jsonb,                               -- {url, type}
  error text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists studio_jobs_user_idx on public.studio_jobs(user_id, created_at desc);

create table if not exists public.studio_characters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) between 1 and 40),
  description text not null default '' check (char_length(description) <= 2000),
  image_url text check (image_url is null or image_url ~ '^https://'),
  created_at timestamptz not null default now()
);
create index if not exists studio_characters_user_idx on public.studio_characters(user_id, created_at desc);

create table if not exists public.studio_payments (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'paypal',
  order_id text not null unique,
  package_id text not null,
  amount text not null,
  currency text not null,
  credits integer not null,
  status text not null default 'CREATED',  -- CREATED | COMPLETED
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

-- RLS
alter table public.studio_profiles enable row level security;
alter table public.studio_ledger enable row level security;
alter table public.studio_jobs enable row level security;
alter table public.studio_characters enable row level security;
alter table public.studio_payments enable row level security;

drop policy if exists studio_profiles_own on public.studio_profiles;
create policy studio_profiles_own on public.studio_profiles for select to authenticated using (user_id = auth.uid());
drop policy if exists studio_ledger_own on public.studio_ledger;
create policy studio_ledger_own on public.studio_ledger for select to authenticated using (user_id = auth.uid());
drop policy if exists studio_jobs_own on public.studio_jobs;
create policy studio_jobs_own on public.studio_jobs for select to authenticated using (user_id = auth.uid());
drop policy if exists studio_payments_own on public.studio_payments;
create policy studio_payments_own on public.studio_payments for select to authenticated using (user_id = auth.uid());
-- 캐릭터는 사용자가 직접 관리
drop policy if exists studio_characters_own on public.studio_characters;
create policy studio_characters_own on public.studio_characters for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.studio_profiles, public.studio_ledger, public.studio_jobs, public.studio_payments from anon;
revoke insert, update, delete on public.studio_profiles, public.studio_ledger, public.studio_jobs, public.studio_payments from authenticated;
grant select on public.studio_profiles, public.studio_ledger, public.studio_jobs, public.studio_payments to authenticated;
grant select, insert, update, delete on public.studio_characters to authenticated;

-- 크레딧 함수 (service_role 전용)
create or replace function public.studio_spend(p_user uuid, p_amount integer, p_ref text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_balance integer;
begin
  if p_amount <= 0 then raise exception 'invalid_amount'; end if;
  insert into studio_profiles(user_id) values (p_user) on conflict do nothing;
  update studio_profiles set credits = credits - p_amount
    where user_id = p_user and credits >= p_amount
    returning credits into v_balance;
  if v_balance is null then return -1; end if;   -- 잔액 부족
  insert into studio_ledger(user_id, delta, balance, reason, ref) values (p_user, -p_amount, v_balance, 'spend', p_ref);
  return v_balance;
end $$;

create or replace function public.studio_grant(p_user uuid, p_amount integer, p_reason text, p_ref text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_balance integer;
begin
  if p_amount <= 0 then raise exception 'invalid_amount'; end if;
  insert into studio_profiles(user_id) values (p_user) on conflict do nothing;
  update studio_profiles set credits = credits + p_amount where user_id = p_user returning credits into v_balance;
  insert into studio_ledger(user_id, delta, balance, reason, ref) values (p_user, p_amount, v_balance, p_reason, p_ref);
  return v_balance;
end $$;

-- 작업 실패 환불: 한 번만
create or replace function public.studio_refund_job(p_job uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_cost integer;
begin
  update studio_jobs set refunded = true, updated_at = now()
    where id = p_job and refunded = false and cost > 0
    returning user_id, cost into v_user, v_cost;
  if v_user is null then return null; end if;
  return studio_grant(v_user, v_cost, 'refund', p_job::text);
end $$;

-- 결제 완료: 주문당 한 번만 지급
create or replace function public.studio_complete_payment(p_order text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer;
begin
  update studio_payments set status = 'COMPLETED', completed_at = now()
    where order_id = p_order and status <> 'COMPLETED'
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  return studio_grant(v_user, v_credits, 'purchase', p_order);
end $$;

revoke all on function public.studio_spend(uuid, integer, text) from public, anon, authenticated;
revoke all on function public.studio_grant(uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.studio_refund_job(uuid) from public, anon, authenticated;
revoke all on function public.studio_complete_payment(text) from public, anon, authenticated;
grant execute on function public.studio_spend(uuid, integer, text) to service_role;
grant execute on function public.studio_grant(uuid, integer, text, text) to service_role;
grant execute on function public.studio_refund_job(uuid) to service_role;
grant execute on function public.studio_complete_payment(text) to service_role;

-- 가입 보너스
create or replace function public.studio_on_signup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into studio_profiles(user_id, credits) values (new.id, 50) on conflict do nothing;
  insert into studio_ledger(user_id, delta, balance, reason) values (new.id, 50, 50, 'signup_bonus');
  return new;
end $$;
drop trigger if exists studio_on_signup on auth.users;
create trigger studio_on_signup after insert on auth.users for each row execute function public.studio_on_signup();
