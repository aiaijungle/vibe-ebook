-- Owner console aggregates only. Keep project data and identifiers private.
begin;
create or replace function public.studio_owner_funnel(p_days integer default 7)
returns jsonb language sql stable security invoker set search_path = '' as $$
with bounds as (
  select case when p_days in (1,7,30) then p_days else 7 end as days
), cutoff as (
  select now()-make_interval(days => days) as start_at, days from bounds
), cohort as (
  select p.user_id, p.created_at from public.studio_profiles p, cutoff c where p.created_at >= c.start_at and p.created_at <= now()
), attributed as (
  select case
    when lower(p.signup_source->>'utm_source') in ('google','youtube','instagram','facebook','threads','tiktok','aibible','aihunter','linkedin') then lower(p.signup_source->>'utm_source')
    when coalesce(nullif(p.signup_source->>'utm_source',''), nullif(p.signup_source->>'ref_host','')) is null then '(direct/unknown)'
    else '(other)'
  end as source,
         count(*) as signups
  from public.studio_profiles p join cohort c using (user_id) group by 1 order by 2 desc, 1 limit 10
)
select jsonb_build_object(
  'days', (select days from cutoff),
  'as_of', now(),
  'signups', (select count(*) from cohort),
  'free_credit_recipients', (select count(*) from cohort c where exists (
    select 1 from public.studio_ledger l where l.user_id=c.user_id and l.delta>0 and l.reason='signup_bonus' and l.created_at>=c.created_at and l.created_at<=now()
  )),
  'first_video_users', (select count(*) from cohort c where exists (
    select 1 from public.studio_jobs j where j.user_id=c.user_id and j.kind='video' and j.status='COMPLETED' and j.created_at>=c.created_at and j.created_at<=now()
  )),
  'video_submissions', (select count(*) from public.studio_jobs j, cutoff c where j.kind='video' and j.created_at>=c.start_at and j.created_at<=now()),
  'video_successes', (select count(*) from public.studio_jobs j, cutoff c where j.kind='video' and j.status='COMPLETED' and j.created_at>=c.start_at and j.created_at<=now()),
  'signup_hours_kst', (select jsonb_agg(n order by hour) from (select h.hour,count(c.user_id) n from generate_series(0,23) as h(hour) left join cohort c on extract(hour from c.created_at at time zone 'Asia/Seoul')=h.hour group by h.hour) t),
  'sources', (select coalesce(jsonb_agg(to_jsonb(a) order by a.signups desc,a.source),'[]'::jsonb) from attributed),
  'visits', null, 'country', null, 'age', null, 'live_payments', null, 'refunds', null, 'cost', null
);
$$;
revoke execute on function public.studio_owner_funnel(integer) from public, anon, authenticated;
grant execute on function public.studio_owner_funnel(integer) to service_role;

-- Old attribution counts recorded statuses only; do not present this as live revenue.
create or replace function public.studio_admin_sources()
returns table(source text, campaign text, signups bigint, paying bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.studio_is_admin_me() then raise exception 'forbidden'; end if;
  return query select coalesce(p.signup_source->>'utm_source',p.signup_source->>'ref_host','(direct)'),
      coalesce(p.signup_source->>'utm_campaign',''),count(*),
      count(*) filter (where exists (
        select 1 from public.studio_payments s where s.user_id=p.user_id and s.status='COMPLETED' and s.completed_at is not null
      ))
    from public.studio_profiles p group by 1,2 order by 3 desc limit 200;
end;
$$;
revoke execute on function public.studio_admin_sources() from public, anon;
grant execute on function public.studio_admin_sources() to authenticated;
commit;
