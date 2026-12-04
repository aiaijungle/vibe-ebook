-- 선물 테이블 외래키 인덱스 (작업 삭제·회원 삭제 때 전체 검색 방지)
create index if not exists studio_gifts_job_idx on public.studio_gifts(job_id);
create index if not exists studio_gifts_redeemed_by_idx on public.studio_gifts(redeemed_by);
