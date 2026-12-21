-- Ingestion operations:
--  * ingest_sources: registry of sources (admin UI lists/adds; enabled+licensed gate automatic fetch)
--  * ingest_runs: one row per "Fetch latest" run, with result counts
--  * approve_ingested_item(): + permitted images, + duplicate guard (same signature)

begin;

create table if not exists public.ingest_sources (
  key text primary key check (key ~ '^[a-z0-9_-]{2,40}$'),
  name text not null check (length(name) between 1 and 100),
  kind text not null default 'manual' check (kind in ('automatic', 'manual')),
  enabled boolean not null default false,
  licensed boolean not null default false,
  license text,
  homepage text check (homepage is null or homepage ~* '^https://'),
  notes text check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- automatic sources can only be enabled once licensing is confirmed
  check (not enabled or licensed or kind = 'manual')
);
alter table public.ingest_sources enable row level security;
revoke all on public.ingest_sources from anon, authenticated;
grant select, insert, update on public.ingest_sources to authenticated;
drop policy if exists ingest_sources_admin on public.ingest_sources;
create policy ingest_sources_admin on public.ingest_sources
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.ingest_sources (key, name, kind, enabled, licensed, license, homepage, notes) values
  ('blr_today', 'BLR Today', 'automatic', false, false, 'ODbL 1.0 + DbCL', 'https://blr.today', 'Owner must accept ODbL share-alike before enabling. No images.'),
  ('cuelinks', 'Cuelinks offers', 'automatic', false, false, null, 'https://www.cuelinks.com', 'Disabled until publisher API access is authorized. No adapter yet.'),
  ('manual_event', 'Events (manual)', 'manual', true, false, null, null, null),
  ('manual_job', 'Jobs (manual)', 'manual', true, false, null, null, null),
  ('manual_business', 'Business offers (manual)', 'manual', true, false, null, null, null),
  ('manual_scheme', 'Government schemes (manual)', 'manual', true, false, null, null, 'Factual summaries only.'),
  ('manual_gov', 'Government notices (manual)', 'manual', true, false, null, null, null),
  ('manual_civic', 'Civic announcements (manual)', 'manual', true, false, null, null, null)
on conflict (key) do nothing;

create table if not exists public.ingest_runs (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  mode text not null default 'write' check (mode in ('dry-run', 'write')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  counts jsonb,
  error text,
  requested_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.ingest_runs enable row level security;
revoke all on public.ingest_runs from anon, authenticated;
grant select on public.ingest_runs to authenticated;
drop policy if exists ingest_runs_admin_select on public.ingest_runs;
create policy ingest_runs_admin_select on public.ingest_runs
  for select to authenticated using (public.is_admin());
-- Writes only via the service role (Pages function + runner).

create or replace function public.approve_ingested_item(p_item_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.ingested_items;
  v_cfg public.ingest_config;
  n jsonb;
  v_tag_id uuid;
  v_title text;
  v_highlight text;
  v_tag text;
  v_link text;
  v_expires_in int;
  v_images text[] := '{}'::text[];
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_cfg from public.ingest_config where id;
  if not found then
    raise exception 'ingest_config system account not set' using errcode = '55000';
  end if;

  select * into v_item from public.ingested_items where id = p_item_id for update;
  if not found then
    raise exception 'item not found' using errcode = 'P0002';
  end if;
  if v_item.review_status <> 'pending' or v_item.tag_id is not null then
    raise exception 'item is not pending' using errcode = '22023';
  end if;
  if v_item.expires_at is not null and v_item.expires_at <= now() then
    update public.ingested_items
      set review_status = 'expired', updated_at = now()
      where id = p_item_id;
    return null;
  end if;

  n := v_item.normalized;
  v_title := nullif(btrim(n->>'title'), '');
  v_highlight := coalesce(nullif(btrim(n->>'highlight'), ''), v_title);
  v_tag := nullif(btrim(n->>'tag'), '');
  v_link := nullif(btrim(n->>'product_link'), '');

  if v_highlight is null or length(v_highlight) > 2000 then
    raise exception 'invalid highlight/title' using errcode = '22023';
  end if;
  if v_tag is null then
    raise exception 'missing category (tag)' using errcode = '22023';
  end if;
  if jsonb_typeof(n->'lat') <> 'number' or jsonb_typeof(n->'lng') <> 'number'
     or (n->>'lat')::float8 not between -90 and 90
     or (n->>'lng')::float8 not between -180 and 180 then
    raise exception 'invalid location' using errcode = '22023';
  end if;
  -- expires_in is minutes from tags.created_at (client: created_at +
  -- expires_in * 60_000 ms). created_at = approval time, so it is computed
  -- as validity remaining at PUBLICATION: minutes until expires_at, capped by
  -- an optional normalized expires_in duration. One of the two is required.
  if n ? 'expires_in' and (jsonb_typeof(n->'expires_in') <> 'number'
     or (n->>'expires_in')::numeric <= 0
     or (n->>'expires_in')::numeric <> trunc((n->>'expires_in')::numeric)) then
    raise exception 'invalid expires_in' using errcode = '22023';
  end if;
  v_expires_in := least(
    (n->>'expires_in')::int,
    case when v_item.expires_at is not null
      then ceil(extract(epoch from (v_item.expires_at - now())) / 60)::int end);
  if v_expires_in is null or v_expires_in <= 0 then
    raise exception 'expires_in or expires_at required' using errcode = '22023';
  end if;
  if v_link is not null and v_link !~* '^https://' then
    raise exception 'unsafe link' using errcode = '22023';
  end if;
  if v_highlight ~ '<[a-zA-Z/!]' or coalesce(v_title, '') ~ '<[a-zA-Z/!]' then
    raise exception 'raw html not allowed' using errcode = '22023';
  end if;

  -- Duplicate guard: same source URL (or same title at the same spot)
  -- already published and not yet expired.
  if exists (
    select 1 from public.ingested_items o join public.tags t on t.id = o.tag_id
    where o.id <> v_item.id and o.review_status = 'approved'
      and t.created_at + make_interval(mins => t.expires_in) > now()
      and ((v_item.source_url is not null and o.source_url = v_item.source_url)
        or (lower(btrim(o.normalized->>'title')) = lower(v_title)
            and abs((o.normalized->>'lat')::float8 - (n->>'lat')::float8) < 0.001
            and abs((o.normalized->>'lng')::float8 - (n->>'lng')::float8) < 0.001))
  ) then
    raise exception 'duplicate of an already published post' using errcode = '23505';
  end if;
  -- Images: only https URLs, max 4, and only when a license/permission is recorded.
  if jsonb_typeof(n->'images') = 'array' and jsonb_array_length(n->'images') > 0 then
    if nullif(btrim(v_item.license), '') is null then
      raise exception 'images need a recorded license/permission' using errcode = '22023';
    end if;
    select coalesce(array_agg(value), '{}') into v_images
      from (select value from jsonb_array_elements_text(n->'images') limit 4) x;
    if exists (select 1 from unnest(v_images) u where u !~* '^https://[^\s<>"]+$') then
      raise exception 'unsafe image url' using errcode = '22023';
    end if;
  end if;

  insert into public.tags (
    user_id, username, highlight, title, tag, lat, lng, expires_in, created_at,
    state, country, hood_id,
    images, event_start, event_end, product_link, post_type,
    template_data, publish_status, published_at
  ) values (
    v_cfg.system_user_id, v_cfg.system_username, v_highlight, v_title, v_tag,
    (n->>'lat')::float8, (n->>'lng')::float8, v_expires_in, now(),
    nullif(left(btrim(n->>'state'), 100), ''),
    nullif(left(btrim(n->>'country'), 100), ''),
    nullif(left(btrim(n->>'hood_id'), 300), ''),
    v_images,
    nullif(n->>'event_start', '')::timestamptz,
    nullif(n->>'event_end', '')::timestamptz,
    v_link, 'personal',
    jsonb_build_object(
      'ingest', jsonb_build_object(
        'item_id', v_item.id, 'source', v_item.source,
        'external_id', v_item.external_id, 'source_url', v_item.source_url,
        'attribution', v_item.attribution, 'license', v_item.license,
        'collected_at', v_item.collected_at,
        'approved_by', auth.uid())),
    'published', now()
  )
  returning id into v_tag_id;

  update public.ingested_items
    set review_status = 'approved', tag_id = v_tag_id,
        reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
    where id = p_item_id;

  return v_tag_id;
end;
$$;


commit;
