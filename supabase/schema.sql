-- CuanKu — skema Supabase untuk fitur Tabungan Bersama
-- Jalankan query ini di Supabase Dashboard → SQL Editor.
-- Akses dibatasi oleh kode ruang yang dikirim lewat header x-cuanku-space-code.

create table if not exists public.shared_spaces (
  id uuid primary key,
  code text not null unique check (char_length(code) between 4 and 12),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.shared_members (
  id uuid primary key,
  space_id uuid not null references public.shared_spaces(id) on delete cascade,
  name text not null,
  role text not null check (role in ('owner', 'member')),
  created_at timestamptz not null default now()
);

create table if not exists public.shared_goals (
  id uuid primary key,
  space_id uuid not null references public.shared_spaces(id) on delete cascade,
  name text not null,
  target_amount bigint not null check (target_amount > 0),
  note text,
  cadence text not null default 'weekly' check (cadence = 'weekly'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.shared_deposits (
  id uuid primary key,
  space_id uuid not null references public.shared_spaces(id) on delete cascade,
  goal_id uuid not null references public.shared_goals(id) on delete cascade,
  member_id uuid not null,
  amount bigint not null check (amount > 0),
  date date not null,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.shared_audit (
  id uuid primary key,
  space_id uuid not null references public.shared_spaces(id) on delete cascade,
  goal_id uuid,
  member_id uuid not null,
  action text not null check (action in ('create', 'update', 'delete')),
  entity text not null check (entity in ('goal', 'deposit')),
  entity_id uuid not null,
  summary text not null,
  created_at timestamptz not null default now()
);

create index if not exists shared_members_space_idx on public.shared_members(space_id);
create index if not exists shared_goals_space_idx on public.shared_goals(space_id);
create index if not exists shared_deposits_space_idx on public.shared_deposits(space_id);
create index if not exists shared_deposits_goal_idx on public.shared_deposits(goal_id);
create index if not exists shared_audit_space_idx on public.shared_audit(space_id, created_at desc);

-- Ambil kode ruang dari header permintaan.
create or replace function public.cuanku_space_code()
returns text
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-cuanku-space-code', '');
$$;

-- Supabase proyek baru tidak selalu memberi hak ke role anon/authenticated secara default.
-- Grant ini tetap aman karena seluruh akses dibatasi oleh policy RLS di bawah.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on
  public.shared_spaces,
  public.shared_members,
  public.shared_goals,
  public.shared_deposits
  to anon, authenticated;
grant select, insert on public.shared_audit to anon, authenticated;

alter table public.shared_spaces enable row level security;
alter table public.shared_members enable row level security;
alter table public.shared_goals enable row level security;
alter table public.shared_deposits enable row level security;
alter table public.shared_audit enable row level security;

-- shared_spaces: boleh dibuat siapa saja, hanya bisa dibaca jika kode cocok.
drop policy if exists "spaces insert" on public.shared_spaces;
create policy "spaces insert" on public.shared_spaces
  for insert to anon, authenticated with check (true);

drop policy if exists "spaces select" on public.shared_spaces;
create policy "spaces select" on public.shared_spaces
  for select to anon, authenticated using (code = public.cuanku_space_code());

-- shared_members: anggota ruang hanya bisa diakses dengan kode ruang.
drop policy if exists "members select" on public.shared_members;
create policy "members select" on public.shared_members
  for select to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "members insert" on public.shared_members;
create policy "members insert" on public.shared_members
  for insert to anon, authenticated
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

-- shared_goals
drop policy if exists "goals select" on public.shared_goals;
create policy "goals select" on public.shared_goals
  for select to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "goals insert" on public.shared_goals;
create policy "goals insert" on public.shared_goals
  for insert to anon, authenticated
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "goals update" on public.shared_goals;
create policy "goals update" on public.shared_goals
  for update to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()))
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

-- shared_deposits
drop policy if exists "deposits select" on public.shared_deposits;
create policy "deposits select" on public.shared_deposits
  for select to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "deposits insert" on public.shared_deposits;
create policy "deposits insert" on public.shared_deposits
  for insert to anon, authenticated
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "deposits update" on public.shared_deposits;
create policy "deposits update" on public.shared_deposits
  for update to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()))
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

-- shared_audit: hanya tambah & baca, tidak bisa diubah/dihapus dari aplikasi.
drop policy if exists "audit select" on public.shared_audit;
create policy "audit select" on public.shared_audit
  for select to anon, authenticated
  using (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));

drop policy if exists "audit insert" on public.shared_audit;
create policy "audit insert" on public.shared_audit
  for insert to anon, authenticated
  with check (exists (select 1 from public.shared_spaces s where s.id = space_id and s.code = public.cuanku_space_code()));
