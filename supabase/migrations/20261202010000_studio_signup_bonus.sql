-- 가입 보너스 50 → 20 크레딧 (무료 크레딧 악용 비용 축소, 2026-12-02)
create or replace function public.studio_on_signup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into studio_profiles(user_id, credits) values (new.id, 20) on conflict do nothing;
    if found then
      insert into studio_ledger(user_id, delta, balance, reason) values (new.id, 20, 20, 'signup_bonus');
    end if;
  exception when others then
    raise warning 'studio_on_signup failed: %', sqlerrm;
  end;
  return new;
end $$;
revoke all on function public.studio_on_signup() from public, anon, authenticated;
