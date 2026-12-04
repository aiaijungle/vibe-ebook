-- 결과물 자랑 페이지: 만든 사람이 켠 작업만 공개 주소(#/s/<share_id>)로 볼 수 있다.
-- 공개되는 것: 결과물 주소·종류·모델·(원하면) 프롬프트·조회수. 만든 사람의 이메일·아이디는 절대 내보내지 않는다.
alter table public.studio_jobs add column if not exists share_id text unique;
alter table public.studio_jobs add column if not exists shared_at timestamptz;
alter table public.studio_jobs add column if not exists share_prompt boolean not null default false;
alter table public.studio_jobs add column if not exists share_views integer not null default 0;
alter table public.studio_jobs add column if not exists share_ref text;   -- 공유한 사람의 초대 코드 (가입 연결용)

-- 켜기/끄기. 본인 작업, 완료된 이미지·영상만. 다시 켜면 같은 주소를 쓴다
create or replace function public.studio_share_job(p_job uuid, p_on boolean, p_prompt boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j studio_jobs%rowtype; v_id text; v_ref text;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'login_required'); end if;
  select * into j from studio_jobs where id = p_job and user_id = auth.uid() and deleted_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if j.status <> 'COMPLETED' or j.output is null or coalesce(j.output->>'type', '') not in ('image', 'video') then
    return jsonb_build_object('ok', false, 'reason', 'not_shareable');
  end if;
  if not p_on then
    update studio_jobs set shared_at = null where id = j.id;
    return jsonb_build_object('ok', true, 'on', false, 'share_id', j.share_id);
  end if;
  v_id := j.share_id;
  while v_id is null loop
    v_id := substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 10);
    if exists (select 1 from studio_jobs where share_id = v_id) then v_id := null; end if;
  end loop;
  select ref_code into v_ref from studio_profiles where user_id = auth.uid();
  update studio_jobs set share_id = v_id, shared_at = coalesce(shared_at, now()), share_prompt = coalesce(p_prompt, false), share_ref = v_ref
    where id = j.id;
  return jsonb_build_object('ok', true, 'on', true, 'share_id', v_id, 'prompt', coalesce(p_prompt, false));
end $$;

-- 누구나(로그인 없이) 공개된 결과물 하나를 본다. 볼 때마다 조회수 +1
create or replace function public.studio_share_get(p_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j studio_jobs%rowtype;
begin
  if p_id is null or p_id !~ '^[A-Za-z0-9]{10}$' then return jsonb_build_object('ok', false); end if;
  update studio_jobs set share_views = share_views + 1
    where share_id = p_id and shared_at is not null and deleted_at is null and status = 'COMPLETED'
    returning * into j;
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'kind', j.output->>'type', 'url', j.output->>'url', 'model', j.model,
    'prompt', case when j.share_prompt then left(coalesce(j.input->>'prompt', j.input->>'text', ''), 600) else null end,
    'aspect', j.input->>'aspect', 'duration', j.input->>'duration', 'views', j.share_views, 'ref', j.share_ref,
    'created_at', j.created_at, 'mine', j.user_id = auth.uid());
end $$;

revoke all on function public.studio_share_job(uuid, boolean, boolean) from public, anon;
grant execute on function public.studio_share_job(uuid, boolean, boolean) to authenticated;
revoke all on function public.studio_share_get(text) from public;
grant execute on function public.studio_share_get(text) to anon, authenticated;
