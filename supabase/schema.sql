-- Pinboard database setup.
-- Paste this whole file into Supabase: SQL Editor -> New query -> Run.
-- Everything is private: only signed-in members can see or add anything,
-- and people can only change or delete what they made themselves.

create extension if not exists pgcrypto;

-- Photos pinned to the board ------------------------------------------------
create table if not exists public.photos (
  id          uuid primary key default gen_random_uuid(),
  path        text not null,                 -- file path in the "photos" bucket
  caption     text not null default '' check (char_length(caption) <= 200),
  width       int,
  height      int,
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 40),
  created_at  timestamptz not null default now()
);

-- Sticky notes pinned onto a photo -----------------------------------------
create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid not null references public.photos on delete cascade,
  x           real not null check (x >= 0 and x <= 1),   -- position as a fraction of the photo
  y           real not null check (y >= 0 and y <= 1),
  body        text not null check (char_length(body) between 1 and 500),
  color       text not null default 'yellow' check (char_length(color) <= 20),
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 40),
  created_at  timestamptz not null default now()
);

-- Pen strokes drawn on a photo ---------------------------------------------
create table if not exists public.strokes (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid not null references public.photos on delete cascade,
  points      jsonb not null,                -- [[x,y],...] as fractions of the photo
  color       text not null check (char_length(color) <= 20),
  width       real not null check (width > 0 and width < 0.2),
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  created_at  timestamptz not null default now(),
  check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) <= 4000)
);

create index if not exists notes_photo_idx   on public.notes (photo_id);
create index if not exists strokes_photo_idx on public.strokes (photo_id);

-- Row level security: members only, own items only -------------------------
alter table public.photos  enable row level security;
alter table public.notes   enable row level security;
alter table public.strokes enable row level security;

do $$
declare t text;
begin
  foreach t in array array['photos','notes','strokes'] loop
    execute format('drop policy if exists "members read" on public.%I', t);
    execute format('drop policy if exists "members add own" on public.%I', t);
    execute format('drop policy if exists "owner deletes" on public.%I', t);
    execute format('create policy "members read" on public.%I for select to authenticated using (true)', t);
    execute format('create policy "members add own" on public.%I for insert to authenticated with check (author_id = auth.uid())', t);
    execute format('create policy "owner deletes" on public.%I for delete to authenticated using (author_id = auth.uid())', t);
  end loop;
end $$;

-- Notes can be dragged to a new spot (or edited) by whoever wrote them.
drop policy if exists "owner edits note" on public.notes;
create policy "owner edits note" on public.notes for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());

-- Private picture storage --------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false;

drop policy if exists "members view photos" on storage.objects;
drop policy if exists "members upload own photos" on storage.objects;
drop policy if exists "owner deletes photo files" on storage.objects;

create policy "members view photos" on storage.objects for select to authenticated
  using (bucket_id = 'photos');
create policy "members upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "owner deletes photo files" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Live updates, so friends see new notes and drawings without reloading ----
do $$
begin
  begin alter publication supabase_realtime add table public.photos;  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.notes;   exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.strokes; exception when duplicate_object then null; end;
end $$;
