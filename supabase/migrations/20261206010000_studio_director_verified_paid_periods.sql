-- Candidate only: no legacy backfill. Existing payments do not carry definitive signed-settlement provenance.
-- Ingestion must be deployed and verified separately: only a verified live provider
-- subscription settlement (not approval, checkout, or a sandbox event) may insert a row.
-- Match the exact provider payment, subscription, user, and plan after independent
-- event validation/re-query. Record the actual paid interval, not simply next billing.
-- Verified refunds (including partial), reversals and disputes must revoke the proof.
-- Events must be processed idempotently and a late settlement must not restore revoked proof.
create table public.studio_verified_subscription_periods (
  provider text not null check (provider in ('paypal','stripe')),
  subscription_id text not null,
  payment_order_id text not null,
  provider_event_id text not null,
  paid_from timestamptz not null,
  paid_through timestamptz not null,
  verified_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (provider, payment_order_id),
  unique (provider, provider_event_id),
  check (paid_from < paid_through)
);
alter table public.studio_verified_subscription_periods enable row level security;
revoke all on table public.studio_verified_subscription_periods from public, anon, authenticated;
grant select, insert, update on table public.studio_verified_subscription_periods to service_role;

create function public.studio_has_paid_director_subscription(p_user uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.studio_subscriptions s
    join public.studio_verified_subscription_periods v
      on v.provider=s.provider and v.subscription_id=s.subscription_id
    join public.studio_payments p
      on p.provider=v.provider and p.order_id=v.payment_order_id
     and p.user_id=s.user_id and p.package_id=s.plan_id
    where s.user_id=p_user and s.status='active'
      and p.status='COMPLETED' and p.completed_at is not null
      and p.completed_at <= statement_timestamp()
      and v.revoked_at is null and v.verified_at <= statement_timestamp()
      and v.paid_from <= statement_timestamp() and v.paid_through > statement_timestamp()
      and s.current_period_end=v.paid_through
  );
$$;
revoke all on function public.studio_has_paid_director_subscription(uuid) from public, anon, authenticated;
grant execute on function public.studio_has_paid_director_subscription(uuid) to service_role;
