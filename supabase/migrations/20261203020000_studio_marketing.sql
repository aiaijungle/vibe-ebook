-- 광고·마케팅: (1) 광고성 정보 수신 동의(선택, 동의 일시 기록) (2) 가입 경로(UTM 첫 유입) (3) 관리자용 목록·집계
alter table public.studio_profiles
  add column if not exists marketing_opt_in boolean not null default false,
  add column if not exists marketing_at timestamptz,
  add column if not exists signup_source jsonb;

-- 본인 수신 동의 켜기/끄기. 바뀔 때마다 일시를 남긴다 (정보통신망법: 동의·철회 일시 기록)
create or replace function public.studio_set_marketing(p_on boolean)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_at timestamptz := now();
begin
  if v_user is null then raise exception 'not_signed_in'; end if;
  insert into studio_profiles (user_id, marketing_opt_in, marketing_at) values (v_user, coalesce(p_on, false), v_at)
  on conflict (user_id) do update set marketing_opt_in = coalesce(p_on, false), marketing_at = v_at;
  return json_build_object('on', coalesce(p_on, false), 'at', v_at);
end $$;

-- 가입 경로: 처음 한 번만 저장 (첫 유입 기준). 정해진 키만, 값은 100자까지
create or replace function public.studio_set_source(p_src jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_clean jsonb := '{}'::jsonb; k text;
begin
  if v_user is null or p_src is null or jsonb_typeof(p_src) <> 'object' then return; end if;
  foreach k in array array['utm_source','utm_medium','utm_campaign','utm_content','utm_term','ref_host','landing'] loop
    if p_src ? k and jsonb_typeof(p_src->k) = 'string' and length(p_src->>k) > 0 then
      v_clean := v_clean || jsonb_build_object(k, left(p_src->>k, 100));
    end if;
  end loop;
  if v_clean = '{}'::jsonb then return; end if;
  insert into studio_profiles (user_id, signup_source) values (v_user, v_clean)
  on conflict (user_id) do update set signup_source = coalesce(studio_profiles.signup_source, excluded.signup_source);
end $$;

-- 관리자 확인: 이메일 인증된 계정이 studio_admins에 있어야 한다
create or replace function public.studio_is_admin_me()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users u join studio_admins a on a.email = lower(u.email)
                 where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;

-- 관리자: 수신 동의한 사람 목록 (보낼 때는 제목에 (광고), 수신거부 방법을 넣을 것)
create or replace function public.studio_admin_marketing()
returns table (email text, opted_at timestamptz, source jsonb)
language plpgsql security definer set search_path = public as $$
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  return query select u.email::text, p.marketing_at, p.signup_source
    from studio_profiles p join auth.users u on u.id = p.user_id
    where p.marketing_opt_in order by p.marketing_at desc;
end $$;

-- 관리자: 유입 경로별 가입·결제 고객 수
create or replace function public.studio_admin_sources()
returns table (source text, campaign text, signups bigint, paying bigint)
language plpgsql security definer set search_path = public as $$
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  return query select coalesce(p.signup_source->>'utm_source', p.signup_source->>'ref_host', '(direct)'),
      coalesce(p.signup_source->>'utm_campaign', ''), count(*),
      count(*) filter (where exists (select 1 from studio_payments s where s.user_id = p.user_id))
    from studio_profiles p group by 1, 2 order by 3 desc limit 200;
end $$;

revoke all on function public.studio_set_marketing(boolean), public.studio_set_source(jsonb), public.studio_is_admin_me(),
  public.studio_admin_marketing(), public.studio_admin_sources() from public, anon;
grant execute on function public.studio_set_marketing(boolean), public.studio_set_source(jsonb), public.studio_is_admin_me(),
  public.studio_admin_marketing(), public.studio_admin_sources() to authenticated;
