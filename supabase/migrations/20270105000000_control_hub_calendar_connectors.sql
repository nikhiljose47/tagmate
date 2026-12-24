-- Control hub: calendar tasks, partner status, and connectors for partner sheets and public calendars.
--   1. admin_tasks: calls, visits and reminders of the admins. Never public, never a post.
--   2. ingest_sources.partner_status: new, contacted, approved, paused.
--   3. Adapters 'sheet' (Google Sheet or CSV), 'ics' (public event calendar) and 'openfootball' (CC0 fixtures).
--   4. Items of one sheet, calendar or organizer may share a page address; the same title and start is still a duplicate.
--   5. More source candidates, all off, with no rights recorded; categories for the two Kerala government feeds.
-- Nothing starts fetching or publishing because of this file. Safe to re-run.
-- Apply before releasing the matching runner and admin page.

begin;

create table if not exists public.admin_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 200),
  due_at timestamptz not null,
  all_day boolean not null default false,
  source_key text references public.ingest_sources(key) on delete set null,
  note text check (length(note) <= 1000),
  status text not null default 'due' check (status in ('due', 'done')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists admin_tasks_due_idx on public.admin_tasks (due_at);
alter table public.admin_tasks enable row level security;
revoke all on public.admin_tasks from anon, authenticated;
grant select, insert, update, delete on public.admin_tasks to authenticated;
drop policy if exists admin_tasks_admin on public.admin_tasks;
create policy admin_tasks_admin on public.admin_tasks
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

alter table public.ingest_sources add column if not exists partner_status text
  check (partner_status in ('new', 'contacted', 'approved', 'paused'));

do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.ingest_sources'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%source_type%' loop
    execute format('alter table public.ingest_sources drop constraint %I', c);
  end loop;
end $$;
alter table public.ingest_sources add constraint ingest_sources_source_type_check
  check (source_type in ('rss', 'json_api', 'sheet', 'ics', 'html_adapter', 'webhook', 'manual', 'directory', 'internal'));

insert into public.ingest_adapters (key, name, generic, schedulable) values
  ('sheet', 'Google Sheet or CSV', true, true), ('ics', 'Event calendar (ICS)', true, true),
  ('openfootball', 'Premier League fixtures', false, true)
on conflict (key) do nothing;

-- As in 20270104000000, plus the lines marked NEW.
create or replace function public._publish_ingested_item(
  p_item_id uuid, p_method text, p_actor uuid, p_run_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.ingested_items;
  v_src public.ingest_sources;
  v_cfg public.ingest_config;
  n jsonb;
  v_tag_id uuid;
  v_title text;
  v_highlight text;
  v_tag text;
  v_link text;
  v_expires_in int;
  v_images text[] := '{}'::text[];
  v_has_geo boolean := true;
  v_scope text := 'place';
  v_state text;
  v_country text;
  v_hood text;
begin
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
    update public.ingested_items set review_status = 'expired', updated_at = now() where id = p_item_id;
    insert into public.ingest_publication_events (item_id, action, method, actor, revision, run_id, reason)
      values (p_item_id, 'expired', 'system', p_actor, v_item.revision, p_run_id, 'expired before publish')
      on conflict do nothing;
    return null;
  end if;

  -- Rights: never overridable by a human approval.
  -- the lock makes a pause or block that is being saved right now win.
  select * into v_src from public.ingest_sources where key = v_item.source for share;
  if not found or v_item.permission_state = 'blocked'
     or (v_src.kind = 'automatic' and (not v_src.licensed or v_src.rights_state not in ('enabled', 'paused')))
     -- direct submissions may carry their own recorded permission, item by item.
     or (v_src.kind = 'manual' and v_src.rights_state not in ('enabled', 'paused')
         and not (v_src.consent_per_item and v_src.rights_state <> 'blocked'
           and v_item.permission_state = 'first_party_consent' and length(btrim(coalesce(v_item.license, ''))) >= 10)) then
    raise exception 'source rights not confirmed' using errcode = '42501';
  end if;
  if p_method = 'auto' and (v_cfg.automation_paused or not v_cfg.auto_approve_enabled or not v_src.enabled
      or v_src.rights_state <> 'enabled' or v_src.approval_mode <> 'auto') then
    raise exception 'automatic publishing is paused' using errcode = '42501';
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
  v_state := nullif(left(btrim(n->>'state'), 100), '');
  v_country := nullif(left(btrim(n->>'country'), 100), '');
  v_hood := nullif(left(btrim(n->>'hood_id'), 300), '');
  -- Coordinates are never invented. Without them a post must say how wide it applies, and must not be
  -- something people go to. ingest_config.allow_unlocated_posts = false switches this off.
  if jsonb_typeof(n->'lat') is distinct from 'number' and jsonb_typeof(n->'lng') is distinct from 'number'
     and v_cfg.allow_unlocated_posts and v_item.region_scope in ('district', 'state', 'national', 'international') then
    if public._ingest_needs_pin(n) then
      raise exception 'this kind of post needs an exact map location' using errcode = '22023';
    end if;
    v_has_geo := false;
    v_scope := v_item.region_scope;
    if v_scope = 'international' then
      v_state := null; v_hood := 'International';
    elsif v_scope = 'national' then
      v_state := null; v_country := coalesce(v_country, 'India'); v_hood := 'Across ' || v_country;
    elsif v_state is null or (v_scope = 'district' and v_hood is null) then
      raise exception 'a state or district post needs its state and area name' using errcode = '22023';
    else
      v_country := coalesce(v_country, 'India'); v_hood := coalesce(v_hood, v_state);
    end if;
  elsif jsonb_typeof(n->'lat') is distinct from 'number' or jsonb_typeof(n->'lng') is distinct from 'number'
     or (n->>'lat')::float8 not between -90 and 90
     or (n->>'lng')::float8 not between -180 and 180 then
    raise exception 'invalid location' using errcode = '22023';
  end if;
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

  if exists (
    select 1 from public.ingested_items o join public.tags t on t.id = o.tag_id
    where o.id <> v_item.id and o.review_status = 'approved'
      and t.created_at + make_interval(mins => t.expires_in) > now()
      -- NEW: one sheet, calendar or organizer lists many dated items on one page. They differ by title or start.
      and not (o.source = v_item.source and (v_src.adapter in ('sheet', 'ics', 'openfootball') or v_src.consent_per_item)
        and (lower(btrim(o.normalized->>'title')) <> lower(v_title)
          or nullif(o.normalized->>'event_start', '')::timestamptz is distinct from nullif(n->>'event_start', '')::timestamptz))
      and ((v_item.source_url is not null and o.source_url = v_item.source_url)
        or (lower(btrim(o.normalized->>'title')) = lower(v_title)
            and ((abs((o.normalized->>'lat')::float8 - (n->>'lat')::float8) < 0.001
                and abs((o.normalized->>'lng')::float8 - (n->>'lng')::float8) < 0.001)
              or (not v_has_geo and t.geo_scope = v_scope and t.state is not distinct from public.canonical_state(v_state, v_country)))))
  ) then
    raise exception 'duplicate of an already published post' using errcode = '23505';
  end if;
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
    state, country, hood_id, geo_scope,
    images, event_start, event_end, product_link, post_type,
    template_data, publish_status, published_at
  ) values (
    v_cfg.system_user_id, v_cfg.system_username, v_highlight, v_title, v_tag,
    case when v_has_geo then (n->>'lat')::float8 end, case when v_has_geo then (n->>'lng')::float8 end, v_expires_in, now(),
    v_state, v_country, v_hood, v_scope,
    v_images,
    nullif(n->>'event_start', '')::timestamptz,
    nullif(n->>'event_end', '')::timestamptz,
    v_link, 'personal',
    jsonb_build_object(
      'ingest', jsonb_build_object(
        'item_id', v_item.id, 'source', v_item.source,
        'external_id', v_item.external_id, 'source_url', v_item.source_url,
        'attribution', coalesce(v_item.attribution, v_src.attribution_text),
        'license', v_item.license,
        'collected_at', v_item.collected_at,
        'approval_method', p_method, 'approved_by', p_actor)),
    'published', now()
  )
  returning id into v_tag_id;

  update public.ingested_items
    set review_status = 'approved', tag_id = v_tag_id,
        reviewed_by = p_actor, reviewed_at = now(), updated_at = now(),
        first_published_at = coalesce(first_published_at, now()),
        first_publish_method = coalesce(first_publish_method, p_method)
    where id = p_item_id;

  insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, policy_version, revision, run_id, reason)
    values (p_item_id, v_tag_id,
            case when v_item.first_published_at is null then 'published' else 'restored' end,
            p_method, p_actor, v_src.policy_version, v_item.revision, p_run_id, left(p_reason, 1000))
    on conflict (item_id, action, revision) do nothing;

  return v_tag_id;
end;
$$;

-- Candidates. An address is a lead, not permission: every one is off until the owner decides its rights.
insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode, interval_minutes,
  rights_state, credential_status, state, allowed_tags, ttl_hours, attribution_text, notes) values
  ('openfootball', 'Premier League fixtures', 'automatic', 'https://github.com/openfootball/football.json', null, '{}', 'openfootball', 'json_api', 'auto_publish', 1440,
    'pending_permission', 'not_required', null, '{game}', null, 'Source: openfootball (public domain)', 'Public domain (CC0). Shown in every state. Matches of the next 4 days'),
  ('telangana_gov', 'Telangana government', 'automatic', 'https://www.telangana.gov.in/', 'https://www.telangana.gov.in/feed/', '{www.telangana.gov.in}', 'rss', 'rss', 'auto_collect', 360,
    'pending_permission', 'not_required', 'Telangana', '{notice}', 168, 'Source: Government of Telangana', 'Feed works. The copyright page shows three different policies at once: ask which applies. Mostly press photos, partly Telugu'),
  ('mandi_prices', 'Mandi prices (Agmarknet)', 'automatic', 'https://data.gov.in/resource/variety-wise-daily-market-prices-data-commodity', null, '{}', null, 'directory', 'manual', 1440,
    'pending_credentials', 'missing', null, '{}', null, null, 'Wholesale market prices, not shop prices. Needs a data.gov.in key; keep market, unit and date'),
  ('fca_prices', 'Essential commodity prices', 'automatic', 'https://fcainfoweb.nic.in/Default.aspx', null, '{}', null, 'directory', 'manual', 1440,
    'pending_permission', 'not_required', null, '{}', null, null, 'Official price reports; averages, with unit and date'),
  ('myscheme', 'myScheme', 'automatic', 'https://www.myscheme.gov.in/search', null, '{}', null, 'directory', 'manual', 1440,
    'pending_permission', 'not_required', null, '{}', null, null, 'Citizen schemes and official application links'),
  ('enam', 'eNAM', 'automatic', 'https://www.enam.gov.in/web/trading-details', null, '{}', null, 'directory', 'manual', 1440,
    'pending_permission', 'not_required', null, '{}', null, null, 'Commodity trading information; ask for permission or an API'),
  ('delhi_transit', 'Delhi open transit data', 'automatic', 'https://otd.delhi.gov.in/data/static/', null, '{}', null, 'directory', 'manual', 10080,
    'pending_permission', 'not_required', 'Delhi', '{}', null, null, 'Timetables and stops only, last seen from June 2024; never call it live'),
  ('eraktkosh', 'e-RaktKosh blood banks', 'automatic', 'https://www.eraktkosh.mohfw.gov.in/BLDAHIMS/bloodbank/stockAvailability.cnt', null, '{}', null, 'directory', 'disabled', 1440,
    'pending_permission', 'not_required', null, '{}', null, null, 'Link only: people must check with the blood bank; never store stock or donors')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena) values
  ('openfootball', 'sports'), ('telangana_gov', 'news'), ('mandi_prices', 'trade'), ('fca_prices', 'offers'), ('myscheme', 'news'),
  ('enam', 'trade'), ('delhi_transit', 'news'), ('eraktkosh', 'alerts')
on conflict (source_key, arena) do nothing;

-- Categories the two Kerala government feeds may publish once the owner chooses Auto publish. This does not choose it.
update public.ingest_sources set allowed_tags = '{notice}' where key = 'kerala_iprd' and allowed_tags = '{}';
update public.ingest_sources set allowed_tags = '{notice,job,learn}' where key = 'kerala_districts' and allowed_tags = '{}';

commit;

notify pgrst, 'reload schema';
