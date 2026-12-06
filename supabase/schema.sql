-- Survivor Fantasy League — Supabase setup
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
--
-- Model: commissioners sign in and own leagues. Anyone with a league's code can VIEW it
-- (through get_league), but nobody can list other people's leagues or change them.

create table if not exists public.leagues (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[a-z0-9]{6,16}$'),
  owner       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null default 'Survivor Fantasy League' check (char_length(name) <= 120),
  data        jsonb not null check (pg_column_size(data) < 200000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists leagues_owner_idx on public.leagues (owner);

alter table public.leagues enable row level security;

-- Newer Supabase projects don't grant table access to API roles automatically.
-- Signed-in users get table access; the row-level policies below still limit them to their own leagues.
-- Signed-out visitors get no table access at all and read leagues only through get_league().
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.leagues to authenticated;

-- Commissioners see and manage only their own leagues.
drop policy if exists "owners read own leagues" on public.leagues;
create policy "owners read own leagues" on public.leagues
  for select to authenticated using (owner = auth.uid());

drop policy if exists "owners create leagues" on public.leagues;
create policy "owners create leagues" on public.leagues
  for insert to authenticated with check (owner = auth.uid());

drop policy if exists "owners update own leagues" on public.leagues;
create policy "owners update own leagues" on public.leagues
  for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists "owners delete own leagues" on public.leagues;
create policy "owners delete own leagues" on public.leagues
  for delete to authenticated using (owner = auth.uid());

-- Keep updated_at current.
create or replace function public.leagues_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists leagues_touch on public.leagues;
create trigger leagues_touch before update on public.leagues
  for each row execute function public.leagues_touch();

-- Public, read-only lookup by code (no account needed). Returns one league or nothing.
create or replace function public.get_league(p_code text)
returns table (code text, name text, data jsonb, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select l.code, l.name, l.data, l.updated_at
  from public.leagues l
  where l.code = lower(p_code)
  limit 1;
$$;

revoke all on function public.get_league(text) from public;
grant execute on function public.get_league(text) to anon, authenticated;
