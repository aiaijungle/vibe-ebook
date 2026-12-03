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

-- 3) 환불로 회수된 결제는 웹훅·확인 요청이 다시 와도 다시 지급하지 않는다 (REFUNDED → COMPLETED 금지).
--    첫 결제 보너스도 환불된 결제를 '이미 결제한 것'으로 세어, 환불 후 재결제로 보너스를 또 받지 못하게 한다.
create or replace function public.studio_complete_payment(p_order text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_credits integer; v_balance integer; v_pct integer; v_done integer;
        v_referrer uuid; v_rpct integer; v_cap integer; v_month integer; v_reward integer;
begin
  update studio_payments set status = 'COMPLETED', completed_at = now()
    where order_id = p_order and status not in ('COMPLETED', 'REFUNDED')
    returning user_id, credits into v_user, v_credits;
  if v_user is null then return null; end if;
  v_balance := studio_grant(v_user, v_credits, 'purchase', p_order);
  select count(*) into v_done from studio_payments where user_id = v_user and status in ('COMPLETED', 'REFUNDED');
  if v_done = 1 then
    select coalesce(nullif(value, '')::integer, 0) into v_pct from studio_settings where key = 'first_bonus_pct';
    if coalesce(v_pct, 0) > 0 then
      v_balance := studio_grant(v_user, ceil(v_credits * v_pct / 100.0)::integer, 'first_bonus', p_order || ':bonus');
    end if;
    select referrer into v_referrer from studio_referrals where referee = v_user and rewarded_at is null;
    if v_referrer is not null then
      select coalesce(nullif(value, '')::integer, 0) into v_rpct from studio_settings where key = 'ref_reward_pct';
      select coalesce(nullif(value, '')::integer, 0) into v_cap from studio_settings where key = 'ref_monthly_cap';
      select count(*) into v_month from studio_referrals
        where referrer = v_referrer and rewarded_at >= date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
      if coalesce(v_rpct, 0) > 0 and v_month < coalesce(v_cap, 0) then
        v_reward := ceil(v_credits * v_rpct / 100.0)::integer;
        perform studio_grant(v_referrer, v_reward, 'ref_reward', p_order || ':ref');
        update studio_referrals set rewarded_at = now(), reward_credits = v_reward where referee = v_user;
      end if;
    end if;
  end if;
  return v_balance;
end $$;
revoke all on function public.studio_complete_payment(text) from public, anon, authenticated;
