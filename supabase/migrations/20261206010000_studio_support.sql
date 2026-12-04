-- 고객 문의(CX) — 문의를 데이터로 쌓고, 그 데이터(지식베이스 + 내 작업·결제 기록)로 AI가 먼저 답한다.
-- 원칙
--   · 사용자는 자기 문의만 본다. AI 초안·내부 메모(internal)는 사용자에게 보이지 않는다.
--   · AI는 글만 쓴다. 크레딧·결제·계정은 바꾸지 못한다 (사람 승인 필요).
--   · 돈(환불·결제 취소)·법률·안전·계정 삭제는 항상 사람에게 넘긴다.

-- 1) 문의
create table if not exists public.studio_tickets (
  id uuid primary key default gen_random_uuid(),
  no bigint generated always as identity unique,            -- 사람이 부르는 번호 (#12)
  user_id uuid not null references auth.users(id) on delete cascade,
  lang text not null default 'ko' check (lang in ('ko','en','ja','zh','es')),
  category text not null default 'other' check (category in
    ('generation','billing','refund','account','gift','share','api','bug','feedback','safety','other')),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'open' check (status in
    ('open','ai_answered','waiting_human','waiting_user','resolved','closed')),
  subject text not null check (char_length(subject) between 1 and 120),
  job_id uuid references public.studio_jobs(id) on delete set null,
  order_id text check (order_id is null or char_length(order_id) <= 100),
  source text not null default 'web' check (source in ('web','api','email')),
  ai_category text,
  ai_confidence real,
  helpful boolean,                                          -- 사용자가 AI 답을 평가
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  first_response_at timestamptz,
  resolved_at timestamptz
);
create index if not exists studio_tickets_user_idx on public.studio_tickets(user_id, created_at desc);
create index if not exists studio_tickets_status_idx on public.studio_tickets(status, updated_at desc);
create index if not exists studio_tickets_job_idx on public.studio_tickets(job_id);

-- 2) 대화
create table if not exists public.studio_ticket_messages (
  id bigint generated always as identity primary key,
  ticket_id uuid not null references public.studio_tickets(id) on delete cascade,
  author text not null check (author in ('user','ai','agent','system')),
  body text not null check (char_length(body) between 1 and 4000),
  internal boolean not null default false,                 -- AI 초안·담당자 메모 (사용자에게 안 보임)
  meta jsonb,                                               -- AI: {kb:[slug], confidence, reason, model}
  created_at timestamptz not null default now()
);
create index if not exists studio_ticket_messages_ticket_idx on public.studio_ticket_messages(ticket_id, id);

-- 3) 지식베이스 (AI와 도움말 화면이 같이 쓴다)
create table if not exists public.studio_kb (
  id bigint generated always as identity primary key,
  slug text not null,
  lang text not null check (lang in ('ko','en','ja','zh','es')),
  category text not null,
  question text not null check (char_length(question) between 1 and 200),
  answer text not null check (char_length(answer) between 1 and 2000),
  keywords text not null default '',
  escalate boolean not null default false,                 -- 이 주제는 AI가 답해도 사람이 확인
  active boolean not null default true,
  sort integer not null default 100,
  uses integer not null default 0,
  helpful integer not null default 0,
  unhelpful integer not null default 0,
  updated_at timestamptz not null default now(),
  unique (slug, lang)
);

alter table public.studio_tickets enable row level security;
alter table public.studio_ticket_messages enable row level security;
alter table public.studio_kb enable row level security;
revoke all on public.studio_tickets, public.studio_ticket_messages, public.studio_kb from anon, authenticated;
grant select on public.studio_tickets, public.studio_ticket_messages to authenticated;
grant select on public.studio_kb to anon, authenticated;

drop policy if exists studio_tickets_own on public.studio_tickets;
create policy studio_tickets_own on public.studio_tickets for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists studio_ticket_messages_own on public.studio_ticket_messages;
create policy studio_ticket_messages_own on public.studio_ticket_messages for select to authenticated
  using (not internal and exists (select 1 from studio_tickets t where t.id = ticket_id and t.user_id = (select auth.uid())));
drop policy if exists studio_kb_read on public.studio_kb;
create policy studio_kb_read on public.studio_kb for select to anon, authenticated using (active);

-- 4) 사용자: 문의 만들기. 열린 문의 5개, 하루 10개까지
create or replace function public.studio_ticket_create(p_subject text, p_body text, p_category text default 'other',
  p_lang text default 'ko', p_job uuid default null, p_order text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_id uuid; v_no bigint; v_cat text; v_lang text;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'login_required'); end if;
  p_subject := btrim(coalesce(p_subject, '')); p_body := btrim(coalesce(p_body, ''));
  if char_length(p_body) < 2 or char_length(p_body) > 4000 then return jsonb_build_object('ok', false, 'reason', 'invalid_body'); end if;
  if p_subject = '' then p_subject := left(regexp_replace(p_body, '\s+', ' ', 'g'), 60); end if;
  p_subject := left(p_subject, 120);
  if (select count(*) from studio_tickets where user_id = v_user and status not in ('resolved','closed')) >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_open');
  end if;
  if (select count(*) from studio_tickets where user_id = v_user and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;
  if p_job is not null and not exists (select 1 from studio_jobs where id = p_job and user_id = v_user) then p_job := null; end if;
  v_cat := case when p_category in ('generation','billing','refund','account','gift','share','api','bug','feedback','safety','other') then p_category else 'other' end;
  v_lang := case when p_lang in ('ko','en','ja','zh','es') then p_lang else 'en' end;
  insert into studio_tickets (user_id, lang, category, subject, job_id, order_id, priority)
    values (v_user, v_lang, v_cat, p_subject, p_job, nullif(left(btrim(coalesce(p_order, '')), 100), ''),
            case when v_cat in ('refund','safety') then 'high' else 'normal' end)
    returning id, no into v_id, v_no;
  insert into studio_ticket_messages (ticket_id, author, body) values (v_id, 'user', p_body);
  return jsonb_build_object('ok', true, 'id', v_id, 'no', v_no);
end $$;

-- 5) 사용자: 이어서 쓰기. 끝난 문의에 쓰면 다시 열린다. 문의당 메시지 60개까지
create or replace function public.studio_ticket_reply(p_ticket uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); t studio_tickets%rowtype;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'login_required'); end if;
  p_body := btrim(coalesce(p_body, ''));
  if char_length(p_body) < 1 or char_length(p_body) > 4000 then return jsonb_build_object('ok', false, 'reason', 'invalid_body'); end if;
  select * into t from studio_tickets where id = p_ticket and user_id = v_user for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if t.status = 'closed' then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
  if (select count(*) from studio_ticket_messages where ticket_id = t.id) >= 60 then return jsonb_build_object('ok', false, 'reason', 'too_long'); end if;
  insert into studio_ticket_messages (ticket_id, author, body) values (t.id, 'user', p_body);
  -- 사람이 보고 있던 문의는 계속 사람에게, 나머지는 다시 AI가 먼저 본다
  update studio_tickets set status = case when t.status = 'waiting_human' then 'waiting_human' else 'open' end,
    resolved_at = null, updated_at = now() where id = t.id;
  return jsonb_build_object('ok', true);
end $$;

-- 6) 사용자: AI 답 평가. 도움됨 → 해결, 아니요 → 사람에게
create or replace function public.studio_ticket_rate(p_ticket uuid, p_helpful boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); t studio_tickets%rowtype; v_kb text[];
begin
  select * into t from studio_tickets where id = p_ticket and user_id = v_user for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if t.helpful is not null or t.status <> 'ai_answered' then return jsonb_build_object('ok', true, 'status', t.status); end if;
  update studio_tickets set helpful = p_helpful,
    status = case when p_helpful then 'resolved' else 'waiting_human' end,
    resolved_at = case when p_helpful then now() else null end, updated_at = now() where id = t.id;
  if not p_helpful then
    insert into studio_ticket_messages (ticket_id, author, body) values (t.id, 'system', 'escalated:unhelpful');
  end if;
  -- 답에 쓴 지식베이스 항목의 점수를 올리고 내린다 (어떤 글을 고쳐야 할지 보이게)
  select array(select jsonb_array_elements_text(m.meta->'kb')) into v_kb from studio_ticket_messages m
    where m.ticket_id = t.id and m.author = 'ai' and not m.internal order by m.id desc limit 1;
  if v_kb is not null then
    update studio_kb set helpful = helpful + (case when p_helpful then 1 else 0 end),
      unhelpful = unhelpful + (case when p_helpful then 0 else 1 end) where slug = any(v_kb) and lang = t.lang;
  end if;
  return jsonb_build_object('ok', true, 'status', case when p_helpful then 'resolved' else 'waiting_human' end);
end $$;

-- 7) 누구나: 도움말 검색 (로그인 없이). 내 언어 → 영어 → 한국어 순으로 채운다
create or replace function public.studio_kb_search(p_q text, p_lang text default 'ko', p_limit integer default 5)
returns table (slug text, lang text, category text, question text, answer text, score integer)
language plpgsql stable security definer set search_path = public as $$
declare v_words text[]; v_lim int := least(greatest(coalesce(p_limit, 5), 1), 20);
begin
  v_words := array(select distinct w from (
      select lower(x) as w from regexp_split_to_table(left(coalesce(p_q, ''), 500), '[^[:alnum:]가-힣ぁ-んァ-ン一-龥]+') x
      union select left(lower(x), char_length(x) - 1) from regexp_split_to_table(left(coalesce(p_q, ''), 500), '[^[:alnum:]가-힣ぁ-んァ-ン一-龥]+') x
        where char_length(x) >= 3) s
    where char_length(w) >= 2 limit 40);
  return query
  with c as (
    select k.slug, k.lang, k.category, k.question, k.answer, k.sort,
      case k.lang when p_lang then 0 when 'en' then 1 when 'ko' then 2 else 3 end as pref,
      (select coalesce(sum(case when position(w in lower(k.question || ' ' || k.keywords)) > 0 then 3
                                 when position(w in lower(k.answer)) > 0 then 1 else 0 end), 0)
         from unnest(v_words) w)::int as score
    from studio_kb k where k.active
  ), best as (
    select distinct on (c.slug) c.* from c
    where c.score > 0 or coalesce(array_length(v_words, 1), 0) = 0
    order by c.slug, c.pref
  )
  select b.slug, b.lang, b.category, b.question, b.answer, b.score from best b
  order by b.score desc, b.sort, b.slug limit v_lim;
end $$;

-- 8) AI 응답기(서비스 키 전용): 문의 하나의 맥락. 이메일 등 개인 정보는 넣지 않는다
create or replace function public.studio_support_context(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t studio_tickets%rowtype;
begin
  select * into t from studio_tickets where id = p_ticket;
  if not found then return null; end if;
  return jsonb_build_object(
    'ticket', jsonb_build_object('id', t.id, 'no', t.no, 'user_id', t.user_id, 'lang', t.lang, 'category', t.category,
      'status', t.status, 'subject', t.subject, 'job_id', t.job_id, 'order_id', t.order_id, 'created_at', t.created_at),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('author', m.author, 'body', m.body, 'at', m.created_at) order by m.id)
      from (select * from studio_ticket_messages where ticket_id = t.id and not internal order by id desc limit 20) m), '[]'),
    'account', jsonb_build_object(
      'credits', (select credits from studio_profiles where user_id = t.user_id),
      'joined', (select created_at from studio_profiles where user_id = t.user_id),
      'paying', studio_is_paying(t.user_id),
      'subscription', (select jsonb_build_object('plan', plan_id, 'status', status, 'period_end', current_period_end, 'provider', provider)
         from studio_subscriptions where user_id = t.user_id order by updated_at desc limit 1)),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('id', j.id, 'model', j.model, 'kind', j.kind, 'status', j.status, 'cost', j.cost,
        'refunded', j.refunded, 'error', left(j.error, 200), 'created_at', j.created_at, 'about', j.id = t.job_id) order by j.created_at desc)
      from (select * from studio_jobs where user_id = t.user_id and (id = t.job_id or created_at > now() - interval '14 days')
            order by (id = t.job_id) desc, created_at desc limit 12) j), '[]'),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('provider', p.provider, 'package', p.package_id, 'amount', p.amount,
        'currency', p.currency, 'credits', p.credits, 'status', p.status, 'created_at', p.created_at,
        'days_ago', extract(day from now() - coalesce(p.completed_at, p.created_at))::int) order by p.created_at desc)
      from (select * from studio_payments where user_id = t.user_id order by created_at desc limit 5) p), '[]'),
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('delta', l.delta, 'balance', l.balance, 'reason', l.reason, 'at', l.created_at) order by l.id desc)
      from (select * from studio_ledger where user_id = t.user_id order by id desc limit 10) l), '[]'),
    'past_tickets', (select count(*) from studio_tickets where user_id = t.user_id and id <> t.id)
  );
end $$;

-- 9) AI 응답기(서비스 키 전용): 결과 기록. p_escalate 면 초안을 내부 메모로 두고 사람에게 넘긴다
create or replace function public.studio_support_ai_result(p_ticket uuid, p_answer text, p_category text,
  p_confidence real, p_escalate boolean, p_meta jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t studio_tickets%rowtype; v_status text;
begin
  select * into t from studio_tickets where id = p_ticket for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if t.status not in ('open', 'waiting_human') then return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', t.status); end if;
  if t.status = 'waiting_human' and not coalesce(p_escalate, true) then p_escalate := true; end if;   -- 사람에게 넘어간 문의는 AI가 직접 답하지 않는다
  v_status := case when p_escalate then 'waiting_human' else 'ai_answered' end;
  if coalesce(btrim(p_answer), '') <> '' then
    insert into studio_ticket_messages (ticket_id, author, body, internal, meta)
      values (t.id, 'ai', left(p_answer, 4000), p_escalate, p_meta);
  end if;
  if p_escalate and t.status <> 'waiting_human' then
    insert into studio_ticket_messages (ticket_id, author, body) values (t.id, 'system', 'escalated:human');
  end if;
  update studio_tickets set status = v_status,
    ai_category = case when p_category in ('generation','billing','refund','account','gift','share','api','bug','feedback','safety','other') then p_category else ai_category end,
    category = case when category = 'other' and p_category in ('generation','billing','refund','account','gift','share','api','bug','feedback','safety') then p_category else category end,
    priority = case when p_category in ('refund','safety') and priority in ('low','normal') then 'high' else priority end,
    ai_confidence = p_confidence, helpful = null,
    first_response_at = case when not p_escalate then coalesce(first_response_at, now()) else first_response_at end,
    updated_at = now() where id = t.id;
  if p_meta ? 'kb' then
    update studio_kb set uses = uses + 1 where slug in (select jsonb_array_elements_text(p_meta->'kb')) and lang = t.lang;
  end if;
  return jsonb_build_object('ok', true, 'status', v_status);
end $$;

-- 10) 관리자: 목록·상세·답변·지식베이스 저장
create or replace function public.studio_admin_tickets(p_status text default null, p_limit integer default 50)
returns table (id uuid, no bigint, status text, category text, priority text, lang text, subject text, email text,
  ai_confidence real, helpful boolean, messages bigint, last_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  return query select t.id, t.no, t.status, t.category, t.priority, t.lang, t.subject, u.email::text, t.ai_confidence, t.helpful,
    (select count(*) from studio_ticket_messages m where m.ticket_id = t.id), t.updated_at, t.created_at
  from studio_tickets t join auth.users u on u.id = t.user_id
  where (p_status is null and t.status not in ('resolved','closed')) or t.status = p_status
  order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
           case t.status when 'waiting_human' then 0 when 'open' then 1 else 2 end, t.updated_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $$;

create or replace function public.studio_admin_ticket(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c jsonb;
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  c := studio_support_context(p_ticket);
  if c is null then return null; end if;
  return c || jsonb_build_object(
    'email', (select u.email from auth.users u join studio_tickets t on t.user_id = u.id where t.id = p_ticket),
    'thread', (select jsonb_agg(jsonb_build_object('id', m.id, 'author', m.author, 'body', m.body, 'internal', m.internal, 'meta', m.meta, 'at', m.created_at) order by m.id)
               from studio_ticket_messages m where m.ticket_id = p_ticket),
    'state', (select jsonb_build_object('status', status, 'priority', priority, 'ai_confidence', ai_confidence, 'helpful', helpful) from studio_tickets where id = p_ticket));
end $$;

create or replace function public.studio_admin_ticket_reply(p_ticket uuid, p_body text, p_internal boolean default false, p_status text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  if not exists (select 1 from studio_tickets where id = p_ticket) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if coalesce(btrim(p_body), '') <> '' then
    insert into studio_ticket_messages (ticket_id, author, body, internal) values (p_ticket, 'agent', left(btrim(p_body), 4000), coalesce(p_internal, false));
  end if;
  update studio_tickets set
    status = coalesce(case when p_status in ('open','waiting_human','waiting_user','resolved','closed') then p_status end,
                      case when coalesce(p_internal, false) or coalesce(btrim(p_body), '') = '' then status else 'waiting_user' end),
    first_response_at = case when not coalesce(p_internal, false) and coalesce(btrim(p_body), '') <> '' then coalesce(first_response_at, now()) else first_response_at end,
    resolved_at = case when p_status in ('resolved','closed') then now() else resolved_at end,
    updated_at = now()
  where id = p_ticket;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.studio_admin_kb_upsert(p_slug text, p_lang text, p_category text, p_question text, p_answer text,
  p_keywords text default '', p_active boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not studio_is_admin_me() then raise exception 'forbidden'; end if;
  if p_slug !~ '^[a-z0-9-]{2,60}$' or p_lang not in ('ko','en','ja','zh','es') then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  insert into studio_kb (slug, lang, category, question, answer, keywords, active)
    values (p_slug, p_lang, coalesce(p_category, 'other'), left(p_question, 200), left(p_answer, 2000), left(coalesce(p_keywords, ''), 500), coalesce(p_active, true))
  on conflict (slug, lang) do update set category = excluded.category, question = excluded.question, answer = excluded.answer,
    keywords = excluded.keywords, active = excluded.active, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.studio_ticket_create(text, text, text, text, uuid, text) from public, anon;
revoke all on function public.studio_ticket_reply(uuid, text) from public, anon;
revoke all on function public.studio_ticket_rate(uuid, boolean) from public, anon;
revoke all on function public.studio_kb_search(text, text, integer) from public;
revoke all on function public.studio_support_context(uuid) from public, anon, authenticated;
revoke all on function public.studio_support_ai_result(uuid, text, text, real, boolean, jsonb) from public, anon, authenticated;
revoke all on function public.studio_admin_tickets(text, integer) from public, anon;
revoke all on function public.studio_admin_ticket(uuid) from public, anon;
revoke all on function public.studio_admin_ticket_reply(uuid, text, boolean, text) from public, anon;
revoke all on function public.studio_admin_kb_upsert(text, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.studio_ticket_create(text, text, text, text, uuid, text) to authenticated;
grant execute on function public.studio_ticket_reply(uuid, text) to authenticated;
grant execute on function public.studio_ticket_rate(uuid, boolean) to authenticated;
grant execute on function public.studio_kb_search(text, text, integer) to anon, authenticated;
grant execute on function public.studio_support_context(uuid) to service_role;
grant execute on function public.studio_support_ai_result(uuid, text, text, real, boolean, jsonb) to service_role;
grant execute on function public.studio_admin_tickets(text, integer) to authenticated;
grant execute on function public.studio_admin_ticket(uuid) to authenticated;
grant execute on function public.studio_admin_ticket_reply(uuid, text, boolean, text) to authenticated;
grant execute on function public.studio_admin_kb_upsert(text, text, text, text, text, text, boolean) to authenticated;
