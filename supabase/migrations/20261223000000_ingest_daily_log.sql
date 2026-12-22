-- Daily collection log: which region was collected on which day (admin
-- Daily tab calendar). One row per (day, region); admins only.

begin;

create table if not exists public.ingest_daily_log (
  day date not null,
  region_key text not null references public.ingest_regions(key) on delete cascade,
  done boolean not null default true,
  note text check (length(note) <= 500),
  done_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (day, region_key)
);
alter table public.ingest_daily_log enable row level security;
revoke all on public.ingest_daily_log from anon, authenticated;
grant select, insert, update, delete on public.ingest_daily_log to authenticated;
drop policy if exists ingest_daily_log_admin on public.ingest_daily_log;
create policy ingest_daily_log_admin on public.ingest_daily_log
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

commit;
