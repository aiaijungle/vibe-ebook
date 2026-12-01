-- 바이브 스튜디오 v3: 결제 설정 저장소 (PayPal 상품·플랜·웹훅 ID). 서버만 읽고 쓴다.
create table if not exists public.studio_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.studio_settings enable row level security;
revoke all on public.studio_settings from anon, authenticated;
