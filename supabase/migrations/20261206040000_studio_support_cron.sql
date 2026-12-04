-- 고객 문의 정리 (30분마다 pg_cron)
-- 1) 담당자가 답하고 고객이 7일 동안 답이 없으면 해결로 닫는다 (고객이 다시 쓰면 studio_ticket_reply 가 다시 연다)
-- 2) AI가 답했고 평가 없이 7일 지나면 해결로 본다 (helpful 은 비워 둔다 = 평가 없음)
-- 3) 'open' 인데 30분 넘게 AI 답이 없는 문의(함수 장애)는 사람에게 넘긴다
create extension if not exists pg_cron;

create or replace function public.studio_support_housekeeping()
returns jsonb language plpgsql security definer set search_path = public as $$
declare a int; b int; c int;
begin
  update studio_tickets set status = 'resolved', resolved_at = now(), updated_at = now()
   where status = 'waiting_user' and updated_at < now() - interval '7 days';
  get diagnostics a = row_count;
  update studio_tickets set status = 'resolved', resolved_at = now(), updated_at = now()
   where status = 'ai_answered' and updated_at < now() - interval '7 days';
  get diagnostics b = row_count;
  with s as (
    update studio_tickets set status = 'waiting_human', updated_at = now()
     where status = 'open' and updated_at < now() - interval '30 minutes' returning id)
  insert into studio_ticket_messages (ticket_id, author, body, internal)
    select id, 'system', 'escalated:no_ai_answer', true from s;
  get diagnostics c = row_count;
  return jsonb_build_object('waiting_user_resolved', a, 'ai_answered_resolved', b, 'open_escalated', c);
end $$;
revoke all on function public.studio_support_housekeeping() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'studio_support_housekeeping';
select cron.schedule('studio_support_housekeeping', '*/30 * * * *', 'select public.studio_support_housekeeping()');
