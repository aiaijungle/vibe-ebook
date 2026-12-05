-- Stage only. No legacy bucket, rows, or application behavior are changed.
begin;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-private-media', 'studio-private-media', false, 52428800,
  array['video/mp4','video/webm','video/quicktime','image/png','image/jpeg',
        'image/webp','audio/mpeg','audio/wav','audio/x-wav','audio/ogg','audio/mp4'])
on conflict (id) do nothing;

-- Supabase Storage service-role writes/read signatures bypass RLS. Require
-- those trusted server flows here; inherited permissive policies cannot allow
-- direct object access for ordinary clients. Other buckets are unchanged.
create policy "studio private media uses trusted server only"
on storage.objects as restrictive for all to public
using (bucket_id <> 'studio-private-media')
with check (bucket_id <> 'studio-private-media');

-- Fail the transaction if an existing bucket with that name is public.
do $check$
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'studio-private-media' and public is false
  ) then
    raise exception 'studio-private-media must be private';
  end if;
end
$check$;
commit;
