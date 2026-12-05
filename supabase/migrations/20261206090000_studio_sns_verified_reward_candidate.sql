-- Rhema SNS launch candidate. Applying this file does NOT enable the campaign.
-- Separate internal schema; customers can only call their own begin/submit/status RPCs.
create schema studio_sns_reward_private;
revoke all on schema studio_sns_reward_private from public, anon, authenticated, service_role;

create table studio_sns_reward_private.config (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  max_awards integer not null default 50 check (max_awards between 1 and 500)
);
insert into studio_sns_reward_private.config (singleton) values (true);

create table studio_sns_reward_private.reviewers (
  user_id uuid primary key references auth.users(id) on delete restrict
);

create table studio_sns_reward_private.claims (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  proof_code text not null unique,
  state text not null default 'draft'
    check (state in ('draft','pending','approved','rejected','expired')),
  post_key text,
  post_url text,
  created_at timestamptz not null default pg_catalog.now(),
  expires_at timestamptz not null default (pg_catalog.now() + interval '24 hours'),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewer_id uuid references auth.users(id) on delete restrict,
  check ((post_key is null) = (post_url is null)),
  check (state not in ('pending','approved','rejected') or submitted_at is not null),
  check (state not in ('approved','rejected') or
    (reviewer_id is not null and reviewed_at is not null and post_key is not null))
);

-- No cross-account reservations for unverified URLs (would allow claim squatting).
create unique index sns_reward_one_open_per_account
  on studio_sns_reward_private.claims(user_id) where state in ('draft','pending');
create unique index sns_reward_one_award_per_account
  on studio_sns_reward_private.claims(user_id) where state = 'approved';
create unique index sns_reward_one_award_per_post
  on studio_sns_reward_private.claims(post_key) where state = 'approved';
create index sns_reward_review_queue on studio_sns_reward_private.claims(submitted_at, id)
  where state = 'pending';
create index sns_reward_user_quota on studio_sns_reward_private.claims(user_id, created_at desc);

alter table studio_sns_reward_private.config enable row level security;
alter table studio_sns_reward_private.reviewers enable row level security;
alter table studio_sns_reward_private.claims enable row level security;
revoke all on all tables in schema studio_sns_reward_private from public, anon, authenticated, service_role;

-- No fetch, redirects, browser automation, or DNS. Store only recognized HTTPS post URLs.
-- Normalize to a shared provider + post ID independently of recognized URL aliases.
create function studio_sns_reward_private.parse_post(p_url text) returns text[]
language plpgsql immutable strict set search_path = '' as $$
declare m text[]; u text := pg_catalog.btrim(p_url);
begin
  if pg_catalog.length(u) > 350 or u ~ '[[:space:][:cntrl:]]' then return null; end if;
  m := pg_catalog.regexp_match(u, '^https://(?:www\.)?instagram\.com/(p|reel|reels|tv)/([A-Za-z0-9_-]{5,32})/?$');
  if m is not null then
    return array['ig:' || m[2], 'https://www.instagram.com/' ||
      case when m[1] = 'reels' then 'reel' else m[1] end || '/' || m[2] || '/'];
  end if;
  m := pg_catalog.regexp_match(u, '^https://(?:(?:www\.)?youtube\.com/(?:shorts/|watch\?v=)|youtu\.be/)([A-Za-z0-9_-]{11})$');
  if m is not null then return array['yt:' || m[1], 'https://www.youtube.com/watch?v=' || m[1]]; end if;
  m := pg_catalog.regexp_match(u, '^https://(?:www\.)?tiktok\.com/(@[A-Za-z0-9_.]{1,24})/video/([0-9]{15,25})/?$');
  if m is not null then return array['tt:' || m[2], 'https://www.tiktok.com/' || m[1] || '/video/' || m[2]]; end if;
  m := pg_catalog.regexp_match(u, '^https://(?:www\.)?threads\.(?:com|net)/(@[A-Za-z0-9_.]{1,30})/post/([A-Za-z0-9_-]{5,32})/?$');
  if m is not null then return array['th:' || m[2], 'https://www.threads.com/' || m[1] || '/post/' || m[2]]; end if;
  m := pg_catalog.regexp_match(u, '^https://(?:www\.)?(?:x|twitter)\.com/([A-Za-z0-9_]{1,15})/status/([0-9]{5,25})/?$');
  if m is not null then return array['x:' || m[2], 'https://x.com/' || m[1] || '/status/' || m[2]]; end if;
  return null;
end;
$$;
revoke all on function studio_sns_reward_private.parse_post(text) from public, anon, authenticated, service_role;

create function public.studio_sns_reward_begin() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r studio_sns_reward_private.claims%rowtype;
begin
  if v_uid is null then raise exception 'login_required' using errcode = '42501'; end if;
  if not exists(select 1 from studio_sns_reward_private.config where singleton and enabled) then
    return pg_catalog.jsonb_build_object('state','closed');
  end if;
  if not exists(select 1 from public.studio_profiles where user_id = v_uid) then
    return pg_catalog.jsonb_build_object('state','profile_required');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rhema:sns:' || v_uid::text, 0));
  update studio_sns_reward_private.claims set state = 'expired'
    where user_id = v_uid and ((state = 'draft' and expires_at <= pg_catalog.now())
      or (state = 'pending' and submitted_at <= pg_catalog.now() - interval '7 days'));
  select * into r from studio_sns_reward_private.claims
    where user_id = v_uid and state in ('approved','draft','pending')
    order by created_at desc limit 1;
  if not found then
    if (select count(*) from studio_sns_reward_private.claims where user_id = v_uid
        and created_at > pg_catalog.now() - interval '7 days') >= 5 then
      return pg_catalog.jsonb_build_object('state','try_later');
    end if;
    insert into studio_sns_reward_private.claims(user_id, proof_code)
      values(v_uid, 'RHEMA-' || pg_catalog.upper(pg_catalog.left(pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-',''),20)))
      returning * into r;
  end if;
  return pg_catalog.jsonb_build_object('state',r.state,'claimId',r.id,
    'proofCode',case when r.state = 'draft' then r.proof_code else null end,
    'expiresAt',r.expires_at,'credits',case when r.state = 'approved' then 10 else null end);
end;
$$;

create function public.studio_sns_reward_submit(p_claim uuid, p_url text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r studio_sns_reward_private.claims%rowtype; parsed text[];
begin
  if v_uid is null then raise exception 'login_required' using errcode = '42501'; end if;
  if not exists(select 1 from studio_sns_reward_private.config where singleton and enabled) then
    return pg_catalog.jsonb_build_object('state','closed');
  end if;
  parsed := studio_sns_reward_private.parse_post(p_url);
  if parsed is null then return pg_catalog.jsonb_build_object('state','invalid_post_url'); end if;
  select * into r from studio_sns_reward_private.claims where id = p_claim and user_id = v_uid for update;
  if not found then return pg_catalog.jsonb_build_object('state','claim_not_available'); end if;
  if r.state = 'pending' and r.post_key = parsed[1] then
    return pg_catalog.jsonb_build_object('state','pending');
  end if;
  if r.state <> 'draft' or r.expires_at <= pg_catalog.now() then
    return pg_catalog.jsonb_build_object('state','claim_not_available');
  end if;
  update studio_sns_reward_private.claims set state = 'pending',
    post_key = parsed[1], post_url = parsed[2], submitted_at = pg_catalog.now() where id = r.id;
  return pg_catalog.jsonb_build_object('state','pending');
end;
$$;

create function public.studio_sns_reward_status(p_claim uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r studio_sns_reward_private.claims%rowtype;
begin
  if v_uid is null then raise exception 'login_required' using errcode = '42501'; end if;
  select * into r from studio_sns_reward_private.claims where id = p_claim and user_id = v_uid;
  if not found then return pg_catalog.jsonb_build_object('state','claim_not_available'); end if;
  return pg_catalog.jsonb_build_object('state',case when (r.state = 'draft' and r.expires_at <= pg_catalog.now())
     or (r.state = 'pending' and r.submitted_at <= pg_catalog.now() - interval '7 days')
    then 'expired' else r.state end,
    'credits',case when r.state = 'approved' then 10 else null end);
end;
$$;

-- Internal tool only. Trusted staff visually verify platform publication and disclosure,
-- not an anonymous URL or a client assertion. No access to other customer fields.
create function public.studio_sns_reward_queue(p_reviewer uuid, p_limit integer default 30) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from studio_sns_reward_private.reviewers where user_id = p_reviewer) then
    raise exception 'reviewer_required' using errcode = '42501';
  end if;
  return coalesce(
    (select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(q)) from (
       select id, proof_code, post_url, created_at, submitted_at, expires_at
       from studio_sns_reward_private.claims where state = 'pending' and user_id <> p_reviewer
         and submitted_at > pg_catalog.now() - interval '7 days'
       order by submitted_at, id limit greatest(1, least(coalesce(p_limit, 30), 50))
     ) q), '[]'::jsonb);
end;
$$;

-- Service credential is server-only; caller must independently authenticate the staff UID/MFA.
-- The exact proof code is mandatory only for approval. Client RPCs cannot call this RPC.
create function public.studio_sns_reward_moderate(p_claim uuid, p_reviewer uuid, p_approve boolean, p_observed_code text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r studio_sns_reward_private.claims%rowtype; f studio_sns_reward_private.config%rowtype; b integer;
begin
  if not exists(select 1 from studio_sns_reward_private.reviewers where user_id = p_reviewer) then
    raise exception 'reviewer_required' using errcode = '42501';
  end if;
  -- All awards share the config lock to serialize the cap and duplicate-post check.
  select * into f from studio_sns_reward_private.config where singleton for update;
  select * into r from studio_sns_reward_private.claims where id = p_claim for update;
  if not found or r.user_id = p_reviewer then return pg_catalog.jsonb_build_object('state','claim_not_available'); end if;
  if r.state = 'approved' or r.state = 'rejected' then
    return pg_catalog.jsonb_build_object('state',r.state,'already',true);
  end if;
  if r.state <> 'pending' or r.submitted_at <= pg_catalog.now() - interval '7 days' then
    return pg_catalog.jsonb_build_object('state','claim_not_available');
  end if;
  if p_approve is false then
    update studio_sns_reward_private.claims set state = 'rejected', reviewed_at = pg_catalog.now(), reviewer_id = p_reviewer where id = r.id;
    return pg_catalog.jsonb_build_object('state','rejected');
  end if;
  if p_approve is null or p_observed_code is distinct from r.proof_code then
    return pg_catalog.jsonb_build_object('state','proof_required');
  end if;
  if f.enabled is distinct from true or (select count(*) from studio_sns_reward_private.claims where state='approved') >= f.max_awards then
    return pg_catalog.jsonb_build_object('state','closed');
  end if;
  if exists(select 1 from studio_sns_reward_private.claims where state = 'approved'
      and (user_id = r.user_id or post_key = r.post_key)) then
    return pg_catalog.jsonb_build_object('state','duplicate_claim');
  end if;
  -- Credit, audit ledger and award state commit together, or none commit.
  update public.studio_profiles set credits = credits + 10 where user_id = r.user_id returning credits into b;
  if not found then return pg_catalog.jsonb_build_object('state','profile_required'); end if;
  insert into public.studio_ledger(user_id,delta,balance,reason,ref)
    values(r.user_id,10,b,'sns_verified_post','sns:' || r.id::text);
  update studio_sns_reward_private.claims set state='approved', reviewed_at=pg_catalog.now(), reviewer_id=p_reviewer where id=r.id;
  return pg_catalog.jsonb_build_object('state','approved','credits',10);
end;
$$;

revoke all on function public.studio_sns_reward_begin(), public.studio_sns_reward_submit(uuid,text),
  public.studio_sns_reward_status(uuid) from public, anon, authenticated, service_role;
grant execute on function public.studio_sns_reward_begin(), public.studio_sns_reward_submit(uuid,text),
  public.studio_sns_reward_status(uuid) to authenticated;
revoke all on function public.studio_sns_reward_queue(uuid,integer),
  public.studio_sns_reward_moderate(uuid,uuid,boolean,text) from public, anon, authenticated, service_role;
grant execute on function public.studio_sns_reward_queue(uuid,integer),
  public.studio_sns_reward_moderate(uuid,uuid,boolean,text) to service_role;
