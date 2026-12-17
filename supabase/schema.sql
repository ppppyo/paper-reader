-- 논문 읽기 앱 동기화용 Supabase 설정
-- Supabase 대시보드 → SQL Editor에 통째로 붙여 넣고 Run 한 번이면 된다. 여러 번 실행해도 안전하다.

-- 1) 기록 표: 논문·하이라이트·메모·단어·예문을 한 표에 kind로 구분해 JSON으로 담는다.
create table if not exists public.records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('papers', 'highlights', 'notes', 'words', 'occurrences')),
  id text not null,
  data jsonb not null,
  updated_at bigint not null,          -- 기기에서 고친 시각 (ms). 나중 수정이 이긴다.
  deleted boolean not null default false,
  server_updated_at timestamptz not null default now(),  -- 다른 기기가 "무엇이 바뀌었나" 물을 때 쓰는 서버 시각
  primary key (user_id, kind, id)
);

create index if not exists records_pull_idx on public.records (user_id, server_updated_at);

-- 2) 나중 수정이 이기는 규칙: 들어온 updated_at이 더 크지 않으면 덮어쓰지 않는다.
create or replace function public.records_lww() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.updated_at <= old.updated_at then
      return null;  -- 더 오래된(또는 같은) 수정은 무시
    end if;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists records_lww on public.records;
create trigger records_lww before insert or update on public.records
for each row execute function public.records_lww();

-- 3) 보안: 각자 자기 기록만 읽고 쓴다.
alter table public.records enable row level security;

drop policy if exists "own records" on public.records;
create policy "own records" on public.records
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 표 사용 권한: 새 Supabase 프로젝트는 표를 만들어도 로그인 사용자에게 권한을 자동으로 주지 않는다.
-- 로그인한 사용자(authenticated)에게만 주고, 로그인 안 한 사용자(anon)는 막는다. 행은 위 보안 규칙으로 자기 것만 보인다.
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.records to authenticated;
revoke all on table public.records from anon;

-- 4) PDF 파일 저장소: 비공개 버킷, 경로는 "<내 user id>/<논문 id>.pdf"
insert into storage.buckets (id, name, public)
values ('pdfs', 'pdfs', false)
on conflict (id) do nothing;

drop policy if exists "own pdfs read" on storage.objects;
create policy "own pdfs read" on storage.objects
  for select to authenticated
  using (bucket_id = 'pdfs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "own pdfs insert" on storage.objects;
create policy "own pdfs insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'pdfs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "own pdfs update" on storage.objects;
create policy "own pdfs update" on storage.objects
  for update to authenticated
  using (bucket_id = 'pdfs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "own pdfs delete" on storage.objects;
create policy "own pdfs delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'pdfs' and (storage.foldername(name))[1] = auth.uid()::text);
