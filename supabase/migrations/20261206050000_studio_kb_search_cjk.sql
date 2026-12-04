-- 지식베이스 검색: 일본어·중국어는 띄어쓰기가 없어 문장 전체가 한 단어가 된다 → 한자·가나 덩어리는 두 글자씩 잘라(bigram) 찾는다.
-- 장음 기호(ー)·々 도 단어 글자로 본다. 그 밖의 동작(점수·언어 우선순위)은 그대로.
create or replace function public.studio_kb_search(p_q text, p_lang text default 'ko', p_limit integer default 5)
returns table (slug text, lang text, category text, question text, answer text, escalate boolean, score integer)
language plpgsql stable security definer set search_path = public as $$
declare v_words text[]; v_lim int := least(greatest(coalesce(p_limit, 5), 1), 20);
begin
  with t as (
    select lower(x) as x from regexp_split_to_table(left(coalesce(p_q, ''), 500), '[^[:alnum:]가-힣ぁ-んァ-ンー々一-龥]+') x
  ), w as (
    select x as w from t where x !~ '[ぁ-んァ-ンー々一-龥]'
    union select left(x, char_length(x) - 1) from t where x !~ '[ぁ-んァ-ンー々一-龥]' and char_length(x) >= 3
    union select substr(x, i, 2) from t, generate_series(1, greatest(char_length(x) - 1, 1)) i where x ~ '[ぁ-んァ-ンー々一-龥]'
  )
  select array(select distinct w from w where char_length(w) >= 2 limit 60) into v_words;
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
