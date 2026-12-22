-- Target regions for content collection. The admin app manages them
-- (Regions tab); the daily AI research collector and the manual research
-- prompt read the enabled ones. Adding a state = adding one row.

begin;

create table if not exists public.ingest_regions (
  key text primary key check (key ~ '^[a-z0-9_-]{2,40}$'),
  name text not null check (length(name) between 1 and 100),
  state text not null check (length(state) between 1 and 100),
  cities text check (length(cities) <= 500),
  enabled boolean not null default true,
  items_per_day integer not null default 12 check (items_per_day between 1 and 40),
  notes text check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.ingest_regions enable row level security;
revoke all on public.ingest_regions from anon, authenticated;
grant select, insert, update, delete on public.ingest_regions to authenticated;
drop policy if exists ingest_regions_admin on public.ingest_regions;
create policy ingest_regions_admin on public.ingest_regions
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.ingest_regions (key, name, state, cities) values
  ('bengaluru', 'Bengaluru', 'Karnataka', 'Bengaluru'),
  ('delhi', 'Delhi NCR', 'Delhi', 'New Delhi, Delhi, Noida'),
  ('haryana', 'Haryana', 'Haryana', 'Gurugram, Faridabad, Panipat, Ambala, Hisar, Karnal'),
  ('kerala', 'Kerala', 'Kerala', 'Thiruvananthapuram, Kochi, Kozhikode, Thrissur, Kollam')
on conflict (key) do nothing;

-- Daily AI research collector (Claude + web search). Off until the owner
-- adds an Anthropic API key and confirms it in Sources.
insert into public.ingest_sources (key, name, kind, enabled, licensed, license, homepage, notes) values
  ('ai_research', 'AI research (daily)', 'automatic', false, false, 'Fact summaries; link to each source',
   null, 'Claude searches the web daily for each enabled region. Needs ANTHROPIC_API_KEY. Everything still goes to review.')
on conflict (key) do nothing;

commit;
