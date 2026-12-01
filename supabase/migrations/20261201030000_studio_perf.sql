-- 바이브 스튜디오: Supabase 성능 점검 권고 반영
-- 1) RLS 정책의 auth.uid()를 (select auth.uid())로 감싸 행마다 다시 계산하지 않게 한다
-- 2) 외래키 user_id 인덱스 추가
alter policy studio_profiles_own on public.studio_profiles using (user_id = (select auth.uid()));
alter policy studio_ledger_own on public.studio_ledger using (user_id = (select auth.uid()));
alter policy studio_jobs_own on public.studio_jobs using (user_id = (select auth.uid()));
alter policy studio_payments_own on public.studio_payments using (user_id = (select auth.uid()));
alter policy studio_subscriptions_own on public.studio_subscriptions using (user_id = (select auth.uid()));
alter policy studio_api_keys_own on public.studio_api_keys using (user_id = (select auth.uid()));
alter policy studio_characters_own on public.studio_characters using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter policy studio_boards_own on public.studio_boards using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create index if not exists studio_payments_user_idx on public.studio_payments(user_id, created_at desc);
create index if not exists studio_subscriptions_user_idx on public.studio_subscriptions(user_id, created_at desc);

-- 익명 사용자 기본 권한 제거 (RLS로 이미 막혀 있지만 이중 방어)
revoke all on public.studio_characters, public.studio_boards from anon;
