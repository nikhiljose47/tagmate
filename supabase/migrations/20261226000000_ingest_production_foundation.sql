-- Todbook production foundation (revision file 01).
-- Additive only: no drops of data, no new anon/public permissions.
-- Adds: source rights/approval policy, item lifecycle + revision fields,
-- immutable publication audit ledger, run ledger fields, canonical query areas,
-- one shared atomic publish core used by manual approve AND server-only auto publish,
-- admin withdraw, and admin-only calendar month/day queries.
-- Supersedes approve_ingested_item from 20261221000000 (same signature, same checks + rights + audit).
begin;

-- 1) Source register: rights + approval policy -------------------------------
alter table public.ingest_sources
  add column if not exists rights_state text not null default 'pending_permission'
    check (rights_state in ('pending_credentials', 'pending_permission', 'enabled', 'paused', 'error')),
  add column if not exists approval_mode text not null default 'manual'
    check (approval_mode in ('manual', 'auto')),
  add column if not exists auto_since timestamptz,
  add column if not exists policy_version integer not null default 1,
  add column if not exists allowed_tags text[] not null default '{}',
  add column if not exists allowed_regions text[] not null default '{}',
  add column if not exists permitted_fields text[] not null default '{}',
  add column if not exists terms_url text check (terms_url is null or terms_url ~* '^https://'),
  add column if not exists rights_evidence text check (length(rights_evidence) <= 2000),
  add column if not exists verified_at date,
  add column if not exists attribution_text text check (length(attribution_text) <= 300),
  add column if not exists attribution_url text check (attribution_url is null or attribution_url ~* '^https://'),
  add column if not exists ttl_hours integer check (ttl_hours is null or ttl_hours > 0),
  add column if not exists cost_note text check (length(cost_note) <= 300),
  add column if not exists credential_status text not null default 'not_required'
    check (credential_status in ('not_required', 'missing', 'configured')),
  add column if not exists health jsonb not null default '{}'::jsonb;

-- Manual (admin-entered, first-party) sources are attested by the admin who approves.
update public.ingest_sources set rights_state = 'enabled'
  where kind = 'manual' and rights_state = 'pending_permission';

-- Auto mode requires confirmed rights; auto_since stamps when auto began / policy changed
-- so legacy pending rows are never mass auto-published.
create or replace function public.ingest_sources_policy_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.approval_mode = 'auto' and (new.rights_state <> 'enabled' or new.kind <> 'automatic'
       or not new.licensed or cardinality(new.allowed_tags) = 0) then
    raise exception 'auto approval needs an automatic, licensed, rights-enabled source with allowed categories'
      using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    if new.approval_mode = 'auto' then new.auto_since := now(); end if;
  elsif new.approval_mode is distinct from old.approval_mode
     or new.allowed_tags is distinct from old.allowed_tags
     or new.allowed_regions is distinct from old.allowed_regions
     or new.rights_state is distinct from old.rights_state
     or new.licensed is distinct from old.licensed then
    new.policy_version := old.policy_version + 1;
    new.auto_since := case when new.approval_mode = 'auto' then now() end;
  end if;
  return new;
end $$;
drop trigger if exists ingest_sources_policy_guard on public.ingest_sources;
create trigger ingest_sources_policy_guard before insert or update on public.ingest_sources
  for each row execute function public.ingest_sources_policy_guard();

-- 2) Canonical query areas (13) ---------------------------------------------
create table if not exists public.ingest_areas (
  key text primary key check (key ~ '^[a-z0-9_-]{2,40}$'),
  name text not null,
  state text not null,
  district text,
  aliases text[] not null default '{}',
  region_key text references public.ingest_regions(key) on delete set null
);
alter table public.ingest_areas enable row level security;
revoke all on public.ingest_areas from anon, authenticated;
grant select on public.ingest_areas to authenticated;
drop policy if exists ingest_areas_admin_select on public.ingest_areas;
create policy ingest_areas_admin_select on public.ingest_areas
  for select to authenticated using (public.is_admin());

insert into public.ingest_areas (key, name, state, district, aliases, region_key) values
  ('delhi', 'Delhi', 'Delhi', null, '{New Delhi}', 'delhi'),
  ('noida', 'Noida', 'Uttar Pradesh', 'Gautam Buddh Nagar', '{}', 'delhi'),
  ('gurugram', 'Gurugram', 'Haryana', 'Gurugram', '{Gurgaon}', 'haryana'),
  ('faridabad', 'Faridabad', 'Haryana', 'Faridabad', '{}', 'haryana'),
  ('panipat', 'Panipat', 'Haryana', 'Panipat', '{}', 'haryana'),
  ('ambala', 'Ambala', 'Haryana', 'Ambala', '{}', 'haryana'),
  ('hisar', 'Hisar', 'Haryana', 'Hisar', '{}', 'haryana'),
  ('karnal', 'Karnal', 'Haryana', 'Karnal', '{}', 'haryana'),
  ('thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'Thiruvananthapuram', '{Trivandrum}', 'kerala'),
  ('kochi', 'Kochi', 'Kerala', 'Ernakulam', '{Cochin,Ernakulam}', 'kerala'),
  ('kozhikode', 'Kozhikode', 'Kerala', 'Kozhikode', '{Calicut}', 'kerala'),
  ('thrissur', 'Thrissur', 'Kerala', 'Thrissur', '{Trichur}', 'kerala'),
  ('kollam', 'Kollam', 'Kerala', 'Kollam', '{Quilon}', 'kerala')
on conflict (key) do nothing;

-- 3) Item lifecycle, revision, provenance -----------------------------------
do $$ declare c text; begin
  for c in select conname from pg_constraint
    where conrelid = 'public.ingested_items'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%review_status%'
  loop execute format('alter table public.ingested_items drop constraint %I', c); end loop;
end $$;
alter table public.ingested_items add constraint ingested_items_review_status_check
  check (review_status in ('pending', 'rights_blocked', 'approved', 'rejected', 'expired', 'withdrawn'));

alter table public.ingested_items
  add column if not exists content_hash text generated always as (md5(normalized::text)) stored,
  add column if not exists revision integer not null default 1,
  add column if not exists last_seen_at timestamptz,
  add column if not exists source_published_at timestamptz,
  add column if not exists source_updated_at timestamptz,
  add column if not exists area_key text references public.ingest_areas(key) on delete set null,
  add column if not exists region_scope text check (region_scope in ('city', 'district', 'state', 'national')),
  add column if not exists location_precision text check (location_precision in ('exact', 'venue', 'locality', 'city', 'district', 'state', 'none')),
  add column if not exists permission_state text not null default 'unknown'
    check (permission_state in ('unknown', 'source_licence', 'first_party_consent', 'official_public', 'blocked')),
  add column if not exists run_id uuid,
  add column if not exists first_published_at timestamptz,
  add column if not exists first_publish_method text check (first_publish_method in ('manual', 'auto', 'unknown')),
  add column if not exists withdrawn_at timestamptz;

create index if not exists ingested_items_first_pub_idx on public.ingested_items (first_published_at)
  where first_published_at is not null;
create index if not exists ingested_items_collected_idx on public.ingested_items (collected_at);

create or replace function public.ingested_items_revision()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.normalized is distinct from old.normalized then new.revision := old.revision + 1; end if;
  return new;
end $$;
drop trigger if exists ingested_items_revision on public.ingested_items;
create trigger ingested_items_revision before update on public.ingested_items
  for each row execute function public.ingested_items_revision();

-- 4) Immutable publication/audit ledger -------------------------------------
create table if not exists public.ingest_publication_events (
  id bigint generated always as identity primary key,
  item_id uuid not null references public.ingested_items(id) on delete cascade,
  tag_id uuid,
  action text not null check (action in ('published', 'updated', 'withdrawn', 'restored', 'rejected', 'expired', 'rights_blocked')),
  method text not null check (method in ('manual', 'auto', 'system', 'unknown')),
  actor uuid,
  policy_version integer,
  revision integer not null,
  run_id uuid,
  reason text check (length(reason) <= 1000),
  created_at timestamptz not null default now(),
  unique (item_id, action, revision)
);
create index if not exists ingest_publication_events_created_idx on public.ingest_publication_events (created_at);
alter table public.ingest_publication_events enable row level security;
revoke all on public.ingest_publication_events from anon, authenticated;
grant select on public.ingest_publication_events to authenticated;
drop policy if exists ingest_publication_events_admin_select on public.ingest_publication_events;
create policy ingest_publication_events_admin_select on public.ingest_publication_events
  for select to authenticated using (public.is_admin());

-- Historic approvals: reviewed_by is an admin uid => manual (evidence). No reviewer => unknown.
update public.ingested_items
  set first_published_at = coalesce(reviewed_at, updated_at),
      first_publish_method = case when reviewed_by is not null then 'manual' else 'unknown' end
  where review_status = 'approved' and tag_id is not null and first_published_at is null;
insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, revision, reason, created_at)
  select id, tag_id, 'published', first_publish_method, reviewed_by, revision, 'backfill from historic approval', first_published_at
  from public.ingested_items where review_status = 'approved' and first_published_at is not null
on conflict (item_id, action, revision) do nothing;

-- 5) Run ledger --------------------------------------------------------------
alter table public.ingest_runs
  add column if not exists trigger text not null default 'manual' check (trigger in ('scheduled', 'manual')),
  add column if not exists started_at timestamptz,
  add column if not exists source_results jsonb;
create index if not exists ingest_runs_created_idx on public.ingest_runs (created_at);

-- 6) Shared atomic publish core ---------------------------------------------
-- Not callable by any client role; only via approve_ingested_item / auto_publish_ingested_item.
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
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found or v_item.permission_state = 'blocked'
     or (v_src.kind = 'automatic' and (not v_src.licensed or v_src.rights_state not in ('enabled', 'paused')))
     or (v_src.kind = 'manual' and v_src.rights_state not in ('enabled', 'paused')) then
    raise exception 'source rights not confirmed' using errcode = '42501';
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
      and ((v_item.source_url is not null and o.source_url = v_item.source_url)
        or (lower(btrim(o.normalized->>'title')) = lower(v_title)
            and abs((o.normalized->>'lat')::float8 - (n->>'lat')::float8) < 0.001
            and abs((o.normalized->>'lng')::float8 - (n->>'lng')::float8) < 0.001))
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
revoke all on function public._publish_ingested_item(uuid, text, uuid, uuid, text) from public, anon, authenticated;

-- Manual approval: unchanged signature/semantics for the admin app.
create or replace function public.approve_ingested_item(p_item_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return public._publish_ingested_item(p_item_id, 'manual', auth.uid(), null, 'admin approval');
end $$;
revoke all on function public.approve_ingested_item(uuid) from public, anon;
grant execute on function public.approve_ingested_item(uuid) to authenticated;

-- Automatic approval: service_role only (scheduled runner). Eligibility checked HERE.
-- Returns tag id, or null when not eligible (item stays pending; reason recorded on the run by caller).
create or replace function public.auto_publish_ingested_item(p_item_id uuid, p_run_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_item public.ingested_items;
  v_src public.ingest_sources;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_item from public.ingested_items where id = p_item_id;
  if not found or v_item.review_status <> 'pending' then return null; end if;
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found or v_src.approval_mode <> 'auto' or v_src.rights_state <> 'enabled'
     or not v_src.licensed or v_src.kind <> 'automatic' or v_src.auto_since is null
     or greatest(v_item.collected_at, v_item.updated_at) < v_src.auto_since   -- no legacy backfill
     or v_item.permission_state in ('unknown', 'blocked')
     or not (v_item.normalized->>'tag' = any (v_src.allowed_tags))
     or (cardinality(v_src.allowed_regions) > 0 and coalesce(v_item.area_key, '') <> all (v_src.allowed_regions)) then
    return null;
  end if;
  return public._publish_ingested_item(p_item_id, 'auto', null, p_run_id,
    format('auto policy v%s source %s', v_src.policy_version, v_src.key));
end $$;
revoke all on function public.auto_publish_ingested_item(uuid, uuid) from public, anon, authenticated;
grant execute on function public.auto_publish_ingested_item(uuid, uuid) to service_role;

-- Withdraw a published item (admin). Withdrawn items never auto-resurrect
-- (only pending items can publish; upserts use ignore-duplicates).
create or replace function public.withdraw_ingested_item(p_item_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_item public.ingested_items;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_item from public.ingested_items where id = p_item_id for update;
  if not found or v_item.review_status <> 'approved' then
    raise exception 'item not published' using errcode = '22023';
  end if;
  if v_item.tag_id is not null then
    update public.tags set expires_in = greatest(1, ceil(extract(epoch from (now() - created_at)) / 60)::int)
      where id = v_item.tag_id;
  end if;
  update public.ingested_items set review_status = 'withdrawn', withdrawn_at = now(), updated_at = now(),
    rejection_reason = left(coalesce(p_reason, ''), 1000) where id = p_item_id;
  insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, revision, reason)
    values (p_item_id, v_item.tag_id, 'withdrawn', 'manual', auth.uid(), v_item.revision, left(p_reason, 1000))
    on conflict do nothing;
end $$;
revoke all on function public.withdraw_ingested_item(uuid, text) from public, anon;
grant execute on function public.withdraw_ingested_item(uuid, text) to authenticated;

-- Rejections also go to the ledger.
create or replace function public.reject_ingested_item(p_item_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_rev int;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.ingested_items
    set review_status = 'rejected', rejection_reason = left(coalesce(p_reason, ''), 1000),
        reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
    where id = p_item_id and review_status in ('pending', 'rights_blocked')
    returning revision into v_rev;
  if not found then
    raise exception 'item not pending or not found' using errcode = '22023';
  end if;
  insert into public.ingest_publication_events (item_id, action, method, actor, revision, reason)
    values (p_item_id, 'rejected', 'manual', auth.uid(), v_rev, left(p_reason, 1000))
    on conflict do nothing;
end $$;
revoke all on function public.reject_ingested_item(uuid, text) from public, anon;
grant execute on function public.reject_ingested_item(uuid, text) to authenticated;

-- 7) Calendar queries (admin only, IST days) --------------------------------
-- p_month: any date in the month. Range = [month start IST, next month start IST).
create or replace function public.admin_calendar_month(
  p_month date, p_source text default null, p_method text default null)
returns table (
  day date, first_published int, auto_published int, manual_published int, unknown_published int,
  ingested int, pending int, blocked int, updated int, runs int, run_failures int, by_tag jsonb)
language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := (date_trunc('month', p_month)::timestamp) at time zone 'Asia/Kolkata';
  v_to timestamptz := ((date_trunc('month', p_month) + interval '1 month')::timestamp) at time zone 'Asia/Kolkata';
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return query
  with days as (
    select d::date as day from generate_series(date_trunc('month', p_month), date_trunc('month', p_month) + interval '1 month - 1 day', interval '1 day') d
  ), pub as (
    select (i.first_published_at at time zone 'Asia/Kolkata')::date as day, i.first_publish_method m, i.normalized->>'tag' t
    from public.ingested_items i
    where i.first_published_at >= v_from and i.first_published_at < v_to
      and (p_source is null or i.source = p_source)
      and (p_method is null or i.first_publish_method = p_method)
  ), ing as (
    select (i.collected_at at time zone 'Asia/Kolkata')::date as day, i.review_status s
    from public.ingested_items i
    where i.collected_at >= v_from and i.collected_at < v_to and (p_source is null or i.source = p_source)
  ), upd as (
    select (e.created_at at time zone 'Asia/Kolkata')::date as day
    from public.ingest_publication_events e join public.ingested_items i on i.id = e.item_id
    where e.action in ('updated', 'restored') and e.created_at >= v_from and e.created_at < v_to
      and (p_source is null or i.source = p_source)
  ), rn as (
    select (r.created_at at time zone 'Asia/Kolkata')::date as day, r.status
    from public.ingest_runs r
    where r.created_at >= v_from and r.created_at < v_to and (p_source is null or r.source = p_source)
  )
  select d.day,
    (select count(*)::int from pub where pub.day = d.day),
    (select count(*)::int from pub where pub.day = d.day and m = 'auto'),
    (select count(*)::int from pub where pub.day = d.day and m = 'manual'),
    (select count(*)::int from pub where pub.day = d.day and coalesce(m, 'unknown') = 'unknown'),
    (select count(*)::int from ing where ing.day = d.day),
    (select count(*)::int from ing where ing.day = d.day and s = 'pending'),
    (select count(*)::int from ing where ing.day = d.day and s = 'rights_blocked'),
    (select count(*)::int from upd where upd.day = d.day),
    (select count(*)::int from rn where rn.day = d.day),
    (select count(*)::int from rn where rn.day = d.day and rn.status = 'failed'),
    coalesce((select jsonb_object_agg(t, c) from (select coalesce(t, '?') t, count(*) c from pub where pub.day = d.day group by 1) x), '{}'::jsonb)
  from days d order by d.day;
end $$;
revoke all on function public.admin_calendar_month(date, text, text) from public, anon;
grant execute on function public.admin_calendar_month(date, text, text) to authenticated;

-- Day detail: items first published OR collected on the IST day, plus runs that day.
create or replace function public.admin_calendar_day(
  p_day date, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Kolkata';
  v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Kolkata';
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(x) from (
      select i.id, i.source, i.source_url, i.review_status, i.first_published_at, i.first_publish_method,
             i.collected_at, i.rejection_reason, i.area_key, i.tag_id,
             i.normalized->>'title' as title, i.normalized->>'tag' as tag, i.normalized->>'state' as state
      from public.ingested_items i
      where (i.first_published_at >= v_from and i.first_published_at < v_to)
         or (i.collected_at >= v_from and i.collected_at < v_to)
      order by coalesce(i.first_published_at, i.collected_at) desc
      limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb),
    'runs', coalesce((select jsonb_agg(r order by r.created_at desc) from (
      select id, source, mode, trigger, status, counts, left(error, 300) as error, created_at, started_at, finished_at
      from public.ingest_runs where created_at >= v_from and created_at < v_to) r), '[]'::jsonb));
end $$;
revoke all on function public.admin_calendar_day(date, int, int) from public, anon;
grant execute on function public.admin_calendar_day(date, int, int) to authenticated;

commit;
