-- How wide a post applies: international, national, state, district, or one place.
--   1. tags.geo_scope. A post about one place must have a map position; wider posts have none.
--   2. Only the publishing functions can set a wider scope: a user cannot reach every state's feed.
--   3. News, notices, jobs and online items may publish without a pin. Events, matches, shops and other
--      things people go to still need one, unless marked online.
-- Existing posts are all 'place'. Apply before releasing the app version that reads geo_scope.
-- Safe to re-run. Rollback: update public.ingest_config set allow_unlocated_posts = false;

begin;

alter table public.tags add column if not exists geo_scope text not null default 'place'
  check (geo_scope in ('international', 'national', 'state', 'district', 'place'));
-- "not valid": checked for every new or changed row, without failing on an old one.
alter table public.tags drop constraint if exists tags_place_needs_position;
alter table public.tags add constraint tags_place_needs_position
  check (geo_scope <> 'place' or (lat is not null and lng is not null)) not valid;
create index if not exists tags_wide_scope_idx on public.tags (created_at desc) where geo_scope in ('national', 'international');

create or replace function public.tags_guard_geo_scope()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then new.geo_scope := 'place'; else new.geo_scope := old.geo_scope; end if;
  end if;
  return new;
end $$;
drop trigger if exists a1_guard_geo_scope on public.tags;
create trigger a1_guard_geo_scope before insert or update on public.tags
  for each row execute function public.tags_guard_geo_scope();

do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.ingested_items'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%region_scope%' loop
    execute format('alter table public.ingested_items drop constraint %I', c);
  end loop;
end $$;
alter table public.ingested_items add constraint ingested_items_region_scope_check
  check (region_scope in ('city', 'district', 'state', 'national', 'international'));
grant update (region_scope) on public.ingested_items to authenticated; -- row level security still applies

create or replace function public._ingest_needs_pin(n jsonb)
returns boolean language sql immutable set search_path = public as $$
  select lower(coalesce(n->>'online_only', '')) <> 'true'
    and coalesce(n->>'tag', '') in ('event', 'game', 'fitness', 'food', 'shop', 'biz', 'beauty', 'space', 'travel', 'service', 'auto')
$$;

-- As in 20270103000000, with the scope rules.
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

create or replace function public._ingest_auto_reason(p_item_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_item public.ingested_items; v_src public.ingest_sources; v_cfg public.ingest_config; n jsonb;
  v_geo boolean;
begin
  select * into v_item from public.ingested_items where id = p_item_id;
  if not found then return 'item_missing'; end if;
  select * into v_cfg from public.ingest_config where id;
  if not found then return 'no_system_account'; end if;
  if not v_cfg.auto_approve_enabled then return 'global_auto_off'; end if;
  if v_cfg.automation_paused then return 'global_pause'; end if;
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found then return 'source_unregistered'; end if;
  if v_src.kind <> 'automatic' then return 'manual_source'; end if;
  if v_src.approval_mode <> 'auto' then return 'source_manual_mode'; end if;
  if not v_src.enabled or v_src.rights_state <> 'enabled' then return 'source_paused_or_not_enabled'; end if;
  if not v_src.licensed then return 'source_unlicensed'; end if;
  if v_src.auto_since is null or greatest(v_item.collected_at, v_item.updated_at) < v_src.auto_since then return 'legacy_item'; end if;
  if v_item.permission_state in ('unknown', 'blocked') then return 'permission_' || v_item.permission_state; end if;
  n := v_item.normalized;
  if n->>'tag' in ('alert', 'health', 'help') then return 'needs_a_person'; end if; -- emergency, health, personal
  if not (coalesce(n->>'tag', '') = any (v_src.allowed_tags)) then return 'category_not_allowed'; end if;
  if cardinality(v_src.allowed_regions) > 0 and coalesce(v_item.area_key, '') <> all (v_src.allowed_regions) then
    return 'region_not_allowed';
  end if;
  if lower(coalesce(n->>'needs_review', '')) = 'true' then return 'needs_review:' || coalesce(n->>'review_reason', 'flagged'); end if;
  if v_item.expires_at is null or v_item.expires_at < now() + interval '1 hour' then return 'expiry_unknown_or_imminent'; end if;
  if v_item.source_url is null or v_item.source_url !~* '^https://' then return 'no_source_url'; end if;
  if coalesce(btrim(n->>'title'), '') = '' then return 'no_title'; end if;
  if n->>'tag' = 'event' and nullif(n->>'event_start', '') is null then return 'event_date_unknown'; end if;
  v_geo := jsonb_typeof(n->'lat') = 'number' and jsonb_typeof(n->'lng') = 'number';
  if v_geo then
    if coalesce(v_item.location_precision, '') not in ('exact', 'venue') then return 'location_not_verified'; end if;
  elsif not (v_cfg.allow_unlocated_posts and coalesce(v_item.region_scope, '') in ('district', 'state', 'national', 'international')) then
    return 'no_coordinates';
  elsif public._ingest_needs_pin(n) then
    return 'pin_required';
  end if;
  return null;
end $$;

create or replace function public.ingest_apply_source_change(
  p_source text, p_external_id text, p_normalized jsonb, p_expires_at timestamptz, p_run_id uuid default null)
returns text language plpgsql security definer set search_path = public as $$
declare i public.ingested_items; n jsonb; v_reason text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into i from public.ingested_items where source = p_source and external_id = p_external_id for update;
  if not found or i.review_status not in ('pending', 'approved') then return 'ignored'; end if;
  if i.revision <> coalesce(i.source_revision, 1)
     or (i.review_status = 'approved' and i.first_publish_method is distinct from 'auto') then
    update public.ingested_items set review_note = 'changed_at_source: check by hand' where id = i.id;
    return 'flagged';
  end if;
  n := i.normalized || jsonb_strip_nulls(p_normalized);
  if n->>'title' ~ '<[a-zA-Z/!]' or coalesce(n->>'highlight', '') ~ '<[a-zA-Z/!]' then return 'ignored'; end if;
  begin
    update public.ingested_items set normalized = n, expires_at = coalesce(p_expires_at, expires_at), updated_at = now(),
      source_revision = revision + case when n is distinct from normalized then 1 else 0 end, review_note = 'updated_from_source'
      where id = i.id returning * into i;
    if i.review_status = 'approved' then
      perform 1 from public.ingest_sources where key = p_source for share;
      v_reason := public._ingest_auto_reason(i.id);
      if v_reason is not null then raise exception '%', v_reason; end if;
      update public.tags set title = n->>'title', highlight = coalesce(nullif(btrim(n->>'highlight'), ''), n->>'title'),
        event_start = nullif(n->>'event_start', '')::timestamptz, event_end = nullif(n->>'event_end', '')::timestamptz,
        lat = (n->>'lat')::float8, lng = (n->>'lng')::float8,
        geo_scope = case when jsonb_typeof(n->'lat') = 'number' then 'place' else geo_scope end,
        expires_in = greatest(1, ceil(extract(epoch from (i.expires_at - created_at)) / 60)::integer) where id = i.tag_id;
      insert into public.ingest_publication_events (item_id, tag_id, action, method, revision, run_id, reason)
        values (i.id, i.tag_id, 'updated', 'auto', i.revision, p_run_id, 'changed at the source') on conflict do nothing;
    end if;
  exception when others then
    update public.ingested_items set review_note = left('changed_at_source: ' || sqlerrm, 500)
      where source = p_source and external_id = p_external_id;
    return 'flagged';
  end;
  return 'updated';
end $$;


update public.ingest_config set allow_unlocated_posts = true where id; -- owner decision, 24 December 2026

commit;

notify pgrst, 'reload schema';
