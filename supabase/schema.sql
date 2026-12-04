-- Pinboard database setup.
-- Paste this whole file into Supabase: SQL Editor -> New query -> Run.
-- Everything is private: only someone signed in with the board password can
-- see or add anything (everyone shares one group login, see README),
-- Anyone in the group can move and resize pictures; people can only edit or
-- delete their own pictures, notes and lines.
--
-- Board coordinates: the board is one large surface measured in "board
-- pixels" (what you see at 100% zoom). Notes and lines drawn on a picture
-- belong to that picture and use positions relative to it, so they move and
-- resize with it.

create extension if not exists pgcrypto;

-- Pictures and video clips pinned on the board -------------------------------
create table if not exists public.photos (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'image' check (kind in ('image', 'video')),
  path        text not null,                 -- file path in the "photos" bucket
  poster_path text,                          -- still frame shown before a video plays
  caption     text not null default '' check (char_length(caption) <= 200),
  width       int  not null check (width  > 0),   -- picture / video size in pixels
  height      int  not null check (height > 0),
  x           real not null default 0 check (abs(x) < 1000000),  -- centre on the board
  y           real not null default 0 check (abs(y) < 1000000),
  w           real not null default 300 check (w between 40 and 6000),  -- shown width on the board
  rot         real not null default 0 check (rot between -45 and 45),   -- tilt in degrees
  z           double precision not null default (extract(epoch from now()) * 1000),  -- stacking order
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 40),
  created_at  timestamptz not null default now()
);

-- Sticky notes: on a picture (photo_id set, x/y from 0 to 1 across it)
-- or straight on the board (photo_id null, x/y in board pixels) -------------
create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid references public.photos on delete cascade,
  x           real not null check (abs(x) < 1000000),
  y           real not null check (abs(y) < 1000000),
  body        text not null check (char_length(body) between 1 and 500),
  color       text not null default 'yellow' check (char_length(color) <= 20),
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 40),
  created_at  timestamptz not null default now()
);

-- Pen lines: on a picture (points and width as fractions of it)
-- or on the board (board pixels) ---------------------------------------------
create table if not exists public.strokes (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid references public.photos on delete cascade,
  points      jsonb not null,                -- [[x,y],...]
  color       text not null check (char_length(color) <= 20),
  width       real not null check (width > 0 and width < 1000),
  author_name text not null default '' check (char_length(author_name) <= 40),
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  created_at  timestamptz not null default now(),
  check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) between 1 and 4000)
);

-- (for boards set up before lines carried a name)
alter table public.strokes add column if not exists author_name text not null default '';

-- Dates for the timeline. Empty means "when it was posted" (created_at);
-- notes and lines on a picture with no date of their own follow the picture.
alter table public.photos  add column if not exists taken_at timestamptz;
alter table public.notes   add column if not exists taken_at timestamptz;
alter table public.strokes add column if not exists taken_at timestamptz;

-- Comments: a conversation under each picture or clip ------------------------
create table if not exists public.comments (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid not null references public.photos on delete cascade,
  body        text not null check (char_length(body) between 1 and 1000),
  author_id   uuid not null default auth.uid() references auth.users on delete cascade,
  author_name text not null default '' check (char_length(author_name) <= 40),
  created_at  timestamptz not null default now()
);
create index if not exists comments_photo_idx on public.comments (photo_id, created_at);

create index if not exists notes_photo_idx   on public.notes (photo_id);
create index if not exists strokes_photo_idx on public.strokes (photo_id);

-- Row level security: members only, own items only ---------------------------
alter table public.photos  enable row level security;
alter table public.notes   enable row level security;
alter table public.strokes enable row level security;
alter table public.comments enable row level security;

do $$
declare t text;
begin
  foreach t in array array['photos','notes','strokes','comments'] loop
    execute format('drop policy if exists "members read" on public.%I', t);
    execute format('drop policy if exists "members add own" on public.%I', t);
    execute format('drop policy if exists "owner edits" on public.%I', t);
    execute format('drop policy if exists "owner deletes" on public.%I', t);
    execute format('create policy "members read" on public.%I for select to authenticated using (true)', t);
    execute format('create policy "members add own" on public.%I for insert to authenticated with check (author_id = auth.uid())', t);
    execute format('create policy "owner edits" on public.%I for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid())', t);
    execute format('create policy "owner deletes" on public.%I for delete to authenticated using (author_id = auth.uid())', t);
  end loop;
end $$;

-- Table permissions. Newer Supabase projects grant nothing by default, so say
-- it outright: signed-in members may use the tables (the rules above decide
-- what exactly), and visitors who are not signed in get nothing at all.
grant usage on schema public to authenticated;
grant select, insert, delete on public.photos, public.notes, public.strokes, public.comments to authenticated;
grant update on public.notes, public.strokes to authenticated;
revoke all on public.photos, public.notes, public.strokes, public.comments from anon;

-- Any member may move, resize, tilt, bring forward or re-date ANY picture, but
-- only those columns: captions, files and authors stay with whoever posted it.
revoke update on public.photos from authenticated, anon;
grant update (x, y, w, rot, z, taken_at, poster_path) on public.photos to authenticated;
drop policy if exists "owner edits" on public.photos;
drop policy if exists "members arrange photos" on public.photos;
create policy "members arrange photos" on public.photos for update to authenticated
  using (true) with check (true);

-- Private storage for pictures and clips (50 MB per file: the free plan's limit)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 52428800,
        array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "members view photos" on storage.objects;
drop policy if exists "members upload own photos" on storage.objects;
drop policy if exists "owner deletes photo files" on storage.objects;

create policy "members view photos" on storage.objects for select to authenticated
  using (bucket_id = 'photos');
create policy "members upload own photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "owner deletes photo files" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- The board's name, shared by everyone (one row) -------------------------------
create table if not exists public.board_settings (
  id          int primary key default 1 check (id = 1),
  title       text not null default 'Our Pinboard' check (char_length(title) between 1 and 60),
  updated_by  text not null default '' check (char_length(updated_by) <= 40),
  updated_at  timestamptz not null default now()
);
insert into public.board_settings (id) values (1) on conflict (id) do nothing;
alter table public.board_settings enable row level security;
drop policy if exists "members read settings" on public.board_settings;
drop policy if exists "members rename board" on public.board_settings;
create policy "members read settings" on public.board_settings for select to authenticated using (true);
create policy "members rename board" on public.board_settings for update to authenticated using (true) with check (true);
revoke all on public.board_settings from anon;
grant select on public.board_settings to authenticated;
grant update (title, updated_by, updated_at) on public.board_settings to authenticated;

-- Live updates, so friends see changes without reloading ----------------------
do $$
begin
  begin alter publication supabase_realtime add table public.photos;  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.notes;   exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.strokes; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.comments; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.board_settings; exception when duplicate_object then null; end;
end $$;
