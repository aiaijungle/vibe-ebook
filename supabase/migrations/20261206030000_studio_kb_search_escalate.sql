-- 지식베이스 검색 결과에 "사람 확인 주제(escalate)"를 함께 돌려준다 (AI 응답기가 사람에게 넘길지 판단)
drop function if exists public.studio_kb_search(text, text, integer);
create function public.studio_kb_search(p_q text, p_lang text default 'ko', p_limit integer default 5)
returns table (slug text, lang text, category text, question text, answer text, escalate boolean, score integer)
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
    select k.slug, k.lang, k.category, k.question, k.answer, k.escalate, k.sort,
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
  select b.slug, b.lang, b.category, b.question, b.answer, b.escalate, b.score from best b
  order by b.score desc, b.sort, b.slug limit v_lim;
end $$;
revoke all on function public.studio_kb_search(text, text, integer) from public;
grant execute on function public.studio_kb_search(text, text, integer) to anon, authenticated, service_role;
grant execute on function public.studio_support_context(uuid) to service_role;
grant execute on function public.studio_support_ai_result(uuid, text, text, real, boolean, jsonb) to service_role;
