-- Staging only: preserve the per-job privacy intent across flag changes.
alter table public.studio_jobs
  add column private_result boolean not null default false;
comment on column public.studio_jobs.private_result is
  'True for a private customer result; must only be assigned by the trusted Studio service.';
