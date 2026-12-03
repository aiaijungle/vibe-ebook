-- 출시 전 보안 강화 (2026-12-03)
-- 1) 환불·지불 거절(차지백) 때 지급한 크레딧을 회수한다. 결제 1건당 한 번만, 잔액 안에서.
--    첫 결제 보너스도 함께 회수한다. 이미 써 버린 만큼은 0 아래로 내리지 않는다(기록은 남긴다).
create or replace function public.studio_revoke_payment(p_order text, p_reason text default 'refund')
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer; v_bonus integer; v_take integer; v_balance integer;
begin
  update studio_payments set status = 'REFUNDED'
    where order_id = p_order and status = 'COMPLETED'
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  select coalesce(sum(delta), 0) into v_bonus from studio_ledger
    where user_id = v_user and reason = 'first_bonus' and ref = p_order || ':bonus';
  insert into studio_profiles(user_id) values (v_user) on conflict do nothing;
  select credits into v_balance from studio_profiles where user_id = v_user for update;
  v_take := least(v_balance, v_credits + v_bonus);
  update studio_profiles set credits = credits - v_take where user_id = v_user returning credits into v_balance;
  insert into studio_ledger(user_id, delta, balance, reason, ref)
    values (v_user, -v_take, v_balance, 'refund_revoke', left(p_order || ':' || coalesce(p_reason, 'refund'), 200));
  return v_balance;
end $$;
revoke all on function public.studio_revoke_payment(text, text) from public, anon, authenticated;

-- 2) 결과물 저장소: 이미지·영상·오디오만 (HTML·스크립트 파일이 공개 주소로 올라가는 것을 막는다)
update storage.buckets set allowed_mime_types = array[
  'image/png','image/jpeg','image/webp','image/gif',
  'video/mp4','video/webm','video/quicktime',
  'audio/mpeg','audio/wav','audio/x-wav','audio/ogg','audio/mp4'
] where id = 'studio-outputs';
