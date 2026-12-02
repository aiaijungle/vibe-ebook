-- 바이브 스튜디오 보안 점검 (2026-12-02)
-- 1) Supabase 기본 권한 중 API로는 못 쓰지만 불필요한 권한 제거 (TRUNCATE는 RLS를 우회하므로 특히)
revoke truncate, trigger, references on
  public.studio_profiles, public.studio_ledger, public.studio_jobs, public.studio_characters, public.studio_payments,
  public.studio_boards, public.studio_api_keys, public.studio_subscriptions, public.studio_admins, public.studio_settings
  from anon, authenticated;
-- 2) API 키 해시는 사용자에게도 보이지 않게: 표 단위 SELECT를 빼고 필요한 열만 허용
revoke select on public.studio_api_keys from authenticated;
grant select (id, name, prefix, created_at, last_used_at, revoked_at) on public.studio_api_keys to authenticated;
