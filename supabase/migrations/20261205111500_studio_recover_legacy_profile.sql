-- Repair only the explicitly selected, existing account authenticated at the Studio edge.
-- Never updates an existing profile or writes to credits ledger/payment tables.
begin;
create or replace function public.studio_recover_legacy_profile(p_user uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.studio_profiles (user_id,credits,created_at)
  select u.id,0,u.created_at from auth.users u
  where u.id=p_user and u.email_confirmed_at is not null
    and u.created_at < timestamptz '2026-12-06 00:00:00+09'
  on conflict (user_id) do nothing;
  return exists (select 1 from public.studio_profiles p where p.user_id=p_user);
end;
$$;
revoke all on function public.studio_recover_legacy_profile(uuid) from public, anon, authenticated;
grant execute on function public.studio_recover_legacy_profile(uuid) to service_role;
commit;
