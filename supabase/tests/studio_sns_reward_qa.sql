\set ON_ERROR_STOP 1
-- Empty DISPOSABLE PostgreSQL database only. All fixture data rolls back.
-- Example: psql postgresql:///rhema_sns_reward_qa -f supabase/tests/studio_sns_reward_qa.sql
begin;
do $$
begin
  if current_database() !~ '_sns_reward_qa$' or
     to_regclass('public.studio_profiles') is not null or
     to_regnamespace('studio_sns_reward_private') is not null then
    raise exception 'Use a disposable blank *_sns_reward_qa database only';
  end if;
end $$;

create role anon;
create role authenticated;
create role service_role;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.studio_profiles(user_id uuid primary key, credits integer not null);
create table public.studio_ledger(user_id uuid, delta integer, balance integer, reason text, ref text);
\ir ../migrations/20261206090000_studio_sns_verified_reward_candidate.sql

insert into auth.users(id) values
 ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'),
 ('00000000-0000-4000-8000-000000000003'), ('00000000-0000-4000-8000-000000000009');
insert into studio_profiles values
 ('00000000-0000-4000-8000-000000000001', 20), ('00000000-0000-4000-8000-000000000002', 7),
 ('00000000-0000-4000-8000-000000000003', 18);
insert into studio_sns_reward_private.reviewers values ('00000000-0000-4000-8000-000000000009');
create temporary table qa_claims (at_user integer primary key, claim_id uuid, proof text);
grant all on qa_claims to authenticated, service_role;

do $$
declare bad text; a text[];
begin
  if has_function_privilege('anon','public.studio_sns_reward_begin()','execute') or
     has_function_privilege('authenticated','public.studio_sns_reward_moderate(uuid,uuid,boolean,text)','execute') or
     has_schema_privilege('authenticated','studio_sns_reward_private','usage') then
    raise exception 'public/customer privilege leak';
  end if;
  foreach bad in array array[
    'http://www.instagram.com/p/A1bCd_9/', 'https://localhost/reel/A1bCd_9',
    'https://instagram.com.evil.example/p/A1bCd_9', 'https://instagram.com@evil.example/p/A1bCd_9',
    'https://www.instagram.com:443/p/A1bCd_9', 'https://instagram.com/p/A1bCd_9?redirect=test',
    'https://t.co/example', 'https://www.youtube.com/watch?v=AbC0123Xd_z&extra=ignored'
  ] loop
    if studio_sns_reward_private.parse_post(bad) is not null then raise exception 'unsafe shape accepted: %',bad; end if;
  end loop;
  a := studio_sns_reward_private.parse_post('https://www.instagram.com/reel/A1bCd_9/');
  if a[1] is distinct from 'ig:A1bCd_9' or
     (studio_sns_reward_private.parse_post('https://instagram.com/p/A1bCd_9'))[1] is distinct from a[1] then
    raise exception 'Instagram canonical duplicate differs';
  end if;
  if (studio_sns_reward_private.parse_post('https://youtu.be/AbC0123Xd_z'))[1] is distinct from
    (studio_sns_reward_private.parse_post('https://www.youtube.com/watch?v=AbC0123Xd_z'))[1] then
    raise exception 'YouTube canonical duplicate differs';
  end if;
end $$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$begin
  if studio_sns_reward_begin()->>'state' is distinct from 'closed' then raise exception 'default was not closed'; end if;
end $$;
reset role;
update studio_sns_reward_private.config set enabled=true, max_awards=1 where singleton;

set local role authenticated;
do $$
declare a jsonb; a2 jsonb; id uuid;
begin
  a:=studio_sns_reward_begin(); a2:=studio_sns_reward_begin(); id:=(a->>'claimId')::uuid;
  if a->>'state' is distinct from 'draft' or a->>'proofCode' is null or id is null
      or a2->>'claimId' is distinct from a->>'claimId' then raise exception 'draft idempotency failed'; end if;
  insert into qa_claims values(1,id,a->>'proofCode');
  if studio_sns_reward_submit(id,'https://bad.example/p/1')->>'state' is distinct from 'invalid_post_url' then raise exception 'invalid URL accepted'; end if;
  if studio_sns_reward_submit(id,'https://www.instagram.com/reel/A1bCd_9/') ->>'state' is distinct from 'pending'
      or studio_sns_reward_submit(id,'https://instagram.com/p/A1bCd_9')->>'state' is distinct from 'pending' then
    raise exception 'submit/alias repeat failed';
  end if;
end $$;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
do $$
declare a jsonb; id uuid; other uuid;
begin
  select claim_id into other from qa_claims where at_user=1;
  if studio_sns_reward_status(other)->>'state' is distinct from 'claim_not_available' or
     studio_sns_reward_submit(other,'https://instagram.com/p/A1bCd_9')->>'state' is distinct from 'claim_not_available' then
    raise exception 'cross-account access';
  end if;
  a:=studio_sns_reward_begin();id:=(a->>'claimId')::uuid;
  insert into qa_claims values(2,id,a->>'proofCode');
  if studio_sns_reward_submit(id,'https://instagram.com/p/A1bCd_9')->>'state' is distinct from 'pending' then
    raise exception 'a pending claim reserved the post';
  end if;
end $$;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000003';
do $$
declare a jsonb; id uuid;
begin
  a:=studio_sns_reward_begin();id:=(a->>'claimId')::uuid;
  insert into qa_claims values(3,id,a->>'proofCode');
  if studio_sns_reward_submit(id,'https://x.com/example/status/1234567890')->>'state' is distinct from 'pending' then
    raise exception 'second post not pending';
  end if;
end $$;
reset role;

-- Force audit failure and verify the whole attempted grant rolls back.
alter table public.studio_ledger add constraint qa_no_reward check (delta <= 0);
set local role service_role;
do $$
declare a record; reviewer uuid := '00000000-0000-4000-8000-000000000009';
begin
  select * into a from qa_claims where at_user=1;
  begin
    perform studio_sns_reward_moderate(a.claim_id,reviewer,true,a.proof);
    raise exception 'reward unexpectedly succeeded';
  exception when check_violation then
    null;
  end;
end $$;
reset role;
do $$begin
  if (select credits from studio_profiles where user_id='00000000-0000-4000-8000-000000000001') is distinct from 20
    or (select count(*) from studio_sns_reward_private.claims where state='approved') <> 0 then
    raise exception 'failed award did not roll back';
  end if;
end $$;
alter table public.studio_ledger drop constraint qa_no_reward;
set local role service_role;
do $$
declare a record; b record; c record; reviewer uuid := '00000000-0000-4000-8000-000000000009';
begin
  select * into a from qa_claims where at_user=1;
  select * into b from qa_claims where at_user=2;
  select * into c from qa_claims where at_user=3;
  begin
    perform studio_sns_reward_moderate(a.claim_id,'00000000-0000-4000-8000-000000000002',true,a.proof);
    raise exception 'unlisted reviewer unexpectedly authorized';
  exception when insufficient_privilege then null;
  end;
  if studio_sns_reward_moderate(a.claim_id,reviewer,true,b.proof)->>'state' is distinct from 'proof_required' then
    raise exception 'wrong observed proof accepted';
  end if;
  if studio_sns_reward_moderate(a.claim_id,reviewer,true,a.proof)->>'state' is distinct from 'approved'
      or studio_sns_reward_moderate(a.claim_id,reviewer,true,a.proof)->>'already' is distinct from 'true' then
    raise exception 'first award or replay failed';
  end if;
  if studio_sns_reward_moderate(c.claim_id,reviewer,true,c.proof)->>'state' is distinct from 'closed' then
    raise exception 'award cap failed';
  end if;
end $$;
reset role;
update studio_sns_reward_private.config set max_awards=50 where singleton;
set local role service_role;
do $$
declare b record;
begin
  select * into b from qa_claims where at_user=2;
  if studio_sns_reward_moderate(b.claim_id,'00000000-0000-4000-8000-000000000009',true,b.proof)->>'state' is distinct from 'duplicate_claim' then
    raise exception 'canonical URL paid across multiple accounts';
  end if;
end $$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$begin
  if studio_sns_reward_begin()->>'state' is distinct from 'approved' then raise exception 'repeat award possible'; end if;
end $$;
reset role;
do $$begin
  if (select count(*) from studio_ledger where reason='sns_verified_post' and delta=10 and balance=30) <> 1
    or (select count(*) from studio_ledger) <> 1
    or (select credits from studio_profiles where user_id='00000000-0000-4000-8000-000000000001') is distinct from 30
    or (select credits from studio_profiles where user_id='00000000-0000-4000-8000-000000000002') is distinct from 7
    or (select credits from studio_profiles where user_id='00000000-0000-4000-8000-000000000003') is distinct from 18 then
    raise exception 'award balance/ledger mismatch';
  end if;
end $$;
rollback;
\echo 'SNS verified reward disposable fixture PASS'
