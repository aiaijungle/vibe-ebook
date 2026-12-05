-- Candidate: only a signature-verifying provider handler may call these server-only RPCs.
-- Separate refund tombstones preserve refund-before-settlement ordering without granting access.
create table public.studio_paypal_director_revocations (
  payment_order_id text primary key check (payment_order_id ~ '^pp:[A-Z0-9]{8,40}$'),
  provider_event_id text not null unique check (length(provider_event_id) between 8 and 120),
  revoked_at timestamptz not null default now()
);
alter table public.studio_paypal_director_revocations enable row level security;
revoke all on table public.studio_paypal_director_revocations from public, anon, authenticated, service_role;

create function public.studio_paypal_record_director_period(
  p_payment_order_id text, p_event_id text, p_subscription_id text, p_user uuid,
  p_plan_id text, p_paid_from timestamptz, p_paid_through timestamptz
) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if p_payment_order_id is null or p_payment_order_id !~ '^pp:[A-Z0-9]{8,40}$'
     or p_subscription_id is null or p_subscription_id !~ '^I-[A-Z0-9]{6,40}$'
     or p_event_id is null or length(p_event_id) not between 8 and 120
     or p_paid_from is null or p_paid_through is null
     or p_paid_from > statement_timestamp()
     or p_paid_through <= statement_timestamp()
     or p_paid_through <= p_paid_from
     or p_paid_through - p_paid_from > interval '32 days' then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('director-paypal:' || p_payment_order_id, 0));
  if exists (select 1 from public.studio_paypal_director_revocations where payment_order_id=p_payment_order_id)
     or not exists (
       select 1 from public.studio_subscriptions s
       join public.studio_payments p on p.user_id=s.user_id and p.provider=s.provider and p.package_id=s.plan_id
       where s.user_id=p_user and s.provider='paypal' and s.status='active'
         and s.subscription_id=p_subscription_id and s.plan_id=p_plan_id and s.current_period_end=p_paid_through
         and p.order_id=p_payment_order_id and p.status='COMPLETED'
         and p.completed_at is not null and p.completed_at <= statement_timestamp()
     ) then return false;
  end if;
  insert into public.studio_verified_subscription_periods(provider,subscription_id,payment_order_id,provider_event_id,paid_from,paid_through)
    values ('paypal',p_subscription_id,p_payment_order_id,p_event_id,p_paid_from,p_paid_through)
    on conflict do nothing;
  return exists (
    select 1 from public.studio_verified_subscription_periods
     where provider='paypal' and payment_order_id=p_payment_order_id and subscription_id=p_subscription_id
       and paid_from=p_paid_from and paid_through=p_paid_through and revoked_at is null
  );
end;
$$;

create function public.studio_paypal_revoke_director_period(p_payment_order_id text, p_event_id text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if p_payment_order_id is null or p_payment_order_id !~ '^pp:[A-Z0-9]{8,40}$'
     or p_event_id is null or length(p_event_id) not between 8 and 120 then return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('director-paypal:' || p_payment_order_id, 0));
  insert into public.studio_paypal_director_revocations(payment_order_id,provider_event_id)
    values (p_payment_order_id,p_event_id) on conflict do nothing;
  if not exists (select 1 from public.studio_paypal_director_revocations where payment_order_id=p_payment_order_id) then return false; end if;
  update public.studio_verified_subscription_periods
     set revoked_at=coalesce(revoked_at,statement_timestamp())
     where provider='paypal' and payment_order_id=p_payment_order_id;
  return true;
end;
$$;

revoke all on function public.studio_paypal_record_director_period(text,text,text,uuid,text,timestamptz,timestamptz) from public, anon, authenticated;
revoke all on function public.studio_paypal_revoke_director_period(text,text) from public, anon, authenticated;
grant execute on function public.studio_paypal_record_director_period(text,text,text,uuid,text,timestamptz,timestamptz) to service_role;
grant execute on function public.studio_paypal_revoke_director_period(text,text) to service_role;
