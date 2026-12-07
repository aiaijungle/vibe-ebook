-- 고객 결과물·업로드 비공개 보관 버킷 (공개 읽기 없음). 읽기는 studio 함수가 주인 확인 후 만든 서명 주소로만.
-- 함수 설정 STUDIO_PRIVATE_MEDIA=1 을 켜야 새 결과물이 여기에 저장된다. 끄면 예전 공개 버킷(studio-outputs) 동작으로 돌아간다.
-- 기존 공개 샘플·이미 만든 결과물(studio-outputs)은 건드리지 않는다.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-private', 'studio-private', false, 52428800, array[
  'image/png','image/jpeg','image/webp','image/gif',
  'video/mp4','video/webm','video/quicktime',
  'audio/mpeg','audio/wav','audio/x-wav','audio/ogg','audio/mp4'
])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- storage.objects 에 이 버킷용 정책을 만들지 않는다 → anon·authenticated 는 읽기·쓰기 모두 불가, service_role(함수)만 접근.
